/* Year chart of the selected dial. */
import { $, clamp, fmtClockMin, fmtDur, fmtSigned } from './util.js';
import { selected, state } from './state.js';
import { evaluate, readingError, sunlight, wasm } from './core.js';
import { sizeCanvas } from './scene.js';
import { render } from './render.js';
import { setLive, stopPlay } from './playback.js';

let chartKey = '', chartHover = null, chartData = null;
const CHART_PAD = { l: 58, r: 16, t: 34, b: 28 };
/** Round tick step for a value range; clock-like metrics get clock-like steps. */
function tickStep(span, clocky) {
  const steps = clocky ? [1 / 60, 2 / 60, 5 / 60, 10 / 60, 0.25, 0.5, 1, 2, 3, 6]
    : [1, 2, 5].flatMap(k => [0.1, 1, 10, 100].map(p => k * p)).sort((p, q) => p - q);
  return steps.find(x => span / x <= 6) || steps[steps.length - 1];
}
const yearDays = y => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86400000;

export function drawChart() {
  const el = $('chart');
  if (!el || !el.getContext || !wasm) return;
  const dial = selected();
  const metric = state.chartMetric;
  const year = Number(state.dateA.slice(0, 4));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = el.clientWidth || 920, H = 260;
  const dataKey = [metric, JSON.stringify(dial), year,
    metric === 'error' ? Math.floor(state.clockMin / 5) : 0].join('|');
  const key = [dataKey, state.dateA, state.compare ? state.dateB : '', chartHover, W, dpr].join('|');
  if (key === chartKey) return;
  chartKey = key;
  if (!chartData || chartData.key !== dataKey) {
    const pts = [], under = []; // `under`: day length, for comparison
    for (let doy = 0; doy < yearDays(year); doy++) {
      const iso = new Date(Date.UTC(year, 0, 1 + doy)).toISOString().slice(0, 10);
      const e = evaluate(dial, iso, metric === 'error' ? state.clockMin : 720, false);
      if (metric === 'sunlit') { pts.push(sunlight(dial, iso, e).total / 60); under.push(e.dayLen / 60); continue; }
      pts.push({ eot: e.eot, daylen: e.dayLen / 60, decl: e.decl, noon: e.noon / 60, error: readingError(e) }[metric]);
    }
    chartData = { key: dataKey, pts, under };
  }
  const { pts, under } = chartData, n = pts.length;
  const { l, r, t, b } = CHART_PAD;
  const g = el.getContext('2d');
  sizeCanvas(el, W, H, dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#101c2b'; g.fillRect(0, 0, W, H);
  g.font = '12px system-ui, sans-serif';
  g.fillStyle = '#cfe0ef'; g.textAlign = 'left';
  const vals = pts.filter(Number.isFinite);
  const mean = list => list.reduce((s, v) => s + v, 0) / list.length;
  const caption = `${dial.name} · ${year}` + (metric === 'sunlit'
    ? ` · average ${fmtDur(mean(pts) * 60)} a day` : '');
  g.fillText(caption, l, 12, W - l - r);
  if (!vals.length) {
    g.fillStyle = '#9fb4c8'; g.textAlign = 'center';
    g.fillText('The dial shows no readable shadow at this clock time on any day of the year.', W / 2, H / 2);
    return;
  }
  let lo = Math.min(...vals), hi = Math.max(...vals, ...under);
  if (metric !== 'daylen' && metric !== 'noon') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  // Never zoom into rounding noise (a perfect dial's error is a flat line).
  const minSpan = { eot: 1, daylen: 1, sunlit: 1, noon: 0.25, decl: 1, error: 4 }[metric];
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const pad = (hi - lo) * 0.07;
  lo -= pad; hi += pad;
  const X = doy => l + doy / (n - 1) * (W - l - r);
  const Y = v => t + (hi - v) / (hi - lo) * (H - t - b);
  const hoursOf = metric === 'daylen' || metric === 'sunlit';
  const clocky = metric === 'noon' || hoursOf;
  const step = tickStep(hi - lo, clocky);
  const unit = { eot: ' min', error: ' min', decl: '°' }[metric];
  const show = (v, digits) => metric === 'noon' ? fmtClockMin(v * 60) : hoursOf ? fmtDur(v * 60)
    : fmtSigned(v, unit, digits);

  g.lineWidth = 1; g.textAlign = 'right';
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    const v = k * step;
    g.strokeStyle = k === 0 && !clocky ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.12)';
    g.beginPath(); g.moveTo(l, Y(v)); g.lineTo(W - r, Y(v)); g.stroke();
    g.fillStyle = '#9fb4c8';
    g.fillText(metric === 'noon' ? fmtClockMin(v * 60) : hoursOf ? (step < 1 ? fmtDur(v * 60) : `${v} h`)
      : `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(step < 1 ? 1 : 0)}${metric === 'decl' ? '°' : ''}`, l - 6, Y(v) + 4);
  }
  g.textAlign = 'center';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  months.forEach((name, m) => {
    const doy = (Date.UTC(year, m, 15) - Date.UTC(year, 0, 1)) / 86400000;
    g.fillText(W < 480 ? name[0] : name, X(doy), H - 9);
  });
  if (under.length) {
    g.strokeStyle = '#9fb4c8'; g.lineWidth = 1.2; g.setLineDash([5, 4]); g.beginPath();
    under.forEach((v, doy) => doy ? g.lineTo(X(doy), Y(v)) : g.moveTo(X(doy), Y(v)));
    g.stroke(); g.setLineDash([]);
  }
  g.strokeStyle = '#e8a33d'; g.lineWidth = 2; g.beginPath();
  let prev = NaN;
  pts.forEach((v, doy) => {
    // Break at gaps and at the DST jump in solar noon.
    const joined = Number.isFinite(prev) && !(metric === 'noon' && Math.abs(v - prev) > 0.3);
    if (Number.isFinite(v)) { if (joined) g.lineTo(X(doy), Y(v)); else g.moveTo(X(doy), Y(v)); }
    prev = v;
  });
  g.stroke();
  const marker = (doy, color, label) => {
    const v = pts[doy];
    g.strokeStyle = color; g.lineWidth = 1; g.globalAlpha = 0.7;
    g.beginPath(); g.moveTo(X(doy), t - 4); g.lineTo(X(doy), H - b); g.stroke();
    g.globalAlpha = 1;
    g.fillStyle = color;
    if (Number.isFinite(v)) { g.beginPath(); g.arc(X(doy), Y(v), 4, 0, 2 * Math.PI); g.fill(); }
    g.textAlign = X(doy) > W - 90 ? 'right' : X(doy) < l + 60 ? 'left' : 'center';
    g.fillText(`${label} ${Number.isFinite(v) ? show(v, 1) : '—'}`, X(doy), t - 8);
  };
  const doyOf = iso => (Date.parse(iso + 'T00:00:00Z') - Date.UTC(year, 0, 1)) / 86400000;
  if (chartHover !== null && chartHover < n) {
    const d = new Date(Date.UTC(year, 0, 1 + chartHover));
    marker(chartHover, '#ffffff', `${d.getUTCDate()} ${months[d.getUTCMonth()]}:`);
  } else {
    marker(doyOf(state.dateA), '#ffd98a', 'A');
    const db = doyOf(state.dateB);
    if (state.compare && db >= 0 && db < n) marker(db, '#7fd4e8', 'B');
  }
}
/** Day of year under a pointer position on the chart. */
function chartDay(e) {
  const rect = $('chart').getBoundingClientRect();
  const n = yearDays(Number(state.dateA.slice(0, 4)));
  const f = (e.clientX - rect.left - CHART_PAD.l) / (rect.width - CHART_PAD.l - CHART_PAD.r);
  return Math.round(clamp(f, 0, 1) * (n - 1));
}

/** Hover to read a day, click to make it date A. */
export function bindChart() {
  $('chart').addEventListener('pointermove', e => { chartHover = chartDay(e); drawChart(); });
  $('chart').addEventListener('pointerleave', () => { chartHover = null; drawChart(); });
  $('chart').addEventListener('click', e => {
    setLive(false); stopPlay();
    const year = Number(state.dateA.slice(0, 4));
    state.dateA = new Date(Date.UTC(year, 0, 1 + chartDay(e))).toISOString().slice(0, 10);
    $('date-a').value = state.dateA;
    render();
  });
}
