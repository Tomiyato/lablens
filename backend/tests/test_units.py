import pytest

from backend.units import (
    ANALYTES,
    canonical_unit,
    convert,
    normalize_unit,
    parse_number,
    parse_range,
    resolve_key,
)

REQUIRED_KEYS = """hemoglobin hematocrit rbc wbc platelets mcv mch ferritin iron transferrin_saturation vitamin_b12
folate vitamin_d glucose hba1c total_cholesterol ldl hdl triglycerides creatinine urea alt ast bilirubin_total tsh
ft4 crp esr sodium potassium calcium magnesium uric_acid""".split()


def test_required_keys_present():
    missing = [k for k in REQUIRED_KEYS if k not in ANALYTES]
    assert missing == []


@pytest.mark.parametrize(
    "key,value,unit,expected,std_unit",
    [
        ("glucose", 99, "mg/dL", 99 / 18.016, "mmol/L"),
        ("glucose", 5.4, "ммоль/л", 5.4, "mmol/L"),
        ("total_cholesterol", 212, "mg/dL", 212 / 38.67, "mmol/L"),
        ("ldl", 135, "mg/dl", 135 / 38.67, "mmol/L"),
        ("triglycerides", 150, "mg/dL", 150 / 88.57, "mmol/L"),
        ("creatinine", 0.9, "mg/dL", 0.9 * 88.42, "umol/L"),
        ("hemoglobin", 13.5, "g/dL", 135.0, "g/L"),
        ("hemoglobin", 118, "г/л", 118.0, "g/L"),
        ("vitamin_d", 18, "ng/mL", 18 * 2.496, "nmol/L"),
        ("vitamin_d", 18, "нг/мл", 18 * 2.496, "nmol/L"),
        ("ferritin", 8.2, "ng/mL", 8.2, "ng/mL"),
        ("ferritin", 8.2, "мкг/л", 8.2, "ng/mL"),
        ("ferritin", 8.2, "µg/L", 8.2, "ng/mL"),
        ("vitamin_b12", 400, "pg/mL", 400 * 0.7378, "pmol/L"),
        ("wbc", 6.1, "×10⁹/л", 6.1, "10^9/L"),
        ("wbc", 6.1, "K/uL", 6.1, "10^9/L"),
        ("platelets", 250, "тыс/мкл", 250, "10^9/L"),
        ("rbc", 4.5, "млн/мкл", 4.5, "10^12/L"),
        ("tsh", 2.1, "мкМЕ/мл", 2.1, "mIU/L"),
        ("hba1c", 48, "mmol/mol", 48 * 0.09148 + 2.152, "%"),
        ("calcium", 9.4, "mg/dL", 9.4 * 0.2495, "mmol/L"),
    ],
)
def test_conversions(key, value, unit, expected, std_unit):
    std, su = convert(key, value, unit)
    assert su == std_unit
    assert std == pytest.approx(expected, rel=1e-3)


def test_unknown_unit_is_never_guessed():
    assert convert("glucose", 5.0, "furlongs") is None
    assert convert("glucose", 5.0, None) is None
    assert convert("hemoglobin", 8.0, "mmol/L") is None  # not in the table -> no conversion


def test_unknown_key_or_value():
    assert convert(None, 5.0, "mg/dL") is None
    assert convert("not_a_key", 5.0, "mg/dL") is None
    assert convert("glucose", None, "mg/dL") is None


def test_canonical_units():
    assert canonical_unit("glucose") == "mmol/L"
    assert canonical_unit("ferritin") == "ng/mL"
    assert canonical_unit("nope") is None


@pytest.mark.parametrize(
    "raw,norm",
    [
        ("10⁹/л", "10^9/l"),
        ("x10^9/L", "10^9/l"),
        ("10*9/л", "10^9/l"),
        ("10^12/л", "10^12/l"),
        ("г/дл", "g/dl"),
        ("мкмоль/л", "umol/l"),
        ("мм/ч", "mm/h"),
        ("фл", "fl"),
        ("Ед/л", "u/l"),
        ("mEq/L", "mmol/l"),
        ("  ", None),
        (None, None),
    ],
)
def test_normalize_unit(raw, norm):
    assert normalize_unit(raw) == norm


@pytest.mark.parametrize(
    "name,key",
    [
        ("Ферритин", "ferritin"),
        ("Гемоглобин (HGB)", "hemoglobin"),
        ("HGB", "hemoglobin"),
        ("Тромбоциты (PLT)", "platelets"),
        ("Витамин D (25-OH)", "vitamin_d"),
        ("25-OH Vitamin D", "vitamin_d"),
        ("Glucose, Fasting", "glucose"),
        ("Глюкоза", "glucose"),
        ("Cholesterol, Total", "total_cholesterol"),
        ("LDL Cholesterol Calc", "ldl"),
        ("Эритроциттер", "rbc"),
        ("Лейкоциттер", "wbc"),
        ("D дәрумені", "vitamin_d"),
        ("Несеп қышқылы", "uric_acid"),
        ("СОЭ", "esr"),
        ("Something unknown", None),
        ("", None),
    ],
)
def test_resolve_key(name, key):
    assert resolve_key(name) == key


def test_resolve_key_falls_back_to_english_name():
    assert resolve_key("Феррит. сыв.", "Ferritin") == "ferritin"


@pytest.mark.parametrize(
    "text,value",
    [("8.2", 8.2), ("8,2", 8.2), (" 145 ", 145.0), ("1 250", 1250.0), ("-1.5", -1.5),
     ("<0.5", None), ("negative", None), ("1+", None), ("", None), (None, None)],
)
def test_parse_number(text, value):
    assert parse_number(text) == value


@pytest.mark.parametrize(
    "text,rng",
    [
        ("10–120", (10.0, 120.0)),
        ("3,5 - 5,1", (3.5, 5.1)),
        ("< 5.2", (None, 5.2)),
        ("<=5.2", (None, 5.2)),
        ("> 30", (30.0, None)),
        ("до 5,2", (None, 5.2)),
        ("30 - 100 ng/mL", (30.0, 100.0)),
        ("negative", (None, None)),
        ("M: 130-170; F: 120-150", (None, None)),
        (None, (None, None)),
    ],
)
def test_parse_range(text, rng):
    assert parse_range(text) == rng
