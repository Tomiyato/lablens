// Trends screen: one Chart.js line per analyte with the lab reference band.
import { t, getLang } from './i18n.js';
import { html, raw, icon, STATUS_ICON, prefersReducedMotion } from './dom.js';
import { trendKeys, direction, fmtNum, fmtDate, displayName, isNum } from './model.js';
import * as store from './storage.js';

let chart = null;
let pending = null;

export function destroyTrends() {
  if (chart) { chart.destroy(); chart = null; }
  pending = null;
}

const DIR_ICON = { up: 'up', down: 'down', stable: 'minus' };

function sparkline(points) {
  const vals = points.map((p) => p.value).filter(isNum);
  if (vals.length < 2) return raw('<svg class="spark" width="64" height="22" aria-hidden="true"></svg>');
  const min = Math.min(...vals); const max = Math.max(...vals);
  const span = max - min || 1;
  const step = 60 / (vals.length - 1);
  const pts = vals.map((v, i) => `${(2 + i * step).toFixed(1)},${(19 - ((v - min) / span) * 16).toFixed(1)}`);
  const last = pts.at(-1).split(',');
  return raw(`<svg class="spark" width="64" height="22" viewBox="0 0 64 22" aria-hidden="true"><polyline points="${pts.join(' ')}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${last[0]}" cy="${last[1]}" r="2.5" fill="currentColor"/></svg>`);
}

const nameFor = (s) => displayName(s.points.at(-1).result);

export function renderTrends(ctx, arg) {
  const { S } = ctx;
  const all = store.listRecords();
  const hasDemo = all.some((r) => r.demo);
  const hasReal = all.some((r) => !r.demo);
  const records = ctx.scopedRecords().slice().reverse(); // oldest first
  const head = html`
    <header class="page-head">
      <div>
        <h1>${t('trends.title')}</h1>
        <p class="lead">${t('trends.lead')}</p>
      </div>
      ${hasDemo && hasReal ? html`
        <div class="seg" role="group" aria-label="${t('scope.label')}">
          ${['real', 'demo'].map((sc) => html`<button type="button" class="seg-btn" id="scope-${sc}" data-action="scope" data-scope="${sc}" aria-pressed="${(S.scope || 'real') === sc}">${t(`scope.${sc}`)}</button>`)}
        </div>` : ''}
    </header>`;

  if (!records.length) {
    return html`${head}
      <div class="card empty">
        <div class="empty-art" aria-hidden="true">${icon('trends', { size: 36 })}</div>
        <h2>${t('trends.none.title')}</h2>
        <p>${t('trends.none.body')}</p>
        <div class="btn-row center"><button type="button" class="btn btn-primary" data-action="try-demo">${icon('flask', { size: 18 })}${t('home.demo')}</button></div>
      </div>`;
  }

  const series = trendKeys(records);
  let key = arg || S.trendKey;
  if (!series.some((s) => s.key === key)) key = series[0]?.key;
  S.trendKey = key;
  const sel = series.find((s) => s.key === key);
  if (!sel) return head;

  const name = nameFor(sel);
  const last = sel.points.at(-1);
  const dir = direction(sel.points);
  const latestRec = records.at(-1);
  const exp = store.getExplanation(latestRec, getLang(), S.level) || null;
  const change = exp?.changes?.find((c) => c.key === key);
  pending = { sel, name };

  return html`
  ${head}
  ${records.some((r) => r.demo) ? html`<p class="tag tag-demo tag-block">${icon('flask', { size: 14 })}${t('demo.badge')}</p>` : ''}
  <div class="trends-layout">
    <nav class="analyte-list" aria-label="${t('trends.pick')}">
      <p class="list-title">${t('trends.pick')}</p>
      <ul>
        ${series.map((s) => {
          const lp = s.points.at(-1);
          const d = direction(s.points);
          const out = lp.flag === 'low' || lp.flag === 'high';
          return html`<li>
            <button type="button" class="analyte-btn ${out ? 'is-out' : ''}" id="an-${s.key}" data-action="trend-key" data-key="${s.key}" aria-pressed="${s.key === key}">
              <span class="an-name">${nameFor(s)}</span>
              <span class="an-meta">
                <span class="an-val">${fmtNum(lp.value)} <small>${s.unit}</small></span>
                ${out ? html`<span class="an-flag">${icon(STATUS_ICON[lp.flag], { size: 12 })}<span class="visually-hidden">${t(`status.${lp.flag}`)}</span></span>` : ''}
              </span>
              <span class="an-spark">${sparkline(s.points)}${d ? html`<span class="visually-hidden">${t(`trend.${d}`)}</span>` : ''}</span>
            </button>
          </li>`;
        })}
      </ul>
    </nav>

    <section class="card trend-main" aria-labelledby="trend-title">
      <div class="trend-head">
        <div>
          <h2 id="trend-title">${name}</h2>
          <p class="muted small">${sel.unit} · ${t('trends.points', { n: sel.points.length })}</p>
        </div>
        <div class="trend-latest">
          <span class="small muted">${t('trends.latest')}</span>
          <span class="trend-latest-val">${fmtNum(last.value)} <small>${sel.unit}</small></span>
          <span class="trend-badges">
            <span class="pill s-${last.flag || 'unknown'}">${icon(STATUS_ICON[last.flag] || 'minus', { size: 14 })}<span>${t(`status.${last.flag || 'unknown'}`)}</span></span>
            ${dir ? html`<span class="pill s-neutral">${icon(DIR_ICON[dir], { size: 14 })}<span>${t(`trend.${dir}`)}</span></span>` : ''}
          </span>
        </div>
      </div>

      ${sel.points.length < 2 ? html`<p class="callout callout-info">${icon('info', { size: 18 })}<span>${t('trends.one')}</span></p>` : ''}

      <div class="chart-box">
        <canvas id="trend-canvas" role="img" aria-label="${t('trends.chartLabel', { name, unit: sel.unit })}. ${sel.points.map((p) => `${fmtDate(p.date)}: ${fmtNum(p.value)}`).join('; ')}"></canvas>
        <p class="chart-fallback" id="chart-fallback" hidden>${t('trends.chartFallback')}</p>
      </div>
      <p class="chart-key" aria-hidden="true">
        <span><i class="key-band"></i>${t('trends.band')}</span>
        <span><i class="key-dot key-normal"></i>${t('status.normal')}</span>
        <span><i class="key-dot key-out"></i>${t('results.filter.out')}</span>
      </p>

      ${sel.hidden ? html`<p class="muted small">${icon('info', { size: 14 })}${t('trends.otherUnits', { n: sel.hidden })}</p>` : ''}
      ${change ? html`<p class="trend-change"><span class="dir dir-${change.direction}" aria-hidden="true">${icon(DIR_ICON[change.direction] || 'minus', { size: 16 })}</span>${change.text}</p>` : ''}

      <div class="table-scroll">
        <table class="data-table">
          <caption>${t('trends.table')}</caption>
          <thead><tr>
            <th scope="col">${t('trends.col.date')}</th><th scope="col">${t('trends.col.value')}</th>
            <th scope="col">${t('trends.col.ref')}</th><th scope="col">${t('check.col.status')}</th><th scope="col">${t('trends.col.lab')}</th>
          </tr></thead>
          <tbody>
            ${sel.points.slice().reverse().map((p) => html`<tr>
              <th scope="row"><a href="#/results/${p.recId}">${fmtDate(p.date)}</a></th>
              <td class="num">${fmtNum(p.value)} ${sel.unit}</td>
              <td>${isNum(p.lo) || isNum(p.hi) ? `${isNum(p.lo) ? fmtNum(p.lo) : '…'} – ${isNum(p.hi) ? fmtNum(p.hi) : '…'}` : '—'}</td>
              <td><span class="pill s-${p.flag || 'unknown'}">${icon(STATUS_ICON[p.flag] || 'minus', { size: 13 })}<span>${t(`status.${p.flag || 'unknown'}`)}</span></span></td>
              <td>${p.lab}</td>
            </tr>`)}
          </tbody>
        </table>
      </div>
    </section>
  </div>`;
}

export function mountTrends() {
  if (!pending) return;
  const canvas = document.getElementById('trend-canvas');
  if (!canvas) return;
  const Chart = window.Chart;
  if (!Chart) {
    canvas.hidden = true;
    document.getElementById('chart-fallback').hidden = false;
    return;
  }
  const { sel, name } = pending;
  const css = getComputedStyle(document.documentElement);
  const v = (n, fb) => css.getPropertyValue(n).trim() || fb;
  const brand = v('--brand', '#0e7c72');
  const okColor = v('--ok-solid', '#2f9e62');
  const outColor = v('--out-solid', '#d97706');
  const ink2 = v('--ink-2', '#4b515a');
  const grid = v('--line-soft', '#ece9e3');

  const pts = sel.points;
  const day = 86400000;
  const xs = pts.map((p) => Date.parse(`${p.date}T12:00:00`));
  const xmin = Math.min(...xs); const xmax = Math.max(...xs);
  const pad = Math.max((xmax - xmin) * 0.07, 25 * day);
  const hasLo = pts.some((p) => isNum(p.lo));
  const hasHi = pts.some((p) => isNum(p.hi));
  const bandData = (k) => {
    const d = pts.map((p, i) => ({ x: xs[i], y: isNum(p[k]) ? p[k] : null }));
    const first = d.find((q) => q.y != null); const lastP = [...d].reverse().find((q) => q.y != null);
    if (!first) return d;
    return [{ x: xmin - pad, y: first.y }, ...d, { x: xmax + pad, y: lastP.y }];
  };
  const out = (p) => p.flag === 'low' || p.flag === 'high';
  const bandStyle = { borderWidth: 1, borderColor: 'rgba(47,158,98,0.45)', borderDash: [4, 4], pointRadius: 0, pointHoverRadius: 0, backgroundColor: 'rgba(47,158,98,0.12)', tension: 0, spanGaps: true };

  const datasets = [];
  if (hasHi) datasets.push({ ...bandStyle, label: 'ref_high', data: bandData('hi'), fill: hasLo ? '+1' : 'origin', order: 3 });
  if (hasLo) datasets.push({ ...bandStyle, label: 'ref_low', data: bandData('lo'), fill: hasHi ? false : 'end', order: 4 });
  const valueIdx = datasets.length;
  datasets.push({
    label: name,
    data: pts.map((p, i) => ({ x: xs[i], y: p.value })),
    borderColor: brand,
    borderWidth: 2,
    tension: 0,
    pointRadius: 7,
    pointHoverRadius: 9,
    pointHitRadius: 18,
    pointStyle: pts.map((p) => (out(p) ? 'rectRot' : 'circle')),
    pointBackgroundColor: pts.map((p) => (out(p) ? outColor : okColor)),
    pointBorderColor: '#fff',
    pointBorderWidth: 2,
    fill: false,
    order: 1,
  });

  const ys = pts.flatMap((p) => [p.value, p.lo, p.hi]).filter(isNum);
  let ymin = Math.min(...ys); let ymax = Math.max(...ys);
  const ypad = (ymax - ymin) * 0.15 || Math.abs(ymax) * 0.2 || 1;
  ymin = hasHi && !hasLo ? 0 : Math.max(ymin >= 0 ? 0 : -Infinity, ymin - ypad);
  ymax += ypad;
  // suggested* lets Chart.js round the axis to clean tick values.

  const font = { family: "Inter, 'Segoe UI', system-ui, sans-serif", size: 12 };
  chart = new Chart(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: prefersReducedMotion() ? false : { duration: 450 },
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      layout: { padding: { top: 8, right: 8 } },
      scales: {
        x: {
          type: 'linear',
          min: xmin - pad,
          max: xmax + pad,
          afterBuildTicks: (axis) => { axis.ticks = xs.map((value) => ({ value })); },
          ticks: {
            font, color: ink2, maxRotation: 0, autoSkip: true,
            callback: (val) => fmtDate(new Date(val).toISOString().slice(0, 10), { month: 'short', year: 'numeric' }),
          },
          grid: { display: false },
          border: { color: grid },
        },
        y: {
          suggestedMin: ymin,
          suggestedMax: ymax,
          beginAtZero: hasHi && !hasLo,
          ticks: { font, color: ink2, maxTicksLimit: 7, callback: (val) => fmtNum(val) },
          grid: { color: grid },
          border: { display: false },
          title: { display: true, text: sel.unit, font, color: ink2 },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          filter: (item) => item.datasetIndex === valueIdx,
          backgroundColor: '#1c1f24',
          padding: 10,
          cornerRadius: 8,
          titleFont: { ...font, weight: '600' },
          bodyFont: font,
          displayColors: false,
          callbacks: {
            title: (items) => (items[0] ? fmtDate(pts[items[0].dataIndex].date) : ''),
            label: (item) => {
              const p = pts[item.dataIndex];
              return `${fmtNum(p.value)} ${sel.unit} — ${t(`status.${p.flag || 'unknown'}`)}`;
            },
            afterLabel: (item) => pts[item.dataIndex].lab || '',
          },
        },
      },
    },
  });
}
