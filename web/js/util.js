/* Small helpers: DOM, vectors, colours, formatting. */
export const escapeHtml = str => String(str).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** UTC+05:45 style; seconds only for local-mean-time eras. */
export function fmtOffset(h) {
  const t = Math.round(Math.abs(h) * 3600), pad = x => String(x).padStart(2, '0');
  const m = Math.floor(t / 60) % 60, sec = t % 60;
  return `UTC${h < 0 ? '−' : '+'}${Math.floor(t / 3600)}${m || sec ? ':' + pad(m) : ''}${sec ? ':' + pad(sec) : ''}`;
}

export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = a => { const l = Math.hypot(...a) || 1; return mul(a, 1 / l); };
export const len = a => Math.hypot(...a);

/** Bounded memo: these are recomputed only when their inputs change. */
export function memo(limit, compute) {
  const cache = new Map();
  return (key, ...args) => {
    if (cache.has(key)) return cache.get(key);
    if (cache.size >= limit) cache.clear();
    const value = compute(...args);
    cache.set(key, value);
    return value;
  };
}

export function fmtLatLon(d) {
  const la = `${Math.abs(d.lat).toFixed(1)}°${d.lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(d.lon).toFixed(1)}°${d.lon >= 0 ? 'E' : 'W'}`;
  return `${la} ${lo}`;
}

export const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
export function mixRgb(c1, c2, t) {
  const a = hexRgb(c1), b = hexRgb(c2);
  return a.map((v, i) => v + (b[i] - v) * t);
}

export const wrap = (x, period) => ((x + period / 2) % period + period) % period - period / 2;
export const fmtClockMin = m => {
  if (!Number.isFinite(m)) return '—';
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
export const fmtHours = h => Number.isFinite(h) ? fmtClockMin(h * 60) : '—';
export const fmtSigned = (x, unit, digits = 1) =>
  Number.isFinite(x) ? `${x < 0 && Number(x.toFixed(digits)) !== 0 ? '−' : '+'}${Math.abs(x).toFixed(digits)}${unit}` : '—';
export const fmtDur = m => {
  if (!Number.isFinite(m)) return '—';
  m = Math.round(m);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};

export const $ = id => document.getElementById(id);
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
