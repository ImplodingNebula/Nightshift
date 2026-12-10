// Hand-written shaders for the floor, the light beams, the pools they cast, and the alarm rings.

export const FLOOR_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`

// A grid that is almost invisible until something lights it: examined services and beam pools.
export const FLOOR_FRAG = /* glsl */ `
#define SPOTS 24
uniform vec3 uSpot[SPOTS];      // x, z, strength
uniform vec3 uSpotColor[SPOTS];
uniform float uDim;             // 1 normal, lower while a decision is waiting
uniform float uTime;
varying vec3 vWorld;

float grid(vec2 p, float cell) {
  vec2 g = abs(fract(p / cell - 0.5) - 0.5) / fwidth(p / cell);
  return 1.0 - min(min(g.x, g.y), 1.0);
}

void main() {
  vec2 p = vWorld.xz;
  float fine = grid(p, 1.4);
  float coarse = grid(p, 5.6);
  vec3 light = vec3(0.0);
  float reveal = 0.0;
  for (int i = 0; i < SPOTS; i++) {
    float s = uSpot[i].z;
    if (s <= 0.001) continue;
    float d = distance(p, uSpot[i].xy);
    float fall = smoothstep(5.2, 0.0, d);
    reveal += fall * s;
    light += uSpotColor[i] * fall * fall * s;
  }
  reveal = min(reveal, 1.4);
  float edge = smoothstep(34.0, 12.0, length(p * vec2(0.72, 1.0)));
  vec3 base = vec3(0.020, 0.030, 0.055);
  vec3 line = vec3(0.16, 0.22, 0.36);
  float lines = fine * 0.30 + coarse * 0.55;
  vec3 col = base * (0.7 + reveal * 0.9);
  col += line * lines * (0.17 + reveal * 0.8);
  col += light * (0.06 + lines * 0.22);
  col *= edge * uDim;
  gl_FragColor = vec4(col, 1.0);
}`

export const BEAM_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`

// A cone of light: brightest where you look through its thick middle, fading towards the lamp.
export const BEAM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPower;
uniform float uTime;
uniform float uFlash;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}

void main() {
  float along = 1.0 - vUv.y;                       // 0 at the lamp, 1 at the floor
  float facing = abs(dot(normalize(vNormalV), normalize(vViewDir)));
  float body = pow(facing, 1.6);                   // soft silhouette, bright core
  float reach = smoothstep(0.0, 0.16, along) * (0.35 + 0.65 * along);
  float dust = 0.78 + 0.22 * noise(vec2(vUv.x * 26.0, along * 9.0 - uTime * 0.35));
  float a = body * reach * dust * uPower * (0.30 + uFlash * 0.30);
  gl_FragColor = vec4(uColor * a, a);
}`

export const POOL_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPower;
uniform float uFlash;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float core = smoothstep(1.0, 0.0, d);
  float rim = smoothstep(0.08, 0.0, abs(d - 0.74)) * 0.55;
  float a = (core * core * 0.9 + rim) * uPower * (0.75 + uFlash * 0.6);
  gl_FragColor = vec4(uColor * a, a);
}`

export const PLAIN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

export const RING_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPhase;   // 0 to 1, one expansion
uniform float uPower;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float t = uPhase * uPhase * (3.0 - 2.0 * uPhase);          // ease in and out
  float r = mix(0.2, 0.96, t);
  float band = smoothstep(0.07, 0.0, abs(d - r));
  float a = band * smoothstep(0.0, 0.22, uPhase) * (1.0 - t) * uPower;
  gl_FragColor = vec4(uColor * a, a);
}`

export const NODE_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vLocal;
void main() {
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vLocal = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`

// Flat-shaded blocks: a bright top, darker sides, and a thin lit band so they read as objects.
export const NODE_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uTint;     // colour of the agent light on it, black when none
uniform float uGain;
uniform float uHeight;
varying vec3 vNormalW;
varying vec3 vLocal;
void main() {
  float top = max(vNormalW.y, 0.0);
  float side = 0.34 + 0.22 * abs(vNormalW.x) + 0.10 * max(vNormalW.z, 0.0);
  float shade = mix(side, 1.0, top);
  float band = smoothstep(0.06, 0.0, abs(vLocal.y / uHeight - 0.32)) * (1.0 - top) * 0.5;
  vec3 col = uColor * (shade + band) * uGain;
  col += uTint * (0.2 + 0.4 * top);
  gl_FragColor = vec4(col, 1.0);
}`
