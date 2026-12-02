// Browser-only persistence (localStorage). Nothing here ever leaves the device
// except through the explicit API calls in api.js.

const KEY = 'lablens.v1';
const PREFS_KEY = 'lablens.prefs';
const EXPORT_FORMAT = 'lablens-export';

const emptyProfile = () => ({ sex: null, age: null, pregnant: false, notes: '' });
const emptyStore = () => ({ version: 1, profile: emptyProfile(), records: [] });

let store = read();
const listeners = new Set();

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return emptyStore();
    const s = JSON.parse(raw);
    if (!s || !Array.isArray(s.records)) return emptyStore();
    return { version: 1, profile: { ...emptyProfile(), ...(s.profile || {}) }, records: s.records };
  } catch {
    return emptyStore();
  }
}

function write() {
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch (e) {
    console.warn('LabLens: could not save to localStorage', e);
  }
  listeners.forEach((fn) => fn());
}

export function onStoreChange(fn) { listeners.add(fn); }

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

export const recordDate = (rec) => rec.panel.collected_date || rec.saved_at.slice(0, 10);

// Newest first.
export function listRecords() {
  return [...store.records].sort((a, b) => recordDate(b).localeCompare(recordDate(a)) || b.saved_at.localeCompare(a.saved_at));
}

export const getRecord = (id) => store.records.find((r) => r.id === id) || null;
export const latestRecord = () => listRecords()[0] || null;
export const hasDemo = () => store.records.some((r) => r.demo);

export function addRecord(panel, { demo = false, explanations = {} } = {}) {
  const rec = { id: uid(), saved_at: new Date().toISOString(), demo, panel, explanations };
  store.records.push(rec);
  write();
  return rec;
}

export function updatePanel(id, panel) {
  const rec = getRecord(id);
  if (!rec) return;
  rec.panel = panel;
  if (!rec.demo) rec.explanations = {}; // values changed: old explanations no longer apply
  write();
}

export function setExplanation(id, lang, level, exp) {
  const rec = getRecord(id);
  if (!rec) return;
  rec.explanations[`${lang}:${level}`] = exp;
  write();
}

export function getExplanation(rec, lang, level) {
  if (!rec) return null;
  const e = rec.explanations || {};
  if (rec.demo) return e[`${lang}:simple`] || null;
  return e[`${lang}:${level}`] || null;
}

export function deleteRecord(id) {
  store.records = store.records.filter((r) => r.id !== id);
  write();
}

export function removeDemo() {
  store.records = store.records.filter((r) => !r.demo);
  write();
}

export function deleteAll() {
  store = emptyStore();
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
  write();
}

export const getProfile = () => ({ ...store.profile });

export function saveProfile(profile) {
  store.profile = { ...emptyProfile(), ...profile };
  write();
}

// Earlier panels (strictly before `rec`), newest first, max 10 — for /api/explain.
export function historyBefore(rec, max = 10) {
  const d = recordDate(rec);
  return listRecords().filter((r) => r.id !== rec.id && recordDate(r) <= d).slice(0, max).map((r) => r.panel);
}

export function exportData() {
  return {
    format: EXPORT_FORMAT,
    version: 1,
    exported_at: new Date().toISOString(),
    profile: store.profile,
    records: store.records,
  };
}

// Merges imported records (dedupe by id); returns the number of records added.
export function importData(obj) {
  if (!obj || obj.format !== EXPORT_FORMAT || !Array.isArray(obj.records)) throw new Error('bad-format');
  const known = new Set(store.records.map((r) => r.id));
  let added = 0;
  for (const r of obj.records) {
    if (!r || !r.panel || !Array.isArray(r.panel.results)) continue;
    const rec = {
      id: typeof r.id === 'string' && !known.has(r.id) ? r.id : uid(),
      saved_at: typeof r.saved_at === 'string' ? r.saved_at : new Date().toISOString(),
      demo: !!r.demo,
      panel: r.panel,
      explanations: r.explanations && typeof r.explanations === 'object' ? r.explanations : {},
    };
    if (known.has(r.id) && JSON.stringify(getRecord(r.id).panel) === JSON.stringify(r.panel)) continue;
    known.add(rec.id);
    store.records.push(rec);
    added++;
  }
  if (obj.profile && typeof obj.profile === 'object') store.profile = { ...emptyProfile(), ...obj.profile };
  write();
  return added;
}

// Small UI preferences (language, detail level), kept separate from health data.
export function getPref(name, fallback) {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')[name] ?? fallback; } catch { return fallback; }
}
export function setPref(name, value) {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    p[name] = value;
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch { /* ignore */ }
}
