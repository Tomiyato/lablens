import pytest

from backend import critical
from backend.panel import fill_std
from backend.schemas import Result


def res(rid, key, value, unit, name="Test"):
    return fill_std(Result(id=rid, name=name, key=key, value=value, value_text=str(value), unit=unit))


@pytest.mark.parametrize(
    "key,value,unit,level",
    [
        ("potassium", 6.5, "mmol/L", "urgent"),
        ("potassium", 2.5, "mmol/L", "urgent"),
        ("potassium", 4.2, "mmol/L", None),
        ("sodium", 118, "mmol/L", "urgent"),
        ("sodium", 140, "mmol/L", None),
        ("glucose", 2.5, "mmol/L", "urgent"),
        ("glucose", 27, "mmol/L", "urgent"),
        ("glucose", 12.0, "mmol/L", "soon"),
        ("glucose", 5.1, "mmol/L", None),
        ("glucose", 500, "mg/dL", "urgent"),  # 27.8 mmol/L after conversion
        ("glucose", 92, "mg/dL", None),
        ("hemoglobin", 65, "g/L", "urgent"),
        ("hemoglobin", 6.5, "g/dL", "urgent"),
        ("hemoglobin", 85, "g/L", "soon"),
        ("hemoglobin", 118, "g/L", None),
        ("platelets", 15, "10^9/L", "urgent"),
        ("platelets", 1200, "10^9/L", "urgent"),
        ("platelets", 40, "10^9/L", "soon"),
        ("wbc", 1.0, "10^9/L", "urgent"),
        ("wbc", 60, "10^9/L", "urgent"),
        ("creatinine", 650, "umol/L", "urgent"),
        ("calcium", 1.5, "mmol/L", "urgent"),
        ("calcium", 3.5, "mmol/L", "urgent"),
        ("ferritin", 2.0, "ng/mL", None),  # no rule for ferritin
    ],
)
def test_levels(key, value, unit, level):
    r = res("r1", key, value, unit)
    flags = critical.check([r])
    if level is None:
        assert flags == []
    else:
        assert len(flags) == 1
        assert flags[0].level == level
        assert flags[0].source == "rule"
        assert flags[0].result_id == "r1"


def test_unknown_unit_never_triggers():
    r = res("r1", "potassium", 9.9, "weird-unit")
    assert r.std_value is None
    assert critical.check([r]) == []


def test_non_numeric_never_triggers():
    r = Result(id="r1", name="K", key="potassium", value=None, value_text="hemolysed", unit="mmol/L")
    assert critical.check([fill_std(r)]) == []


def test_messages_localised_and_urgent_first():
    rs = [res("r1", "glucose", 12.0, "mmol/L", "Глюкоза"), res("r2", "potassium", 6.8, "mmol/L", "Калий")]
    en = critical.check(rs, "en")
    assert [f.result_id for f in en] == ["r2", "r1"]
    assert "today" in en[0].message
    ru = critical.check(rs, "ru")
    assert "сегодня" in ru[0].message and "Калий" in ru[0].message
    kk = critical.check(rs, "kk")
    assert "Бүгін" in kk[0].message
    assert critical.check(rs, "xx")[0].message == en[0].message
