/* The bench: dials, dates, camera and display options. */
// Zone ids index the core's zone table; the first 13 are fixed, so presets can
// use them before the module has loaded. -1 = manual offset.
export const PRESETS = [
  { name: 'Sofia', lat: 42.6977, lon: 23.3219, tz: 3 , zone: 2},
  { name: 'Madrid', lat: 40.4168, lon: -3.7038, tz: 2 , zone: 1},
  { name: 'Tarifa', lat: 36.0143, lon: -5.6044, tz: 2 , zone: 1},
  { name: 'London', lat: 51.5074, lon: -0.1278, tz: 1 , zone: 3},
  { name: 'Reykjavík', lat: 64.1466, lon: -21.9426, tz: 0 , zone: 4},
  { name: 'Cairo', lat: 30.0444, lon: 31.2357, tz: 2 , zone: 5},
  { name: 'Quito (equator)', lat: -0.1807, lon: -78.4678, tz: -5 , zone: 6},
  { name: 'Singapore (equator)', lat: 1.3521, lon: 103.8198, tz: 8 , zone: 7},
  { name: 'Sydney', lat: -33.8688, lon: 151.2093, tz: 11 , zone: 8},
  { name: 'Cape Town', lat: -33.9249, lon: 18.4241, tz: 2 , zone: 9},
  { name: 'Longyearbyen (78°N)', lat: 78.2232, lon: 15.6267, tz: 2 , zone: 10},
  { name: 'North Pole', lat: 90, lon: 0, tz: 0 , zone: 0},
  { name: 'South Pole', lat: -90, lon: 0, tz: 0 , zone: 0},
];
export const GNOMON_BASE = 0.6; // plate radius is 1.65; keeps most noon shadows on it
export const PALETTE = ['#e8a33d', '#4fc3d9', '#b48ce8', '#7fd98c', '#e87a9a', '#d9d24f'];

/* What stands around a dial: its height in whole degrees for every 2 deg of
 * compass azimuth, one character each ('#' = 0) to keep share links short.
 * '' = open country. */
export const SKYLINE_BINS = 180;
export const isSkyline = x => typeof x === 'string' && /^[#-}]{180}$/.test(x);
export const skylineHeights = dial => Array.from({ length: SKYLINE_BINS },
  (_, i) => dial.skyline ? dial.skyline.charCodeAt(i) - 35 : 0);
export const packSkyline = heights => heights.some(h => h > 0)
  ? String.fromCharCode(...heights.map(h => h + 35)) : '';

let nextId = 1;
export function setNextId(id) { nextId = id; }
export function makeDial(preset, type = 0) {
  return {
    id: nextId++, name: preset.name, lat: preset.lat, lon: preset.lon, tz: preset.tz,
    zone: preset.zone ?? -1,
    type, azimuth: 0, wall: 0, tilt: 0, magnetic: 0, magneticAuto: false, planeAz: 180, planeTilt: 45,
    gnomonLock: true, gnomonAngle: Math.abs(preset.lat),
    skyline: '',
  };
}
export const state = {
  dials: [makeDial(PRESETS[0]), makeDial(PRESETS[8])], // Sofia + Sydney
  selectedId: 1,
  dateA: '2026-06-21', dateB: '2026-12-21', compare: true, clockMin: 720,
  show: { sunpath: true, analemma: true, numerals: true, compass: true, labels: true, webgl: true, clockcurves: false, exotic: false, moon: true },
  clockBasis: 'std',
  penumbra: 1, // Sun-disc size multiplier (1 = physical)
  cam: null, // set to homeCam() below, once the bench constants exist
  focus: false, // camera on the selected dial instead of the whole bench
  chartMetric: 'eot',
  playing: null, // 'day' | 'year'
};
export const selected = () => state.dials.find(d => d.id === state.selectedId) || state.dials[0];
