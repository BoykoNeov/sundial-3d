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
};

// Zone ids mirror crates/sundial-core/src/tz.rs (ZONES). -1 = manual offset.
const ZONES = [
  ['UTC', 'UTC', 'UTC', 0],
  ['Europe/Madrid', 'CET', 'CEST', 1],
  ['Europe/Sofia', 'EET', 'EEST', 2],
  ['Europe/London', 'GMT', 'BST', 0],
  ['Atlantic/Reykjavik', 'GMT', 'GMT', 0],
  ['Africa/Cairo', 'EET', 'EEST', 2],
  ['America/Guayaquil', 'ECT', 'ECT', -5],
  ['Asia/Singapore', 'SGT', 'SGT', 8],
  ['Australia/Sydney', 'AEST', 'AEDT', 10],
  ['Africa/Johannesburg', 'SAST', 'SAST', 2],
  ['Arctic/Longyearbyen', 'CET', 'CEST', 1],
  ['America/New_York', 'EST', 'EDT', -5],
  ['Pacific/Auckland', 'NZST', 'NZDT', 12],
];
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
const PALETTE = ['#e8a33d', '#4fc3d9', '#b48ce8', '#7fd98c', '#e87a9a', '#d9d24f'];

let nextId = 1;
function makeDial(preset, type = 0) {
  return {
    id: nextId++, name: preset.name, lat: preset.lat, lon: preset.lon, tz: preset.tz,
    zone: preset.zone ?? -1,
    type, azimuth: 0, wall: 0, tilt: 0, magnetic: 0, planeAz: 180, planeTilt: 45,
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
  cam: { yaw: 28, pitch: 38, dist: 11.5 },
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

/** Effective UTC offset for a dial on a date: DST-aware via the Rust core,
 *  or the manual offset when zone is -1. Date A and B can differ. */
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

function tzFor(dial, dateStr, clockMin) {
  if (dial.zone === undefined || dial.zone < 0)
    return { offset: dial.tz, dst: false, abbr: `UTC${dial.tz >= 0 ? '+' : ''}${dial.tz}` };
  const [y, m, d] = dateStr.split('-').map(Number);
  const offset = wasm.sundial_tz_offset(dial.zone, y, m, d, clockMin);
  const dst = !!wasm.sundial_tz_is_dst(dial.zone, y, m, d, clockMin);
  const len = wasm.sundial_tz_abbrev(dial.zone, y, m, d, clockMin);
  const abbr = new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.sundial_tz_abbrev_ptr(), len));
  return { offset, dst, abbr, zoneName: zoneName(dial.zone) };
}

/** Fixed offset the engraved clock-time curves assume for this dial. */
/** Effective magnetic declination: WMM2025 model or the manual slider. */
function effMagnetic(dial) {
  if (!dial.magneticAuto || !wasm) return dial.magnetic;
  const [y, m, d] = state.dateA.split('-').map(Number);
  const year = y + ((m - 1) * 30.44 + d) / 365.25;
  return wasm.sundial_magnetic_declination(dial.lat, dial.lon, year);
}

function clockCurveTz(dial) {
  const std = (dial.zone === undefined || dial.zone < 0) ? dial.tz
    : dial.zone < ZONES.length ? ZONES[dial.zone][3]
    : wasm.sundial_tz_standard_offset(dial.zone);
  if (state.clockBasis !== 'dst') return std;
  const hasDst = dial.zone >= 0 && (dial.zone >= ZONES.length
    ? true : ZONES[dial.zone][1] !== ZONES[dial.zone][2]);
  return hasDst ? std + 1 : std;
}
const clockCurveCache = new Map();
function clockCurves(dial) {
  const tz = clockCurveTz(dial);
  const year = Number(state.dateA.slice(0, 4));
  const key = [dial.lat, dial.lon, dial.type, dial.wall, dial.planeAz ?? 180,
               dial.planeTilt ?? 45, tz, year].join('|');
  if (clockCurveCache.has(key)) return clockCurveCache.get(key);
  const curves = [];
  for (let hour = 6; hour <= 18; hour++) {
    const n = wasm.sundial_clock_curve(dial.lat, dial.lon, dial.type, dial.wall,
      dial.planeAz ?? 180, dial.planeTilt ?? 45, 1.0, hour, tz, year);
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
  const curves = [];
  for (const [kind, from, to, color, prefix] of
       [[0, 12, 23, '#b03a2e', 'I'], [1, 1, 14, '#6c3483', 'B']]) {
    for (let hour = from; hour <= to; hour++) {
      const n = wasm.sundial_exotic_curve(dial.lat, dial.lon, dial.type, dial.wall,
        dial.planeAz ?? 180, dial.planeTilt ?? 45, kind, hour);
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

/** Evaluate one dial at one date/clock through the Rust core. */
function evaluate(dial, dateStr, clockMin) {
  const tz = tzFor(dial, dateStr, clockMin);
  wasm.sundial_evaluate(
    jdUtc(dateStr, clockMin, tz.offset), tz.offset, dial.lat, dial.lon, dial.type,
    dial.azimuth, dial.wall, dial.tilt, effMagnetic(dial),
    dial.gnomonLock ? NaN : dial.gnomonAngle, 1.0,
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
  wasm.sundial_moon(jdUtc(dateStr, clockMin, tz.offset), dial.lat, dial.lon);
  const mb = new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), wasm.sundial_buffer_len());
  result.moon = {
    alt: mb[F.moonAlt], az: mb[F.moonAz], illum: mb[F.moonIllum], age: mb[F.moonAge],
    corr: mb[F.moonCorr], classic: mb[F.moonClassic], reading: mb[F.moonReading],
    vec: [mb[F.moonVec], mb[F.moonVec + 1], mb[F.moonVec + 2]], dist: mb[F.moonDist],
    eclipseSep: mb[F.eclipseSep], eclipseObsc: mb[F.eclipseObsc],
    eclipseMag: mb[F.eclipseMag], eclipseKind: mb[F.eclipseKind],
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

/* ---------------- renderer ---------------- */
const canvas = document.getElementById('scene');
const glCanvas = document.getElementById('glscene');
const ctx = canvas.getContext('2d');
let view = null; // projection closure, rebuilt each frame

function buildView(w, h) {
  const { yaw, pitch, dist } = state.cam;
  const yr = yaw * Math.PI / 180, pr = pitch * Math.PI / 180;
  const target = [0, 0, 0.7];
  // Eye sits south-east of the bench by default, looking north-west-ish,
  // so a northern dial's noon line points away/up-screen.
  const eye = add(target, [Math.sin(yr) * Math.cos(pr), -Math.cos(yr) * Math.cos(pr), Math.sin(pr)].map(x => x * dist));
  const fwd = norm(sub(target, eye));
  let right = cross(fwd, [0, 0, 1]);
  if (len(right) < 1e-6) right = [1, 0, 0]; // looking straight down
  right = norm(right);
  const up = cross(right, fwd);
  const focal = Math.min(w, h * 1.5) * 1.05;
  return {
    eye,
    project(p) {
      const d = sub(p, eye);
      const z = dot(d, fwd);
      if (z < 0.2) return null;
      return { x: w / 2 + dot(d, right) * focal / z, y: h / 2 - dot(d, up) * focal / z, z };
    },
  };
}

function render() {
  if (!wasm) return;
  const evals = state.dials.map(d => ({
    dial: d,
    a: evaluate(d, state.dateA, state.clockMin),
    b: state.compare ? evaluate(d, state.dateB, state.clockMin) : null,
  }));
  const selEval = evals.find(e => e.dial.id === state.selectedId) || evals[0];
  if (state.show.webgl && glReady()) renderGL(evals, selEval);
  else render2D(evals, selEval);
  updateReadout(selEval);
  syncOutputs(selEval);
  drawMap();
  drawChart();
}

function render2D(evals, selEval) {
  glCanvas.style.display = 'none';
  canvas.style.display = '';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  view = buildView(w, h);

  // Sky: tint by the selected dial's Sun altitude.
  const alt = selEval.a.alt;
  const eclipseDim = 1 - 0.75 * (selEval.a.moon?.eclipseObsc || 0);
  const day = Math.max(0, Math.min(1, (alt + 6) / 30)) * eclipseDim;
  const sky = ctx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, mix('#0a1020', '#7fb2d9', day));
  sky.addColorStop(0.65, mix('#131a2c', '#cfe3ee', day));
  sky.addColorStop(1, mix('#1a1c22', '#e8d9b8', day));
  ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);

  const drawables = [];
  const poly = (pts, fill, stroke = null, alpha = 1, layer = 3) => {
    const p = pts.map(q => view.project(q));
    if (p.some(q => !q)) return;
    drawables.push({ layer, z: avg(p.map(q => q.z)), draw() {
      ctx.globalAlpha = alpha; ctx.beginPath();
      p.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y));
      ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
      ctx.globalAlpha = 1;
    }});
  };
  const line = (pts, stroke, width = 1, alpha = 1, dash = null, layer = 4) => {
    const p = pts.map(q => view.project(q));
    if (p.some(q => !q)) return;
    drawables.push({ layer, z: avg(p.map(q => q.z)) - 0.01, draw() {
      ctx.globalAlpha = alpha; ctx.beginPath();
      ctx.setLineDash(dash || []);
      p.forEach((q, i) => i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y));
      ctx.strokeStyle = stroke; ctx.lineWidth = width; ctx.stroke();
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    }});
  };
  const text = (p3, str, color = '#fff', size = 12, bold = false, layer = 7) => {
    const p = view.project(p3);
    if (!p) return;
    drawables.push({ layer, z: p.z - 0.05, draw() {
      ctx.font = `${bold ? '600 ' : ''}${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      ctx.fillText(str, p.x + 1, p.y + 1);
      ctx.fillStyle = color; ctx.fillText(str, p.x, p.y);
    }});
  };
  const disc = (p3, r, fill, alpha = 1, layer = 6) => {
    const p = view.project(p3);
    if (!p) return;
    drawables.push({ layer, z: p.z - 0.02, draw() {
      ctx.globalAlpha = alpha; ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, 2 * Math.PI); ctx.fillStyle = fill; ctx.fill();
      ctx.globalAlpha = 1;
    }});
  };

  // Ground
  const spread = Math.max(7, state.dials.length * 2.6);
  poly([[-spread, -5, 0], [spread, -5, 0], [spread, 6, 0], [-spread, 6, 0]],
    mix('#23261f', '#8a9a6b', day), null, 1, 0);
  for (let gx = -Math.floor(spread); gx <= spread; gx += 2)
    line([[gx, -5, 0.01], [gx, 6, 0.01]], 'rgba(255,255,255,.10)', 1, 1, null, 0);
  for (let gy = -4; gy <= 6; gy += 2)
    line([[-spread, gy, 0.01], [spread, gy, 0.01]], 'rgba(255,255,255,.10)', 1, 1, null, 0);

  evals.forEach((ev, i) => drawDial(ev, i, { poly, line, text, disc }, day));
  // Layered painter's algorithm: a single depth sort lets the huge
  // ground polygon (or a pedestal face) paint over a dial plate.
  drawables.sort((a, b) => a.layer - b.layer || b.z - a.z).forEach(d => d.draw());
}
const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
function mix(c1, c2, t) {
  const p = c => [1, 3, 5].map(i => parseInt(c.substr(i, 2), 16));
  const a = p(c1), b = p(c2);
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`;
}

function dialOrigin(dial, index) {
  const x = (index - (state.dials.length - 1) / 2) * 4.7;
  const z = dial.type === 1 ? 1.55 : dial.type === 2 ? 0.95 : dial.type === 4 ? 0.85 : 0.58;
  return [x, 0, z];
}

function drawDial(ev, index, R, day) {
  const { dial, a, b } = ev;
  const O = dialOrigin(dial, index);
  const color = PALETTE[index % PALETTE.length];
  const isSel = dial.id === state.selectedId;
  const at = (p) => add(O, p);                       // dial-local ENU -> world
  const onFace = (du, dv, lift = 0) =>               // dial coordinates -> world
    add(O, add(add(mul(a.u, du), mul(a.v, dv)), mul(a.normal, lift)));

  // Compass rose on the ground
  if (state.show.compass) {
    const C = [O[0], O[1], 0.02], r = 2.15;
    const ring = [];
    for (let k = 0; k <= 48; k++) {
      const t = k / 48 * 2 * Math.PI;
      ring.push([C[0] + r * Math.sin(t), C[1] + r * Math.cos(t), 0.02]);
    }
    R.line(ring, 'rgba(255,255,255,.35)', 1, 1, null, 1);
    const dirs = [['N', 0, 1, '#e85d4f'], ['E', 1, 0, '#fff'], ['S', 0, -1, '#fff'], ['W', -1, 0, '#fff']];
    for (const [label, dx, dy, c] of dirs) {
      R.line([[C[0] + dx * (r - 0.25), C[1] + dy * (r - 0.25), 0.02],
              [C[0] + dx * r, C[1] + dy * r, 0.02]], c, label === 'N' ? 2.5 : 1.2, 1, null, 1);
      if (state.show.labels)
        R.text([C[0] + dx * (r + 0.32), C[1] + dy * (r + 0.32), 0.05], label, c, 13, label === 'N');
    }
    if (Math.abs(effMagnetic(dial)) > 0.05) {
      const t = effMagnetic(dial) * Math.PI / 180; // magnetic north, east of true north
      R.line([C, [C[0] + r * Math.sin(t), C[1] + r * Math.cos(t), 0.03]], '#4fc3d9', 1.6, 0.9, [5, 4], 1);
      if (state.show.labels)
        R.text([C[0] + (r + 0.35) * Math.sin(t), C[1] + (r + 0.35) * Math.cos(t), 0.05], 'mag N', '#4fc3d9', 11);
    }
  }

  // Pedestal / wall
  if (dial.type === 1) {
    const wall = [[-1.95, -1.55], [1.95, -1.55], [1.95, 1.55], [-1.95, 1.55]]
      .map(([du, dv]) => onFace(du, dv, -0.16));
    R.poly(wall, mix('#3a2f2c', '#9a7a68', day), 'rgba(0,0,0,.35)', 1, 2);
  } else {
    const hw = 0.62, top = O[2] - 0.07;
    const corners = [[-hw, -hw], [hw, -hw], [hw, hw], [-hw, hw]];
    for (let k = 0; k < 4; k++) {
      const [x1, y1] = corners[k], [x2, y2] = corners[(k + 1) % 4];
      R.poly([[O[0] + x1, y1, 0], [O[0] + x2, y2, 0], [O[0] + x2, y2, top], [O[0] + x1, y1, top]],
        mix('#2c2c30', '#8d8578', day), 'rgba(0,0,0,.3)', 1, 2);
    }
  }

  // Dial plate
  const facing = dot(a.normal, sub(view.eye, O)) > 0;
  const plateFill = facing ? mix('#4a4238', '#e6d7b8', day) : mix('#33302c', '#a99c84', day);
  let platePts;
  if (dial.type === 1) {
    platePts = [[-1.65, -1.25], [1.65, -1.25], [1.65, 1.25], [-1.65, 1.25]].map(([du, dv]) => onFace(du, dv));
  } else {
    platePts = [];
    for (let k = 0; k < 56; k++) {
      const t = k / 56 * 2 * Math.PI;
      platePts.push(onFace(1.65 * Math.cos(t), 1.65 * Math.sin(t)));
    }
  }
  R.poly(platePts, plateFill, isSel ? color : 'rgba(60,45,25,.8)');
  if (isSel) R.line([...platePts, platePts[0]], color, 2, 0.85);

  // Analemmatic ellipse + date scale
  if (dial.type === 3) {
    const ellipse = [];
    for (let k = 0; k <= 64; k++) {
      const t = k / 64 * 2 * Math.PI;
      ellipse.push(onFace(1.5 * Math.cos(t),
        1.5 * Math.sin(dial.lat * Math.PI / 180) * Math.sin(t), 0.012));
    }
    R.line(ellipse, 'rgba(70,52,30,.8)', 1.4);
    R.line([onFace(0, -1.1, 0.012), onFace(0, 1.1, 0.012)], '#7a5a1e', 1.2);
  }
  // Hour lines + numerals (painted; from the Rust frame)
  for (const hl of a.hours) {
    if (dial.type === 3) {
      // du/dv are the hour point itself
      R.disc(onFace(hl.du, hl.dv, 0.02), 3.2, '#46341e');
      if (state.show.numerals && facing)
        R.text(onFace(hl.du * 1.14, hl.dv * 1.14, 0.03), String(hl.hour), '#4a3820', 11, hl.hour === 12);
      continue;
    }
    if (!hl.valid) continue;
    let rEnd = 1.52;
    if (dial.type === 1)
      rEnd = Math.min(1.58 / Math.max(Math.abs(hl.du), 1e-6), 1.18 / Math.max(Math.abs(hl.dv), 1e-6));
    const noon = hl.hour === 12;
    R.line([onFace(hl.du * 0.16, hl.dv * 0.16, 0.012), onFace(hl.du * rEnd, hl.dv * rEnd, 0.012)],
      noon ? '#8a3b2e' : 'rgba(70,52,30,.75)', noon ? 2 : 1.1);
    if (state.show.numerals && facing)
      R.text(onFace(hl.du * (rEnd - 0.17), hl.dv * (rEnd - 0.17), 0.03),
        String(hl.hour), '#4a3820', 11, noon);
  }

  // Sun-path arc for date A
  if (state.show.sunpath) {
    const pts = [];
    for (let m = 0; m <= 1440; m += 20) {
      const e = evaluate(dial, state.dateA, m);
      if (e.alt > -1) pts.push(at(mul(e.sun, 3.2)));
      else if (pts.length > 1) { R.line(pts.splice(0), 'rgba(232,163,61,.45)', 1.4, 1, null, 1); }
      else pts.length = 0;
    }
    if (pts.length > 1) R.line(pts, 'rgba(232,163,61,.45)', 1.4, 1, null, 1);
  }

  // Analemma: nodus shadow at this clock time, every day of date A's year
  if (state.show.analemma && isSel) {
    const year = Number(state.dateA.slice(0, 4));
    const pts = [];
    for (let dayOfYear = 0; dayOfYear < 365; dayOfYear += 3) {
      const d = new Date(Date.UTC(year, 0, 1 + dayOfYear));
      const ds = d.toISOString().slice(0, 10);
      const e = evaluate(dial, ds, state.clockMin);
      if (e.shadowValid && e.shadowLen < 2.4) pts.push(at(add(e.tipShadow, mul(e.normal, 0.02))));
    }
    if (pts.length > 2) {
      R.line([...pts, pts[0]], 'rgba(180,140,232,.85)', 1.6);
      pts.forEach((p, i) => { if (i % 10 === 0) R.disc(p, 2.2, 'rgba(180,140,232,.9)'); });
      if (state.show.labels) R.text(pts[0], 'analemma', '#cdb0f2', 11);
    }
  }

  // Clock-time figure-8 curves (selected dial)
  if (state.show.clockcurves && isSel) {
    for (const curve of clockCurves(dial)) {
      const pts = curve.pts.filter(([du, dv]) => Math.abs(du) < 1.7 && Math.abs(dv) < 1.7)
        .map(([du, dv]) => onFace(du, dv, 0.02));
      if (pts.length > 4) R.line(pts, 'rgba(20,143,119,.85)', 1.4);
      const labelPt = curve.pts.reduce((best, p) =>
        Math.abs(p[2] - 80) < Math.abs(best[2] - 80) ? p : best, curve.pts[0] || [9, 9, 0]);
      if (Math.abs(labelPt[0]) < 1.6 && Math.abs(labelPt[1]) < 1.6)
        R.text(onFace(labelPt[0], labelPt[1], 0.04), String(curve.hour), '#148f77', 11, true);
    }
  }

  if (state.show.exotic && isSel) {
    for (const curve of exoticCurves(dial)) {
      const pts = curve.pts.filter(([du, dv]) => Math.abs(du) < 1.7 && Math.abs(dv) < 1.7)
        .map(([du, dv]) => onFace(du, dv, 0.018));
      if (pts.length > 4) R.line(pts, curve.color, 1.1, 0.75);
      const lp = curve.pts.reduce((best, p) =>
        Math.abs(p[2]) < Math.abs(best[2]) ? p : best, curve.pts[0] || [9, 9, 0]);
      if (Math.abs(lp[0]) < 1.6 && Math.abs(lp[1]) < 1.6)
        R.text(onFace(lp[0], lp[1], 0.035), curve.label, curve.color, 9, true);
    }
  }

  // Shadows: B ghost first (under), then A
  const drawShadow = (e, fill, edge, alpha) => {
    if (!e.shadowValid) return;
    if (dial.type === 3) {
      const lift = mul(e.normal, 0.025);
      R.line([at(add(e.basePt, lift)), at(add(e.tipShadow, lift))], edge, 3, alpha);
      R.disc(at(add(e.tipShadow, lift)), 3.5, edge, alpha);
      return;
    }
    const cap = p => len(p) > 3.1 ? mul(p, 3.1 / len(p)) : p;
    const lift = mul(e.normal, 0.025);
    R.poly([at(lift), at(add(cap(e.baseShadow), lift)), at(add(cap(e.tipShadow), lift))],
      fill, edge, alpha, 4.5);
    R.line([at(lift), at(add(cap(e.tipShadow), lift))], edge, 2, Math.min(1, alpha + 0.25), null, 4.6);
    R.disc(at(add(cap(e.tipShadow), lift)), 3.5, edge, Math.min(1, alpha + 0.3));
  };
  if (b) drawShadow(b, 'rgba(79,195,217,.45)', '#4fc3d9', 0.75);
  drawShadow(a, 'rgba(15,15,25,.55)', 'rgba(20,16,10,.9)', 0.9);

  // Gnomon triangle + style edge + nodus (a person on the analemmatic dial)
  if (dial.type === 3) {
    R.line([at(a.basePt), at(a.tip)], '#7a5a1e', 4, 1, null, 5);
    R.disc(at(add(a.tip, [0, 0, 0.09])), 5, '#d9a84e');
    if (state.show.labels) R.text(at(add(a.basePt, [0, -0.35, 0.02])), 'stand here (date scale)', '#7a5a1e', 10);
  } else
  R.poly([at([0, 0, 0]), at(a.basePt), at(a.tip)], mix('#6b5322', '#d9a84e', day), '#7a5a1e', 0.96, facing ? 5 : 2.5);
  R.line([at([0, 0, 0]), at(a.tip)], '#f2c66d', 2.6, 1, null, facing ? 5.1 : 2.5);
  R.disc(at(a.tip), 3.5, '#ffe1a0');
  // True polar axis for comparison when the style is misaligned
  const misalign = Math.acos(Math.min(1, Math.abs(dot(norm(a.style), norm(a.polarAxis))))) * 180 / Math.PI;
  if (misalign > 0.6)
    R.line([at([0, 0, 0]), at(mul(a.polarAxis, len(a.tip) || 1))], 'rgba(232,93,79,.8)', 1.4, 0.9, [4, 4]);

  // Sun marker + ray to the nodus
  if (a.above) {
    const sunPos = at(mul(a.sun, 3.2));
    R.disc(sunPos, 11, 'rgba(255,214,110,.35)');
    R.disc(sunPos, 6.5, '#ffd66e');
    if (a.shadowValid)
      R.line([sunPos, at(a.tip), at(a.tipShadow)], 'rgba(255,214,110,.4)', 1, 0.8, [3, 5]);
    if (state.show.labels) R.text(add(sunPos, [0, 0, 0.34]), '☀ A', '#ffd66e', 12, true);
  }
  if (b && b.above) {
    const sunPos = at(mul(b.sun, 3.2));
    R.disc(sunPos, 5, 'rgba(140,220,240,.75)');
    if (state.show.labels) R.text(add(sunPos, [0, 0, 0.3]), '☀ B', '#9fdcf0', 11);
  }
  // Eclipse crescent: dark Moon disc crossing the Sun
  if (a.moon && a.moon.eclipseObsc > 0.02 && a.above) {
    const sunPos = at(mul(a.sun, 3.2));
    const moonPos = at(mul(a.moon.vec, 3.2));
    R.disc(moonPos, 6.2, '#10141c');
    if (state.show.labels)
      R.text(add(sunPos, [0, 0, 0.55]),
        `eclipse ${(a.moon.eclipseObsc * 100).toFixed(0)}%`, '#ffd9a0', 12, true);
  }
  // Moon + moonlight shadow
  if (state.show.moon && a.moon && a.moon.alt > 0 && a.moon.eclipseObsc <= 0.02) {
    const moonPos = at(mul(a.moon.vec, 3.2));
    R.disc(moonPos, 6, '#dfe8f2');
    R.disc(add(moonPos, [0.05, 0, 0.02]), 5.2, 'rgba(16,24,40,.55)');
    if (state.show.labels) R.text(add(moonPos, [0, 0, 0.32]), '☾', '#dfe8f2', 13);
    const denom = dot(a.moon.vec, a.normal);
    if (a.moon.illum > 0.25 && denom > 0.05) {
      const t = dot(a.tip, a.normal) / denom;
      const moonShadow = sub(a.tip, mul(a.moon.vec, t));
      if (len(moonShadow) < 2.2) {
        R.line([at(a.basePt), at(moonShadow)], 'rgba(190,210,240,.8)', 2.5, 0.8);
        R.disc(at(moonShadow), 3, '#cfe0f4');
      }
    }
  }

  if (state.show.labels) {
    R.text([O[0], O[1] - 2.75, 0.06],
      `${dial.name}  ${fmtLatLon(dial)}`, isSel ? '#ffd9a0' : '#eee', 13, isSel);
    if (!a.shadowValid)
      R.text(add(O, [0, 0, 2.05]),
        a.polar === -1 ? 'polar night' : !a.above ? 'night — no shadow' : 'Sun behind the face',
        '#ffb59a', 12, true);
  }
}
function fmtLatLon(d) {
  const la = `${Math.abs(d.lat).toFixed(1)}°${d.lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(d.lon).toFixed(1)}°${d.lon >= 0 ? 'E' : 'W'}`;
  return `${la} ${lo}`;
}


/* ---------------- WebGL renderer with penumbra ----------------
 * Real 3D: lambert-shaded meshes, depth buffer, and — the point — the dial
 * plate's fragment shader casts the gnomon's shadow by sampling 13 points
 * across the Sun's disc (angular radius 0.266 deg x the penumbra slider).
 * Each sample is a ray/triangle test against the gnomon; the average is the
 * visibility, so shadow edges soften exactly as a finite Sun makes them.
 * Date B gets the same treatment as a cyan ghost. Labels/numerals are drawn
 * on the transparent 2D overlay canvas. Falls back to render2D if WebGL is
 * unavailable. */
let gl = null, glPrograms = null, glFailed = false;

function glReady() {
  if (gl) return true;
  if (glFailed) return false;
  try {
    gl = glCanvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true }) ||
         glCanvas.getContext('experimental-webgl');
    if (!gl) throw new Error('no WebGL');
    glPrograms = { mesh: makeProgram(MESH_VS, MESH_FS), line: makeProgram(LINE_VS, LINE_FS) };
    return true;
  } catch (err) {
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
function makeProgram(vs, fs) {
  const prog = gl.createProgram();
  gl.attachShader(prog, makeShader(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, makeShader(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(prog));
  const locs = {};
  for (const name of ['aPos', 'aNormal', 'aColor', 'aPlate', 'aEmissive', 'aSize'])
    locs[name] = gl.getAttribLocation(prog, name);
  const unis = {};
  for (const name of ['uMVP', 'uSunDir', 'uAmbient', 'uIsPlate', 'uGnomon0', 'uGnomon1',
                      'uGnomon2', 'uPlateNormal', 'uSunA', 'uSunB', 'uShadowA', 'uShadowB',
                      'uPenumbra', 'uEclipse'])
    unis[name] = gl.getUniformLocation(prog, name);
  return { prog, locs, unis };
}

const MESH_VS = `
attribute vec3 aPos; attribute vec3 aNormal; attribute vec3 aColor;
attribute float aPlate; attribute float aEmissive;
uniform mat4 uMVP;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor;
varying float vPlate; varying float vEmissive;
void main() {
  vWorld = aPos; vNormal = aNormal; vColor = aColor;
  vPlate = aPlate; vEmissive = aEmissive;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
const MESH_FS = `
precision highp float;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor;
varying float vPlate; varying float vEmissive;
uniform vec3 uSunDir; uniform float uAmbient;
uniform float uIsPlate;
uniform vec3 uGnomon0; uniform vec3 uGnomon1; uniform vec3 uGnomon2;
uniform vec3 uPlateNormal;
uniform vec3 uSunA; uniform vec3 uSunB;
uniform float uShadowA; uniform float uShadowB;
uniform float uPenumbra;
uniform float uEclipse; // obscuration 0..1: shadow contrast fades

// One ray/triangle test (Moller-Trumbore). Ray toward the Sun from a point
// on the plate; a hit means the gnomon blocks that part of the Sun's disc.
bool hitsGnomon(vec3 origin, vec3 dir) {
  vec3 e1 = uGnomon1 - uGnomon0;
  vec3 e2 = uGnomon2 - uGnomon0;
  vec3 p = cross(dir, e2);
  float det = dot(e1, p);
  if (abs(det) < 1e-9) return false;
  float inv = 1.0 / det;
  vec3 t = origin - uGnomon0;
  float u = dot(t, p) * inv;
  if (u < -0.001 || u > 1.001) return false;
  vec3 q = cross(t, e1);
  float v = dot(dir, q) * inv;
  if (v < -0.001 || u + v > 1.001) return false;
  float dist = dot(e2, q) * inv;
  return dist > 0.001;
}
vec2 discOffset(int i) {
  // 13 samples over the solar disc: centre, inner ring, outer ring.
  if (i == 0) return vec2(0.0, 0.0);
  if (i == 1) return vec2(0.55, 0.0);
  if (i == 2) return vec2(0.275, 0.476);
  if (i == 3) return vec2(-0.275, 0.476);
  if (i == 4) return vec2(-0.55, 0.0);
  if (i == 5) return vec2(-0.275, -0.476);
  if (i == 6) return vec2(0.275, -0.476);
  if (i == 7) return vec2(1.0, 0.0);
  if (i == 8) return vec2(0.5, 0.866);
  if (i == 9) return vec2(-0.5, 0.866);
  if (i == 10) return vec2(-1.0, 0.0);
  if (i == 11) return vec2(-0.5, -0.866);
  return vec2(0.5, -0.866);
}
float visibility(vec3 sunDir) {
  vec3 origin = vWorld + uPlateNormal * 0.002;
  vec3 helper = abs(sunDir.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(sunDir, helper));
  vec3 t2 = cross(sunDir, t1);
  float angRad = 0.00465 * uPenumbra; // Sun angular radius, radians
  float blocked = 0.0;
  for (int i = 0; i < 13; i++) {
    vec2 o = discOffset(i);
    vec3 dir = normalize(sunDir + (t1 * o.x + t2 * o.y) * angRad);
    if (hitsGnomon(origin, dir)) blocked += 1.0;
  }
  return 1.0 - blocked / 13.0;
}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float diffuse = max(dot(n, normalize(uSunDir)), 0.0);
  vec3 col = vColor * (uAmbient + (1.0 - uAmbient) * diffuse);
  col = mix(col, vColor, vEmissive);
  if (uIsPlate > 0.5 && vPlate > 0.5) {
    if (uShadowB > 0.5) {
      float visB = visibility(uSunB);
      col = mix(col, vec3(0.25, 0.65, 0.75), (1.0 - visB) * 0.5);
    }
    if (uShadowA > 0.5) {
      float visA = visibility(uSunA);
      col *= mix(mix(0.32, 0.92, uEclipse), 1.0, visA);
    }
  }
  gl_FragColor = vec4(col, 1.0);
}`;
const LINE_VS = `
attribute vec3 aPos; attribute vec4 aColor; attribute float aSize;
uniform mat4 uMVP;
varying vec4 vColor;
void main() {
  vColor = aColor;
  gl_Position = uMVP * vec4(aPos, 1.0);
  gl_PointSize = aSize * 14.0 / max(gl_Position.w, 0.1);
}`;
const LINE_FS = `
precision highp float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`;

const hexRgb = hex => [1, 3, 5].map(i => parseInt(hex.substr(i, 2), 16) / 255);
function mixRgb(c1, c2, t) {
  const a = hexRgb(c1), b = hexRgb(c2);
  return a.map((v, i) => v + (b[i] - v) * t);
}
function rgbaOf(css, alpha = 1) {
  if (css.startsWith('#')) return [...hexRgb(css), alpha];
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const p = m[1].split(',').map(Number);
    return [p[0] / 255, p[1] / 255, p[2] / 255, (p[3] === undefined ? 1 : p[3]) * alpha];
  }
  return [1, 1, 1, alpha];
}

function mvpMatrix(w, h) {
  // Same camera as buildView(), expressed as matrices.
  const { yaw, pitch, dist } = state.cam;
  const yr = yaw * Math.PI / 180, pr = pitch * Math.PI / 180;
  const target = [0, 0, 0.7];
  const eye = add(target, [Math.sin(yr) * Math.cos(pr), -Math.cos(yr) * Math.cos(pr),
                           Math.sin(pr)].map(x => x * dist));
  const fwd = norm(sub(target, eye));
  let right = cross(fwd, [0, 0, 1]);
  if (len(right) < 1e-6) right = [1, 0, 0];
  right = norm(right);
  const up = cross(right, fwd);
  const focal = Math.min(w, h * 1.5) * 1.05;
  const f = 2 * focal / h;             // proj[1][1]
  const aspect = w / h, near = 0.1, far = 120;
  const proj = new Float32Array(16);
  proj[0] = f / aspect; proj[5] = f;
  proj[10] = (far + near) / (near - far); proj[11] = -1;
  proj[14] = 2 * far * near / (near - far);
  const viewM = new Float32Array(16);
  const rows = [right, up, mul(fwd, -1)];
  for (let r = 0; r < 3; r++) {
    viewM[r] = rows[r][0]; viewM[4 + r] = rows[r][1]; viewM[8 + r] = rows[r][2];
    viewM[12 + r] = -dot(rows[r], eye);
  }
  viewM[15] = 1;
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += proj[k * 4 + r] * viewM[c * 4 + k];
    out[c * 4 + r] = sum;
  }
  return { mvp: out, eye };
}

function renderGL(evals, selEval) {
  glCanvas.style.display = '';
  canvas.style.display = '';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = glCanvas.clientWidth, h = glCanvas.clientHeight;
  for (const c of [glCanvas, canvas]) {
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  }
  view = buildView(w, h);
  const { mvp, eye } = mvpMatrix(w, h);
  const day = Math.max(0, Math.min(1, (selEval.a.alt + 6) / 30));
  const ambient = 0.32 + 0.3 * day;

  gl.viewport(0, 0, glCanvas.width, glCanvas.height);
  const sky = mixRgb('#0a1020', '#7fb2d9', day * (1 - 0.75 * (selEval.a.moon?.eclipseObsc || 0)));
  gl.clearColor(sky[0], sky[1], sky[2], 1);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Geometry accumulators
  const mesh = { pos: [], norm: [], col: [], plate: [], emis: [] };
  const lines = { pos: [], col: [] };
  const points = { pos: [], col: [], size: [] };
  const plates = []; // per-dial plate meshes, drawn with shadow uniforms
  const texts = [];

  const tri = (M, a, b, c, color, normal = null, plate = 0, emis = 0) => {
    const n = normal || norm(cross(sub(b, a), sub(c, a)));
    for (const p of [a, b, c]) {
      M.pos.push(...p); M.norm.push(...n); M.col.push(...color);
      M.plate.push(plate); M.emis.push(emis);
    }
  };
  const quad = (M, a, b, c, d, color, normal = null, plate = 0, emis = 0) => {
    tri(M, a, b, c, color, normal, plate, emis);
    tri(M, a, c, d, color, normal, plate, emis);
  };
  const box = (M, origin, ex, ey, ez, color) => {
    const p = (i, j, k) => add(origin, add(add(mul(ex, i), mul(ey, j)), mul(ez, k)));
    quad(M, p(0,0,1), p(1,0,1), p(1,1,1), p(0,1,1), color, norm(ez));
    quad(M, p(1,0,0), p(0,0,0), p(0,1,0), p(1,1,0), color, mul(norm(ez), -1));
    quad(M, p(1,0,1), p(1,0,0), p(1,1,0), p(1,1,1), color, norm(ex));
    quad(M, p(0,0,0), p(0,0,1), p(0,1,1), p(0,1,0), color, mul(norm(ex), -1));
    quad(M, p(0,1,1), p(1,1,1), p(1,1,0), p(0,1,0), color, norm(ey));
    quad(M, p(0,0,0), p(1,0,0), p(1,0,1), p(0,0,1), color, mul(norm(ey), -1));
  };
  const seg = (a, b, colorCss, alpha = 1) => {
    const c = rgbaOf(colorCss, alpha);
    lines.pos.push(...a, ...b); lines.col.push(...c, ...c);
  };
  const polyline = (pts, colorCss, alpha = 1) => {
    for (let i = 0; i + 1 < pts.length; i++) seg(pts[i], pts[i + 1], colorCss, alpha);
  };
  const point = (p, colorCss, size, alpha = 1) => {
    points.pos.push(...p); points.col.push(...rgbaOf(colorCss, alpha)); points.size.push(size);
  };
  const text = (p3, str, color = '#fff', size = 12, bold = false) =>
    texts.push({ p3, str, color, size, bold });

  // Ground + grid
  const spread = Math.max(7, state.dials.length * 2.6);
  quad(mesh, [-spread, -5, 0], [spread, -5, 0], [spread, 6, 0], [-spread, 6, 0],
       mixRgb('#23261f', '#8a9a6b', day), [0, 0, 1]);
  for (let gx = -Math.floor(spread); gx <= spread; gx += 2)
    seg([gx, -5, 0.01], [gx, 6, 0.01], '#ffffff', 0.10);
  for (let gy = -4; gy <= 6; gy += 2)
    seg([-spread, gy, 0.01], [spread, gy, 0.01], '#ffffff', 0.10);

  evals.forEach((ev, index) => {
    const { dial, a, b } = ev;
    const O = dialOrigin(dial, index);
    const color = PALETTE[index % PALETTE.length];
    const isSel = dial.id === state.selectedId;
    const at = p => add(O, p);
    const onFace = (du, dv, lift = 0) =>
      add(O, add(add(mul(a.u, du), mul(a.v, dv)), mul(a.normal, lift)));
    const facing = dot(a.normal, sub(eye, O)) > 0;

    if (state.show.compass) {
      const C = [O[0], O[1], 0.02], r = 2.15, ring = [];
      for (let k = 0; k <= 48; k++) {
        const t = k / 48 * 2 * Math.PI;
        ring.push([C[0] + r * Math.sin(t), C[1] + r * Math.cos(t), 0.02]);
      }
      polyline(ring, '#ffffff', 0.35);
      for (const [label, dx, dy, c] of [['N',0,1,'#e85d4f'],['E',1,0,'#ffffff'],
                                        ['S',0,-1,'#ffffff'],['W',-1,0,'#ffffff']]) {
        seg([C[0] + dx * (r - 0.25), C[1] + dy * (r - 0.25), 0.02],
            [C[0] + dx * r, C[1] + dy * r, 0.02], c, 0.9);
        if (state.show.labels)
          text([C[0] + dx * (r + 0.32), C[1] + dy * (r + 0.32), 0.05], label, c, 13, label === 'N');
      }
      if (Math.abs(effMagnetic(dial)) > 0.05) {
        const t = effMagnetic(dial) * Math.PI / 180;
        seg(C, [C[0] + r * Math.sin(t), C[1] + r * Math.cos(t), 0.03], '#4fc3d9', 0.9);
        if (state.show.labels)
          text([C[0] + (r + 0.35) * Math.sin(t), C[1] + (r + 0.35) * Math.cos(t), 0.05],
               'mag N', '#4fc3d9', 11);
      }
    }

    // Pedestal / wall
    if (dial.type === 1) {
      box(mesh, onFace(-1.95, -1.55, -0.32), mul(a.u, 3.9), mul(a.v, 3.1),
          mul(a.normal, 0.16), mixRgb('#3a2f2c', '#9a7a68', day));
    } else {
      const hw = 0.62;
      box(mesh, [O[0] - hw, -hw, 0], [2 * hw, 0, 0], [0, 2 * hw, 0],
          [0, 0, O[2] - 0.07], mixRgb('#2c2c30', '#8d8578', day));
    }

    // Plate (own mesh: fragment shader casts the penumbra shadow on it)
    const plateMesh = { pos: [], norm: [], col: [], plate: [], emis: [] };
    const plateCol = mixRgb('#4a4238', '#e6d7b8', day);
    let rim = [];
    if (dial.type === 1) {
      const corners = [[-1.65,-1.25],[1.65,-1.25],[1.65,1.25],[-1.65,1.25]];
      rim = corners.map(([du, dv]) => onFace(du, dv));
      quad(plateMesh, rim[0], rim[1], rim[2], rim[3], plateCol, a.normal, 1);
    } else {
      const ringPts = [];
      for (let k = 0; k < 56; k++) {
        const t = k / 56 * 2 * Math.PI;
        ringPts.push(onFace(1.65 * Math.cos(t), 1.65 * Math.sin(t)));
      }
      rim = ringPts;
      for (let k = 0; k < 56; k++)
        tri(plateMesh, O, ringPts[k], ringPts[(k + 1) % 56], plateCol, a.normal, 1);
    }
    plates.push({ mesh: plateMesh, ev, O });
    polyline([...rim, rim[0]], isSel ? color : '#3c2d19', isSel ? 0.95 : 0.7);

    if (dial.type === 3) {
      const ellipse = [];
      for (let k = 0; k <= 64; k++) {
        const t = k / 64 * 2 * Math.PI;
        ellipse.push(onFace(1.5 * Math.cos(t),
          1.5 * Math.sin(dial.lat * Math.PI / 180) * Math.sin(t), 0.012));
      }
      polyline(ellipse, '#46341e', 0.85);
      seg(onFace(0, -1.1, 0.012), onFace(0, 1.1, 0.012), '#7a5a1e', 0.9);
    }
    // Hour lines + numerals
    for (const hl of a.hours) {
      if (dial.type === 3) {
        point(onFace(hl.du, hl.dv, 0.02), '#46341e', 5);
        if (state.show.numerals && facing)
          text(onFace(hl.du * 1.14, hl.dv * 1.14, 0.03), String(hl.hour), '#4a3820', 11, hl.hour === 12);
        continue;
      }
      if (!hl.valid) continue;
      let rEnd = 1.52;
      if (dial.type === 1)
        rEnd = Math.min(1.58 / Math.max(Math.abs(hl.du), 1e-6),
                        1.18 / Math.max(Math.abs(hl.dv), 1e-6));
      seg(onFace(hl.du * 0.16, hl.dv * 0.16, 0.012),
          onFace(hl.du * rEnd, hl.dv * rEnd, 0.012),
          hl.hour === 12 ? '#8a3b2e' : '#46341e', 0.8);
      if (state.show.numerals && facing)
        text(onFace(hl.du * (rEnd - 0.17), hl.dv * (rEnd - 0.17), 0.03),
             String(hl.hour), '#4a3820', 11, hl.hour === 12);
    }

    if (state.show.sunpath) {
      let pts = [];
      for (let m = 0; m <= 1440; m += 20) {
        const e = evaluate(dial, state.dateA, m);
        if (e.alt > -1) pts.push(at(mul(e.sun, 3.2)));
        else { if (pts.length > 1) polyline(pts, '#e8a33d', 0.45); pts = []; }
      }
      if (pts.length > 1) polyline(pts, '#e8a33d', 0.45);
    }

    if (state.show.analemma && isSel) {
      const year = Number(state.dateA.slice(0, 4)), pts = [];
      for (let doy = 0; doy < 365; doy += 3) {
        const ds = new Date(Date.UTC(year, 0, 1 + doy)).toISOString().slice(0, 10);
        const e = evaluate(dial, ds, state.clockMin);
        if (e.shadowValid && e.shadowLen < 2.4)
          pts.push(at(add(e.tipShadow, mul(e.normal, 0.02))));
      }
      if (pts.length > 2) {
        polyline([...pts, pts[0]], '#b48ce8', 0.85);
        pts.forEach((p, i) => { if (i % 10 === 0) point(p, '#b48ce8', 3, 0.9); });
        if (state.show.labels) text(pts[0], 'analemma', '#cdb0f2', 11);
      }
    }

    if (state.show.clockcurves && isSel) {
      for (const curve of clockCurves(dial)) {
        const pts = curve.pts.filter(([du, dv]) => Math.abs(du) < 1.7 && Math.abs(dv) < 1.7)
          .map(([du, dv]) => onFace(du, dv, 0.02));
        if (pts.length > 4) polyline(pts, '#148f77', 0.85);
        const labelPt = curve.pts.reduce((best, p) =>
          Math.abs(p[2] - 80) < Math.abs(best[2] - 80) ? p : best, curve.pts[0] || [9, 9, 0]);
        if (Math.abs(labelPt[0]) < 1.6 && Math.abs(labelPt[1]) < 1.6)
          text(onFace(labelPt[0], labelPt[1], 0.04), String(curve.hour), '#148f77', 11, true);
      }
    }

    if (state.show.exotic && isSel) {
      for (const curve of exoticCurves(dial)) {
        const pts = curve.pts.filter(([du, dv]) => Math.abs(du) < 1.7 && Math.abs(dv) < 1.7)
          .map(([du, dv]) => onFace(du, dv, 0.018));
        if (pts.length > 4) polyline(pts, curve.color, 0.75);
        const lp = curve.pts.reduce((best, p) =>
          Math.abs(p[2]) < Math.abs(best[2]) ? p : best, curve.pts[0] || [9, 9, 0]);
        if (Math.abs(lp[0]) < 1.6 && Math.abs(lp[1]) < 1.6)
          text(onFace(lp[0], lp[1], 0.035), curve.label, curve.color, 9, true);
      }
    }

    // Shadow tip markers (the shadow itself is shaded on the plate)
    const tipMark = (e, c) => {
      if (!e.shadowValid) return;
      const cap = p => len(p) > 3.1 ? mul(p, 3.1 / len(p)) : p;
      const lift = mul(e.normal, 0.03);
      seg(at(add(dial.type === 3 ? e.basePt : [0, 0, 0], lift)), at(add(cap(e.tipShadow), lift)), c, 0.45);
      point(at(add(cap(e.tipShadow), lift)), c, 5, 0.95);
    };
    if (b) tipMark(b, '#4fc3d9');
    tipMark(a, '#14100a');

    // Gnomon (both faces via disabled culling) + style edge + nodus
    if (dial.type === 3) {
      tri(mesh, at(a.basePt), at(add(a.basePt, mul(a.u, 0.07))), at(a.tip),
          mixRgb('#6b5322', '#d9a84e', day));
      point(at(add(a.tip, [0, 0, 0.09])), '#d9a84e', 9);
      if (state.show.labels)
        text(at(add(a.basePt, [0, -0.35, 0.02])), 'stand here (date scale)', '#7a5a1e', 10);
    } else {
      tri(mesh, at([0, 0, 0]), at(a.basePt), at(a.tip), mixRgb('#6b5322', '#d9a84e', day));
    }
    seg(at([0, 0, 0]), at(a.tip), '#f2c66d', 0.95);
    point(at(a.tip), '#ffe1a0', 5);
    const misalign = Math.acos(Math.min(1, Math.abs(dot(norm(a.style), norm(a.polarAxis)))))
                     * 180 / Math.PI;
    if (misalign > 0.6)
      seg(at([0, 0, 0]), at(mul(a.polarAxis, len(a.tip) || 1)), '#e85d4f', 0.85);

    // Suns
    const sunBall = (e, r, colCss) => {
      const C = at(mul(e.sun, 3.2)), col = hexRgb(colCss);
      const latSeg = 8, lonSeg = 12;
      const sph = (la, lo) => add(C, [r * Math.cos(la) * Math.cos(lo),
                                      r * Math.cos(la) * Math.sin(lo), r * Math.sin(la)]);
      for (let i = 0; i < latSeg; i++) for (let j = 0; j < lonSeg; j++) {
        const la0 = -Math.PI / 2 + i * Math.PI / latSeg, la1 = la0 + Math.PI / latSeg;
        const lo0 = j * 2 * Math.PI / lonSeg, lo1 = lo0 + 2 * Math.PI / lonSeg;
        quad(mesh, sph(la0, lo0), sph(la0, lo1), sph(la1, lo1), sph(la1, lo0),
             col, norm(sub(sph((la0 + la1) / 2, (lo0 + lo1) / 2), C)), 0, 1);
      }
      return C;
    };
    if (a.above) {
      const sunPos = sunBall(a, 0.17, '#ffd66e');
      if (a.shadowValid) {
        seg(sunPos, at(a.tip), '#ffd66e', 0.35);
        seg(at(a.tip), at(a.tipShadow), '#ffd66e', 0.35);
      }
      if (state.show.labels) text(add(sunPos, [0, 0, 0.34]), '☀ A', '#ffd66e', 12, true);
    }
    if (b && b.above) {
      const sunPos = sunBall(b, 0.12, '#8cdcf0');
      if (state.show.labels) text(add(sunPos, [0, 0, 0.3]), '☀ B', '#9fdcf0', 11);
    }
    if (a.moon && a.moon.eclipseObsc > 0.02 && a.above) {
      point(at(mul(a.moon.vec, 3.2)), '#10141c', 13);
      if (state.show.labels)
        text(add(at(mul(a.sun, 3.2)), [0, 0, 0.55]),
          `eclipse ${(a.moon.eclipseObsc * 100).toFixed(0)}%`, '#ffd9a0', 12, true);
    } else if (state.show.moon && a.moon && a.moon.alt > 0) {
      point(at(mul(a.moon.vec, 3.2)), '#dfe8f2', 11);
      if (state.show.labels)
        text(add(at(mul(a.moon.vec, 3.2)), [0, 0, 0.32]), '☾', '#dfe8f2', 13);
      const denom = dot(a.moon.vec, a.normal);
      if (a.moon.illum > 0.25 && denom > 0.05) {
        const t = dot(a.tip, a.normal) / denom;
        const moonShadow = sub(a.tip, mul(a.moon.vec, t));
        if (len(moonShadow) < 2.2) {
          seg(at(a.basePt), at(moonShadow), '#bed2f0', 0.8);
          point(at(moonShadow), '#cfe0f4', 6);
        }
      }
    }

    if (state.show.labels) {
      text([O[0], O[1] - 2.75, 0.06], `${dial.name}  ${fmtLatLon(dial)}`,
           isSel ? '#ffd9a0' : '#eeeeee', 13, isSel);
      if (!a.shadowValid)
        text(add(O, [0, 0, 2.05]),
             a.polar === -1 ? 'polar night' : !a.above ? 'night — no shadow' : 'Sun behind the face',
             '#ffb59a', 12, true);
    }
  });

  // --- draw ---
  const createdBuffers = [];
  const upload = (data, itemSize) => {
    const buf = gl.createBuffer();
    createdBuffers.push(buf);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STREAM_DRAW);
    return { buf, itemSize };
  };
  const bindAttr = (loc, uploaded) => {
    if (loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, uploaded.buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, uploaded.itemSize, gl.FLOAT, false, 0, 0);
  };
  const drawMesh = (M, plateEv) => {
    for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
    const P = glPrograms.mesh;
    gl.useProgram(P.prog);
    gl.uniformMatrix4fv(P.unis.uMVP, false, mvp);
    gl.uniform3fv(P.unis.uSunDir, selEval.a.sun);
    gl.uniform1f(P.unis.uAmbient, ambient);
    gl.uniform1f(P.unis.uPenumbra, state.penumbra * (1 + 6 * (selEval.a.moon?.eclipseObsc || 0)));
    gl.uniform1f(P.unis.uEclipse, selEval.a.moon?.eclipseObsc || 0);
    if (plateEv) {
      const { ev, O } = plateEv;
      gl.uniform1f(P.unis.uIsPlate, 1);
      gl.uniform3fv(P.unis.uGnomon0, ev.dial.type === 3 ? add(O, ev.a.basePt) : O);
      gl.uniform3fv(P.unis.uGnomon1, ev.dial.type === 3
        ? add(O, add(ev.a.basePt, mul(ev.a.u, 0.07))) : add(O, ev.a.basePt));
      gl.uniform3fv(P.unis.uGnomon2, add(O, ev.a.tip));
      gl.uniform3fv(P.unis.uPlateNormal, ev.a.normal);
      gl.uniform3fv(P.unis.uSunA, ev.a.sun);
      gl.uniform3fv(P.unis.uSunB, ev.b ? ev.b.sun : ev.a.sun);
      gl.uniform1f(P.unis.uShadowA, ev.a.shadowValid ? 1 : 0);
      gl.uniform1f(P.unis.uShadowB, ev.b && ev.b.shadowValid ? 1 : 0);
      gl.uniform3fv(P.unis.uSunDir, ev.a.sun);
    } else {
      gl.uniform1f(P.unis.uIsPlate, 0);
      gl.uniform1f(P.unis.uShadowA, 0);
      gl.uniform1f(P.unis.uShadowB, 0);
    }
    bindAttr(P.locs.aPos, upload(M.pos, 3));
    bindAttr(P.locs.aNormal, upload(M.norm, 3));
    bindAttr(P.locs.aColor, upload(M.col, 3));
    bindAttr(P.locs.aPlate, upload(M.plate, 1));
    bindAttr(P.locs.aEmissive, upload(M.emis, 1));
    gl.drawArrays(gl.TRIANGLES, 0, M.pos.length / 3);
  };
  gl.disable(gl.CULL_FACE);
  drawMesh(mesh, null);
  for (const p of plates) drawMesh(p.mesh, p);

  const P = glPrograms.line;
  for (let i = 0; i < 8; i++) gl.disableVertexAttribArray(i);
  gl.useProgram(P.prog);
  gl.uniformMatrix4fv(P.unis.uMVP, false, mvp);
  bindAttr(P.locs.aPos, upload(lines.pos, 3));
  bindAttr(P.locs.aColor, upload(lines.col, 4));
  bindAttr(P.locs.aSize, upload(new Array(lines.pos.length / 3).fill(1), 1));
  gl.drawArrays(gl.LINES, 0, lines.pos.length / 3);
  bindAttr(P.locs.aPos, upload(points.pos, 3));
  bindAttr(P.locs.aColor, upload(points.col, 4));
  bindAttr(P.locs.aSize, upload(points.size, 1));
  gl.drawArrays(gl.POINTS, 0, points.pos.length / 3);
  for (const buf of createdBuffers) gl.deleteBuffer(buf);

  // Text overlay
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  for (const t of texts) {
    const p = view.project(t.p3);
    if (!p) continue;
    ctx.font = `${t.bold ? '600 ' : ''}${t.size}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.fillText(t.str, p.x + 1, p.y + 1);
    ctx.fillStyle = t.color;
    ctx.fillText(t.str, p.x, p.y);
  }
}


/* ---------------- readouts ---------------- */
const fmtClockMin = m => {
  if (!Number.isFinite(m)) return '—';
  m = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
};
const fmtHours = h => Number.isFinite(h) ? fmtClockMin(h * 60) : '—';
const fmtSigned = (x, unit, digits = 1) =>
  Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${x.toFixed(digits)}${unit}` : '—';
const fmtDur = m => Number.isFinite(m) ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, '0')}m` : '—';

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
    ? `${fmtSigned(e.shadowAngle, '°')} · len ${e.shadowLen.toFixed(2)}`
    : (e.polar === -1 ? 'polar night' : !e.above ? 'below horizon' : 'behind face');
  row('Sun altitude (apparent, refracted)', `${a.apparentAlt.toFixed(2)}°`, b && `${b.apparentAlt.toFixed(2)}°`);
  row('Sun altitude / azimuth',
    `${a.alt.toFixed(1)}° / ${a.az.toFixed(1)}°`, b && `${b.alt.toFixed(1)}° / ${b.az.toFixed(1)}°`);
  row('Declination', fmtSigned(a.decl, '°', 2), b && fmtSigned(b.decl, '°', 2));
  row('Equation of time', fmtSigned(a.eot, ' min'), b && fmtSigned(b.eot, ' min'));
  row('Apparent solar time', fmtHours(a.apparent), b && fmtHours(b.apparent));
  row('Dial reads (shadow, apparent)', fmtHours(a.indicated), b && fmtHours(b.indicated));
  const clockRead = e => Number.isFinite(e.indicated)
    ? fmtHours(e.indicated - (4 * (dial.lon - 15 * e.tz.offset) + e.eot) / 60) : '—';
  row('Dial reads (clock, corrected)', clockRead(a), b && clockRead(b));
  const err = e => Number.isFinite(e.indicated)
    ? fmtSigned((e.indicated - e.apparent) * 60, ' min', 0) : '—';
  row('Reading error vs apparent', err(a), b && err(b));
  row('Shadow angle from noon line · length', shadowTxt(a), b && shadowTxt(b));
  row('Sunrise / solar noon / sunset (clock)',
    a.polar !== 0 ? (a.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(a.sunrise)} / ${fmtClockMin(a.noon)} / ${fmtClockMin(a.sunset)}`,
    b && (b.polar !== 0 ? (b.polar > 0 ? 'polar day' : 'polar night')
      : `${fmtClockMin(b.sunrise)} / ${fmtClockMin(b.noon)} / ${fmtClockMin(b.sunset)}`));
  const exotic = e => {
    if (!e.dayLen || e.polar !== 0) return '—';
    const h0 = e.dayLen / 8;
    const italian = ((e.apparent + 12 - h0 / 15) % 24 + 24) % 24;
    const babylonian = e.apparent - 12 + h0 / 15;
    return `I ${italian.toFixed(2)} · B ${babylonian.toFixed(2)}`;
  };
  row('Italian / Babylonian hour', exotic(a), b && exotic(b));
  if (a.moon) {
    row('Moon age / illumination',
        `${a.moon.age.toFixed(1)} d · ${(a.moon.illum * 100).toFixed(0)}%`,
        b && b.moon && `${b.moon.age.toFixed(1)} d · ${(b.moon.illum * 100).toFixed(0)}%`);
    row('Moon altitude / azimuth',
        `${a.moon.alt.toFixed(1)}° / ${a.moon.az.toFixed(1)}°`,
        b && b.moon && `${b.moon.alt.toFixed(1)}° / ${b.moon.az.toFixed(1)}°`);
    row('Moon-dial reading + correction = solar time',
        `${fmtHours(a.moon.reading)} + ${a.moon.corr.toFixed(2)}h (classic ${a.moon.classic.toFixed(2)}h)`,
        b && b.moon && `${fmtHours(b.moon.reading)} + ${b.moon.corr.toFixed(2)}h`);
    if (a.moon.eclipseObsc > 0.005)
      row('☀ Eclipse obscuration',
          `${(a.moon.eclipseObsc * 100).toFixed(1)}% (magnitude ${a.moon.eclipseMag.toFixed(2)})`,
          b && b.moon && `${(b.moon.eclipseObsc * 100).toFixed(1)}%`);
  }
  row('Magnetic declination (WMM2025 / IGRF-14)',
      `${fmtSigned(effMagnetic(dial), '°', 2)}${dial.magneticAuto ? ' auto' : ' manual'}`, null);
  row('Day length', fmtDur(a.dayLen), b && fmtDur(b.dayLen));

  let diff = '';
  if (state.compare && b) {
    const parts = [];
    if (a.shadowValid && b.shadowValid) {
      parts.push(`shadow angle differs by ${Math.abs(a.shadowAngle - b.shadowAngle).toFixed(1)}°`);
      parts.push(`shadow length ${a.shadowLen.toFixed(2)} vs ${b.shadowLen.toFixed(2)}`);
    }
    parts.push(`Sun altitude differs by ${Math.abs(a.alt - b.alt).toFixed(1)}°`);
    if (Number.isFinite(a.sunrise) && Number.isFinite(b.sunrise))
      parts.push(`sunrise shifts ${fmtSigned(b.sunrise - a.sunrise, ' min', 0)}`);
    diff = `<p class="note">A → B at the same clock time: ${parts.join(' · ')}.</p>`;
  }
  const lonCorr = 4 * (dial.lon - 15 * a.tz.offset);
  document.getElementById('readout').innerHTML = `
    <h2>${dial.name} — ${fmtLatLon(dial)}, ${a.tz.abbr} (UTC${a.tz.offset >= 0 ? '+' : ''}${a.tz.offset})${state.compare && b && b.tz.offset !== a.tz.offset ? ` / date B: ${b.tz.abbr} (UTC${b.tz.offset >= 0 ? '+' : ''}${b.tz.offset})` : ''},
      clock ${fmtClockMin(state.clockMin)}</h2>
    <table><tr><th></th><th>${state.dateA} (A)</th>${state.compare ? `<th>${state.dateB} (B)</th>` : ''}</tr>
    ${rows.join('')}</table>
    ${diff}
    <p class="note">Why the dial disagrees with the clock: longitude correction
      ${fmtSigned(lonCorr, ' min', 0)} (you are ${Math.abs(dial.lon - 15 * a.tz.offset).toFixed(1)}°
      ${dial.lon >= 15 * a.tz.offset ? 'east' : 'west'} of the UTC${a.tz.offset >= 0 ? '+' : ''}${a.tz.offset}
      meridian) + equation of time ${fmtSigned(a.eot, ' min')} on date A
      = apparent solar time runs ${fmtSigned(lonCorr + a.eot, ' min', 0)} vs the clock.
      Gnomon angle ${a.gnomonAngle.toFixed(1)}° (correct for this dial: ${a.correctGnomon.toFixed(1)}°).</p>`;
}



/* ---------------- year chart ---------------- */
let chartKey = '';
function drawChart() {
  const canvasEl = $('chart');
  if (!canvasEl || !canvasEl.getContext || !wasm) return;
  const dial = selected();
  const metric = state.chartMetric || 'eot';
  const year = Number(state.dateA.slice(0, 4));
  const key = [metric, year, dial.id, dial.lat, dial.lon, dial.type, dial.azimuth,
    dial.wall, dial.tilt, effMagnetic(dial).toFixed(3), dial.gnomonLock, dial.gnomonAngle,
    dial.planeAz, dial.planeTilt, dial.zone, dial.tz,
    metric === 'error' ? Math.floor(state.clockMin / 5) : 0,
    state.dateA, state.compare ? state.dateB : ''].join('|');
  if (key === chartKey) return;
  chartKey = key;
  const g = canvasEl.getContext('2d');
  const W = canvasEl.width, H = canvasEl.height;
  const padL = 64, padR = 16, padT = 26, padB = 34;
  g.fillStyle = '#101c2b'; g.fillRect(0, 0, W, H);

  const pts = [];
  for (let doy = 0; doy < 365; doy++) {
    const date = new Date(Date.UTC(year, 0, 1 + doy));
    const iso = date.toISOString().slice(0, 10);
    const e = evaluate(dial, iso, state.clockMin);
    let v = NaN;
    if (metric === 'eot') v = e.eot;
    else if (metric === 'daylen') v = e.dayLen / 60;
    else if (metric === 'decl') v = e.decl;
    else if (metric === 'noon') v = e.noon / 60;
    else if (metric === 'error' && Number.isFinite(e.indicated))
      v = ((e.indicated - e.apparent + 36) % 24 - 12) * 60;
    pts.push([doy, v]);
  }
  const vals = pts.map(p => p[1]).filter(Number.isFinite);
  if (!vals.length) return;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (metric === 'eot' || metric === 'error' || metric === 'decl') {
    lo = Math.min(lo, 0); hi = Math.max(hi, 0);
  }
  const span = (hi - lo) || 1;
  lo -= span * 0.08; hi += span * 0.08;
  const X = doy => padL + doy / 364 * (W - padL - padR);
  const Y = v => padT + (hi - v) / (hi - lo) * (H - padT - padB);
  const fmtV = v => metric === 'noon' ? fmtClockMin(v * 60) : v.toFixed(1);

  g.strokeStyle = 'rgba(255,255,255,.16)'; g.lineWidth = 1;
  g.fillStyle = '#9fb4c8'; g.font = '12px sans-serif'; g.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const v = lo + (hi - lo) * i / 4;
    g.beginPath(); g.moveTo(padL, Y(v)); g.lineTo(W - padR, Y(v)); g.stroke();
    g.fillText(fmtV(v), padL - 6, Y(v) + 4);
  }
  if (lo < 0 && hi > 0) {
    g.strokeStyle = 'rgba(255,255,255,.4)';
    g.beginPath(); g.moveTo(padL, Y(0)); g.lineTo(W - padR, Y(0)); g.stroke();
  }
  g.textAlign = 'center';
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  for (let m = 0; m < 12; m++) {
    const doy = (Date.UTC(year, m, 15) - Date.UTC(year, 0, 1)) / 86400000;
    g.fillText(months[m], X(doy), H - 12);
  }
  g.strokeStyle = '#e8a33d'; g.lineWidth = 2; g.beginPath();
  let started = false;
  for (const [doy, v] of pts) {
    if (!Number.isFinite(v)) { started = false; continue; }
    if (!started) { g.moveTo(X(doy), Y(v)); started = true; }
    else g.lineTo(X(doy), Y(v));
  }
  g.stroke();
  // Date A / B markers
  const marker = (iso, color, label) => {
    const d = new Date(iso + 'T00:00:00Z');
    if (d.getUTCFullYear() !== year) return;
    const doy = (d - Date.UTC(year, 0, 1)) / 86400000;
    const v = pts[Math.min(364, Math.max(0, Math.round(doy)))][1];
    g.strokeStyle = color; g.lineWidth = 1;
    g.beginPath(); g.moveTo(X(doy), padT); g.lineTo(X(doy), H - padB); g.stroke();
    if (Number.isFinite(v)) {
      g.fillStyle = color;
      g.beginPath(); g.arc(X(doy), Y(v), 4, 0, 2 * Math.PI); g.fill();
      g.textAlign = 'center';
      g.fillText(`${label} ${fmtV(v)}`, X(doy), padT - 8);
    }
  };
  marker(state.dateA, '#ffd98a', 'A');
  if (state.compare) marker(state.dateB, '#7fd4e8', 'B');
  g.fillStyle = '#cfe0ef'; g.textAlign = 'left'; g.font = '13px sans-serif';
  g.fillText(`${dial.name} · ${year}`, padL, padT - 8);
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
  $('clock-label').textContent = fmtClockMin(state.clockMin) + ' live';
  render();
}
function setLive(on) {
  state.live = on;
  const btn = $('live');
  if (btn) {
    btn.classList.toggle('live-on', on);
    btn.textContent = on ? '● Live (on)' : '● Live';
  }
  clearInterval(liveTimer);
  liveTimer = null;
  if (on) {
    if (state.playing) togglePlay(state.playing, $('play-day'));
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
function drawMap() {
  const map = $('map');
  if (!map || !map.getContext) return;
  const d = selected();
  const key = `${d.lat}|${d.lon}|${d.id}`;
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
    v: 1, dials: state.dials, selectedId: state.selectedId,
    dateA: state.dateA, dateB: state.dateB, compare: state.compare,
    clockMin: Math.floor(state.clockMin), show: state.show,
    clockBasis: state.clockBasis, penumbra: state.penumbra, cam: state.cam,
  };
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodeState(code) {
  const json = decodeURIComponent(escape(atob(code.replace(/-/g, '+').replace(/_/g, '/'))));
  const payload = JSON.parse(json);
  if (!payload || !Array.isArray(payload.dials) || !payload.dials.length) return false;
  state.dials = payload.dials.slice(0, 6);
  state.selectedId = payload.selectedId;
  state.dateA = payload.dateA || state.dateA;
  state.dateB = payload.dateB || state.dateB;
  state.compare = !!payload.compare;
  state.clockMin = payload.clockMin ?? 720;
  Object.assign(state.show, payload.show || {});
  state.clockBasis = payload.clockBasis || 'std';
  state.penumbra = payload.penumbra || 1;
  if (payload.cam) state.cam = payload.cam;
  nextId = Math.max(...state.dials.map(d => d.id || 0)) + 1;
  return true;
}
function restoreFromHash() {
  try {
    if (location.hash && location.hash.startsWith('#s='))
      return decodeState(location.hash.slice(3));
  } catch (err) { /* malformed share link: fall through to defaults */ }
  return false;
}


/* ---------------- controls ---------------- */
const $ = id => document.getElementById(id);
function fillPresetSelect(sel, includeCustom) {
  sel.innerHTML = PRESETS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('')
    + (includeCustom ? '<option value="-1">Custom coordinates</option>' : '');
}
$('f-zone').innerHTML =
  ZONES.map((z, i) => `<option value="${i}">${z[0]}</option>`).join('') +
  '<option value="-1">Manual UTC offset</option>';
fillPresetSelect($('add-preset'), false);
fillPresetSelect($('f-preset'), true);

function renderDialList() {
  $('dial-list').innerHTML = '';
  state.dials.forEach((d, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dial-chip' + (d.id === state.selectedId ? ' selected' : '');
    btn.innerHTML = `<span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>${d.name}`;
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
  $('o-magnetic').textContent = fmtSigned(d.magnetic, '°');
  $('o-gnomon').textContent = d.gnomonLock ? 'locked' : `${d.gnomonAngle.toFixed(1)}°`;
  $('o-penumbra').textContent = `${state.penumbra.toFixed(1)}×`;
  $('f-tz').disabled = (d.zone ?? -1) >= 0;
  if (ev) {
    const bTxt = state.compare && ev.b
      ? ` · date B: ${ev.b.tz.abbr} (UTC${ev.b.tz.offset >= 0 ? '+' : ''}${ev.b.tz.offset})` : '';
    $('tz-effective').textContent =
      `Effective offset — date A: ${ev.a.tz.abbr} (UTC${ev.a.tz.offset >= 0 ? '+' : ''}${ev.a.tz.offset})${bTxt}`;
  }
  $('f-wall').disabled = d.type !== 1;
  $('f-plane-az').disabled = $('f-plane-tilt').disabled = d.type !== 4;
  $('o-plane-az').textContent = d.type === 4 ? `${(d.planeAz ?? 180).toFixed(0)}°` : '—';
  $('o-plane-tilt').textContent = d.type === 4 ? `${(d.planeTilt ?? 45).toFixed(0)}°` : '—';
  $('f-gnomon').disabled = d.gnomonLock;
  if (ev) $('gnomon-correct').textContent = `(= ${ev.a.correctGnomon.toFixed(1)}° here)`;
}

function bind() {
  const d = () => selected();
  const on = (id, ev, fn) => $(id).addEventListener(ev, e => { fn(e); render(); });
  on('date-a', 'change', e => { setLive(false); state.dateA = e.target.value || state.dateA; });
  on('date-b', 'change', e => state.dateB = e.target.value || state.dateB);
  on('compare', 'change', e => state.compare = e.target.checked);
  on('clock', 'input', e => {
    setLive(false);
    state.clockMin = Number(e.target.value);
    $('clock-label').textContent = fmtClockMin(state.clockMin);
  });
  on('f-name', 'input', e => { d().name = e.target.value; renderDialList(); });
  on('f-preset', 'change', e => {
    const p = PRESETS[Number(e.target.value)];
    if (!p) return;
    Object.assign(d(), { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz, zone: p.zone ?? -1 });
    syncControls(); renderDialList();
  });
  const num = (id, key, lo, hi) => on(id, 'input', e => {
    const v = Number(e.target.value);
    if (Number.isFinite(v)) d()[key] = Math.max(lo, Math.min(hi, v));
  });
  num('f-lat', 'lat', -90, 90); num('f-lon', 'lon', -180, 180); num('f-tz', 'tz', -12, 14);
  on('f-type', 'change', e => d().type = Number(e.target.value));
  on('f-zone', 'change', e => d().zone = Number(e.target.value));
  num('f-azimuth', 'azimuth', -180, 180); num('f-wall', 'wall', -180, 180);
  num('f-plane-az', 'planeAz', 0, 360); num('f-plane-tilt', 'planeTilt', 0, 90);
  num('f-tilt', 'tilt', -45, 45); num('f-magnetic', 'magnetic', -30, 30);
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
    Object.assign(d(), { azimuth: 0, tilt: 0, magnetic: 0, gnomonLock: true });
    syncControls();
  });
  on('add-dial', 'click', () => {
    if (state.dials.length >= 6) return;
    const dial = makeDial(PRESETS[Number($('add-preset').value)]);
    state.dials.push(dial); state.selectedId = dial.id;
    syncControls(); renderDialList();
  });
  on('remove-dial', 'click', () => {
    if (state.dials.length <= 1) return;
    state.dials = state.dials.filter(x => x.id !== state.selectedId);
    state.selectedId = state.dials[0].id;
    syncControls(); renderDialList();
  });
  for (const [id, key] of [['show-sunpath', 'sunpath'], ['show-analemma', 'analemma'],
                           ['show-numerals', 'numerals'], ['show-compass', 'compass'],
                           ['show-labels', 'labels'], ['show-webgl', 'webgl'], ['show-clockcurves', 'clockcurves'], ['show-exotic', 'exotic'], ['show-moon', 'moon']])
    on(id, 'change', e => state.show[key] = e.target.checked);

  on('f-penumbra', 'input', e => state.penumbra = Number(e.target.value));
  on('clock-basis', 'change', e => state.clockBasis = e.target.value);
  on('chart-metric', 'change', e => state.chartMetric = e.target.value);
  $('download-svg').onclick = () => {
    const d = selected();
    const size = clamp(Number($('f-svg-size').value) || 200, 60, 600);
    const len = wasm.sundial_svg(d.lat, d.lon, d.type, d.wall, size,
      $('svg-roman').checked ? 1 : 0, $('svg-zodiac').checked ? 1 : 0,
      $('svg-clock').checked ? clockCurveTz(d) : NaN, d.planeAz ?? 180, d.planeTilt ?? 45,
      $('svg-exotic').checked ? 1 : 0);
    if (!len) return;
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.sundial_svg_ptr(), len);
    let svg = new TextDecoder().decode(bytes.slice());
    const title = `${d.name} — ${['horizontal', 'vertical', 'equatorial', 'analemmatic', 'inclining'][d.type]} dial`
      .replace(/&/g, '&amp;').replace(/</g, '&lt;');
    svg = svg.replace('{{TITLE}}', title);
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sundial-${d.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${size}mm.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('live').onclick = () => setLive(!state.live);
  $('eclipse-2027').onclick = () => {
    // 2 Aug 2027 total solar eclipse: ~86% partial in Madrid, totality in
    // Tarifa (4m 38s). Maximum around 10:48 CEST.
    setLive(false);
    state.dials = [makeDial(PRESETS[1]), makeDial(PRESETS[2])]; // Madrid, Tarifa
    state.dials.forEach(d => d.magneticAuto = true);
    state.selectedId = state.dials[1].id; // Tarifa: totality
    state.dateA = '2027-08-02';
    state.dateB = '2027-08-02';
    state.compare = false;
    state.clockMin = 10 * 60 + 48;
    state.penumbra = 3;
    syncTourControls();
    render();
  };
  $('next-eclipse').onclick = () => {
    const dial = selected();
    const tz = tzFor(dial, state.dateA, state.clockMin);
    const jd = wasm.sundial_next_eclipse(jdUtc(state.dateA, state.clockMin, tz.offset), dial.lat, dial.lon);
    const btn = $('next-eclipse');
    if (!Number.isFinite(jd)) { btn.textContent = 'No eclipse in 4 years'; return; }
    const obsc = new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), 160)[152];
    const utc = new Date((jd - 2440587.5) * 86400000);
    const offset = tzFor(dial, utc.toISOString().slice(0, 10), 720).offset;
    const local = new Date(utc.getTime() + offset * 3600000);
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
      status.textContent = `${fmtLatLon(d)} (±${Math.round(pos.coords.accuracy)} m)`;
      lastMapKey = '';
      syncControls(); renderDialList(); render();
    }, err => { status.textContent = 'location denied/unavailable'; },
    { timeout: 10000 });
  };
  $('share').onclick = async () => {
    const url = location.href.split('#')[0] + '#s=' + encodeState();
    try { history.replaceState(null, '', url); } catch (err) { /* file:// */ }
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
    lastMapKey = '';
    syncControls(); render();
  };
  map.addEventListener('pointerdown', e => { mapDrag = true; map.setPointerCapture(e.pointerId); mapPlace(e); });
  map.addEventListener('pointermove', e => { if (mapDrag) mapPlace(e); });
  map.addEventListener('pointerup', () => mapDrag = false);
  $('view-reset').onclick = () => { state.cam = { yaw: 28, pitch: 38, dist: 11.5 }; render(); };
  $('view-top').onclick = () => { state.cam.pitch = 82; render(); };
  $('play-day').onclick = e => togglePlay('day', e.target);
  $('play-year').onclick = e => togglePlay('year', e.target);

  // Orbit / zoom (mouse + touch, pinch)
  let drag = null; const pointers = new Map();
  const stage = document.querySelector('.stage');
  stage.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    drag = { x: e.clientX, y: e.clientY };
  });
  stage.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const dNow = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
      if (drag?.pinch) state.cam.dist = clamp(state.cam.dist * drag.pinch / dNow, 4, 30);
      drag = { pinch: dNow };
    } else if (drag && drag.x !== undefined) {
      state.cam.yaw -= (e.clientX - prev[0]) * 0.35;
      state.cam.pitch = clamp(state.cam.pitch + (e.clientY - prev[1]) * 0.3, 4, 86);
    }
    render();
  });
  const endPointer = e => { pointers.delete(e.pointerId); if (!pointers.size) drag = null; };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    state.cam.dist = clamp(state.cam.dist * (e.deltaY > 0 ? 1.1 : 0.9), 4, 30);
    render();
  }, { passive: false });
  window.addEventListener('resize', render);
}
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

let playTimer = null;
function togglePlay(kind, btn) {
  const stop = () => {
    clearInterval(playTimer); playTimer = null; state.playing = null;
    $('play-day').textContent = '▶ Play day';
    $('play-year').textContent = '▶ Play year';
  };
  if (state.playing === kind) { stop(); return; }
  stop();
  state.playing = kind;
  btn.textContent = kind === 'day' ? '⏸ Pause day' : '⏸ Pause year';
  playTimer = setInterval(() => {
    if (kind === 'day') {
      state.clockMin = (state.clockMin + 4) % 1440;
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
  const d = selected();
  d.magneticAuto = true;
}

const TOUR_STEPS = [
  {
    title: 'Welcome to the bench',
    body: 'Two sundials side by side: Sofia and Sydney. The amber shadow is ' +
      '21 June, the cyan ghost is 21 December, both at 12:00 local clock time. ' +
      'Notice Sydney\'s gnomon leans south and its noon line points south — ' +
      'southern-hemisphere dials are mirror images. Drag to orbit, scroll to zoom.',
    target: '.stage',
    apply: () => tourScene(),
  },
  {
    title: 'The dial disagrees with the clock',
    body: 'Same clock time, different shadow: apparent solar time differs from ' +
      'clock time by longitude (Sofia is east of its timezone meridian) plus ' +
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
      'gnomon angle are all adjustable — "Re-align to true north" fixes it.',
    target: '#f-azimuth',
    apply: () => { tourScene(); selected().azimuth = 15; },
  },
  {
    title: 'Magnetic north is not true north',
    body: 'The compass rose shows true north (red) and magnetic north from ' +
      'WMM2025 / IGRF-14, auto by place and date: Sofia +5.7°E today, but ' +
      '-5.5° in 1900. Align a real dial by compass without correcting and ' +
      'you bake that error in.',
    target: '#f-magnetic-auto',
    apply: () => { tourScene(); state.cam = { yaw: 0, pitch: 70, dist: 11.5 }; },
  },
  {
    title: 'A dial that reads clock time',
    body: 'The teal figure-8s are mean-time hour curves: where the nodus ' +
      'shadow tip falls at each clock hour through the year, folding in the ' +
      'equation of time and longitude. Engrave these and the dial reads ' +
      'your watch, no correction table needed.',
    target: '#show-clockcurves',
    apply: () => { tourScene(); state.show.clockcurves = true; },
  },
  {
    title: 'Italian and Babylonian hours',
    body: 'Renaissance timekeeping: Italian hours count from sunset ' +
      '(24 = sunset), Babylonian from sunrise. Their curves arc around the ' +
      'plate rim in rust and violet; read where the style shadow crosses. ' +
      'At the equinox, noon is Italian 18, Babylonian 6.',
    target: '#show-exotic',
    apply: () => { tourScene(); state.show.exotic = true; state.dateA = '2026-09-22'; },
  },
  {
    title: 'The human dial',
    body: 'An analemmatic dial: stand on today\'s date mark on the ' +
      'north-south scale and your own shadow points at the hour on the ' +
      'ellipse. Garden-sized versions are a classic. Other types: vertical ' +
      '(declining walls), equatorial, and general inclining/reclining planes.',
    target: '#f-type',
    apply: () => { tourScene(); selected().type = 3; },
  },
  {
    title: 'Moon dial',
    body: 'A sundial that works at night, sort of: full-moon light casts a ' +
      'shadow, and the reading plus a correction (age in days × 48 minutes, ' +
      'the classic table) gives solar time. The readout shows the exact ' +
      'correction beside the rule of thumb.',
    target: '#moon-table',
    apply: () => {
      tourScene();
      state.dials = [makeDial(PRESETS[0])];
      state.selectedId = state.dials[0].id;
      state.compare = false;
      state.dateA = '2024-06-22';
      state.clockMin = 23 * 60;
    },
  },
  {
    title: 'Eclipse mode',
    body: 'The bench is set to the next eclipse visible from Sofia. The sky ' +
      'dims, the Sun becomes a crescent, shadow contrast fades and the ' +
      'penumbra widens with obscuration. "Find next eclipse here" does this ' +
      'for any place and date.',
    target: '#next-eclipse',
    apply: () => {
      tourScene();
      state.dials = [makeDial(PRESETS[0])];
      state.selectedId = state.dials[0].id;
      state.compare = false;
      state.dateA = '2026-01-01';
      state.clockMin = 720;
      syncTourControls();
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
      tourScene();
      state.dials = [makeDial(PRESETS[3])]; // London
      state.selectedId = state.dials[0].id;
      state.compare = false;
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

function syncTourControls() {
  syncControls();
  renderDialList();
  $('date-a').value = state.dateA;
  $('date-b').value = state.dateB;
  $('compare').checked = state.compare;
  $('clock').value = Math.floor(state.clockMin);
  $('clock-label').textContent = fmtClockMin(state.clockMin);
  for (const [id, key] of [['show-sunpath', 'sunpath'], ['show-analemma', 'analemma'],
                           ['show-numerals', 'numerals'], ['show-compass', 'compass'],
                           ['show-labels', 'labels'], ['show-webgl', 'webgl'],
                           ['show-clockcurves', 'clockcurves'], ['show-exotic', 'exotic'],
                           ['show-moon', 'moon']])
    $(id).checked = !!state.show[key];
  const cm = $('chart-metric');
  if (cm && state.chartMetric) cm.value = state.chartMetric;
}

function tourShow(idx) {
  tour.idx = idx;
  const step = TOUR_STEPS[idx];
  step.apply();
  syncTourControls();
  render();
  $('tour-title').textContent = `${idx + 1} / ${TOUR_STEPS.length} · ${step.title}`;
  $('tour-body').textContent = step.body;
  $('tour-prev').disabled = idx === 0;
  $('tour-next').textContent = idx === TOUR_STEPS.length - 1 ? 'Finish' : 'Next →';
  document.querySelectorAll('.tour-spot').forEach(el => el.classList.remove('tour-spot'));
  const el = document.querySelector(step.target);
  if (el) {
    el.classList.add('tour-spot');
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function tourStart() {
  if (!wasm) return;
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
    syncTourControls();
    render();
  }
}

/* ---------------- boot ---------------- */
restoreFromHash();
bind();
syncControls();
renderDialList();
$('date-a').value = state.dateA;
$('date-b').value = state.dateB;
$('compare').checked = state.compare;
$('clock').value = Math.floor(state.clockMin);
$('clock-label').textContent = fmtClockMin(state.clockMin);
for (const [id, key] of [['show-sunpath', 'sunpath'], ['show-analemma', 'analemma'],
                         ['show-numerals', 'numerals'], ['show-compass', 'compass'],
                         ['show-labels', 'labels'], ['show-webgl', 'webgl'],
                         ['show-clockcurves', 'clockcurves'], ['show-exotic', 'exotic'], ['show-moon', 'moon']])
  $(id).checked = !!state.show[key];
$('clock-basis').value = state.clockBasis;
$('f-penumbra').value = state.penumbra;
window.__sundial = { state, encodeState, decodeState, setLive, tourStart, tourEnd, TOUR_STEPS };
$('tour').onclick = tourStart;
$('tour-next').onclick = () =>
  tour.idx >= TOUR_STEPS.length - 1 ? tourEnd() : tourShow(tour.idx + 1);
$('tour-prev').onclick = () => { if (tour.idx > 0) tourShow(tour.idx - 1); };
$('tour-skip').onclick = tourEnd;
if (document.addEventListener) document.addEventListener('keydown', e => {
  if (tour.idx < 0) return;
  if (e.key === 'Escape') tourEnd();
  else if (e.key === 'ArrowRight') $('tour-next').onclick();
  else if (e.key === 'ArrowLeft') $('tour-prev').onclick();
});
// Classic moon-dial correction table: add age * 48 minutes.
$('moon-table').innerHTML = '<table>' + Array.from({ length: 30 }, (_, age) =>
  `<tr><td>age ${age}d</td><td>+${(age * 0.8).toFixed(1)}h</td></tr>`).join('') + '</table>';
loadWasm()
  .then(() => {
    $('f-zone').innerHTML = '<option value="-1">Manual offset</option>' +
      Array.from({ length: wasm.sundial_zone_count() }, (_, i) =>
        `<option value="${i}">${zoneName(i)}</option>`).join('');
    syncControls();
    render();
  })
  .catch(err => {
    document.getElementById('wasm-status').textContent = '⚠ ' + err.message;
    document.getElementById('readout').innerHTML =
      `<p class="warn">The Rust/WebAssembly core did not load: ${err.message}</p>
       <p class="note">Serve the folder over HTTP (e.g. <code>python3 -m http.server</code> in
       <code>web/</code>) or open the single-file <code>dist/index.html</code> build.</p>`;
  });
