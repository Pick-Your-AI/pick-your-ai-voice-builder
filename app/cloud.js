// The opening cloud: a mint murmuration of points behind the first question, ported from the
// website's marble landing (the cloud the block breaks into). Points start on a stone block's
// faces, are rounded into one body, and move like a flock: the body stretches along a turning axis,
// folds, carries waves of density through itself, and drifts on the same fBm field as the
// marble's veins. Light ripples through it from deep teal through mint and aqua to cool white.
//
// It answers the voice band's mode (the same modes as orb.js):
//   idle       a slow drift
//   listening  the flock gathers in and pulses with the microphone's level
//   thinking   it swirls, and its sparks twinkle
//   speaking   it breathes with the voice's level
// When the first answer puts a part on the bench, `condense` flows every point onto the bench's
// drawn outline (the SVG paths, projected to the screen), hands over to the drawing and fades out.
// `open` brings it back (start over, undo to the start).
//
// WebGL2 draws it; without WebGL2 a Canvas2D fallback draws fewer points. A software renderer, a
// phone or a slow device gets fewer points and a lower resolution (`budgetFor`, and a frame-time
// watchdog). Reduced motion: one still frame per mode and no morph. Paused (`setPaused`): the
// frame holds and a pending morph completes at once. Drawn only while open and the tab is visible.
//
// Pure helpers (point generation, palettes, budgets, the morph's targets) are exported for
// cloud.check.mjs; createCloud(canvas, opts) is the browser part.

// ---------- pure: random, noise ----------

/** Deterministic PRNG (mulberry32), as the landing's splat generator. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fract = (x) => x - Math.floor(x);
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// The shaders' value noise (GLSL_NOISE in the landing), in JavaScript for the static terms.
function hash(x, y, z) {
  x = fract(x * 0.3183099 + 0.1) * 17;
  y = fract(y * 0.3183099 + 0.1) * 17;
  z = fract(z * 0.3183099 + 0.1) * 17;
  return fract(x * y * z * (x + y + z));
}
/** Smooth value noise in 0..1. */
export function noise(x, y, z) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  let fx = x - ix;
  let fy = y - iy;
  let fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  fz = fz * fz * (3 - 2 * fz);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(
      l(hash(ix, iy, iz), hash(ix + 1, iy, iz), fx),
      l(hash(ix, iy + 1, iz), hash(ix + 1, iy + 1, iz), fx),
      fy,
    ),
    l(
      l(hash(ix, iy, iz + 1), hash(ix + 1, iy, iz + 1), fx),
      l(hash(ix, iy + 1, iz + 1), hash(ix + 1, iy + 1, iz + 1), fx),
      fy,
    ),
    fz,
  );
}

// ---------- pure: the points ----------

/** The stone block the flock comes from (half sizes in metres, as the landing's block). */
export const BLOCK_HALF = [1.5, 2, 1.3];
/** Floats per point: body position xyz (metres), vein (0..1), seed (0..1). */
export const POINT_FLOATS = 5;

/**
 * `count` points of the cloud's body, deterministic for a seed. Each comes from a point of the
 * stone block (on a face, area-weighted, or inside it) and keeps the stone's banding there as
 * `vein`, so the marble's bands stay legible in the cloud. The block itself is let go: the point
 * flies out along its direction from the block's heart into a soft, lumpy body, densest at the
 * core and thinning to wisps (a flock has no corners), shifted a little on a slow curl.
 */
export function makePoints(count, seed = 7) {
  const rand = rng(seed);
  const [hx, hy, hz] = BLOCK_HALF;
  const faces = [
    [hy * hz, 0], // ±x
    [hx * hz, 1], // ±y
    [hx * hy, 2], // ±z
  ];
  const total = faces.reduce((s, [a]) => s + 2 * a, 0);
  const out = new Float32Array(count * POINT_FLOATS);
  for (let i = 0; i < count; i += 1) {
    // A face, by area, then a point on it; two in five then sink inside the stone.
    let pick = rand() * total;
    let axis = 2;
    for (const [area, ax] of faces) {
      if (pick < 2 * area) {
        axis = ax;
        break;
      }
      pick -= 2 * area;
    }
    const p = [(rand() * 2 - 1) * hx, (rand() * 2 - 1) * hy, (rand() * 2 - 1) * hz];
    p[axis] = (rand() < 0.5 ? -1 : 1) * BLOCK_HALF[axis];
    if (rand() < 0.4) {
      const k = 0.3 + 0.7 * Math.sqrt(rand());
      p[0] *= k;
      p[1] *= k;
      p[2] *= k;
    }
    const [x, y, z] = p;
    const s = rand();
    // Its direction from the block's heart, bent by noise so the body is not a ball.
    let dx = x / hx + (noise(x * 0.9 + 3, y * 0.9 + 3, z * 0.9 + 3) - 0.5) * 1.4;
    let dy = y / hy + (noise(x * 0.9 + 19, y * 0.9 + 19, z * 0.9 + 19) - 0.5) * 1.4;
    let dz = z / hz + (noise(x * 0.9 + 37, y * 0.9 + 37, z * 0.9 + 37) - 0.5) * 1.4;
    const dl = Math.hypot(dx, dy, dz) + 1e-4;
    dx /= dl;
    dy /= dl;
    dz /= dl;
    // How far out: densest at the core, lumpy at the rim.
    const lump = 0.75 + 0.5 * noise(dx * 1.7 + 5, dy * 1.7 + 5, dz * 1.7 + 5);
    const reach = 2.1 * lump * Math.pow(rand(), 0.6);
    const cs = s * 7;
    const curl = 0.35;
    const qx = dx * reach * 1.25 + (noise(x * 1.3 + cs, y * 1.3, z * 1.3) - 0.5) * curl;
    const qy = dy * reach * 0.85 + (noise(x * 1.3 + 17, y * 1.3 + cs, z * 1.3) - 0.5) * curl;
    const qz = dz * reach * 1.05 + (noise(x * 1.3 + 31, y * 1.3, z * 1.3 + cs) - 0.5) * curl;
    // Marble bands: sheets leaning through the block, warped by fBm.
    const warp =
      noise(x * 0.8, y * 0.8, z * 0.8) * 0.5 +
      noise(x * 1.6 + 3.1, y * 1.6 + 3.1, z * 1.6 + 3.1) * 0.25 +
      noise(x * 3.2 + 6.2, y * 3.2 + 6.2, z * 3.2 + 6.2) * 0.125;
    const vein = 0.5 + 0.5 * Math.sin((x * 0.9 + y * 1.6 + z * 0.7) * 2.2 + warp * 7);
    const o = i * POINT_FLOATS;
    out[o] = qx;
    out[o + 1] = qy;
    out[o + 2] = qz;
    out[o + 3] = vein;
    out[o + 4] = s;
  }
  // The noise leans the body a little: centre it again, so it sits on its anchor.
  for (let k = 0; k < 3; k += 1) {
    let mean = 0;
    for (let o = k; o < out.length; o += POINT_FLOATS) mean += out[o];
    mean /= count || 1;
    for (let o = k; o < out.length; o += POINT_FLOATS) out[o] -= mean;
  }
  return out;
}

// ---------- pure: palettes and budgets ----------

/**
 * The brand's mint, per page theme, as sRGB hex: `ramp` runs from the flock's veils (troughs,
 * veins) to its crests; `spark` is the few twinkling points; `ink` is what the points turn into as
 * they become the bench's outline. Dark: deep teal, teal, mint (#69e5bd), aqua, cool white, adding
 * light. Light paper: a darker mint ramp drawn over the paper, every stop at least 3:1 on it.
 */
export const PALETTES = {
  // Brand kit palette: the page backgrounds and the teal/mint scale (kit decision 0001).
  dark: {
    bg: '#080e16',
    ramp: ['#115e59', '#28b899', '#69e5bd', '#5eead4'],
    spark: '#f0fdfa',
    ink: '#69e5bd',
    cover: 0.75, // mostly over, a little added: glowing points add light
    halo: 0.03,
  },
  light: {
    bg: '#f4f8f7',
    ramp: ['#0e846a', '#13775e', '#0f766e', '#115e59'],
    spark: '#042f2e',
    ink: '#13775e',
    cover: 1, // plain ink over paper
    halo: 0.035,
  },
};
export const paletteFor = (theme) => PALETTES[theme === 'light' ? 'light' : 'dark'];

/** '#rrggbb' → [r, g, b] in 0..1 (sRGB). */
export function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * How much to draw: points, a cap on the device pixel ratio and a frame rate. Phones and small
 * screens, software WebGL and the Canvas2D fallback get fewer points and a lower resolution.
 */
export function budgetFor({ width = 1920, dpr = 1, software = false, webgl = true } = {}) {
  if (!webgl) return { points: 1400, dpr: 1, fps: 30 };
  if (software) return { points: 4000, dpr: 1, fps: 30 };
  if (width < 700) return { points: 6000, dpr: Math.min(dpr, 1.5), fps: 60 };
  return { points: 16000, dpr: Math.min(dpr, 2), fps: 60 };
}

// ---------- pure: the morph's targets ----------

/**
 * Polylines of an SVG path's `d` (flat [x0, y0, x1, y1, …] arrays): M, L, H, V and Z, absolute and
 * relative. Curves and arcs contribute their end points, which is enough for the iso kit's paths
 * (straight segments and finely stepped curves).
 */
export function pathPolylines(d) {
  const lines = [];
  const tokens = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const ARGS = { M: 2, L: 2, H: 1, V: 1, Z: 0, C: 6, S: 4, Q: 4, T: 2, A: 7 };
  let line = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) break;
    const up = cmd.toUpperCase();
    const rel = cmd !== up;
    if (!(up in ARGS)) break;
    if (up === 'Z') {
      if (line) line.push(sx, sy);
      x = sx;
      y = sy;
      line = null;
      continue;
    }
    if (i + ARGS[up] > tokens.length) break;
    const args = Array.from({ length: ARGS[up] }, num);
    if (up === 'H') x = (rel ? x : 0) + args[0];
    else if (up === 'V') y = (rel ? y : 0) + args[0];
    else {
      x = (rel ? x : 0) + args[ARGS[up] - 2];
      y = (rel ? y : 0) + args[ARGS[up] - 1];
    }
    if (up === 'M') {
      line = [x, y];
      lines.push(line);
      sx = x;
      sy = y;
      cmd = rel ? 'l' : 'L'; // further pairs after M are lines
    } else {
      if (!line) {
        line = [sx, sy];
        lines.push(line);
      }
      line.push(x, y);
    }
  }
  return lines.filter((l) => l.length >= 4);
}

/**
 * Where each of `count` points lands on the bench's outline. `shapes` are groups of SVG `d`
 * strings in the drawing's user units, each with the `matrix` ([a, b, c, d, e, f], a screen CTM)
 * that maps it to the viewport. The paths are mapped first, then the points spread evenly by
 * on-screen length (one per equal stretch, at random inside it). Returns [x, y] pairs, css px.
 */
export function footprintTargets(shapes, count, seed = 11) {
  const out = new Float32Array(count * 2);
  const segs = []; // x0, y0, x1, y1, length before it
  let total = 0;
  for (const { paths, matrix } of shapes) {
    const [a, b, c, d, e, f] = matrix;
    for (const path of paths)
      for (const l of pathPolylines(path))
        for (let k = 0; k + 3 < l.length; k += 2) {
          const x0 = a * l[k] + c * l[k + 1] + e;
          const y0 = b * l[k] + d * l[k + 1] + f;
          const x1 = a * l[k + 2] + c * l[k + 3] + e;
          const y1 = b * l[k + 2] + d * l[k + 3] + f;
          const len = Math.hypot(x1 - x0, y1 - y0);
          if (!(len > 0)) continue;
          segs.push(x0, y0, x1, y1, total);
          total += len;
        }
  }
  if (!total || !count) return out;
  const rand = rng(seed);
  let s = 0;
  for (let i = 0; i < count; i += 1) {
    const at = ((i + rand()) / count) * total;
    while (s + 5 < segs.length && segs[s + 9] <= at) s += 5;
    const end = s + 5 < segs.length ? segs[s + 9] : total;
    const t = Math.min(1, (at - segs[s + 4]) / Math.max(1e-9, end - segs[s + 4]));
    out[i * 2] = segs[s] + (segs[s + 2] - segs[s]) * t;
    out[i * 2 + 1] = segs[s + 1] + (segs[s + 3] - segs[s + 1]) * t;
  }
  return out;
}

// ---------- the flock's motion, per mode ----------

const MODES = ['idle', 'listening', 'thinking', 'speaking'];
// speed: the flock's clock; spin: turns per second round the vertical; body: its size; listen and
// voice: how much the mic or the voice's level pulses it; bright: lift of the colour; twinkle.
const PARAMS = {
  idle: { speed: 0.32, spin: 0.035, body: 1, listen: 0, voice: 0, bright: 0, twinkle: 0.3 },
  listening: {
    speed: 0.42,
    spin: 0.05,
    body: 0.8,
    listen: 1,
    voice: 0,
    bright: 0.15,
    twinkle: 0.4,
  },
  thinking: { speed: 0.6, spin: 0.22, body: 0.9, listen: 0, voice: 0, bright: 0.1, twinkle: 1 },
  speaking: { speed: 0.4, spin: 0.05, body: 1, listen: 0, voice: 1, bright: 0.12, twinkle: 0.5 },
};
const KEYS = Object.keys(PARAMS.idle);
const MODE_TAU = 0.6; // s, mode cross-fade
const MORPH_S = 1.7; // gather, then flow onto the bench's outline
const AIM_AT = 0.2; // of the morph: aim again, before the points leave the knot (at 0.3)
const REVEAL_AT = 0.8; // of the morph: the drawing starts to fade in under the points
const HOLD_S = 0.2; // the points hold the outline a moment once landed
const FADE_S = 0.7; // then fade (cloud.css matches it)
const STILL_T = 3.1; // the flock clock of the reduced-motion frame
const YAW = 0.62; // the landing camera's angle round the block
const CAMERA = 13.4; // and its distance (m)
const RADIUS_M = 2.7; // the cloud's reach (m), mapped onto the anchor's radius

function follow(value, target, dt, attack, decay) {
  const tau = target > value ? attack : decay;
  return value + (target - value) * (1 - Math.exp(-dt / tau));
}
const clampLevel = (fn) => {
  const v = Number(fn?.());
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
};

// ---------- WebGL2 ----------

const VERT = `#version 300 es
precision highp float;
in vec4 aQ;      // body position (m), vein
in float aSeed;
in vec2 aTarget; // where it lands on the bench (css px, viewport)
uniform vec2 uView;
uniform float uDpr;
uniform vec3 uFrame; // centre (css px), radius (css px)
uniform float uT, uSpin, uFlow, uBody, uBright, uTwinkle, uPhase, uMorph, uHalo, uMinSize;
uniform vec2 uShift, uGoal;
uniform float uDot;
uniform vec4 uKeep[4];
uniform vec3 uRamp[4];
uniform vec3 uSpark, uInk;
uniform float uHaloAlpha;
out vec3 vCol;
out float vAlpha;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
vec3 noise3(vec3 p) { return vec3(noise(p), noise(p + 17.0), noise(p + 31.0)); }
// The veins' fBm (three octaves, each twice as fine and half as strong).
vec3 flowWarp(vec3 p) {
  vec3 q = p * 0.7 + vec3(0.6, 1.0, -0.4) * uFlow;
  vec3 w = noise3(q) * 0.5 + noise3(q * 2.03 + 0.37) * 0.25 + noise3(q * 4.11 + 0.71) * 0.125;
  return w / 0.875 - 0.5;
}
vec3 rotY(vec3 v, float a) { float c = cos(a), s = sin(a); return vec3(c * v.x + s * v.z, v.y, -s * v.x + c * v.z); }
void main() {
  float T = uT;
  vec3 q = aQ.xyz * uBody;
  // A murmuration: one body that stretches along a turning axis, folds, and carries waves of
  // density through itself, every point wandering a little on its own.
  vec3 ax = normalize(vec3(cos(T * 0.53), 0.35 * sin(T * 0.71), sin(T * 0.53)));
  q += ax * dot(q, ax) * (0.42 * sin(T * 0.9) + 0.15);
  q = rotY(q, q.y * 0.85 * sin(T * 0.62 + 1.3));
  vec3 wd = normalize(vec3(sin(T * 0.31 + 0.4), 0.45, cos(T * 0.31 + 0.4)));
  float ph = dot(q, wd) * 2.4 - T * 2.4;
  q += wd * 0.28 * sin(ph);
  q += (noise3(aQ.xyz * 2.1 + T * 0.8) - 0.5) * 0.2;
  float h = clamp(aQ.y / 4.0 + 0.5, 0.0, 1.0);
  vec3 c = vec3(0.35 * sin(T * 0.47), 0.25 * sin(T * 0.61 + 0.8), 0.3 * sin(T * 0.39 + 2.0))
    + rotY(q, 1.1 * (0.55 + 0.45 * h) + uSpin);
  // The same fBm that moves the veins carries the cloud: a slow drift.
  c += flowWarp(c * 0.6 + vec3(0.0, uFlow * 3.0, 0.0)) * 0.36;
  // The landing's camera: turned round the block, in perspective.
  vec3 v = rotY(c, ${YAW.toFixed(3)});
  float persp = ${CAMERA.toFixed(1)} / (${CAMERA.toFixed(1)} - v.z);
  // The morph's first part: the flock gathers into a tight, bright knot over the bench's middle.
  float gather = smoothstep(0.0, 0.45, uMorph);
  float pxm = uFrame.z / ${RADIUS_M.toFixed(2)} * mix(1.0, 0.2, gather);
  vec2 s = mix(uFrame.xy, uGoal + uShift, gather) + vec2(v.x, -v.y) * pxm * persp;

  // Colour: deep teal veils in the troughs and veins, mint to aqua on the crests.
  float shimmer = 0.5 + 0.5 * cos(ph);
  float g = clamp(0.5 * smoothstep(0.05, 0.6, aQ.w) + 0.7 * shimmer - 0.1 + uBright, 0.0, 1.0);
  vec3 col = mix(uRamp[0], uRamp[1], smoothstep(0.0, 0.4, g));
  col = mix(col, uRamp[2], smoothstep(0.35, 0.7, g));
  col = mix(col, uRamp[3], smoothstep(0.65, 1.0, g));
  float alpha = mix(0.3, 0.95, g);
  // A few points are sparks, each twinkling at its own pace.
  if (aSeed > 0.97) {
    col = uSpark;
    alpha = 0.75 + 0.25 * uTwinkle * sin(uPhase * (2.0 + 3.0 * fract(aSeed * 31.0)) + aSeed * 40.0);
  }
  float size = max(mix(0.024, 0.05, fract(aSeed * 13.7)) * pxm * persp, uMinSize)
    * mix(1.0, 2.2, gather);
  if (uHalo > 0.5) {
    size *= 6.0;
    alpha = uHaloAlpha;
  }
  // Text keeps its contrast: the cloud thins out behind the question and the voice band.
  for (int k = 0; k < 4; k++) {
    vec4 r = uKeep[k];
    if (r.z <= r.x) continue;
    float d = max(max(r.x - s.x, s.x - r.z), max(r.y - s.y, s.y - r.w));
    alpha *= mix(0.1, 1.0, smoothstep(-6.0, 30.0, d));
  }
  // ...then each point flows out onto its place on the bench's outline, a little staggered,
  // curling as it goes, and takes the drawing's colour.
  if (uMorph > 0.0) {
    col = mix(col, uSpark, gather * 0.35);
    float m = clamp((uMorph - 0.3) / 0.7 * 1.4 - fract(aSeed * 3.3) * 0.4, 0.0, 1.0);
    m = m * m * (3.0 - 2.0 * m);
    vec2 t = aTarget + uShift;
    float a = m * (1.0 - m) * 3.2; // a curl on the way: none as it leaves the knot or lands
    vec2 d = (s - t) * (1.0 - m);
    s = t + vec2(cos(a) * d.x - sin(a) * d.y, sin(a) * d.x + cos(a) * d.y);
    size = mix(size, uDot, m);
    col = mix(col, uInk, m * 0.85);
    alpha = uHalo > 0.5 ? alpha * (1.0 - m) : mix(alpha, 0.95, m);
  }
  gl_Position = vec4(s / uView * 2.0 - 1.0, 0.0, 1.0) * vec4(1.0, -1.0, 1.0, 1.0);
  gl_PointSize = clamp(size, 1.0, uHalo > 0.5 ? 96.0 : 24.0) * uDpr;
  vCol = col;
  vAlpha = alpha;
}`;
const FRAG = `#version 300 es
precision mediump float;
in vec3 vCol;
in float vAlpha;
uniform float uCover;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord * 2.0 - 1.0;
  float r = dot(d, d);
  if (r > 1.0) discard;
  float a = vAlpha * exp(-r * 3.0);
  outColor = vec4(vCol * a, a * uCover);
}`;

function glRenderer(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'low-power',
  });
  if (!gl) return null;
  // The driver compiles in the background (KHR_parallel_shader_compile): `ready()` is polled once
  // a frame and nothing asks for the program's state before it is done, so start-up never waits
  // on the compiler.
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  const shader = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.bindAttribLocation(prog, 0, 'aQ');
  gl.bindAttribLocation(prog, 1, 'aSeed');
  gl.bindAttribLocation(prog, 2, 'aTarget');
  gl.linkProgram(prog);
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  const u = {};
  const vao = gl.createVertexArray();
  const pointBuf = gl.createBuffer();
  const targetBuf = gl.createBuffer();
  gl.bindVertexArray(vao);
  const attr = (loc, size, stride, offset, buf) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
  };
  attr(0, 4, POINT_FLOATS * 4, 0, pointBuf);
  attr(1, 1, POINT_FLOATS * 4, 16, pointBuf);
  attr(2, 2, 8, 0, targetBuf);
  gl.bindVertexArray(null);
  let status = 'compiling'; // compiling | ready | failed
  let count = 0;
  return {
    kind: 'webgl2',
    renderer,
    software: /swiftshader|llvmpipe|software|basic render|softpipe/i.test(renderer),
    /** 'compiling' until the driver is done, then 'ready' or 'failed'. */
    ready() {
      if (status !== 'compiling') return status;
      if (parallel && !gl.getProgramParameter(prog, parallel.COMPLETION_STATUS_KHR)) return status;
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return (status = 'failed');
      const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i += 1) {
        const name = gl.getActiveUniform(prog, i).name.replace(/\[0\]$/, '');
        u[name] = gl.getUniformLocation(prog, name);
      }
      return (status = 'ready');
    },
    setPoints(points) {
      count = points.length / POINT_FLOATS;
      gl.bindBuffer(gl.ARRAY_BUFFER, pointBuf);
      gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(count * 2), gl.DYNAMIC_DRAW);
    },
    setTargets(targets) {
      gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, targets);
    },
    draw(f, drawn) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform2f(u.uView, f.width, f.height);
      gl.uniform1f(u.uDpr, f.dpr);
      gl.uniform3f(u.uFrame, f.cx, f.cy, f.radius);
      gl.uniform1f(u.uT, f.t);
      gl.uniform1f(u.uSpin, f.spin);
      gl.uniform1f(u.uFlow, f.flow);
      gl.uniform1f(u.uBody, f.body);
      gl.uniform1f(u.uBright, f.bright);
      gl.uniform1f(u.uTwinkle, f.twinkle);
      gl.uniform1f(u.uPhase, f.phase);
      gl.uniform1f(u.uMorph, f.morph);
      gl.uniform1f(u.uMinSize, f.minSize);
      gl.uniform2f(u.uShift, f.shift[0], f.shift[1]);
      gl.uniform2f(u.uGoal, f.goal[0], f.goal[1]);
      gl.uniform1f(u.uDot, f.dot);
      gl.uniform4fv(u.uKeep, f.keep);
      gl.uniform3fv(u.uRamp, f.ramp);
      gl.uniform3fv(u.uSpark, f.spark);
      gl.uniform3fv(u.uInk, f.ink);
      gl.uniform1f(u.uCover, f.cover);
      gl.uniform1f(u.uHaloAlpha, f.halo);
      const n = Math.min(count, drawn);
      // Soft halos of light first (one point in eight, six times the size), then the points.
      gl.uniform1f(u.uHalo, 1);
      gl.drawArrays(gl.POINTS, 0, Math.round(n / 8));
      gl.uniform1f(u.uHalo, 0);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.bindVertexArray(null);
    },
  };
}

// ---------- Canvas2D fallback: the same flock, fewer points, square dots ----------

function canvasRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  let points = new Float32Array(0);
  let targets = new Float32Array(0);
  const hex = (c) =>
    `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`;
  return {
    kind: 'canvas2d',
    renderer: 'canvas2d',
    software: true,
    ready: () => 'ready',
    setPoints(p) {
      points = p;
      targets = new Float32Array((p.length / POINT_FLOATS) * 2);
    },
    setTargets(t) {
      targets = t;
    },
    draw(f, drawn) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0);
      ctx.globalCompositeOperation = f.cover < 1 ? 'lighter' : 'source-over';
      const ramp = [0, 1, 2, 3].map((i) => hex(f.ramp.slice(i * 3, i * 3 + 3)));
      const ink = hex(f.ink);
      const T = f.t;
      const ax = [Math.cos(T * 0.53), 0.35 * Math.sin(T * 0.71), Math.sin(T * 0.53)];
      const al = Math.hypot(...ax);
      const stretch = 0.42 * Math.sin(T * 0.9) + 0.15;
      const fold = 0.85 * Math.sin(T * 0.62 + 1.3);
      const wd = [Math.sin(T * 0.31 + 0.4), 0.45, Math.cos(T * 0.31 + 0.4)];
      const wl = Math.hypot(...wd);
      const gather = smooth(0, 0.45, f.morph);
      const pxm = (f.radius / RADIUS_M) * (1 - 0.8 * gather);
      const ox = f.cx + (f.goal[0] + f.shift[0] - f.cx) * gather;
      const oy = f.cy + (f.goal[1] + f.shift[1] - f.cy) * gather;
      const cy = Math.cos(YAW);
      const sy = Math.sin(YAW);
      const n = Math.min(points.length / POINT_FLOATS, drawn);
      for (let i = 0; i < n; i += 1) {
        const o = i * POINT_FLOATS;
        let x = points[o] * f.body;
        let y = points[o + 1] * f.body;
        let z = points[o + 2] * f.body;
        const seed = points[o + 4];
        const along = (x * ax[0] + y * ax[1] + z * ax[2]) / (al * al);
        x += ax[0] * along * stretch;
        y += ax[1] * along * stretch;
        z += ax[2] * along * stretch;
        const fa = y * fold;
        [x, z] = [Math.cos(fa) * x + Math.sin(fa) * z, -Math.sin(fa) * x + Math.cos(fa) * z];
        const ph = ((x * wd[0] + y * wd[1] + z * wd[2]) / wl) * 2.4 - T * 2.4;
        const wave = 0.28 * Math.sin(ph);
        x += (wd[0] / wl) * wave;
        y += (wd[1] / wl) * wave;
        z += (wd[2] / wl) * wave;
        const h = Math.min(1, Math.max(0, points[o + 1] / 4 + 0.5));
        const sw = 1.1 * (0.55 + 0.45 * h) + f.spin;
        const rx = Math.cos(sw) * x + Math.sin(sw) * z;
        const rz = -Math.sin(sw) * x + Math.cos(sw) * z;
        x = rx + 0.35 * Math.sin(T * 0.47);
        y += 0.25 * Math.sin(T * 0.61 + 0.8);
        z = rz + 0.3 * Math.sin(T * 0.39 + 2.0);
        const drift = noise(x * 0.42 + f.flow * 0.42, y * 0.42 + f.flow * 2.5, z * 0.42) - 0.5;
        x += drift * 0.36;
        y -= drift * 0.2;
        const vx = cy * x + sy * z;
        const vz = -sy * x + cy * z;
        const persp = CAMERA / (CAMERA - vz);
        let sx = ox + vx * pxm * persp;
        let syy = oy - y * pxm * persp;
        const g = Math.min(
          1,
          Math.max(0, 0.5 * smooth(0.05, 0.6, points[o + 3]) + 0.35 + 0.35 * Math.cos(ph) - 0.1),
        );
        let alpha = 0.3 + 0.65 * g;
        let size = Math.max(f.minSize, (0.024 + 0.026 * fract(seed * 13.7)) * pxm * persp * 1.2);
        let color = ramp[Math.min(3, Math.floor(g * 4))];
        if (f.morph > 0) {
          let m = Math.min(1, Math.max(0, ((f.morph - 0.3) / 0.7) * 1.4 - fract(seed * 3.3) * 0.4));
          m = m * m * (3 - 2 * m);
          const tx = targets[i * 2] + f.shift[0];
          const ty = targets[i * 2 + 1] + f.shift[1];
          sx = tx + (sx - tx) * (1 - m);
          syy = ty + (syy - ty) * (1 - m);
          size += (f.dot - size) * m;
          alpha += (0.95 - alpha) * m;
          if (m > 0.5) color = ink;
        }
        const keep = f.keep;
        for (let k = 0; k < 16; k += 4) {
          if (keep[k + 2] <= keep[k]) continue;
          const d = Math.max(keep[k] - sx, sx - keep[k + 2], keep[k + 1] - syy, syy - keep[k + 3]);
          alpha *= 0.1 + 0.9 * smooth(-6, 30, d);
        }
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.fillRect(sx - size / 2, syy - size / 2, size, size);
      }
      ctx.globalAlpha = 1;
    },
  };
}

// ---------- the engine: motion, morph and drawing, in a worker or on the page ----------

const raf = (cb) =>
  globalThis.requestAnimationFrame
    ? globalThis.requestAnimationFrame(cb)
    : setTimeout(() => cb(performance.now()), 16);
const caf = (id) =>
  globalThis.cancelAnimationFrame ? globalThis.cancelAnimationFrame(id) : clearTimeout(id);

/**
 * The cloud's engine on a canvas: the page's, or an OffscreenCanvas in cloud.worker.js. `init`:
 * { width, height, dpr, theme, reduced, gl } (gl: false skips WebGL). It takes the host's
 * messages (see createCloud) and reports back through `emit`:
 *   ready { renderer, points, dpr }  drawing can start; degraded { points, dpr } when slow
 *   aim      the morph wants fresh targets (the bench may have re-fitted meanwhile)
 *   reveal   the drawing should start to appear under the points
 *   fade     the points are on the outline: fade the canvas out
 *   done     the hand-over is over; nothing is drawn until the next open
 *   failed   nothing can draw on this canvas
 * Returns the message handler, or null when nothing can draw.
 */
export function cloudEngine(canvas, init, emit) {
  let gfx = (init.gl !== false && glRenderer(canvas)) || canvasRenderer(canvas);
  if (!gfx) {
    emit({ type: 'failed' });
    return null;
  }
  const page = {
    width: init.width,
    height: init.height,
    dpr: init.dpr,
    theme: init.theme,
    reduced: init.reduced,
    paused: false,
    hidden: false,
    mode: 'idle',
    mic: 0,
    voice: 0,
    rect: null,
    keep: new Float32Array(16),
  };
  const budget = budgetFor({
    width: page.width,
    dpr: page.dpr,
    software: gfx.kind === 'webgl2' && gfx.software,
    webgl: gfx.kind === 'webgl2',
  });
  let dprCap = budget.dpr;
  let drawn = budget.points;
  const points = new Float32Array(budget.points * POINT_FLOATS);
  let made = 0;
  let ready = false;
  // Points are made in slices (each with its own seed, so the cloud is the same on every load)
  // and handed over once the shaders are compiled: nothing here blocks for long.
  function prepare() {
    if (ready) return true;
    if (!gfx) return false;
    const slice = Math.min(2000, budget.points - made);
    if (slice > 0) {
      points.set(makePoints(slice, 7 + made), made * POINT_FLOATS);
      made += slice;
    }
    if (made < budget.points) return false;
    const status = gfx.ready();
    if (status === 'failed') {
      gfx = null;
      emit({ type: 'failed' });
      return false;
    }
    if (status !== 'ready') return false;
    gfx.setPoints(points);
    ready = true;
    resize();
    emit({ type: 'ready', renderer: gfx.renderer, points: drawn, dpr: canvas.width / page.width });
    return true;
  }
  const warm = () => prepare() || !gfx || setTimeout(warm, 16);
  warm();

  const weights = { idle: 1, listening: 0, thinking: 0, speaking: 0 };
  const p = { ...PARAMS.idle };
  const env = { mic: 0, voice: 0 };
  let clock = STILL_T; // the flock's time
  let spin = 0;
  let flow = 0;
  let phase = 0;
  let state = 'closed'; // closed | open | condensing
  let morph = 0;
  let morphAt = 0;
  let fading = 0;
  let sent = {}; // the morph's events, each sent once
  let shiftFrom = null;
  let goal = [0, 0];
  let held = null; // the body's place while it condenses, kept from before the answer re-laid out
  let frame = 0;
  let last = 0;
  let lastDraw = 0;
  let palette = null;
  const deltas = [];
  let degraded = 0;

  function setPalette() {
    const pal = paletteFor(page.theme);
    palette = {
      ramp: pal.ramp.flatMap(rgbOf),
      spark: rgbOf(pal.spark),
      ink: rgbOf(pal.ink),
      cover: pal.cover,
      halo: pal.halo,
      minSize: pal.cover < 1 ? 1 : 1.4, // ink dots on paper need a little more size to read
      dot: pal.cover < 1 ? 1.8 : 2, // a landed point, drawing the bench's outline
    };
  }
  setPalette();

  function resize() {
    const dpr = Math.min(page.dpr, dprCap);
    const w = Math.max(1, Math.round(page.width * dpr));
    const h = Math.max(1, Math.round(page.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  /** Where the body sits: centred on the anchor, filling most of it. */
  function place() {
    if (held) return held;
    const vw = page.width;
    const vh = page.height;
    const r = page.rect ?? { left: 0, top: 0, width: vw, height: vh };
    // On a narrow screen it may reach past the anchor a little.
    const radius = Math.max(
      Math.min(r.width * 0.42, r.height * 0.6),
      Math.min(vw * 0.4, vh * 0.24, r.width * 0.6),
    );
    // Horizontally it centres on the page's own axis when one is given (the line the reply is
    // centred on), so the cloud and the reply below it share one centre.
    const cx = page.axis ?? r.left + r.width / 2;
    return { cx, cy: r.top + r.height / 2, radius };
  }
  function uniforms() {
    const vw = page.width;
    const r = shiftFrom && page.rect;
    const level = env.mic * p.listen + env.voice * p.voice;
    return {
      width: vw,
      height: page.height,
      dpr: canvas.width / vw,
      ...place(),
      t: clock,
      spin,
      flow,
      phase,
      body: p.body * (1 + 0.22 * env.mic * p.listen + 0.14 * env.voice * p.voice),
      bright: p.bright + 0.35 * level,
      twinkle: p.twinkle,
      morph,
      shift: r ? [r.left - shiftFrom[0], r.top - shiftFrom[1]] : [0, 0],
      goal,
      keep: page.keep,
      ...palette,
    };
  }

  function draw() {
    if (ready && gfx && state !== 'closed') gfx.draw(uniforms(), drawn);
  }

  function blend() {
    for (const k of KEYS) {
      let v = 0;
      let total = 0;
      for (const m of MODES) {
        v += weights[m] * PARAMS[m][k];
        total += weights[m];
      }
      p[k] = v / (total || 1);
    }
  }

  // A device that cannot keep up gets fewer points and a lower resolution, at most twice.
  function watchdog(dt) {
    deltas.push(dt);
    if (deltas.length < 90) return;
    const sorted = [...deltas].sort((a, b) => a - b);
    deltas.length = 0;
    if (sorted[45] > 1.5 / budget.fps && degraded < 2) {
      degraded += 1;
      drawn = Math.round(drawn * 0.55);
      dprCap = 1;
      resize();
      emit({ type: 'degraded', points: drawn, dpr: canvas.width / page.width });
    }
  }

  /** Targets for the morph (css px), and where the anchor stood when they were taken. */
  function aim(targets, from) {
    if (!ready || targets.length !== (points.length / POINT_FLOATS) * 2) return;
    gfx.setTargets(targets);
    // The knot gathers over the middle of the outline.
    let gx = 0;
    let gy = 0;
    for (let i = 0; i < targets.length; i += 2) {
      gx += targets[i];
      gy += targets[i + 1];
    }
    goal = [(gx * 2) / targets.length, (gy * 2) / targets.length];
    shiftFrom = from;
  }
  function close() {
    state = 'closed';
    morph = 0;
    shiftFrom = null;
    sync();
  }

  function step(now) {
    frame = raf(step);
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    if (!prepare()) {
      if (!gfx) sync();
      return;
    }
    // A software renderer draws at its own lower rate.
    if (budget.fps < 60 && now - lastDraw < 1000 / budget.fps - 2) return;
    const fdt = lastDraw ? Math.min(0.1, (now - lastDraw) / 1000) : dt;
    lastDraw = now;
    for (const m of MODES)
      weights[m] += ((m === page.mode ? 1 : 0) - weights[m]) * (1 - Math.exp(-fdt / MODE_TAU));
    blend();
    env.mic = follow(env.mic, page.mic, fdt, 0.06, 0.35);
    env.voice = follow(env.voice, page.voice, fdt, 0.06, 0.35);
    clock += fdt * p.speed;
    spin += fdt * p.spin * Math.PI * 2;
    flow += fdt * 0.05;
    phase += fdt;
    if (state === 'condensing') {
      morphAt += fdt;
      morph = Math.min(1, morphAt / MORPH_S);
      const once = (type, when) => when && !sent[type] && (sent[type] = true) && emit({ type });
      once('aim', morph >= AIM_AT);
      once('reveal', morph >= REVEAL_AT);
      if (morph >= 1) fading += fdt;
      once('fade', fading >= HOLD_S);
      if (fading >= HOLD_S + FADE_S) {
        close();
        emit({ type: 'done' });
        return;
      }
    } else watchdog(fdt);
    draw();
  }

  function running() {
    return state !== 'closed' && gfx && !page.hidden && !page.reduced && !page.paused;
  }
  function sync() {
    if (running()) {
      if (!frame) {
        last = 0;
        lastDraw = 0;
        frame = raf(step);
      }
      return;
    }
    if (frame) caf(frame);
    frame = 0;
    if (state !== 'closed') still();
  }
  // Reduced motion or paused: the frame holds. Reduced motion shows the mode's own still frame.
  function still() {
    if (!prepare()) {
      if (gfx) setTimeout(() => state !== 'closed' && !running() && still(), 16);
      return;
    }
    if (page.reduced) {
      for (const m of MODES) weights[m] = m === page.mode ? 1 : 0;
      blend();
      env.mic = env.voice = 0;
      clock = STILL_T;
      spin = 0;
      flow = 0;
      phase = 0;
    }
    draw();
  }

  return function handle(m) {
    switch (m.type) {
      case 'set':
        Object.assign(page, m.page);
        if ('theme' in m.page) setPalette();
        if ('width' in m.page || 'height' in m.page || 'dpr' in m.page) resize();
        sync();
        break;
      case 'open':
        state = 'open';
        morph = 0;
        shiftFrom = null;
        held = null;
        sync();
        break;
      case 'condense':
        if (state === 'closed') break;
        state = 'condensing';
        morph = 0;
        morphAt = 0;
        fading = 0;
        sent = {};
        deltas.length = 0;
        aim(m.targets, m.from);
        sync();
        break;
      case 'aim':
        if (state === 'condensing') aim(m.targets, m.from);
        break;
      case 'hold':
        // The answer is about to re-lay the page out: the body stays where it is meanwhile.
        if (state !== 'closed') held = place();
        break;
      case 'close':
        held = null;
        close();
        break;
    }
  };
}

// ---------- the cloud on the page ----------

/**
 * createCloud(canvas, opts) → { setMode, open, condense, setPaused, relayout, destroy }.
 *   anchor()    the viewport rect the cloud's body fills (where the bench will stand)
 *   keepOut()   viewport rects of text to keep clear (up to four): the cloud thins out behind them
 *   micLevel(), voiceLevel()   0..1, read each frame while listening or speaking
 *   onFail()    nothing could draw the cloud after all: show what it stood in for
 * The engine runs in a worker on an OffscreenCanvas where the browser allows it (no shader
 * compile, GPU call or point generation on the page's thread), else on the page: WebGL2, then
 * Canvas2D. The canvas carries what draws it as data-renderer, data-points and data-dpr.
 */
export function createCloud(
  canvas,
  {
    anchor = () => null,
    centerX = () => null,
    keepOut = () => [],
    micLevel = () => 0,
    voiceLevel = () => 0,
    onFail = () => {},
  } = {},
) {
  const reducedQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const themeOf = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const viewport = () => ({
    width: innerWidth,
    height: innerHeight,
    dpr: globalThis.devicePixelRatio || 1,
  });
  let state = 'closed'; // closed | open | condensing
  let mode = 'idle';
  let paused = false;
  let ready = false;
  let count = 0; // points the engine draws from (targets: one per point)
  let shape = null;
  let reveal = null;
  let worker = null;
  let attempt = 0; // 0 worker, 1 WebGL2 on the page, 2 Canvas2D on the page, 3 none
  let send = () => {};
  let dirty = true;
  let hostFrame = 0;
  let levels = [0, 0];

  function onEvent(m) {
    switch (m.type) {
      case 'ready':
        ready = true;
        count = m.points;
        canvas.dataset.renderer = m.renderer;
        canvas.dataset.points = String(m.points);
        canvas.dataset.dpr = String(Math.round(m.dpr * 100) / 100);
        break;
      case 'degraded':
        canvas.dataset.points = String(m.points);
        canvas.dataset.dpr = String(Math.round(m.dpr * 100) / 100);
        break;
      case 'aim':
        sendTargets('aim');
        break;
      case 'reveal':
        revealNow();
        break;
      case 'fade':
        canvas.classList.remove('cloud-on');
        break;
      case 'done':
        hide();
        break;
      case 'failed':
        fallback();
        break;
    }
  }

  function start() {
    const init = { ...viewport(), theme: themeOf(), reduced: Boolean(reducedQuery?.matches) };
    if (attempt === 0 && canvas.transferControlToOffscreen && globalThis.Worker) {
      try {
        const off = canvas.transferControlToOffscreen();
        worker = new Worker(new URL('./cloud.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (e) => onEvent(e.data);
        worker.onerror = () => fallback();
        worker.postMessage({ type: 'init', canvas: off, ...init }, [off]);
        send = (msg, transfer = []) => worker.postMessage(msg, transfer);
        return;
      } catch {
        attempt = 1;
      }
    }
    send = cloudEngine(canvas, { ...init, gl: attempt < 2 }, onEvent) ?? (() => {});
  }
  // What drew the cloud failed: the next way, on a fresh canvas (the old one went to the worker
  // or holds a WebGL context).
  function fallback() {
    worker?.terminate();
    worker = null;
    ready = false;
    attempt += 1;
    if (attempt > 2) {
      send = () => {};
      hide();
      onFail();
      return;
    }
    const fresh = canvas.cloneNode();
    canvas.replaceWith(fresh);
    canvas = fresh;
    // An engine that cannot even start reports it at once, from inside start(): that call of
    // fallback() went on to the next way, so this one stops here.
    const at = attempt;
    start();
    if (at !== attempt) return;
    send({ type: 'set', page: { mode, paused, hidden: document.hidden } });
    dirty = true;
    if (state === 'condensing') {
      revealNow();
      hide();
    } else if (state === 'open') {
      send({ type: 'open' });
      kick();
    }
  }

  // ---------- the page side: layout, levels ----------
  function measure() {
    dirty = false;
    const a = anchor();
    const keep = new Float32Array(16);
    keepOut()
      .slice(0, 4)
      .forEach((r, k) => {
        if (r && r.width > 0 && r.height > 0) keep.set([r.left, r.top, r.right, r.bottom], k * 4);
      });
    const axis = centerX();
    return {
      rect:
        a && a.width > 0 && a.height > 0
          ? { left: a.left, top: a.top, width: a.width, height: a.height }
          : null,
      axis: Number.isFinite(axis) ? axis : null,
      keep,
    };
  }
  const listening = () =>
    state !== 'closed' &&
    !document.hidden &&
    !paused &&
    !reducedQuery?.matches &&
    (mode === 'listening' || mode === 'speaking');
  // One frame's work on the page: the layout when it changed, and the levels while they matter.
  function hostLoop() {
    hostFrame = 0;
    if (state === 'closed') return;
    const page = dirty ? measure() : {};
    if (listening()) {
      const next = [
        mode === 'listening' ? clampLevel(micLevel) : 0,
        mode === 'speaking' ? clampLevel(voiceLevel) : 0,
      ].map((v) => Math.round(v * 100) / 100);
      if (next[0] !== levels[0] || next[1] !== levels[1]) {
        levels = next;
        [page.mic, page.voice] = next;
      }
    }
    if (Object.keys(page).length) send({ type: 'set', page });
    if (listening()) kick();
  }
  function kick() {
    if (!hostFrame && state !== 'closed') hostFrame = requestAnimationFrame(hostLoop);
  }

  function sendTargets(type) {
    const page = measure();
    const targets = footprintTargets(shape?.() ?? [], count);
    send({ type: 'set', page });
    send({ type, targets, from: page.rect && [page.rect.left, page.rect.top] }, [targets.buffer]);
  }
  function revealNow() {
    const r = reveal;
    reveal = null;
    r?.();
  }
  function hide() {
    state = 'closed';
    shape = null;
    canvas.classList.remove('cloud-on', 'cloud-over');
    canvas.hidden = true;
    revealNow();
  }
  /** No morph: the drawing appears at once and the cloud goes. */
  function handOver() {
    hide();
    send({ type: 'close' });
  }

  // ---------- API ----------
  function setMode(next) {
    if (!MODES.includes(next) || next === mode) return;
    mode = next;
    levels = [0, 0];
    send({ type: 'set', page: { mode, mic: 0, voice: 0 } });
    kick();
  }
  /** Show the cloud (the opening; start over). False when nothing can draw it. */
  function open() {
    if (attempt > 2) return false;
    if (state === 'open') return true;
    state = 'open';
    shape = null;
    reveal = null;
    canvas.hidden = false;
    canvas.classList.remove('cloud-over');
    send({ type: 'open' });
    // Next frame, so the fade-in transition runs from the hidden state.
    requestAnimationFrame(() => state === 'open' && canvas.classList.add('cloud-on'));
    dirty = true;
    kick();
    return true;
  }
  /**
   * Condense into the bench and hand over: points flow onto the outline `shapeOf()` returns (a
   * list of { paths, matrix }, see footprintTargets); `onReveal` is called when the drawing should
   * appear, then the cloud fades and stops. Reduced motion, paused, a hidden tab or a cloud not
   * drawn yet: no morph, the drawing appears at once.
   */
  function condense(shapeOf, onReveal) {
    if (state !== 'open') return onReveal?.();
    shape = shapeOf;
    reveal = onReveal;
    if (reducedQuery?.matches || paused || document.hidden || !ready) return handOver();
    send({ type: 'hold' });
    state = 'condensing';
    // Over the stage while it condenses: the landed points draw over the drawing fading in.
    canvas.classList.add('cloud-over');
    // Two frames on: the bench has drawn the answer and re-fitted to it.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (state === 'condensing' && shape === shapeOf) sendTargets('condense');
      }),
    );
  }
  function setPaused(on) {
    paused = Boolean(on);
    send({ type: 'set', page: { paused } });
    if (paused && state === 'condensing') handOver();
    kick();
  }
  /** The page's layout changed (an answer, the rail, a panel): read the anchor again. */
  function relayout() {
    dirty = true;
    kick();
  }

  const onResize = () => {
    send({ type: 'set', page: viewport() });
    relayout();
  };
  addEventListener('resize', onResize, { passive: true });
  addEventListener('scroll', relayout, { passive: true, capture: true });
  const onVisibility = () => {
    send({ type: 'set', page: { hidden: document.hidden } });
    kick();
  };
  document.addEventListener('visibilitychange', onVisibility);
  const onReduced = () => {
    send({ type: 'set', page: { reduced: reducedQuery.matches } });
    if (reducedQuery.matches && state === 'condensing') handOver();
  };
  reducedQuery?.addEventListener?.('change', onReduced);
  const themer = new MutationObserver(() => send({ type: 'set', page: { theme: themeOf() } }));
  themer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  canvas.hidden = true;
  start();

  return {
    setMode,
    open,
    condense,
    setPaused,
    relayout,
    destroy() {
      cancelAnimationFrame(hostFrame);
      send({ type: 'close' });
      worker?.terminate();
      removeEventListener('resize', onResize);
      removeEventListener('scroll', relayout, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      reducedQuery?.removeEventListener?.('change', onReduced);
      themer.disconnect();
    },
  };
}
