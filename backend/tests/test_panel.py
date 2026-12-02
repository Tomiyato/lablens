import pytest

from backend.panel import (
    compute_changes,
    compute_flag,
    enrich_result,
    merge_readings,
    row_to_result,
    values_agree,
)
from backend.schemas import ExtractedPanel, ExtractedRow, Panel, Result


def row(name, value_text, unit=None, ref_text=None, **kw):
    return ExtractedRow(name=name, value_text=value_text, unit=unit, ref_text=ref_text, **kw)


# ---------------------------------------------------------------- flags


@pytest.mark.parametrize(
    "value,low,high,printed,flag",
    [
        (8.2, 10, 120, None, "low"),
        (130, 10, 120, None, "high"),
        (50, 10, 120, None, "normal"),
        (10, 10, 120, None, "normal"),  # bounds are inclusive
        (120, 10, 120, None, "normal"),
        (6.0, None, 5.2, None, "high"),
        (4.0, None, 5.2, None, "normal"),
        (25, 30, None, None, "low"),
        (8.2, 10, 120, "high", "low"),  # code wins over the printed flag
        (None, 10, 120, "high", "high"),  # no value -> printed flag
        (8.2, None, None, "low", "low"),  # no range -> printed flag
        (8.2, None, None, None, "unknown"),
        (None, None, None, None, "unknown"),
    ],
)
def test_compute_flag(value, low, high, printed, flag):
    assert compute_flag(value, low, high, printed) == flag


def test_row_to_result_parses_printed_text():
    r = row_to_result(row("Ферритин", "8,2", "нг/мл", "10–120", display_name_en="Ferritin"), "r1")
    assert r.id == "r1"
    assert r.key == "ferritin"
    assert r.display_name_en == "Ferritin"
    assert r.value == 8.2 and r.value_text == "8,2"
    assert (r.ref_low, r.ref_high) == (10.0, 120.0)
    assert r.flag == "low"
    assert (r.std_value, r.std_unit) == (8.2, "ng/mL")


def test_row_to_result_ignores_model_bounds_without_printed_range():
    r = row_to_result(row("Glucose", "99", "mg/dL", None, ref_low=70, ref_high=99), "r1")
    assert (r.ref_low, r.ref_high) == (None, None)
    assert r.flag == "unknown"
    assert r.std_value == pytest.approx(5.495, rel=1e-3)


def test_row_to_result_uses_model_bounds_when_printed_range_unparseable():
    r = row_to_result(row("Hb", "118", "g/L", "F 120-150 / M 130-170", ref_low=120, ref_high=150), "r1")
    assert (r.ref_low, r.ref_high) == (120, 150)
    assert r.flag == "low"


def test_non_numeric_value():
    r = row_to_result(row("HBsAg", "negative", None, "negative", printed_flag="normal"), "r1")
    assert r.value is None and r.value_text == "negative"
    assert r.flag == "normal"
    assert r.key is None


def test_unknown_analyte_kept_with_model_english_name():
    r = row_to_result(row("Нейтрофилы сегм.", "55", "%", "47-72", display_name_en="Segmented neutrophils"), "r1")
    assert r.key is None
    assert r.display_name_en == "Segmented neutrophils"
    assert r.flag == "normal"
    assert r.std_value is None


def test_analyte_key_from_model_used_only_as_last_resort():
    r = row_to_result(row("Fe++ serum (photometry)", "12", "мкмоль/л", "9-30", analyte_key="iron"), "r1")
    assert r.key == "iron"


# ---------------------------------------------------------------- comparison


@pytest.mark.parametrize(
    "a,b,agree",
    [
        ("8.2", "8.2", True),
        ("8,2", "8.2", True),
        ("100", "100.9", True),  # within 1 %
        ("100", "101.5", False),
        ("8.2", "8.7", False),
        ("0", "0", True),
        ("negative", "Negative", True),
        ("negative", "positive", False),
        ("<0.5", "< 0.5", True),
        ("8.2", "negative", False),
    ],
)
def test_values_agree(a, b, agree):
    assert values_agree(a, b) is agree


def test_values_agree_across_units():
    # 99 mg/dL glucose == 5.5 mmol/L (within 1 %)
    assert values_agree("99", "5.5", "mg/dL", "mmol/L", "glucose")
    assert not values_agree("99", "6.5", "mg/dL", "mmol/L", "glucose")


def test_merge_statuses():
    primary = ExtractedPanel(
        lab_name="Invitro",
        collected_date="2026-11-20",
        source_language="ru",
        results=[
            row("Ферритин", "8,2", "нг/мл", "10–120"),
            row("Гемоглобин (HGB)", "118", "г/л", "120-150"),
            row("Витамин D (25-OH)", "18", "нг/мл", "30-100"),
            row("Нейтрофилы сегм.", "55", "%", "47-72"),
        ],
        warnings=["Edge of page is cut off"],
    )
    verifier = ExtractedPanel(
        results=[
            row("Ферритин", "8.2", "нг/мл"),  # agree
            row("Hemoglobin", "116", "г/л"),  # same key, different value -> mismatch
            row("нейтрофилы  сегм.", "55", "%"),  # unknown key, matched by normalised name
            row("СОЭ", "12", "мм/ч"),  # only the verifier saw this
        ]
    )
    panel = merge_readings(primary, verifier, "gemini")
    by = {r.name: r for r in panel.results}
    assert [r.id for r in panel.results] == ["r1", "r2", "r3", "r4"]
    assert by["Ферритин"].verify.status == "agree"
    assert by["Ферритин"].verify.verifier_value == "8.2"
    assert by["Гемоглобин (HGB)"].verify.status == "mismatch"
    assert by["Гемоглобин (HGB)"].verify.verifier_value == "116"
    assert by["Витамин D (25-OH)"].verify.status == "missing_in_verifier"
    assert by["Витамин D (25-OH)"].verify.verifier_value is None
    assert by["Нейтрофилы сегм."].verify.status == "agree"
    assert panel.verifier == "gemini"
    assert panel.warnings[0] == "Edge of page is cut off"
    assert any("СОЭ" in w for w in panel.warnings)
    assert panel.lab_name == "Invitro" and panel.collected_date == "2026-11-20"


def test_merge_duplicate_keys_consumed_once():
    primary = ExtractedPanel(results=[row("Glucose", "5.1", "mmol/L"), row("Glucose", "7.9", "mmol/L")])
    verifier = ExtractedPanel(results=[row("Glucose", "5.1", "mmol/L")])
    panel = merge_readings(primary, verifier, "claude")
    assert [r.verify.status for r in panel.results] == ["agree", "missing_in_verifier"]


def test_merge_without_verifier():
    primary = ExtractedPanel(results=[row("Glucose", "5.1", "mmol/L", "3.9-5.5")])
    panel = merge_readings(primary, None, "none")
    assert panel.verifier == "none"
    assert panel.results[0].verify.status == "unverified"
    assert panel.results[0].verify.verifier_value is None


def test_merge_empty_reading_warns():
    panel = merge_readings(ExtractedPanel(), None, "none")
    assert panel.results == []
    assert panel.warnings


# ---------------------------------------------------------------- user edits and trends


def test_enrich_recomputes_after_user_edit():
    edited = Result(
        id="r1", name="Ферритин", key=None, value=25.0, value_text="25", unit="нг/мл",
        ref_low=10, ref_high=120, ref_text="10–120", flag="low",
    )
    r = enrich_result(edited)
    assert r.key == "ferritin"
    assert r.flag == "normal"
    assert r.std_value == 25.0


def test_enrich_parses_value_text_when_value_missing():
    r = enrich_result(Result(id="r1", name="Glucose", value_text="110", unit="mg/dL", ref_text="70-99"))
    assert r.value == 110.0 and r.flag == "high"
    assert r.std_unit == "mmol/L"


def _panel(date, **values):
    units = {"ferritin": "ng/mL", "vitamin_d": "ng/mL", "glucose": "mg/dL", "hemoglobin": "g/L"}
    results = [
        Result(id=f"r{i}", name=k, key=k, value=v, value_text=str(v), unit=units[k])
        for i, (k, v) in enumerate(values.items(), 1)
    ]
    from backend.panel import enrich_panel

    return enrich_panel(Panel(collected_date=date, results=results))


def test_compute_changes_uses_newest_earlier_panel():
    current = _panel("2026-11-20", ferritin=8.2, vitamin_d=35, hemoglobin=120)
    history = [
        _panel("2026-05-10", ferritin=15, vitamin_d=18),
        _panel("2025-12-01", ferritin=30, vitamin_d=12, hemoglobin=121),
    ]
    ch = {c["key"]: c for c in compute_changes(current, history)}
    assert ch["ferritin"]["direction"] == "down"
    assert ch["ferritin"]["previous_date"] == "2026-05-10"
    assert ch["vitamin_d"]["direction"] == "up"
    assert ch["hemoglobin"]["direction"] == "stable"
    assert ch["hemoglobin"]["previous_date"] == "2025-12-01"


def test_compute_changes_compares_in_canonical_units():
    current = _panel("2026-11-20", glucose=99)  # mg/dL -> 5.50 mmol/L
    old = Panel(
        collected_date="2026-01-01",
        results=[Result(id="r1", name="Глюкоза", key="glucose", value=5.4, value_text="5,4", unit="ммоль/л")],
    )
    from backend.panel import enrich_panel

    ch = compute_changes(current, [enrich_panel(old)])
    assert ch[0]["direction"] == "stable"
    assert ch[0]["unit"] == "mmol/L"


def test_compute_changes_no_history():
    assert compute_changes(_panel("2026-11-20", ferritin=8.2), []) == []
