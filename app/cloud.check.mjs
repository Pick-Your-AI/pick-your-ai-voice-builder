// Offline checks for the opening cloud's pure parts (cloud.js): the points, the palette per
// theme, the drawing budget and the morph's targets on the bench's projected outline.
import assert from 'node:assert/strict';
import {
  BLOCK_HALF,
  PALETTES,
  POINT_FLOATS,
  budgetFor,
  footprintTargets,
  makePoints,
  paletteFor,
  pathPolylines,
  rgbOf,
} from './cloud.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// WCAG relative luminance and contrast of sRGB hex colours.
const lum = (hex) => {
  const [r, g, b] = rgbOf(hex).map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
// Hue in degrees of an sRGB hex colour.
const hue = (hex) => {
  const [r, g, b] = rgbOf(hex);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};

check('points: deterministic per seed, a soft body around the block, every value in range', () => {
  const a = makePoints(3000, 7);
  assert.equal(a.length, 3000 * POINT_FLOATS);
  assert.deepEqual(a, makePoints(3000, 7));
  assert.notDeepEqual(a, makePoints(3000, 8));
  let cx = 0;
  let cy = 0;
  let cz = 0;
  let far = 0;
  let near = 0;
  const reach = Math.hypot(...BLOCK_HALF) * 1.6;
  for (let i = 0; i < a.length; i += POINT_FLOATS) {
    const [x, y, z, vein, seed] = a.subarray(i, i + POINT_FLOATS);
    const r = Math.hypot(x, y, z);
    assert.ok(r < reach, `point ${i / POINT_FLOATS} flew off: ${r.toFixed(2)} m`);
    assert.ok(vein >= 0 && vein <= 1 && seed >= 0 && seed < 1);
    cx += x;
    cy += y;
    cz += z;
    if (r > 1.6) far += 1;
    if (r < 0.8) near += 1;
  }
  const n = a.length / POINT_FLOATS;
  // Centred on the block's heart, with a dense core and wisps reaching out.
  assert.ok(Math.hypot(cx / n, cy / n, cz / n) < 0.15);
  assert.ok(near / n > 0.15, `core too thin: ${near}`);
  assert.ok(far / n > 0.05, `no wisps: ${far}`);
  // Not the block's hollow skin: no more than a few points sit on its faces.
  let onFace = 0;
  for (let i = 0; i < a.length; i += POINT_FLOATS)
    if (BLOCK_HALF.some((h, k) => Math.abs(Math.abs(a[i + k]) - h) < 0.01)) onFace += 1;
  assert.ok(onFace / n < 0.05, `${onFace} points still on the block's faces`);
  // The bands: veins and white stone both present.
  const veins = [...Array(n).keys()].map((i) => a[i * POINT_FLOATS + 3]);
  assert.ok(veins.some((v) => v < 0.2) && veins.some((v) => v > 0.8));
});

check('palette: mint in both themes; the light ramp is dark enough to show on the paper', () => {
  for (const theme of ['dark', 'light']) {
    const pal = paletteFor(theme);
    for (const c of [...pal.ramp, pal.spark, pal.ink]) {
      const h = hue(c);
      assert.ok(h > 140 && h < 185, `${theme} ${c} is not mint (hue ${h.toFixed(0)})`);
    }
  }
  // Light paper: every point colour at least 3:1 (non-text contrast), darker than the paper.
  for (const c of [...PALETTES.light.ramp, PALETTES.light.spark, PALETTES.light.ink]) {
    assert.ok(
      contrast(c, PALETTES.light.bg) >= 3,
      `light ${c} on paper: ${contrast(c, PALETTES.light.bg).toFixed(2)}`,
    );
    assert.ok(lum(c) < lum(PALETTES.light.bg));
  }
  // Dark: the crests, sparks and the landed outline stand out; only the deepest veil is dim.
  for (const c of [...PALETTES.dark.ramp.slice(1), PALETTES.dark.spark, PALETTES.dark.ink])
    assert.ok(contrast(c, PALETTES.dark.bg) >= 3, `dark ${c}`);
  // The dark ramp would vanish on the paper: the themes really differ.
  assert.ok(PALETTES.dark.ramp.some((c) => contrast(c, PALETTES.light.bg) < 3));
  assert.equal(paletteFor('light'), PALETTES.light);
  assert.equal(paletteFor('anything else'), PALETTES.dark);
  // Light ink is drawn over the paper, dark glows add light.
  assert.equal(PALETTES.light.cover, 1);
  assert.ok(PALETTES.dark.cover < 1);
});

check(
  'budget: phones, software WebGL and Canvas2D draw fewer points at a capped resolution',
  () => {
    const desktop = budgetFor({ width: 1920, dpr: 2 });
    const phone = budgetFor({ width: 390, dpr: 3 });
    const software = budgetFor({ width: 1920, dpr: 1, software: true });
    const canvas = budgetFor({ width: 1920, dpr: 2, webgl: false });
    assert.ok(phone.points < desktop.points && phone.points <= 6000);
    assert.ok(phone.dpr <= 1.5);
    assert.ok(desktop.dpr <= 2);
    assert.ok(software.points < phone.points && software.dpr === 1 && software.fps <= 30);
    assert.ok(canvas.points <= 1500 && canvas.dpr === 1);
  },
);

check('outline: path data becomes polylines (absolute, relative, H/V, closed)', () => {
  assert.deepEqual(pathPolylines('M0 0L10 0L10 10Z'), [[0, 0, 10, 0, 10, 10, 0, 0]]);
  assert.deepEqual(pathPolylines('m1 2 3 0v4h-3z'), [[1, 2, 4, 2, 4, 6, 1, 6, 1, 2]]);
  assert.deepEqual(pathPolylines('M0 0L1 1M5 5L6 5'), [
    [0, 0, 1, 1],
    [5, 5, 6, 5],
  ]);
  assert.deepEqual(pathPolylines('M0-1.5L2.5e1 .5'), [[0, -1.5, 25, 0.5]]);
  assert.deepEqual(pathPolylines(''), []);
});

check('morph targets: spread evenly along the outline, mapped to the screen by its CTM', () => {
  // A 100 × 50 rectangle in the drawing's units, drawn at 2× and moved to (300, 200) on screen.
  const shapes = [{ paths: ['M0 0H100V50H0Z'], matrix: [2, 0, 0, 2, 300, 200] }];
  const n = 3000;
  const t = footprintTargets(shapes, n);
  assert.equal(t.length, n * 2);
  const sides = { top: 0, right: 0, bottom: 0, left: 0 };
  for (let i = 0; i < n; i += 1) {
    const x = t[i * 2];
    const y = t[i * 2 + 1];
    const on = (a, b) => Math.abs(a - b) < 1e-3;
    assert.ok(x >= 300 - 1e-3 && x <= 500 + 1e-3 && y >= 200 - 1e-3 && y <= 300 + 1e-3);
    if (on(y, 200)) sides.top += 1;
    else if (on(x, 500)) sides.right += 1;
    else if (on(y, 300)) sides.bottom += 1;
    else if (on(x, 300)) sides.left += 1;
    else assert.fail(`target ${i} (${x}, ${y}) is off the outline`);
  }
  // By length on screen: the long sides (200 px) get twice the short ones (100 px).
  const near = (got, want) => Math.abs(got - want) <= want * 0.02 + 2;
  assert.ok(near(sides.top, n / 3) && near(sides.bottom, n / 3), JSON.stringify(sides));
  assert.ok(near(sides.left, n / 6) && near(sides.right, n / 6), JSON.stringify(sides));
  // Planes with their own transform (a skewed face) are mapped by their own matrix.
  const skew = footprintTargets([{ paths: ['M0 0L10 0'], matrix: [1, 0.5, 0, 1, 0, 0] }], 50);
  for (let i = 0; i < 50; i += 1) assert.ok(Math.abs(skew[i * 2 + 1] - skew[i * 2] * 0.5) < 1e-4);
  // Deterministic, and nothing to land on leaves the targets at rest.
  assert.deepEqual(footprintTargets(shapes, 100), footprintTargets(shapes, 100));
  assert.deepEqual(footprintTargets([], 4), new Float32Array(8));
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${error.message}`);
  }
}
if (failed) process.exit(1);
console.log(`\n${checks.length} cloud checks passed.`);
