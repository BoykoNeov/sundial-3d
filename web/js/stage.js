/* Mouse and touch on the scene, and the view buttons. */
import { $, clamp } from './util.js';
import { selected, state } from './state.js';
import { evaluate } from './core.js';
import { benchX, homeCam, view } from './scene.js';
import { render, requestRender } from './render.js';
import { renderDialList, syncControls } from './controls.js';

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
export function focusSelected() {
  state.focus = true;
  state.cam = { yaw: 28, pitch: 38, dist: 8 };
  const { normal } = evaluate(selected(), state.dateA, state.clockMin, false);
  if (Math.hypot(normal[0], normal[1]) > 0.5) {
    state.cam.yaw = Math.atan2(normal[0], -normal[1]) * 180 / Math.PI + 20;
    state.cam.pitch = 24;
  }
}

/** Camera: view buttons, orbit, zoom, picking. */
export function bindStage() {
  $('view-reset').onclick = () => { state.focus = false; state.cam = homeCam(); render(); };
  $('view-top').onclick = () => { Object.assign(state.cam, { yaw: 0, pitch: 88 }); render(); }; // north up
  $('view-focus').onclick = () => {
    if (state.focus) { state.focus = false; state.cam = homeCam(); } else focusSelected();
    render();
  };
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
}
