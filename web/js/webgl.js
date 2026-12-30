/* WebGL renderer with penumbra.
 * Lambert-shaded meshes with a depth buffer. The plate's fragment shader
 * casts the gnomon's shadow by sending 32 rays at points spread over the
 * Sun's disc (radius 0.266 deg x the penumbra slider); the unblocked share
 * is the light that arrives, so edges soften as a finite Sun makes them. In
 * an eclipse the rays whose origin the Moon covers are dropped: the light
 * source really is a crescent, and in totality there is no shadow at all.
 * By night the same shader runs with the Moon as the lamp. Date B is a cyan
 * ghost. Labels go on the 2D overlay canvas. */
import { $, add, clamp, cross, hexRgb, len, mixRgb, mul, norm, sub } from './util.js';
import { PALETTE, selected, state } from './state.js';
import {
  PLATE_THICKNESS, SKY_R, SUN_BALL_R, canvas, ctx, dialLayout, dialLines, dialTexts, drawText,
  eclipsed, faceMapper, glCanvas, moonOverSun, moonlit, plateRim, sizeCanvas, skyColors, view,
  viewMatrix,
} from './scene.js';
import { requestRender } from './render.js';
import {
  LINE_FS, LINE_VS, MESH_FS, MESH_VS, POINT_FS, POINT_VS, SKY_FS, SKY_VS,
} from './shaders.js';

export let gl = null, glPrograms = null, glFailed = false, glLost = false;

/* Browsers may take the context away (GPU reset, phone tab in the background).
 * Draw in 2D meanwhile; everything is rebuilt when the context comes back. */
glCanvas.addEventListener('webglcontextlost', e => {
  e.preventDefault(); // without this it is never given back
  glLost = true; gl = null; glPrograms = null;
  requestRender();
});
glCanvas.addEventListener('webglcontextrestored', () => { glLost = false; requestRender(); });

export function glReady() {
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

export function renderGL(evals, selEval, w, h) {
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
    if (a.above && !a.blocked && a.sun[2] > 0.05) {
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
    gl.uniform1f(U.uDirect, byMoon ? 0.75 * e.moon.illum : e.above && !e.blocked && !total ? 1 : 0);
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
