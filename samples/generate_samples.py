"""Generate synthetic lab report images for demos and tests.

All people, labs, addresses and values are fictional. Every image is marked
"SAMPLE — synthetic data".

Run from the project root:
    .venv\\Scripts\\python samples\\generate_samples.py
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent
W, H = 1240, 1754  # A4 at 150 dpi

FONT_DIRS = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts", Path("/usr/share/fonts/truetype/dejavu")]
FONT_FILES = {
    "regular": ["arial.ttf", "DejaVuSans.ttf"],
    "bold": ["arialbd.ttf", "DejaVuSans-Bold.ttf"],
}


def font(kind: str, size: int) -> ImageFont.FreeTypeFont:
    for d in FONT_DIRS:
        for name in FONT_FILES[kind]:
            p = d / name
            if p.exists():
                return ImageFont.truetype(str(p), size)
    sys.exit("No Cyrillic-capable TTF font found (Arial or DejaVu Sans).")


INK = (25, 30, 40)
MUTED = (95, 105, 120)
LINE = (190, 196, 205)
STRIPE = (243, 246, 250)
ACCENT = (20, 95, 140)
WATERMARK = (200, 40, 40)


def draw_watermark(img: Image.Image, text: str, top: int, bottom: int) -> Image.Image:
    """Diagonal watermark in the blank area between the table and the footer,
    so it never covers a value."""
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    f = font("bold", 92)
    tw = d.textlength(text, font=f)
    tile = Image.new("RGBA", (int(tw) + 40, 130), (0, 0, 0, 0))
    ImageDraw.Draw(tile).text((20, 10), text, font=f, fill=WATERMARK + (38,))
    tile = tile.rotate(20, expand=True)
    if bottom - top < tile.height:
        tile = tile.resize((int(tile.width * (bottom - top) / tile.height), bottom - top))
    layer.alpha_composite(tile, ((W - tile.width) // 2, top + (bottom - top - tile.height) // 2))
    return Image.alpha_composite(img.convert("RGBA"), layer).convert("RGB")


def render(spec: dict, path: Path) -> None:
    img = Image.new("RGB", (W, H), (255, 255, 255))
    d = ImageDraw.Draw(img)
    f_title = font("bold", 40)
    f_h = font("bold", 24)
    f = font("regular", 23)
    f_small = font("regular", 19)
    f_banner = font("bold", 22)

    # Top banner
    d.rectangle([0, 0, W, 44], fill=(255, 235, 235))
    d.text((W // 2, 22), spec["banner"], font=f_banner, fill=WATERMARK, anchor="mm")

    # Lab header with a simple logo
    x0, y = 70, 80
    d.ellipse([x0, y, x0 + 70, y + 70], fill=ACCENT)
    d.text((x0 + 35, y + 35), spec["logo"], font=font("bold", 30), fill="white", anchor="mm")
    d.text((x0 + 95, y + 2), spec["lab"], font=f_title, fill=INK)
    d.text((x0 + 95, y + 50), spec["lab_sub"], font=f_small, fill=MUTED)
    y += 110
    d.line([70, y, W - 70, y], fill=ACCENT, width=3)
    y += 20

    # Patient block (two columns)
    for (k1, v1), (k2, v2) in spec["patient"]:
        d.text((70, y), k1, font=f_small, fill=MUTED)
        d.text((290, y), v1, font=f, fill=INK)
        d.text((680, y), k2, font=f_small, fill=MUTED)
        d.text((900, y), v2, font=f, fill=INK)
        y += 36
    y += 14
    d.text((70, y), spec["title"], font=font("bold", 30), fill=INK)
    y += 54

    cols = spec["cols"]  # list of (header, x, anchor)
    d.rectangle([70, y - 6, W - 70, y + 34], fill=(226, 236, 244))
    for head, x, anchor in cols:
        d.text((x, y + 14), head, font=f_h, fill=INK, anchor=anchor)
    y += 44

    for row in spec["rows"]:
        if isinstance(row, str):  # section heading
            y += 8
            d.text((80, y), row, font=f_h, fill=ACCENT)
            y += 38
            continue
        if spec["rows"].index(row) % 2 == 0:
            d.rectangle([70, y - 6, W - 70, y + 32], fill=STRIPE)
        for (text, (_, x, anchor)) in zip(row, cols):
            bold = text in ("↓", "↑", "H", "L")
            d.text((x, y + 13), text, font=font("bold", 23) if bold else f, fill=(170, 30, 30) if bold else INK,
                   anchor=anchor)
        y += 40
    d.line([70, y, W - 70, y], fill=LINE, width=2)
    y += 24
    for line in spec["notes"]:
        d.text((70, y), line, font=f_small, fill=MUTED)
        y += 30

    # Footer
    fy = H - 170
    d.line([70, fy, W - 70, fy], fill=LINE, width=1)
    d.text((70, fy + 18), spec["signed"], font=f_small, fill=MUTED)
    d.line([800, fy + 70, 1120, fy + 70], fill=INK, width=1)
    d.text((960, fy + 82), spec["sign_caption"], font=f_small, fill=MUTED, anchor="ma")
    d.text((W // 2, H - 40), spec["banner"], font=f_banner, fill=WATERMARK, anchor="mm")

    img = draw_watermark(img, "SAMPLE — synthetic data", y + 10, fy - 10)
    img.save(path, optimize=True)
    print("wrote", path.name, img.size)


RU = {
    "banner": "SAMPLE — synthetic data · ОБРАЗЕЦ — вымышленные данные",
    "logo": "МЛ",
    "lab": "МедЛаб Демо",
    "lab_sub": "Вымышленная лаборатория · г. Алматы, ул. Примерная, 1 · demo only",
    "patient": [
        (("Пациент:", "Асанова Динара Маратовна"), ("Заказ №:", "DEMO-2026-11-0417")),
        (("Дата рождения:", "14.03.2002"), ("Пол:", "женский")),
        (("Взятие биоматериала:", "20.11.2026 08:15"), ("Готовность:", "20.11.2026 16:40")),
    ],
    "title": "Результаты исследований",
    "cols": [("Исследование", 80, "lm"), ("Результат", 640, "rm"), ("", 655, "lm"),
             ("Ед. изм.", 700, "lm"), ("Референсные значения", 870, "lm")],
    "rows": [
        "Общий анализ крови",
        ("Гемоглобин (HGB)", "118", "↓", "г/л", "120 – 150"),
        ("Эритроциты (RBC)", "4,21", "", "млн/мкл", "3,80 – 5,10"),
        ("Гематокрит (HCT)", "36,2", "", "%", "35,0 – 45,0"),
        ("Средний объем эритроцита (MCV)", "78,4", "↓", "фл", "80,0 – 100,0"),
        ("Среднее содерж. Hb в эритроците (MCH)", "25,9", "↓", "пг", "27,0 – 34,0"),
        ("Лейкоциты (WBC)", "6,4", "", "тыс/мкл", "4,0 – 9,0"),
        ("Тромбоциты (PLT)", "265", "", "тыс/мкл", "150 – 400"),
        ("СОЭ", "12", "", "мм/ч", "2 – 20"),
        "Биохимия",
        ("Ферритин", "8,2", "↓", "нг/мл", "10 – 120"),
        ("Витамин D (25-OH)", "18,4", "↓", "нг/мл", "30 – 100"),
        ("Глюкоза", "5,1", "", "ммоль/л", "3,90 – 6,10"),
    ],
    "notes": [
        "↓ / ↑ — результат ниже / выше референсного интервала.",
        "Результаты не являются диагнозом и требуют консультации врача.",
    ],
    "signed": "Врач клинической лабораторной диагностики: Демо И. И. (вымышленное лицо)",
    "sign_caption": "подпись",
}

US = {
    "banner": "SAMPLE — synthetic data · fictional patient and lab",
    "logo": "SD",
    "lab": "Sunrise Diagnostics",
    "lab_sub": "Fictional laboratory · 100 Example Ave, Springfield · demo only",
    "patient": [
        (("Patient:", "SAMPLE, JORDAN A"), ("Accession:", "SD-26-1118-0093")),
        (("DOB:", "07/22/1988"), ("Sex:", "Male")),
        (("Collected:", "11/18/2026 07:42"), ("Reported:", "11/18/2026 15:10")),
    ],
    "title": "Comprehensive Metabolic & Lipid Panel",
    "cols": [("Test", 80, "lm"), ("Result", 600, "rm"), ("Flag", 640, "lm"),
             ("Units", 720, "lm"), ("Reference Interval", 920, "lm")],
    "rows": [
        "Metabolic",
        ("Glucose, Fasting", "104", "H", "mg/dL", "70 - 99"),
        ("Hemoglobin A1c", "5.8", "H", "%", "4.0 - 5.6"),
        ("BUN", "14", "", "mg/dL", "6 - 20"),
        ("Creatinine", "0.86", "", "mg/dL", "0.76 - 1.27"),
        ("Sodium", "139", "", "mmol/L", "134 - 144"),
        ("Potassium", "4.3", "", "mmol/L", "3.5 - 5.2"),
        ("Calcium", "9.4", "", "mg/dL", "8.7 - 10.2"),
        ("ALT (SGPT)", "22", "", "IU/L", "0 - 44"),
        ("AST (SGOT)", "19", "", "IU/L", "0 - 40"),
        "Lipids",
        ("Cholesterol, Total", "212", "H", "mg/dL", "100 - 199"),
        ("Triglycerides", "131", "", "mg/dL", "0 - 149"),
        ("HDL Cholesterol", "48", "", "mg/dL", "> 39"),
        ("LDL Cholesterol Calc", "138", "H", "mg/dL", "0 - 99"),
        "Vitamins",
        ("Vitamin D, 25-Hydroxy", "24.6", "L", "ng/mL", "30.0 - 100.0"),
    ],
    "notes": [
        "H = above reference interval, L = below reference interval.",
        "Fasting specimen. Results should be interpreted by a licensed clinician.",
    ],
    "signed": "Laboratory Director: A. Example, MD (fictional)",
    "sign_caption": "signature",
}

KK = {
    "banner": "SAMPLE — synthetic data · ҮЛГІ — ойдан шығарылған деректер",
    "logo": "ДЗ",
    "lab": "Демо Зертхана",
    "lab_sub": "Ойдан шығарылған зертхана · Астана қ., Үлгі көшесі, 7 · demo only",
    "patient": [
        (("Пациент:", "Сериков Ерлан Болатұлы"), ("Тапсырыс №:", "DZ-2026-0512")),
        (("Туған күні:", "02.09.1995"), ("Жынысы:", "ер")),
        (("Сынама алынды:", "12.05.2026 09:05"), ("Дайын:", "12.05.2026 17:20")),
    ],
    "title": "Зерттеу нәтижелері",
    "cols": [("Көрсеткіш", 80, "lm"), ("Нәтиже", 640, "rm"), ("", 670, "lm"),
             ("Өлшем бірлігі", 700, "lm"), ("Қалыпты мәндер", 920, "lm")],
    "rows": [
        "Жалпы қан талдауы",
        ("Гемоглобин (HGB)", "146", "", "г/л", "130 – 170"),
        ("Эритроциттер (RBC)", "4,92", "", "10*12/л", "4,30 – 5,70"),
        ("Лейкоциттер (WBC)", "7,1", "", "10*9/л", "4,0 – 9,0"),
        ("Тромбоциттер (PLT)", "231", "", "10*9/л", "150 – 400"),
        ("ЭТЖ", "6", "", "мм/сағ", "2 – 15"),
        "Биохимия",
        ("Глюкоза", "6,4", "↑", "ммоль/л", "3,9 – 6,1"),
        ("Жалпы холестерин", "5,9", "↑", "ммоль/л", "< 5,2"),
        ("Креатинин", "88", "", "мкмоль/л", "62 – 106"),
        ("B12 дәрумені", "312", "", "пг/мл", "197 – 771"),
    ],
    "notes": [
        "↓ / ↑ — нәтиже қалыпты мәннен төмен / жоғары.",
        "Нәтижелер диагноз емес, дәрігермен кеңесу қажет.",
    ],
    "signed": "Зертханалық диагностика дәрігері: Демо А. А. (ойдан шығарылған)",
    "sign_caption": "қолы",
}


if __name__ == "__main__":
    render(RU, OUT / "sample_ru.png")
    render(US, OUT / "sample_en.png")
    render(KK, OUT / "sample_kk.png")
