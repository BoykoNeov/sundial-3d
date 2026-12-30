/* The Rust core (WebAssembly, raw ABI). All astronomy and dial geometry comes
 * from here; the rest of the page does input, drawing and readouts. */
import { wrap } from './util.js';
import { GNOMON_BASE, skylineHeights, state } from './state.js';

export let wasm = null;
export async function loadWasm() {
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
  readLayout();
  document.getElementById('wasm-status').textContent =
    `Rust core running in WebAssembly (${(bytes.byteLength / 1024).toFixed(0)} KiB)`;
}

/** Where each value sits in the core's shared buffer: F.<field> is an index,
 *  H.<field> an offset within an hour-line record. Filled from the core's own
 *  table (crates/sundial-core/src/layout.rs) when it loads. */
export const F = {}, H = {};
let hourStride = 0;
function readLayout() {
  const len = wasm.sundial_layout();
  const { fields, hourLine } = JSON.parse(new TextDecoder().decode(
    new Uint8Array(wasm.memory.buffer, wasm.sundial_svg_ptr(), len)));
  Object.assign(F, fields);
  hourLine.forEach((name, i) => { H[name] = i; });
  hourStride = hourLine.length;
}
export const sharedBuffer = () =>
  new Float64Array(wasm.memory.buffer, wasm.sundial_buffer_ptr(), wasm.sundial_buffer_len());

const zoneNameCache = new Map();
export function zoneName(id) {
  if (id < 0) return 'manual';
  if (!zoneNameCache.has(id)) {
    const len = wasm.sundial_zone_name(id);
    zoneNameCache.set(id, new TextDecoder().decode(
      new Uint8Array(wasm.memory.buffer, wasm.sundial_svg_ptr(), len)));
  }
  return zoneNameCache.get(id);
}

/** Effective UTC offset for a dial on a date: DST-aware via the Rust core,
 *  or the manual offset when zone is -1. Date A and B can differ. */
export function tzFor(dial, dateStr, clockMin) {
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
export function modelMagnetic(dial, dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return wasm.sundial_magnetic_declination(dial.lat, dial.lon, y + ((m - 1) * 30.44 + d) / 365.25);
}
/** Alignment error from trusting a compass: the model's value when the dial
 *  is "aligned by compass", otherwise the manual slider. */
export const effMagnetic = (dial, dateStr) =>
  dial.magneticAuto ? modelMagnetic(dial, dateStr) : dial.magnetic;

/** Fixed offset the engraved clock-time curves assume for this dial. */
export function clockCurveTz(dial) {
  if (dial.zone < 0) return dial.tz;
  const dst = wasm.sundial_tz_dst_offset(dial.zone);
  return state.clockBasis === 'dst' && Number.isFinite(dst) ? dst
    : wasm.sundial_tz_standard_offset(dial.zone);
}
const clockCurveCache = new Map();
export function clockCurves(dial) {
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
export function exoticCurves(dial) {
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

export function jdUtc(dateStr, clockMin, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000 + 2440587.5 + (clockMin - tz * 60) / 1440;
}

/** Tell the core what stands around this dial. */
let coreSkyline = '';
function useSkyline(dial) {
  if (dial.skyline === coreSkyline) return;
  new Float64Array(wasm.memory.buffer, wasm.sundial_skyline_ptr(), wasm.sundial_skyline_len())
    .set(skylineHeights(dial));
  coreSkyline = dial.skyline;
}

/** When the Sun shines on the dial's face during a day, given an evaluation
 *  `e` of that date: total minutes and [from, to] clock minutes. */
export function sunlight(dial, dateStr, e) {
  useSkyline(dial);
  const n = wasm.sundial_sunlit(jdUtc(dateStr, 720, e.tz.offset), e.tz.offset, dial.lat, dial.lon, ...e.normal);
  const buf = sharedBuffer();
  return { total: buf[F.sunlitTotal],
    periods: Array.from({ length: n }, (_, i) => [buf[F.sunlit + 2 * i], buf[F.sunlit + 2 * i + 1]]) };
}

/** Evaluate one dial at one date/clock through the Rust core. The Moon and
 *  eclipse part is optional: curves over a day or year do not need it. */
export function evaluate(dial, dateStr, clockMin, withMoon = true) {
  const tz = tzFor(dial, dateStr, clockMin);
  useSkyline(dial);
  wasm.sundial_evaluate(
    jdUtc(dateStr, clockMin, tz.offset), tz.offset, dial.lat, dial.lon, dial.type,
    dial.azimuth, dial.wall, dial.tilt, effMagnetic(dial, dateStr),
    dial.gnomonLock ? NaN : dial.gnomonAngle, GNOMON_BASE,
    dial.planeAz ?? 180, dial.planeTilt ?? 45,
  );
  const b = sharedBuffer();
  const vec = i => [b[i], b[i + 1], b[i + 2]];
  const hours = [];
  for (let i = 0; i < b[F.hourCount]; i++) {
    const o = F.hours + i * hourStride;
    hours.push({
      hour: b[o + H.hour], angle: b[o + H.angle], valid: !!b[o + H.engraved],
      du: b[o + H.du], dv: b[o + H.dv],
    });
  }
  const result = {
    tz,
    decl: b[F.decl], eot: b[F.eot], hourAngle: b[F.hourAngle], alt: b[F.alt],
    apparentAlt: b[F.apparentAlt], refraction: b[F.refraction], az: b[F.az],
    apparent: b[F.apparent], mean: b[F.mean], sunrise: b[F.sunrise], sunset: b[F.sunset],
    noon: b[F.noon], dayLen: b[F.dayLen], polar: b[F.polar], sun: vec(F.sun),
    shadowValid: !!b[F.shadowValid], above: !!b[F.above], inFront: !!b[F.inFront],
    blocked: !!b[F.blocked],
    shadowAngle: b[F.shadowAngle], shadowLen: b[F.shadowLen], indicated: b[F.indicated],
    gnomonAngle: b[F.gnomonAngle], correctGnomon: b[F.correctGnomon],
    u: vec(F.u), v: vec(F.v), normal: vec(F.normal), style: vec(F.style),
    polarAxis: vec(F.polarAxis), basePt: vec(F.basePt), tip: vec(F.tip),
    baseShadow: vec(F.baseShadow), tipShadow: vec(F.tipShadow), hours,
  };
  if (!withMoon) return result;
  wasm.sundial_moon(jdUtc(dateStr, clockMin, tz.offset), dial.lat, dial.lon);
  const mb = sharedBuffer();
  result.moon = {
    alt: mb[F.moonAlt], az: mb[F.moonAz], illum: mb[F.moonIllum], age: mb[F.moonAge],
    corr: mb[F.moonCorr], classic: mb[F.moonClassic], reading: mb[F.moonReading],
    vec: [mb[F.moonVec], mb[F.moonVec + 1], mb[F.moonVec + 2]], dist: mb[F.moonDist],
    eclipseSep: mb[F.eclipseSep], eclipseObsc: mb[F.eclipseObsc],
    eclipseMag: mb[F.eclipseMag], eclipseKind: mb[F.eclipseKind],
    sunRadius: mb[F.sunRadius], moonRadius: mb[F.moonRadius],
    blocked: !!mb[F.moonBlocked],
  };
  return result;
}
/** Reading error of the dial against apparent solar time, minutes. */
export const readingError = e => wrap(e.indicated - e.apparent, 24) * 60;
