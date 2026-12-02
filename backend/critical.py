"""Deterministic red-flag table (code, not the LLM).

Values are conservative *adult* critical limits in the canonical unit of
``units.py``, based on commonly published laboratory critical-value lists.
Every laboratory sets its own critical limits and they differ between labs,
methods and populations (children, pregnancy). These rules only decide when
the app says "contact a doctor"; they are not diagnostic thresholds.

* ``urgent`` -> "contact a doctor today"
* ``soon``   -> "book a doctor's appointment soon"

A rule fires only on a numeric value that was converted to the canonical
unit (``std_value`` / ``std_unit``). Unknown units never trigger a rule, and
never produce a false "all clear" either: the LLM still sees the value.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable, Optional

from .schemas import RedFlag, Result
from .units import ANALYTES


@dataclass(frozen=True)
class Rule:
    key: str
    urgent_low: Optional[float] = None
    urgent_high: Optional[float] = None
    soon_low: Optional[float] = None
    soon_high: Optional[float] = None


RULES: dict[str, Rule] = {
    r.key: r
    for r in [
        Rule("potassium", urgent_low=2.8, urgent_high=6.2),  # mmol/L
        Rule("sodium", urgent_low=120, urgent_high=160),  # mmol/L
        Rule("glucose", urgent_low=2.8, urgent_high=25, soon_high=11.1),  # mmol/L
        Rule("hemoglobin", urgent_low=70, urgent_high=200, soon_low=90),  # g/L
        Rule("platelets", urgent_low=20, urgent_high=1000, soon_low=50),  # 10^9/L
        Rule("wbc", urgent_low=1.5, urgent_high=50),  # 10^9/L
        Rule("creatinine", urgent_high=500, soon_high=200),  # umol/L
        Rule("calcium", urgent_low=1.6, urgent_high=3.4),  # mmol/L (total)
        Rule("magnesium", urgent_low=0.4, urgent_high=2.0),  # mmol/L
    ]
}

MESSAGES = {
    "urgent": {
        "en": "{name}: {value} is in the range labs treat as critical. Contact a doctor today.",
        "ru": "{name}: {value} — значение в зоне, которую лаборатории считают критической. Свяжитесь с врачом сегодня.",
        "kk": "{name}: {value} — зертханалар қауіпті деп санайтын деңгейде. Бүгін дәрігерге хабарласыңыз.",
    },
    "soon": {
        "en": "{name}: {value} is well outside the usual range. Book a doctor's appointment soon.",
        "ru": "{name}: {value} — значение заметно выходит за пределы нормы. Запишитесь к врачу в ближайшее время.",
        "kk": "{name}: {value} — көрсеткіш қалыпты мәннен айтарлықтай ауытқыған. Жақын арада дәрігерге жазылыңыз.",
    },
}


def classify(key: Optional[str], std_value: Optional[float], std_unit: Optional[str]) -> Optional[str]:
    """Return "urgent", "soon" or None for one canonical value."""
    rule = RULES.get(key or "")
    if rule is None or std_value is None:
        return None
    if std_unit != ANALYTES[rule.key].unit:
        return None
    v = std_value
    if (rule.urgent_low is not None and v < rule.urgent_low) or (
        rule.urgent_high is not None and v > rule.urgent_high
    ):
        return "urgent"
    if (rule.soon_low is not None and v < rule.soon_low) or (rule.soon_high is not None and v >= rule.soon_high):
        return "soon"
    return None


def check(results: Iterable[Result], language: str = "en") -> list[RedFlag]:
    """Red flags for every result that crosses a rule threshold (urgent first)."""
    lang = language if language in ("en", "ru", "kk") else "en"
    flags: list[RedFlag] = []
    for r in results:
        level = classify(r.key, r.std_value, r.std_unit)
        if level is None:
            continue
        shown = f"{r.value_text} {r.unit}".strip() if r.unit else r.value_text
        flags.append(
            RedFlag(
                result_id=r.id,
                level=level,  # type: ignore[arg-type]
                message=MESSAGES[level][lang].format(name=r.name, value=shown),
                source="rule",
            )
        )
    flags.sort(key=lambda f: 0 if f.level == "urgent" else 1)
    return flags
