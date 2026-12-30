/* Guided tour.
 * Drives the bench through each feature, highlighting the relevant
 * control. The user's scene is snapshotted and restored at the end. */
import { $ } from './util.js';
import { PRESETS, makeDial, selected, state } from './state.js';
import { wasm } from './core.js';
import { homeCam } from './scene.js';
import { render } from './render.js';
import { setLive, stopPlay } from './playback.js';
import { decodeState, encodeState } from './share.js';
import { syncAll } from './controls.js';
import { focusSelected } from './stage.js';

export const tour = { idx: -1, snapshot: null };

function tourScene() {
  state.dials = [makeDial(PRESETS[0]), makeDial(PRESETS[8])]; // Sofia + Sydney
  state.selectedId = state.dials[0].id;
  state.dateA = '2026-06-21';
  state.dateB = '2026-12-21';
  state.compare = true;
  state.clockMin = 720;
  state.show = { sunpath: true, analemma: true, numerals: true, compass: true,
                 labels: true, webgl: state.show.webgl, clockcurves: false,
                 exotic: false, moon: true };
  state.penumbra = 1;
  state.chartMetric = 'eot';
  state.focus = false;
  state.cam = homeCam();
}
/** Tour scenes with a single dial. */
function tourSolo(preset) {
  tourScene();
  state.dials = [makeDial(preset)];
  state.selectedId = state.dials[0].id;
  state.compare = false;
  state.cam = homeCam();
}

export const TOUR_STEPS = [
  {
    title: 'Welcome to the bench',
    body: 'Two sundials side by side: Sofia and Sydney. The dark shadow is ' +
      '21 June, the cyan ghost is 21 December, both at 12:00 local clock time. ' +
      'Notice Sydney\'s gnomon leans south and its noon line points south — ' +
      'southern-hemisphere dials are mirror images. Drag to orbit, scroll to zoom.',
    target: '.stage',
    apply: () => tourScene(),
  },
  {
    title: 'The dial disagrees with the clock',
    body: 'Same clock time, different shadow: apparent solar time differs from ' +
      'clock time by longitude (Sofia is west of its timezone meridian) plus ' +
      'the equation of time. The readout breaks the difference down. ' +
      'Scrub the clock slider and watch both shadows move.',
    target: '#readout',
    apply: () => { tourScene(); state.clockMin = 900; },
  },
  {
    title: 'Misalignment costs minutes',
    body: 'This dial is now rotated 15° off true north. The style no longer ' +
      'points at the celestial pole, so the reading error in the readout is ' +
      'large and varies through the day. Azimuth, tilt, wall declination and ' +
      'gnomon angle are all adjustable — "Re-align perfectly" fixes it.',
    target: '#f-azimuth',
    apply: () => { tourScene(); selected().azimuth = 15; },
  },
  {
    title: 'Magnetic north is not true north',
    body: 'The compass rose shows true north (red) and magnetic north (cyan) from ' +
      'WMM2025 / IGRF-14, by place and date: about +5.7° in Sofia today, but ' +
      '−5.5° in 1900. This Sofia dial was set up with a compass and nothing ' +
      'else, so that error is baked into its reading.',
    target: '#f-magnetic-auto',
    apply: () => { tourScene(); selected().magneticAuto = true; Object.assign(state.cam, { yaw: 0, pitch: 70 }); },
  },
  {
    title: 'A dial that reads clock time',
    body: 'The teal figure-8s are mean-time hour curves: where the nodus ' +
      'shadow tip falls at each clock hour through the year, folding in the ' +
      'equation of time and longitude. Engrave these and the dial reads ' +
      'your watch, no correction table needed.',
    target: '#show-clockcurves',
    apply: () => { tourScene(); state.show.clockcurves = true; focusSelected(); },
  },
  {
    title: 'Italian and Babylonian hours',
    body: 'Renaissance timekeeping: Italian hours count from sunset ' +
      '(24 = sunset), Babylonian from sunrise. Their lines cross the ' +
      'plate in rust and violet; read them with the tip of the shadow. ' +
      'At the equinox, noon is Italian 18, Babylonian 6.',
    target: '#show-exotic',
    apply: () => { tourScene(); state.show.exotic = true; state.dateA = '2026-09-22'; focusSelected(); },
  },
  {
    title: 'The human dial',
    body: 'An analemmatic dial: stand on today\'s date mark on the ' +
      'north-south scale and your own shadow points at the hour on the ' +
      'ellipse. Garden-sized versions are a classic. Other types: vertical ' +
      '(declining walls), equatorial, and general inclining/reclining planes.',
    target: '#f-type',
    apply: () => { tourScene(); selected().type = 3; focusSelected(); },
  },
  {
    title: 'Moon dial',
    body: 'A sundial that works at night, sort of: full-moon light casts a ' +
      'shadow, and the reading plus a correction (age in days × 48 minutes, ' +
      'the classic table) gives solar time. The readout shows the exact ' +
      'correction beside the rule of thumb.',
    target: '#moon-table',
    apply: () => {
      tourSolo(PRESETS[0]);
      state.dateA = '2024-06-22';
      state.clockMin = 23 * 60;
    },
  },
  {
    title: 'Eclipse mode',
    body: 'The bench is set to the August 2027 eclipse in Sofia. The sky ' +
      'dims and the Sun becomes a crescent, which is then what casts the ' +
      'shadow edge. "Find next eclipse here" does this for any place and date; ' +
      'press it again for the one after.',
    target: '#next-eclipse',
    apply: () => {
      tourSolo(PRESETS[0]);
      state.dateA = '2027-01-01';
      state.clockMin = 720;
      syncAll();
      $('next-eclipse').onclick();
    },
  },
  {
    title: 'Time travel: zones and field',
    body: 'London, July 1945: British Double Summer Time, UTC+2 — from the ' +
      'embedded tz database covering all 498 IANA zones back to 1899. The ' +
      'magnetic declination likewise comes from IGRF-14 back to 1900. ' +
      'Set any historical date and both follow.',
    target: '#f-zone',
    apply: () => {
      tourSolo(PRESETS[3]); // London
      state.dateA = '1945-07-01';
      state.clockMin = 720;
    },
  },
  {
    title: 'Year charts',
    body: 'Equation of time, day length, reading error, solar noon or ' +
      'declination across the year for the selected dial, with your two ' +
      'dates marked. The equation-of-time curve is why the analemma is a ' +
      'figure-8 and not a line.',
    target: '#chart',
    apply: () => { tourScene(); state.chartMetric = 'eot'; },
  },
  {
    title: 'Make it real',
    body: 'Download a true-size printable SVG plate (Roman numerals, zodiac ' +
      'curves, clock-time or exotic curves, gnomon cutting template), copy a ' +
      'share link encoding the whole bench, snapshot a PNG, or hit Live to ' +
      'follow the real Sun. That\'s the tour — your scene is restored next.',
    target: '#download-svg',
    apply: () => tourScene(),
  },
];

function tourShow(idx) {
  tour.idx = idx;
  const step = TOUR_STEPS[idx];
  step.apply();
  syncAll();
  render();
  $('tour-title').textContent = `${idx + 1} / ${TOUR_STEPS.length} · ${step.title}`;
  $('tour-body').textContent = step.body;
  $('tour-prev').disabled = idx === 0;
  $('tour-next').textContent = idx === TOUR_STEPS.length - 1 ? 'Finish' : 'Next →';
  document.querySelectorAll('.tour-spot').forEach(el => el.classList.remove('tour-spot'));
  const el = document.querySelector(step.target);
  if (el) {
    const fold = el.closest('details');
    if (fold) fold.open = true;
    el.classList.add('tour-spot');
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

export function tourStart() {
  if (!wasm) return;
  setLive(false); stopPlay();
  if (tour.snapshot) return; // already running
  tour.snapshot = encodeState();
  $('tour-card').hidden = false;
  tourShow(0);
}

export function tourEnd() {
  $('tour-card').hidden = true;
  document.querySelectorAll('.tour-spot').forEach(el => el.classList.remove('tour-spot'));
  tour.idx = -1;
  if (tour.snapshot) {
    decodeState(tour.snapshot);
    tour.snapshot = null;
    syncAll();
    render();
  }
}

/** Tour buttons and keys. */
export function bindTour() {
  $('tour').onclick = tourStart;
  $('tour-next').onclick = () =>
    tour.idx >= TOUR_STEPS.length - 1 ? tourEnd() : tourShow(tour.idx + 1);
  $('tour-prev').onclick = () => { if (tour.idx > 0) tourShow(tour.idx - 1); };
  $('tour-skip').onclick = tourEnd;
  if (document.addEventListener) document.addEventListener('keydown', e => {
    if (tour.idx < 0 || /^(INPUT|SELECT)$/.test(e.target.tagName)) return;
    if (e.key === 'Escape') tourEnd();
    else if (e.key === 'ArrowRight') $('tour-next').onclick();
    else if (e.key === 'ArrowLeft') $('tour-prev').onclick();
  });
}
