/* Plain 2D canvas renderer: the fallback when WebGL is off or unavailable. */
import { add, dot, mixRgb, mul, sub } from './util.js';
import { PALETTE, selected, state } from './state.js';
import {
  SKY_R, canvas, clipToPlate, ctx, dialLayout, dialLines, dialTexts, drawText, eclipsed,
  faceMapper, glCanvas, moonOverSun, moonlit, plateRim, sizeCanvas, skyColors, view,
} from './scene.js';

export function render2D(evals, selEval, w, h) {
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
