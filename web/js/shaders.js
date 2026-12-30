/* GLSL sources of the WebGL renderer. */
export const SKY_VS = `
attribute vec2 aPos;
varying vec2 vPos;
void main() { vPos = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;
export const SKY_FS = `
precision mediump float;
varying vec2 vPos;
uniform vec3 uFwd; uniform vec3 uRight; uniform vec3 uUp;
uniform vec2 uHalf; // half-extent of the image plane at unit distance
uniform vec3 uZenith; uniform vec3 uHorizon;
void main() {
  vec3 d = normalize(uFwd + uRight * vPos.x * uHalf.x + uUp * vPos.y * uHalf.y);
  gl_FragColor = vec4(mix(uHorizon, uZenith, smoothstep(0.0, 0.55, d.z)), 1.0);
}`;
export const MESH_VS = `
attribute vec3 aPos; attribute vec3 aNormal; attribute vec3 aColor; attribute float aEmissive;
uniform mat4 uMVP;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor; varying float vEmissive;
void main() {
  vWorld = aPos; vNormal = aNormal; vColor = aColor; vEmissive = aEmissive;
  gl_Position = uMVP * vec4(aPos, 1.0);
}`;
export const MESH_FS = `
precision highp float;
varying vec3 vWorld; varying vec3 vNormal; varying vec3 vColor; varying float vEmissive;
uniform vec3 uLightDir; uniform float uAmbient; uniform float uDirect; uniform float uExposure;
uniform float uIsPlate;
uniform vec3 uCentre; uniform vec3 uFoot; uniform vec3 uTip; // gnomon triangle
uniform float uRod;    // radius of the style edge / rod / body
uniform float uHead;   // radius of the head on the human dial, else 0
uniform float uFlat;   // 1 when the gnomon has a triangular web
uniform vec3 uPlateNormal;
uniform vec3 uSunA; uniform vec3 uSunB; uniform float uShadowA; uniform float uShadowB;
uniform vec4 uMoonA; uniform vec4 uMoonB; // eclipsing Moon: direction, radius (0 = none)
uniform float uPenumbra;

// Does the gnomon block the ray from a point on the plate?
bool blocked(vec3 o, vec3 dir) {
  // The style edge as a capsule: closest approach of ray and segment. Gives
  // the gnomon a thickness, so it still casts a line when edge-on to the Sun.
  vec3 seg = uTip - uFoot * (1.0 - uFlat) - uCentre * uFlat;
  vec3 start = uTip - seg;
  vec3 r = o - start;
  float e = dot(seg, seg), f = dot(seg, r), c = dot(dir, r), b = dot(dir, seg);
  float s = max((b * f - c * e) / max(e - b * b, 1e-7), 0.0);
  float t = clamp((b * s + f) / e, 0.0, 1.0);
  s = max(b * t - c, 0.0);
  if (s > 0.0 && distance(o + dir * s, start + seg * t) < uRod) return true;
  if (uHead > 0.0) {
    vec3 h = uTip - uPlateNormal * uHead - o;
    if (dot(h, dir) > 0.0 && length(cross(h, dir)) < uHead) return true;
  }
  if (uFlat < 0.5) return false;
  // Moller-Trumbore against the triangular web.
  vec3 e1 = uFoot - uCentre, e2 = uTip - uCentre;
  vec3 p = cross(dir, e2);
  float det = dot(e1, p);
  if (abs(det) < 1e-7) return false;
  vec3 tv = o - uCentre;
  float u = dot(tv, p) / det;
  vec3 q = cross(tv, e1);
  float v = dot(dir, q) / det;
  return u >= 0.0 && v >= 0.0 && u + v <= 1.0 && dot(e2, q) / det > 0.0;
}
// Unblocked share of the lamp's disc, as seen from this point of the plate.
float visibility(vec3 sun, vec4 moon) {
  vec3 o = vWorld + uPlateNormal * 0.002;
  vec3 helper = abs(sun.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 t1 = normalize(cross(sun, helper));
  vec3 t2 = cross(sun, t1);
  float seen = 0.0, total = 0.0;
  for (int i = 0; i < 32; i++) { // golden-angle spiral: equal-area samples
    float fi = float(i);
    float rad = sqrt((fi + 0.5) / 32.0), ang = fi * 2.399963;
    vec3 off = (t1 * cos(ang) + t2 * sin(ang)) * rad * 0.00465;
    if (moon.w > 0.0 && distance(sun + off, moon.xyz) < moon.w) continue;
    total += 1.0;
    if (!blocked(o, normalize(sun + off * uPenumbra))) seen += 1.0;
  }
  return total > 0.0 ? seen / total : 1.0;
}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float diffuse = max(dot(n, uLightDir), 0.0);
  float direct = uDirect * (uIsPlate > 0.5 ? step(0.001, diffuse) * (0.4 + 0.6 * diffuse) : diffuse);
  bool face = uIsPlate > 0.5 && gl_FrontFacing;
  if (face && uShadowA > 0.5) direct *= visibility(uSunA, uMoonA);
  vec3 col = vColor * (uAmbient + (1.0 - uAmbient) * direct);
  if (face && uShadowB > 0.5)
    col = mix(col, vec3(0.16, 0.60, 0.72), (1.0 - visibility(uSunB, uMoonB)) * 0.62);
  gl_FragColor = vec4(mix(col * uExposure, vColor, vEmissive), 1.0);
}`;
// Lines as screen-space quads: WebGL's own gl.LINES are 1px on most systems.
export const LINE_VS = `
attribute vec3 aPos; attribute vec3 aOther; attribute vec4 aColor; attribute float aSide;
uniform mat4 uMVP; uniform vec2 uViewport;
varying vec4 vColor;
void main() {
  vec4 a = uMVP * vec4(aPos, 1.0), b = uMVP * vec4(aOther, 1.0);
  const float NEAR = 0.12;
  vec4 a0 = a;
  if (a.w < NEAR && b.w > NEAR) a = mix(a, b, (NEAR - a.w) / (b.w - a.w));
  else if (b.w < NEAR && a.w > NEAR) b = mix(b, a0, (NEAR - b.w) / (a0.w - b.w));
  vec2 dir = (b.xy / b.w - a.xy / a.w) * uViewport;
  dir = length(dir) > 1e-6 ? normalize(dir) : vec2(1.0, 0.0);
  a.xy += vec2(-dir.y, dir.x) * aSide / uViewport * a.w;
  vColor = aColor;
  gl_Position = a;
}`;
export const LINE_FS = `
precision mediump float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`;
export const POINT_VS = `
attribute vec3 aPos; attribute vec4 aColor; attribute float aSize;
uniform mat4 uMVP;
varying vec4 vColor;
void main() { vColor = aColor; gl_Position = uMVP * vec4(aPos, 1.0); gl_PointSize = aSize; }`;
export const POINT_FS = `
precision mediump float;
varying vec4 vColor;
void main() {
  float r = length(gl_PointCoord - 0.5);
  if (r > 0.5) discard;
  gl_FragColor = vec4(vColor.rgb, vColor.a * (1.0 - smoothstep(0.38, 0.5, r)));
}`;
