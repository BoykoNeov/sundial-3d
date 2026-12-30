/* What both renderers share: camera, bench geometry, sky, labels and lines. */
import { add, clamp, cross, dot, fmtLatLon, len, memo, mixRgb, mul, norm, sub } from './util.js';
import { SKYLINE_BINS, selected, skylineHeights, state } from './state.js';
import { clockCurves, effMagnetic, evaluate, exoticCurves, modelMagnetic } from './core.js';

export const canvas = document.getElementById('scene');
export const glCanvas = document.getElementById('glscene');
export const ctx = canvas.getContext('2d');
export let view = null; // camera of the current frame
export function updateView(w, h) { view = buildView(w, h); }

const DIAL_SPACING = 4.7;
export const SKY_R = 3.2;          // radius of the little sky dome around each dial
const PLATE_R = 1.65;       // disc radius; wall plates are 3.3 x 2.5
const WALL_HALF = [1.65, 1.25];
export const PLATE_THICKNESS = 0.07;
export const SUN_BALL_R = 0.17;

/** Distance at which the whole bench fits the frame. */
export const fitDistance = n => Math.max(8.8, ((n - 1) / 2 * DIAL_SPACING + 2.7) / 0.4);
export const homeCam = () => ({ yaw: 20, pitch: 40, dist: fitDistance(state.dials.length) });
state.cam = homeCam();
export const benchX = index => (index - (state.dials.length - 1) / 2) * DIAL_SPACING;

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
export function viewMatrix(v) {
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
export function dialLayout(dial, index, normal) {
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

export function plateRim(dial, onFace, lift = 0) {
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
export function clipToPlate(dial, e, p0, p1) {
  const inside = p => insidePlate(dial, dot(p, e.u), dot(p, e.v), 0.02);
  if (inside(p1)) return { end: p1, whole: true };
  let lo = 0, hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inside(add(p0, mul(sub(p1, p0), mid)))) lo = mid; else hi = mid;
  }
  return { end: add(p0, mul(sub(p1, p0), lo)), whole: false };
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
export const moonlit = e => e.alt < -4 && e.moon.alt > 0 && !e.moon.blocked && e.moon.illum > 0.25 && dot(e.moon.vec, e.normal) > 0.05;
export const eclipsed = e => e.above && e.moon.eclipseObsc > 0.002;

/** Moon disc over the enlarged Sun ball, as seen from the dial: the true
 *  offset, magnified like the ball itself, laid in the screen plane. */
export function moonOverSun(e, ballRadius) {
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
export function shadowProblem(e) {
  if (e.shadowValid) return '';
  if (e.polar === -1 && !e.above) return 'polar night';
  if (!e.above) return moonlit(e) ? 'night — moonlight only' : 'night — no shadow';
  return e.blocked ? 'Sun behind the skyline' : 'Sun behind the face';
}

export function skyColors(e) {
  const day = clamp((e.alt + 6) / 30, 0, 1);
  const dim = 1 - 0.75 * (e.moon.eclipseObsc || 0) * (e.above ? 1 : 0);
  const dusk = clamp(1 - Math.abs(e.alt - 1) / 9, 0, 1) * dim;
  const zenith = mixRgb('#0a1020', '#5e9fd4', day * dim);
  const horizon = mixRgb('#18203a', '#dbe9f1', day * dim)
    .map((v, i) => v + ([0.93, 0.56, 0.30][i] - v) * dusk * 0.65);
  return { day, dim, zenith, horizon };
}

export function sizeCanvas(c, w, h, dpr) {
  const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
}

/** Everything that is text rather than geometry, for both renderers. */
export function dialTexts(ev, O, onFace, text, isSel, ink) {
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

export function drawText(p3, str, color, size, bold, halo = true) {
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
export function dialLines(ev, O, onFace, line, dot3, isSel, color) {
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

  if (dial.skyline) {
    // On the same little sky as the Sun's path: outline, and hatching below it.
    const heights = skylineHeights(dial), color = isSel ? '#9fc28f' : '#6f8a66';
    const sky = (bin, h) => {
      const az = bin * 2 * Math.PI / SKYLINE_BINS, alt = h * Math.PI / 180;
      return at(mul([Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt)], SKY_R));
    };
    heights.forEach((h, i) => {
      const before = heights[(i || SKYLINE_BINS) - 1];
      const arc = (x, lo, hi) => Array.from({ length: 7 }, (_, k) => sky(x, lo + (hi - lo) * k / 6));
      if (h !== before) line(arc(i, before, h), color, 1.8, 0.9, 1);
      if (!h) return;
      line([sky(i, h), sky(i + 1, h)], color, 1.8, 0.9, 1);
      line(arc(i + 0.5, 0, h), color, 1.2, 0.35, 1);
    });
  }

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
/** Dial coordinates (u, v, height above the face) -> world. */
export const faceMapper = (O, e) => (du, dv, lift = 0) =>
  add(O, add(add(mul(e.u, du), mul(e.v, dv)), mul(e.normal, lift)));
