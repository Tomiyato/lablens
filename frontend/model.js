// Pure helpers over the Panel / Result shapes from the API contract.
import { analyteName, locale, getLang } from './i18n.js';

export const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

export function displayName(r) {
  return analyteName(r.key) || (getLang() === 'en' ? r.display_name_en || r.name : r.name || r.display_name_en) || '—';
}

export function fmtNum(n, maxFrac) {
  if (!isNum(n)) return '';
  const abs = Math.abs(n);
  const digits = maxFrac ?? (abs >= 100 ? 0 : abs >= 10 ? 1 : abs >= 1 ? 2 : 3);
  return new Intl.NumberFormat(locale(), { maximumFractionDigits: digits }).format(n);
}

// Browsers often ship little Kazakh locale data ("2026 M11 24"), so Kazakh dates are formatted here.
const KK_MONTHS = ['қаңтар', 'ақпан', 'наурыз', 'сәуір', 'мамыр', 'маусым', 'шілде', 'тамыз', 'қыркүйек', 'қазан', 'қараша', 'желтоқсан'];
const KK_LANGS = { en: 'ағылшын', ru: 'орыс', kk: 'қазақ', de: 'неміс', fr: 'француз', es: 'испан', it: 'итальян', tr: 'түрік', zh: 'қытай', ko: 'корей', ja: 'жапон', uz: 'өзбек', ky: 'қырғыз', uk: 'украин', pl: 'поляк', ar: 'араб' };

export function fmtDate(iso, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return '';
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  if (getLang() === 'kk') {
    const m = KK_MONTHS[d.getMonth()];
    const mon = opts.month === 'short' && m.length > 5 ? `${m.slice(0, 3)}.` : m;
    return opts.day ? `${d.getFullYear()} ж. ${d.getDate()} ${mon}` : `${d.getFullYear()} ж. ${mon}`;
  }
  try { return new Intl.DateTimeFormat(locale(), opts).format(d); } catch { return iso; }
}

export function langName(code) {
  if (!code) return '';
  if (getLang() === 'kk') return KK_LANGS[code] ? `${KK_LANGS[code][0].toUpperCase()}${KK_LANGS[code].slice(1)} тілі` : code;
  try {
    const n = new Intl.DisplayNames([locale()], { type: 'language' }).of(code);
    return n && n !== code ? n.charAt(0).toUpperCase() + n.slice(1) : code;
  } catch { return code; }
}

// Accepts "7,8", "7.8", " 12 " -> number; anything else -> null.
export function parseNum(text) {
  const s = String(text ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^[-+]?\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Same rule as the backend: flag from value vs ref range when both exist.
export function computeFlag(value, lo, hi, fallback = 'unknown') {
  if (!isNum(value) || (!isNum(lo) && !isNum(hi))) return fallback;
  if (isNum(lo) && value < lo) return 'low';
  if (isNum(hi) && value > hi) return 'high';
  return 'normal';
}

// Factor that maps this result's unit to its std_unit (derived from the backend's own conversion).
export function stdFactor(r) {
  if (!r.std_unit) return null;
  if (isNum(r.value) && isNum(r.std_value) && r.value !== 0) return r.std_value / r.value;
  if ((r.unit || '').trim() === r.std_unit.trim()) return 1;
  return null;
}

// Show "≈ x std_unit" only when the number actually changes.
export function showConverted(r) {
  if (!isNum(r.std_value) || !r.std_unit || !isNum(r.value)) return false;
  return Math.abs(r.std_value - r.value) > Math.abs(r.value) * 0.002;
}

/** Apply a user edit to a result; returns a new result. */
export function applyEdit(r, text) {
  const value = parseNum(text);
  const factor = stdFactor(r);
  const next = { ...r, value_text: String(text).trim(), value, _edited: true };
  next.std_value = isNum(value) && isNum(factor) ? Math.round(value * factor * 1000) / 1000 : null;
  next.flag = computeFlag(value, r.ref_low, r.ref_high, isNum(value) ? 'unknown' : r.flag);
  return next;
}

/** Strip local-only fields (prefixed with "_") before sending a panel to the API. */
export function cleanPanel(p) {
  return {
    ...p,
    results: p.results.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_')))),
  };
}

export const needsCheck = (r) => r.verify?.status === 'mismatch' && !r._confirmed && !r._edited;

export function statusOf(r, explanation) {
  const it = explanation?.items?.find((i) => i.id === r.id);
  return it?.status || r.flag || 'unknown';
}

/** Range bar geometry: positions in % for the normal band and the marker. */
export function rangeGeometry(value, lo, hi) {
  if (!isNum(value) || (!isNum(lo) && !isNum(hi))) return null;
  let min; let max;
  if (isNum(lo) && isNum(hi) && hi > lo) {
    const span = hi - lo;
    min = lo - span * 0.6; max = hi + span * 0.6;
    if (lo >= 0 && min < 0) min = 0;
  } else if (isNum(hi)) {
    min = 0; max = hi * 1.6;
  } else {
    min = 0; max = lo * 2.2;
  }
  if (!(max > min)) return null;
  const pct = (x) => ((x - min) / (max - min)) * 100;
  const raw = pct(value);
  return {
    bandStart: isNum(lo) ? Math.max(0, pct(lo)) : 0,
    bandEnd: isNum(hi) ? Math.min(100, pct(hi)) : 100,
    marker: Math.min(98.5, Math.max(1.5, raw)),
    clipped: raw < 0 ? 'low' : raw > 100 ? 'high' : null,
  };
}

/**
 * Trend series for one analyte key across records (oldest first), normalised to std units.
 * Points whose unit differs from the dominant unit are dropped and counted.
 */
export function trendSeries(records, key) {
  const pts = [];
  for (const rec of records) {
    const r = rec.panel.results.find((x) => x.key === key);
    if (!r) continue;
    const useStd = isNum(r.std_value) && r.std_unit;
    const value = useStd ? r.std_value : r.value;
    if (!isNum(value)) continue;
    const unit = (useStd ? r.std_unit : r.unit) || '';
    const f = useStd ? stdFactor(r) : 1;
    const conv = (x) => (isNum(x) && isNum(f) ? x * f : null);
    pts.push({
      date: rec.panel.collected_date || rec.saved_at.slice(0, 10),
      value, unit,
      lo: conv(r.ref_low), hi: conv(r.ref_high),
      flag: r.flag, lab: rec.panel.lab_name || '', recId: rec.id, result: r,
    });
  }
  const counts = {};
  pts.forEach((p) => { counts[p.unit] = (counts[p.unit] || 0) + 1; });
  const unit = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
  const kept = pts.filter((p) => p.unit === unit).sort((a, b) => a.date.localeCompare(b.date));
  return { unit, points: kept, hidden: pts.length - kept.length };
}

export function direction(points) {
  if (points.length < 2) return null;
  const a = points[points.length - 2].value; const b = points[points.length - 1].value;
  if (!isNum(a) || !isNum(b)) return null;
  const rel = Math.abs(b - a) / (Math.abs(a) || 1);
  return rel < 0.05 ? 'stable' : b > a ? 'up' : 'down';
}

/** Analyte keys present in records, with series, ordered: most readings first, then out-of-range latest. */
export function trendKeys(records) {
  const keys = new Set();
  records.forEach((rec) => rec.panel.results.forEach((r) => r.key && keys.add(r.key)));
  return [...keys]
    .map((key) => ({ key, ...trendSeries(records, key) }))
    .filter((s) => s.points.length)
    .sort((a, b) => {
      const oa = a.points.at(-1).flag === 'low' || a.points.at(-1).flag === 'high' ? 1 : 0;
      const ob = b.points.at(-1).flag === 'low' || b.points.at(-1).flag === 'high' ? 1 : 0;
      return ob - oa || b.points.length - a.points.length;
    });
}
