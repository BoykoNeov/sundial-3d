/* Start-up. */
import { $, escapeHtml } from './util.js';
import { state } from './state.js';
import { loadWasm, wasm, zoneName } from './core.js';
import { render } from './render.js';
import { bindChart } from './chart.js';
import { bindSkyline } from './skyline.js';
import { bindMap } from './map.js';
import { bindPlayback, setLive } from './playback.js';
import { bindShare, decodeState, encodeState, resolveZones, restoreBench } from './share.js';
import { bindControls, syncAll, syncControls } from './controls.js';
import { bindEclipses } from './eclipses.js';
import { bindStage } from './stage.js';
import { bindDownloads } from './downloads.js';
import { bindOffline } from './offline.js';
import { TOUR_STEPS, bindTour, tourEnd, tourStart } from './tour.js';

restoreBench();
bindControls();
bindChart();
bindSkyline();
bindMap();
bindEclipses();
bindPlayback();
bindStage();
bindShare();
bindDownloads();
bindTour();
bindOffline();
syncAll();
window.__sundial = { state, render, encodeState, decodeState, setLive, tourStart, tourEnd, TOUR_STEPS };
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
