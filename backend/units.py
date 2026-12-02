"""Deterministic analyte normalisation and unit conversion.

Everything here is plain code on purpose: the LLM reads the form, but deciding
*which* analyte a row is and converting its unit must be reproducible and
auditable. Rules:

* An analyte key is resolved only from the alias table (EN / RU / KK).
* A unit is converted only when the (key, unit) pair is in the table.
  Unknown units are never guessed: ``convert`` returns ``None``.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

# --------------------------------------------------------------------------
# Unit normalisation
# --------------------------------------------------------------------------

# Cyrillic unit spellings -> Latin. Order matters: longest first.
_CYR_UNIT_TOKENS: list[tuple[str, str]] = [
    ("тыс", "10^3"),
    ("млн", "10^6"),
    ("сағат", "h"),  # Kazakh "hour"
    ("сағ", "h"),
    ("мкмоль", "umol"),
    ("ммоль", "mmol"),
    ("нмоль", "nmol"),
    ("пмоль", "pmol"),
    ("моль", "mol"),
    ("мкме", "uiu"),
    ("мкед", "uiu"),
    ("мме", "miu"),
    ("мед", "miu"),
    ("мкг", "ug"),
    ("мкл", "ul"),
    ("кл", ""),  # "клеток" in "10^9 кл/л"
    ("мкм", "um"),
    ("мкат", "ukat"),
    ("мг", "mg"),
    ("нг", "ng"),
    ("пг", "pg"),
    ("фл", "fl"),
    ("дл", "dl"),
    ("мл", "ml"),
    ("мм", "mm"),
    ("час", "h"),
    ("ч", "h"),
    ("ме", "iu"),
    ("ед", "u"),
    ("г", "g"),
    ("л", "l"),
]


def normalize_unit(unit: str | None) -> str | None:
    """Return a canonical lowercase spelling of a printed unit, or None."""
    if unit is None:
        return None
    u = unicodedata.normalize("NFKC", str(unit)).strip().lower()
    if not u:
        return None
    u = u.replace("µ", "u").replace("μ", "u")
    # NFKC already turned superscripts into digits: "10⁹/л" -> "109/л", "мм³" -> "мм3"
    u = re.sub(r"клеток|кл\.", "", u)
    for cyr, lat in _CYR_UNIT_TOKENS:
        u = u.replace(cyr, lat)
    u = u.replace(" ", "")
    u = u.replace("×", "x").replace("*", "^")
    # 10e9, 10^9, x10^9, 10**9 -> 10^9
    u = re.sub(r"x?10(?:\^|e)\^?(\d+)", r"10^\1", u)
    # NFKC turns 10⁹ into "109" / 10¹² into "1012" - only right after an x or at start
    u = re.sub(r"^x?10(9|12|6|3)(?=/)", r"10^\1", u)
    u = u.lstrip("x")
    u = u.replace("/литр", "/l").replace("/liter", "/l").replace("/litre", "/l")
    u = u.replace("mcg", "ug").replace("mcl", "ul").replace("mcmol", "umol")
    u = u.replace("μ", "u")
    aliases = {
        "k/ul": "10^3/ul",
        "thou/ul": "10^3/ul",
        "thous/ul": "10^3/ul",
        "10^3/mm^3": "10^3/ul",
        "10^3/mm3": "10^3/ul",
        "10^6/mm3": "10^6/ul",
        "um3": "fl",
        "m/ul": "10^6/ul",
        "mil/ul": "10^6/ul",
        "10^6/mm^3": "10^6/ul",
        "meq/l": "mmol/l",
        "mu/l": "miu/l",
        "mme/l": "miu/l",
        "uiu/ml": "miu/l",  # 1 µIU/mL == 1 mIU/L
        "uu/ml": "miu/l",
        "iu/l": "u/l",
        "um^3": "fl",
        "mm/hr": "mm/h",
        "mm/hour": "mm/h",
        "ug/l": "ng/ml",  # 1 µg/L == 1 ng/mL
        "ng/l": "pg/ml",  # 1 ng/L == 1 pg/mL
        "l/l": "l/l",
        "percent": "%",
    }
    return aliases.get(u, u)


# --------------------------------------------------------------------------
# Analyte table
# --------------------------------------------------------------------------


@dataclass(frozen=True)
class Analyte:
    key: str
    name_en: str
    unit: str  # canonical unit, display spelling
    # normalised unit -> (factor, offset): canonical = value * factor + offset
    conversions: dict[str, tuple[float, float]]
    aliases: tuple[str, ...] = field(default_factory=tuple)


def _f(factor: float, offset: float = 0.0) -> tuple[float, float]:
    return (factor, offset)


ANALYTES: dict[str, Analyte] = {}


def _add(key: str, name_en: str, unit: str, conversions: dict[str, tuple[float, float]], aliases: list[str]) -> None:
    conv = {normalize_unit(unit): _f(1.0)}
    conv.update({normalize_unit(k): v for k, v in conversions.items()})
    ANALYTES[key] = Analyte(key, name_en, unit, conv, tuple(aliases))


# Blood count
_add("hemoglobin", "Hemoglobin", "g/L", {"g/dL": _f(10.0)},
     ["hemoglobin", "haemoglobin", "hgb", "hb", "гемоглобин", "hemoglobin hgb"])
_add("hematocrit", "Hematocrit", "%", {"L/L": _f(100.0)},
     ["hematocrit", "haematocrit", "hct", "гематокрит"])
_add("rbc", "Red blood cells (RBC)", "10^12/L", {"10^6/uL": _f(1.0)},
     ["rbc", "red blood cells", "red blood cell count", "erythrocytes", "эритроциты", "эритроциттер"])
_add("wbc", "White blood cells (WBC)", "10^9/L", {"10^3/uL": _f(1.0), "/uL": _f(0.001)},
     ["wbc", "white blood cells", "white blood cell count", "leukocytes", "leucocytes", "лейкоциты", "лейкоциттер"])
_add("platelets", "Platelets", "10^9/L", {"10^3/uL": _f(1.0), "/uL": _f(0.001)},
     ["platelets", "plt", "platelet count", "thrombocytes", "тромбоциты", "тромбоциттер"])
_add("mcv", "Mean corpuscular volume (MCV)", "fL", {},
     ["mcv", "mean corpuscular volume", "средний объем эритроцита", "средний объем эритроцитов",
      "эритроциттің орташа көлемі"])
_add("mch", "Mean corpuscular hemoglobin (MCH)", "pg", {},
     ["mch", "mean corpuscular hemoglobin", "среднее содержание гемоглобина в эритроците",
      "среднее содержание hb в эритроците", "эритроциттегі гемоглобиннің орташа мөлшері"])
_add("mchc", "Mean corpuscular hemoglobin concentration (MCHC)", "g/L", {"g/dL": _f(10.0)},
     ["mchc", "mean corpuscular hemoglobin concentration",
      "средняя концентрация гемоглобина в эритроците", "средняя концентрация hb в эритроците"])
_add("esr", "Erythrocyte sedimentation rate (ESR)", "mm/h", {},
     ["esr", "erythrocyte sedimentation rate", "sed rate", "соэ", "скорость оседания эритроцитов",
      "этж", "эритроциттердің тұну жылдамдығы"])

# Iron and vitamins
_add("ferritin", "Ferritin", "ng/mL", {"pmol/L": _f(1 / 2.247)},
     ["ferritin", "serum ferritin", "ферритин"])
_add("iron", "Iron", "umol/L", {"ug/dL": _f(0.1791)},
     ["iron", "serum iron", "fe", "железо", "железо сывороточное", "сывороточное железо", "темір",
      "сарысулық темір"])
_add("transferrin_saturation", "Transferrin saturation", "%", {},
     ["transferrin saturation", "tsat", "iron saturation", "коэффициент насыщения трансферрина железом",
      "насыщение трансферрина", "коэффициент насыщения трансферрина", "трансферриннің қанығуы"])
_add("vitamin_b12", "Vitamin B12", "pmol/L", {"pg/mL": _f(0.7378)},
     ["vitamin b12", "b12", "cobalamin", "cyanocobalamin", "витамин b12", "витамин в12", "кобаламин",
      "цианокобаламин", "b12 дәрумені", "в12 дәрумені"])
_add("folate", "Folate", "nmol/L", {"ng/mL": _f(2.266)},
     ["folate", "folic acid", "serum folate", "фолиевая кислота", "фолаты", "фолат", "фолий қышқылы"])
_add("vitamin_d", "Vitamin D (25-OH)", "nmol/L", {"ng/mL": _f(2.496)},
     ["vitamin d", "25-oh vitamin d", "25 oh vitamin d", "25-hydroxyvitamin d", "25(oh)d", "25 oh d",
      "vitamin d 25-oh", "vitamin d, 25-hydroxy", "vitamin d 25 hydroxy", "витамин d", "витамин д",
      "витамин d (25-oh)", "25-oh витамин d", "25-он витамин d", "витамин d 25-oh", "d дәрумені",
      "25-oh d дәрумені"])

# Metabolic
_add("glucose", "Glucose", "mmol/L", {"mg/dL": _f(1 / 18.016)},
     ["glucose", "fasting glucose", "glucose fasting", "glucose, fasting", "blood glucose", "плазменная глюкоза",
      "glucose serum", "глюкоза", "глюкоза натощак", "глюкоза в крови", "глюкоза плазмы", "қандағы глюкоза",
      "аш қарындағы глюкоза"])
_add("hba1c", "HbA1c", "%", {"mmol/mol": _f(0.09148, 2.152)},
     ["hba1c", "hemoglobin a1c", "haemoglobin a1c", "glycated hemoglobin", "glycohemoglobin", "a1c",
      "гликированный гемоглобин", "гликозилированный гемоглобин", "гликирленген гемоглобин"])
_add("total_cholesterol", "Total cholesterol", "mmol/L", {"mg/dL": _f(1 / 38.67)},
     ["total cholesterol", "cholesterol", "cholesterol total", "cholesterol, total", "chol",
      "холестерин", "холестерин общий", "общий холестерин", "жалпы холестерин"])
_add("ldl", "LDL cholesterol", "mmol/L", {"mg/dL": _f(1 / 38.67)},
     ["ldl", "ldl cholesterol", "ldl-c", "ldl c", "ldl-cholesterol", "ldl chol calc", "ldl cholesterol calc",
      "лпнп", "холестерин лпнп", "холестерин-лпнп", "липопротеины низкой плотности",
      "тығыздығы төмен липопротеидтер"])
_add("hdl", "HDL cholesterol", "mmol/L", {"mg/dL": _f(1 / 38.67)},
     ["hdl", "hdl cholesterol", "hdl-c", "hdl c", "hdl-cholesterol", "лпвп", "холестерин лпвп",
      "холестерин-лпвп", "липопротеины высокой плотности", "тығыздығы жоғары липопротеидтер"])
_add("triglycerides", "Triglycerides", "mmol/L", {"mg/dL": _f(1 / 88.57)},
     ["triglycerides", "triglyceride", "tg", "trig", "триглицериды", "триглицеридтер"])
_add("creatinine", "Creatinine", "umol/L", {"mg/dL": _f(88.42)},
     ["creatinine", "serum creatinine", "creat", "креатинин"])
_add("urea", "Urea", "mmol/L", {"mg/dL": _f(0.1665)},
     ["urea", "serum urea", "мочевина", "несепнәр"])
_add("bun", "Blood urea nitrogen (BUN)", "mg/dL", {},
     ["bun", "blood urea nitrogen", "urea nitrogen", "азот мочевины"])
_add("uric_acid", "Uric acid", "umol/L", {"mg/dL": _f(59.48)},
     ["uric acid", "urate", "мочевая кислота", "несеп қышқылы"])

# Liver
_add("alt", "ALT", "U/L", {"ukat/L": _f(60.0)},
     ["alt", "alt (sgpt)", "sgpt", "alanine aminotransferase", "alanine transaminase", "алт",
      "аланинаминотрансфераза", "аланинаминотрансфераза (алт)"])
_add("ast", "AST", "U/L", {"ukat/L": _f(60.0)},
     ["ast", "ast (sgot)", "sgot", "aspartate aminotransferase", "aspartate transaminase", "аст",
      "аспартатаминотрансфераза", "аспартатаминотрансфераза (аст)"])
_add("bilirubin_total", "Total bilirubin", "umol/L", {"mg/dL": _f(17.1)},
     ["total bilirubin", "bilirubin total", "bilirubin, total", "bilirubin", "tbil", "билирубин общий",
      "общий билирубин", "билирубин", "жалпы билирубин"])

# Thyroid, inflammation
_add("tsh", "TSH", "mIU/L", {},
     ["tsh", "thyroid stimulating hormone", "thyrotropin", "ттг", "тиреотропный гормон",
      "тиреотропты гормон"])
_add("ft4", "Free T4", "pmol/L", {"ng/dL": _f(12.87)},
     ["free t4", "ft4", "t4 free", "free thyroxine", "thyroxine free", "т4 свободный", "свободный т4",
      "тироксин свободный", "свободный тироксин", "бос т4", "бос тироксин"])
_add("crp", "C-reactive protein (CRP)", "mg/L", {"mg/dL": _f(10.0)},
     ["crp", "c-reactive protein", "c reactive protein", "hs-crp", "срб", "с-реактивный белок",
      "c-реактивный белок", "с-реактивті ақуыз"])

# Electrolytes
_add("sodium", "Sodium", "mmol/L", {},
     ["sodium", "na", "na+", "натрий"])
_add("potassium", "Potassium", "mmol/L", {},
     ["potassium", "k", "k+", "калий"])
_add("calcium", "Calcium", "mmol/L", {"mg/dL": _f(0.2495)},
     ["calcium", "total calcium", "calcium total", "ca", "кальций", "кальций общий", "общий кальций",
      "жалпы кальций"])
_add("magnesium", "Magnesium", "mmol/L", {"mg/dL": _f(0.4114)},
     ["magnesium", "mg", "магний"])


# --------------------------------------------------------------------------
# Name normalisation and lookup
# --------------------------------------------------------------------------


def normalize_name(name: str | None) -> str:
    """Casefold, unify ё/е and dashes, drop punctuation except +-(), collapse spaces."""
    if not name:
        return ""
    s = unicodedata.normalize("NFKC", str(name)).casefold()
    s = s.replace("ё", "е").replace("–", "-").replace("—", "-")
    # Latin look-alikes inside Cyrillic words are common in OCR; keep both forms in aliases instead
    s = re.sub(r"[,;:*\"'`]", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" .")
    return s


_ALIAS_INDEX: dict[str, str] = {}
for _a in ANALYTES.values():
    _ALIAS_INDEX[normalize_name(_a.key.replace("_", " "))] = _a.key
    _ALIAS_INDEX[normalize_name(_a.name_en)] = _a.key
    for _alias in _a.aliases:
        _ALIAS_INDEX[normalize_name(_alias)] = _a.key


def _candidates(name: str) -> list[str]:
    n = normalize_name(name)
    out = [n]
    # "Гемоглобин (HGB)" -> "гемоглобин", "hgb"
    inside = re.findall(r"\(([^)]*)\)", n)
    outside = re.sub(r"\([^)]*\)", " ", n)
    outside = re.sub(r"\s+", " ", outside).strip()
    if outside:
        out.append(outside)
    out.extend(i.strip() for i in inside if i.strip())
    # "Glucose / Глюкоза" -> each side
    for sep in ("/", " - "):
        if sep in n:
            out.extend(p.strip() for p in n.split(sep) if p.strip())
    return out


def resolve_key(*names: str | None) -> str | None:
    """Map printed names (tried in order) to an analyte key, or None if unknown."""
    for name in names:
        if not name:
            continue
        for cand in _candidates(name):
            key = _ALIAS_INDEX.get(cand)
            if key:
                return key
    return None


def display_name_en(key: str | None) -> str | None:
    return ANALYTES[key].name_en if key in ANALYTES else None


def canonical_unit(key: str | None) -> str | None:
    return ANALYTES[key].unit if key in ANALYTES else None


def convert(key: str | None, value: float | None, unit: str | None) -> tuple[float, str] | None:
    """Convert a value to the canonical unit for ``key``.

    Returns ``(std_value, std_unit)`` or ``None`` when the analyte or unit is
    unknown. Never guesses.
    """
    if key not in ANALYTES or value is None or unit is None:
        return None
    analyte = ANALYTES[key]
    nu = normalize_unit(unit)
    rule = analyte.conversions.get(nu)
    if rule is None:
        return None
    factor, offset = rule
    std = value * factor + offset
    return (round(std, 4), analyte.unit)


def units_equivalent(key: str | None, unit_a: str | None, unit_b: str | None) -> bool:
    """True when both units mean the same thing (after normalisation)."""
    if unit_a is None or unit_b is None:
        return unit_a is None and unit_b is None
    return normalize_unit(unit_a) == normalize_unit(unit_b)


# --------------------------------------------------------------------------
# Number / range parsing (copy-as-printed text -> numbers)
# --------------------------------------------------------------------------

_NUM = r"[-+]?\d+(?:[.,]\d+)?"


def parse_number(text: str | None) -> float | None:
    """Parse a plain printed number ("8.2", "8,2", " 145 ", "1 250").

    Qualified or non-numeric values ("<0.5", "negative", "1+") return None:
    they are kept as text and never turned into a guessed number.
    """
    if text is None:
        return None
    s = unicodedata.normalize("NFKC", str(text)).strip().replace("\u2212", "-")
    s = re.sub(r"(?<=\d)[ \u00a0\u202f](?=\d{3}(?!\d))", "", s)  # thousands separators
    if not re.fullmatch(_NUM, s):
        return None
    return float(s.replace(",", "."))


def parse_range(text: str | None) -> tuple[float | None, float | None]:
    """Parse a printed reference range into (low, high).

    Handles "10–120", "3,5 - 5,1", "< 5.2", "<=5.2", "> 30", "до 5.2", "от 30",
    "up to 40", "more than 30". Returns (None, None) when unclear.
    """
    if not text:
        return (None, None)
    s = unicodedata.normalize("NFKC", str(text)).strip().casefold()
    s = s.replace("−", "-").replace("–", "-").replace("—", "-").replace("≤", "<=").replace("≥", ">=")
    m = re.fullmatch(rf"\s*({_NUM})\s*(?:-|\.\.\.|\.\.|to|до)\s*({_NUM})\s*[^\d]*", s)
    if m:
        lo, hi = (float(m.group(1).replace(",", ".")), float(m.group(2).replace(",", ".")))
        if lo <= hi:
            return (lo, hi)
        return (None, None)
    m = re.fullmatch(rf"\s*(?:<=?|до|up to|less than|менее|меньше|below)\s*({_NUM})\s*[^\d]*", s)
    if m:
        return (None, float(m.group(1).replace(",", ".")))
    m = re.fullmatch(rf"\s*(?:>=?|от|более|больше|over|more than|above|greater than)\s*({_NUM})\s*[^\d]*", s)
    if m:
        return (float(m.group(1).replace(",", ".")), None)
    return (None, None)
