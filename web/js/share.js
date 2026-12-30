/* Share links, and the bench remembered between visits. */
import { $, clamp } from './util.js';
import { isSkyline, setNextId, state } from './state.js';
import { wasm, zoneName } from './core.js';
import { homeCam } from './scene.js';
import { render } from './render.js';
import { setLive, stopPlay } from './playback.js';
import { syncAll } from './controls.js';
import { tour } from './tour.js';

export function encodeState() {
  const payload = {
    // Zone ids can shift when the tz data is regenerated, so names go along.
    v: 2, dials: state.dials.map(d => ({ ...d, zoneName: wasm && d.zone >= 0 ? zoneName(d.zone) : undefined })), selectedId: state.selectedId,
    dateA: state.dateA, dateB: state.dateB, compare: state.compare,
    clockMin: Math.floor(state.clockMin), show: state.show,
    clockBasis: state.clockBasis, penumbra: state.penumbra, cam: state.cam,
    focus: state.focus, chartMetric: state.chartMetric,
  };
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** Share links are untrusted input: rebuild every field with a known type and
 *  range instead of adopting whatever the payload carries. */
const finite = (x, lo, hi, fallback) =>
  typeof x === 'number' && Number.isFinite(x) ? clamp(x, lo, hi) : fallback;
export const isoDate = (x, fallback) =>
  typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) ? x : fallback;
function cleanDial(raw, id) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const lat = finite(raw.lat, -90, 90, 0);
  const dial = {
    id, name: String(raw.name ?? 'Dial').slice(0, 60), lat, lon: finite(raw.lon, -180, 180, 0),
    tz: finite(raw.tz, -12, 14, 0), zone: Math.trunc(finite(raw.zone, -1, 9999, -1)),
    type: Math.trunc(finite(raw.type, 0, 4, 0)), azimuth: finite(raw.azimuth, -180, 180, 0),
    wall: finite(raw.wall, -180, 180, 0), tilt: finite(raw.tilt, -45, 45, 0),
    magnetic: finite(raw.magnetic, -30, 30, 0), magneticAuto: !!raw.magneticAuto,
    planeAz: finite(raw.planeAz, 0, 360, 180), planeTilt: finite(raw.planeTilt, 0, 90, 45),
    gnomonLock: raw.gnomonLock !== false, gnomonAngle: finite(raw.gnomonAngle, 0, 90, Math.abs(lat)),
    skyline: isSkyline(raw.skyline) ? raw.skyline : '',
  };
  if (typeof raw.zoneName === 'string') pendingZones.set(id, raw.zoneName);
  return dial;
}
const pendingZones = new Map(); // dial id -> zone name, until the core is up
export function resolveZones() {
  if (!wasm) return;
  const count = wasm.sundial_zone_count();
  for (const d of state.dials) {
    const name = pendingZones.get(d.id);
    if (name !== undefined && (d.zone < 0 || d.zone >= count || zoneName(d.zone) !== name))
      d.zone = Array.from({ length: count }, (_, i) => i).find(i => zoneName(i) === name) ?? -1;
    if (d.zone >= count) d.zone = -1;
  }
  pendingZones.clear();
}
export function decodeState(code) {
  const json = decodeURIComponent(escape(atob(code.replace(/-/g, '+').replace(/_/g, '/'))));
  const payload = JSON.parse(json);
  if (!payload || !Array.isArray(payload.dials) || !payload.dials.length) return false;
  pendingZones.clear();
  const ids = new Set();
  state.dials = payload.dials.slice(0, 6).map((raw, i) => {
    let id = Math.trunc(finite(raw?.id, 1, 1e9, i + 1));
    while (ids.has(id)) id++;
    ids.add(id);
    return cleanDial(raw, id);
  });
  setNextId(Math.max(...ids) + 1);
  state.selectedId = ids.has(payload.selectedId) ? payload.selectedId : state.dials[0].id;
  state.dateA = isoDate(payload.dateA, state.dateA);
  state.dateB = isoDate(payload.dateB, state.dateB);
  state.compare = !!payload.compare;
  state.clockMin = finite(payload.clockMin, 0, 1439, 720);
  for (const key of Object.keys(state.show))
    if (typeof payload.show?.[key] === 'boolean') state.show[key] = payload.show[key];
  state.clockBasis = payload.clockBasis === 'dst' ? 'dst' : 'std';
  state.penumbra = finite(payload.penumbra, 1, 20, 1);
  state.chartMetric = ['eot', 'daylen', 'sunlit', 'error', 'noon', 'decl'].includes(payload.chartMetric)
    ? payload.chartMetric : 'eot';
  state.focus = !!payload.focus;
  const cam = payload.cam || {}, home = homeCam();
  state.cam = { yaw: finite(cam.yaw, -1e6, 1e6, home.yaw), pitch: finite(cam.pitch, 4, 88, home.pitch),
    dist: finite(cam.dist, 4, 45, home.dist) };
  resolveZones();
  return true;
}
function restoreFromHash() {
  try {
    if (location.hash && location.hash.startsWith('#s='))
      return decodeState(location.hash.slice(3));
  } catch (err) { /* malformed share link: fall through to defaults */ }
  return false;
}

/* The bench is remembered between visits, in the share-link format. A bench
 * opened from a share link is not, so looking at one never replaces yours. */
const BENCH_KEY = 'sundial3d.bench';
const DEFAULT_BENCH = encodeState();
let fromLink = false, saveTimer = null, savedBench = null;
export function restoreBench() {
  // "Copy share link" leaves the link in the address bar; the marker tells a
  // reload of your own bench from someone opening that link.
  if (!history.state?.ownBench && restoreFromHash()) { fromLink = true; return; }
  try {
    const code = localStorage.getItem(BENCH_KEY);
    if (code && decodeState(code)) return;
  } catch (err) { /* storage blocked or damaged: use the defaults */ }
  restoreFromHash();
}
function saveBench() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!wasm || fromLink) return;
  const code = tour.snapshot || encodeState(); // never the tour's own scenes
  if (code === savedBench) return;
  try { localStorage.setItem(BENCH_KEY, code); savedBench = code; } catch (err) { /* storage blocked or full */ }
}
export function scheduleSave() {
  if (!saveTimer) saveTimer = setTimeout(saveBench, 500);
}

/** Share button, pasted links, saving on the way out, reset. */
export function bindShare() {
  $('share').onclick = async () => {
    const url = location.href.split('#')[0] + '#s=' + encodeState();
    try { history.replaceState(fromLink ? null : { ownBench: true }, '', url); } catch (err) { /* file:// */ }
    const btn = $('share');
    try {
      await navigator.clipboard.writeText(url);
      btn.textContent = 'Link copied ✓';
    } catch (err) {
      btn.textContent = 'Link in address bar';
    }
    setTimeout(() => btn.textContent = 'Copy share link', 2500);
  };
  // Pasting a share link into the open page only changes the hash.
  window.addEventListener('hashchange', () => {
    setLive(false); stopPlay();
    saveBench(); // your own bench, before the link replaces it
    if (restoreFromHash()) { fromLink = true; syncAll(); render(); }
  });
  window.addEventListener('pagehide', saveBench);
  $('reset-bench').onclick = () => {
    if (!confirm('Replace all dials and settings with the starting scene?')) return;
    setLive(false); stopPlay();
    decodeState(DEFAULT_BENCH);
    syncAll(); render();
  };
}
