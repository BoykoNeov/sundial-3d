/* Printable SVG plate and PNG snapshot. */
import { $, clamp, escapeHtml, fmtClockMin } from './util.js';
import { selected, state } from './state.js';
import { clockCurveTz, wasm } from './core.js';
import { canvas, glCanvas } from './scene.js';
import { render } from './render.js';
import { gl } from './webgl.js';

/** The SVG plate and PNG snapshot buttons. */
export function bindDownloads() {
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
}
