/* Eclipse finder and the 2027 preset. */
import { $, fmtClockMin } from './util.js';
import { PRESETS, makeDial, selected, state } from './state.js';
import { F, evaluate, jdUtc, sharedBuffer, tzFor, wasm } from './core.js';
import { homeCam } from './scene.js';
import { render } from './render.js';
import { setLive, stopPlay } from './playback.js';
import { syncAll } from './controls.js';

/** Eclipse buttons. */
export function bindEclipses() {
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
    const obsc = sharedBuffer()[F.eclipseObsc];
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
}
