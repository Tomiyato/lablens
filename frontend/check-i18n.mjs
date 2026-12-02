// Verifies that every language in i18n.js has exactly the same keys.
// Usage: node frontend/check-i18n.mjs
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { STRINGS, ANALYTES, LANGS } = await import(pathToFileURL(join(here, 'i18n.js')).href);

let failed = false;
function compare(label, table) {
  const base = new Set(Object.keys(table.en));
  for (const lang of LANGS) {
    const keys = new Set(Object.keys(table[lang] || {}));
    const missing = [...base].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !base.has(k));
    const empty = [...keys].filter((k) => !String(table[lang][k]).trim());
    console.log(`${label}.${lang}: ${keys.size} keys` + (missing.length ? ` | missing: ${missing.join(', ')}` : '') + (extra.length ? ` | extra: ${extra.join(', ')}` : '') + (empty.length ? ` | empty: ${empty.join(', ')}` : ''));
    if (missing.length || extra.length || empty.length) failed = true;
  }
}
compare('STRINGS', STRINGS);
compare('ANALYTES', ANALYTES);

// Placeholders like {name} must match across languages.
const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
for (const k of Object.keys(STRINGS.en)) {
  for (const lang of LANGS) {
    if (STRINGS[lang][k] != null && ph(STRINGS[lang][k]) !== ph(STRINGS.en[k])) {
      console.log(`placeholder mismatch: ${lang} ${k}`);
      failed = true;
    }
  }
}
console.log(failed ? 'FAIL' : 'OK: all languages have identical key sets and placeholders');
process.exit(failed ? 1 : 0);
