/* Panorama of the selected dial's surroundings: draw what stands in the way
 * and see which part of the Sun's path it hides. */
import { $, clamp, fmtClockMin } from './util.js';
import { SKYLINE_BINS, packSkyline, selected, skylineHeights, state } from './state.js';
import { evaluate, wasm } from './core.js';
import { sizeCanvas } from './scene.js';
import { requestRender } from './render.js';

const PANO_PAD = { l: 34, r: 8, t: 8, b: 22 }, PANO_H = 220;
const BIN = 360 / SKYLINE_BINS;
const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** Azimuth at the left edge: the noon Sun's side goes in the middle. */
const leftEdge = dial => dial.lat < 0 ? 180 : 0;

/** The Sun's way across the sky on a date: [azimuth, altitude, clock min]. */
let pathCache = new Map();
function dayPath(dial, date) {
  const key = [dial.lat, dial.lon, dial.zone, dial.tz, date].join('|');
  if (!pathCache.has(key)) {
    if (pathCache.size > 40) pathCache = new Map();
    const pts = [];
    for (let m = 0; m <= 1440; m += 10) {
      const e = evaluate(dial, date, m, false);
      pts.push([e.az, e.apparentAlt, m]);
    }
    pathCache.set(key, pts);
  }
  return pathCache.get(key);
}

let panoKey = '';
export function drawSkyline(ev) {
  const el = $('skyline');
  if (!wasm || $('sky-panel').open === false) return;
  const { dial, a, b } = ev;
  const W = el.clientWidth || 920, H = PANO_H;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const key = [JSON.stringify(dial), state.dateA, b ? state.dateB : '', state.clockMin, W, dpr].join('|');
  if (key === panoKey) return;
  panoKey = key;
  const { l, r, t, b: foot } = PANO_PAD;
  const from = leftEdge(dial);
  const X = az => l + ((az - from + 720) % 360) / 360 * (W - l - r);
  const Y = alt => t + (90 - alt) / 90 * (H - t - foot);
  const g = el.getContext('2d');
  sizeCanvas(el, W, H, dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#101c2b'; g.fillRect(0, 0, W, H);
  g.font = '12px system-ui, sans-serif'; g.lineWidth = 1;
  g.textAlign = 'right';
  for (let alt = 0; alt <= 90; alt += 30) {
    g.strokeStyle = 'rgba(255,255,255,.12)';
    g.beginPath(); g.moveTo(l, Y(alt)); g.lineTo(W - r, Y(alt)); g.stroke();
    g.fillStyle = '#9fb4c8'; g.fillText(`${alt}°`, l - 5, Y(alt) + (alt === 90 ? 9 : 4));
  }
  g.textAlign = 'center';
  for (let i = 1; i < 8; i++) {
    const az = (from + i * 45) % 360;
    g.fillStyle = '#9fb4c8'; g.fillText(DIRECTIONS[az / 45], X(az), H - 7);
  }

  const path = (date, color, width) => {
    g.strokeStyle = color; g.lineWidth = width; g.beginPath();
    let last = null;
    for (const [az, alt] of dayPath(dial, date)) {
      const x = X(az);
      if (alt < 0) { last = null; continue; }
      if (last === null || Math.abs(x - last) > (W - l - r) / 2) g.moveTo(x, Y(alt)); else g.lineTo(x, Y(alt));
      last = x;
    }
    g.stroke();
  };
  const year = state.dateA.slice(0, 4);
  for (const day of ['06-21', '12-21', '03-20']) path(`${year}-${day}`, 'rgba(255,255,255,.28)', 1);
  if (b) path(state.dateB, '#7fd4e8', 2);
  path(state.dateA, '#ffd98a', 2);

  // In front of the paths: what is behind it cannot be seen from the dial.
  g.fillStyle = 'rgba(58,72,58,.86)';
  const heights = skylineHeights(dial);
  heights.forEach((h, i) => {
    if (h) g.fillRect(X((i + 0.01) * BIN), Y(h), (W - l - r) / SKYLINE_BINS + 0.5, Y(0) - Y(h));
  });
  g.fillStyle = '#ffe9b8'; // hours of date A stay legible on top
  for (const [az, alt, m] of dayPath(dial, state.dateA))
    if (m % 180 === 0 && m < 1440 && alt > 0) {
      g.beginPath(); g.arc(X(az), Y(alt), 2.5, 0, 2 * Math.PI); g.fill();
      if (W > 480) g.fillText(fmtClockMin(m), clamp(X(az), l + 16, W - r - 16), Math.max(Y(alt) - 6, 12));
    }
  const sun = (e, color) => {
    if (!e.above) return;
    g.beginPath(); g.arc(X(e.az), Y(e.apparentAlt), 6, 0, 2 * Math.PI);
    g.fillStyle = g.strokeStyle = color; g.lineWidth = 2;
    if (e.blocked) g.stroke(); else g.fill();
  };
  if (b) sun(b, '#8cdcf0');
  sun(a, '#ffd66e');
}

export function bindSkyline() {
  const el = $('skyline');
  let last = null; // bin and height under the pointer while drawing
  const paint = e => {
    const rect = el.getBoundingClientRect(), dial = selected();
    const { l, r, t, b } = PANO_PAD;
    const f = clamp((e.clientX - rect.left - l) / (rect.width - l - r), 0, 1 - 1e-9);
    const alt = 90 * (1 - (e.clientY - rect.top - t) / (rect.height - t - b));
    const now = { at: Math.floor(f * SKYLINE_BINS), h: Math.round(clamp(alt, 0, 90)) };
    const start = last || now, steps = Math.abs(now.at - start.at);
    const heights = skylineHeights(dial), shift = leftEdge(dial) / BIN;
    for (let k = 0; k <= steps; k++) {
      const s = steps ? k / steps : 1;
      heights[(Math.round(start.at + (now.at - start.at) * s) + shift) % SKYLINE_BINS] =
        Math.round(start.h + (now.h - start.h) * s);
    }
    dial.skyline = packSkyline(heights);
    last = now;
    requestRender();
  };
  el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); last = null; paint(e); });
  el.addEventListener('pointermove', e => { if (last) paint(e); });
  for (const ev of ['pointerup', 'pointercancel']) el.addEventListener(ev, () => { last = null; });

  $('sky-panel').addEventListener('toggle', requestRender);
  $('sky-add').onclick = () => {
    const read = id => $(id).value.trim() === '' ? NaN : Number($(id).value);
    const [from, to, height] = ['sky-from', 'sky-to', 'sky-height'].map(read);
    const ok = [from, to].every(v => v >= 0 && v <= 360) && height > 0 && height <= 90;
    $('sky-status').textContent = ok ? '' : 'Directions go from 0 to 360°, heights from 1 to 90°.';
    if (!ok) return;
    const dial = selected(), heights = skylineHeights(dial);
    // Clockwise from the first direction to the second, through north if need be.
    const first = Math.floor(from / BIN);
    const end = Math.max(first + 1, Math.ceil((to < from ? to + 360 : to) / BIN));
    for (let i = first; i < end; i++)
      heights[i % SKYLINE_BINS] = Math.max(heights[i % SKYLINE_BINS], Math.max(1, Math.round(height)));
    dial.skyline = packSkyline(heights);
    requestRender();
  };
  $('sky-clear').onclick = () => { selected().skyline = ''; $('sky-status').textContent = ''; requestRender(); };
}
