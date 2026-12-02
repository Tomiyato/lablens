// Synthetic demo data for LabLens. A fictional person, three panels over 12 months.
// Nothing here is real health data. Panels follow the /api/extract `Panel` shape and
// explanations follow the /api/explain response shape from SPEC.md.

export const DEMO_PROFILE = {
  sex: 'female',
  age: 29,
  pregnant: false,
  notes: 'Vegetarian. Vitamin D 2000 IU daily since January 2026 (fictional demo person).',
};

// [key, name on Russian form, name on English form, display_name_en]
const NAMES = {
  hemoglobin: ['Гемоглобин (HGB)', 'Hemoglobin', 'Hemoglobin'],
  rbc: ['Эритроциты (RBC)', 'RBC', 'Red blood cells'],
  mcv: ['Средний объём эритроцита (MCV)', 'MCV', 'Mean corpuscular volume'],
  mch: ['Среднее содержание Hb в эритроците (MCH)', 'MCH', 'Mean corpuscular hemoglobin'],
  wbc: ['Лейкоциты (WBC)', 'WBC', 'White blood cells'],
  platelets: ['Тромбоциты (PLT)', 'Platelets', 'Platelets'],
  ferritin: ['Ферритин', 'Ferritin', 'Ferritin'],
  iron: ['Железо сывороточное', 'Iron, serum', 'Serum iron'],
  vitamin_b12: ['Витамин B12', 'Vitamin B12', 'Vitamin B12'],
  vitamin_d: ['25-ОН витамин D', 'Vitamin D, 25-hydroxy', 'Vitamin D (25-OH)'],
  glucose: ['Глюкоза', 'Glucose, fasting', 'Glucose'],
  tsh: ['ТТГ', 'TSH', 'Thyroid-stimulating hormone'],
  total_cholesterol: ['Холестерин общий', 'Cholesterol, total', 'Total cholesterol'],
  ldl: ['Холестерин ЛПНП', 'LDL cholesterol', 'LDL cholesterol'],
  hdl: ['Холестерин ЛПВП', 'HDL cholesterol', 'HDL cholesterol'],
  alt: ['АЛТ', 'ALT (SGPT)', 'Alanine aminotransferase'],
  creatinine: ['Креатинин', 'Creatinine', 'Creatinine'],
  crp: ['С-реактивный белок', 'CRP', 'C-reactive protein'],
};
const ORDER = Object.keys(NAMES);

const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const fmtRef = (lo, hi) => (lo != null && hi != null ? `${lo}–${hi}` : hi != null ? `< ${hi}` : lo != null ? `> ${lo}` : '');

// spec: [value or text, unit, ref_low, ref_high, factor to std unit, std unit, verify?]
function panel(meta, lang, specs, verify = {}) {
  const results = [];
  ORDER.forEach((key, i) => {
    const s = specs[key];
    if (!s) return;
    const [raw, unit, lo, hi, factor, stdUnit] = s;
    const numeric = typeof raw === 'number';
    const value = numeric ? raw : null;
    let flag = 'unknown';
    if (numeric && (lo != null || hi != null)) {
      flag = lo != null && value < lo ? 'low' : hi != null && value > hi ? 'high' : 'normal';
    } else if (!numeric && (lo != null || hi != null)) {
      flag = 'normal'; // e.g. "<1.0" against "< 5"
    }
    results.push({
      id: `r${i + 1}`,
      name: lang === 'ru' ? NAMES[key][0] : NAMES[key][1],
      key,
      display_name_en: NAMES[key][2],
      value,
      value_text: String(raw),
      unit,
      ref_low: lo,
      ref_high: hi,
      ref_text: fmtRef(lo, hi),
      flag,
      std_value: numeric && factor != null ? round(value * factor, 2) : null,
      std_unit: factor != null ? stdUnit : null,
      verify: verify[key] || { status: 'agree', verifier_value: String(raw) },
    });
  });
  return { ...meta, source_language: lang, results, warnings: meta.warnings || [], verifier: 'gemini' };
}

const P1 = panel({ lab_name: 'Demo Clinical Lab, Almaty', collected_date: '2025-12-04' }, 'ru', {
  hemoglobin: [129, 'г/л', 120, 150, 1, 'g/L'],
  rbc: [4.4, '×10¹²/л', 3.8, 5.1, 1, '×10¹²/L'],
  mcv: [86, 'фл', 80, 100, 1, 'fL'],
  mch: [29.3, 'пг', 27, 34, 1, 'pg'],
  wbc: [6.1, '×10⁹/л', 4.0, 9.0, 1, '×10⁹/L'],
  platelets: [245, '×10⁹/л', 150, 400, 1, '×10⁹/L'],
  ferritin: [34, 'нг/мл', 10, 120, 1, 'µg/L'],
  iron: [14.2, 'мкмоль/л', 9.0, 30.4, 1, 'µmol/L'],
  vitamin_b12: [410, 'пг/мл', 187, 883, 0.7378, 'pmol/L'],
  vitamin_d: [14, 'нг/мл', 30, 100, 2.496, 'nmol/L'],
  glucose: [4.9, 'ммоль/л', 3.9, 6.1, 1, 'mmol/L'],
  tsh: [2.1, 'мМЕ/л', 0.4, 4.0, 1, 'mIU/L'],
  total_cholesterol: [4.6, 'ммоль/л', null, 5.2, 1, 'mmol/L'],
  ldl: [2.6, 'ммоль/л', null, 3.0, 1, 'mmol/L'],
  hdl: [1.6, 'ммоль/л', 1.2, null, 1, 'mmol/L'],
  alt: [14, 'Ед/л', null, 33, 1, 'U/L'],
  creatinine: [68, 'мкмоль/л', 44, 80, 1, 'µmol/L'],
  crp: [1.2, 'мг/л', null, 5, 1, 'mg/L'],
});

const P2 = panel({ lab_name: 'Demo Clinical Lab, Almaty', collected_date: '2026-06-11' }, 'ru', {
  hemoglobin: [121, 'г/л', 120, 150, 1, 'g/L'],
  rbc: [4.3, '×10¹²/л', 3.8, 5.1, 1, '×10¹²/L'],
  mcv: [82, 'фл', 80, 100, 1, 'fL'],
  mch: [27.6, 'пг', 27, 34, 1, 'pg'],
  wbc: [5.6, '×10⁹/л', 4.0, 9.0, 1, '×10⁹/L'],
  platelets: [262, '×10⁹/л', 150, 400, 1, '×10⁹/L'],
  ferritin: [18, 'нг/мл', 10, 120, 1, 'µg/L'],
  iron: [10.1, 'мкмоль/л', 9.0, 30.4, 1, 'µmol/L'],
  vitamin_b12: [380, 'пг/мл', 187, 883, 0.7378, 'pmol/L'],
  vitamin_d: [24, 'нг/мл', 30, 100, 2.496, 'nmol/L'],
  glucose: [5.1, 'ммоль/л', 3.9, 6.1, 1, 'mmol/L'],
  tsh: [2.4, 'мМЕ/л', 0.4, 4.0, 1, 'mIU/L'],
  total_cholesterol: [4.8, 'ммоль/л', null, 5.2, 1, 'mmol/L'],
  ldl: [2.8, 'ммоль/л', null, 3.0, 1, 'mmol/L'],
  hdl: [1.5, 'ммоль/л', 1.2, null, 1, 'mmol/L'],
  alt: [16, 'Ед/л', null, 33, 1, 'U/L'],
  creatinine: [71, 'мкмоль/л', 44, 80, 1, 'µmol/L'],
  crp: [0.8, 'мг/л', null, 5, 1, 'mg/L'],
});

// Latest panel: a foreign (English, US units) form, so unit conversion and translation show.
// It is the one that goes through "Check values": MCV is a deliberate model disagreement.
const P3 = panel({
  lab_name: 'Northgate Medical Lab (demo)', collected_date: '2026-11-24',
  warnings: ['Demo: the bottom edge of the page was slightly cut off; all values were still readable.'],
}, 'en', {
  hemoglobin: [11.2, 'g/dL', 12.0, 15.5, 10, 'g/L'],
  rbc: [4.1, 'x10^6/µL', 3.9, 5.2, 1, '×10¹²/L'],
  mcv: [77, 'fL', 80, 100, 1, 'fL'],
  mch: [25.8, 'pg', 27, 33, 1, 'pg'],
  wbc: [5.9, 'x10^3/µL', 4.5, 11.0, 1, '×10⁹/L'],
  platelets: [281, 'x10^3/µL', 150, 450, 1, '×10⁹/L'],
  ferritin: [8.2, 'ng/mL', 15, 150, 1, 'µg/L'],
  iron: [42, 'µg/dL', 60, 170, 0.1791, 'µmol/L'],
  vitamin_b12: [355, 'pg/mL', 232, 1245, 0.7378, 'pmol/L'],
  vitamin_d: [38, 'ng/mL', 30, 100, 2.496, 'nmol/L'],
  glucose: [88, 'mg/dL', 70, 99, 1 / 18.016, 'mmol/L'],
  tsh: [2.6, 'µIU/mL', 0.45, 4.5, 1, 'mIU/L'],
  total_cholesterol: [182, 'mg/dL', null, 200, 1 / 38.67, 'mmol/L'],
  ldl: [96, 'mg/dL', null, 100, 1 / 38.67, 'mmol/L'],
  hdl: [62, 'mg/dL', 50, null, 1 / 38.67, 'mmol/L'],
  alt: [18, 'U/L', 7, 35, 1, 'U/L'],
  creatinine: [0.79, 'mg/dL', 0.5, 1.0, 88.42, 'µmol/L'],
  crp: ['<1.0', 'mg/L', null, 5, 1, 'mg/L'],
}, {
  mcv: { status: 'mismatch', verifier_value: '71' },
  crp: { status: 'missing_in_verifier', verifier_value: null },
});

export const DEMO_PANELS = [P1, P2, P3]; // oldest first; P3 is the one to check

const idOf = (p, key) => p.results.find((r) => r.key === key)?.id;

// ---- Explanations -------------------------------------------------------

const ABOUT = {
  en: {
    hemoglobin: 'Hemoglobin is the protein in red blood cells that carries oxygen.',
    rbc: 'This counts red blood cells, which carry oxygen around the body.',
    mcv: 'MCV is the average size of your red blood cells.',
    mch: 'MCH is the average amount of hemoglobin inside each red blood cell.',
    wbc: 'White blood cells are part of the immune system.',
    platelets: 'Platelets help the blood to clot.',
    ferritin: 'Ferritin reflects how much iron your body has in storage.',
    iron: 'Serum iron is the iron circulating in the blood right now; it changes a lot from day to day.',
    vitamin_b12: 'Vitamin B12 is needed for nerves and for making red blood cells.',
    vitamin_d: 'Vitamin D (25-OH) shows your vitamin D supply over recent weeks.',
    glucose: 'Glucose is blood sugar; this was measured fasting.',
    tsh: 'TSH is a hormone that tells the thyroid how hard to work.',
    total_cholesterol: 'Total cholesterol is the sum of all cholesterol in the blood.',
    ldl: 'LDL is the cholesterol that can build up in blood vessel walls.',
    hdl: 'HDL is the cholesterol that helps remove extra cholesterol from the blood.',
    alt: 'ALT is a liver enzyme.',
    creatinine: 'Creatinine is a waste product cleared by the kidneys.',
    crp: 'CRP rises when there is inflammation in the body.',
  },
  ru: {
    hemoglobin: 'Гемоглобин — белок в эритроцитах, который переносит кислород.',
    rbc: 'Это количество эритроцитов — клеток, которые разносят кислород по телу.',
    mcv: 'MCV — средний размер ваших эритроцитов.',
    mch: 'MCH — среднее количество гемоглобина в одном эритроците.',
    wbc: 'Лейкоциты — часть иммунной системы.',
    platelets: 'Тромбоциты помогают крови сворачиваться.',
    ferritin: 'Ферритин показывает, сколько железа хранится в запасе в организме.',
    iron: 'Сывороточное железо — железо, которое циркулирует в крови прямо сейчас; оно сильно меняется изо дня в день.',
    vitamin_b12: 'Витамин B12 нужен нервной системе и для образования эритроцитов.',
    vitamin_d: 'Витамин D (25-OH) показывает обеспеченность витамином D за последние недели.',
    glucose: 'Глюкоза — это сахар крови; анализ сдан натощак.',
    tsh: 'ТТГ — гормон, который управляет работой щитовидной железы.',
    total_cholesterol: 'Общий холестерин — сумма всего холестерина в крови.',
    ldl: 'ЛПНП — холестерин, который может откладываться в стенках сосудов.',
    hdl: 'ЛПВП — холестерин, который помогает выводить лишний холестерин из крови.',
    alt: 'АЛТ — фермент печени.',
    creatinine: 'Креатинин — продукт обмена, который выводят почки.',
    crp: 'СРБ повышается, когда в организме есть воспаление.',
  },
  kk: {
    hemoglobin: 'Гемоглобин — эритроциттердегі оттегін тасымалдайтын ақуыз.',
    rbc: 'Бұл — денеге оттегін таратын эритроциттер саны.',
    mcv: 'MCV — эритроциттеріңіздің орташа мөлшері.',
    mch: 'MCH — бір эритроциттегі гемоглобиннің орташа мөлшері.',
    wbc: 'Лейкоциттер — иммундық жүйенің бөлігі.',
    platelets: 'Тромбоциттер қанның ұюына көмектеседі.',
    ferritin: 'Ферритин ағзада қанша темір қор ретінде сақталғанын көрсетеді.',
    iron: 'Сарысудағы темір — дәл қазір қанда айналып жүрген темір; ол күннен күнге қатты өзгереді.',
    vitamin_b12: 'B12 дәрумені жүйке жүйесіне және эритроциттердің түзілуіне қажет.',
    vitamin_d: 'D дәрумені (25-OH) соңғы апталардағы D дәруменімен қамтамасыз етілуді көрсетеді.',
    glucose: 'Глюкоза — қандағы қант; талдау аш қарынға тапсырылған.',
    tsh: 'ТТГ — қалқанша безінің жұмысын басқаратын гормон.',
    total_cholesterol: 'Жалпы холестерин — қандағы барлық холестериннің қосындысы.',
    ldl: 'ТТЛП — қан тамырларының қабырғасында жиналуы мүмкін холестерин.',
    hdl: 'ЖТЛП — артық холестеринді қаннан шығаруға көмектесетін холестерин.',
    alt: 'АЛТ — бауыр ферменті.',
    creatinine: 'Креатинин — бүйрек арқылы шығарылатын зат алмасу өнімі.',
    crp: 'СРА ағзада қабыну болғанда көтеріледі.',
  },
};

const STATUS_SENTENCE = {
  en: { low: 'Your result is below the lab’s range.', high: 'Your result is above the lab’s range.', normal: 'Your result is within the lab’s range.', unknown: 'The form gives no range to compare with.' },
  ru: { low: 'Ваш результат ниже нормы лаборатории.', high: 'Ваш результат выше нормы лаборатории.', normal: 'Ваш результат в пределах нормы лаборатории.', unknown: 'В бланке нет нормы для сравнения.' },
  kk: { low: 'Нәтижеңіз зертхана қалпынан төмен.', high: 'Нәтижеңіз зертхана қалпынан жоғары.', normal: 'Нәтижеңіз зертхана қалпының шегінде.', unknown: 'Бланкіде салыстыратын қалып жоқ.' },
};

const DISCLAIMER = {
  en: 'This explanation is for education only and is not a diagnosis. Please discuss your results with a doctor.',
  ru: 'Это объяснение носит образовательный характер и не является диагнозом. Обсудите результаты с врачом.',
  kk: 'Бұл түсіндірме тек танымдық мақсатта берілген және диагноз емес. Нәтижелеріңізді дәрігермен талқылаңыз.',
};

function items(p, lang, overrides = {}) {
  return p.results.map((r) => ({
    id: r.id,
    plain: overrides[r.key] || `${ABOUT[lang][r.key]} ${STATUS_SENTENCE[lang][r.flag]}`,
    status: r.flag,
  }));
}

function explainP1(lang) {
  const T = {
    en: {
      summary: 'Most of your results are within the lab’s ranges. The one value below range is vitamin D, which is common in winter. Your iron stores (ferritin) are in range but towards the lower end.',
      vitd: 'Vitamin D (25-OH) shows your vitamin D supply over recent weeks. At 14 ng/mL it is below the lab’s range of 30–100. Low vitamin D is common, especially in winter; your doctor can tell you whether you need anything for it.',
      pTitle: 'Low vitamin D in winter',
      pText: 'Vitamin D is below range while all other values are in range. Sunlight, diet and season all affect it.',
      pQ: ['Is my vitamin D low enough that I should do something about it?', 'When should I re-test vitamin D?'],
      dq: ['Is my vitamin D low enough to need treatment?', 'Should I keep an eye on my ferritin, since I eat a vegetarian diet?'],
    },
    ru: {
      summary: 'Большинство показателей в пределах нормы лаборатории. Ниже нормы только витамин D, что часто бывает зимой. Запасы железа (ферритин) в норме, но ближе к нижней границе.',
      vitd: 'Витамин D (25-OH) показывает обеспеченность витамином D за последние недели. 14 нг/мл — ниже нормы лаборатории 30–100. Низкий витамин D встречается часто, особенно зимой; врач подскажет, нужно ли что-то с этим делать.',
      pTitle: 'Низкий витамин D зимой',
      pText: 'Витамин D ниже нормы, а все остальные показатели в норме. На витамин D влияют солнце, питание и время года.',
      pQ: ['Достаточно ли низкий у меня витамин D, чтобы что-то с этим делать?', 'Когда пересдать витамин D?'],
      dq: ['Нужно ли лечить мой уровень витамина D?', 'Стоит ли следить за ферритином, если я вегетарианка?'],
    },
    kk: {
      summary: 'Көрсеткіштердің көбі зертхана қалпының шегінде. Тек D дәрумені қалыптан төмен, бұл қыста жиі кездеседі. Темір қоры (ферритин) қалыпты, бірақ төменгі шекке жақын.',
      vitd: 'D дәрумені (25-OH) соңғы апталардағы D дәруменімен қамтамасыз етілуді көрсетеді. 14 нг/мл — зертхананың 30–100 қалпынан төмен. D дәруменінің төмен болуы жиі кездеседі, әсіресе қыста; бір нәрсе істеу керек пе, оны дәрігер айтады.',
      pTitle: 'Қыстағы D дәруменінің төмендігі',
      pText: 'D дәрумені қалыптан төмен, ал қалған көрсеткіштердің бәрі қалыпты. D дәруменіне күн сәулесі, тамақтану және жыл мезгілі әсер етеді.',
      pQ: ['Менің D дәруменім бір нәрсе істеуді қажет ететіндей төмен бе?', 'D дәруменін қашан қайта тапсыру керек?'],
      dq: ['D дәруменінің деңгейін емдеу керек пе?', 'Вегетарианмын, ферритинді бақылап отыру керек пе?'],
    },
  }[lang];
  return {
    summary: T.summary,
    items: items(P1, lang, { vitamin_d: T.vitd }),
    patterns: [{ title: T.pTitle, result_ids: [idOf(P1, 'vitamin_d')], explanation: T.pText, questions_for_doctor: T.pQ }],
    red_flags: [],
    changes: [],
    doctor_questions: T.dq,
    disclaimer: DISCLAIMER[lang],
  };
}

function explainP2(lang) {
  const T = {
    en: {
      summary: 'Vitamin D has risen since December but is still just below range. Ferritin, hemoglobin and MCV have all moved down while staying in range — together they are worth mentioning to your doctor.',
      ferr: 'Ferritin reflects how much iron your body has in storage. At 18 ng/mL it is still in the lab’s range (10–120), but it has roughly halved since December.',
      pTitle: 'Iron-related values drifting down',
      pText: 'Ferritin, hemoglobin and MCV are all lower than six months ago. Each is still in range, but they tend to move together when iron stores shrink.',
      pQ: ['Should I check my iron again in a few months?', 'Could my diet explain the falling ferritin?'],
      ch: { vitamin_d: 'Up from 14 to 24 ng/mL since December.', ferritin: 'Down from 34 to 18 ng/mL since December.', hemoglobin: 'Down from 129 to 121 g/L.' },
      dq: ['Is my vitamin D dose working, and should I keep taking it?', 'Should I check ferritin again, given it is falling?'],
    },
    ru: {
      summary: 'Витамин D вырос с декабря, но пока чуть ниже нормы. Ферритин, гемоглобин и MCV снизились, оставаясь в норме — вместе это стоит обсудить с врачом.',
      ferr: 'Ферритин показывает, сколько железа хранится в запасе. 18 нг/мл — ещё в пределах нормы лаборатории (10–120), но с декабря он уменьшился примерно вдвое.',
      pTitle: 'Показатели железа постепенно снижаются',
      pText: 'Ферритин, гемоглобин и MCV ниже, чем полгода назад. Каждый ещё в норме, но обычно они меняются вместе, когда запасы железа уменьшаются.',
      pQ: ['Стоит ли пересдать железо через несколько месяцев?', 'Может ли питание объяснять снижение ферритина?'],
      ch: { vitamin_d: 'Вырос с 14 до 24 нг/мл с декабря.', ferritin: 'Снизился с 34 до 18 нг/мл с декабря.', hemoglobin: 'Снизился со 129 до 121 г/л.' },
      dq: ['Работает ли моя доза витамина D и продолжать ли приём?', 'Нужно ли пересдать ферритин, раз он снижается?'],
    },
    kk: {
      summary: 'D дәрумені желтоқсаннан бері көтерілді, бірақ әлі де қалыптан сәл төмен. Ферритин, гемоглобин және MCV қалыпта қалса да, төмендеді — мұны бірге дәрігермен талқылаған жөн.',
      ferr: 'Ферритин ағзада қанша темір қор ретінде сақталғанын көрсетеді. 18 нг/мл — әлі де зертхана қалпында (10–120), бірақ желтоқсаннан бері шамамен екі есе азайды.',
      pTitle: 'Темір көрсеткіштері біртіндеп төмендеп келеді',
      pText: 'Ферритин, гемоглобин және MCV алты ай бұрынғыдан төмен. Әрқайсысы әлі қалыпты, бірақ темір қоры азайғанда олар әдетте бірге өзгереді.',
      pQ: ['Бірнеше айдан кейін темірді қайта тексеру керек пе?', 'Ферритиннің төмендеуі тамақтануға байланысты болуы мүмкін бе?'],
      ch: { vitamin_d: 'Желтоқсаннан бері 14-тен 24 нг/мл-ге дейін көтерілді.', ferritin: 'Желтоқсаннан бері 34-тен 18 нг/мл-ге дейін төмендеді.', hemoglobin: '129-дан 121 г/л-ге дейін төмендеді.' },
      dq: ['D дәруменінің мөлшері әсер етіп жатыр ма, қабылдауды жалғастыру керек пе?', 'Ферритин төмендеп жатқандықтан, оны қайта тапсыру керек пе?'],
    },
  }[lang];
  return {
    summary: T.summary,
    items: items(P2, lang, { ferritin: T.ferr }),
    patterns: [{ title: T.pTitle, result_ids: ['ferritin', 'hemoglobin', 'mcv'].map((k) => idOf(P2, k)), explanation: T.pText, questions_for_doctor: T.pQ }],
    red_flags: [],
    changes: [
      { key: 'vitamin_d', direction: 'up', text: T.ch.vitamin_d },
      { key: 'ferritin', direction: 'down', text: T.ch.ferritin },
      { key: 'hemoglobin', direction: 'down', text: T.ch.hemoglobin },
    ],
    doctor_questions: T.dq,
    disclaimer: DISCLAIMER[lang],
  };
}

function explainP3(lang) {
  const T = {
    en: {
      summary: 'Several values linked to iron are now below range: ferritin (iron stores), hemoglobin, MCV and MCH, and serum iron. Together they form a pattern worth discussing with your doctor soon — it is not an emergency. Good news: vitamin D is back in range after supplementation, and everything else is within range.',
      o: {
        ferritin: 'Ferritin reflects how much iron your body has in storage. At 8.2 ng/mL it is below this lab’s range (15–150) and has kept falling over the year: 34 → 18 → 8.2.',
        hemoglobin: 'Hemoglobin carries oxygen in your blood. 11.2 g/dL (112 g/L) is a little below the lab’s range of 12.0–15.5 g/dL. It has dropped gradually from 129 g/L a year ago.',
        mcv: 'MCV is the average size of your red blood cells. 77 fL is slightly below range (80–100), meaning the cells are a bit smaller than usual — this often goes together with low iron.',
        mch: 'MCH is the amount of hemoglobin in each red blood cell. 25.8 pg is slightly below range (27–33), which fits with the smaller cells.',
        iron: 'Serum iron is the iron in your blood at the moment. 42 µg/dL (about 7.5 µmol/L) is below range. It varies from day to day, so doctors read it together with ferritin.',
        vitamin_d: 'Vitamin D (25-OH) shows your supply over recent weeks. 38 ng/mL (about 95 nmol/L) is within the lab’s range — up from 14 a year ago.',
      },
      flag: 'Ferritin is well below range and hemoglobin has been falling for a year. This is not an emergency, but book a doctor visit in the coming weeks.',
      p1t: 'Several signs point to low iron stores',
      p1e: 'Low ferritin, low hemoglobin, smaller red cells (MCV, MCH) and low serum iron often appear together when the body runs short of iron. Only a doctor can say what is causing it — diet, blood loss and absorption are common things they check.',
      p1q: ['Could these results mean iron deficiency? Do I need more tests?', 'Could my vegetarian diet or heavy periods play a part?', 'Is it safe to start an iron supplement, and which one?'],
      p2t: 'Vitamin D recovered with supplementation',
      p2e: 'Vitamin D went from 14 to 24 to 38 ng/mL across the three reports, now within range.',
      p2q: ['Should I keep the same vitamin D dose, lower it or stop?'],
      ch: {
        ferritin: 'Down from 18 to 8.2 ng/mL since June — now below range.',
        hemoglobin: 'Down from 121 to 112 g/L since June — now below range.',
        mcv: 'Down from 82 to 77 fL.',
        vitamin_d: 'Up from 24 to 38 ng/mL — now within range.',
        total_cholesterol: 'About the same (4.8 → 4.7 mmol/L).',
      },
      dq: ['What could be causing my iron stores to fall, and how do we find out?', 'Should I take iron, and how will we check that it works?', 'When should I repeat the blood count and ferritin?', 'Should I continue vitamin D at the same dose?'],
    },
    ru: {
      summary: 'Несколько показателей, связанных с железом, теперь ниже нормы: ферритин (запасы железа), гемоглобин, MCV, MCH и сывороточное железо. Вместе они образуют картину, которую стоит в ближайшее время обсудить с врачом, — это не экстренная ситуация. Хорошая новость: витамин D после приёма добавок вернулся в норму, а все остальные показатели в пределах нормы.',
      o: {
        ferritin: 'Ферритин показывает, сколько железа хранится в запасе. 8,2 нг/мл — ниже нормы этой лаборатории (15–150), и за год он продолжал снижаться: 34 → 18 → 8,2.',
        hemoglobin: 'Гемоглобин переносит кислород в крови. 11,2 г/дл (112 г/л) — немного ниже нормы лаборатории 12,0–15,5 г/дл. За год он постепенно снизился со 129 г/л.',
        mcv: 'MCV — средний размер эритроцитов. 77 фл — чуть ниже нормы (80–100): клетки немного мельче обычного, это часто сочетается с нехваткой железа.',
        mch: 'MCH — количество гемоглобина в одном эритроците. 25,8 пг — чуть ниже нормы (27–33), что согласуется с более мелкими клетками.',
        iron: 'Сывороточное железо — железо в крови в данный момент. 42 мкг/дл (около 7,5 мкмоль/л) — ниже нормы. Оно меняется изо дня в день, поэтому врачи оценивают его вместе с ферритином.',
        vitamin_d: 'Витамин D (25-OH) показывает обеспеченность за последние недели. 38 нг/мл (около 95 нмоль/л) — в пределах нормы; год назад было 14.',
      },
      flag: 'Ферритин заметно ниже нормы, а гемоглобин снижается уже год. Это не экстренная ситуация, но запишитесь к врачу в ближайшие недели.',
      p1t: 'Несколько признаков указывают на низкие запасы железа',
      p1e: 'Низкий ферритин, низкий гемоглобин, более мелкие эритроциты (MCV, MCH) и низкое сывороточное железо часто встречаются вместе, когда организму не хватает железа. Причину может определить только врач — обычно проверяют питание, кровопотери и всасывание.',
      p1q: ['Могут ли эти результаты означать дефицит железа? Нужны ли ещё анализы?', 'Может ли влиять вегетарианское питание или обильные месячные?', 'Безопасно ли начать принимать железо и какое именно?'],
      p2t: 'Витамин D восстановился на фоне добавок',
      p2e: 'Витамин D по трём бланкам вырос с 14 до 24 и до 38 нг/мл — теперь он в норме.',
      p2q: ['Продолжать ту же дозу витамина D, снизить её или прекратить?'],
      ch: {
        ferritin: 'Снизился с 18 до 8,2 нг/мл с июня — теперь ниже нормы.',
        hemoglobin: 'Снизился со 121 до 112 г/л с июня — теперь ниже нормы.',
        mcv: 'Снизился с 82 до 77 фл.',
        vitamin_d: 'Вырос с 24 до 38 нг/мл — теперь в норме.',
        total_cholesterol: 'Почти без изменений (4,8 → 4,7 ммоль/л).',
      },
      dq: ['Из-за чего могут снижаться запасы железа и как это выяснить?', 'Нужно ли мне принимать железо и как мы проверим, что оно помогает?', 'Когда пересдать общий анализ крови и ферритин?', 'Продолжать ли витамин D в той же дозе?'],
    },
    kk: {
      summary: 'Темірге байланысты бірнеше көрсеткіш енді қалыптан төмен: ферритин (темір қоры), гемоглобин, MCV, MCH және сарысудағы темір. Бірге алғанда бұл — жақын арада дәрігермен талқылауға тұрарлық көрініс, бірақ шұғыл жағдай емес. Жақсы жаңалық: D дәрумені қоспалардан кейін қалыпқа оралды, ал қалған көрсеткіштердің бәрі қалыпты.',
      o: {
        ferritin: 'Ферритин ағзада қанша темір қор ретінде сақталғанын көрсетеді. 8,2 нг/мл — осы зертхана қалпынан (15–150) төмен, әрі бір жыл бойы төмендей берді: 34 → 18 → 8,2.',
        hemoglobin: 'Гемоглобин қанда оттегін тасымалдайды. 11,2 г/дл (112 г/л) — зертхананың 12,0–15,5 г/дл қалпынан сәл төмен. Бір жылда ол 129 г/л-ден біртіндеп төмендеді.',
        mcv: 'MCV — эритроциттердің орташа мөлшері. 77 фл — қалыптан сәл төмен (80–100): жасушалар әдеттегіден сәл кішірек, бұл көбіне темір тапшылығымен бірге кездеседі.',
        mch: 'MCH — бір эритроциттегі гемоглобин мөлшері. 25,8 пг — қалыптан сәл төмен (27–33), бұл кішірек жасушалармен сәйкес келеді.',
        iron: 'Сарысудағы темір — қандағы қазіргі темір. 42 мкг/дл (шамамен 7,5 мкмоль/л) — қалыптан төмен. Ол күннен күнге өзгереді, сондықтан дәрігерлер оны ферритинмен бірге бағалайды.',
        vitamin_d: 'D дәрумені (25-OH) соңғы апталардағы қамтамасыз етілуді көрсетеді. 38 нг/мл (шамамен 95 нмоль/л) — қалып шегінде; бір жыл бұрын 14 болған.',
      },
      flag: 'Ферритин қалыптан едәуір төмен, ал гемоглобин бір жыл бойы төмендеп келеді. Бұл шұғыл жағдай емес, бірақ алдағы апталарда дәрігерге жазылыңыз.',
      p1t: 'Бірнеше белгі темір қорының аздығын көрсетеді',
      p1e: 'Төмен ферритин, төмен гемоглобин, кішірек эритроциттер (MCV, MCH) және сарысудағы темірдің төмендігі ағзаға темір жетіспегенде жиі бірге кездеседі. Себебін тек дәрігер анықтай алады — әдетте тамақтануды, қан жоғалтуды және сіңірілуді тексереді.',
      p1q: ['Бұл нәтижелер темір тапшылығын білдіруі мүмкін бе? Қосымша талдау керек пе?', 'Вегетариандық тамақтану немесе мол етеккір әсер етуі мүмкін бе?', 'Темір препаратын бастау қауіпсіз бе және қайсысын?'],
      p2t: 'Қоспалардың арқасында D дәрумені қалпына келді',
      p2e: 'Үш бланк бойынша D дәрумені 14-тен 24-ке, одан 38 нг/мл-ге дейін көтерілді — енді қалыпты.',
      p2q: ['D дәруменінің мөлшерін сол күйінде қалдыру керек пе, азайту керек пе, әлде тоқтату керек пе?'],
      ch: {
        ferritin: 'Маусымнан бері 18-ден 8,2 нг/мл-ге дейін төмендеді — енді қалыптан төмен.',
        hemoglobin: 'Маусымнан бері 121-ден 112 г/л-ге дейін төмендеді — енді қалыптан төмен.',
        mcv: '82-ден 77 фл-ге дейін төмендеді.',
        vitamin_d: '24-тен 38 нг/мл-ге дейін көтерілді — енді қалыпты.',
        total_cholesterol: 'Іс жүзінде өзгерген жоқ (4,8 → 4,7 ммоль/л).',
      },
      dq: ['Темір қорының азаюына не себеп болуы мүмкін және оны қалай анықтаймыз?', 'Маған темір ішу керек пе және оның көмектесетінін қалай тексереміз?', 'Жалпы қан талдауы мен ферритинді қашан қайта тапсыру керек?', 'D дәруменін сол мөлшерде жалғастыру керек пе?'],
    },
  }[lang];
  const ids = (keys) => keys.map((k) => idOf(P3, k));
  return {
    summary: T.summary,
    items: items(P3, lang, T.o),
    patterns: [
      { title: T.p1t, result_ids: ids(['ferritin', 'hemoglobin', 'mcv', 'mch', 'iron']), explanation: T.p1e, questions_for_doctor: T.p1q },
      { title: T.p2t, result_ids: ids(['vitamin_d']), explanation: T.p2e, questions_for_doctor: T.p2q },
    ],
    red_flags: [{ result_id: idOf(P3, 'ferritin'), level: 'soon', message: T.flag, source: 'ai' }],
    changes: [
      { key: 'ferritin', direction: 'down', text: T.ch.ferritin },
      { key: 'hemoglobin', direction: 'down', text: T.ch.hemoglobin },
      { key: 'mcv', direction: 'down', text: T.ch.mcv },
      { key: 'vitamin_d', direction: 'up', text: T.ch.vitamin_d },
      { key: 'total_cholesterol', direction: 'stable', text: T.ch.total_cholesterol },
    ],
    doctor_questions: T.dq,
    disclaimer: DISCLAIMER[lang],
  };
}

// DEMO_EXPLANATIONS[panelIndex][lang] — same order as DEMO_PANELS.
export const DEMO_EXPLANATIONS = [explainP1, explainP2, explainP3].map((fn) => ({
  en: fn('en'), ru: fn('ru'), kk: fn('kk'),
}));
