"""Panel assembly: turn raw LLM transcriptions into contract ``Result`` rows.

All of this is deterministic code:

* numbers are parsed from the copied text (never trusted from the model),
* reference bounds are parsed from the lab's printed range,
* ``flag`` is computed from value vs. range,
* the primary (Claude) reading is compared with the independent verifier
  reading row by row (agree / mismatch / missing_in_verifier / unverified),
* trends against earlier panels are computed from canonical values.
"""

from __future__ import annotations

import re
from typing import Optional

from .schemas import ExtractedPanel, ExtractedRow, Panel, Result, Verify
from .units import (
    ANALYTES,
    convert,
    display_name_en,
    normalize_name,
    normalize_unit,
    parse_number,
    parse_range,
    resolve_key,
)

AGREE_TOLERANCE = 0.01  # numeric values agree when equal within 1 %
STABLE_TOLERANCE = 0.05  # trend "stable" when the change is within 5 %


# --------------------------------------------------------------------------
# Single result
# --------------------------------------------------------------------------


def compute_flag(
    value: Optional[float],
    ref_low: Optional[float],
    ref_high: Optional[float],
    printed_flag: Optional[str] = None,
) -> str:
    """Flag from value vs. range. The printed flag is used only when the
    range or the value is missing (code wins whenever it can decide)."""
    if value is not None and (ref_low is not None or ref_high is not None):
        if ref_low is not None and value < ref_low:
            return "low"
        if ref_high is not None and value > ref_high:
            return "high"
        return "normal"
    if printed_flag in ("low", "high", "normal"):
        return printed_flag
    return "unknown"


def row_key(row: ExtractedRow) -> Optional[str]:
    key = resolve_key(row.name, row.display_name_en)
    if key:
        return key
    if row.analyte_key in ANALYTES:
        return row.analyte_key
    return None


def row_to_result(row: ExtractedRow, rid: str) -> Result:
    key = row_key(row)
    ref_low, ref_high = parse_range(row.ref_text)
    if ref_low is None and ref_high is None and row.ref_text:
        # Code could not parse the printed range; fall back to the bounds the
        # model read *from that printed text*. No printed text -> no bounds.
        ref_low, ref_high = row.ref_low, row.ref_high
    value = parse_number(row.value_text)
    result = Result(
        id=rid,
        name=row.name.strip(),
        key=key,
        display_name_en=display_name_en(key) or (row.display_name_en or None),
        value=value,
        value_text=row.value_text.strip(),
        unit=(row.unit or "").strip() or None,
        ref_low=ref_low,
        ref_high=ref_high,
        ref_text=(row.ref_text or "").strip() or None,
        flag=compute_flag(value, ref_low, ref_high, row.printed_flag),  # type: ignore[arg-type]
    )
    return fill_std(result)


def fill_std(result: Result) -> Result:
    conv = convert(result.key, result.value, result.unit)
    result.std_value, result.std_unit = conv if conv else (None, None)
    return result


def enrich_result(result: Result) -> Result:
    """Re-derive computed fields of a (possibly user-edited) result."""
    r = result.model_copy(deep=True)
    if r.value is None:
        r.value = parse_number(r.value_text)
    if r.key is None or r.key not in ANALYTES:
        r.key = resolve_key(r.name, r.display_name_en)
    if r.key and not r.display_name_en:
        r.display_name_en = display_name_en(r.key)
    if r.ref_low is None and r.ref_high is None and r.ref_text:
        r.ref_low, r.ref_high = parse_range(r.ref_text)
    if r.value is not None and (r.ref_low is not None or r.ref_high is not None):
        r.flag = compute_flag(r.value, r.ref_low, r.ref_high)  # type: ignore[assignment]
    return fill_std(r)


def enrich_panel(panel: Panel) -> Panel:
    p = panel.model_copy(deep=True)
    p.results = [enrich_result(r) for r in p.results]
    return p


# --------------------------------------------------------------------------
# Primary vs. verifier comparison
# --------------------------------------------------------------------------


def _norm_text(text: Optional[str]) -> str:
    return re.sub(r"\s+", "", (text or "").casefold()).replace(",", ".")


def values_agree(
    a_text: str,
    b_text: str,
    a_unit: Optional[str] = None,
    b_unit: Optional[str] = None,
    key: Optional[str] = None,
) -> bool:
    """Compare two readings of the same row.

    Numbers agree within 1 %. If the two readers report different (known)
    units, both are converted to the canonical unit first. Non-numeric values
    agree when their normalised text is identical.
    """
    a, b = parse_number(a_text), parse_number(b_text)
    if a is None or b is None:
        return _norm_text(a_text) == _norm_text(b_text)
    if a_unit and b_unit and normalize_unit(a_unit) != normalize_unit(b_unit):
        ca, cb = convert(key, a, a_unit), convert(key, b, b_unit)
        if ca and cb:
            a, b = ca[0], cb[0]
    if a == b:
        return True
    return abs(a - b) <= AGREE_TOLERANCE * max(abs(a), abs(b))


def merge_readings(
    primary: ExtractedPanel,
    verifier: Optional[ExtractedPanel],
    verifier_name: str,
) -> Panel:
    """Build the contract Panel from the primary reading, annotated with the
    verifier's opinion of each row."""
    results = [row_to_result(row, f"r{i + 1}") for i, row in enumerate(primary.results)]
    warnings = list(primary.warnings)

    if verifier is None:
        for r in results:
            r.verify = Verify(status="unverified")
        verifier_name = "none"
    else:
        pool = list(verifier.results)
        pool_keys = [row_key(v) for v in pool]
        pool_names = [normalize_name(v.name) for v in pool]
        used = [False] * len(pool)

        def take(idx: int) -> ExtractedRow:
            used[idx] = True
            return pool[idx]

        for r in results:
            match: Optional[ExtractedRow] = None
            if r.key:
                for i, k in enumerate(pool_keys):
                    if not used[i] and k == r.key:
                        match = take(i)
                        break
            if match is None:
                n = normalize_name(r.name)
                for i, vn in enumerate(pool_names):
                    if not used[i] and vn == n:
                        match = take(i)
                        break
            if match is None:
                r.verify = Verify(status="missing_in_verifier", verifier_value=None)
            elif values_agree(r.value_text, match.value_text, r.unit, match.unit, r.key):
                r.verify = Verify(status="agree", verifier_value=match.value_text.strip())
            else:
                r.verify = Verify(status="mismatch", verifier_value=match.value_text.strip())

        extra = [pool[i].name for i in range(len(pool)) if not used[i]]
        if extra:
            warnings.append(
                "The second reader also found: "
                + ", ".join(extra[:8])
                + (" …" if len(extra) > 8 else "")
                + ". Please check the form in case a value is missing."
            )

    if not results:
        warnings.append("No lab values were found. Please check that the photo shows the results table.")

    return Panel(
        lab_name=primary.lab_name,
        collected_date=primary.collected_date,
        source_language=primary.source_language,
        results=results,
        warnings=warnings,
        verifier=verifier_name,  # type: ignore[arg-type]
    )


# --------------------------------------------------------------------------
# Trends vs. history
# --------------------------------------------------------------------------


def _comparable(r: Result) -> Optional[tuple[float, str]]:
    if r.std_value is not None and r.std_unit:
        return (r.std_value, r.std_unit)
    if r.value is not None:
        return (r.value, normalize_unit(r.unit) or "")
    return None


def compute_changes(panel: Panel, history: list[Panel]) -> list[dict]:
    """For each analyte in ``panel``, compare with the newest earlier panel
    (``history`` is newest first) that has the same key and a comparable unit."""
    changes: list[dict] = []
    seen: set[str] = set()
    for r in panel.results:
        if not r.key or r.key in seen:
            continue
        cur = _comparable(r)
        if cur is None:
            continue
        for old_panel in history:
            prev_r = next((o for o in old_panel.results if o.key == r.key), None)
            if prev_r is None:
                continue
            prev = _comparable(prev_r)
            if prev is None or prev[1] != cur[1]:
                continue
            seen.add(r.key)
            base = max(abs(prev[0]), abs(cur[0]))
            if base == 0 or abs(cur[0] - prev[0]) <= STABLE_TOLERANCE * base:
                direction = "stable"
            else:
                direction = "up" if cur[0] > prev[0] else "down"
            changes.append(
                {
                    "key": r.key,
                    "result_id": r.id,
                    "direction": direction,
                    "previous": prev[0],
                    "current": cur[0],
                    "unit": cur[1],
                    "previous_date": old_panel.collected_date,
                }
            )
            break
    return changes
