window.addEventListener('error', e => {
  const el = document.getElementById('wasm-status');
  if (el) el.textContent = '⚠ ' + (e.message || 'script error');
});
'use strict';
/* Sundial 3D web view.
 * All astronomy/geometry comes from the Rust core (WebAssembly, raw ABI —
 * see crates/sundial-core/src/wasm.rs for the buffer layout mirrored below).
 * This file only does input, a small perspective renderer, and readouts. */

// Buffer indices (keep in sync with wasm.rs)
const F = {
  decl: 0, eot: 1, hourAngle: 2, alt: 3, az: 4, apparent: 5, mean: 6,
  sunrise: 7, sunset: 8, noon: 9, dayLen: 10, polar: 11, sun: 12,
  shadowValid: 15, above: 16, inFront: 17, shadowAngle: 18, shadowLen: 19,
  indicated: 20, gnomonAngle: 21, correctGnomon: 22,
  u: 23, v: 26, normal: 29, style: 32, polarAxis: 35,
  basePt: 38, tip: 41, baseShadow: 44, tipShadow: 47, hourCount: 50, hours: 51,
  apparentAlt: 136, refraction: 137,
  moonAlt: 140, moonAz: 141, moonIllum: 142, moonAge: 143, moonCorr: 144,
  moonClassic: 145, moonReading: 146, moonVec: 147, moonDist: 150,
  eclipseSep: 151, eclipseObsc: 152, eclipseMag: 153, eclipseKind: 154,
  sunRadius: 155, moonRadius: 156,
};

// Zone ids index the core's zone table; the first 13 are fixed, so presets can
// use them before the module has loaded. -1 = manual offset.
const PRESETS = [
  { name: 'Sofia', lat: 42.6977, lon: 23.3219, tz: 3 , zone: 2},
  { name: 'Madrid', lat: 40.4168, lon: -3.7038, tz: 2 , zone: 1},
  { name: 'Tarifa', lat: 36.0143, lon: -5.6044, tz: 2 , zone: 1},
  { name: 'London', lat: 51.5074, lon: -0.1278, tz: 1 , zone: 3},
  { name: 'Reykjavík', lat: 64.1466, lon: -21.9426, tz: 0 , zone: 4},
  { name: 'Cairo', lat: 30.0444, lon: 31.2357, tz: 2 , zone: 5},
  { name: 'Quito (equator)', lat: -0.1807, lon: -78.4678, tz: -5 , zone: 6},
  { name: 'Singapore (equator)', lat: 1.3521, lon: 103.8198, tz: 8 , zone: 7},
  { name: 'Sydney', lat: -33.8688, lon: 151.2093, tz: 11 , zone: 8},
  { name: 'Cape Town', lat: -33.9249, lon: 18.4241, tz: 2 , zone: 9},
  { name: 'Longyearbyen (78°N)', lat: 78.2232, lon: 15.6267, tz: 2 , zone: 10},
  { name: 'North Pole', lat: 90, lon: 0, tz: 0 , zone: 0},
  { name: 'South Pole', lat: -90, lon: 0, tz: 0 , zone: 0},
];
const GNOMON_BASE = 0.6; // plate radius is 1.65; keeps most noon shadows on it
const PALETTE = ['#e8a33d', '#4fc3d9', '#b48ce8', '#7fd98c', '#e87a9a', '#d9d24f'];

let nextId = 1;
function makeDial(preset, type = 0) {
  return {
    id: nextId++, name: preset.name, lat: preset.lat, lon: preset.lon, tz: preset.tz,
    zone: preset.zone ?? -1,
    type, azimuth: 0, wall: 0, tilt: 0, magnetic: 0, magneticAuto: false, planeAz: 180, planeTilt: 45,
    gnomonLock: true, gnomonAngle: Math.abs(preset.lat),
  };
}
const state = {
  dials: [makeDial(PRESETS[0]), makeDial(PRESETS[8])], // Sofia + Sydney
  selectedId: 1,
  dateA: '2026-06-21', dateB: '2026-12-21', compare: true, clockMin: 720,
  show: { sunpath: true, analemma: true, numerals: true, compass: true, labels: true, webgl: true, clockcurves: false, exotic: false, moon: true },
  clockBasis: 'std',
  penumbra: 1, // Sun-disc size multiplier (1 = physical)
  cam: null, // set to homeCam() below, once the bench constants exist
  focus: false, // camera on the selected dial instead of the whole bench
  chartMetric: 'eot',
  playing: null, // 'day' | 'year'
};
const selected = () => state.dials.find(d => d.id === state.selectedId) || state.dials[0];

/* ---------------- WASM core ---------------- */
let wasm = null;
async function loadWasm() {
  let bytes;
  if (window.__WASM_BASE64) {
    const bin = atob(window.__WASM_BASE64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    const resp = await fetch('pkg/sundial_core.wasm');
    if (!resp.ok) throw new Error('could not fetch pkg/sundial_core.wasm — run scripts/build-web.sh');
    bytes = await resp.arrayBuffer();
  }
  document.getElementById('wasm-status').textContent = 'compiling Rust core…';
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;
  document.getElementById('wasm-status').textContent =
    `Rust core running in WebAssembly (${(bytes.byteLength / 1024).toFixed(0)} KiB)`;
}

const escapeHtml = str => String(str).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const zoneNameCache = new Map();
function zoneName(id) {
  if (id < 0) return 'manual';
  if (!zoneNameCache.has(id)) {
    const len = wasm.sundial_zone_name(id);
    zoneNameCache.set(id, new TextDecoder().decode(
      new Uint8Array(wasm.memory.buffer, wasm.sundial_svg_ptr(), len)));
  }
  return zoneNameCache.get(id);
}

/** UTC+05:45 style; seconds only for local-mean-time eras. */
function fmtOffset(h) {
  const t = Math.round(Math.abs(h) * 3600), pad = x => String(x).padStart(2, '0');
  const m = Math.floor(t / 60) % 60, sec = t % 60;
  return `UTC${h < 0 ? '−' : '+'}${Math.floor(t / 3600)}${m || sec ? ':' + pad(m) : ''}${sec ? ':' + pad(sec) : ''}`;
}

/** Effective UTC offset for a dial on a date: DST-aware via the Rust core,
 *  or the manual offset when zone is -1. Date A and B can differ. */
function tzFor(dial, dateStr, clockMin) {
  if (dial.zone === undefined || dial.zone < 0)
    return { offset: dial.tz, dst: false, abbr: 'manual' };
  const [y, m, d] = dateStr.split('-').map(Number);
  const offset = wasm.sundial_tz_offset(dial.zone, y, m, d, clockMin);
  const dst = !!wasm.sundial_tz_is_dst(dial.zone, y, m, d, clockMin);
  const len = wasm.sundial_tz_abbrev(dial.zone, y, m, d, clockMin);
  const abbr = new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.sundial_tz_abbrev_ptr(), len));
  return { offset, dst, abbr, zoneName: zoneName(dial.zone) };
}

/** WMM2025 / IGRF-14 magnetic declination at the dial on a date. */
function modelMagnetic(dial, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return wasm.sundial_magnetic_declination(dial.lat, dial.lon, y + ((m - 1) * 30.44 + d) / 365.25);
}
/** Alignment error from trusting a compass: the model's value when the dial
 *  is "aligned by compass", otherwise the manual slider. */
const effMagnetic = (dial, dateStr) =>
  dial.magneticAuto ? modelMagnetic(dial, dateStr) : dial.magnetic;

/** Fixed offset the engraved clock-time curves assume for this dial. */
function clockCurveTz(dial) {
  if (dial.zone < 0) return dial.tz;
  const dst = wasm.sundial_tz_dst_offset(dial.zone);
  return state.clockBasis === 'dst' && Number.isFinite(dst) ? dst
    : wasm.sundial_tz_standard_offset(dial.zone);
}
const clockCurveCache = new Map();
function clockCurves(dial) {
  const tz = clockCurveTz(dial);
  const year = Number(state.dateA.slice(0, 4));
  const key = [dial.lat, dial.lon, dial.type, dial.wall, dial.planeAz ?? 180,
               dial.planeTilt ?? 45, tz, year].join('|');
  if (clockCurveCache.has(key)) return clockCurveCache.get(key);
  if (clockCurveCache.size > 40) clockCurveCache.clear();
  const curves = [];
  for (let hour = 6; hour <= 18; hour++) {
    const n = wasm.sundial_clock_curve(dial.lat, dial.lon, dial.type, dial.wall,
      dial.planeAz ?? 180, dial.planeTilt ?? 45, GNOMON_BASE, hour, tz, year);
    const buf = new Float64Array(wasm.memory.buffer, wasm.sundial_clock_curve_ptr(), n * 3);
    const pts = [];
    for (let i = 0; i < n; i++) pts.push([buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]]);
    curves.push({ hour, pts });
  }
  clockCurveCache.set(key, curves);
  return curves;
}

const exoticCache = new Map();
function exoticCurves(dial) {
  const key = [dial.lat, dial.lon, dial.type, dial.wall, dial.planeAz ?? 180,
               dial.planeTilt ?? 45].join('|');
  if (exoticCache.has(key)) return exoticCache.get(key);
  if (exoticCache.size > 40) exoticCache.clear();
  const curves = [];
  for (const [kind, from, to, color, prefix] of
       [[0, 12, 23, '#b03a2e', 'I'], [1, 1, 14, '#6c3483', 'B']]) {
    for (let hour = from; hour <= to; hour++) {
      const n = wasm.sundial_exotic_curve(dial.lat, dial.lon, dial.type, dial.wall,
        dial.planeAz ?? 180, dial.planeTilt ?? 45, GNOMON_BASE, kind, hour);
      const buf = new Float64Array(wasm.memory.buffer, wasm.sundial_clock_curve_ptr(), n * 3);
      const pts = [];
      for (let i = 0; i < n; i++) pts.push([buf[i * 3], buf[i * 3 + 1], buf[i * 3 + 2]]);
      curves.push({ hour, color, label: prefix + hour, pts });
    }
  }
  exoticCache.set(key, curves);
  return curves;
}

function jdUtc(dateStr, clockMin, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000 + 2440587.5 + (clockMin - tz * 60) / 1440;
}

/** Evaluate one dial at one date/clock through the Rust core. The Moon and
 *  eclipse part is optional: curves over a day or year do not need it. */
function evaluate(dial, dateStr, clockMin, withMoon = true) {
  const tz = tzFor(dial, dateStr, clockMin);
  wasm.sundial_evaluate(
    jdUtc(dateStr, clockMin, tz.offset), tz.offset, dial.lat, dial.lon, dial.type,
    dial.azimuth, dial.wall, dial.tilt, effMagnetic(dial, dateStr),
    dial.gnomonLock ? NaN : dial.gnomonAngle, GNOMON_BASE,
    dial.planeAz ?? 180, dial.planeTilt ?? 45,
  );
  const b = new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), wasm.sundial_buffer_len());
  const vec = i => [b[i], b[i + 1], b[i + 2]];
  const hours = [];
  for (let i = 0; i < b[F.hourCount]; i++) {
    const o = F.hours + i * 5;
    hours.push({ hour: b[o], angle: b[o + 1], valid: !!b[o + 2], du: b[o + 3], dv: b[o + 4] });
  }
  const result = {
    tz,
    decl: b[F.decl], eot: b[F.eot], hourAngle: b[F.hourAngle], alt: b[F.alt],
    apparentAlt: b[F.apparentAlt], refraction: b[F.refraction], az: b[F.az],
    apparent: b[F.apparent], mean: b[F.mean], sunrise: b[F.sunrise], sunset: b[F.sunset],
    noon: b[F.noon], dayLen: b[F.dayLen], polar: b[F.polar], sun: vec(F.sun),
    shadowValid: !!b[F.shadowValid], above: !!b[F.above], inFront: !!b[F.inFront],
    shadowAngle: b[F.shadowAngle], shadowLen: b[F.shadowLen], indicated: b[F.indicated],
    gnomonAngle: b[F.gnomonAngle], correctGnomon: b[F.correctGnomon],
    u: vec(F.u), v: vec(F.v), normal: vec(F.normal), style: vec(F.style),
    polarAxis: vec(F.polarAxis), basePt: vec(F.basePt), tip: vec(F.tip),
    baseShadow: vec(F.baseShadow), tipShadow: vec(F.tipShadow), hours,
  };
  if (!withMoon) return result;
  wasm.sundial_moon(jdUtc(dateStr, clockMin, tz.offset), dial.lat, dial.lon);
  const mb = new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), wasm.sundial_buffer_len());
  result.moon = {
    alt: mb[F.moonAlt], az: mb[F.moonAz], illum: mb[F.moonIllum], age: mb[F.moonAge],
    corr: mb[F.moonCorr], classic: mb[F.moonClassic], reading: mb[F.moonReading],
    vec: [mb[F.moonVec], mb[F.moonVec + 1], mb[F.moonVec + 2]], dist: mb[F.moonDist],
    eclipseSep: mb[F.eclipseSep], eclipseObsc: mb[F.eclipseObsc],
    eclipseMag: mb[F.eclipseMag], eclipseKind: mb[F.eclipseKind],
    sunRadius: mb[F.sunRadius], moonRadius: mb[F.moonRadius],
  };
  return result;
}

/* ---------------- small vector helpers (rendering only) ---------------- */
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => { const l = Math.hypot(...a) || 1; return mul(a, 1 / l); };
const len = a => Math.hypot(...a);

/* ---------------- shared scene geometry ---------------- */
const canvas = document.getElementById('scene');
const glCanvas = document.getElementById('glscene');
const ctx = canvas.getContext('2d');
let view = null; // camera of the current frame

const DIAL_SPACING = 4.7;
const SKY_R = 3.2;          // radius of the little sky dome around each dial
const PLATE_R = 1.65;       // disc radius; wall plates are 3.3 x 2.5
const WALL_HALF = [1.65, 1.25];
const PLATE_THICKNESS = 0.07;
const SUN_BALL_R = 0.17;

/** Distance at which the whole bench fits the frame. */
const fitDistance = n => Math.max(8.8, ((n - 1) / 2 * DIAL_SPACING + 2.7) / 0.4);
const homeCam = () => ({ yaw: 20, pitch: 40, dist: fitDistance(state.dials.length) });
state.cam = homeCam();
const benchX = index => (index - (state.dials.length - 1) / 2) * DIAL_SPACING;

/** One camera for both renderers, picking and the text overlay. */
function buildView(w, h) {
  const { yaw, pitch, dist } = state.cam;
  const yr = yaw * Math.PI / 180, pr = pitch * Math.PI / 180;
  const focusIdx = state.focus ? state.dials.findIndex(d => d.id === selected().id) : -1;
  const target = focusIdx >= 0 ? [benchX(focusIdx), 0, 1.0] : [0, 0, 0.7];
  // Eye sits south-east of the bench by default, looking north-west-ish,
  // so a northern dial's noon line points away/up-screen.
  const eye = add(target, mul([Math.sin(yr) * Math.cos(pr), -Math.cos(yr) * Math.cos(pr), Math.sin(pr)], dist));
  const fwd = norm(sub(target, eye));
  const right = norm(cross(fwd, [0, 0, 1]));
  const up = cross(right, fwd);
  const focal = Math.min(w, h * 1.5) * 1.05;
  return {
    eye, fwd, right, up, focal, w, h,
    project(p) {
      const d = sub(p, eye);
      const z = dot(d, fwd);
      if (z < 0.2) return null;
      return { x: w / 2 + dot(d, right) * focal / z, y: h / 2 - dot(d, up) * focal / z, z };
    },
  };
}
/** Same camera as a column-major clip-space matrix. */
function viewMatrix(v) {
  const near = 0.1, far = 200;
  const row = (axis, k) => [axis[0] * k, axis[1] * k, axis[2] * k, -dot(axis, v.eye) * k];
  const X = row(v.right, 2 * v.focal / v.w), Y = row(v.up, 2 * v.focal / v.h), W = row(v.fwd, 1);
  const a = (far + near) / (far - near), b = -2 * far * near / (far - near);
  const Z = W.map((x, i) => x * a + (i === 3 ? b : 0));
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) [X, Y, Z, W].forEach((r, i) => { out[c * 4 + i] = r[c]; });
  return out;
}

const insidePlate = (dial, du, dv, margin = 0) => dial.type === 1
  ? Math.abs(du) <= WALL_HALF[0] - margin && Math.abs(dv) <= WALL_HALF[1] - margin
  : Math.hypot(du, dv) <= PLATE_R - margin;

/** Split [x, y, t, ...] samples into drawable runs: a jump in t (Sun down,
 *  DST change) or a point off the plate ends a run, so no false chords. */
function splitRuns(pts, maxStep, keep = () => true, tAt = 2) {
  const out = [];
  let last = NaN;
  for (const p of pts) {
    if (!keep(p)) continue;
    if (!(Math.abs(p[tAt] - last) <= maxStep)) out.push([]);
    out[out.length - 1].push(p);
    last = p[tAt];
  }
  return out.filter(run => run.length > 1);
}

/** Where a dial stands and what holds it up. Tilted plates are raised to
 *  clear the ground and carried on a slim post that stays behind the face. */
function dialLayout(dial, index, normal) {
  const x = benchX(index);
  if (dial.type === 1) return { O: [x, 0, 1.6], post: null };
  const slope = Math.sqrt(Math.max(0, 1 - normal[2] * normal[2]));
  const O = [x, 0, Math.max(0.58, PLATE_R * slope + 0.14)];
  if (slope < 0.1) return { O, post: { c: [x, 0], hw: 0.62, top: O[2] - PLATE_THICKNESS } };
  const hw = 0.13;
  const back = PLATE_THICKNESS + hw * (Math.abs(normal[0]) + Math.abs(normal[1]));
  const c = sub(O, mul(normal, back));
  return { O, post: { c: [c[0], c[1]], hw, top: Math.max(0.1, c[2]), plinth: true } };
}

function plateRim(dial, onFace, lift = 0) {
  if (dial.type === 1) {
    const [a, b] = WALL_HALF;
    return [[-a, -b], [a, -b], [a, b], [-a, b]].map(([du, dv]) => onFace(du, dv, lift));
  }
  return Array.from({ length: 72 }, (_, k) => {
    const t = k / 72 * 2 * Math.PI;
    return onFace(PLATE_R * Math.cos(t), PLATE_R * Math.sin(t), lift);
  });
}

/** Portion of the shadow line from p0 to p1 (dial-local ENU) on the plate. */
function clipToPlate(dial, e, p0, p1) {
  const inside = p => insidePlate(dial, dot(p, e.u), dot(p, e.v), 0.02);
  if (inside(p1)) return { end: p1, whole: true };
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inside(add(p0, mul(sub(p1, p0), mid)))) lo = mid; else hi = mid;
  }
  return { end: add(p0, mul(sub(p1, p0), lo)), whole: false };
}

/** Bounded memo: these are recomputed only when their inputs change. */
function memo(limit, compute) {
  const cache = new Map();
  return (key, ...args) => {
    if (cache.has(key)) return cache.get(key);
    if (cache.size >= limit) cache.clear();
    const value = compute(...args);
    cache.set(key, value);
    return value;
  };
}
const sunPathMemo = memo(60, dial => {
  const pts = [];
  for (let m = 0; m <= 1440; m += 15) {
    const e = evaluate(dial, state.dateA, m, false);
    if (e.apparentAlt > -1) pts.push([...mul(e.sun, SKY_R), m]);
  }
  return splitRuns(pts, 15, undefined, 3);
});
const sunPath = dial => sunPathMemo(
  [dial.lat, dial.lon, dial.zone, dial.tz, state.dateA].join('|'), dial);

/** Nodus shadow at the current clock time, every third day of the year, in
 *  dial coordinates. Broken where DST changes: the figure-8 jumps there. */
const analemmaMemo = memo(60, dial => {
  const year = Number(state.dateA.slice(0, 4)), pts = [];
  let t = 0, offset = null;
  for (let doy = 0; doy <= 366; doy += 3) {
    const ds = new Date(Date.UTC(year, 0, 1 + doy)).toISOString().slice(0, 10);
    const e = evaluate(dial, ds, state.clockMin, false);
    t += offset !== null && e.tz.offset !== offset ? 100 : 3;
    offset = e.tz.offset;
    if (e.shadowValid) pts.push([dot(e.tipShadow, e.u), dot(e.tipShadow, e.v), t]);
  }
  return splitRuns(pts, 3, p => insidePlate(dial, p[0], p[1]));
});
const analemma = dial => analemmaMemo([JSON.stringify(dial), dial.magneticAuto ? state.dateA : state.dateA.slice(0, 4),
  state.clockMin].join('|'), dial);

/** Engraved curve families of the selected dial, clipped to its plate:
 *  [{ runs, color, label, at }]. */
function engravedCurves(dial) {
  const out = [];
  const on = p => insidePlate(dial, p[0], p[1]);
  const labelAt = (pts, score) => pts.filter(p => insidePlate(dial, p[0], p[1], 0.12))
    .reduce((best, p) => !best || score(p) < score(best) ? p : best, null);
  if (state.show.clockcurves)
    for (const c of clockCurves(dial))
      out.push({ runs: splitRuns(c.pts, 1, on), color: '#0e7a65', width: 1.8, label: String(c.hour),
        at: labelAt(c.pts, p => Math.abs(p[2] - 80)) });
  if (state.show.exotic)
    for (const c of exoticCurves(dial))
      out.push({ runs: splitRuns(c.pts, 0.9, on), color: c.color, width: 1.3, label: c.label,
        // Italian and Babylonian lines cross: number them at opposite ends.
        at: labelAt(c.pts, p => c.label[0] === 'B' ? p[2] : -p[2]) });
  return out;
}

/** Magnetic north to show on the rose: the offset the dial is set to if it
 *  has one, otherwise the model's value for the place and date. */
const roseMagnetic = dial => effMagnetic(dial, state.dateA) || modelMagnetic(dial, state.dateA);

/** Is the plate lit by the Moon alone, brightly enough to read? */
const moonlit = e => e.alt < -4 && e.moon.alt > 0 && e.moon.illum > 0.25 && dot(e.moon.vec, e.normal) > 0.05;
const eclipsed = e => e.above && e.moon.eclipseObsc > 0.002;

/** Moon disc over the enlarged Sun ball, as seen from the dial: the true
 *  offset, magnified like the ball itself, laid in the screen plane. */
function moonOverSun(e, ballRadius) {
  const k = ballRadius / (e.moon.sunRadius * Math.PI / 180);
  const east = norm(cross(e.sun, [0, 0, 1])); // rightward when facing the Sun
  const upward = cross(east, e.sun);
  const d = sub(e.moon.vec, e.sun);
  return {
    offset: add(mul(view.right, dot(d, east) * k), mul(view.up, dot(d, upward) * k)),
    radius: ballRadius * e.moon.moonRadius / e.moon.sunRadius,
  };
}

/** Why there is no usable shadow, or '' when there is one. */
function shadowProblem(e) {
  if (e.shadowValid) return '';
  if (e.polar === -1 && !e.above) return 'polar night';
  if (!e.above) return moonlit(e) ? 'night — moonlight only' : 'night — no shadow';
  return 'Sun behind the face';
}

function skyColors(e) {
  const day = clamp((e.alt + 6) / 30, 0, 1);
  const dim = 1 - 0.75 * (e.moon.eclipseObsc || 0) * (e.above ? 1 : 0);
  const dusk = clamp(1 - Math.abs(e.alt - 1) / 9, 0, 1) * dim;
  const zenith = mixRgb('#0a1020', '#5e9fd4', day * dim);
  const horizon = mixRgb('#18203a', '#dbe9f1', day * dim)
    .map((v, i) => v + ([0.93, 0.56, 0.30][i] - v) * dusk * 0.65);
  return { day, dim, zenith, horizon };
}

const RENDER = { queued: false };
/** Coalesce bursts of pointer events into one frame. */
function requestRender() {
  if (typeof requestAnimationFrame !== 'function') { render(); return; }
  if (RENDER.queued) return;
  RENDER.queued = true;
  requestAnimationFrame(() => { RENDER.queued = false; render(); });
}

function sizeCanvas(c, w, h, dpr) {
  const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
}

function render() {
  if (!wasm) return;
  const evals = state.dials.map(d => ({
    dial: d,
    a: evaluate(d, state.dateA, state.clockMin),
    b: state.compare ? evaluate(d, state.dateB, state.clockMin) : null,
  }));
  const selEval = evals.find(e => e.dial.id === state.selectedId) || evals[0];
  const w = canvas.clientWidth, h = canvas.clientHeight;
  view = buildView(w, h);
  if (state.show.webgl && glReady()) renderGL(evals, selEval, w, h);
  else render2D(evals, selEval, w, h);
  updateReadout(selEval);
  syncOutputs(selEval);
  drawMap(selEval.a);
  drawChart();
  scheduleSave();
}

/** Everything that is text rather than geometry, for both renderers. */
function dialTexts(ev, O, onFace, text, isSel, ink) {
  const { dial, a, b } = ev;
  const at = p => add(O, p);
  const facing = dot(a.normal, sub(view.eye, O)) > 0;
  const centre = view.project(O);
  const small = !centre || PLATE_R * view.focal / centre.z < 80; // plate too small on screen for every numeral
  if (state.show.numerals && facing)
    for (const hl of a.hours) {
      if (!hl.valid || (small && hl.hour % 6)) continue;
      const r = dial.type === 3 ? 0.87 : hourLineEnd(dial, hl) - 0.17;
      text(onFace(hl.du * r, hl.dv * r, 0.03), String(hl.hour), ink, 12.5, hl.hour === 12, false);
    }
  if (!state.show.labels) return;
  if (state.show.compass) {
    const r = 2.45;
    // A ground label the plate itself hides from this viewpoint is not drawn.
    const hidden = p => {
      const d = sub(p, view.eye), dn = dot(d, a.normal);
      if (Math.abs(dn) < 1e-6) return false;
      const t = dot(sub(O, view.eye), a.normal) / dn;
      if (t <= 0 || t >= 1) return false;
      const q = sub(add(view.eye, mul(d, t)), O);
      return insidePlate(dial, dot(q, a.u), dot(q, a.v));
    };
    for (const [label, dx, dy, c] of COMPASS)
      if ((isSel || label === 'N') && !hidden([O[0] + dx * r, O[1] + dy * r, 0.05])) text([O[0] + dx * r, O[1] + dy * r, 0.05], label, c, 13, label === 'N');
    const mag = roseMagnetic(dial) * Math.PI / 180;
    // Skip the label where it would sit on top of the N.
    if (Math.abs(mag) > 0.12 && !small && !hidden([O[0] + r * Math.sin(mag), O[1] + r * Math.cos(mag), 0.05]))
      text([O[0] + r * Math.sin(mag), O[1] + r * Math.cos(mag), 0.05], 'mag N', '#7fdcf0', 11);
  }
  if (facing && isSel) {
    for (const c of engravedCurves(dial))
      if (c.at) text(onFace(c.at[0], c.at[1], 0.04), c.label, c.color, 11, true, false);
    if (dial.type === 3)
      text(at(add(a.basePt, mul(a.v, -0.22))), 'stand here today', '#7a5a1e', 11, false, false);
  }
  if (a.above) {
    const sun = at(mul(a.sun, SKY_R));
    text(add(sun, [0, 0, 0.36]), state.compare ? '☀ A' : '☀', '#ffd66e', 12, true);
    if (eclipsed(a))
      text(add(sun, [0, 0, -0.34]), `eclipse ${(a.moon.eclipseObsc * 100).toFixed(0)}%`, '#ffd9a0', 12, true);
  }
  if (b && b.above) text(add(at(mul(b.sun, SKY_R)), [0, 0, 0.3]), '☀ B', '#9fdcf0', 11);
  if (state.show.moon && a.moon.alt > 0 && !eclipsed(a))
    text(add(at(mul(a.moon.vec, SKY_R)), [0, 0, 0.32]), '☾', '#dfe8f2', 13);
  // The name goes on the viewer's side of the dial, off the plate.
  const toEye = [view.eye[0] - O[0], view.eye[1] - O[1]], reach = Math.hypot(...toEye) || 1;
  const south = toEye[1] <= 0 && Math.abs(toEye[0]) < 1.2 * -toEye[1] || reach < 0.5;
  text(south ? [O[0], O[1] - 2.85, 0.06]
    : [O[0] + toEye[0] / reach * 2.85, O[1] + toEye[1] / reach * 2.85, 0.06], `${dial.name}  ${fmtLatLon(dial)}`, isSel ? '#ffd9a0' : '#eeeeee', 13, isSel);
  const problem = shadowProblem(a);
  if (problem) text(add(O, [0, 0, 1.45]), problem, '#ffb59a', 12, true);
}
const COMPASS = [['N', 0, 1, '#ff6b5c'], ['E', 1, 0, '#ffffff'], ['S', 0, -1, '#ffffff'], ['W', -1, 0, '#ffffff']];
const hourLineEnd = (dial, hl) => dial.type !== 1 ? 1.52
  : Math.min(1.58 / Math.max(Math.abs(hl.du), 1e-6), 1.18 / Math.max(Math.abs(hl.dv), 1e-6));

function drawText(p3, str, color, size, bold, halo = true) {
  const p = view.project(p3);
  if (!p) return;
  ctx.font = `${bold ? '600 ' : ''}${size}px system-ui, sans-serif`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (halo) {
    ctx.lineWidth = 3; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(10,16,28,.55)';
    ctx.strokeText(str, p.x, p.y);
  }
  ctx.fillStyle = color; ctx.fillText(str, p.x, p.y);
}

/** Line work common to both renderers. `line(points, css, width, alpha)`. */
function dialLines(ev, O, onFace, line, dot3, isSel, color) {
  const { dial, a, b } = ev;
  const at = p => add(O, p);
  const facing = dot(a.normal, sub(view.eye, O)) > 0;
  if (state.show.compass) {
    const r = 2.15, z = 0.02, ring = [];
    for (let k = 0; k <= 72; k++) {
      const t = k / 72 * 2 * Math.PI;
      ring.push([O[0] + r * Math.sin(t), O[1] + r * Math.cos(t), z]);
    }
    line(ring, '#ffffff', 1.2, 0.4, 1);
    for (const [label, dx, dy, c] of COMPASS)
      line([[O[0] + dx * (r - 0.25), O[1] + dy * (r - 0.25), z], [O[0] + dx * r, O[1] + dy * r, z]],
        c, label === 'N' ? 3 : 1.6, 0.95, 1);
    const m = roseMagnetic(dial) * Math.PI / 180;
    line([[O[0] + 1.7 * Math.sin(m), O[1] + 1.7 * Math.cos(m), z],
          [O[0] + r * Math.sin(m), O[1] + r * Math.cos(m), z]], '#4fc3d9', 2, 0.95, 1);
  }
  if (state.show.sunpath)
    for (const run of sunPath(dial)) line(run.map(at), '#ffc766', 1.6, 0.6, 1);

  if (facing) {
    if (dial.type === 3) {
      const ellipse = [], k = Math.sin(dial.lat * Math.PI / 180);
      for (let i = 0; i <= 72; i++) {
        const t = i / 72 * 2 * Math.PI;
        ellipse.push(onFace(1.5 * Math.cos(t), 1.5 * k * Math.sin(t), 0.012));
      }
      line(ellipse, '#46341e', 1.5, 0.85);
      // Date scale: solstice to solstice, 1.5 cos(lat) tan(23.44 deg).
      const half = 1.5 * Math.cos(dial.lat * Math.PI / 180) * 0.4336;
      line([onFace(0, -half, 0.012), onFace(0, half, 0.012)], '#7a5a1e', 2.5, 0.9);
    }
    for (const hl of a.hours) {
      if (!hl.valid) continue;
      if (dial.type === 3) { dot3(onFace(hl.du, hl.dv, 0.02), '#46341e', 6); continue; }
      const r = hourLineEnd(dial, hl), noon = hl.hour === 12;
      // Stop short of the numeral and resume beyond it, as an engraver would.
      const gap = state.show.numerals ? 0.12 : 0;
      line([onFace(hl.du * 0.16, hl.dv * 0.16, 0.012), onFace(hl.du * (r - 0.17 - gap), hl.dv * (r - 0.17 - gap), 0.012)],
        noon ? '#8a3b2e' : '#46341e', noon ? 2.4 : 1.4, 0.9);
    }
    if (isSel) {
      for (const c of engravedCurves(dial))
        for (const run of c.runs) line(run.map(p => onFace(p[0], p[1], 0.02)), c.color, c.width, 0.9);
      if (state.show.analemma && dial.type !== 3)
        for (const run of analemma(dial)) line(run.map(p => onFace(p[0], p[1], 0.022)), '#9a6be0', 2, 0.9);
    }
    // Shadow axis and tip. The tip is only marked where it is on the plate.
    const mark = (e, c) => {
      if (!e.shadowValid) return;
      const from = dial.type === 3 ? e.basePt : [0, 0, 0];
      const { end, whole } = clipToPlate(dial, e, from, e.tipShadow);
      const lift = mul(e.normal, 0.026);
      line([at(add(from, lift)), at(add(end, lift))], c, 1.4, 0.55);
      if (whole) dot3(at(add(end, lift)), c, 7);
    };
    if (b) mark(b, '#1b8ea8');
    mark(a, '#14100a');
  }
  if (dial.type !== 3) { // the human dial's gnomon is upright by design
    const misalign = Math.acos(Math.min(1, Math.abs(dot(a.style, a.polarAxis)))) * 180 / Math.PI;
    if (misalign > 0.6) line([at([0, 0, 0]), at(mul(a.polarAxis, len(a.tip)))], '#ff5a48', 2, 0.9, 5, true);
    line([at([0, 0, 0]), at(a.tip)], '#ffd98a', 2.4, 1, 5);
    dot3(at(a.tip), '#ffe9b8', 7);
  }
  if (a.above && a.shadowValid)
    line([at(mul(a.sun, SKY_R)), at(a.tip), at(clipToPlate(dial, a, dial.type === 3 ? a.basePt : [0, 0, 0], a.tipShadow).whole
      ? a.tipShadow : a.tip)], '#ffd66e', 1.2, 0.5);
  if (isSel) { const rim = plateRim(dial, onFace, 0.01); line([...rim, rim[0]], color, 2.4, 1); }
}

/* ---------------- 2D canvas fallback ---------------- */
function render2D(evals, selEval, w, h) {
  glCanvas.style.display = 'none';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  sizeCanvas(canvas, w, h, dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const { day, zenith, horizon } = skyColors(selEval.a);
  const css = c => `rgb(${c.map(v => Math.round(v * 255)).join(',')})`;
  const mix = (a, b) => css(mixRgb(a, b, day));
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, css(zenith)); sky.addColorStop(1, css(horizon));
  ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);

  // Layered painter's algorithm: a single depth sort lets the huge ground
  // polygon (or a pedestal face) paint over a dial plate.
  const drawables = [];
  const push = (pts, layer, draw) => {
    const p = pts.map(q => view.project(q));
    if (p.some(q => !q)) return;
    drawables.push({ layer, z: p.reduce((s, q) => s + q.z, 0) / p.length, draw: () => {
      ctx.beginPath();
      draw(p);
      ctx.globalAlpha = 1; ctx.setLineDash([]);
    } });
  };
  const trace = p => p.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y));
  const poly = (pts, fill, layer = 3, alpha = 1) => push(pts, layer, p => {
    ctx.globalAlpha = alpha; trace(p); ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
  });
  const line = (pts, stroke, width, alpha, layer = 4, dashed = false) => push(pts, layer, p => {
    ctx.globalAlpha = alpha; if (dashed) ctx.setLineDash([5, 4]);
    trace(p); ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke();
  });
  const disc = (p3, fill, r, layer = 6) => push([p3], layer, ([p]) => {
    ctx.arc(p.x, p.y, r, 0, 2 * Math.PI); ctx.fillStyle = fill; ctx.fill();
  });

  const spread = Math.max(7, state.dials.length * 2.6);
  poly([[-spread, -5, 0], [spread, -5, 0], [spread, 6, 0], [-spread, 6, 0]], mix('#23261f', '#8a9a6b'), 0);
  const texts = [];
  evals.forEach((ev, index) => {
    const { dial, a, b } = ev;
    const { O, post } = dialLayout(dial, index, a.normal);
    const onFace = faceMapper(O, a);
    const isSel = dial.id === selected().id;
    const facing = dot(a.normal, sub(view.eye, O)) > 0;
    const at = p => add(O, p);
    if (post) {
      const { c, hw, top } = post;
      const corner = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]].map(([x, y]) => [c[0] + x, c[1] + y]);
      corner.forEach((p, k) => {
        const q = corner[(k + 1) % 4];
        poly([[...p, 0], [...q, 0], [...q, top], [...p, top]], mix('#2c2c30', k % 2 ? '#8d8578' : '#7d7569'), 2);
      });
    } else {
      poly([[-1.95, -1.55], [1.95, -1.55], [1.95, 1.55], [-1.95, 1.55]].map(([du, dv]) => onFace(du, dv, -0.16)),
        mix('#3a2f2c', '#9a7a68'), 2);
    }
    poly(plateRim(dial, onFace), facing ? mix('#6d6353', '#e6d7b8') : mix('#33302c', '#a99c84'));
    const shade = (e, sun, fill, alpha) => {
      if (!facing || dial.type === 3) return;
      const cast = p => sub(p, mul(sun, dot(p, e.normal) / dot(sun, e.normal)));
      const lift = mul(e.normal, 0.02);
      const pts = [[0, 0, 0], e.basePt, cast(e.tip)].map(p => at(add(clipToPlate(dial, e, [0, 0, 0], p).end, lift)));
      poly(pts, fill, 3.5, alpha);
    };
    if (b && b.shadowValid) shade(b, b.sun, '#3aa9c2', 0.5);
    if (a.shadowValid) shade(a, a.sun, '#14100a', 0.6);
    else if (state.show.moon && moonlit(a)) shade(a, a.moon.vec, '#0a1020', 0.5);
    dialLines(ev, O, onFace, line, (p, c, size) => disc(p, c, size / 2, 5.5), isSel, PALETTE[index % PALETTE.length]);
    if (dial.type === 3) {
      line([at(a.basePt), at(a.tip)], mix('#6b5322', '#b5853a'), 7, 1, 5);
      disc(at(a.tip), mix('#6b5322', '#d9a84e'), 7);
    } else {
      poly([at([0, 0, 0]), at(a.basePt), at(a.tip)], mix('#6b5322', '#c9963f'), facing ? 4.8 : 2.5);
    }
    if (a.above) {
      const sun = at(mul(a.sun, SKY_R));
      disc(sun, '#ffd66e', 8);
      const p = view.project(sun);
      if (p && eclipsed(a)) {
        const m = moonOverSun(a, 8 * p.z / view.focal);
        disc(add(sun, m.offset), css(zenith), m.radius * view.focal / p.z, 6.1);
      }
    }
    if (b && b.above) disc(at(mul(b.sun, SKY_R)), '#8cdcf0', 5.5);
    if (state.show.moon && a.moon.alt > 0 && !eclipsed(a)) disc(at(mul(a.moon.vec, SKY_R)), '#dfe8f2', 6);
    dialTexts(ev, O, onFace, (...args) => texts.push(args), isSel, day > 0.25 ? '#4a3820' : '#f0e4ca');
  });
  drawables.sort((p, q) => p.layer - q.layer || q.z - p.z).forEach(d => d.draw());
  texts.forEach(t => drawText(...t));
}
/** Dial coordinates (u, v, height above the face) -> world. */
const faceMapper = (O, e) => (du, dv, lift = 0) =>
  add(O, add(add(mul(e.u, du), mul(e.v, dv)), mul(e.normal, lift)));

function fmtLatLon(d) {
  const la = `${Math.abs(d.lat).toFixed(1)}°${d.lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(d.lon).toFixed(1)}°${d.lon >= 0 ? 'E' : 'W'}`;
  return `${la} ${lo}`;
}


/* ---------------- WebGL renderer with penumbra ----------------
 * Lambert-shaded meshes with a depth buffer. The plate's fragment shader
 * casts the gnomon's shadow by sending 32 rays at points spread over the
 * Sun's disc (radius 0.266 deg x the penumbra slider); the unblocked share
 * is the light that arrives, so edges soften as a finite Sun makes them. In
 * an eclipse the rays whose origin the Moon covers are dropped: the light
 * source really is a crescent, and in totality there is no shadow at all.
 * By night the same shader runs with the Moon as the lamp. Date B is a cyan
 * ghost. Labels go on the 2D overlay canvas. */
let gl = null, glPrograms = null, glFailed = false, glLost = false;

/* Browsers may take the context away (GPU reset, phone tab in the background).
 * Draw in 2D meanwhile; everything is rebuilt when the context comes back. */
glCanvas.addEventListener('webglcontextlost', e => {
  e.preventDefault(); // without this it is never given back
  glLost = true; gl = null; glPrograms = null;
  requestRender();
});
glCanvas.addEventListener('webglcontextrestored', () => { glLost = false; requestRender(); });

function glReady() {
  if (gl) return true;
  if (glFailed || glLost) return false;
  try {
    gl = glCanvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true }) ||
         glCanvas.getContext('experimental-webgl');
    if (!gl) throw new Error('no WebGL');
    glPrograms = {
      sky: makeProgram(SKY_VS, SKY_FS), mesh: makeProgram(MESH_VS, MESH_FS),
      line: makeProgram(LINE_VS, LINE_FS), point: makeProgram(POINT_VS, POINT_FS),
    };
    return true;
  } catch (err) {
    if (gl && gl.isContextLost()) { gl = null; return false; } // lost midway: not a failure
    console.warn('WebGL unavailable, using the 2D renderer:', err);
    glFailed = true; gl = null;
    const t = $('show-webgl');
    if (t) { t.checked = false; t.disabled = true; }
    return false;
  }
}
function makeShader(type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src); gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
    throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}
/** Link a program; its attributes and uniforms are read out of the source. */
function makeProgram(vs, fs) {
  const prog = gl.createProgram();
  gl.attachShader(prog, makeShader(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, makeShader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(prog));
  const names = kind => [...(vs + fs).matchAll(new RegExp(`${kind} \\w+ (\\w+)`, 'g'))].map(m => m[1]);
  const locs = {}, unis = {};
  for (const name of names('attribute')) locs[name] = gl.getAttribLocation(prog, name);
  for (const name of names('uniform')) unis[name] = gl.getUniformLocation(prog, name);
  return { prog, locs, unis };
}

const SKY_VS = `
attribute vec2 aPos;
varying vec2 vPos;
void main() { vPos = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;
const SKY_FS = `
precision mediump float;
varying vec2 vPos;
uniform vec3 uFwd; uniform vec3 uRight; uniform vec3 uUp;
uniform vec2 uHalf; // half-extent of the image plane at unit distance
uniform vec3 uZenith; uniform vec3 uHorizon;
void main() {
  vec3 d = normalize(uFwd + uRight * vPos.x * uHalf.x + uUp * vPos.y * uHalf.y);
  gl_FragColor = vec4(mix(uHorizon, uZenith, smoothstep(0.0, 0.55, d.z)), 1.0);
}`;
const MESH_VS = `
attribute vec3 aPos; attribute vec3 aNormal; attribute vec3 aColor; attribute float aEmissive;
uniform mat4 uMVP;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor; varying float vEmissive;
void main() {
  vWorld = aPos; vNormal = aNormal; vColor = aColor; vEmissive = aEmissive;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const MESH_FS = `
precision highp float;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor; varying float vEmissive;
uniform vec3 uLightDir; uniform float uAmbient; uniform float uDirect; uniform float uExposure;
uniform float uIsPlate;
uniform vec3 uCentre; uniform vec3 uFoot; uniform vec3 uTip; // gnomon triangle
uniform float uRod;    // radius of the style edge / rod / body
uniform float uHead;   // radius of the head on the human dial, else 0
uniform float uFlat;   // 1 when the gnomon has a triangular web
uniform vec3 uPlateNormal;
uniform vec3 uSunA; uniform vec3 uSunB; uniform float uShadowA; uniform float uShadowB;
uniform vec4 uMoonA; uniform vec4 uMoonB; // eclipsing Moon: direction, radius (0 = none)
uniform float uPenumbra;

// Does the gnomon block the ray from a point on the plate?
bool blocked(vec3 o, vec3 dir) {
  // The style edge as a capsule: closest approach of ray and segment. Gives
  // the gnomon a thickness, so it still casts a line when edge-on to the Sun.
  vec3 seg = uTip - uFoot * (1.0 - uFlat) - uCentre * uFlat;
  vec3 start = uTip - seg;
  vec3 r = o - start;
  float e = dot(seg, seg), f = dot(seg, r), c = dot(dir, r), b = dot(dir, seg);
  float s = max((b * f - c * e) / max(e - b * b, 1e-7), 0.0);
  float t = clamp((b * s + f) / e, 0.0, 1.0);
  s = max(b * t - c, 0.0);
  if (s > 0.0 && distance(o + dir * s, start + seg * t) < uRod) return true;
  if (uHead > 0.0) {
    vec3 h = uTip - uPlateNormal * uHead - o;
    if (dot(h, dir) > 0.0 && length(cross(h, dir)) < uHead) return true;
  }
  if (uFlat < 0.5) return false;
  // Moller-Trumbore against the triangular web.
  vec3 e1 = uFoot - uCentre, e2 = uTip - uCentre;
  vec3 p = cross(dir, e2);
  float det = dot(e1, p);
  if (abs(det) < 1e-7) return false;
  vec3 tv = o - uCentre;
  float u = dot(tv, p) / det;
  vec3 q = cross(tv, e1);
  float v = dot(dir, q) / det;
  return u >= 0.0 && v >= 0.0 && u + v <= 1.0 && dot(e2, q) / det > 0.0;
}
// Unblocked share of the lamp's disc, as seen from this point of the plate.
float visibility(vec3 sun, vec4 moon) {
  vec3 o = vWorld + uPlateNormal * 0.002;
  vec3 helper = abs(sun.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(sun, helper));
  vec3 t2 = cross(sun, t1);
  float seen = 0.0, total = 0.0;
  for (int i = 0; i < 32; i++) { // golden-angle spiral: equal-area samples
    float fi = float(i);
    float rad = sqrt((fi + 0.5) / 32.0), ang = fi * 2.399963;
    vec3 off = (t1 * cos(ang) + t2 * sin(ang)) * rad * 0.00465;
    if (moon.w > 0.0 && distance(sun + off, moon.xyz) < moon.w) continue;
    total += 1.0;
    if (!blocked(o, normalize(sun + off * uPenumbra))) seen += 1.0;
  }
  return total > 0.0 ? seen / total : 1.0;
}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float diffuse = max(dot(n, uLightDir), 0.0);
  float direct = uDirect * (uIsPlate > 0.5 ? step(0.001, diffuse) * (0.4 + 0.6 * diffuse) : diffuse);
  bool face = uIsPlate > 0.5 && gl_FrontFacing;
  if (face && uShadowA > 0.5) direct *= visibility(uSunA, uMoonA);
  vec3 col = vColor * (uAmbient + (1.0 - uAmbient) * direct);
  if (face && uShadowB > 0.5)
    col = mix(col, vec3(0.16, 0.60, 0.72), (1.0 - visibility(uSunB, uMoonB)) * 0.62);
  gl_FragColor = vec4(mix(col * uExposure, vColor, vEmissive), 1.0);
}`;
// Lines as screen-space quads: WebGL's own gl.LINES are 1px on most systems.
const LINE_VS = `
attribute vec3 aPos; attribute vec3 aOther; attribute vec4 aColor; attribute float aSide;
uniform mat4 uMVP; uniform vec2 uViewport;
varying vec4 vColor;
void main() {
  vec4 a = uMVP * vec4(aPos, 1.0), b = uMVP * vec4(aOther, 1.0);
  const float NEAR = 0.12;
  vec4 a0 = a;
  if (a.w < NEAR && b.w > NEAR) a = mix(a, b, (NEAR - a.w) / (b.w - a.w));
  else if (b.w < NEAR && a.w > NEAR) b = mix(b, a0, (NEAR - b.w) / (a0.w - b.w));
  vec2 dir = (b.xy / b.w - a.xy / a.w) * uViewport;
  dir = length(dir) > 1e-6 ? normalize(dir) : vec2(1.0, 0.0);
  a.xy += vec2(-dir.y, dir.x) * aSide / uViewport * a.w;
  vColor = aColor;
  gl_Position = a;
}`;
const LINE_FS = `
precision mediump float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`;
const POINT_VS = `
attribute vec3 aPos; attribute vec4 aColor; attribute float aSize;
uniform mat4 uMVP;
varying vec4 vColor;
void main() { vColor = aColor; gl_Position = uMVP * vec4(aPos, 1.0); gl_PointSize = aSize; }`;
const POINT_FS = `
precision mediump float;
varying vec4 vColor;
void main() {
  float r = length(gl_PointCoord - 0.5);
  if (r > 0.5) discard;
  gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - smoothstep(0.38, 0.5, r)));
}`;

const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
function mixRgb(c1, c2, t) {
  const a = hexRgb(c1), b = hexRgb(c2);
  return a.map((v, i) => v + (b[i] - v) * t);
}

/** Convex hull (monotone chain) of [x, y] points, counter-clockwise. */
function hull(points) {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = list => {
    const out = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = out.slice(-2);
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(pts), ...half(pts.reverse())];
}

const newMesh = () => ({ pos: [], norm: [], col: [], emis: [] });
function tri(M, a, b, c, color, normal = null, emis = 0) {
  const n = normal || norm(cross(sub(b, a), sub(c, a)));
  for (const p of [a, b, c]) {
    M.pos.push(...p); M.norm.push(...n); M.col.push(...color); M.emis.push(emis);
  }
}
function quad(M, a, b, c, d, color, normal = null, emis = 0) {
  tri(M, a, b, c, color, normal, emis);
  tri(M, a, c, d, color, normal, emis);
}
function box(M, origin, ex, ey, ez, color) {
  const p = (i, j, k) => add(origin, add(add(mul(ex, i), mul(ey, j)), mul(ez, k)));
  quad(M, p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1), color);
  quad(M, p(1, 0, 0), p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), color);
  quad(M, p(1, 0, 1), p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), color);
  quad(M, p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0), color);
  quad(M, p(0, 1, 1), p(1, 1, 1), p(1, 1, 0), p(0, 1, 0), color);
  quad(M, p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1), color);
}
function sphere(M, C, r, color, emis = 0) {
  const latSeg = 16, lonSeg = 32;
  const sph = (i, j) => {
    const la = -Math.PI / 2 + i * Math.PI / latSeg, lo = j * 2 * Math.PI / lonSeg;
    return add(C, mul([Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)], r));
  };
  for (let i = 0; i < latSeg; i++) for (let j = 0; j < lonSeg; j++)
    quad(M, sph(i, j), sph(i, j + 1), sph(i + 1, j + 1), sph(i + 1, j), color,
      norm(sub(sph(i + 0.5, j + 0.5), C)), emis);
}
function tube(M, a, b, r0, r1, color) {
  const axis = norm(sub(b, a));
  const e1 = norm(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), e2 = cross(axis, e1);
  const rim = (c, r, k) => add(c, mul(add(mul(e1, Math.cos(k * Math.PI / 6)), mul(e2, Math.sin(k * Math.PI / 6))), r));
  for (let k = 0; k < 12; k++) quad(M, rim(a, r0, k), rim(a, r0, k + 1), rim(b, r1, k + 1), rim(b, r1, k), color);
}

/** Radii the shader's shadow test shares with the drawn gnomon. */
const gnomonShape = dial => dial.type === 3 ? { rod: 0.06, head: 0.1, flat: 0 }
  : { rod: dial.type === 2 && dial.gnomonLock ? 0.022 : 0.012, head: 0, flat: 1 };

function renderGL(evals, selEval, w, h) {
  glCanvas.style.display = '';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  sizeCanvas(glCanvas, w, h, dpr);
  sizeCanvas(canvas, w, h, dpr);
  const mvp = viewMatrix(view);
  const { day, dim, zenith, horizon } = skyColors(selEval.a);
  const exposure = 1 - 0.55 * (1 - dim) / 0.75;
  const ambient = 0.42 + 0.12 * day;

  gl.viewport(0, 0, glCanvas.width, glCanvas.height);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.disable(gl.CULL_FACE);
  gl.clearColor(horizon[0], horizon[1], horizon[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  const mesh = newMesh(), plates = [], texts = [];
  const lines = { pos: [], other: [], col: [], side: [] };
  const points = { pos: [], col: [], size: [] };
  const seg = (a, b, rgba, width) => {
    const s = width * dpr;
    for (const [p, q, side] of [[a, b, s], [a, b, -s], [b, a, -s], [b, a, -s], [a, b, -s], [b, a, s]]) {
      lines.pos.push(...p); lines.other.push(...q); lines.col.push(...rgba); lines.side.push(side);
    }
  };
  const line = (pts, color, width = 1.5, alpha = 1, layer = 4, dashed = false) => {
    const rgba = [...hexRgb(color), alpha];
    for (let i = 0; i + 1 < pts.length; i++) {
      if (!dashed) { seg(pts[i], pts[i + 1], rgba, width); continue; }
      const step = sub(pts[i + 1], pts[i]);
      for (let k = 0; k < 7; k++)
        seg(add(pts[i], mul(step, k / 7)), add(pts[i], mul(step, (k + 0.55) / 7)), rgba, width);
    }
  };
  const point = (p, color, size) => {
    points.pos.push(...p); points.col.push(...hexRgb(color), 1); points.size.push(size * dpr);
  };

  // Ground: a wide disc that fades into the haze at the horizon.
  const grass = mixRgb('#20261f', '#8b9c68', day);
  const ground = newMesh();
  const spoke = (k, r) => [r * Math.cos(k * Math.PI / 24), r * Math.sin(k * Math.PI / 24), 0];
  const haze = r => grass.map((v, i) => v + (horizon[i] - v) * clamp((r - 16) / 60, 0, 1) ** 0.7);
  const rings = [0, 16, 24, 36, 56, 90];
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < 48; k++) {
    const [r0, r1] = [rings[i], rings[i + 1]];
    for (const [kk, r] of [[k, r0], [k, r1], [k + 1, r1], [k, r0], [k + 1, r1], [k + 1, r0]]) {
      ground.pos.push(...spoke(kk, r)); ground.norm.push(0, 0, 1);
      ground.col.push(...haze(r)); ground.emis.push(clamp((r - 16) / 60, 0, 1));
    }
  }
  const spread = Math.ceil(Math.max(7, state.dials.length * 2.6) / 2) * 2;
  for (let gx = -spread; gx <= spread; gx += 2) line([[gx, -6, 0.01], [gx, 6, 0.01]], '#ffffff', 1, 0.09);
  for (let gy = -6; gy <= 6; gy += 2) line([[-spread, gy, 0.01], [spread, gy, 0.01]], '#ffffff', 1, 0.09);

  evals.forEach((ev, index) => {
    const { dial, a, b } = ev;
    const { O, post } = dialLayout(dial, index, a.normal);
    const onFace = faceMapper(O, a);
    const at = p => add(O, p);
    const isSel = dial.id === selected().id;

    // Pedestal / wall, and what they cast on the grass
    const stone = mixRgb('#3a3a40', '#a39a8b', day);
    const casters = [];
    if (post) {
      const { c, hw, top, plinth } = post;
      box(mesh, [c[0] - hw, c[1] - hw, 0], [2 * hw, 0, 0], [0, 2 * hw, 0], [0, 0, top], stone);
      if (plinth) box(mesh, [c[0] - 0.42, c[1] - 0.42, 0], [0.84, 0, 0], [0, 0.84, 0], [0, 0, 0.1], stone);
      for (const [x, y] of [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]])
        casters.push([c[0] + x, c[1] + y, 0], [c[0] + x, c[1] + y, top]);
      casters.push(...plateRim(dial, onFace));
    } else {
      box(mesh, onFace(-1.95, -1.55, -0.34), mul(a.u, 3.9), mul(a.v, 3.1), mul(a.normal, 0.27),
        mixRgb('#4a3b37', '#a88570', day));
      for (const [du, dv] of [[-1.95, -1.55], [1.95, -1.55], [1.95, 1.55], [-1.95, 1.55]])
        casters.push(onFace(du, dv, -0.34), onFace(du, dv, -PLATE_THICKNESS));
    }
    if (a.above && a.sun[2] > 0.05) {
      const sz = Math.max(a.sun[2], 0.2); // keep sunset shadows on the lawn
      const foot = hull(casters.map(p => [p[0] - a.sun[0] / sz * Math.max(p[2], 0), p[1] - a.sun[1] / sz * Math.max(p[2], 0)]));
      const z = 0.012 + index * 0.0005, dark = grass.map(v => v * 0.62);
      for (let k = 1; k + 1 < foot.length; k++)
        tri(mesh, [...foot[0], z], [...foot[k], z], [...foot[k + 1], z], dark, [0, 0, 1]);
    }

    // Plate: rim in the common mesh, face on its own for the shadow shader.
    const plateCol = mixRgb('#8a7e69', '#efe2c6', day);
    const rim = plateRim(dial, onFace), under = plateRim(dial, onFace, -PLATE_THICKNESS);
    rim.forEach((p, k) => {
      const j = (k + 1) % rim.length;
      quad(mesh, under[k], under[j], rim[j], p, plateCol.map(v => v * 0.72));
    });
    const plateMesh = newMesh();
    for (let k = 0; k < rim.length; k++)
      tri(plateMesh, O, rim[k], rim[(k + 1) % rim.length], plateCol, a.normal);
    for (let k = 0; k < rim.length; k++)
      tri(mesh, onFace(0, 0, -PLATE_THICKNESS), under[(k + 1) % rim.length], under[k], plateCol.map(v => v * 0.7));
    plates.push({ mesh: plateMesh, ev, O });

    // Gnomon
    const brass = mixRgb('#7d6430', '#d9a84e', day);
    const shape = gnomonShape(dial);
    if (dial.type === 3) {
      const top = add(a.tip, mul(a.normal, -2 * shape.head));
      tube(mesh, at(a.basePt), at(top), shape.rod * 1.15, shape.rod, brass);
      sphere(mesh, at(add(a.tip, mul(a.normal, -shape.head))), shape.head, brass);
    } else {
      if (len(a.basePt) > 1e-6) {
        const side = mul(norm(cross(a.normal, a.basePt)), 0.012);
        for (const s of [1, -1]) {
          const o = mul(side, s);
          tri(mesh, at(o), at(add(a.basePt, o)), at(add(a.tip, o)), brass);
        }
        quad(mesh, at(add(a.basePt, side)), at(sub(a.basePt, side)), at(sub(a.tip, side)), at(add(a.tip, side)), brass);
      }
      tube(mesh, O, at(a.tip), shape.rod, shape.rod, brass);
    }

    // Suns and Moon
    if (a.above) {
      const C = at(mul(a.sun, SKY_R));
      sphere(mesh, C, SUN_BALL_R, hexRgb('#ffd66e'), 1);
      if (eclipsed(a)) {
        // Unlit Moon in front of the Sun: indistinguishable from the sky.
        const m = moonOverSun(a, SUN_BALL_R);
        const toEye = mul(norm(sub(view.eye, C)), SUN_BALL_R * 2.2);
        const ray = norm(sub(add(C, m.offset), view.eye));
        const sky = Math.max(0, Math.min(1, ray[2] / 0.55));
        const under = ray[2] < 0 ? grass.map(v => v * exposure) : horizon.map((v, i) => v + (zenith[i] - v) * sky * sky * (3 - 2 * sky));
        sphere(mesh, add(add(C, m.offset), toEye), m.radius * 0.99, under.map(v => v * 0.8), 1);
      }
    }
    if (b && b.above) sphere(mesh, at(mul(b.sun, SKY_R)), 0.12, hexRgb('#8cdcf0'), 1);
    if (state.show.moon && a.moon.alt > 0 && !eclipsed(a)) {
      const C = at(mul(a.moon.vec, SKY_R));
      sphere(mesh, C, 0.13, mixRgb('#5b6472', '#eef3fa', Math.sqrt(a.moon.illum)), 1);
    }

    dialLines(ev, O, onFace, line, point, isSel, PALETTE[index % PALETTE.length]);
    dialTexts(ev, O, onFace, (...args) => texts.push(args), isSel, day > 0.25 ? '#4a3820' : '#1c150a');
  });

  // --- draw ---
  const buffers = [];
  const bind = (loc, data, size) => {
    if (loc === undefined || loc < 0) return;
    const buf = gl.createBuffer();
    buffers.push(buf);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  };
  const use = P => {
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    gl.useProgram(P.prog);
    if (P.unis.uMVP) gl.uniformMatrix4fv(P.unis.uMVP, false, mvp);
    return P;
  };

  const S = use(glPrograms.sky);
  gl.depthMask(false);
  gl.uniform3fv(S.unis.uFwd, view.fwd);
  gl.uniform3fv(S.unis.uRight, view.right);
  gl.uniform3fv(S.unis.uUp, view.up);
  gl.uniform2f(S.unis.uHalf, w / 2 / view.focal, h / 2 / view.focal);
  gl.uniform3fv(S.unis.uZenith, zenith);
  gl.uniform3fv(S.unis.uHorizon, horizon);
  bind(S.locs.aPos, [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1], 2);
  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.depthMask(true);

  const drawMesh = (M, plate) => {
    const P = use(glPrograms.mesh), U = P.unis;
    const e = (plate ? plate.ev : selEval).a;
    const byMoon = !e.above && state.show.moon && moonlit(e);
    const total = e.above && e.moon.eclipseKind === 2;
    gl.uniform3fv(U.uLightDir, byMoon ? e.moon.vec : e.sun);
    gl.uniform1f(U.uDirect, byMoon ? 0.75 * e.moon.illum : e.above && !total ? 1 : 0);
    gl.uniform1f(U.uAmbient, plate ? (e.above ? 0.3 : 0.5) : ambient);
    gl.uniform1f(U.uExposure, exposure);
    gl.uniform1f(U.uPenumbra, state.penumbra);
    gl.uniform1f(U.uIsPlate, plate ? 1 : 0);
    if (plate) {
      const { ev: { dial, b }, O } = plate, shape = gnomonShape(dial);
      const veil = x => x && eclipsed(x) ? [...x.moon.vec, x.moon.moonRadius * Math.PI / 180] : [0, 0, 0, 0];
      gl.uniform3fv(U.uCentre, O);
      gl.uniform3fv(U.uFoot, add(O, e.basePt));
      gl.uniform3fv(U.uTip, add(O, e.tip));
      gl.uniform1f(U.uRod, shape.rod);
      gl.uniform1f(U.uHead, shape.head);
      gl.uniform1f(U.uFlat, shape.flat);
      gl.uniform3fv(U.uPlateNormal, e.normal);
      gl.uniform3fv(U.uSunA, byMoon ? e.moon.vec : e.sun);
      gl.uniform4fv(U.uMoonA, veil(e));
      gl.uniform1f(U.uShadowA, e.shadowValid || byMoon ? 1 : 0);
      gl.uniform3fv(U.uSunB, b ? b.sun : e.sun);
      gl.uniform4fv(U.uMoonB, veil(b));
      gl.uniform1f(U.uShadowB, b && b.shadowValid ? 1 : 0);
    }
    bind(P.locs.aPos, M.pos, 3);
    bind(P.locs.aNormal, M.norm, 3);
    bind(P.locs.aColor, M.col, 3);
    bind(P.locs.aEmissive, M.emis, 1);
    gl.drawArrays(gl.TRIANGLES, 0, M.pos.length / 3);
  };
  drawMesh(ground, null);
  drawMesh(mesh, null);
  for (const p of plates) drawMesh(p.mesh, p);

  const L = use(glPrograms.line);
  gl.depthMask(false);
  gl.uniform2f(L.unis.uViewport, glCanvas.width, glCanvas.height);
  bind(L.locs.aPos, lines.pos, 3);
  bind(L.locs.aOther, lines.other, 3);
  bind(L.locs.aColor, lines.col, 4);
  bind(L.locs.aSide, lines.side, 1);
  gl.drawArrays(gl.TRIANGLES, 0, lines.pos.length / 3);
  const Pt = use(glPrograms.point);
  bind(Pt.locs.aPos, points.pos, 3);
  bind(Pt.locs.aColor, points.col, 4);
  bind(Pt.locs.aSize, points.size, 1);
  gl.drawArrays(gl.POINTS, 0, points.pos.length / 3);
  gl.depthMask(true);
  for (const buf of buffers) gl.deleteBuffer(buf);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  texts.forEach(t => drawText(...t));
}


/* ---------------- readouts ---------------- */
const wrap = (x, period) => ((x + period / 2) % period + period) % period - period / 2;
const fmtClockMin = m => {
  if (!Number.isFinite(m)) return '—';
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
const fmtHours = h => Number.isFinite(h) ? fmtClockMin(h * 60) : '—';
const fmtSigned = (x, unit, digits = 1) =>
  Number.isFinite(x) ? `${x < 0 && Number(x.toFixed(digits)) !== 0 ? '−' : '+'}${Math.abs(x).toFixed(digits)}${unit}` : '—';
const fmtDur = m => {
  if (!Number.isFinite(m)) return '—';
  m = Math.round(m);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
};
/** Reading error of the dial against apparent solar time, minutes. */
const readingError = e => wrap(e.indicated - e.apparent, 24) * 60;

let lastReadoutKey = '';
function updateReadout(ev) {
  const key = JSON.stringify([ev.dial, state.dateA, state.dateB, state.compare, state.clockMin]);
  if (key === lastReadoutKey) return;
  lastReadoutKey = key;
  const { dial, a, b } = ev;
  const rows = [];
  const row = (label, va, vb) => rows.push(
    `<tr><td>${label}</td><td class="a">${va}</td>${state.compare ? `<td class="b">${vb}</td>` : ''}</tr>`);
  const shadowTxt = e => e.shadowValid
    ? `${fmtSigned(e.shadowAngle, '°')} · ${(e.shadowLen / GNOMON_BASE).toFixed(2)}×`
    : (e.polar === -1 && !e.above ? 'polar night' : !e.above ? 'below horizon' : 'behind face');
  row('Sun altitude (refracted) / azimuth',
    `${a.apparentAlt.toFixed(1)}° / ${a.az.toFixed(1)}°`, b && `${b.apparentAlt.toFixed(1)}° / ${b.az.toFixed(1)}°`);
  row('Declination', fmtSigned(a.decl, '°', 2), b && fmtSigned(b.decl, '°', 2));
  row('Equation of time', fmtSigned(a.eot, ' min'), b && fmtSigned(b.eot, ' min'));
  row('Apparent solar time', fmtHours(a.apparent), b && fmtHours(b.apparent));
  row('Dial reads (shadow, apparent)', fmtHours(a.indicated), b && fmtHours(b.indicated));
  const clockRead = e => Number.isFinite(e.indicated)
    ? fmtHours(e.indicated - (4 * (dial.lon - 15 * e.tz.offset) + e.eot) / 60) : '—';
  row('Dial reads (clock, corrected)', clockRead(a), b && clockRead(b));
  const errTxt = e => Number.isFinite(e.indicated)
    ? fmtSigned(readingError(e), ' min', 0) : '—';
  row('Reading error vs apparent', errTxt(a), b && errTxt(b));
  row('Shadow angle from noon line · length (× gnomon base)', shadowTxt(a), b && shadowTxt(b));
  row('Sunrise / solar noon / sunset (clock)',
    a.polar !== 0 ? (a.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(a.sunrise)} / ${fmtClockMin(a.noon)} / ${fmtClockMin(a.sunset)}`,
    b && (b.polar !== 0 ? (b.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(b.sunrise)} / ${fmtClockMin(b.noon)} / ${fmtClockMin(b.sunset)}`));
  const exotic = e => {
    if (!e.dayLen || e.polar !== 0) return '—';
    const h0 = e.dayLen / 8;
    const italian = ((e.apparent + 12 - h0 / 15) % 24 + 24) % 24;
    const babylonian = ((e.apparent - 12 + h0 / 15) % 24 + 24) % 24;
    return `I ${italian.toFixed(2)} · B ${babylonian.toFixed(2)}`;
  };
  row('Italian / Babylonian hour', exotic(a), b && exotic(b));
  const moonRow = (label, fn) => row(label, fn(a), b && fn(b));
  moonRow('Moon age / illumination', e => `${e.moon.age.toFixed(1)} d · ${(e.moon.illum * 100).toFixed(0)}%`);
  moonRow('Moon altitude / azimuth', e => `${e.moon.alt.toFixed(1)}° / ${e.moon.az.toFixed(1)}°`);
  moonRow('Moon-dial reading + correction = solar time', e => {
    if (e.moon.alt <= 0) return 'Moon below horizon';
    // Same day count as the classic table, which runs 0-24 h over a lunation.
    const exact = e.moon.corr + 24 * Math.round((e.moon.classic - e.moon.corr) / 24);
    return `${fmtHours(e.moon.reading)} + ${exact.toFixed(1)}h (classic ${e.moon.classic.toFixed(1)}h)`;
  });
  if (eclipsed(a) || (b && eclipsed(b)))
    moonRow('☀ Eclipse obscuration', e => eclipsed(e)
      ? `${(e.moon.eclipseObsc * 100).toFixed(1)}% (${['', 'partial', 'total', 'annular'][e.moon.eclipseKind]}, magnitude ${e.moon.eclipseMag.toFixed(2)})` : '—');
  row('Magnetic declination (WMM2025 / IGRF-14)', fmtSigned(modelMagnetic(dial, state.dateA), '°', 1),
      b && fmtSigned(modelMagnetic(dial, state.dateB), '°', 1));
  row('Day length', fmtDur(a.dayLen), b && fmtDur(b.dayLen));

  let diff = '';
  if (state.compare && b) {
    const parts = [];
    if (a.shadowValid && b.shadowValid) {
      parts.push(`shadow angle differs by ${Math.abs(wrap(a.shadowAngle - b.shadowAngle, 360)).toFixed(1)}°`);
      parts.push(`shadow length ${(a.shadowLen / GNOMON_BASE).toFixed(2)}× vs ${(b.shadowLen / GNOMON_BASE).toFixed(2)}×`);
    }
    parts.push(`Sun altitude differs by ${Math.abs(a.alt - b.alt).toFixed(1)}°`);
    if (Number.isFinite(a.sunrise) && Number.isFinite(b.sunrise))
      parts.push(`sunrise shifts ${fmtSigned(b.sunrise - a.sunrise, ' min', 0)}`);
    diff = `<p class="note">A → B at the same clock time: ${parts.join(' · ')}.</p>`;
  }
  // Offset from the clock's meridian, the short way round (UTC+14 at 157 W).
  const lonGap = wrap(dial.lon - 15 * a.tz.offset, 360);
  const lonCorr = 4 * lonGap;
  const zoneTxt = e => `${escapeHtml(e.tz.abbr)}, ${fmtOffset(e.tz.offset)}`;

  // At a glance: what the dial says, how wrong it is, and why.
  const err = readingError(a), readable = Number.isFinite(a.indicated);
  const degenerate = dial.type !== 3 && a.correctGnomon < 0.25;
  const why = shadowProblem(a) || (degenerate
    ? 'the plate lies parallel to Earth’s axis, so its hour lines coincide — tilt it, or try an equatorial dial'
    : 'the shadow falls outside the painted hours');
  const tile = (label, value, note, cls = '') =>
    `<div class="tile ${cls}"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
  const tiles = [
    tile('Clock', fmtClockMin(Math.floor(state.clockMin)), zoneTxt(a)),
    tile('Dial reads', fmtHours(a.indicated), readable ? 'apparent solar time' : why),
    readable ? tile('Dial error', fmtSigned(err, ' min', Math.abs(err) < 10 ? 1 : 0),
      Math.abs(err) < 1 ? 'well aligned' : 'misaligned — see Orientation', Math.abs(err) < 1 ? 'good' : 'bad')
      : tile('True solar time', fmtHours(a.apparent), 'from the Sun’s position'),
    tile('Sun', `${a.apparentAlt.toFixed(0)}° up`, `toward ${compassPoint(a.az)} (${a.az.toFixed(0)}°)`),
    tile('Daylight', a.polar > 0 ? '24 h' : a.polar < 0 ? 'none' : fmtDur(a.dayLen),
      a.polar !== 0 ? (a.polar > 0 ? 'polar day' : 'polar night') : `${fmtClockMin(a.sunrise)} – ${fmtClockMin(a.sunset)}`),
  ];
  document.getElementById('readout').innerHTML = `
    <h2>${escapeHtml(dial.name)} <small>${fmtLatLon(dial)} · ${zoneTxt(a)}${b && b.tz.offset !== a.tz.offset ? ` · date B: ${zoneTxt(b)}` : ''}</small></h2>
    <div class="tiles">${tiles.join('')}</div>
    ${diff}
    <p class="note">Why a dial disagrees with the clock: longitude correction
      ${fmtSigned(lonCorr, ' min', 0)} (you are ${Math.abs(lonGap).toFixed(1)}°
      ${lonGap >= 0 ? 'east' : 'west'} of the ${fmtOffset(a.tz.offset)} meridian)
      and equation of time ${fmtSigned(a.eot, ' min')} on date A, so
      apparent solar time runs ${fmtSigned(lonCorr + a.eot, ' min', 0)} against the clock.
      ${dial.type === 3 ? '' : `Style angle ${a.gnomonAngle.toFixed(1)}° (correct for this dial: ${a.correctGnomon.toFixed(1)}°).`}</p>
    <div class="table-scroll"><table><tr><th></th><th>${state.dateA} (A)</th>${state.compare ? `<th>${state.dateB} (B)</th>` : ''}</tr>
    ${rows.join('')}</table></div>`;
}
const compassPoint = az => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];

/* ---------------- year chart ---------------- */
let chartKey = '', chartHover = null, chartData = null;
const CHART_PAD = { l: 58, r: 16, t: 34, b: 28 };
/** Round tick step for a value range; clock-like metrics get clock-like steps. */
function tickStep(span, clocky) {
  const steps = clocky ? [1 / 60, 2 / 60, 5 / 60, 10 / 60, 0.25, 0.5, 1, 2, 3, 6]
    : [1, 2, 5].flatMap(k => [0.1, 1, 10, 100].map(p => k * p)).sort((p, q) => p - q);
  return steps.find(x => span / x <= 6) || steps[steps.length - 1];
}
const yearDays = y => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86400000;

function drawChart() {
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
    const pts = [];
    for (let doy = 0; doy < yearDays(year); doy++) {
      const iso = new Date(Date.UTC(year, 0, 1 + doy)).toISOString().slice(0, 10);
      const e = evaluate(dial, iso, metric === 'error' ? state.clockMin : 720, false);
      pts.push({ eot: e.eot, daylen: e.dayLen / 60, decl: e.decl, noon: e.noon / 60, error: readingError(e) }[metric]);
    }
    chartData = { key: dataKey, pts };
  }
  const { pts } = chartData, n = pts.length;
  const { l, r, t, b } = CHART_PAD;
  const g = el.getContext('2d');
  sizeCanvas(el, W, H, dpr);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#101c2b'; g.fillRect(0, 0, W, H);
  g.font = '12px system-ui, sans-serif';
  g.fillStyle = '#cfe0ef'; g.textAlign = 'left';
  g.fillText(`${dial.name} · ${year}`, l, 16);
  const vals = pts.filter(Number.isFinite);
  if (!vals.length) {
    g.fillStyle = '#9fb4c8'; g.textAlign = 'center';
    g.fillText('The dial shows no readable shadow at this clock time on any day of the year.', W / 2, H / 2);
    return;
  }
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (metric !== 'daylen' && metric !== 'noon') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  // Never zoom into rounding noise (a perfect dial's error is a flat line).
  const minSpan = { eot: 1, daylen: 1, noon: 0.25, decl: 1, error: 4 }[metric];
  if (hi - lo < minSpan) { const mid = (hi + lo) / 2; lo = mid - minSpan / 2; hi = mid + minSpan / 2; }
  const pad = (hi - lo) * 0.07;
  lo -= pad; hi += pad;
  const X = doy => l + doy / (n - 1) * (W - l - r);
  const Y = v => t + (hi - v) / (hi - lo) * (H - t - b);
  const clocky = metric === 'noon' || metric === 'daylen';
  const step = tickStep(hi - lo, clocky);
  const unit = { eot: ' min', error: ' min', decl: '°' }[metric];
  const show = (v, digits) => metric === 'noon' ? fmtClockMin(v * 60) : metric === 'daylen' ? fmtDur(v * 60)
    : fmtSigned(v, unit, digits);

  g.lineWidth = 1; g.textAlign = 'right';
  for (let k = Math.ceil(lo / step); k * step <= hi; k++) {
    const v = k * step;
    g.strokeStyle = k === 0 && !clocky ? 'rgba(255,255,255,.45)' : 'rgba(255,255,255,.12)';
    g.beginPath(); g.moveTo(l, Y(v)); g.lineTo(W - r, Y(v)); g.stroke();
    g.fillStyle = '#9fb4c8';
    g.fillText(metric === 'noon' ? fmtClockMin(v * 60) : metric === 'daylen' ? (step < 1 ? fmtDur(v * 60) : `${v} h`)
      : `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(step < 1 ? 1 : 0)}${metric === 'decl' ? '°' : ''}`, l - 6, Y(v) + 4);
  }
  g.textAlign = 'center';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  months.forEach((name, m) => {
    const doy = (Date.UTC(year, m, 15) - Date.UTC(year, 0, 1)) / 86400000;
    g.fillText(W < 480 ? name[0] : name, X(doy), H - 9);
  });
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


/* ---------------- live mode, place picker, sharing, snapshot ---------------- */
let liveTimer = null;
function liveTick() {
  const dial = selected();
  const now = new Date();
  // Convert the current instant into the selected dial's timezone (DST-aware).
  const utcIso = now.toISOString().slice(0, 10);
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  let offset = tzFor(dial, utcIso, utcMin).offset;
  for (let i = 0; i < 2; i++) {
    const local = new Date(now.getTime() + offset * 3600000);
    const iso = local.toISOString().slice(0, 10);
    const mins = local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
    offset = tzFor(dial, iso, mins).offset;
    state.dateA = iso;
    state.clockMin = mins;
  }
  $('date-a').value = state.dateA;
  $('clock').value = Math.floor(state.clockMin);
  $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin)) + ' live';
  render();
}
function setLive(on) {
  state.live = on;
  const btn = $('live');
  if (btn) {
    btn.classList.toggle('live-on', on);
    btn.textContent = on ? '● Live (on)' : '● Live';
    if (!on) $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin));
  }
  clearInterval(liveTimer);
  liveTimer = null;
  if (on) {
    stopPlay();
    liveTick();
    liveTimer = setInterval(liveTick, 1000);
  }
}

// Schematic world map (equirectangular) for picking coordinates.
const CONTINENTS = [
  // North America
  [[-168,66],[-140,70],[-125,72],[-110,68],[-95,69],[-85,66],[-80,62],[-78,58],[-65,50],[-60,46],[-70,42],[-74,39],[-76,35],[-80,32],[-81,26],[-84,30],[-89,30],[-94,29],[-97,26],[-97,22],[-94,18],[-90,21],[-87,21],[-88,16],[-83,9],[-79,9],[-83,15],[-90,14],[-95,16],[-102,20],[-105,23],[-110,24],[-114,30],[-117,33],[-122,37],[-124,46],[-130,54],[-150,60],[-165,60]],
  // South America
  [[-79,9],[-72,12],[-64,10],[-52,5],[-44,-3],[-35,-8],[-39,-15],[-40,-22],[-48,-27],[-52,-33],[-58,-39],[-62,-41],[-65,-45],[-67,-50],[-69,-54],[-71,-54],[-74,-50],[-73,-44],[-72,-37],[-71,-30],[-70,-20],[-70,-18],[-75,-15],[-79,-8],[-80,-4],[-80,1],[-77,4]],
  // Africa
  [[-6,35],[10,37],[20,32],[30,31],[34,28],[38,22],[40,15],[43,12],[48,11],[51,12],[48,5],[42,-2],[40,-10],[39,-18],[36,-22],[33,-26],[28,-33],[20,-35],[17,-32],[15,-27],[13,-18],[12,-10],[9,-1],[9,4],[4,6],[-3,5],[-8,5],[-13,8],[-17,15],[-16,21],[-15,27],[-10,31]],
  // Eurasia
  [[-9,43],[-2,44],[0,46],[-5,48],[0,49],[5,53],[8,55],[8,57],[18,56],[21,60],[25,60],[30,60],[28,66],[32,70],[45,68],[60,69],[75,72],[90,75],[105,77],[120,73],[140,72],[160,70],[178,66],[170,60],[158,52],[142,50],[140,40],[129,33],[122,31],[120,25],[108,15],[105,8],[100,6],[98,10],[94,17],[91,22],[86,20],[80,15],[77,8],[72,20],[66,25],[57,27],[52,26],[48,30],[44,29],[42,15],[43,12],[38,20],[35,28],[36,36],[30,36],[27,37],[23,36],[19,40],[12,44],[7,44],[3,43],[-2,37],[-6,36],[-9,37]],
  // Australia
  [[114,-22],[113,-26],[115,-34],[118,-35],[124,-33],[130,-32],[135,-35],[138,-36],[140,-38],[145,-38],[150,-37],[153,-30],[153,-25],[151,-20],[146,-19],[143,-15],[142,-11],[142,-14],[141,-17],[136,-15],[136,-12],[132,-11],[126,-14],[122,-17],[118,-20]],
  // Greenland
  [[-45,60],[-42,65],[-50,70],[-55,72],[-58,76],[-50,80],[-35,82],[-22,76],[-20,70],[-32,68],[-40,63]],
];
let lastMapKey = '';
function drawMap(sunEval) {
  const map = $('map');
  if (!map || !map.getContext) return;
  const d = selected();
  const key = [d.lat, d.lon, d.id, state.dateA, Math.floor(state.clockMin / 4), sunEval.tz.offset].join('|');
  if (key === lastMapKey) return;
  lastMapKey = key;
  const g = map.getContext('2d');
  const W = map.width, H = map.height;
  const X = lon => (lon + 180) / 360 * W;
  const Y = lat => (90 - lat) / 180 * H;
  g.fillStyle = '#16283d'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#3d5a3a';
  for (const poly of CONTINENTS) {
    g.beginPath();
    poly.forEach(([lon, lat], i) => i ? g.lineTo(X(lon), Y(lat)) : g.moveTo(X(lon), Y(lat)));
    g.closePath(); g.fill();
  }
  // Night side at date A: the Sun stands overhead at (decl, subLon).
  const subLon = wrap(d.lon - sunEval.hourAngle, 360);
  const decl = Math.abs(sunEval.decl) < 0.05 ? 0.05 : sunEval.decl;
  const nightPole = decl > 0 ? H : 0;
  g.fillStyle = 'rgba(4,8,20,.52)';
  g.beginPath(); g.moveTo(0, nightPole);
  for (let lon = -180; lon <= 180; lon += 2) {
    const lat = Math.atan(-Math.cos((lon - subLon) * Math.PI / 180) / Math.tan(decl * Math.PI / 180));
    g.lineTo(X(lon), Y(lat * 180 / Math.PI));
  }
  g.lineTo(W, nightPole); g.closePath(); g.fill();
  g.fillStyle = 'rgba(255,214,110,.3)';
  g.beginPath(); g.arc(X(subLon), Y(decl), 11, 0, 2 * Math.PI); g.fill();
  g.fillStyle = '#ffd66e';
  g.beginPath(); g.arc(X(subLon), Y(decl), 5.5, 0, 2 * Math.PI); g.fill();
  g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 1;
  for (let lon = -150; lon <= 150; lon += 30) {
    g.beginPath(); g.moveTo(X(lon), 0); g.lineTo(X(lon), H); g.stroke();
  }
  for (let lat = -60; lat <= 60; lat += 30) {
    g.beginPath(); g.moveTo(0, Y(lat)); g.lineTo(W, Y(lat)); g.stroke();
  }
  g.strokeStyle = 'rgba(232,163,61,.5)';
  g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(W, Y(0)); g.stroke(); // equator
  for (const p of PRESETS) {
    g.fillStyle = 'rgba(255,255,255,.55)';
    g.beginPath(); g.arc(X(p.lon), Y(p.lat), 2.5, 0, 2 * Math.PI); g.fill();
  }
  // Selected dial marker
  const mx = X(d.lon), my = Y(d.lat);
  g.strokeStyle = '#e8a33d'; g.lineWidth = 2;
  g.beginPath(); g.arc(mx, my, 7, 0, 2 * Math.PI); g.stroke();
  g.beginPath();
  g.moveTo(mx - 11, my); g.lineTo(mx + 11, my);
  g.moveTo(mx, my - 11); g.lineTo(mx, my + 11);
  g.stroke();
}

function encodeState() {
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
const isoDate = (x, fallback) =>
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
  };
  if (typeof raw.zoneName === 'string') pendingZones.set(id, raw.zoneName);
  return dial;
}
const pendingZones = new Map(); // dial id -> zone name, until the core is up
function resolveZones() {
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
function decodeState(code) {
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
  nextId = Math.max(...ids) + 1;
  state.selectedId = ids.has(payload.selectedId) ? payload.selectedId : state.dials[0].id;
  state.dateA = isoDate(payload.dateA, state.dateA);
  state.dateB = isoDate(payload.dateB, state.dateB);
  state.compare = !!payload.compare;
  state.clockMin = finite(payload.clockMin, 0, 1439, 720);
  for (const key of Object.keys(state.show))
    if (typeof payload.show?.[key] === 'boolean') state.show[key] = payload.show[key];
  state.clockBasis = payload.clockBasis === 'dst' ? 'dst' : 'std';
  state.penumbra = finite(payload.penumbra, 1, 20, 1);
  state.chartMetric = ['eot', 'daylen', 'error', 'noon', 'decl'].includes(payload.chartMetric)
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
function restoreBench() {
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
function scheduleSave() {
  if (!saveTimer) saveTimer = setTimeout(saveBench, 500);
}


/* ---------------- controls ---------------- */
const $ = id => document.getElementById(id);
function fillPresetSelect(sel, includeCustom) {
  sel.innerHTML = PRESETS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('')
    + (includeCustom ? '<option value="-1">Custom coordinates</option>' : '');
}
fillPresetSelect($('add-preset'), false);
fillPresetSelect($('f-preset'), true);

function renderDialList() {
  $('dial-list').innerHTML = '';
  state.dials.forEach((d, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dial-chip' + (d.id === state.selectedId ? ' selected' : '');
    btn.innerHTML = `<span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>${escapeHtml(d.name)}`;
    btn.onclick = () => { state.selectedId = d.id; syncControls(); renderDialList(); render(); };
    $('dial-list').appendChild(btn);
  });
}

function syncControls() {
  const d = selected();
  $('f-name').value = d.name;
  $('f-lat').value = d.lat; $('f-lon').value = d.lon; $('f-tz').value = d.tz;
  $('f-zone').value = String(d.zone ?? -1);
  $('f-type').value = String(d.type);
  $('f-azimuth').value = d.azimuth; $('f-wall').value = d.wall;
  $('f-plane-az').value = d.planeAz ?? 180; $('f-plane-tilt').value = d.planeTilt ?? 45;
  $('f-tilt').value = d.tilt; $('f-magnetic').value = d.magnetic;
  $('f-magnetic-auto').checked = !!d.magneticAuto;
  $('f-gnomon-lock').checked = d.gnomonLock;
  $('f-gnomon').value = d.gnomonAngle;
  const presetIdx = PRESETS.findIndex(p => p.name === d.name && p.lat === d.lat && p.lon === d.lon);
  $('f-preset').value = String(presetIdx);
}
function syncOutputs(ev) {
  const d = selected();
  $('o-azimuth').textContent = fmtSigned(d.azimuth, '°');
  $('o-wall').textContent = d.type === 1 ? fmtSigned(d.wall, '°') + (Math.abs(d.wall) === 180 ? ' (north wall)' : '') : '—';
  $('o-tilt').textContent = fmtSigned(d.tilt, '°');
  $('o-magnetic').textContent = fmtSigned(effMagnetic(d, state.dateA), '°');
  $('f-magnetic').disabled = !!d.magneticAuto;
  $('magnetic-model').textContent = `(${fmtSigned(modelMagnetic(d, state.dateA), '°')} here)`;
  $('o-gnomon').textContent = d.gnomonLock ? 'locked' : `${d.gnomonAngle.toFixed(1)}°`;
  $('o-penumbra').textContent = `${state.penumbra.toFixed(1)}×`;
  $('f-tz').disabled = (d.zone ?? -1) >= 0;
  if (d.zone >= 0) $('f-tz').value = ev.a.tz.offset; // show the offset in force
  if (ev) {
    const name = e => `${e.tz.abbr} (${fmtOffset(e.tz.offset)})`;
    $('tz-effective').textContent = ev.b && ev.b.tz.offset !== ev.a.tz.offset
      ? `In force: ${name(ev.a)} on date A, ${name(ev.b)} on date B` : `In force: ${name(ev.a)}`;
  }
  // Controls that do not apply to this dial type are out of the way.
  $('row-wall').hidden = d.type !== 1;
  $('row-plane').hidden = d.type !== 4;
  $('row-gnomon').hidden = d.type === 3;
  $('view-focus').textContent = state.focus ? 'Whole bench' : 'Focus dial';
  $('o-plane-az').textContent = d.type === 4 ? `${(d.planeAz ?? 180).toFixed(0)}°` : '—';
  $('o-plane-tilt').textContent = d.type === 4 ? `${(d.planeTilt ?? 45).toFixed(0)}°` : '—';
  $('f-gnomon').disabled = d.gnomonLock;
  if (ev) $('gnomon-correct').textContent = `(= ${ev.a.correctGnomon.toFixed(1)}° here)`;
}

function bind() {
  const d = () => selected();
  const on = (id, ev, fn) => $(id).addEventListener(ev, e => { fn(e); render(); });
  on('date-a', 'change', e => { setLive(false); stopPlay(); state.dateA = isoDate(e.target.value, state.dateA); });
  on('date-b', 'change', e => state.dateB = isoDate(e.target.value, state.dateB));
  on('compare', 'change', e => state.compare = e.target.checked);
  on('clock', 'input', e => {
    setLive(false);
    if (state.playing === 'day') stopPlay();
    state.clockMin = Number(e.target.value);
    $('clock-label').textContent = fmtClockMin(state.clockMin);
  });
  $('clock').addEventListener('keydown', e => { if (e.key === 'PageUp' || e.key === 'PageDown') {
    e.preventDefault(); // an hour at a time
    e.target.value = Number(e.target.value) + (e.key === 'PageUp' ? 60 : -60);
    e.target.dispatchEvent(new Event('input'));
  } });
  on('f-name', 'input', e => { d().name = e.target.value; renderDialList(); });
  on('f-preset', 'change', e => {
    const p = PRESETS[Number(e.target.value)];
    if (!p) return;
    Object.assign(d(), { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz, zone: p.zone ?? -1 });
    syncControls(); renderDialList();
  });
  const num = (id, key, lo, hi) => on(id, 'input', e => {
    const v = parseFloat(e.target.value); // NaN while the field is empty
    if (Number.isFinite(v)) d()[key] = Math.max(lo, Math.min(hi, v));
  });
  num('f-lat', 'lat', -90, 90); num('f-lon', 'lon', -180, 180); num('f-tz', 'tz', -12, 14);
  on('f-type', 'change', e => {
    const dial = d();
    dial.type = Number(e.target.value);
    // Start from an orientation the Sun can reach, unless one was chosen.
    const south = dial.lat < 0;
    if (dial.type === 1 && dial.wall === 0 && south) dial.wall = 180;
    if (dial.type === 4 && dial.planeAz === 180 && dial.planeTilt === 45) {
      dial.planeAz = south ? 0 : 180;
      // A plate tilted by the latitude contains the style; stay clear of that.
      if (Math.abs(Math.abs(dial.lat) - 45) < 15) dial.planeTilt = 20;
    }
    syncControls();
    if (state.focus) focusSelected();
  });
  on('f-zone', 'change', e => d().zone = Number(e.target.value));
  num('f-azimuth', 'azimuth', -180, 180); num('f-wall', 'wall', -180, 180);
  num('f-plane-az', 'planeAz', 0, 360); num('f-plane-tilt', 'planeTilt', 0, 90);
  num('f-tilt', 'tilt', -45, 45); num('f-magnetic', 'magnetic', -30, 30);
  on('f-magnetic-auto', 'change', e => d().magneticAuto = e.target.checked);
  on('f-gnomon-lock', 'change', e => {
    d().gnomonLock = e.target.checked;
    if (!d().gnomonLock) { /* start override from the correct angle */
      const ev = evaluate(d(), state.dateA, state.clockMin);
      d().gnomonAngle = Math.round(ev.correctGnomon * 2) / 2;
      $('f-gnomon').value = d().gnomonAngle;
    }
  });
  num('f-gnomon', 'gnomonAngle', 0, 90);
  on('align', 'click', () => {
    Object.assign(d(), { azimuth: 0, tilt: 0, magnetic: 0, magneticAuto: false, gnomonLock: true });
    syncControls();
  });
  on('add-dial', 'click', () => {
    if (state.dials.length >= 6) return;
    const dial = makeDial(PRESETS[Number($('add-preset').value)]);
    state.dials.push(dial); state.selectedId = dial.id;
    state.focus = false; state.cam.dist = fitDistance(state.dials.length);
    syncControls(); renderDialList();
  });
  on('remove-dial', 'click', () => {
    if (state.dials.length <= 1) return;
    state.dials = state.dials.filter(x => x.id !== state.selectedId);
    state.selectedId = state.dials[0].id;
    state.focus = false; state.cam.dist = fitDistance(state.dials.length);
    syncControls(); renderDialList();
  });
  for (const key of Object.keys(state.show))
    on(`show-${key}`, 'change', e => state.show[key] = e.target.checked);

  on('f-penumbra', 'input', e => state.penumbra = Number(e.target.value));
  on('clock-basis', 'change', e => state.clockBasis = e.target.value);
  on('chart-metric', 'change', e => state.chartMetric = e.target.value);
  $('chart').addEventListener('pointermove', e => { chartHover = chartDay(e); drawChart(); });
  $('chart').addEventListener('pointerleave', () => { chartHover = null; drawChart(); });
  $('chart').addEventListener('click', e => {
    setLive(false); stopPlay();
    const year = Number(state.dateA.slice(0, 4));
    state.dateA = new Date(Date.UTC(year, 0, 1 + chartDay(e))).toISOString().slice(0, 10);
    $('date-a').value = state.dateA;
    render();
  });
  $('download-svg').onclick = () => {
    const d = selected();
    const size = clamp(Number($('f-svg-size').value) || 200, 60, 600);
    const len = wasm.sundial_svg(d.lat, d.lon, d.type, d.wall, size,
      $('svg-roman').checked ? 1 : 0, $('svg-zodiac').checked ? 1 : 0,
      $('svg-clock').checked ? clockCurveTz(d) : NaN, d.planeAz ?? 180, d.planeTilt ?? 45,
      $('svg-exotic').checked ? 1 : 0);
    if (!len) { $('svg-status').textContent = 'The plate is too detailed to generate; turn off some curves.'; return; }
    $('svg-status').textContent = '';
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.sundial_svg_ptr(), len);
    let svg = new TextDecoder().decode(bytes.slice());
    const title = escapeHtml(`${d.name} — ${['horizontal', 'vertical', 'equatorial', 'analemmatic', 'inclining'][d.type]} dial`);
    svg = svg.replace('{{TITLE}}', () => title); // a function: names may contain $&
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sundial-${d.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}-${size}mm.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('live').onclick = () => setLive(!state.live);
  $('eclipse-2027').onclick = () => {
    // 2 Aug 2027 total solar eclipse: 86% partial in Madrid, totality in
    // Tarifa (4m 38s). Maximum around 10:48 CEST.
    setLive(false); stopPlay();
    state.dials = [makeDial(PRESETS[1]), makeDial(PRESETS[2])]; // Madrid, Tarifa
    state.selectedId = state.dials[1].id; // Tarifa: totality
    state.focus = false; state.cam = homeCam();
    state.dateA = '2027-08-02';
    state.dateB = '2027-08-02';
    state.compare = false;
    state.clockMin = 10 * 60 + 48;
    state.penumbra = 1;
    syncAll();
    render();
  };
  $('next-eclipse').onclick = () => {
    const dial = selected();
    const tz = tzFor(dial, state.dateA, state.clockMin);
    setLive(false); stopPlay();
    // Already looking at one? Then look past it.
    const here = evaluate(dial, state.dateA, state.clockMin).moon.eclipseObsc > 0;
    const jd = wasm.sundial_next_eclipse(
      jdUtc(state.dateA, state.clockMin, tz.offset) + (here ? 0.3 : 0), dial.lat, dial.lon);
    const btn = $('next-eclipse');
    if (!Number.isFinite(jd)) { btn.textContent = 'No eclipse in 10 years'; return; }
    const obsc = new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), 160)[F.eclipseObsc];
    const utc = new Date((jd - 2440587.5) * 86400000);
    const offset = tzFor(dial, utc.toISOString().slice(0, 10), 720).offset;
    const local = new Date(Math.round((utc.getTime() + offset * 3600000) / 60000) * 60000);
    state.dateA = local.toISOString().slice(0, 10);
    state.clockMin = local.getUTCHours() * 60 + local.getUTCMinutes();
    $('date-a').value = state.dateA;
    $('clock').value = Math.floor(state.clockMin);
    $('clock-label').textContent = fmtClockMin(state.clockMin);
    btn.textContent = `Eclipse ${state.dateA} (${(obsc * 100).toFixed(0)}%)`;
    setTimeout(() => btn.textContent = 'Find next eclipse here', 4000);
    render();
  };
  $('geolocate').onclick = () => {
    const status = $('place-status');
    if (!navigator.geolocation) { status.textContent = 'geolocation not available'; return; }
    status.textContent = 'locating…';
    navigator.geolocation.getCurrentPosition(pos => {
      const d = selected();
      d.lat = Math.round(pos.coords.latitude * 10000) / 10000;
      d.lon = Math.round(pos.coords.longitude * 10000) / 10000;
      d.name = 'My location';
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const id = Array.from({ length: wasm.sundial_zone_count() }, (_, i) => i).find(i => zoneName(i) === zone);
      if (id !== undefined) d.zone = id;
      else { d.zone = -1; d.tz = -new Date().getTimezoneOffset() / 60; }
      status.textContent = `${fmtLatLon(d)} (±${Math.round(pos.coords.accuracy)} m)`;
      lastMapKey = '';
      syncControls(); renderDialList(); render();
    }, err => { status.textContent = 'location denied/unavailable'; },
    { timeout: 10000 });
  };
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
  $('png').onclick = () => {
    render();
    const out = document.createElement('canvas');
    out.width = canvas.width; out.height = canvas.height;
    const g = out.getContext('2d');
    if (state.show.webgl && gl) g.drawImage(glCanvas, 0, 0);
    g.drawImage(canvas, 0, 0);
    out.toBlob(blob => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `sundial-${state.dateA}-${fmtClockMin(state.clockMin).replace(':', '')}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, 'image/png');
  };
  // World picker: click/drag to place the selected dial.
  const map = $('map');
  let mapDrag = false;
  const mapPlace = e => {
    const rect = map.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    const d = selected();
    d.lon = Math.round((x * 360 - 180) * 100) / 100;
    d.lat = Math.round(clamp(90 - y * 180, -85, 85) * 100) / 100;
    // The old place's timezone and name no longer apply. Zone borders are not
    // in the core, so fall back to nautical time until a zone is picked.
    if (PRESETS.some(p => p.name === d.name)) d.name = 'Custom place';
    d.zone = -1; d.tz = Math.round(d.lon / 15);
    $('place-status').textContent = `${fmtLatLon(d)}: using nautical time ${fmtOffset(d.tz)} — pick a timezone for civil time and DST.`;
    syncControls(); renderDialList(); requestRender();
  };
  map.addEventListener('pointerdown', e => { mapDrag = true; map.setPointerCapture(e.pointerId); mapPlace(e); });
  map.addEventListener('pointermove', e => { if (mapDrag) mapPlace(e); });
  for (const ev of ['pointerup', 'pointercancel']) map.addEventListener(ev, () => mapDrag = false);
  $('view-reset').onclick = () => { state.focus = false; state.cam = homeCam(); render(); };
  $('view-top').onclick = () => { Object.assign(state.cam, { yaw: 0, pitch: 88 }); render(); }; // north up
  $('view-focus').onclick = () => {
    if (state.focus) { state.focus = false; state.cam = homeCam(); } else focusSelected();
    render();
  };
  $('play-day').onclick = e => togglePlay('day', e.target);
  $('play-year').onclick = e => togglePlay('year', e.target);

  // Orbit / zoom (mouse + touch, pinch)
  const pointers = new Map();
  let pinch = 0, travelled = 0;
  const stage = document.querySelector('.stage');
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    stage.setPointerCapture(e.pointerId);
    if (!pointers.size) travelled = 0;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    pinch = 0;
  });
  stage.addEventListener('pointermove', e => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    travelled += Math.hypot(e.clientX - prev[0], e.clientY - prev[1]);
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const now = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      if (pinch && now) state.cam.dist = clamp(state.cam.dist * pinch / now, 4, 45);
      pinch = now;
    } else if (pointers.size === 1) {
      state.cam.yaw -= (e.clientX - prev[0]) * 0.35;
      state.cam.pitch = clamp(state.cam.pitch + (e.clientY - prev[1]) * 0.3, 4, 88);
    }
    requestRender();
  });
  const endPointer = e => { pointers.delete(e.pointerId); pinch = 0; };
  stage.addEventListener('pointerup', e => {
    if (pointers.size === 1 && pointers.has(e.pointerId) && travelled < 5) pickDial(e, stage);
    endPointer(e);
  });
  stage.addEventListener('pointercancel', endPointer);
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    state.cam.dist = clamp(state.cam.dist * Math.exp(clamp(e.deltaY, -100, 100) * 0.001), 4, 45);
    requestRender();
  }, { passive: false });
  window.addEventListener('resize', requestRender);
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
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

/** Select the dial under a click. */
function pickDial(e, stage) {
  const rect = stage.getBoundingClientRect();
  const x = e.clientX - rect.left, y = e.clientY - rect.top;
  let best = null;
  state.dials.forEach((d, i) => {
    const p = view && view.project([benchX(i), 0, d.type === 1 ? 1.6 : 0.7]);
    if (!p) return;
    const gap = Math.hypot(p.x - x, p.y - y) / (2 * view.focal / p.z);
    if (gap < 1 && (!best || gap < best.gap)) best = { d, gap };
  });
  if (!best || best.d.id === state.selectedId) return;
  state.selectedId = best.d.id;
  syncControls(); renderDialList(); render();
}
/** Bring the camera to the selected dial, on the side its face looks to. */
function focusSelected() {
  state.focus = true;
  state.cam = { yaw: 28, pitch: 38, dist: 8 };
  const { normal } = evaluate(selected(), state.dateA, state.clockMin, false);
  if (Math.hypot(normal[0], normal[1]) > 0.5) {
    state.cam.yaw = Math.atan2(normal[0], -normal[1]) * 180 / Math.PI + 20;
    state.cam.pitch = 24;
  }
}

let playTimer = null;
function stopPlay() {
  clearInterval(playTimer); playTimer = null; state.playing = null;
  $('play-day').textContent = '▶ Play day';
  $('play-year').textContent = '▶ Play year';
}
function togglePlay(kind, btn) {
  const wasPlaying = state.playing;
  stopPlay();
  if (wasPlaying === kind) return;
  setLive(false);
  state.playing = kind;
  btn.textContent = kind === 'day' ? '⏸ Pause day' : '⏸ Pause year';
  playTimer = setInterval(() => {
    if (kind === 'day') {
      state.clockMin = (Math.floor(state.clockMin) + 4) % 1440;
      $('clock').value = state.clockMin;
      $('clock-label').textContent = fmtClockMin(state.clockMin);
    } else {
      const d = new Date(state.dateA + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + 2);
      state.dateA = d.toISOString().slice(0, 10);
      $('date-a').value = state.dateA;
    }
    render();
  }, 50);
}


/* ---------------- guided tour ----------------
 * Drives the bench through each feature, highlighting the relevant
 * control. The user's scene is snapshotted and restored at the end. */
const tour = { idx: -1, snapshot: null };

function tourScene() {
  state.dials = [makeDial(PRESETS[0]), makeDial(PRESETS[8])]; // Sofia + Sydney
  state.selectedId = state.dials[0].id;
  state.dateA = '2026-06-21';
  state.dateB = '2026-12-21';
  state.compare = true;
  state.clockMin = 720;
  state.show = { sunpath: true, analemma: true, numerals: true, compass: true,
                 labels: true, webgl: state.show.webgl, clockcurves: false,
                 exotic: false, moon: true };
  state.penumbra = 1;
  state.chartMetric = 'eot';
  state.focus = false;
  state.cam = homeCam();
}
/** Tour scenes with a single dial. */
function tourSolo(preset) {
  tourScene();
  state.dials = [makeDial(preset)];
  state.selectedId = state.dials[0].id;
  state.compare = false;
  state.cam = homeCam();
}

const TOUR_STEPS = [
  {
    title: 'Welcome to the bench',
    body: 'Two sundials side by side: Sofia and Sydney. The dark shadow is ' +
      '21 June, the cyan ghost is 21 December, both at 12:00 local clock time. ' +
      'Notice Sydney\'s gnomon leans south and its noon line points south — ' +
      'southern-hemisphere dials are mirror images. Drag to orbit, scroll to zoom.',
    target: '.stage',
    apply: () => tourScene(),
  },
  {
    title: 'The dial disagrees with the clock',
    body: 'Same clock time, different shadow: apparent solar time differs from ' +
      'clock time by longitude (Sofia is west of its timezone meridian) plus ' +
      'the equation of time. The readout breaks the difference down. ' +
      'Scrub the clock slider and watch both shadows move.',
    target: '#readout',
    apply: () => { tourScene(); state.clockMin = 900; },
  },
  {
    title: 'Misalignment costs minutes',
    body: 'This dial is now rotated 15° off true north. The style no longer ' +
      'points at the celestial pole, so the reading error in the readout is ' +
      'large and varies through the day. Azimuth, tilt, wall declination and ' +
      'gnomon angle are all adjustable — "Re-align perfectly" fixes it.',
    target: '#f-azimuth',
    apply: () => { tourScene(); selected().azimuth = 15; },
  },
  {
    title: 'Magnetic north is not true north',
    body: 'The compass rose shows true north (red) and magnetic north (cyan) from ' +
      'WMM2025 / IGRF-14, by place and date: about +5.7° in Sofia today, but ' +
      '−5.5° in 1900. This Sofia dial was set up with a compass and nothing ' +
      'else, so that error is baked into its reading.',
    target: '#f-magnetic-auto',
    apply: () => { tourScene(); selected().magneticAuto = true; Object.assign(state.cam, { yaw: 0, pitch: 70 }); },
  },
  {
    title: 'A dial that reads clock time',
    body: 'The teal figure-8s are mean-time hour curves: where the nodus ' +
      'shadow tip falls at each clock hour through the year, folding in the ' +
      'equation of time and longitude. Engrave these and the dial reads ' +
      'your watch, no correction table needed.',
    target: '#show-clockcurves',
    apply: () => { tourScene(); state.show.clockcurves = true; focusSelected(); },
  },
  {
    title: 'Italian and Babylonian hours',
    body: 'Renaissance timekeeping: Italian hours count from sunset ' +
      '(24 = sunset), Babylonian from sunrise. Their lines cross the ' +
      'plate in rust and violet; read them with the tip of the shadow. ' +
      'At the equinox, noon is Italian 18, Babylonian 6.',
    target: '#show-exotic',
    apply: () => { tourScene(); state.show.exotic = true; state.dateA = '2026-09-22'; focusSelected(); },
  },
  {
    title: 'The human dial',
    body: 'An analemmatic dial: stand on today\'s date mark on the ' +
      'north-south scale and your own shadow points at the hour on the ' +
      'ellipse. Garden-sized versions are a classic. Other types: vertical ' +
      '(declining walls), equatorial, and general inclining/reclining planes.',
    target: '#f-type',
    apply: () => { tourScene(); selected().type = 3; focusSelected(); },
  },
  {
    title: 'Moon dial',
    body: 'A sundial that works at night, sort of: full-moon light casts a ' +
      'shadow, and the reading plus a correction (age in days × 48 minutes, ' +
      'the classic table) gives solar time. The readout shows the exact ' +
      'correction beside the rule of thumb.',
    target: '#moon-table',
    apply: () => {
      tourSolo(PRESETS[0]);
      state.dateA = '2024-06-22';
      state.clockMin = 23 * 60;
    },
  },
  {
    title: 'Eclipse mode',
    body: 'The bench is set to the August 2027 eclipse in Sofia. The sky ' +
      'dims and the Sun becomes a crescent, which is then what casts the ' +
      'shadow edge. "Find next eclipse here" does this for any place and date; ' +
      'press it again for the one after.',
    target: '#next-eclipse',
    apply: () => {
      tourSolo(PRESETS[0]);
      state.dateA = '2027-01-01';
      state.clockMin = 720;
      syncAll();
      $('next-eclipse').onclick();
    },
  },
  {
    title: 'Time travel: zones and field',
    body: 'London, July 1945: British Double Summer Time, UTC+2 — from the ' +
      'embedded tz database covering all 498 IANA zones back to 1899. The ' +
      'magnetic declination likewise comes from IGRF-14 back to 1900. ' +
      'Set any historical date and both follow.',
    target: '#f-zone',
    apply: () => {
      tourSolo(PRESETS[3]); // London
      state.dateA = '1945-07-01';
      state.clockMin = 720;
    },
  },
  {
    title: 'Year charts',
    body: 'Equation of time, day length, reading error, solar noon or ' +
      'declination across the year for the selected dial, with your two ' +
      'dates marked. The equation-of-time curve is why the analemma is a ' +
      'figure-8 and not a line.',
    target: '#chart',
    apply: () => { tourScene(); state.chartMetric = 'eot'; },
  },
  {
    title: 'Make it real',
    body: 'Download a true-size printable SVG plate (Roman numerals, zodiac ' +
      'curves, clock-time or exotic curves, gnomon cutting template), copy a ' +
      'share link encoding the whole bench, snapshot a PNG, or hit Live to ' +
      'follow the real Sun. That\'s the tour — your scene is restored next.',
    target: '#download-svg',
    apply: () => tourScene(),
  },
];

/** Push the whole state into the page's controls. */
function syncAll() {
  syncControls();
  renderDialList();
  $('date-a').value = state.dateA;
  $('date-b').value = state.dateB;
  $('compare').checked = state.compare;
  $('clock').value = Math.floor(state.clockMin);
  $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin));
  for (const key of Object.keys(state.show)) $(`show-${key}`).checked = state.show[key];
  $('chart-metric').value = state.chartMetric;
  $('clock-basis').value = state.clockBasis;
  $('f-penumbra').value = state.penumbra;
}

function tourShow(idx) {
  tour.idx = idx;
  const step = TOUR_STEPS[idx];
  step.apply();
  syncAll();
  render();
  $('tour-title').textContent = `${idx + 1} / ${TOUR_STEPS.length} · ${step.title}`;
  $('tour-body').textContent = step.body;
  $('tour-prev').disabled = idx === 0;
  $('tour-next').textContent = idx === TOUR_STEPS.length - 1 ? 'Finish' : 'Next →';
  document.querySelectorAll('.tour-spot').forEach(el => el.classList.remove('tour-spot'));
  const el = document.querySelector(step.target);
  if (el) {
    const fold = el.closest('details');
    if (fold) fold.open = true;
    el.classList.add('tour-spot');
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function tourStart() {
  if (!wasm) return;
  setLive(false); stopPlay();
  if (tour.snapshot) return; // already running
  tour.snapshot = encodeState();
  $('tour-card').hidden = false;
  tourShow(0);
}

function tourEnd() {
  $('tour-card').hidden = true;
  document.querySelectorAll('.tour-spot').forEach(el => el.classList.remove('tour-spot'));
  tour.idx = -1;
  if (tour.snapshot) {
    decodeState(tour.snapshot);
    tour.snapshot = null;
    syncAll();
    render();
  }
}

/* ---------------- boot ---------------- */
restoreBench();
bind();
syncAll();
window.__sundial = { state, render, encodeState, decodeState, setLive, tourStart, tourEnd, TOUR_STEPS };
$('tour').onclick = tourStart;
$('tour-next').onclick = () =>
  tour.idx >= TOUR_STEPS.length - 1 ? tourEnd() : tourShow(tour.idx + 1);
$('tour-prev').onclick = () => { if (tour.idx > 0) tourShow(tour.idx - 1); };
$('tour-skip').onclick = tourEnd;
if (document.addEventListener) document.addEventListener('keydown', e => {
  if (tour.idx < 0 || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
  if (e.key === 'Escape') tourEnd();
  else if (e.key === 'ArrowRight') $('tour-next').onclick();
  else if (e.key === 'ArrowLeft') $('tour-prev').onclick();
});
// Classic moon-dial correction table: add age * 48 minutes.
$('moon-table').innerHTML = Array.from({ length: 30 }, (_, age) =>
  `<span>${age} d <b>+${(age * 0.8).toFixed(1)} h</b></span>`).join('');
loadWasm()
  .then(() => {
    $('f-zone').innerHTML = '<option value="-1">Manual offset</option>' +
      Array.from({ length: wasm.sundial_zone_count() }, (_, i) =>
        `<option value="${i}">${zoneName(i)}</option>`).join('');
    resolveZones();
    syncControls();
    render();
  })
  .catch(err => {
    document.getElementById('wasm-status').textContent = '⚠ ' + err.message;
    document.getElementById('readout').innerHTML =
      `<p class="warn">The Rust/WebAssembly core did not load: ${escapeHtml(err.message)}</p>
       <p class="note">Serve the folder over HTTP (e.g. <code>python3 -m http.server</code> in
       <code>web/</code>) or open the single-file <code>dist/index.html</code> build.</p>`;
  });
