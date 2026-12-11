// Hand-written shaders for the floor, the light beams, the pools they cast, and the alarm rings.

export const FLOOR_VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`

// The floor is the room the system stands in: dark, with a grid that only comes up where something
// is happening. Each row of the system has its own colour, light drifts across it, a slow scan
// passes over it, short runs of traffic travel along the main lines, and trouble spreads from a
// service as warm rings. Far from the map it dissolves into the sky, so it never shows an edge.
export const FLOOR_FRAG = /* glsl */ `
#define SPOTS 24
uniform vec3 uSpot[SPOTS];      // x, z, strength
uniform vec4 uSpotColor[SPOTS]; // rgb, and how much trouble (0 to 1) in a
uniform vec3 uRow[4];           // colour of each row: edge, services, data, third party
uniform vec3 uCrew;             // colour of the crew's own row, behind the system
uniform vec3 uBg;               // the sky: what the floor dissolves into
uniform vec2 uCentre;           // the middle of the map
uniform float uDim;             // 1 normal, lower while a decision is waiting
uniform float uTime;
varying vec3 vWorld;

const float CELL = 1.4;
const float MAIN = 5.6;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 2.9) * 0.15;
}

// x: how close to any grid line, y: to a line running along x, z: to a line running along z,
// w: 1 where the lines are far enough apart on screen to be drawn, 0 where they would crowd.
vec4 grid(vec2 p, float cell) {
  vec2 q = p / cell;
  vec2 w = max(fwidth(q), vec2(0.0001));
  vec2 l = 1.0 - min(abs(fract(q - 0.5) - 0.5) / w, 1.0);
  return vec4(max(l.x, l.y), l.y, l.x, smoothstep(0.5, 0.1, max(w.x, w.y)));
}

// Traffic on one line. Returns how far behind the middle of the head this point is, in floor
// units (negative in front of it), or a large number where there is nothing. The head leads and
// the tail trails behind it, whichever way this line happens to run.
float comet(float along, float lane, float speed) {
  if (hash(vec2(lane, 9.1)) < 0.38) return 99.0;
  float seed = hash(vec2(lane, 3.7));
  float dir = seed > 0.5 ? 1.0 : -1.0;
  float gap = 24.0 + seed * 26.0;
  float f = fract((along * dir - uTime * speed * (0.7 + seed)) / gap + seed * 7.0);
  return (1.0 - f) * gap - 3.0;
}
// A point of light: a small bright middle inside a wider, fainter glow. It is never drawn smaller
// than a couple of pixels (px is the size of one pixel on the floor here), so far from the camera
// it stays a soft dot instead of breaking up into squares; it dims as it is spread wider.
float glint(vec2 d, float size, float px) {
  float r = max(size, px * 1.7);
  float q = dot(d, d) / (r * r);
  return (exp(-q * 2.4) * 0.8 + exp(-q * 0.3) * 0.2) * (size / r);
}
// The tail behind a head: a soft streak that thins and fades over seven units.
float tailOf(float back, float side, float px) {
  if (back <= 0.0) return 0.0;
  float k = clamp(1.0 - back / 7.0, 0.0, 1.0);
  float w = max(0.02 + 0.07 * k, px * 0.9);
  return k * k * exp(-side * side / (w * w)) * (0.05 / w + 0.4);
}

void main() {
  vec2 p = vWorld.xz;
  float away = length(p - uCentre);
  float fade = smoothstep(175.0, 24.0, away);
  fade *= fade;
  // The size of one pixel on the floor at this point.
  float px = length(fwidth(p)) * 0.7;
  // 1 on the map itself, falling away around it.
  float onMap = smoothstep(42.0, 13.0, away);

  vec4 fine = grid(p, CELL);
  vec4 major = grid(p, MAIN);

  // Which row of the system this part of the floor belongs to.
  float z = p.y;
  vec3 row = mix(uCrew * 0.7, uRow[0], smoothstep(-12.2, -10.6, z));
  row = mix(row, uRow[1], smoothstep(-7.4, -5.6, z));
  row = mix(row, uRow[2], smoothstep(0.4, 2.2, z));
  row = mix(row, uRow[3], smoothstep(5.2, 7.0, z));
  row = mix(vec3(0.26, 0.36, 0.72), row, 0.3 + 0.7 * onMap);

  vec3 light = vec3(0.0);
  float reveal = 0.0;
  float alarm = 0.0;
  vec3 alarmColor = vec3(0.0);
  for (int i = 0; i < SPOTS; i++) {
    float s = uSpot[i].z;
    if (s <= 0.001) continue;
    float d = distance(p, uSpot[i].xy);
    float fall = smoothstep(5.4, 0.0, d);
    reveal += fall * s;
    light += uSpotColor[i].rgb * fall * fall * s;
    float hot = uSpotColor[i].a;
    if (hot > 0.01) {
      // Rings travelling outwards from a service in trouble.
      float wave = 0.5 + 0.5 * sin(d * 2.1 - uTime * 2.4);
      float reach = smoothstep(8.5, 0.6, d);
      alarm += pow(max(wave, 0.0), 6.0) * reach * hot;
      alarmColor += uSpotColor[i].rgb * reach * hot;
    }
  }
  reveal = min(reveal, 1.4);

  // Light drifting over the floor, bent by a second field so it never repeats, and broad slow
  // patches of light and dark under it.
  vec2 flow = p * 0.062 + vec2(uTime * 0.05, -uTime * 0.032);
  vec2 bend = vec2(noise(flow * 0.6 + vec2(uTime * 0.04, 3.1)), noise(flow * 0.6 + vec2(8.4, -uTime * 0.035)));
  float veil = smoothstep(0.36, 0.76, fbm(flow + (bend - 0.5) * 1.4));
  float shade = 0.5 + noise(p * 0.03 + vec2(-uTime * 0.02, uTime * 0.013));

  // Plus marks where the main lines cross, each on its own slow pulse.
  vec2 c = abs(fract(p / MAIN - 0.5) - 0.5) * MAIN;
  float plus = max(major.y * smoothstep(0.66, 0.48, c.x), major.z * smoothstep(0.66, 0.48, c.y));
  vec2 id = floor(p / MAIN + 0.5);
  float wink = 0.6 + 0.4 * sin(uTime * (0.5 + hash(id) * 0.9) + hash(id + 4.2) * 40.0);

  // A scan that crosses the floor every half minute or so, lighting the grid as it passes.
  float s = dot(p - uCentre, vec2(0.83, 0.56)) - (mod(uTime * 5.2, 170.0) - 85.0);
  float sweep = smoothstep(-12.0, 0.0, s) * smoothstep(0.8, 0.0, s);
  sweep *= sweep;

  float ca = comet(p.x, floor(p.y / MAIN + 0.5), 3.4);
  float cb = comet(p.y, floor(p.x / MAIN + 0.5) + 40.0, 2.9);
  float tails = min(tailOf(ca, c.y, px) + tailOf(cb, c.x, px), 1.0);
  float heads = glint(vec2(ca, c.y), 0.13, px) + glint(vec2(cb, c.x), 0.13, px);

  // The grid is nearly dark out in the open, comes up a little on the map, and is fully drawn only
  // where a service stands or a light falls: that contrast is what makes the lit places read.
  float lines = fine.x * fine.w * 0.26 + major.x * major.w * 0.6;
  vec3 tone = mix(vec3(0.2, 0.3, 0.62), row, 0.78);
  float shimmer = 0.6 + 0.8 * veil;

  vec3 col = vec3(0.0024, 0.0034, 0.0085) * shade + row * (0.0015 + 0.014 * reveal);
  col += row * veil * (0.002 + 0.006 * onMap + 0.03 * reveal);
  col += tone * fine.x * fine.w * (0.004 + 0.02 * onMap + 0.17 * reveal) * shimmer;
  col += tone * major.x * major.w * (0.016 + 0.05 * onMap + 0.36 * reveal) * shimmer;
  col += mix(row, vec3(1.0), 0.35) * plus * major.w * (0.03 + 0.1 * onMap + 0.5 * reveal) * wink;
  col += row * (fine.x * fine.w * 0.25 + major.x * major.w * 0.7 + plus) * sweep * (0.05 + 0.2 * onMap);
  col += mix(row, vec3(1.0), 0.15) * tails * major.w * (0.1 + 0.2 * onMap);
  col += mix(row, vec3(1.0), 0.45) * heads * major.w * (0.3 + 0.42 * onMap);
  col += light * (0.1 + lines * 0.3 + veil * 0.03);
  col += alarmColor * (0.012 + lines * 0.05) + alarmColor * alarm * (0.05 + lines * 0.3);

  // A few points of light that come up and die away, between the lines.
  vec2 cell = floor(p / 3.1);
  float seed = hash(cell + 17.0);
  vec2 off = (fract(p / 3.1) - 0.5 - (vec2(hash(cell + 3.7), hash(cell + 9.1)) - 0.5) * 0.7) * 3.1;
  float twinkle = pow(max(0.0, sin(uTime * (0.3 + 0.6 * seed) + seed * 40.0)), 8.0);
  col += mix(row, vec3(1.0), 0.25) * step(0.9, seed) * glint(off, 0.085, px) * twinkle * fine.w * (0.08 + 0.3 * onMap);

  // Nothing below zero and nothing that is not a number may leave here: the glow pass would
  // spread one bad pixel over the whole picture as a black flash.
  gl_FragColor = vec4(mix(uBg, max(col, vec3(0.0)) * uDim, fade), 1.0);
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
  float body = pow(clamp(facing, 0.0, 1.0), 1.6);  // soft silhouette, bright core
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

// While an agent is working on a service, rings of its colour climb the service, as if it were
// being read from the ground up.
export const SCAN_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPower;
uniform float uTime;
varying vec2 vUv;
void main() {
  float f = fract(vUv.y * 1.6 - uTime * 0.5);
  float ring = smoothstep(0.05, 0.0, abs(f - 0.5));
  float wash = step(f, 0.5) * pow(f * 2.0, 3.0) * 0.16;   // a faint glow just under each ring
  float ends = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
  float a = (ring + wash) * ends * uPower;
  gl_FragColor = vec4(uColor * a, a);
}`

export const NODE_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vWorld;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorld = world.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * world;
}`

// The dark part of a service: tinted glass lit from above, with an edge that glows in the
// service's own colour, or in its health colour when it is in trouble.
export const BODY_FRAG = /* glsl */ `
uniform vec3 uBase;     // the service's own faint colour
uniform vec3 uGlow;     // the same colour when healthy, the health colour when not
uniform vec3 uTint;     // colour of the agent light on it, black when none
uniform float uGain;    // hover and focus
uniform float uHeat;    // 0 healthy, about 0.45 degraded, 1 failing
uniform float uSeen;    // 0 until the crew has looked at it, then 1
uniform float uHeight;
uniform float uTime;
varying vec3 vNormalW;
varying vec3 vWorld;
void main() {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorld);
  float top = max(n.y, 0.0);
  float key = max(dot(n, normalize(vec3(-0.35, 0.82, 0.46))), 0.0);
  float fill = 0.5 + 0.5 * dot(n, normalize(vec3(0.6, 0.2, 0.7)));
  // Kept inside 0 to 1: where a face looks straight at the camera rounding can push this a hair
  // below zero, and a power of a negative number is not a number at all.
  float rim = pow(clamp(1.0 - dot(n, v), 0.0, 1.0), 2.6);
  float up = clamp(vWorld.y / uHeight, 0.0, 1.0);

  vec3 col = vec3(0.010, 0.014, 0.028) + uBase * (0.045 + 0.24 * key + 0.06 * fill + 0.07 * up);
  // Fine seams around the sides, so a large face reads as a built thing.
  float seam = smoothstep(0.045, 0.0, abs(fract(vWorld.y * 2.4 + 0.25) - 0.5)) * (1.0 - top);
  col *= 1.0 - seam * 0.4;
  // A sheen along the top edges, and the glowing edge.
  col += uBase * pow(top, 6.0) * 0.14;
  col += mix(uBase, uGlow, 0.7) * rim * (0.75 + uHeat * 0.8);
  // A service in trouble soaks up its health colour and throbs.
  float throb = 0.84 + 0.16 * sin(uTime * 3.1);
  col = mix(col, uGlow * (0.20 + 0.46 * key + 0.20 * up + 0.5 * rim) * throb, uHeat * 0.62);

  col *= mix(0.4, 1.0, uSeen) * uGain;
  col += uTint * (0.16 + 0.36 * top + 0.3 * rim);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}`

// The bright part of a service: this is what blooms.
export const GLOW_FRAG = /* glsl */ `
uniform vec3 uGlow;
uniform vec3 uTint;
uniform float uGain;
uniform float uHeat;
uniform float uSeen;
uniform float uLevel;   // this part's own brightness: parts take turns lighting up
uniform float uTime;
varying vec3 vNormalW;
varying vec3 vWorld;
void main() {
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(cameraPosition - vWorld);
  float face = 0.62 + 0.38 * max(dot(n, v), 0.0);
  float throb = 1.0 + uHeat * 0.3 * sin(uTime * 3.1);
  float power = mix(0.22, 1.2 + uHeat * 0.7, uSeen);
  // A little white in the middle of the colour, so a lit part reads as a light and not as paint.
  vec3 col = ((uGlow + vec3(0.1)) * power * face * throb * uGain + uTint * 0.3) * uLevel;
  gl_FragColor = vec4(col, 1.0);
}`

// A request on its way from one service to another: a round soft light lying on the floor with a
// short streak behind it. The quad is longer than it is wide; uShape holds its length and width in
// floor units, and the light travels towards the end where uv.x is 1.
export const TRIP_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uPower;
uniform vec2 uShape;
varying vec2 vUv;
void main() {
  vec2 d = vec2((vUv.x - 0.8) * uShape.x, (vUv.y - 0.5) * uShape.y);
  float q = dot(d, d);
  float head = exp(-q / 0.0045) + exp(-q / 0.03) * 0.3;
  float back = max(-d.x, 0.0);
  float k = clamp(1.0 - back / (uShape.x * 0.74), 0.0, 1.0);
  float w = 0.012 + 0.03 * k;
  float tail = step(d.x, 0.0) * k * k * exp(-d.y * d.y / (w * w)) * 0.42;
  float a = (head + tail) * uPower;
  gl_FragColor = vec4(uColor * a, a);
}`
