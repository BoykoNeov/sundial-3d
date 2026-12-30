/* Draws a frame: evaluates every dial, then scene, readout, map and chart. */
import { state } from './state.js';
import { evaluate, wasm } from './core.js';
import { canvas, updateView } from './scene.js';
import { render2D } from './render2d.js';
import { glReady, renderGL } from './webgl.js';
import { updateReadout } from './readout.js';
import { drawChart } from './chart.js';
import { drawSkyline } from './skyline.js';
import { drawMap } from './map.js';
import { scheduleSave } from './share.js';
import { syncOutputs } from './controls.js';

const RENDER = { queued: false };
/** Coalesce bursts of pointer events into one frame. */
export function requestRender() {
  if (typeof requestAnimationFrame !== 'function') { render(); return; }
  if (RENDER.queued) return;
  RENDER.queued = true;
  requestAnimationFrame(() => { RENDER.queued = false; render(); });
}

export function render() {
  if (!wasm) return;
  const evals = state.dials.map(d => ({
    dial: d,
    a: evaluate(d, state.dateA, state.clockMin),
    b: state.compare ? evaluate(d, state.dateB, state.clockMin) : null,
  }));
  const selEval = evals.find(e => e.dial.id === state.selectedId) || evals[0];
  const w = canvas.clientWidth, h = canvas.clientHeight;
  updateView(w, h);
  if (state.show.webgl && glReady()) renderGL(evals, selEval, w, h);
  else render2D(evals, selEval, w, h);
  updateReadout(selEval);
  syncOutputs(selEval);
  drawMap(selEval.a);
  drawSkyline(selEval);
  drawChart();
  scheduleSave();
}
