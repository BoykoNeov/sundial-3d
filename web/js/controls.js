/* The sidebar and time bar: page controls to state and back. */
import { $, escapeHtml, fmtClockMin, fmtOffset, fmtSigned } from './util.js';
import { PALETTE, PRESETS, makeDial, selected, state } from './state.js';
import { effMagnetic, evaluate, modelMagnetic } from './core.js';
import { fitDistance } from './scene.js';
import { render } from './render.js';
import { setLive, stopPlay } from './playback.js';
import { isoDate } from './share.js';
import { focusSelected } from './stage.js';

function fillPresetSelect(sel, includeCustom) {
  sel.innerHTML = PRESETS.map((p, i) => `<option value="${i}">${p.name}</option>`).join('')
    + (includeCustom ? '<option value="-1">Custom coordinates</option>' : '');
}
fillPresetSelect($('add-preset'), false);
fillPresetSelect($('f-preset'), true);

export function renderDialList() {
  $('dial-list').innerHTML = '';
  state.dials.forEach((d, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dial-chip' + (d.id === state.selectedId ? ' selected' : '');
    btn.innerHTML = `<span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>${escapeHtml(d.name)}`;
    btn.onclick = () => { state.selectedId = d.id; syncControls(); renderDialList(); render(); };
    $('dial-list').appendChild(btn);
  });
}

export function syncControls() {
  const d = selected();
  $('f-name').value = d.name;
  $('f-lat').value = d.lat; $('f-lon').value = d.lon; $('f-tz').value = d.tz;
  $('f-zone').value = String(d.zone ?? -1);
  $('f-type').value = String(d.type);
  $('f-azimuth').value = d.azimuth; $('f-wall').value = d.wall;
  $('f-plane-az').value = d.planeAz ?? 180; $('f-plane-tilt').value = d.planeTilt ?? 45;
  $('f-tilt').value = d.tilt; $('f-magnetic').value = d.magnetic;
  $('f-magnetic-auto').checked = !!d.magneticAuto;
  $('f-gnomon-lock').checked = d.gnomonLock;
  $('f-gnomon').value = d.gnomonAngle;
  const presetIdx = PRESETS.findIndex(p => p.name === d.name && p.lat === d.lat && p.lon === d.lon);
  $('f-preset').value = String(presetIdx);
}
export function syncOutputs(ev) {
  const d = selected();
  $('o-azimuth').textContent = fmtSigned(d.azimuth, '°');
  $('o-wall').textContent = d.type === 1 ? fmtSigned(d.wall, '°') + (Math.abs(d.wall) === 180 ? ' (north wall)' : '') : '—';
  $('o-tilt').textContent = fmtSigned(d.tilt, '°');
  $('o-magnetic').textContent = fmtSigned(effMagnetic(d, state.dateA), '°');
  $('f-magnetic').disabled = !!d.magneticAuto;
  $('magnetic-model').textContent = `(${fmtSigned(modelMagnetic(d, state.dateA), '°')} here)`;
  $('o-gnomon').textContent = d.gnomonLock ? 'locked' : `${d.gnomonAngle.toFixed(1)}°`;
  $('o-penumbra').textContent = `${state.penumbra.toFixed(1)}×`;
  $('f-tz').disabled = (d.zone ?? -1) >= 0;
  if (d.zone >= 0) $('f-tz').value = ev.a.tz.offset; // show the offset in force
  if (ev) {
    const name = e => `${e.tz.abbr} (${fmtOffset(e.tz.offset)})`;
    $('tz-effective').textContent = ev.b && ev.b.tz.offset !== ev.a.tz.offset
      ? `In force: ${name(ev.a)} on date A, ${name(ev.b)} on date B` : `In force: ${name(ev.a)}`;
  }
  // Controls that do not apply to this dial type are out of the way.
  $('row-wall').hidden = d.type !== 1;
  $('row-plane').hidden = d.type !== 4;
  $('row-gnomon').hidden = d.type === 3;
  $('view-focus').textContent = state.focus ? 'Whole bench' : 'Focus dial';
  $('o-plane-az').textContent = d.type === 4 ? `${(d.planeAz ?? 180).toFixed(0)}°` : '—';
  $('o-plane-tilt').textContent = d.type === 4 ? `${(d.planeTilt ?? 45).toFixed(0)}°` : '—';
  $('f-gnomon').disabled = d.gnomonLock;
  if (ev) $('gnomon-correct').textContent = `(= ${ev.a.correctGnomon.toFixed(1)}° here)`;
}

export function bindControls() {
  const d = () => selected();
  const on = (id, ev, fn) => $(id).addEventListener(ev, e => { fn(e); render(); });
  on('date-a', 'change', e => { setLive(false); stopPlay(); state.dateA = isoDate(e.target.value, state.dateA); });
  on('date-b', 'change', e => state.dateB = isoDate(e.target.value, state.dateB));
  on('compare', 'change', e => state.compare = e.target.checked);
  on('clock', 'input', e => {
    setLive(false);
    if (state.playing === 'day') stopPlay();
    state.clockMin = Number(e.target.value);
    $('clock-label').textContent = fmtClockMin(state.clockMin);
  });
  $('clock').addEventListener('keydown', e => { if (e.key === 'PageUp' || e.key === 'PageDown') {
    e.preventDefault(); // an hour at a time
    e.target.value = Number(e.target.value) + (e.key === 'PageUp' ? 60 : -60);
    e.target.dispatchEvent(new Event('input'));
  } });
  on('f-name', 'input', e => { d().name = e.target.value; renderDialList(); });
  on('f-preset', 'change', e => {
    const p = PRESETS[Number(e.target.value)];
    if (!p) return;
    Object.assign(d(), { name: p.name, lat: p.lat, lon: p.lon, tz: p.tz, zone: p.zone ?? -1 });
    syncControls(); renderDialList();
  });
  const num = (id, key, lo, hi) => on(id, 'input', e => {
    const v = parseFloat(e.target.value); // NaN while the field is empty
    if (Number.isFinite(v)) d()[key] = Math.max(lo, Math.min(hi, v));
  });
  num('f-lat', 'lat', -90, 90); num('f-lon', 'lon', -180, 180); num('f-tz', 'tz', -12, 14);
  on('f-type', 'change', e => {
    const dial = d();
    dial.type = Number(e.target.value);
    // Start from an orientation the Sun can reach, unless one was chosen.
    const south = dial.lat < 0;
    if (dial.type === 1 && dial.wall === 0 && south) dial.wall = 180;
    if (dial.type === 4 && dial.planeAz === 180 && dial.planeTilt === 45) {
      dial.planeAz = south ? 0 : 180;
      // A plate tilted by the latitude contains the style; stay clear of that.
      if (Math.abs(Math.abs(dial.lat) - 45) < 15) dial.planeTilt = 20;
    }
    syncControls();
    if (state.focus) focusSelected();
  });
  on('f-zone', 'change', e => d().zone = Number(e.target.value));
  num('f-azimuth', 'azimuth', -180, 180); num('f-wall', 'wall', -180, 180);
  num('f-plane-az', 'planeAz', 0, 360); num('f-plane-tilt', 'planeTilt', 0, 90);
  num('f-tilt', 'tilt', -45, 45); num('f-magnetic', 'magnetic', -30, 30);
  on('f-magnetic-auto', 'change', e => d().magneticAuto = e.target.checked);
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
    Object.assign(d(), { azimuth: 0, tilt: 0, magnetic: 0, magneticAuto: false, gnomonLock: true });
    syncControls();
  });
  on('add-dial', 'click', () => {
    if (state.dials.length >= 6) return;
    const dial = makeDial(PRESETS[Number($('add-preset').value)]);
    state.dials.push(dial); state.selectedId = dial.id;
    state.focus = false; state.cam.dist = fitDistance(state.dials.length);
    syncControls(); renderDialList();
  });
  on('remove-dial', 'click', () => {
    if (state.dials.length <= 1) return;
    state.dials = state.dials.filter(x => x.id !== state.selectedId);
    state.selectedId = state.dials[0].id;
    state.focus = false; state.cam.dist = fitDistance(state.dials.length);
    syncControls(); renderDialList();
  });
  for (const key of Object.keys(state.show))
    on(`show-${key}`, 'change', e => state.show[key] = e.target.checked);

  on('f-penumbra', 'input', e => state.penumbra = Number(e.target.value));
  on('clock-basis', 'change', e => state.clockBasis = e.target.value);
  on('chart-metric', 'change', e => state.chartMetric = e.target.value);
}

/** Push the whole state into the page's controls. */
export function syncAll() {
  syncControls();
  renderDialList();
  $('date-a').value = state.dateA;
  $('date-b').value = state.dateB;
  $('compare').checked = state.compare;
  $('clock').value = Math.floor(state.clockMin);
  $('clock-label').textContent = fmtClockMin(Math.floor(state.clockMin));
  for (const key of Object.keys(state.show)) $(`show-${key}`).checked = state.show[key];
  $('chart-metric').value = state.chartMetric;
  $('clock-basis').value = state.clockBasis;
  $('f-penumbra').value = state.penumbra;
}
