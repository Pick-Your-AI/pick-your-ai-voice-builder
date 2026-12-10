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

// ---------- pure: what the points stand for ----------

/** How far a dimmed point (one that no longer fits the answers) still shows, of its alpha. */
export const DIM = 0.12;

/**
 * Which point is what, given the census ({ counts, kindOf, subOf }: entries per kind, then each
 * entry's kind and sub-group, see cloud-census.js) and `total` points. The first points are the
 * entries themselves, one each, in a fixed shuffled order (so any prefix the renderer draws is a
 * fair sample); the rest is the flock's dust, shared among the kinds by count^0.6 (a small kind
 * stays visible) and taking the sub-group of an entry of its kind. Null census: null (one body).
 */
export function layoutPoints(census, total, seed = 5) {
  if (!census?.kindOf?.length) return null;
  const rand = rng(seed);
  const n = census.kindOf.length;
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const byKind = census.counts.map(() => []);
  for (let e = 0; e < n; e += 1) byKind[census.kindOf[e]].push(e);
  const weights = census.counts.map((c) => Math.pow(c, 0.6));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  // The census lists each kind's entries together, in order: an entry's place in its kind.
  const first = census.counts.map((_, k) => census.counts.slice(0, k).reduce((a, b) => a + b, 0));
  const kind = new Uint8Array(total);
  const sub = new Uint8Array(total);
  const entry = new Uint8Array(total);
  const nth = new Uint16Array(total);
  for (let i = 0; i < total; i += 1) {
    let e;
    if (i < n) {
      e = order[i];
      entry[i] = 1;
    } else {
      let pick = rand() * sum;
      let k = 0;
      while (k < weights.length - 1 && pick >= weights[k]) pick -= weights[k++];
      const pool = byKind[k].length ? byKind[k] : order;
      e = pool[Math.floor(rand() * pool.length)];
    }
    kind[i] = census.kindOf[e];
    sub[i] = census.subOf[e];
    nth[i] = e - first[kind[i]];
  }
  return { kind, sub, entry, nth, entries: n };
}

/**
 * Where each kind's cluster sits in the body (metres) and how big it is: round a tilted ring, its
 * size growing with the cube root of the kind's count (volume with count).
 */
export function lobesOf(counts) {
  const max = Math.max(1, ...counts);
  return counts.map((c, k) => {
    const a = (k / counts.length) * Math.PI * 2 + 0.4;
    return {
      c: [Math.cos(a) * 1.35, Math.sin(a * 2) * 0.45, Math.sin(a) * 1.15],
      s: 0.26 + 0.3 * Math.cbrt(c / max),
    };
  });
}

/** Points `from`..`from + count` of `points` moved into their kind's cluster (in place). */
export function clusterPoints(points, from, count, layout, lobes) {
  for (let j = 0; j < count; j += 1) {
    const i = from + j;
    const lobe = lobes[layout.kind[i]];
    const o = i * POINT_FLOATS;
    // A sub-group (a family, team plans) gathers to one side of its cluster.
    const sub = layout.sub[i];
    let dx = 0;
    let dy = 0;
    let dz = 0;
    if (sub > 0) {
      const t = sub * 2.39996;
      const y = 1 - 2 * fract(sub * 0.618034);
      const r = Math.sqrt(1 - y * y);
      [dx, dy, dz] = [Math.cos(t) * r, y, Math.sin(t) * r].map((v) => v * lobe.s * 0.9);
    }
    points[o] = lobe.c[0] + dx + points[o] * lobe.s;
    points[o + 1] = lobe.c[1] + dy + points[o + 1] * lobe.s;
    points[o + 2] = lobe.c[2] + dz + points[o + 2] * lobe.s;
  }
}

/**
 * Each point's lit value for a focus ({ lit: kinds lit, sub: the sub-group a kind must be in, or
 * -1, one: the places in its kind a kind is narrowed to, or null }): 1 when it still fits, DIM
 * when not. Written into `out` at stride 3, offset 2 (the renderer's per-point [entry, lit from,
 * lit to]).
 */
export function litPoints(layout, focus, out) {
  const one = (focus?.one ?? []).map((o) => (o ? new Set(o) : null));
  for (let i = 0; i < layout.kind.length; i += 1) {
    const k = layout.kind[i];
    const need = focus?.sub?.[k] ?? -1;
    const on =
      (focus?.lit?.[k] ?? true) &&
      (need < 0 || layout.sub[i] === need) &&
      (!one[k] || one[k].has(layout.nth[i]));
    out[i * 3 + 2] = on ? 1 : DIM;
  }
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

// ---------- pure: the opening's poster ----------

/** Points the poster draws: the first of the cloud's own, so it is a fair sample of the body. */
export const POSTER_POINTS = 4000;
/** The poster's reach round the body's centre, in body radii: its box is twice this wide. */
export const POSTER_REACH = 1.3;
const POSTER_UNIT = 400; // poster units per body radius

// The shaders' value noise in single precision, as the GPU runs it: its hash multiplies values in
// the hundreds of thousands, where float32 and float64 part, and the drift follows the hash.
const f32 = Math.fround;
function hash32(x, y, z) {
  x = f32(fract(f32(f32(x * f32(0.3183099)) + f32(0.1))) * 17);
  y = f32(fract(f32(f32(y * f32(0.3183099)) + f32(0.1))) * 17);
  z = f32(fract(f32(f32(z * f32(0.3183099)) + f32(0.1))) * 17);
  return fract(f32(f32(f32(x * y) * z) * f32(f32(x + y) + z)));
}
function noise32(x, y, z) {
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const s = (t) => t * t * (3 - 2 * t);
  const [fx, fy, fz] = [s(x - ix), s(y - iy), s(z - iz)];
  const l = (a, b, t) => a + (b - a) * t;
  const h = (dx, dy, dz) => hash32(ix + dx, iy + dy, iz + dz);
  return l(
    l(l(h(0, 0, 0), h(1, 0, 0), fx), l(h(0, 1, 0), h(1, 1, 0), fx), fy),
    l(l(h(0, 0, 1), h(1, 0, 1), fx), l(h(0, 1, 1), h(1, 1, 1), fx), fy),
    fz,
  );
}
const noise3 = (x, y, z) => [
  noise32(x, y, z),
  noise32(x + 17, y + 17, z + 17),
  noise32(x + 31, y + 31, z + 31),
];
const rotY = ([x, y, z], a) => [
  Math.cos(a) * x + Math.sin(a) * z,
  y,
  -Math.sin(a) * x + Math.cos(a) * z,
];
const unit = (v) => {
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
};

/**
 * The cloud's first frame, as the vertex shader places it at the flock clock's start (idle, nothing
 * focused, no level, no spin or drift yet; reduced motion holds this frame): for each of the first
 * `count` points of `points` (`entry[i]` 1 for an entry, 0 for dust), [x, y] round the body's
 * centre and the point's size, in body radii (y down), its brightness g (0..1) and whether it is a
 * spark.
 */
export function stillFrame(points, entry, count) {
  const T = STILL_T;
  const ax = unit([Math.cos(T * 0.53), 0.35 * Math.sin(T * 0.71), Math.sin(T * 0.53)]);
  const stretch = 0.42 * Math.sin(T * 0.9) + 0.15;
  const fold = 0.85 * Math.sin(T * 0.62 + 1.3);
  const wd = unit([Math.sin(T * 0.31 + 0.4), 0.45, Math.cos(T * 0.31 + 0.4)]);
  const sway = [
    0.35 * Math.sin(T * 0.47),
    0.25 * Math.sin(T * 0.61 + 0.8),
    0.3 * Math.sin(T * 0.39 + 2),
  ];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = i * POINT_FLOATS;
    const a = [points[o], points[o + 1], points[o + 2]];
    let q = [...a];
    const along = q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2];
    q = q.map((c, k) => c + ax[k] * along * stretch);
    q = rotY(q, q[1] * fold);
    const ph = (q[0] * wd[0] + q[1] * wd[1] + q[2] * wd[2]) * 2.4 - T * 2.4;
    q = q.map((c, k) => c + wd[k] * 0.28 * Math.sin(ph));
    const jitter = noise3(a[0] * 2.1 + T * 0.8, a[1] * 2.1 + T * 0.8, a[2] * 2.1 + T * 0.8);
    q = q.map((c, k) => c + (jitter[k] - 0.5) * 0.2);
    const h = Math.min(1, Math.max(0, a[1] / 4 + 0.5));
    let c = rotY(q, 1.1 * (0.55 + 0.45 * h)).map((v, k) => v + sway[k]);
    // The flow field's fBm (flowWarp in the shader), three octaves.
    const p = c.map((v) => v * 0.6 * 0.7);
    const w = [
      noise3(...p),
      noise3(...p.map((v) => v * 2.03 + 0.37)),
      noise3(...p.map((v) => v * 4.11 + 0.71)),
    ];
    c = c.map(
      (v, k) => v + ((w[0][k] * 0.5 + w[1][k] * 0.25 + w[2][k] * 0.125) / 0.875 - 0.5) * 0.36,
    );
    const v = rotY(c, YAW);
    const persp = CAMERA / (CAMERA - v[2]);
    const seed = points[o + 4];
    const shimmer = 0.5 + 0.5 * Math.cos(ph);
    const g = Math.min(
      1,
      Math.max(0, 0.5 * smooth(0.05, 0.6, points[o + 3]) + 0.7 * shimmer - 0.1 + 0.16 * entry[i]),
    );
    out.push({
      x: (v[0] * persp) / RADIUS_M,
      y: (-v[1] * persp) / RADIUS_M,
      size: ((0.024 + 0.026 * fract(seed * 13.7)) * persp * (1 + 0.4 * entry[i])) / RADIUS_M,
      g,
      spark: seed > 0.97,
    });
  }
  return out;
}

/**
 * Where the vertex shader puts body point `a` ([x, y, z], m) on the page at uniforms `u` ({ t,
 * spin, flow, body, cx, cy, radius }), before any morph: [x, y] css px and its depth (larger is
 * nearer). The cluster labels follow their clusters with it (createCloud).
 */
export function pointOnPage(a, u) {
  const T = u.t;
  let q = a.map((v) => v * u.body);
  const ax = unit([Math.cos(T * 0.53), 0.35 * Math.sin(T * 0.71), Math.sin(T * 0.53)]);
  const along = q[0] * ax[0] + q[1] * ax[1] + q[2] * ax[2];
  q = q.map((c, k) => c + ax[k] * along * (0.42 * Math.sin(T * 0.9) + 0.15));
  q = rotY(q, q[1] * 0.85 * Math.sin(T * 0.62 + 1.3));
  const wd = unit([Math.sin(T * 0.31 + 0.4), 0.45, Math.cos(T * 0.31 + 0.4)]);
  const ph = (q[0] * wd[0] + q[1] * wd[1] + q[2] * wd[2]) * 2.4 - T * 2.4;
  q = q.map((c, k) => c + wd[k] * 0.28 * Math.sin(ph));
  const jitter = noise3(a[0] * 2.1 + T * 0.8, a[1] * 2.1 + T * 0.8, a[2] * 2.1 + T * 0.8);
  q = q.map((c, k) => c + (jitter[k] - 0.5) * 0.2);
  const h = Math.min(1, Math.max(0, a[1] / 4 + 0.5));
  const sway = [
    0.35 * Math.sin(T * 0.47),
    0.25 * Math.sin(T * 0.61 + 0.8),
    0.3 * Math.sin(T * 0.39 + 2),
  ];
  let c = rotY(q, 1.1 * (0.55 + 0.45 * h) + u.spin).map((v, k) => v + sway[k]);
  // flowWarp(c * 0.6 + (0, flow * 3, 0)), three octaves.
  const p = [c[0] * 0.6, c[1] * 0.6 + u.flow * 3, c[2] * 0.6].map(
    (v, k) => v * 0.7 + [0.6, 1, -0.4][k] * u.flow,
  );
  const w = [
    noise3(...p),
    noise3(...p.map((v) => v * 2.03 + 0.37)),
    noise3(...p.map((v) => v * 4.11 + 0.71)),
  ];
  c = c.map(
    (v, k) => v + ((w[0][k] * 0.5 + w[1][k] * 0.25 + w[2][k] * 0.125) / 0.875 - 0.5) * 0.36,
  );
  const v = rotY(c, YAW);
  const persp = CAMERA / (CAMERA - v[2]);
  const pxm = u.radius / RADIUS_M;
  return [u.cx + v[0] * pxm * persp, u.cy - v[1] * pxm * persp, v[2]];
}

/**
 * The opening's poster for a census (cloud-census.js): the cloud's first frame (stillFrame) as an
 * SVG the server paints with the page (bundle.mjs), before any script runs, and the cloud fades in
 * over (createCloud). Its viewBox spans POSTER_REACH body radii round the body's centre; points
 * are round dots in four brightness steps and the sparks, sized as the shader's (a Gaussian dot
 * shows about half its sprite), over a faint glow of every point's halo; the colours are both
 * themes' (PALETTES), chosen by <html data-theme>.
 */
export function posterSvg(census, count = POSTER_POINTS) {
  const n = Math.max(count, census?.kindOf?.length ?? 0);
  const points = new Float32Array(n * POINT_FLOATS);
  for (let made = 0; made < n; made += 2000) {
    const slice = Math.min(2000, n - made);
    points.set(makePoints(slice, 7 + made), made * POINT_FLOATS);
  }
  const layout = layoutPoints(census, n);
  if (layout) clusterPoints(points, 0, n, layout, lobesOf(census.counts));
  const entry = layout?.entry ?? new Uint8Array(n);
  const frame = stillFrame(points, entry, n);
  const sizes = frame.map((p) => p.size).sort((a, b) => a - b);
  const mid = sizes[sizes.length >> 1];
  // Brightness steps (the ramp's four stops) and two sizes: one path each, drawn dim to bright.
  const LEVELS = [0.15, 0.45, 0.7, 0.92];
  const groups = new Map();
  const add = (key, p) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push([Math.round(p.x * POSTER_UNIT), Math.round(p.y * POSTER_UNIT)]);
  };
  frame.forEach((p) => {
    const level = p.spark ? 4 : Math.min(3, Math.floor(p.g * 4));
    add(`${level}${p.size > mid ? 'l' : 's'}`, p);
  });
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const dot = {
    s: avg(sizes.slice(0, sizes.length >> 1)) * 0.6 * POSTER_UNIT,
    l: avg(sizes.slice(sizes.length >> 1)) * 0.6 * POSTER_UNIT,
  };
  // Dots in rows, each from the last: short relative moves pack well.
  const pathOf = (pts) => {
    pts.sort((a, b) => Math.floor(a[1] / 24) - Math.floor(b[1] / 24) || a[0] - b[0]);
    let [x, y] = [0, 0];
    return pts
      .map(([px, py]) => {
        const d = `m${px - x} ${py - y}h0`;
        [x, y] = [px, py];
        return d;
      })
      .join('')
      .replace(/^m/, 'M')
      .replace(/ -/g, '-');
  };
  const colour = (pal, level) => {
    if (level === 4) return [pal.spark, 0.75];
    const g = LEVELS[level];
    const [r0, r1, r2, r3] = pal.ramp.map(rgbOf);
    const mix = (a, b, t) => a.map((c, k) => c + (b[k] - c) * t);
    let c = mix(r0, r1, smooth(0, 0.4, g));
    c = mix(c, r2, smooth(0.35, 0.7, g));
    c = mix(c, r3, smooth(0.65, 1, g));
    const hex = `#${c
      .map((v) =>
        Math.round(v * 255)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')}`;
    // A little stronger than a point's own alpha: the poster has a quarter of the points or fewer.
    return [hex, Math.min(1, 0.4 + 0.65 * g)];
  };
  const rules = [];
  for (const theme of ['dark', 'light']) {
    const pal = PALETTES[theme];
    const at = theme === 'light' ? "[data-theme='light'] " : '';
    for (let level = 0; level < 5; level += 1) {
      const [hex, alpha] = colour(pal, level);
      rules.push(
        `${at}.cloud-poster .cp${level}{stroke:${hex};stroke-opacity:${alpha.toFixed(2)}}`,
      );
    }
  }
  const paths = [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, pts]) =>
        `<path class="cp${key[0]}" stroke-width="${dot[key[1]].toFixed(1)}" d="${pathOf(pts)}"/>`,
    );
  const r = Math.round(POSTER_REACH * POSTER_UNIT);
  // The glow under the points: the same dots blurred (the cloud's halos and its dense core).
  const glow = `<filter id="vb-poster-glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="${(dot.l * 2).toFixed(1)}"/><feComponentTransfer><feFuncA type="linear" slope="1.6"/></feComponentTransfer><feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge></filter>`;
  return `<svg class="cloud-poster" viewBox="${-r} ${-r} ${2 * r} ${2 * r}" aria-hidden="true" focusable="false"><style>.cloud-poster path{fill:none;stroke-linecap:round}${rules.join('')}</style>${glow}<g filter="url(#vb-poster-glow)">${paths.join('')}</g></svg>`;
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
// The knot the flock gathers into before it flows onto the outline, in body radii: it stays near
// the stage's size (a small knot left most of the stage empty while the next list was open).
const KNOT = 0.8;
const LIT_S = 0.6; // what no longer fits the answers fades back over this
const AIM_AT = 0.2; // of the morph: aim again, before the points leave the knot (at 0.3)
const HOLD_S = 0.2; // the points hold the outline a moment once landed
const FADE_S = 0.7; // then fade (cloud.css matches it)
const STILL_T = 3.1; // the flock clock of the reduced-motion frame
const YAW = 0.62; // the landing camera's angle round the block
const CAMERA = 13.4; // and its distance (m)
const RADIUS_M = 2.7; // the cloud's reach (m), mapped onto the anchor's radius
const CAPTION_DROP = 0.62; // the caption's top under the body's centre, in body radii
const CAPTION_LEAST = 340; // px: the caption's narrowest measure (cloud.css .is-opening matches)
const TAG_SAMPLE = 24; // entries of a kind whose points place its label
const TAG_LEAST_R = 120; // px: the smallest body whose clusters are labelled (else the caption)
const BODY_FIT = 0.9; // the most body radius per px of the anchor's height: the body stays inside

/**
 * Where the cloud's body sits for the anchor rect `r` (css px) on a `vw` × `vh` page: centred on
 * the anchor, filling most of it, as { cx, cy, radius }. Horizontally it centres on the page's own
 * axis when one is given (the line the reply is centred on), so the cloud and the reply below it
 * share one centre; on a narrow screen it may reach past the anchor's sides a little, never past
 * its top or bottom (a phone's short strip scales the cloud down to fit it, whole on screen).
 */
export function bodyOf(r, vw, vh, axis = null) {
  const radius = Math.max(
    Math.min(r.width * 0.42, r.height * 0.6),
    Math.min(vw * 0.4, vh * 0.24, r.width * 0.6, r.height * BODY_FIT),
  );
  return { cx: axis ?? r.left + r.width / 2, cy: r.top + r.height / 2, radius };
}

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
in vec3 aMeta;   // an entry (1) or dust (0); lit from, lit to (1 fits the answers, DIM not)
uniform vec2 uView;
uniform float uDpr;
uniform vec3 uFrame; // centre (css px), radius (css px)
uniform float uT, uSpin, uFlow, uBody, uBright, uTwinkle, uPhase, uMorph, uHalo, uMinSize, uLitT;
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
  // The morph's first part: the flock gathers into a bright knot (KNOT) over the bench's middle,
  // its points keeping their size.
  float gather = smoothstep(0.0, 0.45, uMorph);
  float pxm = uFrame.z / ${RADIUS_M.toFixed(2)} * mix(1.0, ${KNOT.toFixed(2)}, gather);
  vec2 s = mix(uFrame.xy, uGoal + uShift, gather) + vec2(v.x, -v.y) * pxm * persp;

  // Colour: deep teal veils in the troughs and veins, mint to aqua on the crests.
  float shimmer = 0.5 + 0.5 * cos(ph);
  // An entry (a real model, machine or offer) shines a little brighter and larger than the dust.
  float g = clamp(0.5 * smoothstep(0.05, 0.6, aQ.w) + 0.7 * shimmer - 0.1 + uBright + 0.16 * aMeta.x, 0.0, 1.0);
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
    * mix(1.0, ${(1 / KNOT).toFixed(3)}, gather) * mix(1.0, 1.4, aMeta.x);
  if (uHalo > 0.5) {
    size *= 6.0;
    alpha = uHaloAlpha;
  }
  // What no longer fits the answers fades back.
  alpha *= mix(aMeta.y, aMeta.z, uLitT);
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
  gl.bindAttribLocation(prog, 3, 'aMeta');
  gl.linkProgram(prog);
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  const u = {};
  const vao = gl.createVertexArray();
  const pointBuf = gl.createBuffer();
  const targetBuf = gl.createBuffer();
  const metaBuf = gl.createBuffer();
  gl.bindVertexArray(vao);
  const attr = (loc, size, stride, offset, buf) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
  };
  attr(0, 4, POINT_FLOATS * 4, 0, pointBuf);
  attr(1, 1, POINT_FLOATS * 4, 16, pointBuf);
  attr(2, 2, 8, 0, targetBuf);
  attr(3, 3, 12, 0, metaBuf);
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
    /** Per point [entry, lit from, lit to] (see litPoints). */
    setMeta(meta) {
      gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
      gl.bufferData(gl.ARRAY_BUFFER, meta, gl.DYNAMIC_DRAW);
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
      gl.uniform1f(u.uLitT, f.litT);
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
  let meta = null;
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
    setMeta(m) {
      meta = m;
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
      const pxm = (f.radius / RADIUS_M) * (1 - (1 - KNOT) * gather);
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
        const entry = meta ? meta[i * 3] : 0;
        const lit = meta ? meta[i * 3 + 1] + (meta[i * 3 + 2] - meta[i * 3 + 1]) * f.litT : 1;
        let alpha = (0.3 + 0.65 * Math.min(1, g + 0.16 * entry)) * lit;
        let size =
          Math.max(f.minSize, (0.024 + 0.026 * fract(seed * 13.7)) * pxm * persp * 1.2) *
          (1 + 0.4 * entry);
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
  // What the points stand for (layoutPoints): pending until the page sends its census when it
  // said one is coming (init.census), else none (one body, every point alike).
  let census = init.census ? undefined : null;
  let layout = null;
  let lobes = null;
  let points = null;
  let meta = null; // per point [entry, lit from, lit to]
  let focus = null;
  let litT = 1; // from → to of the lit values
  let made = 0;
  let ready = false;
  // Points are made in slices (each with its own seed, so the cloud is the same on every load)
  // and handed over once the shaders are compiled: nothing here blocks for long.
  function prepare() {
    if (ready) return true;
    if (!gfx || census === undefined) return false;
    if (!points) {
      // Every entry gets its own point, whatever the budget.
      budget.points = Math.max(budget.points, census?.kindOf?.length ?? 0);
      drawn = budget.points;
      points = new Float32Array(budget.points * POINT_FLOATS);
      layout = layoutPoints(census, budget.points);
      lobes = layout && lobesOf(census.counts);
      meta = new Float32Array(budget.points * 3).fill(1);
      if (layout) {
        for (let i = 0; i < budget.points; i += 1) meta[i * 3] = layout.entry[i];
        litPoints(layout, focus, meta);
        for (let i = 0; i < budget.points; i += 1) meta[i * 3 + 1] = meta[i * 3 + 2];
      } else for (let i = 0; i < budget.points; i += 1) meta[i * 3] = 0;
    }
    const slice = Math.min(2000, budget.points - made);
    if (slice > 0) {
      points.set(makePoints(slice, 7 + made), made * POINT_FLOATS);
      if (layout) clusterPoints(points, made, slice, layout, lobes);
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
    gfx.setMeta(meta);
    ready = true;
    resize();
    emit({ type: 'ready', renderer: gfx.renderer, points: drawn, dpr: canvas.width / page.width });
    return true;
  }
  /** What still fits the answers: points that do not fade back over LIT_S (at once when still). */
  function setFocus(next) {
    focus = next;
    if (!layout || !meta) return; // applied when the points are made
    for (let o = 0; o < meta.length; o += 3) meta[o + 1] += (meta[o + 2] - meta[o + 1]) * litT;
    litPoints(layout, focus, meta);
    if (!ready) return;
    gfx.setMeta(meta);
    litT = running() ? 0 : 1;
    if (!running() && state !== 'closed') still();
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

  /** Where the body sits (bodyOf), or where it was held while the page re-lays out. */
  function place() {
    if (held) return held;
    const r = page.rect ?? { left: 0, top: 0, width: page.width, height: page.height };
    return bodyOf(r, page.width, page.height, page.axis);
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
      litT,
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
      // Every entry keeps its point: only the dust thins out.
      drawn = Math.max(layout?.entries ?? 0, Math.round(drawn * 0.55));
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
    // At most the budget's rate, whatever the display's: a faster screen (or a headless one) gets
    // no extra draws, and a software renderer draws at its own lower rate.
    if (now - lastDraw < 1000 / budget.fps - 2) return;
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
    if (litT < 1) litT = Math.min(1, litT + fdt / LIT_S);
    if (state === 'condensing') {
      morphAt += fdt;
      morph = Math.min(1, morphAt / MORPH_S);
      const once = (type, when) => when && !sent[type] && (sent[type] = true) && emit({ type });
      once('aim', morph >= AIM_AT);
      if (morph >= 1) fading += fdt;
      once('fade', fading >= HOLD_S);
      if (fading >= HOLD_S + FADE_S) {
        close();
        emit({ type: 'done' });
        return;
      }
    } else watchdog(fdt);
    draw();
    // The labels follow their clusters frame by frame: moved by the page with no transition of
    // their own, so no compositor animation is restarted several times a second (each restart
    // holds the page's next frame for the commit that starts it).
    if (state === 'open') anchors();
  }

  /**
   * Where each kind's cluster stands on the page now (the mean of a few of its entries' points as
   * the shader places them, pointOnPage), for its label: [x, y, depth] per kind, in census order.
   */
  function anchors() {
    if (!layout || !ready || !points) return;
    const u = uniforms();
    const at = [];
    const seen = lobes.map(() => 0);
    const sum = lobes.map(() => [0, 0, 0]);
    for (let i = 0; i < layout.entries; i += 1) {
      const k = layout.kind[i];
      if (seen[k] >= TAG_SAMPLE) continue;
      seen[k] += 1;
      const o = i * POINT_FLOATS;
      const s = pointOnPage([points[o], points[o + 1], points[o + 2]], u);
      for (let j = 0; j < 3; j += 1) sum[k][j] += s[j];
    }
    for (const [k, s] of sum.entries())
      at.push(...(seen[k] ? s.map((x) => x / seen[k]) : [0, 0, 0]));
    emit({ type: 'anchors', at });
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
    if (state === 'open') anchors();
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
      case 'census':
        if (census === undefined) census = m.census ?? null;
        break;
      case 'focus':
        setFocus(m.focus);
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
 * createCloud(canvas, opts) → { setMode, open, condense, setPaused, relayout, refocus, destroy }.
 *   anchor()    the viewport rect the cloud's body fills (where the bench will stand)
 *   keepOut()   viewport rects of text to keep clear (up to four): the cloud thins out behind them
 *   micLevel(), voiceLevel()   0..1, read each frame while listening or speaking
 *   onFail()    nothing could draw the cloud after all: show what it stood in for
 *   census()    what the points stand for (cloud-census.js), asked once after the first paint
 *   focus(action)   what still fits the answers, or what pointing at an option's action would
 *               leave: { lit, sub } (cloudFocus). `refocus()` asks again after an answer.
 *   describe()  the cloud in words (cloudWords): the canvas's text alternative
 *   caption(action, label)   the caption under the cloud, { head, parts } (cloudCaption): what
 *               the points are and how many still fit, or what the option pointed at would leave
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
    census = null,
    focus = null,
    describe = null,
    caption = null,
  } = {},
) {
  const reducedQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const themeOf = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  const viewport = () => ({
    width: innerWidth,
    height: innerHeight,
    dpr: globalThis.devicePixelRatio || 1,
  });
  // The caption: drawn text under the cloud while it is the opening. Assistive technology reads
  // the same through the canvas's text alternative (describe), so the caption is hidden from it.
  // The page may come with the opening painted (bundle.mjs openingOf): its caption is kept, and
  // its poster of the first frame stays until the cloud has drawn over it.
  const served = canvas.parentNode?.querySelector(':scope > .cloud-caption.is-opening') ?? null;
  const cap = caption ? (served ?? document.createElement('p')) : null;
  if (cap && !served) {
    cap.className = 'cloud-caption';
    cap.setAttribute('aria-hidden', 'true');
    cap.hidden = true;
    canvas.after(cap);
  }
  // The clusters' labels: each kind's name and count on its cluster, following it as the flock
  // moves (the engine sends where each cluster stands: 'anchors'). Only kinds still lit are named;
  // a label that would cover a nearer one, the caption or text the cloud keeps clear of waits.
  const tags = cap ? document.createElement('div') : null;
  if (tags) {
    tags.className = 'cloud-tags';
    tags.setAttribute('aria-hidden', 'true');
    tags.hidden = true;
    cap.after(tags);
  }
  let tagKinds = [];
  let tagSizes = [];
  let keepRects = [];
  let capRect = null;
  let bodyRadius = 0;
  let poster = canvas.parentNode?.querySelector(':scope > .cloud-poster') ?? null;
  let state = 'closed'; // closed | open | condensing
  let mode = 'idle';
  let paused = false;
  let ready = false;
  let count = 0; // points the engine draws from (targets: one per point)
  let shape = null;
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
        // Opened while the engine was getting ready: the cloud fades in now, over the poster.
        if (state === 'open') fadeIn();
        break;
      case 'degraded':
        canvas.dataset.points = String(m.points);
        canvas.dataset.dpr = String(Math.round(m.dpr * 100) / 100);
        break;
      case 'anchors':
        placeTags(m.at);
        break;
      case 'aim':
        sendTargets('aim');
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
    const init = {
      ...viewport(),
      theme: themeOf(),
      reduced: Boolean(reducedQuery?.matches),
      census: Boolean(census),
    };
    if (attempt === 0 && canvas.transferControlToOffscreen && globalThis.Worker) {
      try {
        const off = canvas.transferControlToOffscreen();
        worker = new Worker(new URL('./cloud.worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = (e) => onEvent(e.data);
        worker.onerror = () => fallback();
        worker.postMessage({ type: 'init', canvas: off, ...init }, [off]);
        send = (msg, transfer = []) => worker.postMessage(msg, transfer);
        teach();
        return;
      } catch {
        attempt = 1;
      }
    }
    send = cloudEngine(canvas, { ...init, gl: attempt < 2 }, onEvent) ?? (() => {});
    teach();
  }

  // ---------- what the points stand for ----------
  // Counted after the first paint (never on the way to it), then sent with what still fits; sent
  // again to a fresh engine after a fallback. Pointing at an option previews what it would leave.
  let counted = null;
  let focusKey = '';
  let hover = null;
  let hoverLabel = '';
  function teach() {
    if (!census) return;
    const engine = send;
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (send !== engine) return; // a fallback started another engine, which is taught anew
        counted ??= census();
        send({ type: 'census', census: counted });
        focusKey = '';
        refocus();
      }, 0),
    );
  }
  function refocus() {
    if (!counted) return;
    if (focus) {
      const f = focus(state === 'open' ? hover : null);
      const key = JSON.stringify(f);
      if (key !== focusKey) {
        focusKey = key;
        send({ type: 'focus', focus: f });
      }
    }
    const words = describe?.();
    if (words && canvas.getAttribute('aria-label') !== words) {
      canvas.removeAttribute('aria-hidden');
      canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', words);
    }
    showCaption();
  }
  // The served caption says what this page's caption would (cloudCaption of nothing decided).
  let captionKey = served
    ? `${served.firstChild?.textContent}|${served.lastChild?.textContent}`
    : '';
  /**
   * The caption while the cloud is the opening: what pointing at an option would leave, else all.
   * A count its cluster's label says on the cloud (placeTags) is not said again under it.
   */
  function showCaption() {
    if (!cap) return;
    cap.hidden = !(state === 'open' && (counted || served));
    if (tags) tags.hidden = cap.hidden || !counted;
    if (cap.hidden || !counted) return;
    const { head, parts, kinds = [] } = caption(hover, hoverLabel);
    showTags(kinds);
    // parts[j] is the j-th lit kind's count, the words its label shows.
    const lit = kinds.flatMap((k, i) => (k.lit ? [i] : []));
    const rest = tags?.hidden ? parts : parts.filter((_, j) => !tagsOn.has(lit[j]));
    const key = `${head}|${rest.join(' · ')}`;
    if (key === captionKey) return;
    captionKey = key;
    const b = document.createElement('b');
    b.textContent = head;
    const line = document.createElement('span');
    line.textContent = rest.join(' · ');
    cap.replaceChildren(b, line);
    // Its height may have changed: place it again where the body last stood.
    placeCaption(...placedAt);
  }
  /** The clusters' labels say `kinds` ({ name, n, lit } each, in census order); sizes measured. */
  let tagKey = '';
  function showTags(kinds) {
    if (!tags) return;
    const key = kinds.map((k) => `${k.n} ${k.name} ${k.lit}`).join('|');
    if (key === tagKey) return;
    tagKey = key;
    while (tags.children.length < kinds.length) {
      const el = document.createElement('span');
      el.className = 'cloud-tag';
      el.append(document.createElement('b'), document.createTextNode(''));
      tags.append(el);
    }
    kinds.forEach((k, i) => {
      const el = tags.children[i];
      el.firstChild.textContent = k.n.toLocaleString('en-US');
      el.lastChild.textContent = ` ${k.name}`;
    });
    tagKinds = kinds;
    tagSizes = [...tags.children].map((el) => [el.offsetWidth, el.offsetHeight]);
  }
  // A label measured before the page's fonts came in draws wider than measured (r9 V-4): measured
  // again once they are in (hidden, at its next showing).
  const remeasure = () => {
    if (!tags) return;
    if (tags.hidden) tagKey = '';
    else tagSizes = [...tags.children].map((el) => [el.offsetWidth, el.offsetHeight]);
  };
  document.fonts?.addEventListener?.('loadingdone', remeasure);
  document.fonts?.ready.then(remeasure);
  /**
   * Each lit kind's label on its cluster (`at`: [x, y, depth] per kind, the engine's 'anchors'),
   * nearest first; one that would cover a placed label, the caption, text the cloud keeps clear
   * of or the page's edge moves just beside its cluster (where it stood last, first), else waits.
   * A body too small to carry them (a phone's) is named by its caption alone.
   * No two ever overlap on screen, on the way either (r9 V-4): a label slides (cloud.css) from
   * where it stood to where it goes, so the whole of that path is kept clear, 4 px across and 2 px
   * up and down; one that waits goes at once, and one that comes back jumps into its place.
   */
  let tagSide = [];
  let tagAt = []; // where each label stands now, null when it waits
  let tagsOn = new Set(); // the kinds whose label stands on the cloud
  function placeTags(at) {
    if (!tags || tags.hidden || !tagSizes.length) return;
    const n = Math.min(tagKinds.length, at.length / 3);
    const order = [...Array(n).keys()].sort((a, b) => at[b * 3 + 2] - at[a * 3 + 2]);
    const taken = [...keepRects, ...(capRect ? [capRect] : [])];
    const inside = (r) =>
      r.left >= 4 && r.top >= 4 && r.right <= innerWidth - 4 && r.bottom <= innerHeight - 4;
    const clear = (r) =>
      !taken.some(
        (q) =>
          r.left < q.right + 4 &&
          r.right + 4 > q.left &&
          r.top < q.bottom + 2 &&
          r.bottom + 2 > q.top,
      );
    for (const k of order) {
      const el = tags.children[k];
      const [w, h] = tagSizes[k];
      const sides = [
        [0, 0],
        [0, -(h + 4)],
        [0, h + 4],
        [-(w / 2 + 8), 0],
        [w / 2 + 8, 0],
      ];
      const last = tagSide[k] ?? 0;
      const from = tagAt[k] ?? null;
      let r = null;
      let path = null;
      if (tagKinds[k].lit && w > 0 && bodyRadius >= TAG_LEAST_R)
        for (const s of [last, ...sides.keys()]) {
          const x = at[k * 3] - w / 2 + sides[s][0];
          const y = at[k * 3 + 1] - h / 2 + sides[s][1];
          const c = { left: x, top: y, right: x + w, bottom: y + h };
          const p = from
            ? {
                left: Math.min(c.left, from.left),
                top: Math.min(c.top, from.top),
                right: Math.max(c.right, from.right),
                bottom: Math.max(c.bottom, from.bottom),
              }
            : c;
          if (inside(c) && clear(p)) {
            r = c;
            path = p;
            tagSide[k] = s;
            break;
          }
        }
      // Gone at once; back in place at once, fading in (cloud.css fades one in, never slides it).
      el.style.transition = r ? (from ? '' : 'opacity 0.3s ease') : 'none';
      el.dataset.on = r ? '1' : '0';
      tagAt[k] = r;
      if (!r) continue;
      taken.push(path);
      el.style.transform = `translate(${Math.round(r.left)}px, ${Math.round(r.top)}px)`;
    }
    // The counts on the cloud changed: the caption says the rest.
    const on = new Set([...tags.children].flatMap((el, i) => (el.dataset.on === '1' ? [i] : [])));
    if (on.size !== tagsOn.size || [...on].some((i) => !tagsOn.has(i))) {
      tagsOn = on;
      showCaption();
    }
  }
  /**
   * Under the body (bodyOf), centred on it, as wide as it; lifted over text the cloud keeps clear
   * of (keepOut: the question on a phone stands right under the cloud).
   */
  let placedAt = [null, null];
  function placeCaption(rect, axis) {
    if (!cap) return;
    placedAt = [rect, axis];
    // Placed from here on (the served caption stood where CSS guessed: cloud.css .is-opening).
    cap.classList.remove('is-opening');
    const r = rect ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const { cx, cy, radius } = bodyOf(r, innerWidth, innerHeight, axis);
    bodyRadius = radius;
    // As wide as the body, and never so narrow that its line of counts takes more than two lines.
    const width = Math.min(Math.max(radius * 2.4, CAPTION_LEAST), innerWidth - 32);
    const left = Math.min(Math.max(cx, 16 + width / 2), innerWidth - 16 - width / 2);
    cap.style.maxWidth = `${Math.round(width)}px`;
    cap.style.left = `${Math.round(left)}px`;
    let top = cy + radius * CAPTION_DROP;
    const h = cap.hidden ? 48 : cap.getBoundingClientRect().height;
    for (const k of keepOut())
      if (k && k.width > 0 && k.top > cy - radius && k.top < top + h)
        if (k.left < left + width / 2 && k.right > left - width / 2)
          top = Math.min(top, k.top - h - 8);
    cap.style.top = `${Math.round(Math.max(8, top))}px`;
    // Where the caption stands, for the clusters' labels to keep clear of (as wide as it may be).
    const y = Math.max(8, top);
    capRect = cap.hidden
      ? null
      : { left: left - width / 2, right: left + width / 2, top: y, bottom: y + h };
  }
  /**
   * The poster where the body stands (bodyOf), as the canvas will draw it; points behind text the
   * cloud keeps clear of (`keep`, the first under the body's top) fade back as the cloud's do.
   */
  function placePoster(rect, axis, keep) {
    if (!poster) return;
    const r = rect ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const { cx, cy, radius } = bodyOf(r, innerWidth, innerHeight, axis);
    const top = cy - radius * POSTER_REACH;
    const left = cx - radius * POSTER_REACH;
    const right = cx + radius * POSTER_REACH;
    const under = keep
      .filter((k) => k && k.width > 0 && k.top > top && k.left < right && k.right > left)
      .map((k) => k.top - top);
    const set = (name, px) => poster.style.setProperty(name, `${Math.round(px)}px`);
    set('--cloud-x', cx);
    set('--cloud-y', cy);
    set('--cloud-r', radius);
    set('--cloud-keep', under.length ? Math.min(...under) : innerHeight * 2);
  }
  /** The poster goes: faded out under the cloud (`fade`), or at once. */
  function dropPoster(fade = false) {
    const p = poster;
    if (!p) return;
    poster = null;
    if (!fade || reducedQuery?.matches) return p.remove();
    p.classList.add('is-gone');
    setTimeout(() => p.remove(), 1000);
  }
  /** The cloud in view (it has drawn, or draws this frame): it fades in and the poster out. */
  function fadeIn() {
    canvas.classList.add('cloud-on');
    dropPoster(true);
  }
  // A touch has no hover: the tile under the finger is a tap, not a preview (V-3). Focus previews
  // only when the keyboard moved it (a tap focuses too), and never while the tour drives the page.
  // A pick moves the page under a still mouse: what lands under it is no preview until the mouse
  // really moves (N-3), the rule the rail's tooltips keep.
  const onPoint = (e) => {
    if (state !== 'open' || !focus) return;
    if (e.type === 'focusin' ? ignoreFocus(e.target) : e.pointerType === 'touch' || still) return;
    const el = e.target?.closest?.('[data-action]');
    const action = el?.dataset.action ?? null;
    if (action === hover) return;
    hover = action;
    // The option's name: its label up to the first sentence break ("Desktop · RTX 4090. $1,599").
    hoverLabel = el
      ? (el.getAttribute('aria-label') ?? el.textContent)
          .replace(/\s+/g, ' ')
          .trim()
          .split(/\.\s/)[0]
      : '';
    pointLater();
  };
  // Counted after the frame the input brings (a tap's next question paints first).
  const pointLater = () =>
    (pointTask ??= requestAnimationFrame(() =>
      setTimeout(() => {
        pointTask = null;
        refocus();
      }),
    ));
  const ignoreFocus = (el) =>
    document.documentElement.classList.contains('touring') || !el?.matches?.(':focus-visible');
  let pointTask = null;
  let still = false;
  const onPress = (e) => {
    still = true;
    if (e.type !== 'pointerdown' || hover === null) return;
    hover = null;
    hoverLabel = '';
    pointLater();
  };
  const onMove = (e) => {
    if (!still || e.pointerType !== 'mouse' || !(e.movementX || e.movementY)) return;
    still = false;
    onPoint(e);
  };
  document.addEventListener('pointerover', onPoint, { passive: true });
  document.addEventListener('focusin', onPoint);
  document.addEventListener('pointerdown', onPress, { capture: true, passive: true });
  document.addEventListener('keydown', onPress, { capture: true, passive: true });
  document.addEventListener('pointermove', onMove, { passive: true });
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
    if (state === 'condensing') hide();
    else if (state === 'open') {
      send({ type: 'open' });
      kick();
    }
  }

  // ---------- the page side: layout, levels ----------
  function measure() {
    dirty = false;
    const a = anchor();
    const keep = new Float32Array(16);
    const out = keepOut();
    keepRects = out.filter((r) => r && r.width > 0 && r.height > 0);
    out.slice(0, 4).forEach((r, k) => {
      if (r && r.width > 0 && r.height > 0) keep.set([r.left, r.top, r.right, r.bottom], k * 4);
    });
    const axis = centerX();
    const rect =
      a && a.width > 0 && a.height > 0
        ? { left: a.left, top: a.top, width: a.width, height: a.height }
        : null;
    placeCaption(rect, Number.isFinite(axis) ? axis : null);
    placePoster(rect, Number.isFinite(axis) ? axis : null, out);
    return { rect, axis: Number.isFinite(axis) ? axis : null, keep };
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
  function hide() {
    state = 'closed';
    shape = null;
    canvas.classList.remove('cloud-on', 'cloud-over');
    canvas.hidden = true;
    dropPoster();
    showCaption();
  }
  /** No morph: the cloud goes at once. */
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
    hover = null;
    hoverLabel = '';
    canvas.hidden = false;
    canvas.classList.remove('cloud-over');
    send({ type: 'open' });
    showCaption();
    // Once the engine can draw (the next frame, so the transition runs from the hidden state):
    // until then the poster stands in (onEvent 'ready').
    if (ready) requestAnimationFrame(() => state === 'open' && fadeIn());
    dirty = true;
    kick();
    return true;
  }
  /**
   * Condense into the bench and hand over: points flow onto the outline `shapeOf()` returns (a
   * list of { paths, matrix }, see footprintTargets), then the cloud fades and stops. The drawing
   * is shown as this starts (app.js syncCloud): it fades in under the points as they gather and
   * land. Reduced motion, paused, a hidden tab or a cloud not drawn yet: no morph, the cloud goes.
   */
  function condense(shapeOf) {
    // Never opened (a shared build): the opening the page came with goes as the drawing comes.
    if (state !== 'open') {
      dropPoster();
      showCaption();
      return;
    }
    shape = shapeOf;
    if (reducedQuery?.matches || paused || document.hidden || !ready) return handOver();
    send({ type: 'hold' });
    state = 'condensing';
    showCaption();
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
    refocus,
    destroy() {
      cancelAnimationFrame(hostFrame);
      send({ type: 'close' });
      worker?.terminate();
      removeEventListener('resize', onResize);
      removeEventListener('scroll', relayout, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      reducedQuery?.removeEventListener?.('change', onReduced);
      themer.disconnect();
      document.removeEventListener('pointerover', onPoint);
      document.removeEventListener('focusin', onPoint);
      document.removeEventListener('pointerdown', onPress, { capture: true });
      document.removeEventListener('keydown', onPress, { capture: true });
      document.removeEventListener('pointermove', onMove);
      cap?.remove();
      tags?.remove();
      poster?.remove();
    },
  };
}
