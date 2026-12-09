// The build figure: an isometric bench that assembles the decided build part by part. Pure: it
// turns the derived context (`deriveContext(values)`) into keyed SVG parts, card text and the
// shuttle's track, so Node can render any build offline and bench.js only animates.
import * as k from './iso-kit.js';
import {
  communityPriceText,
  dataClassWord,
  facilityText,
  factValue,
  privacyText,
  shareText,
} from '../candidate-view.js';
// One formatter per quantity (DE-9): the card's sizes, speeds and prices as the plan prints them.
import { fmtGb as gb1, fmtTps as tok, money } from '../units.js';

// The frame is WIDTH wide; its height comes from the layout (340 for the card, taller when the
// figure fills the left of a wide screen). The bench is re-fitted to every frame.
export const WIDTH = 800;
export const HEIGHT = 340;

// ---------- world (units ≈ 1 px, x and y on the bench, z up) ----------
// The board zone holds the machine. Several GPUs in one machine or several machines need more
// room: the bench then grows toward the front by `extra` (setDepth), and everything in front of
// the zone (the strip with the lamps, ruler and purpose plate) moves with it.
const BASE_BENCH = { x: -215, y: -100, w: 430, d: 196, r: 10 };
const BENCH_H = 10;
const FOOT_H = 5;
const BOARD_ZONE = { x: -204, y: -92, w: 188, d: 148, r: 4 };
const DOCK = { x: 8, y: -48, w: 116, d: 100, r: 7 };
const DOCK_H = 5;
const ENGINE_ZONE = { x: 142, y: -90, w: 60, d: 40, r: 4 };
const OUT_ZONE = { x: 142, y: -24, w: 60, d: 74, r: 4 };
const BASE_STRIP_Y = 70;
let BENCH = BASE_BENCH;
let ZONE = BOARD_ZONE;
let STRIP_Y = BASE_STRIP_Y;
let PURPOSE_PLATE = { x: -200, y: STRIP_Y + 1, w: 62, d: 14, r: 1.4 };

// `extra` is how far the bench has grown toward the front; a server scene reports it plus
// SITE_FIT (COLO_FIT in colocation), and is also fitted to its facility: the mains feed at the
// back and, in colocation, the cage around the machines up to its top.
const SITE_FIT = 1000;
const COLO_FIT = 2000;
// The facility of a server scene (servers you run): the mains feed standing at the bench's back
// edge, the power strip in front of it, and in colocation a cage around the board zone.
const FEED = { x: 46, y: -99, w: 24, d: 5, r: 1 };
const FEED_H = 18;
const PDU = { x: 10, y: -92, w: 96, d: 9, r: 1.4 };
const PDU_H = 6;
const CALLOUT_ROOM = 70;
const CAGE_H = 58;
const cageOf = (grown) => ({
  x: BOARD_ZONE.x - 3,
  y: BOARD_ZONE.y - 3,
  w: BOARD_ZONE.w + 6,
  d: BOARD_ZONE.d + grown + 6,
  r: 2,
});
// Fit to the bench and the tallest things that can stand on it (DIMMs, the GPU, the engine, the screen).
const fitPoints = (extra) => {
  const colo = extra >= COLO_FIT;
  const site = extra >= SITE_FIT;
  const grown = extra - (colo ? COLO_FIT : site ? SITE_FIT : 0);
  const points = [
    ...k.boxCorners({ ...BASE_BENCH, d: BASE_BENCH.d + grown }, -BENCH_H - FOOT_H, 0),
    [-126, -82, 36],
    [-36, -82, 36],
    [-196, 20 + grown, 48],
    [146, -88, 20],
    [198, -88, 20],
    [146, 9, 57],
    [200, 9, 57],
  ];
  // A server scene calls out its servers, their power and their site: room for those tags is
  // kept under the bench (deeper with the cage's words), so none has to sit on a part.
  if (site)
    points.push(
      ...k.boxCorners(FEED, 0, FEED_H),
      ...k
        .corners({ ...BASE_BENCH, d: BASE_BENCH.d + grown }, 0)
        .map(([x, y]) => [x, y, colo ? -CALLOUT_ROOM * 1.4 : -CALLOUT_ROOM]),
    );
  if (colo) points.push(...k.boxCorners(cageOf(grown), 0, CAGE_H));
  return points;
};
const projections = new Map();
/** The camera's usual turn; the bench may turn within VIEW_TURNS to fit a free region better. */
export const AZIMUTH = 58;
/**
 * Turns the bench can take and still be drawn correctly: within one quadrant the same faces face
 * the viewer and parts keep their back-to-front order, so only the shape on screen changes.
 */
export const VIEW_TURNS = [58, 46, 70, 36, 78, 28];
/** The whole frame as a fitting region. */
export const frameRegion = (height = HEIGHT, width = WIDTH) => ({
  x: 0,
  y: 0,
  w: width,
  h: height,
});
/**
 * The projection that fits the bench (grown by `extra` toward the front) into `region`
 * ({ x, y, w, h } in frame units: what the option rail and anything the bench avoids leave free),
 * seen from `azimuth`.
 */
export function projectionFor(region = frameRegion(), extra = 0, azimuth = AZIMUTH) {
  const key = `${region.x}:${region.y}:${region.w}:${region.h}:${extra}:${azimuth}`;
  let p = projections.get(key);
  if (!p) {
    if (projections.size > 400) projections.clear();
    const fit = k.fitProjection(fitPoints(extra), region.w, region.h, { pad: 14, azimuth });
    p = { ...fit, origin: [fit.origin[0] + region.x, fit.origin[1] + region.y] };
    projections.set(key, p);
  }
  return p;
}
// The projection of the frame being drawn, set by buildBench for its frame (it runs synchronously,
// so every helper below draws into the same frame). Drawing a smaller copy of a machine swaps in a
// scaled, shifted projection for the length of that copy (unitProjection).
let P = projectionFor();
// Screen outlines of the memory cells, recorded by whichever board draws them, per card or
// machine (hit regions for the context, captions for each card's share).
let cellHulls = [];
// The stations of several models on the dock in the frame being drawn: their projections (bays).
let stations = [];
/** Depth toward the viewer of a floor point, for the frame being drawn. */
function depth2([x, y]) {
  const { cosA, sinA } = k.cameraOf(P);
  return x * cosA + y * sinA;
}

function setDepth(extra) {
  BENCH = { ...BASE_BENCH, d: BASE_BENCH.d + extra };
  ZONE = { ...BOARD_ZONE, d: BOARD_ZONE.d + extra };
  STRIP_Y = BASE_STRIP_Y + extra;
  PURPOSE_PLATE = { x: -200, y: STRIP_Y + 1, w: 62, d: 14, r: 1.4 };
  MB = { ...BASE_MB, d: BASE_MB.d + extra };
}

/** A projection drawing world point p at s·p + t: a smaller copy of the machine placed in a grid. */
const unitProjection = (base, s, t) => ({
  ...base,
  origin: k.iso([t[0], t[1], 0], base),
  scale: base.scale * s,
});

const SLOT_PITCH = 26; // between PCIe x16 slots, front to back
const UNIT_GAP = 8;
// The network switch the machines' cables meet at, on the zone's right edge (several machines).
const SWITCH = { x: -38, y: -84, w: 14, d: 112, r: 1.2 };
// Where another machine is offered: a pad in front of the switch column, clear of cables and of
// the dock (whose tall plates would cover anything behind it).
const COUNT_PAD = { x: -41, y: 30, w: 22, d: 22, r: 3 };

/**
 * Where the machine stands: one board (cards: GPUs in it), or a grid of identical machines drawn
 * as smaller copies, each scaled by `s` and placed at `t` (the grid chosen for the largest copies,
 * growing the bench a little when that helps).
 */
export function layoutOf(c) {
  const hw = c.hw;
  if (!hw) return { extra: 0, units: null, cards: 1 };
  if (hw.countUnit === 'gpu')
    return { extra: (hw.gpus - 1) * SLOT_PITCH, units: null, cards: hw.gpus };
  const n = hw.machines ?? 1;
  const cards = hw.gpusPerMachine ?? 1;
  if (c.nodes?.compact) return { extra: 0, units: null, cards, compact: true };
  if (n <= 1) return { extra: 0, units: null, cards };
  const W = SWITCH.x - 4 - BOARD_ZONE.x;
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    for (let extra = 0; extra <= 100; extra += 20) {
      const D = BOARD_ZONE.d + extra;
      const s = Math.min(
        1,
        (W - (cols - 1) * UNIT_GAP) / cols / BOARD_ZONE.w,
        (D - (rows - 1) * UNIT_GAP) / rows / BOARD_ZONE.d,
      );
      const score = s - extra * 0.0015;
      if (!best || score > best.score) best = { cols, rows, extra, s, score };
    }
  }
  const { cols, rows, extra, s } = best;
  const cw = (W - (cols - 1) * UNIT_GAP) / cols;
  const ch = (BOARD_ZONE.d + extra - (rows - 1) * UNIT_GAP) / rows;
  const zc = [BOARD_ZONE.x + BOARD_ZONE.w / 2, BOARD_ZONE.y + BOARD_ZONE.d / 2];
  const units = Array.from({ length: n }, (_, i) => {
    const cx = BOARD_ZONE.x + (i % cols) * (cw + UNIT_GAP) + cw / 2;
    const cy = BOARD_ZONE.y + Math.floor(i / cols) * (ch + UNIT_GAP) + ch / 2;
    return { i, s, t: [cx - s * zc[0], cy - s * zc[1]], centre: [cx, cy] };
  });
  return { extra, units, cards };
}

const at = (point) => k.iso(point, P);
const S = (paths, style) => k.solidSvg(paths, style);
const L = (d, style) => k.lineSvg(d, style);
const D = (points, style) => k.dotsSvg(points, style);
const slab = (plan, z, h, steps = 3, bevel = 0) => k.slabOf(plan, z, h, P, steps, bevel);
const byDepth = (points) => [...points].sort((a, b) => depth2(a) - depth2(b));
const fx = (n) => Math.round(n * 100) / 100;
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

/** Local (u, v) → the vertical face y = Y: u is world x, v is −z. */
const frontPlane = (y) => k.sideMatrix([0, y], 0, P, 'left');
/** Local (u, v) → the vertical face x = X: u is world −y, v is −z. */
const sidePlane = (x) => k.sideMatrix([x, 0], 0, P, 'right');
/** Local (u, v) → the horizontal face at z: u along world x, v along world y. */
const topPlane = (z) => k.topMatrix([0, 0], z, P, 'x');

// ---------- readable labels ----------
// Engraved words sit on the part they name at the part's own size: decoration (the parts layer is
// aria-hidden; the figure's text description says the same), drawn only where they read
// (faceText). The words a scene is about are also set as callouts, flat tags at least LABEL_PX
// tall on screen, painted above every part (calloutsSvg) and kept clear of each other. PX is the
// screen px per frame unit, set by the live figure; 0 (static figures, the stacked thumbnail)
// asks for no callouts. A live figure too small for callouts over it (phones) draws none: its
// callouts' words are listed as HTML keys under it instead (calloutKeys, bench.js).
let PX = 0;
let REGION = frameRegion(); // the live figure's fitting region: callouts stay inside it
const LABEL_PX = 12; // the page's floor for words a visitor reads (ui-walk.mjs type)
const CALLOUT_LEAST = 1; // px per frame unit below which a callout would cover the drawing
const calloutsOn = () => PX > 0;
const calloutsDrawn = () => PX >= CALLOUT_LEAST;
let CALLOUTS = [];
// Engraved words are decoration (the callouts and keys say them at full size): each is drawn only
// where it reads, at least FACE_PX tall on screen (ui-walk.mjs type), else left off. A static
// figure (PX 0: no screen scale known, a thumbnail) draws none.
const FACE_PX = 10;
/** The scale of the plane a transform starts with (its leading matrix), 1 without one. */
function planeScale(transform = '') {
  const m = /^\s*matrix\(([^)]+)\)/.exec(transform);
  if (!m) return 1;
  const [a, b, c, d] = m[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  return Math.sqrt(Math.abs(a * d - b * c));
}
function faceText(transform, text, { scale = planeScale(transform), ...opts } = {}) {
  return (opts.size ?? 3) * scale * PX >= FACE_PX ? k.faceTextSvg(transform, text, opts) : '';
}
/**
 * The words of the last live build's callouts, one string per callout, when the figure is too
 * small to draw them (bench.js lists them under it); null when they are drawn or none were asked.
 */
export function calloutKeys() {
  return calloutsOn() && !calloutsDrawn() ? CALLOUTS.map((c) => c.key ?? c.lines.join(' ')) : null;
}
/**
 * Ask for a callout at frame point `pt`, one line per entry of `lines`: centred on it, or with
 * `start` its left edge there (beside what it names). `key`: its words as one line when they are
 * listed under a small figure (lines of several things joined with separators), else the lines
 * joined. Returns '' (calloutsSvg draws them all).
 */
function callout(pt, lines, { start = false, key = null } = {}) {
  if (!calloutsOn() || !lines.length) return '';
  const fs = LABEL_PX / PX;
  const pad = fs * 0.45;
  // A monospace advance (0.6em) plus the face text's letter spacing.
  const w = Math.max(...lines.map((t) => String(t).length)) * fs * 0.62 + pad * 2.4;
  const h = (lines.length - 1) * fs * 1.3 + fs + pad * 2;
  CALLOUTS.push({ ax: pt[0], ay: pt[1], w, h, lines, start, key });
  return '';
}
/**
 * The plate's lowest outline point at screen x (frame units): the front edges of the slab and
 * its feet seen from the current side; null outside the plate. Every pair of the slab's corners
 * (top and underside) spans the outline, so the largest y over the pairs that cross x is it.
 */
function plateLowAt(corners, x) {
  let low = null;
  for (let i = 0; i < corners.length; i++)
    for (let j = i + 1; j < corners.length; j++) {
      const [a, b] = [corners[i], corners[j]];
      if (a[0] === b[0] || (a[0] - x) * (b[0] - x) > 0) continue;
      const y = a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
      if (low == null || y > low) low = y;
    }
  return low;
}
/**
 * The callouts asked for in this frame. Each stands in the free room under the plate's front
 * edges, as near below what it names as the frame allows, with a leader line up to it: a tag
 * never covers a part, an engraving or another tag. One that finds no room there (a short frame)
 * stays on what it names, moved the least up or down to clear the others.
 */
function calloutsSvg() {
  if (!CALLOUTS.length) return '';
  const fs = LABEL_PX / PX;
  const pad = fs * 0.45;
  const gap = fs * 0.4;
  const corners = [0, -BENCH_H - FOOT_H].flatMap((z) =>
    k.corners(BENCH, 0).map(([x, y]) => at([x, y, z])),
  );
  const xs = corners.map(([x]) => x);
  const left = REGION.x + gap;
  const right = REGION.x + REGION.w - gap;
  const bottom = REGION.y + REGION.h - gap;
  /** The plate's lowest point over [x0, x1]: its ends and any corner between them. */
  const lowOver = (x0, x1) => {
    const ys = [x0, x1, ...xs.filter((x) => x > x0 && x < x1)]
      .map((x) => plateLowAt(corners, x))
      .filter((y) => y != null);
    return ys.length ? Math.max(...ys) : null;
  };
  const placed = [];
  const hit = (a) =>
    placed.find(
      (b) =>
        a.x < b.x + b.w + gap &&
        b.x < a.x + a.w + gap &&
        a.y < b.y + b.h + gap &&
        b.y < a.y + a.h + gap,
    );
  // A leader runs from what a tag names to the tag's top edge; it never crosses another tag.
  const leaderOf = (t) => [t.ax, t.ay, Math.max(t.x + pad, Math.min(t.x + t.w - pad, t.ax)), t.y];
  const crosses = ([x0, y0, x1, y1], b) => {
    for (let i = 0; i <= 16; i++) {
      const x = x0 + ((x1 - x0) * i) / 16;
      const y = y0 + ((y1 - y0) * i) / 16;
      if (x > b.x - gap && x < b.x + b.w + gap && y > b.y - gap && y < b.y + b.h + gap) return true;
    }
    return false;
  };
  const clear = (t) =>
    !hit(t) &&
    !placed.some((b) => crosses(leaderOf(t), b) || (b.leader && crosses(leaderOf(b), t)));
  const step = fs * 1.5;
  for (const c of [...CALLOUTS].sort((a, b) => a.ax - b.ax)) {
    const home = c.start ? c.ax : c.ax - c.w / 2;
    let best = null;
    for (let i = 0; i < 80 && !best; i++) {
      const dx = (i % 2 ? -1 : 1) * Math.ceil(i / 2) * step;
      const x = Math.max(left, Math.min(right - c.w, home + dx));
      const low = lowOver(x, x + c.w);
      if (low == null) continue;
      // As near under the plate as the tags already there allow.
      for (let y = low + gap * 2.5; y + c.h <= bottom && !best; y += c.h + gap) {
        const t = { ...c, x, y, leader: true };
        if (clear(t)) best = t;
      }
    }
    if (!best) {
      // No room under the plate: on what it names, clear of the tags placed so far.
      for (const down of [true, false]) {
        const t = { ...c, x: home, y: c.ay - c.h / 2, leader: false };
        for (let i = 0; i < 8; i++) {
          const o = hit(t);
          if (!o) break;
          t.y = down ? o.y + o.h + gap : o.y - t.h - gap;
        }
        if (!hit(t) && (!best || Math.abs(t.y - c.ay) < Math.abs(best.y - c.ay))) best = t;
      }
      best ??= { ...c, x: home, y: c.ay - c.h / 2, leader: false };
    }
    placed.push(best);
  }
  // Every leader under every tag.
  const leaders = placed
    .filter((t) => t.leader)
    .map((t) => {
      const [x0, y0, x1, y1] = leaderOf(t);
      return (
        `<path class="bench-leader" d="M${fx(x0)} ${fx(y0)}L${fx(x1)} ${fx(y1)}"/>` +
        `<circle class="bench-leader-dot" cx="${fx(x0)}" cy="${fx(y0)}" r="${fx(fs * 0.2)}"/>`
      );
    })
    .join('');
  return (
    (leaders ? `<g class="bench-callout">${leaders}</g>` : '') +
    placed
      .map(({ x, y, w, h, lines, start }) => {
        const tx = fx(start ? x + pad * 1.2 : x + w / 2);
        const rows = lines
          .map(
            (t, i) =>
              `<tspan x="${tx}" y="${fx(y + pad + fs * 0.8 + i * fs * 1.3)}">${esc(t)}</tspan>`,
          )
          .join('');
        return (
          `<g class="bench-callout"><rect x="${fx(x)}" y="${fx(y)}" width="${fx(w)}" height="${fx(h)}" rx="${fx(pad * 0.7)}"/>` +
          `<text class="iso-face-text" data-tone="hi" font-size="${fx(fs)}" text-anchor="${start ? 'start' : 'middle'}">${rows}</text></g>`
        );
      })
      .join('')
  );
}
const rectPath = (x, y, w, h, r = 0) =>
  k.pathOf(k.roundedPlan({ x, y, w, d: h, r }, r ? 3 : 1), true);
const screws = (plan, inset, z, size = 0.5) =>
  L(
    k
      .corners(plan, inset)
      .map(([x, y]) => k.ring(x, y, 1.6, z, P, 14))
      .join(''),
    { tone: 'lo' },
  ) +
  D(
    k.corners(plan, inset).map(([x, y]) => at([x, y, z])),
    { size },
  );

// ---------- memory cells: one gauge for VRAM, unified memory and DIMM chips ----------
const CELL_STEPS = [2, 3, 4, 8, 16, 32];
/**
 * Cell size so a bank has at most 32 cells (a 32 GB card is 16 × 2 GB, 128 GB is 32 × 4 GB).
 * `least` is the smallest cell: unified memory comes in a few large packages.
 */
export function cellsOf(capacityGb, least = 2) {
  const gb =
    CELL_STEPS.find((g) => g >= least && capacityGb / g <= 32) ?? Math.ceil(capacityGb / 32);
  return { gb, count: Math.ceil(capacityGb / gb - 1e-9) };
}

/**
 * Bands laid into a bank of cells in order, each { kind, gb }. Returns, per cell, the filled
 * spans [{ kind, from, to }] as fractions 0..1 of the cell.
 */
function spansOf(bands, cellGb, count) {
  const out = Array.from({ length: count }, () => []);
  let at0 = 0;
  for (const band of bands) {
    if (!(band.gb > 0)) continue;
    const from = at0;
    const to = Math.min(at0 + band.gb, cellGb * count);
    for (let i = Math.floor(from / cellGb); i < count && i * cellGb < to; i++) {
      const a = Math.max(from, i * cellGb) / cellGb - i;
      const b = Math.min(to, (i + 1) * cellGb) / cellGb - i;
      if (b - a > 1e-4) out[i].push({ kind: band.kind, from: a, to: b });
    }
    at0 = to;
  }
  return out;
}

const FILL_KINDS = ['w', 'kv', 'oh', 'os'];
/**
 * Fill kinds per cell for the frame being drawn: one model fills weights, KV cache, engine
 * overhead; several models each fill weights (`w`), reserved cache (`r`) and busy-time cache at
 * the 95th percentile (`b`), in their own pattern (`w0`, `r0`, `b0`, `w1`, …), and their engines'
 * overhead together (`oh`). Set by buildBench.
 */
let KINDS = FILL_KINDS;
const mixKinds = (n) => [
  ...Array.from({ length: n }, (_, i) => [`w${i}`, `r${i}`, `b${i}`]).flat(),
  'oh',
  'os',
];
/**
 * Fill rectangles for one cell window in its own plane. `axis` 'up' fills from the bottom
 * (local v decreasing), 'along' fills along local u. Every kind always has a rect (zero size when
 * absent), so a changed build morphs the same nodes and bench.js can tween them.
 */
function cellFill(win, spans, axis, index) {
  return KINDS.map((kind) => {
    const span = spans.find((s) => s.kind === kind) ?? { from: 0, to: 0 };
    const [a, b] = [span.from, span.to];
    let r;
    if (axis === 'up') {
      const y = win.y + win.h * (1 - b);
      r = { x: win.x, y, w: win.w, h: win.h * (b - a) };
    } else r = { x: win.x + win.w * a, y: win.y, w: win.w * (b - a), h: win.h };
    // A model's own cells: its pattern (data-m) and which part of its memory (data-p).
    const m = /^([wrb])(\d+)$/.exec(kind);
    const model = m ? ` data-m="${Math.min(5, Number(m[2]))}" data-p="${m[1]}"` : '';
    return `<rect class="bench-cell" data-kind="${kind}"${model} data-i="${index}" data-tween="" x="${fx(r.x)}" y="${fx(r.y)}" width="${fx(r.w)}" height="${fx(r.h)}"/>`;
  }).join('');
}

/**
 * The cards that carry one machine's GPU memory: `n` banks of `perGb`, and each card's `share` of
 * what is loaded. An engine that splits a model over the GPUs (tensor or layer split) spreads it
 * evenly (estimate); one that runs on one GPU leaves the others idle. Unified memory is one bank.
 */
export function cardsOf(hw) {
  if (hw.memory === 'unified') return { n: 1, perGb: hw.capacityGb, split: false, share: () => 1 };
  const n = hw.gpus ?? 1;
  const split = n > 1 && Boolean(hw.split);
  return {
    n,
    perGb: split || n === 1 ? hw.capacityGb / n : hw.capacityGb,
    split,
    share: (i) => (n === 1 || split ? 1 / n : i === 0 ? 1 : 0),
  };
}

/** Several models on one machine (`c.deployments` with more than one entry), else null. */
export function mixOf(c) {
  const list = c.deployments;
  return list && list.length > 1 ? list : null;
}

/**
 * One deployment's memory on one machine (estimates from the load model): its weights (the file
 * alone), its engine's own overhead, the cache its engine reserves up front, and the cache that
 * grows only while it is busy, at the 95th percentile of that machine's streams. A swapped-out or not yet ready
 * model holds none, and deployments that share one loaded copy (same model, version and engine)
 * count it once, at the first of them.
 */
export function deploymentMemory(d) {
  const r = d.result;
  const m = r?.memory;
  if (!m || d.resident !== true || r.sharesModelWith?.some((j) => j < r.index))
    return { weights: 0, overhead: 0, reserved: 0, busy: 0 };
  // The machine's own busy streams: weights and caches are held per machine, not per build.
  const streams = r.streams?.perMachine?.p95 ?? r.streams?.p95 ?? 0;
  return {
    weights: m.weightsGb ?? 0,
    overhead: m.overheadGb ?? 0,
    reserved: m.kvReservedGb ?? 0,
    busy: m.allocation === 'dynamic' ? (m.kvPerSessionGb ?? 0) * streams : 0,
  };
}
/** A deployment's model, by name; a member still being chosen by its place ("Model 2"). */
export const deploymentName = (d) =>
  d.name ?? d.model?.name ?? `Model ${(d.index ?? 0) + 1}, not chosen yet`;

/** Bands in the GPU-addressable memory for the chosen version, for a card holding `share` of it. */
function memoryBands(c, share = 1) {
  const ch = c.chosen;
  const A = c.assumptions;
  const cap = ch?.capacityGb ?? c.hw?.capacityGb ?? 0;
  const reserved = [];
  if (c.hw?.memory === 'unified') {
    const pool = cap * (c.hw.gpuShare ?? A.unifiedGpuShare) - (c.opts.reserve ? A.reserveGb : 0);
    reserved.push({ kind: 'os', gb: cap - pool, tail: true });
  } else if (c.hw && c.opts.reserve)
    reserved.push({ kind: 'os', gb: A.reserveGb * share, tail: true });
  const mix = mixOf(c);
  if (mix) {
    const mems = mix.map((d) => [d, deploymentMemory(d)]);
    return {
      bands: [
        ...mems.flatMap(([d, m]) => [
          { kind: `w${d.index}`, gb: m.weights * share },
          { kind: `r${d.index}`, gb: m.reserved * share },
          { kind: `b${d.index}`, gb: m.busy * share },
        ]),
        // The engines' own overhead, apart from the weights (QA 36).
        { kind: 'oh', gb: mems.reduce((n, [, m]) => n + m.overhead, 0) * share },
      ],
      reserved,
    };
  }
  if (!ch || !ch.fits) return { bands: [], reserved };
  const oh = A.engineOverheadGb;
  const weights = Math.max(0, ch.gpuGb - ch.kvGb - oh);
  return {
    bands: [
      { kind: 'w', gb: weights * share },
      { kind: 'kv', gb: ch.kvGb * share },
      { kind: 'oh', gb: oh * share },
    ],
    reserved,
  };
}

/** One bank's memory in GB: model weights, KV cache, engine overhead, kept, free. */
function bankOf(c, capacity, share) {
  const { bands, reserved } = memoryBands(c, share);
  const gb = (kind) => bands.reduce((n, b) => n + (b.kind.startsWith(kind) ? b.gb : 0), 0);
  const kept = reserved.reduce((n, r) => n + r.gb, 0);
  const mix = Boolean(mixOf(c));
  // Several models: each one's weights and cache (reserved plus busy-time), the engines' overhead.
  const weights = gb('w');
  const kv = mix ? gb('r') + gb('b') : gb('kv');
  const overhead = gb('oh');
  const used = weights + kv + overhead;
  return {
    capacity,
    weights,
    kv,
    overhead,
    kept,
    free: Math.max(0, capacity - used - kept),
    over: Math.max(0, used - (capacity - kept)),
  };
}

/**
 * The GPU-addressable memory in GB (estimates): what holds the model, its KV cache and the engine,
 * what is kept for the system, what is free; on desktops the system RAM with its spill; and, with
 * several GPUs or machines, each one's own (`units`: a card's share, or a machine's full copy).
 */
export function memoryOf(c) {
  const hw = c.hw;
  if (!hw) return null;
  const ram =
    hw.memory === 'dedicated' && hw.ramGb != null
      ? { total: hw.ramGb, os: c.assumptions.osRamGb, spill: c.chosen?.fits ? c.chosen.ramGb : 0 }
      : null;
  const cards = cardsOf(hw);
  let units = null;
  if (hw.countUnit === 'gpu' && cards.n > 1)
    units = Array.from({ length: cards.n }, (_, i) => ({
      label: `GPU ${i + 1}`,
      idle: cards.share(i) === 0,
      ...bankOf(c, cards.perGb, cards.share(i)),
    }));
  else if ((hw.machines ?? 1) > 1)
    units = Array.from({ length: hw.machines }, (_, i) => ({
      label: `${hw.short} ${i + 1}, a full copy`,
      idle: false,
      ...bankOf(c, hw.capacityGb, 1),
    }));
  const mix = mixOf(c);
  return {
    unified: hw.memory === 'unified',
    ...bankOf(c, hw.capacityGb, 1),
    loaded: mix ? mix.some((d) => d.resident === true) : Boolean(c.chosen?.fits),
    ram,
    units,
    // Several models: each one's own share of the machine's memory.
    models: mix
      ? mix.map((d) => ({
          key: d.key,
          index: d.index,
          label: deploymentName(d),
          resident: d.resident,
          ...deploymentMemory(d),
        }))
      : null,
  };
}

/** Cell spans for a bank holding `share` of the load, with reserved memory at its end. */
function bankSpans(c, cells, share = 1) {
  const { bands, reserved } = memoryBands(c, share);
  const tail = reserved.reduce((n, r) => n + r.gb, 0);
  const total = cells.gb * cells.count;
  // What is loaded stops where the kept memory starts; anything past it is drawn off the machine.
  const spans = spansOf(clampBands(bands, total - tail), cells.gb, cells.count);
  if (tail > 0) {
    const tailSpans = spansOf(
      [
        { kind: 'gap', gb: total - tail },
        { kind: 'os', gb: tail },
      ],
      cells.gb,
      cells.count,
    );
    tailSpans.forEach((list, i) => spans[i].push(...list.filter((s) => s.kind === 'os')));
  }
  return spans;
}

/** Bands cut off at `room` GB (in order); `from` skips that many GB first (the overflow's start). */
function clampBands(bands, room, from = 0) {
  const out = [];
  let at0 = 0;
  for (const b of bands) {
    const a = Math.max(at0, from);
    const e = Math.min(at0 + b.gb, from + room);
    if (e > a) out.push({ ...b, gb: e - a });
    at0 += b.gb;
  }
  return out;
}

/** Screen points of a floor plan raised from z0 to z1 (for the hull of a hit region). */
const boxPoints = (plan, z0, z1) =>
  k.roundedPlan(plan, 4).flatMap(([x, y]) => [at([x, y, z0]), at([x, y, z1])]);

/** Memory cells in rows along the top of a plan (a card's cooler or a server card's top edge). */
function topStrip(plan, cells, { rows = 2, inset = 8, tail = 34, along = 'x' } = {}) {
  const perRow = Math.ceil(cells.count / rows);
  const plans = [];
  if (along === 'x') {
    const L = plan.w - inset - tail;
    const w = Math.min(6.4, L / perRow - 1.2);
    const d = Math.min(6.4, (plan.d - 5) / rows - 1.2);
    for (let i = 0; i < cells.count; i++)
      plans.push({
        x: plan.x + inset + (i % perRow) * (w + 1.2),
        y: plan.y + 2.5 + Math.floor(i / perRow) * (d + 1.2),
        w,
        d,
        r: 0.4,
      });
  } else {
    const L = plan.d - inset - tail;
    const d = Math.min(6.4, L / perRow - 1.2);
    const w = Math.min(6.4, (plan.w - 3) / rows - 1);
    for (let i = 0; i < cells.count; i++)
      plans.push({
        x: plan.x + 1.5 + Math.floor(i / perRow) * (w + 1),
        y: plan.y + inset + (i % perRow) * (d + 1.2),
        w,
        d,
        r: 0.4,
      });
  }
  const xs = plans.flatMap((p) => [p.x, p.x + p.w]);
  return { plans, x0: Math.min(...xs), x1: Math.max(...xs) };
}

/** The strip's cells: raised chips with fill windows on top; records its hit outline. */
function stripSvg(strip, z, spans, unit) {
  const out = [];
  for (const p of strip.plans) out.push(S(slab(p, z, 1, 1), { tone: 'mid', crease: 'lo' }));
  const wells = [];
  const fills = [];
  strip.plans.forEach((p, i) => {
    const win = { x: p.x + 0.6, y: p.y + 0.6, w: p.w - 1.2, h: p.d - 1.2 };
    wells.push(`<path class="bench-well" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`);
    fills.push(cellFill(win, spans[i], 'along', i));
  });
  out.push(
    `<g transform="${topPlane(z + 1)}">${wells.join('')}<g class="bench-fills" data-axis="along">${fills.join('')}</g></g>`,
  );
  cellHulls.push({ unit, pts: strip.plans.flatMap((p) => boxPoints(p, z, z + 1)) });
  return out.join('');
}

// ---------- bench ----------
function bench(c, decided) {
  const out = [`<path class="iso-halo" d="${k.haloOf(BENCH, -BENCH_H - FOOT_H, BENCH_H, P)}"/>`];
  for (const [x, y] of byDepth(k.corners(BENCH, 24))) {
    out.push(S(k.cylinder(x, y, 8, -BENCH_H - FOOT_H, 1.6, P, 28), { tone: 'lo' }));
    out.push(S(k.cylinder(x, y, 6, -BENCH_H - FOOT_H + 1.6, FOOT_H - 1.6, P, 28), { tone: 'mid' }));
  }
  out.push(S(slab(BENCH, -BENCH_H, BENCH_H, 8, 1.6), { tone: 'mid' }));
  out.push(L(k.planOutline(k.insetPlan(BENCH, 5), 0, P), { tone: 'lo' }));
  out.push(screws(BENCH, 11, 0));
  // Bays: where each part of the build will stand (faint inlays until something fills them). A
  // phone or tablet runs its app itself: no place for an engine box or a monitor.
  const zones = c.hw?.drawing === 'phone' ? [ZONE, DOCK] : [ZONE, DOCK, ENGINE_ZONE, OUT_ZONE];
  for (const zone of zones) {
    out.push(L(k.planOutline(zone, 0, P, 4), { tone: 'faint' }));
    out.push(
      D(
        k.corners(zone, 3).map(([x, y]) => at([x, y, 0])),
        { size: 0.45, tone: 'lo' },
      ),
    );
  }
  // Ruler strip along the front edge.
  const strip = { x: 6, y: STRIP_Y + 4, w: 196, d: 7, r: 1 };
  out.push(S(slab(strip, 0, 0.6, 3), { tone: 'lo', crease: 'none' }));
  const t = k.topTicks(strip.x + 4, strip.x + strip.w - 4, 4, 5, strip.y + 0.8, 0.6, [2, 3.6], P);
  out.push(L(t.minor, { tone: 'lo' }), L(t.major, { tone: 'mid' }));
  // Step lamps: one per step of the build, a raised lit cap once decided, an empty ring while open.
  const lamps = { x: -128, y: STRIP_Y + 1, w: 112, d: 13, r: 2 };
  out.push(S(slab(lamps, 0, 1.2, 3, 0.4), { tone: 'mid' }));
  out.push(L(k.planOutline(k.insetPlan(lamps, 1.8), 1.2, P, 3), { tone: 'faint' }));
  decided.forEach((on, i) => {
    const x = lamps.x + 10 + i * 13.2;
    const y = lamps.y + lamps.d / 2;
    out.push(L(k.ring(x, y, 3, 1.2, P, 20), { tone: 'lo' }));
    out.push(
      `<g class="bench-lamp" data-on="${on ? 1 : 0}">${
        on
          ? S(k.cylinder(x, y, 2.2, 1.2, 1.8, P, 18), { tone: 'hi', crease: 'lo' }) +
            D([at([x, y, 3])], { size: 0.8, tone: 'hi' })
          : L(k.ring(x, y, 1.2, 1.2, P, 14), { tone: 'faint' })
      }</g>`,
    );
  });
  return out.join('');
}

// ---------- dedicated-GPU desktop ----------
// The board's right edge is flush with the headers, so the cable plugs stand on the bench beside it.
const BASE_MB = { x: -200, y: -88, w: 176, d: 140, r: 3 };
let MB = BASE_MB;
const MB_Z = 4;
const MB_TOP = 5.6;
const DIMM_X = -126;
const DIMM_W = 88;
const DIMM_YS = [-82, -73, -64, -55];
const PCIE = { x: -192, y: 37, w: 104, d: 5, r: 0.8 };

function motherboard(c) {
  const out = [`<path class="iso-halo" d="${k.haloOf(MB, 0, 6, P)}"/>`];
  const posts = [
    ...k.corners(MB, 7),
    [MB.x + MB.w / 2, MB.y + 7],
    [MB.x + MB.w / 2, MB.y + MB.d - 7],
  ];
  for (const [x, y] of byDepth(posts))
    out.push(S(k.cylinder(x, y, 2.6, 0, MB_Z, P, 18), { tone: 'lo' }));
  out.push(S(slab(MB, MB_Z, MB_TOP - MB_Z, 4, 0.5), { tone: 'lo' }));
  out.push(L(k.planOutline(k.insetPlan(MB, 3), MB_TOP, P, 3), { tone: 'faint' }));
  out.push(
    D(
      posts.map(([x, y]) => at([x, y, MB_TOP])),
      { size: 0.55 },
    ),
  );
  // Back I/O shield and VRM heatsinks along the back edge, fins as closed slots.
  const io = { x: MB.x + 2, y: MB.y + 2, w: 46, d: 10, r: 1 };
  out.push(S(slab(io, MB_TOP, 14, 3, 0.5), { tone: 'mid' }));
  out.push(
    L(
      [0, 1, 2, 3]
        .map((i) =>
          k.planOutline(
            { x: io.x + 4 + i * 10.5, y: io.y + 3, w: 7, d: 4, r: 1 },
            MB_TOP + 14,
            P,
            2,
          ),
        )
        .join(''),
      { tone: 'lo' },
    ),
  );
  const vrm = { x: MB.x + 52, y: MB.y + 3, w: 54, d: 9, r: 1.2 };
  out.push(S(slab(vrm, MB_TOP, 10, 3, 0.5), { tone: 'mid' }));
  out.push(
    L(
      Array.from({ length: 12 }, (_, i) =>
        k.planOutline(
          { x: vrm.x + 3 + i * 4.1, y: vrm.y + 1.6, w: 1.6, d: vrm.d - 3.2, r: 0.8 },
          MB_TOP + 10,
          P,
          2,
        ),
      ).join(''),
      { tone: 'lo' },
    ),
  );
  // CPU socket: frame, heat spreader, retention lever.
  const sock = { x: MB.x + 22, y: MB.y + 22, w: 38, d: 38, r: 2 };
  out.push(S(slab(sock, MB_TOP, 1.6, 3, 0.4), { tone: 'mid' }));
  const ihs = k.insetPlan(sock, 7);
  out.push(S(slab(ihs, MB_TOP + 1.6, 1.8, 3, 0.6), { tone: 'hi', crease: 'lo' }));
  out.push(L(k.planOutline(k.insetPlan(ihs, 3), MB_TOP + 3.4, P, 3), { tone: 'faint' }));
  const lever = { x: sock.x + sock.w + 1, y: sock.y + 3, w: 1.6, d: sock.d - 6, r: 0.8 };
  out.push(S(slab(lever, MB_TOP, 2.2, 2), { tone: 'mid' }));
  // DIMM slots with latches at both ends.
  for (const y of DIMM_YS) {
    out.push(S(slab({ x: DIMM_X, y, w: DIMM_W, d: 3.2, r: 0.6 }, MB_TOP, 3, 2), { tone: 'mid' }));
    out.push(
      L(k.lineOnTop([DIMM_X, y + 1.6], [DIMM_X + DIMM_W, y + 1.6], MB_TOP + 3, P), { tone: 'lo' }),
    );
    for (const x of [DIMM_X - 2.6, DIMM_X + DIMM_W])
      out.push(S(slab({ x, y: y - 0.4, w: 2.6, d: 4, r: 0.6 }, MB_TOP, 4.6, 2), { tone: 'mid' }));
  }
  // M.2 heat spreader, chipset heatsink, second PCIe slot, the x16 slot the card stands in.
  const m2 = { x: MB.x + 30, y: MB.y + 76, w: 62, d: 10, r: 1.5 };
  out.push(S(slab(m2, MB_TOP, 1.6, 3, 0.4), { tone: 'mid' }));
  out.push(
    L(
      Array.from({ length: 6 }, (_, i) =>
        k.planOutline({ x: m2.x + 6 + i * 9, y: m2.y + 2.5, w: 5, d: 5, r: 1 }, MB_TOP + 1.6, P, 2),
      ).join(''),
      { tone: 'faint' },
    ),
  );
  out.push(D([at([m2.x + m2.w - 2.5, m2.y + m2.d / 2, MB_TOP + 1.6])], { size: 0.5 }));
  const chip = { x: MB.x + 120, y: MB.y + 70, w: 24, d: 24, r: 2 };
  out.push(S(slab(chip, MB_TOP, 4, 3, 0.6), { tone: 'mid' }));
  out.push(L(k.planOutline(k.insetPlan(chip, 4), MB_TOP + 4, P, 3), { tone: 'lo' }));
  out.push(L(k.planOutline(k.insetPlan(chip, 8), MB_TOP + 4, P, 3), { tone: 'faint' }));
  const pcie2 = { x: PCIE.x, y: PCIE.y - 22, w: 70, d: 4, r: 0.8 };
  out.push(S(slab(pcie2, MB_TOP, 3, 2), { tone: 'mid' }));
  out.push(
    L(
      k.lineOnTop([pcie2.x + 2, pcie2.y + 2], [pcie2.x + pcie2.w - 2, pcie2.y + 2], MB_TOP + 3, P),
      { tone: 'lo' },
    ),
  );
  // The x16 slots the cards stand in: one per GPU, front to back.
  const slots = c.hw.countUnit === 'gpu' ? c.hw.gpus : 1;
  for (let i = 0; i < slots; i++)
    out.push(S(slab({ ...PCIE, y: PCIE.y + SLOT_PITCH * i }, MB_TOP, 3.4, 2), { tone: 'mid' }));
  // Headers on the right edge: the engine cable lands on the back one, the model bus on the front one.
  out.push(S(slab(HEADER_BACK, MB_TOP, 4.4, 2, 0.4), { tone: 'mid' }));
  out.push(D(pinRows(HEADER_BACK, MB_TOP + 4.4), { size: 0.4, tone: 'mid' }));
  out.push(S(slab(HEADER_BUS, MB_TOP, 4.4, 2, 0.4), { tone: 'mid' }));
  out.push(D(pinRows(HEADER_BUS, MB_TOP + 4.4), { size: 0.4, tone: 'mid' }));
  out.push(screws(MB, 7, MB_TOP, 0.45));
  void c;
  return out.join('');
}

const HEADER_BACK = { x: -34, y: -78, w: 10, d: 14, r: 0.8 };
const HEADER_BUS = { x: -34, y: 6, w: 10, d: 16, r: 0.8 };
const pinRows = (plan, z) => {
  const pts = [];
  for (let y = plan.y + 2.5; y < plan.y + plan.d - 1.5; y += 2.6)
    for (const x of [plan.x + 3.5, plan.x + plan.w - 3.5]) pts.push(at([x, y, z]));
  return pts;
};

/**
 * GPU card `card` of `n` in this machine, standing in its PCIe slot (slots run front to back).
 * With one card its VRAM cells are the chips on the board's face; with several, the front card
 * hides the faces behind it, so every card also carries its cells along its top edge.
 */
function gpuCard(c, card = 0, n = 1) {
  const hw = c.hw;
  const bank = cardsOf(hw);
  const share = bank.share(card);
  const cells = cellsOf(bank.perGb);
  const rows = cells.count > 24 ? 3 : cells.count > 10 ? 2 : 1;
  const perRow = Math.ceil(cells.count / rows);
  const chipW = 6.4;
  const chipH = 6;
  const gap = 2.2;
  const DIE = 26;
  const L0 = Math.max(118, 14 + DIE + 8 + perRow * (chipW + gap) + 24);
  const x0 = PCIE.x - 2;
  const x1 = x0 + L0;
  const slotY = PCIE.y + SLOT_PITCH * card;
  const pcbY = slotY + 1.6;
  const pcb = { x: x0, y: pcbY, w: L0, d: 1.6, r: 0.3 };
  const z0 = MB_TOP + 1.6;
  const z1 = z0 + 38;
  // The cooler sits behind the board and stands a little taller: its fin stack shows above the PCB.
  const cooler = { x: x0 + 3, y: pcbY - 20, w: L0 - 6, d: 20, r: 2.4 };
  const coolTop = z1 + 6;
  const out = [`<path class="iso-halo" d="${k.haloOf({ ...cooler, d: 23 }, MB_TOP, 30, P)}"/>`];
  out.push(
    S(
      slab(
        { x: x0 - 2, y: cooler.y - 1, w: 1.4, d: 24, r: 0.3 },
        MB_TOP - 1,
        coolTop - MB_TOP + 1,
        2,
      ),
      { tone: 'mid' },
    ),
  );
  // Fin edges seen through the shroud's front lip above the board: bands that wrap the corners.
  const lip = [];
  for (let z = z1 + 2.4; z < coolTop - 0.8; z += 1.1) lip.push(k.sideSeam(cooler, z, P, 4));
  out.push(
    S(slab(cooler, z0 + 1, coolTop - z0 - 1, 4, 0.8), {
      tone: 'mid',
      inner:
        L(k.sideSeam(cooler, z1 + 1.2, P, 4), { tone: 'lo' }) + L(lip.join(''), { tone: 'faint' }),
    }),
  );
  // With several cards: a strip of memory cells along the cooler's top (two rows), fins around it.
  const strip = n > 1 ? topStrip(cooler, cells) : null;
  const fins = [];
  for (let x = cooler.x + 5; x <= cooler.x + cooler.w - 6; x += 3) {
    if (strip && x > strip.x0 - 2.5 && x < strip.x1 + 1) continue;
    fins.push(
      k.planOutline({ x, y: cooler.y + 2.4, w: 1.2, d: cooler.d - 4.8, r: 0.6 }, coolTop, P, 2),
    );
  }
  out.push(L(fins.join(''), { tone: 'lo' }));
  if (strip) out.push(stripSvg(strip, coolTop, bankSpans(c, cells, share), card));
  // Power connector on the top edge, with its pins.
  const pwr = { x: x1 - 30, y: cooler.y + 6, w: 13, d: 7, r: 0.8 };
  out.push(S(slab(pwr, coolTop, 3.6, 2, 0.4), { tone: 'hi', crease: 'lo' }));
  out.push(
    D(
      Array.from({ length: 6 }, (_, i) => at([pwr.x + 2 + i * 1.8, pwr.y + 3.5, coolTop + 3.6])),
      { size: 0.35, tone: 'lo' },
    ),
  );
  // The board standing in the slot.
  // The board standing in the slot, its gold-finger band wrapping the board's edges.
  out.push(
    `<g data-accent-for="hw count">${S(slab(pcb, z0 - 1.6, z1 - z0 + 1.6, 1), {
      tone: 'hi',
      crease: 'lo',
      inner: L(k.sideSeam(pcb, z0 + 1.6, P, 1), { tone: 'lo' }),
    })}</g>`,
  );
  const face = pcbY + pcb.d;
  const plane = frontPlane(face);
  const fingers = [];
  for (let x = x0 + 10; x < x0 + 90; x += 2)
    fingers.push(`M${fx(x)} ${-(z0 - 1.6)}V${-(z0 + 1.6)}`);
  out.push(`<g transform="${plane}">${L(fingers.join(''), { tone: 'faint' })}</g>`);
  // GPU package: substrate, die with its edge ring, decoupling caps round it.
  const midZ = z0 + 1.6 + (z1 - z0 - 1.6) / 2;
  const dx = x0 + 14;
  const sub = { x: dx, y: face, w: DIE, d: 0.8, r: 0.6 };
  out.push(S(slab(sub, midZ - DIE / 2, DIE, 2), { tone: 'mid', crease: 'lo' }));
  out.push(
    S(
      slab(
        { x: dx + 5, y: face + 0.8, w: DIE - 10, d: 1.2, r: 0.5 },
        midZ - DIE / 2 + 5,
        DIE - 10,
        2,
        0.4,
      ),
      { tone: 'hi', crease: 'lo' },
    ),
  );
  const capRing = [];
  for (let i = 0; i < 5; i++) {
    const u = dx + 3 + i * 5;
    capRing.push(
      at([u, face + 0.8, midZ + DIE / 2 - 2.2]),
      at([u, face + 0.8, midZ - DIE / 2 + 2.2]),
    );
  }
  out.push(D(capRing, { size: 0.42, tone: 'lo' }));
  // VRAM: the cells, one chip per cell, beside the package.
  const spans = bankSpans(c, cells, share);
  const chipsX = dx + DIE + 8;
  const bandH = rows * chipH + (rows - 1) * gap;
  const rowZ = Array.from({ length: rows }, (_, r) => midZ + bandH / 2 - chipH - r * (chipH + gap));
  const chipSolids = [];
  const wells = [];
  const fills = [];
  const chipAt = (i) => [chipsX + (i % perRow) * (chipW + gap), rowZ[Math.floor(i / perRow)]];
  if (n === 1)
    cellHulls.push({
      unit: 0,
      pts: boxPoints(
        { x: chipsX - 1.5, y: face, w: perRow * (chipW + gap) - gap + 3, d: 1.2, r: 0.3 },
        rowZ[rows - 1] - 1.5,
        rowZ[0] + chipH + 1.5,
      ),
    });
  for (let i = 0; i < cells.count; i++) {
    const [x, z] = chipAt(i);
    chipSolids.push(
      S(slab({ x, y: face, w: chipW, d: 1, r: 0.3 }, z, chipH, 1), { tone: 'mid', crease: 'lo' }),
    );
    const win = { x: x + 0.7, y: -(z + chipH - 0.7), w: chipW - 1.4, h: chipH - 1.4 };
    wells.push(`<path class="bench-well" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`);
    fills.push(cellFill(win, spans[i], 'up', i));
  }
  out.push(chipSolids.join(''));
  out.push(
    `<g transform="${frontPlane(face + 1)}">${wells.join('')}<g class="bench-fills">${fills.join('')}</g></g>`,
  );
  // Power stage: two columns of chokes beyond the memory.
  const vx = chipsX + perRow * (chipW + gap) + 3;
  const chokes = [];
  for (let col = 0; col < 2; col++)
    for (let r = 0; r < 3; r++) chokes.push({ x: vx + col * 7.4, z: midZ + 7.5 - r * 7.6 });
  for (const q of chokes) {
    out.push(
      S(slab({ x: q.x, y: face, w: 5.6, d: 2.6, r: 0.6 }, q.z - 2.8, 5.6, 2, 0.3), {
        tone: 'mid',
        crease: 'lo',
      }),
    );
  }
  // Mounting holes and a row of SMD parts under the memory.
  const smd = [];
  for (let x = chipsX; x < vx - gap; x += 3.4) smd.push(at([x + 1, face, rowZ[rows - 1] - 2.6]));
  out.push(D(smd, { size: 0.42, tone: 'lo' }));
  const hole = (x, z) => `M${fx(x + 1.4)} ${-z}a1.4 1.4 0 1 0 -2.8 0a1.4 1.4 0 1 0 2.8 0`;
  out.push(
    `<g transform="${plane}">${L(hole(x0 + 6, z1 - 4) + hole(x1 - 5, z1 - 4) + hole(x1 - 5, z0 + 5), { tone: 'lo' })}</g>`,
  );
  return out.join('');
}

/**
 * System RAM: the sticks in their slots. The front stick's chips are the gauge for all of it (a
 * stick behind another can't be seen): the OS share first, then what the model spills from the GPU.
 */
function dimms(c) {
  const gb = c.hw.ramGb;
  const n = gb > 96 ? 4 : 2;
  const slots = n === 4 ? DIMM_YS : [DIMM_YS[1], DIMM_YS[3]];
  const chipsPer = 8;
  const ch = c.chosen;
  const spill = ch && ch.fits ? ch.ramGb : 0;
  const spans = spansOf(
    [
      { kind: 'os', gb: c.assumptions.osRamGb },
      { kind: 'w', gb: spill },
    ],
    gb / chipsPer,
    chipsPer,
  );
  const out = [];
  const z0 = MB_TOP + 3;
  const h = 26;
  slots.forEach((y, s) => {
    const isFront = s === slots.length - 1;
    const stick = { x: DIMM_X + 1, y: y + 1, w: DIMM_W - 2, d: 1.2, r: 0.3 };
    const face = stick.y + stick.d;
    const parts = [S(slab(stick, z0, h, 1, 0), { tone: 'mid', crease: 'lo' })];
    parts.push(
      S(
        slab(
          { x: stick.x + 2, y: stick.y - 0.6, w: stick.w - 4, d: 2.4, r: 0.6 },
          z0 + h - 5,
          5,
          2,
          0.3,
        ),
        { tone: 'hi', crease: 'lo' },
      ),
    );
    parts.push(
      `<g transform="${frontPlane(face)}">${L(`M${stick.x} ${-(z0 + 3)}H${stick.x + stick.w}`, { tone: 'faint' })}</g>`,
    );
    if (isFront) {
      const wells = [];
      const fills = [];
      for (let i = 0; i < chipsPer; i++) {
        const x = stick.x + 6 + i * 9.6;
        parts.push(
          S(slab({ x, y: face, w: 7.4, d: 0.7, r: 0.3 }, z0 + 6, 10, 1), {
            tone: 'lo',
            crease: 'faint',
          }),
        );
        const win = { x: x + 0.8, y: -(z0 + 15.2), w: 5.8, h: 8.4 };
        wells.push(`<path class="bench-well" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`);
        fills.push(cellFill(win, spans[i], 'up', i));
      }
      parts.push(
        `<g transform="${frontPlane(face + 0.7)}">${wells.join('')}<g class="bench-fills">${fills.join('')}</g></g>`,
      );
      // The capacity: engraved on the stick, and called out above it where the figure is large.
      parts.push(
        calloutsOn()
          ? callout(at([stick.x + stick.w / 2, stick.y, z0 + h + 10]), [`${gb1(gb)} GB RAM`])
          : faceText(
              `${frontPlane(stick.y + 1.8)} translate(${stick.x + 5} ${-(z0 + h - 1.6)})`,
              `${gb1(gb)} GB`,
              { size: 2.6, tone: 'mid' },
            ),
      );
    }
    out.push(`<g data-accent-for="ram">${parts.join('')}</g>`);
  });
  return out.join('');
}

// ---------- unified-memory machines ----------
const UNIFIED_STYLE = {
  laptop: { w: 176, d: 84, fans: 2, notch: true, battery: true },
  mbair5: { w: 160, d: 78, fans: 0, notch: true, battery: true }, // fanless (Apple spec page)
  winlaptop16: { w: 170, d: 84, fans: 1, battery: true },
  studiom5u: { w: 168, d: 140, fans: 1, tower: true, chassis: true },
  minim5pro: { w: 132, d: 118, fans: 1, chassis: true },
  strixhalo: { w: 164, d: 120, fans: 2, chassis: true },
  dgxspark: { w: 160, d: 130, fans: 0, grille: true, chassis: true },
};
// Machines drawn as the closest existing one: the same enclosure family, their own label.
Object.assign(UNIFIED_STYLE, {
  studiom5max: UNIFIED_STYLE.studiom5u, // Mac Studio
  minim6: UNIFIED_STYLE.minim5pro, // Mac mini
  aihalo495: UNIFIED_STYLE.strixhalo, // Ryzen AI Max+ mini PC
  hpz2g1a: UNIFIED_STYLE.strixhalo,
});

function unifiedBoard(c, { headers = true, unit = 0 } = {}) {
  const hw = c.hw;
  const style = UNIFIED_STYLE[hw.id] ?? UNIFIED_STYLE[hw.drawing] ?? UNIFIED_STYLE.minim5pro;
  const bx = BOARD_ZONE.x + BOARD_ZONE.w - 8 - style.w;
  const by = style.battery ? BOARD_ZONE.y + 6 : BOARD_ZONE.y + (BOARD_ZONE.d - style.d) / 2;
  const plan = { x: bx, y: by, w: style.w, d: style.d, r: style.notch ? 6 : 5 };
  const out = [`<path class="iso-halo" d="${k.haloOf(k.insetPlan(plan, -8), 0, 6, P)}"/>`];
  // Box machines sit in an open chassis: a tray with a back wall (the ports) and a side wall (vents).
  if (style.chassis) {
    // The tray stops flush with the board's right edge, where the cable plugs stand.
    const tray = { x: plan.x - 8, y: plan.y - 8, w: plan.w + 8, d: plan.d + 16, r: plan.r + 3 };
    out.push(S(slab(tray, 0, 1.4, 6, 0.5), { tone: 'mid' }));
    const back = { x: tray.x, y: tray.y, w: tray.w, d: 2.6, r: 0.6 };
    const side = { x: tray.x, y: tray.y, w: 2.6, d: tray.d, r: 0.6 };
    const H = 20;
    out.push(S(slab(back, 1.4, H, 2, 0.4), { tone: 'mid' }));
    out.push(S(slab(side, 1.4, H, 2, 0.4), { tone: 'mid' }));
    const openings = [];
    for (let i = 0; i < 4; i++)
      openings.push(rectPath(plan.x + 8 + i * 15, -(MB_TOP + 5.4), 11, 6, 1.2));
    openings.push(rectPath(plan.x + plan.w - 30, -(MB_TOP + 13), 16, 7, 3.5));
    out.push(
      `<g transform="${frontPlane(back.y + back.d)}">${L(openings.join(''), { tone: 'lo' })}</g>`,
    );
    const vents = [];
    for (let v = tray.y + 12; v < tray.y + tray.d - 12; v += 4.4)
      vents.push(rectPath(-(v + 2), -(H - 2), 1.8, H - 8, 0.9));
    out.push(
      `<g transform="${sidePlane(side.x + side.w)}">${L(vents.join(''), { tone: 'faint' })}</g>`,
    );
    out.push(
      D(
        k.corners(tray, 3).map(([x, y]) => at([x, y, 1.4])),
        { size: 0.45 },
      ),
    );
  }
  const posts = k.corners(plan, 7);
  const postZ = style.chassis ? 1.4 : 0;
  for (const [x, y] of byDepth(posts))
    out.push(S(k.cylinder(x, y, 2.6, postZ, MB_Z - postZ, P, 18), { tone: 'lo' }));
  if (style.notch) {
    // Laptop logic board: a long band along the back with a leg reaching forward on the right (where
    // the dock bus lands) and a notch where the battery's flex cable plugs in.
    const n0 = plan.x + 12;
    const n1 = plan.x + 44;
    const front = plan.y + plan.d;
    const leg = plan.x + plan.w - 46;
    const ring = [
      [plan.x, plan.y],
      [plan.x + plan.w, plan.y],
      [plan.x + plan.w, front + 32],
      [leg, front + 32],
      [leg, front],
      [n1, front],
      [n1, front - 20],
      [n0, front - 20],
      [n0, front],
      [plan.x, front],
    ];
    out.push(S(k.extrude(ring, MB_Z, MB_TOP - MB_Z, P, { convex: false }), { tone: 'lo' }));
    out.push(S(k.cylinder(leg + 6, front + 26, 2.6, 0, MB_Z, P, 18), { tone: 'lo' }));
    out.push(D([at([leg + 6, front + 26, MB_TOP])], { size: 0.55 }));
    // Battery: two cells in front of the board, joined to the notch by a flex cable.
    const pack = [0, 1].map((i) => ({
      x: BOARD_ZONE.x + 8 + i * 62,
      y: front + 10,
      w: 58,
      d: 40,
      r: 3,
    }));
    const flex = { x: (n0 + n1) / 2 - 7, y: front - 18, w: 14, d: 29, r: 0.6 };
    out.push(S(slab(flex, MB_TOP - 0.4, 0.5, 1), { tone: 'mid', crease: 'none' }));
    out.push(
      S(slab({ x: flex.x - 1, y: flex.y - 1, w: flex.w + 2, d: 6, r: 0.8 }, MB_TOP, 2.2, 2, 0.3), {
        tone: 'mid',
      }),
    );
    for (const cell of pack) {
      out.push(`<path class="iso-halo" d="${k.haloOf(cell, 0, 5, P)}"/>`);
      out.push(
        S(slab(cell, 0, 6, 4, 0.6), {
          tone: 'mid',
          inner: L(k.sideSeam(cell, 3, P, 4), { tone: 'faint' }),
        }),
      );
      const lab = { x: cell.x + 6, y: cell.y + 7, w: cell.w - 12, d: cell.d - 14, r: 1.2 };
      out.push(L(k.planOutline(lab, 6, P, 2), { tone: 'lo' }));
      out.push(
        L(
          [24, 30, 16]
            .map((w, i) =>
              k.lineOnTop([lab.x + 4, lab.y + 6 + i * 6], [lab.x + 4 + w, lab.y + 6 + i * 6], 6, P),
            )
            .join(''),
          { tone: 'faint', free: true },
        ),
      );
    }
  } else {
    out.push(S(slab(plan, MB_Z, MB_TOP - MB_Z, 4, 0.5), { tone: 'lo' }));
    out.push(L(k.planOutline(k.insetPlan(plan, 3), MB_TOP, P, 3), { tone: 'faint' }));
  }
  out.push(
    D(
      posts.map(([x, y]) => at([x, y, MB_TOP])),
      { size: 0.55 },
    ),
  );
  // The package's footprint decides where the cooling goes: to its left on a box, at the ends on a laptop.
  const cells = cellsOf(hw.capacityGb, 4);
  const perBank = cells.count / 2;
  const cols = perBank > 8 ? 4 : 2;
  const rows = Math.ceil(perBank / cols);
  const cw = 6.6;
  const cd = 5;
  const g = 1.4;
  const bankW = cols * cw + (cols - 1) * g;
  const bankD = rows * cd + (rows - 1) * g;
  const die = { w: 26, d: Math.max(26, bankD) };
  const subW = die.w + 2 * bankW + 4 * 3.2;
  const subD = Math.max(die.d, bankD) + 9;
  const sx = style.notch ? plan.x + 44 : plan.x + plan.w - subW - 10;
  const sy = plan.y + (plan.d - subD) / 2;
  const left = { x0: plan.x + 6, x1: sx - 8 };
  // Ports along the back edge (through the chassis wall on a box).
  for (let i = 0; i < (style.chassis ? 4 : 3); i++) {
    const port = style.chassis
      ? { x: plan.x + 8.6 + i * 15, y: plan.y - 5.4, w: 9.8, d: 12.4, r: 1.2 }
      : { x: plan.x + 10 + i * 15, y: plan.y + 2, w: 11, d: 7, r: 1.4 };
    out.push(S(slab(port, MB_TOP, 4.6, 3, 0.4), { tone: 'mid' }));
    out.push(L(k.planOutline(k.insetPlan(port, 2), MB_TOP + 4.6, P, 2), { tone: 'lo' }));
  }
  // Cooling: fans in the column left of the package on a box, one at each end on a laptop (none
  // on a fanless one).
  const fans = [];
  if (style.notch) {
    if (style.fans)
      fans.push([plan.x + 19, plan.y + 21, 11], [plan.x + plan.w - 18, plan.y + 41, 11]);
  } else if (style.fans) {
    const r = Math.min(
      style.tower ? 20 : 18,
      (left.x1 - left.x0) / 2 - 1,
      (plan.d - 20) / (2 * style.fans) - 2,
    );
    const cx = (left.x0 + left.x1) / 2;
    const pitch = 2 * r + 6;
    const y0 = style.tower ? plan.y + 12 + r : plan.y + plan.d / 2 - ((style.fans - 1) * pitch) / 2;
    for (let i = 0; i < style.fans; i++) fans.push([cx, y0 + i * pitch, r]);
  }
  for (const [cx, cy, r] of byDepth(fans)) {
    out.push(S(k.cylinder(cx, cy, r + 2, MB_TOP, 2, P, 48, 0.4), { tone: 'mid' }));
    out.push(S(k.cylinder(cx, cy, r, MB_TOP + 2, 3, P, 48), { tone: 'lo' }));
    const blades = [];
    for (let a = 0; a < 9; a++) {
      const t = (a / 9) * Math.PI * 2;
      const pts = [];
      for (let s = 0; s <= 6; s++) {
        const rr = r * 0.32 + (r * 0.62 * s) / 6;
        const tt = t + s * 0.09;
        pts.push([cx + Math.cos(tt) * rr, cy + Math.sin(tt) * rr]);
      }
      blades.push(k.onTop(pts, MB_TOP + 5, P));
    }
    out.push(L(k.ring(cx, cy, r * 0.94, MB_TOP + 5, P, 40), { tone: 'lo' }));
    out.push(L(blades.join(''), { tone: 'faint' }));
    out.push(S(k.cylinder(cx, cy, r * 0.3, MB_TOP + 5, 0.8, P, 24, 0.3), { tone: 'mid' }));
    out.push(
      D(
        k
          .corners({ x: cx - r - 2, y: cy - r - 2, w: 2 * r + 4, d: 2 * r + 4 }, 1.6)
          .map(([x, y]) => at([x, y, MB_TOP])),
        { size: 0.45 },
      ),
    );
  }
  if (style.tower) {
    // Power supply under the fan: a box with a vent grid and its inlet.
    const psu = { x: left.x0, y: plan.y + 54, w: left.x1 - left.x0, d: plan.d - 62, r: 2 };
    out.push(
      S(slab(psu, MB_TOP, 12, 3, 0.6), {
        tone: 'mid',
        inner: L(k.sideSeam(psu, MB_TOP + 4, P, 3), { tone: 'faint' }),
      }),
    );
    const slots = [];
    for (let y = psu.y + 5; y < psu.y + psu.d - 5; y += 4.2)
      slots.push(
        k.planOutline({ x: psu.x + 5, y, w: psu.w - 10, d: 1.6, r: 0.8 }, MB_TOP + 12, P, 2),
      );
    out.push(L(slots.join(''), { tone: 'lo' }));
    out.push(
      D(
        k.corners(psu, 2.2).map(([x, y]) => at([x, y, MB_TOP + 12])),
        { size: 0.45 },
      ),
    );
  }
  if (style.grille) {
    // A finned heatsink block fills the cooling column.
    const hs = { x: left.x0, y: plan.y + 12, w: left.x1 - left.x0, d: plan.d - 24, r: 2 };
    out.push(
      S(slab(hs, MB_TOP, 14, 3, 0.6), {
        tone: 'mid',
        inner: L(k.sideSeam(hs, MB_TOP + 3, P, 3), { tone: 'faint' }),
      }),
    );
    const slots = [];
    for (let y = hs.y + 4; y < hs.y + hs.d - 4; y += 3.4)
      slots.push(
        k.planOutline({ x: hs.x + 4, y, w: hs.w - 8, d: 1.3, r: 0.65 }, MB_TOP + 14, P, 2),
      );
    out.push(L(slots.join(''), { tone: 'lo' }));
  }
  // The package: substrate, die, and the unified memory packages (the cells) on both sides.
  const sub = { x: sx, y: sy, w: subW, d: subD, r: 2 };
  out.push(S(slab(k.insetPlan(sub, -3), MB_TOP, 0.8, 3), { tone: 'lo' }));
  out.push(S(slab(sub, MB_TOP + 0.8, 1.6, 3, 0.4), { tone: 'mid' }));
  const zTop = MB_TOP + 2.4;
  const dieP = { x: sx + bankW + 2 * 3.2, y: sy + (subD - die.d) / 2, w: die.w, d: die.d, r: 1.5 };
  out.push(
    `<g data-accent-for="hw">${S(slab(dieP, zTop, 2.2, 3, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
  );
  out.push(L(k.planOutline(k.insetPlan(dieP, 3.5), zTop + 2.2, P, 2), { tone: 'faint' }));
  const spans = bankSpans(c, cells);
  const cellPlans = [];
  for (let i = 0; i < cells.count; i++) {
    const bank = i < perBank ? 0 : 1;
    const j = i % perBank;
    const col = j % cols;
    const row = Math.floor(j / cols);
    const x = bank === 0 ? sx + 3.2 + col * (cw + g) : dieP.x + dieP.w + 3.2 + col * (cw + g);
    const y = sy + (subD - bankD) / 2 + row * (cd + g);
    cellPlans.push({ x, y, w: cw, d: cd, r: 0.5 });
  }
  const cz = zTop + 1.4;
  cellHulls.push({ unit, pts: boxPoints(k.insetPlan(sub, -3), MB_TOP, cz) });
  for (const p of byDepth(cellPlans.map((p) => [p.x + p.w / 2, p.y + p.d / 2, p])).map((q) => q[2]))
    out.push(S(slab(p, zTop, 1.4, 1), { tone: 'mid', crease: 'lo' }));
  const wells = [];
  const fills = [];
  cellPlans.forEach((p, i) => {
    const win = { x: p.x + 0.7, y: p.y + 0.7, w: p.w - 1.4, h: p.d - 1.4 };
    wells.push(`<path class="bench-well" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`);
    fills.push(cellFill(win, spans[i], 'along', i));
  });
  out.push(
    `<g transform="${topPlane(cz)}">${wells.join('')}<g class="bench-fills" data-axis="along">${fills.join('')}</g></g>`,
  );
  // Power stage in front of the package, and an SSD beside it.
  for (let x = sx + 2; x + 5.6 <= sx + subW - 2; x += 8) {
    const q = { x, y: sy + subD + 4, w: 5.6, d: 5.6, r: 0.8 };
    out.push(S(slab(q, MB_TOP, 4, 2, 0.4), { tone: 'mid', crease: 'lo' }));
  }
  const ssd = style.notch
    ? { x: plan.x + plan.w - 44, y: plan.y + plan.d + 4, w: 32, d: 10, r: 1 }
    : { x: sx, y: sy + subD + 14, w: 46, d: 10, r: 1 };
  out.push(S(slab(ssd, MB_TOP, 1.2, 2, 0.3), { tone: 'lo' }));
  for (let i = 0; i < Math.floor((ssd.w - 6) / 12); i++)
    out.push(
      S(
        slab(
          { x: ssd.x + 4 + i * 12, y: ssd.y + 2, w: 10, d: 6, r: 0.6 },
          MB_TOP + 1.2,
          1.2,
          2,
          0.3,
        ),
        { tone: 'mid', crease: 'lo' },
      ),
    );
  out.push(D([at([ssd.x + ssd.w - 2, ssd.y + ssd.d / 2, MB_TOP + 1.2])], { size: 0.5 }));
  out.push(screws(plan, 7, MB_TOP, 0.45));
  if (headers) out.push(boardHeaders());
  return out.join('');
}

// ---------- phones and tablets ----------
// Lying screen up with the top end to the left. The screen is cut away over the top end to show
// the chip (SoC) and its memory (the cells); what is left of it carries the catalog's facts.
// Phones are drawn at about one unit per millimetre; a tablet keeps its proportions (about
// 1.4 : 1) at the depth the bay leaves around the bus.
const PHONE_STYLE = {
  phone: { w: 156, d: 74, r: 11, t: 7.6, cut: 66, pkg: 20 },
  ipadprom5: { w: 136, d: 96, r: 8, t: 4.4, cut: 60, pkg: 22 },
};
/** The USB-C plug in a phone's port, where the bus and the engine's cable come in. */
const phonePlug = ({ s, port }) =>
  shell({ x: port[0], y: port[1] - 5, w: 10, d: 10, r: 1.2 }, s.t / 2 + 3);
const PHONE_RIM = 3;
/** The device's floor plan: its end with the port faces the bench's right edge, on the bus. */
function phoneOf(hw) {
  const s = PHONE_STYLE[hw.id] ?? PHONE_STYLE.phone;
  const portY = HEADER_BUS.y + HEADER_BUS.d / 2;
  const plan = { x: BOARD_ZONE.x + BOARD_ZONE.w - 12 - s.w, y: portY - s.d / 2, w: s.w, d: s.d };
  return { s, plan: { ...plan, r: s.r }, port: [plan.x + plan.w, portY] };
}
/** The memory a phone has in words: its size from the catalog, never a made-up number. */
function phoneMemoryText(hw) {
  return hw.capacityGb > 0 ? `${gb1(hw.capacityGb)} GB memory` : 'memory not published';
}

function phoneBody(c) {
  const hw = c.hw;
  const { s, plan, port } = phoneOf(hw);
  const T = s.t;
  const out = [`<path class="iso-halo" d="${k.haloOf(k.insetPlan(plan, -6), 0, T, P)}"/>`];
  // The body: a rounded slab with the seam where its frame meets the back.
  out.push(
    S(slab(plan, 0, T, 8, 0.8), {
      tone: 'hi',
      crease: 'lo',
      inner: L(k.sideSeam(plan, T * 0.45, P, 8), { tone: 'faint' }),
    }),
  );
  // The USB-C port in the end face, under where the bus plugs in.
  out.push(
    `<g transform="${sidePlane(port[0])}">${L(rectPath(-(port[1] + 4.4), -(T / 2 + 1.3), 8.8, 2.6, 1.3), { tone: 'lo' })}</g>`,
  );
  // Inside the top end: the logic board with the SoC and the memory package beside it.
  const cut = plan.x + s.cut;
  const board = k.insetPlan({ ...plan, w: s.cut + 8 }, PHONE_RIM);
  out.push(S(slab(board, T, 0.6, 8, 0.2), { tone: 'lo', crease: 'none' }));
  const z0 = T + 0.6;
  const known = hw.capacityGb > 0;
  const cells = known ? cellsOf(hw.capacityGb, 2) : { gb: 0, count: 0 };
  const cols = Math.min(3, Math.max(2, Math.ceil(cells.count / 2)));
  const rows = Math.max(2, Math.ceil(cells.count / cols));
  const cw = 6;
  const cd = 4.6;
  const g = 1.2;
  const pk = s.pkg;
  const soc = { x: board.x + 6, y: plan.y + (plan.d - pk) / 2 - 4, w: pk, d: pk, r: 1.2 };
  const mem = {
    x: soc.x + pk + 5,
    y: 0,
    w: cols * cw + (cols - 1) * g + 4,
    d: rows * cd + (rows - 1) * g + 4,
    r: 1,
  };
  mem.y = soc.y + (pk - mem.d) / 2;
  // Small parts around the package (texture only, not counted).
  for (const [x, y] of [
    [soc.x + 2, soc.y - 5],
    [soc.x + 8, soc.y - 5],
    [soc.x + 14, soc.y - 5],
  ])
    out.push(S(slab({ x, y, w: 3.4, d: 1.8, r: 0.3 }, z0, 1, 1), { tone: 'mid', crease: 'lo' }));
  out.push(S(slab(soc, z0, 0.8, 2, 0.3), { tone: 'mid' }));
  const die = k.insetPlan(soc, 3.5);
  out.push(
    `<g data-accent-for="hw">${S(slab(die, z0 + 0.8, 1.4, 2, 0.4), { tone: 'hi', crease: 'lo' })}</g>`,
  );
  out.push(
    faceText(`${topPlane(z0)} translate(${fx(soc.x)} ${fx(soc.y + pk + 5)})`, 'SoC', {
      size: 3.6,
      tone: 'hi',
    }),
  );
  const mz = z0 + 1.6;
  out.push(S(slab(mem, z0, 1.6, 2, 0.3), { tone: 'mid', crease: 'lo' }));
  cellHulls.push({ unit: 0, pts: boxPoints(k.insetPlan(mem, -2), T, mz) });
  if (known) {
    const spans = bankSpans(c, cells);
    const wells = [];
    const fills = [];
    for (let i = 0; i < cells.count; i++) {
      const win = {
        x: mem.x + 2 + (i % cols) * (cw + g),
        y: mem.y + 2 + Math.floor(i / cols) * (cd + g),
        w: cw,
        h: cd,
      };
      wells.push(`<path class="bench-well" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`);
      fills.push(cellFill(win, spans[i], 'along', i));
    }
    out.push(
      `<g transform="${topPlane(mz)}">${wells.join('')}<g class="bench-fills" data-axis="along">${fills.join('')}</g></g>`,
    );
  } else
    out.push(
      faceText(
        `${topPlane(mz)} translate(${fx(mem.x + mem.w / 2)} ${fx(mem.y + mem.d / 2 + 1.4)})`,
        '?',
        {
          size: 4,
          tone: 'hi',
          anchor: 'middle',
        },
      ),
    );
  out.push(
    faceText(
      `${topPlane(z0)} translate(${fx(mem.x)} ${fx(soc.y + pk + 5)})`,
      known ? `${gb1(hw.capacityGb)} GB` : 'MEMORY ?',
      { size: 3.6, tone: 'hi' },
    ),
  );
  // The display connector, running under the screen.
  out.push(
    S(slab({ x: cut - 9, y: soc.y + pk + 8, w: 12, d: 7, r: 0.6 }, z0, 0.8, 2, 0.2), {
      tone: 'mid',
      crease: 'lo',
    }),
  );
  // The screen: the glass and its display, cut straight where the top end is opened up.
  const clampRing = (p, x0) =>
    k
      .roundedPlan(p, 8)
      .map(([x, y]) => [Math.max(x, x0), y])
      .filter(([x, y], i, a) => i === 0 || x !== a[i - 1][0] || y !== a[i - 1][1]);
  const glass = clampRing(k.insetPlan(plan, PHONE_RIM - 1), cut);
  const gz = T + 0.9;
  out.push(S(k.extrude(glass, T, 0.9, P), { tone: 'lo' }));
  out.push(`<path class="bench-screen" d="${k.onTop(glass, gz, P, true)}"/>`);
  out.push(
    L(k.onTop(clampRing(k.insetPlan(plan, PHONE_RIM + 1.4), cut + 2.4), gz, P, true), {
      tone: 'lo',
    }),
  );
  // The catalog's facts on the screen: name, chip, memory, bandwidth.
  const tx = cut + 7;
  const room = plan.x + plan.w - PHONE_RIM - 6 - tx;
  let ty = plan.y + PHONE_RIM + 10;
  const said = [];
  const write = (text, size, tone, gap = 0) => {
    said.push(text);
    if (calloutsOn()) return;
    for (const line of wrapWords(text, Math.floor(room / (size * 0.64)), 4)) {
      out.push(faceText(`${topPlane(gz)} translate(${fx(tx)} ${fx(ty)})`, line, { size, tone }));
      ty += size * 1.45;
    }
    ty += gap;
  };
  write(hw.label.split(' · ')[0], 6, 'hi', 2.4);
  if (hw.cpu) write(`SoC: ${hw.cpu}`, 4, 'hi', 1.6);
  write(phoneMemoryText(hw), 4, 'hi', 1.6);
  if (hw.bandwidth) write(`bandwidth ${hw.bandwidth}`, 4, 'hi', 1.6);
  // The app runs on the device itself: named on its screen, with no engine box or monitor.
  if (c.engine) write(`app: ${c.engine.name}`, 4.6, 'hi');
  out.push(
    callout(
      at([tx + room / 2, plan.y + plan.d / 2, gz]),
      said.flatMap((t) => wrapWords(t, 26)),
    ),
  );
  return `<g data-phone="${esc(hw.id)}">${out.join('')}</g>`;
}

/** Headers on a board's right edge: the engine cable lands on the back one, the bus on the front. */
function boardHeaders() {
  return (
    S(slab(HEADER_BACK, MB_TOP, 4.4, 2, 0.4), { tone: 'mid' }) +
    D(pinRows(HEADER_BACK, MB_TOP + 4.4), { size: 0.4, tone: 'mid' }) +
    S(slab(HEADER_BUS, MB_TOP, 4.4, 2, 0.4), { tone: 'mid' }) +
    D(pinRows(HEADER_BUS, MB_TOP + 4.4), { size: 0.4, tone: 'mid' })
  );
}

// ---------- GPU server (a fixed number of cards per machine) ----------
const SERVER = { x: -200, y: -84, w: 176, d: 132, r: 2 };
const SERVER_H = 30;

/** Front-face circle in a vertical plane's local coordinates (u = x, v = −z). */
const ringOnFace = (cx, cz, r) =>
  `M${fx(cx + r)} ${fx(-cz)}a${r} ${r} 0 1 0 ${-2 * r} 0a${r} ${r} 0 1 0 ${2 * r} 0`;

/**
 * A rack GPU server with its lid off: chassis tray with side and back walls, the GPU cards in a
 * row (each card's memory cells along its top edge), a fan wall in front of them, two power
 * supplies and two CPU heatsinks on the right, drive bays in the low front panel.
 */
function serverUnit(c, { headers = true, unit = 0 } = {}) {
  const hw = c.hw;
  const bank = cardsOf(hw);
  const cells = cellsOf(bank.perGb, 8);
  const out = [`<path class="iso-halo" d="${k.haloOf(SERVER, 0, 8, P)}"/>`];
  for (const [x, y] of byDepth(k.corners(SERVER, 6)))
    out.push(S(k.cylinder(x, y, 2.4, 0, 1.2, P, 16), { tone: 'lo' }));
  out.push(S(slab(SERVER, 1.2, 1.8, 4, 0.5), { tone: 'mid' }));
  const floor = 3;
  // Walls: back and left (the near sides are open, as with the lid and front cover off).
  const back = { x: SERVER.x, y: SERVER.y, w: SERVER.w, d: 2.4, r: 0.6 };
  const side = { x: SERVER.x, y: SERVER.y, w: 2.4, d: SERVER.d, r: 0.6 };
  out.push(S(slab(back, floor, SERVER_H - floor, 2, 0.4), { tone: 'mid' }));
  out.push(S(slab(side, floor, SERVER_H - floor, 2, 0.4), { tone: 'mid' }));
  const vents = [];
  for (let v = SERVER.y + 10; v < SERVER.y + SERVER.d - 10; v += 4.4)
    vents.push(rectPath(-(v + 2), -(SERVER_H - 3), 1.8, SERVER_H - 9, 0.9));
  out.push(
    `<g transform="${sidePlane(side.x + side.w)}">${L(vents.join(''), { tone: 'faint' })}</g>`,
  );
  // Power supplies and CPU heatsinks on the right, behind the headers.
  for (const y of [-80, -62]) {
    const psu = { x: -66, y, w: 26, d: 16, r: 1.2 };
    out.push(S(slab(psu, floor, 18, 3, 0.5), { tone: 'mid' }));
    const slots = [];
    for (let x = psu.x + 4; x < psu.x + psu.w - 4; x += 3.4)
      slots.push(
        k.planOutline({ x, y: psu.y + 3, w: 1.4, d: psu.d - 6, r: 0.7 }, floor + 18, P, 2),
      );
    out.push(L(slots.join(''), { tone: 'lo' }));
  }
  for (const y of [-40, -16]) {
    const hs = { x: -64, y, w: 22, d: 18, r: 1.2 };
    out.push(S(slab(hs, floor, 14, 3, 0.5), { tone: 'mid' }));
    const fins = [];
    for (let x = hs.x + 3; x < hs.x + hs.w - 3; x += 2.6)
      fins.push(
        k.planOutline({ x, y: hs.y + 2.5, w: 1.1, d: hs.d - 5, r: 0.55 }, floor + 14, P, 2),
      );
    out.push(L(fins.join(''), { tone: 'lo' }));
  }
  // The GPU cards in a row, each a full-height card with its memory cells along its top edge;
  // more than eight share the row's width (every card drawn, `data-gpu`).
  const cards = [];
  const pitch = bank.n > 8 ? 113 / (bank.n - 1) : 15;
  const cardW = Math.min(11, pitch * 0.73);
  for (let i = 0; i < bank.n; i++) {
    const plan = { x: -194 + pitch * i, y: -76, w: cardW, d: 78, r: Math.min(1, cardW / 3) };
    const strip = topStrip(plan, cells, { rows: 1, inset: 6, tail: 6, along: 'y' });
    cards.push(
      `<g data-gpu="${i}">${S(slab(plan, floor, 27, 2, 0.5), {
        tone: 'hi',
        crease: 'lo',
        inner: L(k.sideSeam(plan, floor + 6, P, 2), { tone: 'faint' }),
      })}${stripSvg(strip, floor + 27, bankSpans(c, cells, bank.share(i)), unit)}</g>`,
    );
  }
  out.push(`<g data-accent-for="hw count">${cards.join('')}</g>`);
  // Fan wall in front of the cards: modules with round grilles on their front faces.
  const faces = [];
  for (let j = 0; j < 6; j++) {
    const fan = { x: -194 + 21.4 * j, y: 8, w: 20, d: 12, r: 1 };
    out.push(S(slab(fan, floor, 22, 2, 0.4), { tone: 'mid' }));
    faces.push(ringOnFace(fan.x + 10, floor + 11, 7.6) + ringOnFace(fan.x + 10, floor + 11, 2.2));
  }
  out.push(`<g transform="${frontPlane(20)}">${L(faces.join(''), { tone: 'lo' })}</g>`);
  // Low front panel with drive bays.
  const panel = { x: SERVER.x + 2.4, y: 34, w: SERVER.w - 2.4, d: 14, r: 1 };
  out.push(S(slab(panel, floor, 8, 3, 0.5), { tone: 'mid' }));
  const bays = [];
  for (let x = panel.x + 4; x + 16 < panel.x + panel.w - 4; x += 19)
    bays.push(k.planOutline({ x, y: panel.y + 3.5, w: 16, d: 7, r: 1 }, floor + 8, P, 2));
  out.push(L(bays.join(''), { tone: 'lo' }));
  out.push(screws(SERVER, 4, floor - 1.2, 0.45));
  if (headers) {
    for (const plan of [HEADER_BACK, HEADER_BUS])
      out.push(S(slab(k.insetPlan(plan, -1), floor, MB_TOP - floor, 2), { tone: 'lo' }));
    out.push(boardHeaders());
  }
  return out.join('');
}

/** Several machines: a network switch on the zone's right edge, where the shared cables land. */
function switchBox(n) {
  const out = [`<path class="iso-halo" d="${k.haloOf(SWITCH, 0, 12, P)}"/>`];
  out.push(S(slab(SWITCH, 0, 12, 3, 0.6), { tone: 'mid' }));
  const ports = [];
  const lights = [];
  for (let j = 0; j < n; j++) {
    const y = portY(j, n);
    ports.push(k.planOutline({ x: SWITCH.x + 2, y: y - 2, w: 6, d: 4, r: 0.6 }, 12, P, 2));
    lights.push(at([SWITCH.x + 10.5, y, 12]));
  }
  out.push(L(ports.join(''), { tone: 'lo' }));
  out.push(D(lights, { size: 0.6, tone: 'hi' }));
  for (const plan of [HEADER_BACK, HEADER_BUS])
    out.push(D(pinRows(plan, 12), { size: 0.4, tone: 'mid' }));
  return out.join('');
}
const portY = (j, n) => SWITCH.y + 10 + (n > 1 ? (j * (SWITCH.d - 20)) / (n - 1) : 0);

/** One network cable per machine, from under it to its port on the switch. */
function lanCables(units) {
  const n = units.length;
  return units
    .map((u, j) => {
      const start = [u.s * -46 + u.t[0], u.s * -18 + u.t[1]];
      const py = portY(j, n);
      const mx = SWITCH.x - 4 - j * 1.8;
      const pts =
        Math.abs(py - start[1]) < 0.5
          ? [start, [SWITCH.x + 3, py]]
          : [start, [mx, start[1]], [mx, py], [SWITCH.x + 3, py]];
      return cableOnBench(pts, 0.8);
    })
    .join('');
}

// ---------- cables lying on the bench ----------
/** A round cable lying on the bench along a polyline (corners rounded), drawn as a tube seen from above. */
function cableOnBench(points, r = 1.3) {
  const pts = filletFlat(points, r * 4);
  const z = r;
  const off = (s) =>
    pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const n = Math.hypot(dx, dy) || 1;
      return [p[0] - (dy / n) * s, p[1] + (dx / n) * s];
    });
  const left = off(r);
  const right = off(-r);
  const shine = off(r * 0.35);
  const shine2 = off(-r * 0.05);
  const body = k.onTop([...left, ...[...right].reverse()], z, P, true);
  const band = k.onTop([...shine, ...[...shine2].reverse()], z, P, true);
  return (
    `<g class="tb"><path class="tb-body" d="${body}"/><path class="tb-shine" d="${band}"/>` +
    L(k.onTop(left, z, P) + k.onTop(right, z, P), { tone: 'mid' }) +
    `</g>`
  );
}

function filletFlat(points, radius) {
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const t = Math.min(radius, l1 * 0.48, l2 * 0.48);
    const p = [b[0] + ((a[0] - b[0]) / l1) * t, b[1] + ((a[1] - b[1]) / l1) * t];
    const q = [b[0] + ((c[0] - b[0]) / l2) * t, b[1] + ((c[1] - b[1]) / l2) * t];
    for (let s = 0; s <= 8; s++) {
      const u = s / 8;
      const m = (1 - u) * (1 - u);
      const n = 2 * u * (1 - u);
      const o = u * u;
      out.push([m * p[0] + n * b[0] + o * q[0], m * p[1] + n * b[1] + o * q[1]]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/** A connector shell standing on the bench, its long side along x or y. */
const shell = (plan, h = 6) =>
  S(slab(plan, 0, h, 2, 0.4), { tone: 'mid' }) +
  L(k.planOutline(k.insetPlan(plan, 1.2), h, P, 2), { tone: 'faint' });

// ---------- model dock, holder, plates ----------
const HOLDER = { x: 36, y: -30, w: 58, d: 62, r: 2.5 };
const HOLDER_H = 4;
const TRACK = { x: 18, y: -40, w: 94, d: 82, r: 22 };
const PLATES_Z = DOCK_H + HOLDER_H;

/** The dock's slab. */
const dockSlab = () =>
  `<path class="iso-halo" d="${k.haloOf(DOCK, 0, DOCK_H, P)}"/>` +
  S(slab(DOCK, 0, DOCK_H, 8, 1), { tone: 'mid' });

/** The dock's screws and the bus socket on its left end, facing the board. */
const dockFittings = () =>
  screws(DOCK, 5, DOCK_H, 0.45) +
  S(slab({ x: DOCK.x + 3, y: 4, w: 7, d: 18, r: 0.8 }, DOCK_H, 4, 2, 0.4), { tone: 'mid' }) +
  D(pinRows({ x: DOCK.x + 3, y: 4, w: 7, d: 18 }, DOCK_H + 4), { size: 0.35, tone: 'lo' });

/** The track a model's shuttle runs in. */
const stationTrack = () =>
  L(k.planOutline(k.insetPlan(TRACK, -2.2), DOCK_H, P, 10), { tone: 'lo' }) +
  L(k.planOutline(k.insetPlan(TRACK, 2.2), DOCK_H, P, 10), { tone: 'lo' }) +
  L(k.planOutline(TRACK, DOCK_H, P, 10), { tone: 'faint' });

/** The holder: a slotted base the plates stand in (an end post at each end, holderPosts). */
function stationHolder() {
  const slots = [];
  for (let x = HOLDER.x + 6; x <= HOLDER.x + HOLDER.w - 6; x += 2.8)
    slots.push(k.lineOnTop([x, HOLDER.y + 3], [x, HOLDER.y + HOLDER.d - 3], PLATES_Z, P));
  return (
    `<g data-accent-for="family">${S(slab(HOLDER, DOCK_H, HOLDER_H, 3, 0.6), { tone: 'mid' })}</g>` +
    L(k.planOutline(k.insetPlan(HOLDER, 2.4), PLATES_Z, P, 2), { tone: 'lo' }) +
    L(slots.join(''), { tone: 'faint' })
  );
}

/** One model: the dock with its track and holder. */
const holder = () => dockSlab() + stationTrack() + dockFittings() + stationHolder();
/** Several models: the dock alone, and per model a station (track and holder) on it. */
const dockBase = () => dockSlab() + dockFittings();
const station = () => stationTrack() + stationHolder();

const POSTS = [
  { x: HOLDER.x - 1.5, y: HOLDER.y + HOLDER.d / 2 - 3, w: 3, d: 6, r: 0.8 },
  { x: HOLDER.x + HOLDER.w - 1.5, y: HOLDER.y + HOLDER.d / 2 - 3, w: 3, d: 6, r: 0.8 },
];

/** Plate geometry: one plate per bit of the version (4-bit → 4 plates), face size from the parameter count. */
function plateGeometry(model, bits) {
  const size = Math.max(28, Math.min(56, 24 + 9.5 * Math.log10(Math.max(1, model.paramsB))));
  const count = Math.max(1, Math.min(16, Math.round(bits)));
  const pitch = Math.min(3.4, 48 / count);
  const t = Math.min(1.8, pitch * 0.55);
  const span = (count - 1) * pitch + t;
  const x0 = HOLDER.x + HOLDER.w / 2 - span / 2;
  return { size, h: size * 0.78, count, pitch, t, x0, span };
}

function plates(c) {
  const model = c.model;
  const ch = c.chosen;
  const ghost = !ch;
  const g = plateGeometry(model, ch ? ch.bits : 8);
  const lift = ch && !ch.fits ? 16 : 0;
  const y0 = HOLDER.y + HOLDER.d / 2 - g.size / 2;
  const z0 = PLATES_Z + lift;
  const out = [];
  if (lift) {
    const foot = { x: g.x0 - 2, y: y0 - 2, w: g.span + 4, d: g.size + 4, r: 2 };
    out.push(`<path class="iso-halo bench-hover" d="${k.haloOf(foot, PLATES_Z, 2, P)}"/>`);
  }
  if (ghost) {
    // Not chosen yet: the model's envelope, unfilled. Unknown version, so nothing is shown as fitting.
    const env = { x: g.x0, y: y0, w: g.span, d: g.size, r: 1 };
    out.push(
      `<g class="bench-ghost">${S(slab(env, z0, g.h, 2), { tone: 'lo', crease: 'faint' })}${L(
        Array.from({ length: 5 }, (_, i) =>
          k.lineOnTop(
            [env.x + 2, env.y + 4 + i * ((env.d - 8) / 4)],
            [env.x + env.w - 2, env.y + 4 + i * ((env.d - 8) / 4)],
            z0 + g.h,
            P,
          ),
        ).join(''),
        { tone: 'faint' },
      )}</g>`,
    );
    return out.join('');
  }
  const list = [];
  for (let i = 0; i < g.count; i++) {
    const x = g.x0 + i * g.pitch;
    const plan = { x, y: y0, w: g.t, d: g.size, r: 0.35 };
    // Each plate: a body, a tab on top, an inset frame on its visible face.
    const faceX = x + g.t;
    const frame = `<g transform="${sidePlane(faceX)}">${L(rectPath(-(y0 + g.size - 3), -(z0 + g.h - 3), g.size - 6, g.h - 6, 1.2), { tone: 'faint' })}</g>`;
    list.push(
      `<g class="bench-plate" data-i="${i}">` +
        S(slab(plan, z0, g.h, 1, 0), { tone: 'hi', crease: 'lo', inner: frame }) +
        S(slab({ x: x, y: y0 + g.size * 0.62, w: g.t, d: 6, r: 0.3 }, z0 + g.h, 2.2, 1), {
          tone: 'mid',
        }) +
        `</g>`,
    );
  }
  out.push(`<g data-accent-for="recipe model">${list.join('')}</g>`);
  return out.join('');
}

function holderPosts() {
  return POSTS.map(
    (p) =>
      S(slab(p, PLATES_Z, 10, 2, 0.4), { tone: 'mid' }) +
      D([at([p.x + p.w / 2, p.y + p.d / 2, PLATES_Z + 10])], { size: 0.45 }),
  ).join('');
}

/**
 * The ribbon bus from the dock to the board (or into a phone's port): present only when the model
 * is loaded.
 */
function bus(phone = null) {
  const y0 = 7;
  const y1 = 21;
  const ribbon = {
    x: HEADER_BUS.x + HEADER_BUS.w + 6,
    y: y0,
    w: DOCK.x + 3 - (HEADER_BUS.x + HEADER_BUS.w + 6),
    d: y1 - y0,
    r: 0,
  };
  const out = [S(slab(ribbon, 0.2, 0.6, 1), { tone: 'lo', crease: 'none' })];
  const ribs = [];
  for (let y = y0 + 1.4; y < y1 - 1; y += 1.4)
    ribs.push(k.lineOnTop([ribbon.x, y], [ribbon.x + ribbon.w, y], 0.8, P));
  out.push(L(ribs.join(''), { tone: 'faint' }));
  // Plug on the board header (a shell rising to it), or in a phone's port.
  out.push(
    phone
      ? phonePlug(phone)
      : shell(
          {
            x: HEADER_BUS.x + HEADER_BUS.w,
            y: HEADER_BUS.y + 1,
            w: 6,
            d: HEADER_BUS.d - 2,
            r: 0.8,
          },
          MB_TOP + 3,
        ),
  );
  return out.join('');
}

// ---------- shuttle ----------
/**
 * Samples of a lap: screen offset from the shuttle's rest point, which layer it is drawn in, and
 * the layer plate it is passing on the front straight (−1 elsewhere).
 */
function shuttleTrack(g) {
  const rest = roundedTrack(0);
  const r0 = at([rest[0], rest[1], DOCK_H]);
  const plateFront = HOLDER.y + HOLDER.d / 2 + g.size / 2;
  const plateRight = g.x0 + g.span;
  const out = [];
  const N = 240;
  for (let i = 0; i < N; i++) {
    const [x, y] = roundedTrack(i / N);
    const p = at([x, y, DOCK_H]);
    const front = y > plateFront || x > plateRight;
    const onFront = y >= TRACK.y + TRACK.d - 0.01;
    const plate = Math.round((x - g.x0 - g.t / 2) / g.pitch);
    const passing = onFront && plate >= 0 && plate < g.count ? plate : -1;
    out.push([fx(p[0] - r0[0]), fx(p[1] - r0[1]), front ? 1 : 0, passing]);
  }
  return { rest, samples: out };
}

/** Rounded-rectangle track by arc length (counter-clockwise on screen: front straight runs +x). */
function roundedTrack(u) {
  const { x, y, w, d, r } = TRACK;
  const sx = w - 2 * r;
  const sy = d - 2 * r;
  const arc = (Math.PI / 2) * r;
  const total = 2 * sx + 2 * sy + 4 * arc;
  let s = (((u % 1) + 1) % 1) * total;
  const corner = (cx, cy, a0) => (t) => [cx + Math.cos(a0 - t) * r, cy + Math.sin(a0 - t) * r];
  const legs = [
    [sx, (t) => [x + r + t, y + d]],
    [arc, (t) => corner(x + w - r, y + d - r, Math.PI / 2)(t / r)],
    [sy, (t) => [x + w, y + d - r - t]],
    [arc, (t) => corner(x + w - r, y + r, 0)(t / r)],
    [sx, (t) => [x + w - r - t, y]],
    [arc, (t) => corner(x + r, y + r, -Math.PI / 2)(t / r)],
    [sy, (t) => [x, y + r + t]],
    [arc, (t) => corner(x + r, y + d - r, Math.PI)(t / r)],
  ];
  for (const [len, f] of legs) {
    if (s <= len) return f(s);
    s -= len;
  }
  return [x + r, y + d];
}

function shuttleSvg() {
  const [x, y] = roundedTrack(0);
  const car = { x: x - 4, y: y - 3, w: 8, d: 6, r: 1.2 };
  return (
    `<path class="iso-halo" d="${k.haloOf(car, DOCK_H, 2, P)}"/>` +
    S(slab(car, DOCK_H, 2.6, 3, 0.4), { tone: 'mid' }) +
    S(k.cylinder(x, y, 0.8, DOCK_H + 2.6, 30, P, 12), { tone: 'hi', crease: 'lo' }) +
    `<g class="bench-tip">${S(k.cylinder(x, y, 1.8, DOCK_H + 32.6, 2.2, P, 18, 0.3), { tone: 'hi', lit: true })}</g>`
  );
}

// ---------- several models: stations on the dock, parking, overflow ----------
// One model has the dock to itself. Several each get a smaller copy of the dock's station (track,
// holder, plates, posts, shuttle), drawn by swapping in a scaled projection, in a grid on the dock.
const STATION_C = [65, 1]; // centre of a station (its track with margin) in dock coordinates
const STATION = { w: 100, d: 88 };

/** Grid places on the dock for `n` stations: scale `s`, shift `t`, centre on the bench. */
function stationsOf(n) {
  const cols = n <= 2 ? n : n <= 4 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const cw = (DOCK.w - 6) / cols;
  const cd = (DOCK.d - 6) / rows;
  const s = Math.min(1, cw / STATION.w, cd / STATION.d);
  return Array.from({ length: n }, (_, i) => {
    const centre = [
      DOCK.x + 3 + cw * ((i % cols) + 0.5),
      DOCK.y + 3 + cd * (Math.floor(i / cols) + 0.5),
    ];
    return { s, t: [centre[0] - s * STATION_C[0], centre[1] - s * STATION_C[1]], centre };
  });
}
/** A station's projection: scaled about the dock, its base kept on the dock's top. */
const stationProjection = (base, st) => ({
  ...base,
  origin: k.iso([st.t[0], st.t[1], DOCK_H * (1 - st.s)], base),
  scale: base.scale * st.s,
});

/**
 * Cars on a model's track: one, and one more each time its busy moments (streams at the 95th
 * percentile) grow fourfold: up to 2 streams one car, 3–14 two, 15–62 three, more four.
 */
export const carsFor = (streamsP95) =>
  Math.max(
    1,
    Math.min(4, 1 + Math.floor(Math.log(1 + Math.max(0, streamsP95 ?? 0)) / Math.log(4))),
  );

// Swapped-out models wait behind the dock, in a dashed parking area, each with its reload time.
const PARK = { x: 12, y: -93, w: 126, d: 20, r: 3 };
const secondsText = (s) => (s >= 10 ? Math.round(s).toString() : s.toFixed(1));

function parking(list) {
  const out = [L(k.planOutline(PARK, 0, P, 3), { tone: 'mid', dashed: true })];
  const w = PARK.w / Math.max(1, list.length);
  const size = list.length >= 3 ? 2.8 : 3.6;
  list.forEach((d, i) => {
    const x0 = PARK.x + i * w;
    // The model's plates, lying in a short stack: loaded again when a request needs it.
    const g = plateGeometry(d.model, d.chosen?.bits ?? 8);
    const stack = { x: x0 + 4, y: PARK.y + 5, w: Math.min(w * 0.32, 18), d: PARK.d - 10, r: 1 };
    const layers = Math.max(2, Math.min(6, Math.round(g.count / 2)));
    const body = [];
    for (let j = 0; j < layers; j++)
      body.push(
        S(slab(stack, j * 1.3, 0.8, 1, 0), { tone: j === layers - 1 ? 'hi' : 'mid', crease: 'lo' }),
      );
    const reload = d.result?.swap?.reloadSeconds;
    const tx = stack.x + stack.w + 3;
    out.push(
      `<g data-accent-for="model" data-dep="${d.key}">${body.join('')}` +
        faceText(`${topPlane(0)} translate(${tx} ${PARK.y + 9})`, deploymentName(d), {
          size,
          tone: 'mid',
        }) +
        faceText(
          `${topPlane(0)} translate(${tx} ${PARK.y + 9 + size * 1.6})`,
          reload != null ? `RELOAD ~${secondsText(reload)} S EST.` : 'SWAPPED OUT',
          { size: size * 0.86, tone: 'hi' },
        ) +
        `</g>`,
    );
  });
  return out.join('');
}

/**
 * Memory that does not fit, drawn past the machine's edge: dashed cells in a row in front of the
 * board zone, filled with the models' patterns, behind a word label. Null when everything fits.
 */
function overflowOf(c) {
  const hw = c.hw;
  if (!hw || !mixOf(c)) return null;
  const { bands, reserved } = memoryBands(c, 1);
  const room = hw.capacityGb - reserved.reduce((n, r) => n + r.gb, 0);
  const over = bands.reduce((n, b) => n + b.gb, 0) - room;
  if (!(over > 0.05)) return null;
  let gb = cellsOf(cardsOf(hw).perGb, hw.memory === 'unified' ? 4 : 2).gb;
  while (over / gb > 16) gb *= 2;
  const count = Math.ceil(over / gb - 1e-9);
  const spans = spansOf(clampBands(bands, over, room), gb, count);
  const y0 = ZONE.y + ZONE.d + 2.5;
  const x0 = ZONE.x + 4;
  const plans = Array.from({ length: count }, (_, i) => ({
    x: x0 + i * 7,
    y: y0,
    w: 5.8,
    d: 8,
    r: 0.5,
  }));
  const out = [];
  const wells = [];
  const fills = [];
  plans.forEach((p, i) => {
    out.push(L(k.planOutline(p, 0.8, P, 1), { tone: 'mid', dashed: true }));
    const win = { x: p.x + 0.6, y: p.y + 0.6, w: p.w - 1.2, h: p.d - 1.2 };
    wells.push(
      `<path class="bench-well bench-well-over" d="${rectPath(win.x, win.y, win.w, win.h)}"/>`,
    );
    fills.push(cellFill(win, spans[i], 'along', i));
  });
  out.push(
    `<g transform="${topPlane(0.8)}">${wells.join('')}<g class="bench-fills" data-axis="along">${fills.join('')}</g></g>`,
  );
  // The word label after the row: what it is, how much (an estimate).
  const tx = x0 + count * 7 + 3;
  const words = ["DOESN'T FIT", `+${gb1(over)} GB EST.`];
  if (calloutsOn()) out.push(callout(at([tx, y0 + 4, 0]), words, { start: true }));
  else
    out.push(
      faceText(`${topPlane(0)} translate(${tx} ${y0 + 4.4})`, words[0], {
        size: 3.8,
        tone: 'hi',
      }),
      faceText(`${topPlane(0)} translate(${tx} ${y0 + 8.6})`, words[1], {
        size: 3,
        tone: 'mid',
      }),
    );
  return { over, svg: out.join('') };
}

// ---------- engine ----------
const ENG = { x: 146, y: -86, w: 52, d: 32, r: 3 };
const ENG_H = 18;
function engineBox(c) {
  const e = c.engine;
  const out = [`<path class="iso-halo" d="${k.haloOf(ENG, 0, ENG_H, P)}"/>`];
  for (const [x, y] of byDepth(k.corners(ENG, 4)))
    out.push(S(k.cylinder(x, y, 2.4, 0, 2, P, 16), { tone: 'lo' }));
  // The board cable's port sits on the far (left) end, so it is painted before the body.
  out.push(S(slab({ x: ENG.x - 3, y: -76, w: 3, d: 10, r: 0.6 }, 4, 6, 2, 0.3), { tone: 'mid' }));
  out.push(
    `<g data-accent-for="engine">${S(slab(ENG, 2, ENG_H - 2, 4, 0.8), {
      tone: 'mid',
      inner: L(k.sideSeam(ENG, 8, P, 4), { tone: 'faint' }),
    })}</g>`,
  );
  // Finned top.
  const fins = [];
  for (let x = ENG.x + 6; x <= ENG.x + ENG.w - 8; x += 3.4)
    fins.push(k.planOutline({ x, y: ENG.y + 4, w: 1.4, d: ENG.d - 8, r: 0.7 }, ENG_H, P, 2));
  out.push(L(fins.join(''), { tone: 'lo' }));
  out.push(
    D(
      k.corners(ENG, 2.6).map(([x, y]) => at([x, y, ENG_H])),
      { size: 0.45 },
    ),
  );
  // Front face: a token counter of six lamps and, for engines with a chat app, a small window.
  const face = ENG.y + ENG.d;
  const lamps = Array.from({ length: 6 }, (_, i) => [ENG.x + 7 + i * 4.6, 13]);
  out.push(
    `<g transform="${frontPlane(face)}">` +
      L(rectPath(ENG.x + 4, -15.6, 30, 5.2, 2.6), { tone: 'lo' }) +
      lamps
        .map(
          ([x, z], i) =>
            `<circle class="bench-led" data-led="${i}" cx="${fx(x)}" cy="${-z}" r="1.3"/>`,
        )
        .join('') +
      (e && e.chat.kind !== 'none'
        ? L(rectPath(ENG.x + 37, -16, 11, 8, 1), { tone: 'lo' }) +
          L(`M${ENG.x + 39} -12.6H${ENG.x + 45}M${ENG.x + 39} -10.8H${ENG.x + 43}`, {
            tone: 'faint',
            free: true,
          })
        : '') +
      `</g>`,
  );
  // The output cable's port on the front.
  out.push(
    S(slab({ x: ENG.x + ENG.w - 14, y: face, w: 9, d: 2.6, r: 0.6 }, 2.4, 5, 2, 0.3), {
      tone: 'mid',
    }),
  );
  return out.join('');
}

function engineCables() {
  // To the board's back header: leaves the engine's left port, runs behind the dock.
  const out = [
    cableOnBench([
      [ENG.x - 7, -71],
      [ENG.x - 22, -71],
      [ENG.x - 34, -62],
      [DOCK.x + 20, -62],
      [-8, -62],
      [-14, -71],
    ]),
    shell({ x: -24, y: -76, w: 10, d: 10, r: 0.8 }, MB_TOP + 4),
  ];
  out.push(shell({ x: ENG.x - 9, y: -75.5, w: 6, d: 9, r: 0.8 }, 9));
  return out.join('');
}

function outputCable() {
  const from = [ENG.x + ENG.w - 9.5, ENG.y + ENG.d + 6];
  const pts = [from, [from[0], -32], [OUT.x + OUT.w / 2, -30], [OUT.x + OUT.w / 2, OUT.y + 20]];
  return (
    cableOnBench(pts) + shell({ x: from[0] - 3, y: ENG.y + ENG.d + 2.6, w: 6, d: 6, r: 0.8 }, 6)
  );
}

// ---------- output: chat app screen or API socket ----------
const OUT = { x: 148, y: -18, w: 50, d: 60, r: 3 };
function output(c) {
  const usage = c.values.usage;
  const out = [];
  if (usage === 'chat') {
    // A small display on a stand, a chat on its screen.
    const foot = { x: OUT.x + 8, y: OUT.y + 18, w: 34, d: 18, r: 4 };
    out.push(`<path class="iso-halo" d="${k.haloOf(foot, 0, 2, P)}"/>`);
    out.push(S(slab(foot, 0, 2, 4, 0.6), { tone: 'mid' }));
    const neck = { x: OUT.x + 21, y: OUT.y + 22, w: 8, d: 5, r: 1 };
    out.push(S(slab(neck, 2, 20, 2, 0.3), { tone: 'mid' }));
    const scr = { x: OUT.x - 2, y: OUT.y + 27, w: 54, d: 5, r: 1.2 };
    const z0 = 16;
    const z1 = 56;
    out.push(
      `<g data-accent-for="usage">${S(slab(scr, z0, z1 - z0, 3, 0.6), { tone: 'mid' })}</g>`,
    );
    const face = scr.y + scr.d;
    const win = { x: scr.x + 3, z0: z0 + 3, z1: z1 - 3 };
    const bubble = (x, z, w, lines) =>
      `<path class="bench-screen-ink" d="${rectPath(x, -(z + 3 + lines * 2.4), w, 3 + lines * 2.4, 1.6)}"/>` +
      L(
        Array.from(
          { length: lines },
          (_, i) =>
            `M${fx(x + 2)} ${fx(-(z + 2 + lines * 2.4 - i * 2.4 - 0.6))}h${fx(w - 4 - i * 3)}`,
        ).join(''),
        { tone: 'mid', free: true },
      );
    out.push(
      `<g transform="${frontPlane(face)}">` +
        `<path class="bench-screen" d="${rectPath(win.x, -win.z1, scr.w - 6, win.z1 - win.z0, 1.2)}"/>` +
        bubble(win.x + 3, win.z1 - 12, 26, 2) +
        bubble(win.x + scr.w - 6 - 30, win.z1 - 23, 27, 1) +
        bubble(win.x + 3, win.z1 - 34, 30, 2) +
        L(rectPath(win.x, -win.z1, scr.w - 6, win.z1 - win.z0, 1.2), { tone: 'lo' }) +
        `</g>`,
    );
    out.push(D([at([scr.x + scr.w / 2, face, z0 + 1.6])], { size: 0.5, tone: 'hi' }));
  } else if (usage === 'api') {
    // A socket block with two ports, a plug seated in one.
    const box = { x: OUT.x + 4, y: OUT.y + 10, w: 42, d: 26, r: 2.5 };
    out.push(`<path class="iso-halo" d="${k.haloOf(box, 0, 14, P)}"/>`);
    out.push(
      `<g data-accent-for="usage">${S(slab(box, 0, 16, 4, 0.8), { tone: 'mid', inner: L(k.sideSeam(box, 4, P, 4), { tone: 'faint' }) })}</g>`,
    );
    const face = box.y + box.d;
    out.push(
      `<g transform="${frontPlane(face)}">` +
        [0, 1]
          .map(
            (i) =>
              L(rectPath(box.x + 6 + i * 17, -12, 12, 8, 1), { tone: 'lo' }) +
              `<path class="bench-port" d="${rectPath(box.x + 7.2 + i * 17, -10.8, 9.6, 5.6, 0.6)}"/>`,
          )
          .join('') +
        `</g>`,
    );
    const plug = { x: box.x + 6.5, y: face, w: 11, d: 7, r: 1 };
    out.push(
      cableOnBench(
        [
          [box.x + 12, face + 3],
          [box.x + 12, face + 16],
          [box.x + 2, face + 22],
        ],
        1.1,
      ),
    );
    out.push(S(slab(plug, 4.4, 7.2, 2, 0.4), { tone: 'hi', crease: 'lo' }));
    out.push(L(k.planOutline(k.insetPlan(plug, 1.4), 11.6, P, 2), { tone: 'faint' }));
    out.push(S(k.cylinder(box.x + 0.5, face + 23, 2.4, 0, 2.2, P, 16, 0.3), { tone: 'mid' }));
    out.push(
      D(
        k.corners(box, 3).map(([x, y]) => at([x, y, 16])),
        { size: 0.45 },
      ),
    );
  }
  return out.join('');
}

function purposePlate(c, label) {
  const plan = PURPOSE_PLATE;
  const out = [S(slab(plan, 0, 0.9, 3, 0.3), { tone: 'lo', crease: 'none' })];
  out.push(L(k.planOutline(k.insetPlan(plan, 1.6), 0.9, P, 2), { tone: 'faint' }));
  out.push(
    D(
      [
        at([plan.x + 3.6, plan.y + plan.d / 2, 0.9]),
        at([plan.x + plan.w - 3.6, plan.y + plan.d / 2, 0.9]),
      ],
      { size: 0.45 },
    ),
  );
  if (label)
    out.push(
      `<g data-accent-for="purpose">${
        calloutsOn()
          ? callout(at([plan.x + 3, plan.y + plan.d / 2, 0.9]), [label.toUpperCase()], {
              start: true,
            })
          : faceText(
              `${topPlane(0.9)} translate(${plan.x + 7} ${plan.y + 9.4})`,
              label.toUpperCase(),
              { size: 4.4, tone: 'hi' },
            )
      }</g>`,
    );
  else
    out.push(
      L(
        [26, 18]
          .map((w, i) =>
            k.lineOnTop(
              [plan.x + 8, plan.y + 5 + i * 4],
              [plan.x + 8 + w, plan.y + 5 + i * 4],
              0.9,
              P,
            ),
          )
          .join(''),
        { tone: 'lo', free: true },
      ),
    );
  void c;
  return out.join('');
}

// ---------- routes that are not your own machine ----------
// An app, an API or a provider's endpoint: your device on the right, a datacenter block on the
// left, the data-flow line between them labelled with the privacy summary. A rented GPU: the GPU
// server drawing in the datacenter's place, tagged with its provider, region and hourly rate.
// Only words the candidate carries are written on the bench; anything it lacks says "unknown".
const ROUTE_WORD = {
  assistant_app: 'assistant app',
  model_api: 'model API',
  hosted_weights: 'provider endpoint',
  rented_gpu: 'rented GPU',
  own_server: 'your own servers',
  buy_or_colo: 'servers to buy',
  hybrid: 'split across two ways',
};
/** Routes drawn as a rack in a room: servers someone operates on their own site or in a colo. */
const RACK_ROUTES = new Set(['own_server', 'buy_or_colo']);
/**
 * The kind of thing the user holds: the declared device, else the machine already chosen (a phone
 * picked from the list is a phone); neither: a laptop, unnamed.
 */
const DEVICE_FORM = { phone: 'phone', windows: 'laptop', mac: 'laptop', gaming: 'desktop' };
const DRAWING_FORM = { phone: 'phone', laptop: 'laptop', desktop: 'desktop', box: 'desktop' };
/** The user's device in a scene: its form, its words, and whether it was said or chosen at all. */
function deviceOf(c) {
  const known = DEVICE_FORM[c.values?.device] ?? DRAWING_FORM[c.hw?.drawing] ?? null;
  return {
    form: known ?? 'laptop',
    deviceWord: DEVICE_WORD[known ?? 'unknown'],
    deviceKnown: c.values?.device != null || known != null,
  };
}
const DEVICE_WORD = {
  phone: 'your phone',
  laptop: 'your laptop',
  desktop: 'your computer',
  unknown: 'your device',
};
const factOf = (cand, key) => cand?.facts?.find((f) => f.key === key) ?? null;
const factText = (f) => factValue(f);

/** Seats of a team plan (more than one person), from the plan's licence or the stated count. */
function seatsOf(c, cand) {
  const n = Number(cand?.license?.seats ?? c.values?.seats);
  return Number.isFinite(n) && n > 1 ? Math.round(n) : null;
}

/** Where an app plan's stated use stands against its limits (providers.js planFit `limit`). */
const LIMIT_WORDS = {
  within: 'within its published cap',
  past: 'past its published cap',
  likely: 'likely past the free limits',
  unknown: 'limits not published',
};
/**
 * The traffic on the link from your device to the vendor, and where it stands against the plan's
 * limits (N-3): "20 messages a day · limits not published". An app plan's use is
 * messages a day; an API's, requests a day, whose rate limits the data does not hold. Null on
 * other routes, or before the use is answered.
 */
function usageLine(route, values, cand) {
  const app = route === 'assistant_app';
  if (!app && route !== 'model_api' && route !== 'hosted_weights') return null;
  const n = Number(app ? values?.messagesPerDay : values?.requestsPerDay);
  if (!(n > 0)) return null;
  const traffic = `${n.toLocaleString('en-US')} ${app ? 'messages' : 'requests'} a day`;
  return `${traffic} · ${LIMIT_WORDS[(app && cand?.fit?.limit) || 'unknown']}`;
}

/**
 * Where the data is kept, as the two lines of the data-location sign: a rented machine's stated
 * region, data residency a team plan's own evidence states, or a region fact; else not stated.
 */
export function whereLines(route, cand) {
  if (!cand) return ['DATA LOCATION', 'NOT CHOSEN YET'];
  const region = factText(factOf(cand, 'region'));
  if (region) return [route === 'rented_gpu' ? 'MACHINE IN' : 'DATA IN', region];
  const res = (cand.evidence?.met ?? []).find((m) => /^residency_/.test(m.req ?? ''));
  if (res) return ['DATA RESIDENCY', `${res.req === 'residency_eu' ? 'EU' : 'US'} OFFERED`];
  return ['DATA LOCATION', 'NOT STATED'];
}

/**
 * An API's token prices from its own rate facts: two lines, or null when either is missing. A
 * models.dev price says so on the second, with its date (r9 D-5).
 */
export function rateLines(cand) {
  const i = factOf(cand, 'inputRate');
  const o = factOf(cand, 'outputRate');
  const per = /^USD (per .+)$/.exec(i?.unit ?? '')?.[1];
  if (!per || i?.value == null || o?.value == null || o.unit !== i.unit) return null;
  const community = communityPriceText([i, o]);
  return [
    `${money(i.value, 'USD')} IN · ${money(o.value, 'USD')} OUT`,
    community ? `${per} · ${community}` : per,
  ];
}

/** The scene for a route other than the own device, or null (own device, or no route yet). */
export function sceneOf(c) {
  const route = c.route ?? null;
  if (!route || route === 'own_device' || !ROUTE_WORD[route]) return null;
  if (route === 'hybrid') return hybridScene(c);
  if (RACK_ROUTES.has(route)) return rackScene(c);
  // A plan nobody has picked is not drawn as the pick: the figure shows the open choice.
  const cand = c.candidate ?? null;
  const privacy = cand ? privacyText(cand.privacy, cand) : null;
  const scene = {
    route,
    routeWord: ROUTE_WORD[route],
    ...deviceOf(c),
    cand,
    chosen: Boolean(c.candidate),
    operator: cand
      ? (factText(factOf(cand, 'provider')) ?? cand.vendor ?? cand.subtitle ?? null)
      : null,
    privacy,
    rental: null,
    // What the device's screen shows: the app's tile (an app plan), or the code that calls it.
    screen: route === 'assistant_app' ? 'app' : 'code',
    seats: route === 'assistant_app' ? seatsOf(c, cand) : null,
    where: whereLines(route, cand),
    rates: route === 'model_api' || route === 'hosted_weights' ? rateLines(cand) : null,
    // The open model a provider serves or a rented machine runs (an API's model is its title).
    model:
      route === 'model_api'
        ? (cand?.title ?? null)
        : route === 'assistant_app'
          ? null
          : (c.model?.name ?? null),
    quant: factText(factOf(cand, 'quantization')),
    price: route === 'assistant_app' && cand ? (cand.costShort ?? cand.cost ?? null) : null,
    usage: usageLine(route, c.values, cand),
  };
  if (route === 'rented_gpu') {
    const gpus = Number(factOf(cand, 'gpus')?.value) || 1;
    const gpuName = factText(factOf(cand, 'gpu')) ?? cand?.title ?? '';
    // Memory of each GPU from the offer's own fact (billed GPUs all share it), else from the
    // GPU's own name ("H100 80GB"); unknown draws unlabelled cells.
    const vram =
      Number(factOf(cand, 'gpuVram')?.value) ||
      Number(/(\d+)\s*GB/i.exec(`${gpuName} ${cand?.title ?? ''}`)?.[1]) ||
      null;
    const h = cand?.hourly;
    const hours = Number(factOf(cand, 'hours')?.value) || null;
    scene.rental = {
      gpus,
      vram,
      region: factText(factOf(cand, 'region')),
      hourly: h?.amount != null ? `${money(h.amount, h.currency)}/h` : null,
      hourlySource: h?.source ?? null,
      hourlyChecked: h?.checked ?? null,
      hours,
    };
  }
  return scene;
}

/**
 * The words of the tag in front of the cloud block or rented server (one or two lines). Nothing
 * picked yet: it says so, as every route's tag does; a picked offer that leaves a fact out: not
 * stated. Line two names what line one does not: the offer (when the operator's name is not
 * already it) and, for a provider's endpoint, the open model it serves and its format ("Qwen3.6
 * 35B-A3B · FP8"), never the provider twice (r9 V-12).
 */
export function sceneTag(s) {
  if (s.rental && s.chosen) {
    const r = s.rental;
    return [
      ['rented', s.operator ?? 'provider not stated', r.region ?? 'region not stated'].join(' · '),
      r.hourly ? `${r.hourly}${r.gpus > 1 ? ` for ${r.gpus} GPUs` : ''}` : 'hourly rate not stated',
    ];
  }
  const head = [s.operator ?? 'not chosen yet', s.routeWord].join(' · ');
  if (!s.cand) return [head, 'pick from the shortlist'];
  const title = head.toLowerCase().includes(String(s.cand.title).toLowerCase())
    ? null
    : s.cand.title;
  const served = s.route === 'hosted_weights' ? [s.model, s.quant].filter(Boolean).join(' · ') : '';
  const second = [title, served].filter(Boolean).join(' · ');
  return second ? [head, second] : [head];
}

/**
 * Words wrapped to `per` characters: all of them (a callout, which grows to hold them), or at
 * most `max` lines (an engraving, the last line cut with an ellipsis). The lines break where a
 * phrase does (after a comma or a "·", before a bracket or a word that starts a phrase: "from the
 * shortlist", "unless you …"), never inside brackets when they can, and run about as long as each
 * other, in as few lines as hold them (V-7).
 */
function wrapWords(text, per, max = Infinity) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const n = words.length;
  // best[i]: the cheapest lines for words[0, i), and where the last of them starts.
  const best = [{ cost: 0, from: 0 }];
  for (let i = 1; i <= n; i++) {
    best[i] = { cost: Infinity, from: i - 1 };
    for (let j = i - 1; j >= 0; j--) {
      const len = words.slice(j, i).join(' ').length;
      // A word longer than a line is a line of its own.
      if (len > per && i - j > 1) break;
      const slack = per - Math.min(len, per);
      const cost =
        best[j].cost + LINE_COST + slack * slack * 0.02 + (i < n ? breakCost(words, i) : 0);
      if (cost < best[i].cost) best[i] = { cost, from: j };
    }
  }
  const lines = [];
  for (let i = n; i > 0; i = best[i].from) lines.unshift(words.slice(best[i].from, i).join(' '));
  // A "·" between two phrases set on two lines says nothing.
  for (let i = 0; i < lines.length; i++) lines[i] = lines[i].replace(/^· | ·$/g, '');
  if (lines.length <= max) return lines;
  // More than `max` lines: as many words as each line holds, the last cut with an ellipsis.
  const full = [];
  let line = '';
  for (const word of words) {
    if (line && `${line} ${word}`.length > per) {
      full.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) full.push(line);
  if (full.length <= max) return full;
  const kept = full.slice(0, max);
  kept[max - 1] = `${kept[max - 1].slice(0, per - 1)}…`;
  return kept;
}
// wrapWords: a line more costs more than any break, so the fewest lines win.
const LINE_COST = 100;
// Words a phrase starts with: a line may begin with one, never end with it.
const PHRASE_START =
  /^(?:to|from|with|without|unless|until|on|in|into|for|of|and|or|but|at|by|per|than|that|when|while|where|so|if|as|via)$/i;
/** What breaking a line before words[i] costs: least where a phrase ends. */
function breakCost(words, i) {
  const before = words[i - 1];
  const after = words[i];
  const open = words.slice(0, i).join(' ');
  // Inside brackets ("(drawn / faded)"): only when nothing else holds.
  if ((open.match(/\(/g) ?? []).length > (open.match(/\)/g) ?? []).length) return 60;
  if (/[,;:]$/.test(before) || before === '·' || after === '·' || /^[(—–]/.test(after)) return 0;
  if (PHRASE_START.test(after)) return 6;
  // A line never ends on a word that leads into the next ("the", "a", "your").
  if (/^(?:the|a|an|your|its|their|this|that|you|we|it)$/i.test(before)) return 40;
  return 20;
}

// Where the scene stands on the bench (world units).
const DC = { x: -200, y: -88, w: 176, d: 128, r: 3 };
const TAG = { x: -200, y: 47, w: 176, d: 20, r: 1.4 };
const FLOW_Y = -14;
const FLOW_LABEL = { x: -20, y: FLOW_Y + 7, w: 124, r: 1.4 };
const DEVICE_AT = { phone: 140, laptop: 108, desktop: 112 };

/** The datacenter's raised floor: a slab with a tile grid in front of whatever stands on it. */
function dcFloor() {
  const out = [`<path class="iso-halo" d="${k.haloOf(DC, 0, 6, P)}"/>`];
  out.push(S(slab(DC, 0, 3, 4, 0.5), { tone: 'mid' }));
  const tiles = [];
  for (let x = DC.x + 22; x < DC.x + DC.w; x += 22)
    tiles.push(k.lineOnTop([x, DC.y + 72], [x, DC.y + DC.d - 2], 3, P));
  for (let y = DC.y + 94; y < DC.y + DC.d; y += 22)
    tiles.push(k.lineOnTop([DC.x + 2, y], [DC.x + DC.w - 2, y], 3, P));
  out.push(L(tiles.join(''), { tone: 'faint' }));
  return out.join('');
}

/** One rack cabinet standing at z0: its slab, rack units and LEDs on the front, a lid outline. */
function cabinet(cab, z0, h, units = 7) {
  const out = [
    `<g data-accent-for="route">${S(slab(cab, z0, h, 3, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
  ];
  const face = cab.y + cab.d;
  const lines = [];
  const leds = [];
  const pitch = (h - 8) / units;
  for (let j = 0; j < units; j++) {
    const z = z0 + 4 + j * pitch;
    lines.push(`M${fx(cab.x + 4)} ${fx(-z)}h${fx(cab.w - 8)}`);
    leds.push(at([cab.x + cab.w - 6, face, z + pitch / 2]));
  }
  out.push(`<g transform="${frontPlane(face)}">${L(lines.join(''), { tone: 'lo' })}</g>`);
  out.push(D(leds, { size: 0.55, tone: 'hi', pulse: true }));
  out.push(L(k.planOutline(k.insetPlan(cab, 4), z0 + h, P, 2), { tone: 'faint' }));
  return out.join('');
}

/** Text at most `w` wide at `size` (the mono face is about 0.62 em a character), or smaller. */
const fitSize = (text, w, size, least = 3.6) =>
  Math.max(least, Math.min(size, w / (Math.max(1, String(text).length) * 0.62)));

/**
 * An app's or a provider's datacenter: three rack cabinets on a raised floor, the operator's name
 * engraved across their lids (words only, never a logo).
 */
function datacenter(s) {
  const out = [dcFloor()];
  for (let i = 0; i < 3; i++)
    out.push(cabinet({ x: DC.x + 6 + i * 57, y: DC.y + 6, w: 50, d: 62, r: 1.2 }, 3, 36));
  const word = String(s.operator ?? 'not chosen').toUpperCase();
  out.push(
    faceText(`${topPlane(39)} translate(${DC.x + 10} ${DC.y + 40})`, word, {
      size: fitSize(word, 44, 9),
      tone: s.operator ? 'hi' : 'mid',
    }),
  );
  return out.join('');
}

// An API's or a provider's endpoint: one server on the datacenter's floor, its token prices on
// its face. A model API answers for its own model (named on the lid); a provider endpoint serves
// open weights, drawn as a cartridge in a slot in the lid with the model and its quantization.
const ENDPOINT = { x: DC.x + 30, y: DC.y + 10, w: 116, d: 52, r: 1.4 };
const ENDPOINT_H = 30;
function endpointSvg(s) {
  const out = [dcFloor(), cabinet(ENDPOINT, 3, ENDPOINT_H, 0)];
  const face = ENDPOINT.y + ENDPOINT.d;
  const top = 3 + ENDPOINT_H;
  // A port where the requests arrive, a rack line and LEDs below the prices.
  const port = rectPath(ENDPOINT.x + ENDPOINT.w - 20, -(top - 5), 12, 6, 1);
  out.push(
    `<g transform="${frontPlane(face)}"><path class="bench-port" d="${port}"/>${L(port, { tone: 'hi' })}` +
      `${L(`M${fx(ENDPOINT.x + 4)} ${fx(-8)}h${fx(ENDPOINT.w - 30)}`, { tone: 'lo' })}</g>`,
  );
  out.push(
    D(
      [0, 1, 2].map((j) => at([ENDPOINT.x + ENDPOINT.w - 18 + j * 4, face, 8])),
      { size: 0.55, tone: 'hi', pulse: true },
    ),
  );
  const rates = s.rates ?? ['TOKEN PRICES', s.cand ? 'NOT LISTED' : 'NOT CHOSEN YET'];
  rates.forEach((t, i) =>
    out.push(
      faceText(
        `${frontPlane(face)} translate(${ENDPOINT.x + 5} ${-(top - (i ? 17 : 10))})`,
        t.toUpperCase(),
        { size: fitSize(t, ENDPOINT.w - 34, i ? 4.6 : 6.4), tone: i ? 'mid' : 'hi' },
      ),
    ),
  );
  const model = String(s.model ?? 'model not chosen').toUpperCase();
  if (s.route === 'hosted_weights') {
    // The weights cartridge: half in the lid's slot, the model's name on its front.
    const cart = { x: ENDPOINT.x + 10, y: ENDPOINT.y + 22, w: 76, d: 7, r: 0.8 };
    out.push(L(k.planOutline(k.insetPlan(cart, -1.6), top, P, 2), { tone: 'lo' }));
    out.push(
      `<g data-accent-for="model">${S(slab(cart, top, 16, 3, 0.4), { tone: 'hi', crease: 'lo' })}</g>`,
    );
    const words = [model, s.quant ? `${String(s.quant).toUpperCase()} WEIGHTS` : 'OPEN WEIGHTS'];
    words.forEach((t, i) =>
      out.push(
        faceText(
          `${frontPlane(cart.y + cart.d)} translate(${cart.x + 4} ${-(top + 11.4 - i * 6.4)})`,
          t,
          { size: fitSize(t, cart.w - 8, i ? 4.4 : 5.6), tone: i ? 'mid' : 'hi' },
        ),
      ),
    );
  } else
    out.push(
      faceText(`${topPlane(top)} translate(${ENDPOINT.x + 6} ${ENDPOINT.y + 30})`, model, {
        size: fitSize(model, ENDPOINT.w - 12, 8),
        tone: s.model ? 'hi' : 'mid',
      }),
    );
  return out.join('');
}

/** A plate lying at height z (on the datacenter's floor): engraved lines, the first one brighter. */
function plateAt(plan, z, lines, sizes = [6, 5]) {
  const out = [S(slab(plan, z, 0.9, 3, 0.3), { tone: 'lo', crease: 'none' })];
  out.push(L(k.planOutline(k.insetPlan(plan, 1.4), z + 0.9, P, 2), { tone: 'faint' }));
  let y = plan.y + 3;
  lines.forEach((t, i) => {
    const size = fitSize(t, plan.w - 8, sizes[Math.min(i, sizes.length - 1)]);
    y += size + 1.6;
    out.push(
      faceText(`${topPlane(z + 0.9)} translate(${plan.x + 4} ${y - 1.6})`, t, {
        size,
        tone: i === 0 ? 'hi' : 'mid',
      }),
    );
  });
  return out.join('');
}

// The data-location sign: two feet and a board standing on the datacenter's floor, front left.
const WHERE = { x: DC.x + 6, y: DC.y + DC.d - 10, w: 70, d: 3, r: 0.6 };
const WHERE_H = 20;
function whereSign(lines) {
  const foot = (x) => S(slab({ x, y: WHERE.y - 2.5, w: 5, d: 8, r: 1 }, 3, 3, 3), { tone: 'mid' });
  const out = [foot(WHERE.x + 8), foot(WHERE.x + WHERE.w - 13)];
  out.push(
    `<g data-accent-for="where">${S(slab(WHERE, 6, WHERE_H, 3, 0.4), { tone: 'hi', crease: 'lo' })}</g>`,
  );
  const face = WHERE.y + WHERE.d;
  // A location pin, drawn in lines, before the words.
  const px = WHERE.x + 7;
  const pz = 6 + WHERE_H - 6;
  out.push(
    `<g transform="${frontPlane(face)}">${L(
      `M${fx(px)} ${fx(-(pz - 8))}L${fx(px - 3.6)} ${fx(-(pz - 2.2))}A3.8 3.8 0 1 1 ${fx(px + 3.6)} ${fx(-(pz - 2.2))}Z` +
        `M${fx(px + 1.4)} ${fx(-pz + 0.2)}a1.4 1.4 0 1 1 -2.8 0a1.4 1.4 0 1 1 2.8 0`,
      { tone: 'hi', free: true },
    )}</g>`,
  );
  const words = lines.map((t) => String(t).toUpperCase());
  if (calloutsOn())
    out.push(callout(at([WHERE.x + WHERE.w / 2 + 4, face, 6 + WHERE_H / 2]), words));
  else
    words.forEach((text, i) =>
      out.push(
        faceText(
          `${frontPlane(face)} translate(${WHERE.x + 14} ${-(6 + WHERE_H - 7.6 - i * 7.4)})`,
          text,
          { size: fitSize(text, WHERE.w - 18, i ? 5.4 : 4.6), tone: i ? 'hi' : 'mid' },
        ),
      ),
    );
  return out.join('');
}

/** A rented GPU server: the GPU server drawing with a synthetic machine of the offer's GPUs. */
function rentedServer(c, s) {
  const r = s.rental;
  // Unknown VRAM: nominal cells, never labelled (the drawing writes no capacity on them).
  const per = r.vram ?? 80;
  const hw = {
    id: `rent:${s.cand?.id ?? '-'}`,
    memory: 'dedicated',
    gpus: r.gpus,
    split: true,
    capacityGb: per * r.gpus,
  };
  return serverUnit({ ...c, hw, chosen: null, deployments: null }, { headers: false });
}

// The rented machine's meter: a box beside the server whose display shows the hourly rate and the
// hours a month it runs (both from the offer and the stated use), like a taxi's meter.
const METER = { x: -12, y: 28, w: 40, d: 16, r: 2 };
const METER_H = 28;
export function meterLines(r, chosen = true) {
  return [
    r.hourly ? r.hourly.toUpperCase() : chosen ? 'RATE NOT STATED' : 'NOT CHOSEN YET',
    r.gpus > 1 ? `FOR ${r.gpus} GPUS` : 'PER HOUR',
    r.hours ? `× ${r.hours} H A MONTH` : 'HOURS NOT SET',
  ];
}
function meterSvg(s) {
  const out = [`<path class="iso-halo" d="${k.haloOf(METER, 0, METER_H, P)}"/>`];
  out.push(
    `<g data-accent-for="route">${S(slab(METER, 0, METER_H, 4, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
  );
  const face = METER.y + METER.d;
  const win = { x: METER.x + 3, z: 5, w: METER.w - 6, h: METER_H - 8 };
  const box = rectPath(win.x, -(win.z + win.h), win.w, win.h, 1.2);
  out.push(
    `<g transform="${frontPlane(face)}"><path class="bench-screen" d="${box}"/>${L(box, { tone: 'lo' })}</g>`,
  );
  meterLines(s.rental, s.chosen).forEach((t, i) =>
    out.push(
      faceText(
        `${frontPlane(face)} translate(${win.x + 2.4} ${-(win.z + win.h - [7, 12.4, 17][i])})`,
        t,
        { size: fitSize(t, win.w - 4.8, i ? 3.8 : 6.4, 3), tone: i ? 'mid' : 'hi' },
      ),
    ),
  );
  return out.join('');
}

/** A slab-mounted tag in front of the cloud block or server: two lines of engraved words. */
function tagPlate(lines) {
  const out = [S(slab(TAG, 0, 0.9, 3, 0.3), { tone: 'lo', crease: 'none' })];
  out.push(L(k.planOutline(k.insetPlan(TAG, 1.6), 0.9, P, 2), { tone: 'faint' }));
  // A callout holds every word (wrapped); the engraving on a small figure is cut to the tag.
  if (calloutsOn()) {
    out.push(
      callout(
        at([TAG.x + TAG.w / 2, TAG.y + TAG.d / 2, 0.9]),
        lines.flatMap((t) => wrapWords(String(t).toUpperCase(), 34)),
        { key: lines.join(' · ').toUpperCase() },
      ),
    );
    return out.join('');
  }
  lines.forEach((t, i) =>
    out.push(
      faceText(
        `${topPlane(0.9)} translate(${TAG.x + 5} ${TAG.y + 8.4 + i * 8})`,
        wrapWords(
          String(t).toUpperCase(),
          Math.floor((TAG.w - 10) / ((i ? 5.8 : 6.6) * 0.62)),
          1,
        )[0],
        { size: i === 0 ? 6.6 : 5.8, tone: i === 0 ? 'hi' : 'mid' },
      ),
    ),
  );
  return out.join('');
}

/**
 * What a screen shows, in the screen's own plane (u right, v down, from its top-left corner):
 * an app plan's tile with its name and price, or code calling a model, named at the top.
 */
function screenView(u, v, w, h, view, plane) {
  // The words lie in the caller's plane: their size on screen is that plane's scale.
  const scale = planeScale(plane);
  const out = [];
  if (view.kind === 'app') {
    const narrow = w < 50;
    const t = narrow ? 10 : 14;
    const tile = rectPath(u, v, t, t, narrow ? 2.4 : 3.2);
    // A generic chat glyph in the tile (a speech bubble): never a vendor's mark.
    const g = t / 14;
    out.push(
      `<path class="bench-screen-ink" d="${tile}"/>`,
      L(tile, { tone: 'hi', dashed: !view.chosen }),
      L(
        rectPath(u + 3.4 * g, v + 3.6 * g, 7.2 * g, 5 * g, 1.6 * g) +
          `M${fx(u + 5 * g)} ${fx(v + 8.6 * g)}l${fx(-0.6 * g)} ${fx(2.4 * g)}l${fx(2.8 * g)} ${fx(-2.4 * g)}`,
        { tone: 'hi', free: true },
      ),
    );
    const size = narrow ? 3.9 : 5.2;
    const tx = narrow ? u : u + t + 4;
    const tw = narrow ? w : w - t - 4;
    const title = view.title ? String(view.title).toUpperCase() : 'PICK A PLAN';
    const lines = wrapWords(title, Math.max(6, Math.floor(tw / (size * 0.62))), 2);
    let y = narrow ? v + t + 2 + size : v + size + 0.4;
    for (const line of lines) {
      out.push(
        faceText(`translate(${fx(tx)} ${fx(y)})`, line, {
          scale,
          size,
          tone: view.title ? 'hi' : 'mid',
        }),
      );
      y += size + 1.2;
    }
    if (view.price) {
      const ps = narrow ? 3.4 : 4.4;
      const py = Math.max(y + 1, v + t + ps + 2.4);
      // The cost's head only ("cost unknown", "$400 a month for 10 seats"): the reason is in the card.
      const head = String(view.price).split(/[:(]/)[0].trim().toUpperCase();
      const p = wrapWords(head, Math.floor(w / (ps * 0.62)), 1)[0];
      if (py < v + h) out.push(faceText(`translate(${fx(u)} ${fx(py)})`, p, { scale, size: ps }));
    }
    return out.join('');
  }
  // Code: the model it calls at the top, then indented lines of a request.
  const ms = w < 50 ? 3.6 : 4.8;
  const model = String(view.model ?? 'model not chosen').toUpperCase();
  out.push(
    faceText(`translate(${fx(u)} ${fx(v + ms * 0.8)})`, 'CALLS', { scale, size: ms * 0.72 }),
  );
  out.push(
    faceText(
      `translate(${fx(u)} ${fx(v + ms * 2.1)})`,
      wrapWords(model, Math.floor(w / (ms * 0.62)), 1)[0],
      { scale, size: ms, tone: view.model ? 'hi' : 'mid' },
    ),
  );
  const rows = [
    [0, 0.42],
    [1, 0.7],
    [1, 0.5],
    [2, 0.56],
    [1, 0.34],
    [0, 0.16],
  ];
  const d = [];
  const step = 3.4;
  for (let i = 0; i < rows.length; i++) {
    const y = v + ms * 2.1 + 4 + i * step;
    if (y > v + h - 1) break;
    const [indent, frac] = rows[i];
    d.push(`M${fx(u + indent * 4)} ${fx(y)}h${fx((w - indent * 4) * frac)}`);
  }
  out.push(L(d.join(''), { tone: 'mid', free: true }));
  return out.join('');
}

/** A screen face in a vertical plane: a chat on it (bubbles of ruled lines), or a route's view. */
function chatFace(face, x, w, z0, z1, view = null) {
  const h = z1 - z0;
  const frame = rectPath(x, -z1, w, h, 1.2);
  if (view)
    return (
      `<g transform="${frontPlane(face)}"><path class="bench-screen" d="${frame}"/>` +
      screenView(x + 4, -z1 + 4, w - 8, h - 8, view, frontPlane(face)) +
      `${L(frame, { tone: 'lo' })}</g>`
    );
  const bubble = (bx, z, bw, lines) =>
    `<path class="bench-screen-ink" d="${rectPath(bx, -(z + 3 + lines * 2.4), bw, 3 + lines * 2.4, 1.6)}"/>` +
    L(
      Array.from(
        { length: lines },
        (_, i) =>
          `M${fx(bx + 2)} ${fx(-(z + 2 + lines * 2.4 - i * 2.4 - 0.6))}h${fx(bw - 4 - i * 3)}`,
      ).join(''),
      { tone: 'mid', free: true },
    );
  return (
    `<g transform="${frontPlane(face)}">` +
    `<path class="bench-screen" d="${frame}"/>` +
    bubble(x + 3, z1 - h * 0.36, w * 0.5, 2) +
    bubble(x + w - 3 - w * 0.52, z1 - h * 0.62, w * 0.52, 1) +
    (h > 30 ? bubble(x + 3, z1 - h * 0.92, w * 0.56, 2) : '') +
    L(frame, { tone: 'lo' }) +
    `</g>`
  );
}

/** The user's device: a phone lying flat, a laptop open, or a monitor and a tower. */
function deviceSvg(form, view = null) {
  const x0 = DEVICE_AT[form];
  const out = [];
  if (form === 'phone') {
    const body = { x: x0, y: -44, w: 34, d: 64, r: 5 };
    out.push(`<path class="iso-halo" d="${k.haloOf(body, 0, 3, P)}"/>`);
    out.push(
      `<g data-accent-for="device">${S(slab(body, 0, 3.2, 6, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
    );
    const scr = k.insetPlan(body, 2.4);
    out.push(
      `<path class="bench-screen" d="${k.planOutline({ ...scr, r: 3 }, 3.2, P, 4).replace(/Z?$/, 'Z')}"/>`,
    );
    out.push(L(k.planOutline({ ...scr, r: 3 }, 3.2, P, 4), { tone: 'lo' }));
    if (view)
      out.push(
        `<g transform="${topPlane(3.3)}">${screenView(scr.x + 2.4, scr.y + 4, scr.w - 4.8, scr.d - 10, view, topPlane(3.3))}</g>`,
      );
    else {
      // Chat bubbles on the screen, lying on its top face.
      const bubbles = [
        [scr.x + 3, scr.y + 8, 18, 7],
        [scr.x + scr.w - 21, scr.y + 20, 18, 5],
        [scr.x + 3, scr.y + 30, 22, 9],
      ];
      for (const [bx, by, bw, bd] of bubbles) {
        const plan = { x: bx, y: by, w: bw, d: bd, r: 1.6 };
        out.push(
          `<path class="bench-screen-ink" d="${k.planOutline(plan, 3.25, P, 3).replace(/Z?$/, 'Z')}"/>`,
        );
      }
    }
    out.push(D([at([body.x + body.w / 2, body.y + body.d - 3.2, 3.3])], { size: 0.6, tone: 'hi' }));
    return out.join('');
  }
  if (form === 'laptop') {
    const base = { x: x0, y: -40, w: 88, d: 58, r: 3 };
    out.push(`<path class="iso-halo" d="${k.haloOf(base, 0, 4, P)}"/>`);
    out.push(
      `<g data-accent-for="device">${S(slab(base, 0, 3.6, 4, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
    );
    const keys = [];
    for (let j = 0; j < 4; j++)
      keys.push(
        k.lineOnTop(
          [base.x + 8, base.y + 12 + j * 6],
          [base.x + base.w - 8, base.y + 12 + j * 6],
          3.6,
          P,
        ),
      );
    out.push(L(keys.join(''), { tone: 'faint' }));
    out.push(
      L(k.planOutline({ x: base.x + 30, y: base.y + 40, w: 28, d: 12, r: 1.5 }, 3.6, P, 2), {
        tone: 'lo',
      }),
    );
    const lid = { x: base.x, y: base.y - 4, w: base.w, d: 3, r: 1 };
    out.push(S(slab(lid, 0.6, 50, 2, 0.4), { tone: 'mid' }));
    out.push(chatFace(lid.y + lid.d, lid.x + 4, lid.w - 8, 6, 47, view));
    return out.join('');
  }
  // desktop: a monitor on a stand and a tower beside it
  const tower = { x: x0 + 62, y: -70, w: 24, d: 50, r: 1.5 };
  out.push(`<path class="iso-halo" d="${k.haloOf(tower, 0, 40, P)}"/>`);
  out.push(
    `<g data-accent-for="device">${S(slab(tower, 0, 42, 3, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
  );
  const vents = [];
  for (let z = 8; z < 38; z += 4) vents.push(`M${fx(tower.x + 4)} ${fx(-z)}h${fx(tower.w - 8)}`);
  out.push(
    `<g transform="${frontPlane(tower.y + tower.d)}">${L(vents.join(''), { tone: 'faint' })}</g>`,
  );
  out.push(D([at([tower.x + tower.w / 2, tower.y + tower.d, 38])], { size: 0.6, tone: 'hi' }));
  const foot = { x: x0 + 14, y: -24, w: 30, d: 16, r: 4 };
  out.push(S(slab(foot, 0, 2, 4, 0.6), { tone: 'mid' }));
  out.push(S(slab({ x: x0 + 25, y: -22, w: 8, d: 5, r: 1 }, 2, 18, 2, 0.3), { tone: 'mid' }));
  const scr = { x: x0 - 6, y: -18, w: 70, d: 5, r: 1.2 };
  out.push(S(slab(scr, 14, 40, 3, 0.6), { tone: 'mid' }));
  out.push(chatFace(scr.y + scr.d, scr.x + 3, scr.w - 6, 17, 51, view));
  return out.join('');
}

/** The data-flow line between device and cloud, and its label plate (the privacy summary). */
function flowLine(s) {
  const from = [DEVICE_AT[s.form] - 4, FLOW_Y];
  const to = [DC.x + DC.w + 2, FLOW_Y];
  const d = k.lineOnTop(from, to, 0.4, P);
  const ends = D([at([...from, 0.4]), at([...to, 0.4])], { size: 1.1, tone: 'hi' });
  // Arrow heads both ways: requests go out, answers come back.
  const head = (x, dir) =>
    k.lineOnTop([x + 5 * dir, FLOW_Y - 3], [x, FLOW_Y], 0.4, P) +
    k.lineOnTop([x, FLOW_Y], [x + 5 * dir, FLOW_Y + 3], 0.4, P);
  return (
    `<g class="bench-flow">${L(d, { tone: 'hi', className: 'bench-flow-line' })}</g>` +
    L(head(to[0] + 2, 1) + head(from[0] - 2, -1), { tone: 'hi' }) +
    ends
  );
}
function flowLabel(s) {
  // A label stands alone: it starts with a capital ("Not checked: …"), as the reply's does.
  const cap = (t) => String(t ?? '').replace(/^[a-z]/, (ch) => ch.toUpperCase());
  const text = cap(s.privacy);
  // The traffic on the link and where it stands against the plan's limits (N-3) follow it in
  // the callout; the static figure's plate keeps the privacy words alone.
  const said = [text, cap(s.usage)].filter(Boolean);
  const lines = wrapWords(text, 30, 3);
  if (!said.length || (!lines.length && !calloutsOn())) return '';
  const plan = { ...FLOW_LABEL, d: 5 + Math.max(lines.length, 1) * 7.8 };
  const out = [S(slab(plan, 0, 0.9, 3, 0.3), { tone: 'lo', crease: 'none' })];
  out.push(L(k.planOutline(k.insetPlan(plan, 1.4), 0.9, P, 2), { tone: 'faint' }));
  if (calloutsOn()) {
    // A tag of one or two lines: the head of each statement (before its ":" or ";"), the
    // privacy first; the whole of both is the plan's in the rail and the key's on phones. A head
    // cut inside a bracket ("by default (paid tier; …)") ends before it: brackets stay whole.
    const head = (t) => {
      const h = String(t)
        .split(/[:;]| · /)[0]
        .trim();
      const open = h.lastIndexOf('(');
      return open > h.lastIndexOf(')') ? h.slice(0, open).trim() : h;
    };
    const first = wrapWords(head(text), 34, 2);
    const tag =
      first.length > 1 || !s.usage ? first : [...first, ...wrapWords(head(cap(s.usage)), 34, 1)];
    return `<g data-accent-for="route">${out.join('')}${callout(
      at([plan.x + plan.w / 2, plan.y + plan.d / 2, 0.9]),
      tag,
      { key: said.join('. ') },
    )}</g>`;
  }
  lines.forEach((t, i) =>
    out.push(
      faceText(`${topPlane(0.9)} translate(${plan.x + 4} ${plan.y + 8.4 + i * 7.8})`, t, {
        size: 6,
        tone: 'hi',
      }),
    ),
  );
  return `<g data-accent-for="route">${out.join('')}</g>`;
}

/** Seats of a team plan as people standing in front of your device (ten at most drawn). */
const SEATS_DRAWN = 10;
function seatRow(s) {
  const n = s.seats;
  const drawn = Math.min(n, SEATS_DRAWN);
  const x0 = DEVICE_AT[s.form] - 4;
  const spots = Array.from({ length: drawn }, (_, i) => [
    x0 + 6 + (i % 5) * 14,
    34 + Math.floor(i / 5) * 12,
  ]);
  const out = [];
  for (const [x, y] of byDepth(spots)) {
    out.push(S(k.cylinder(x, y, 3.6, 0, 1.2, P, 20), { tone: 'mid' }));
    out.push(
      `<g data-accent-for="seats">${S(k.cylinder(x, y, 2.5, 1.2, 6.4, P, 20), { tone: 'hi', crease: 'lo' })}` +
        `${S(k.cylinder(x, y, 2.1, 8.4, 3.4, P, 20, 0.6), { tone: 'hi', crease: 'lo' })}</g>`,
    );
  }
  out.push(
    plateAt({ x: x0, y: 57, w: 72, d: 11, r: 1 }, 0, [
      n > drawn ? `${n} SEATS · ${drawn} DRAWN` : `${n} SEATS`,
    ]),
  );
  return out.join('');
}

/** What the device's screen shows on this route: the app's tile, or the code that calls it. */
const screenOf = (s) =>
  s.screen === 'app'
    ? { kind: 'app', title: s.cand?.title ?? null, price: s.price, chosen: s.chosen }
    : { kind: 'code', model: s.model };

function* routeBench(c, s, frame) {
  if (s.kind === 'hybrid') return yield* hybridBench(c, s, frame);
  setDepth(0);
  P = frame;
  cellHulls = [];
  stations = [];
  KINDS = FILL_KINDS;
  const parts = [];
  const add = (key, order, svg) => parts.push({ key, order, svg });
  add('bench', 0, bench(c, [true, Boolean(s.cand), c.values?.device != null]));
  const id = s.cand?.key ?? '-';
  if (s.rental) {
    add(`board:rent:${id}`, 10, rentedServer(c, s));
    add('meter', 12, meterSvg(s));
  } else if (s.route === 'assistant_app')
    add(`cloud:${s.route}:${id}`, 10, datacenter(s) + whereSign(s.where));
  else add(`endpoint:${s.route}:${id}`, 10, endpointSvg(s) + whereSign(s.where));
  yield;
  add(`tag:${s.route}:${id}`, 11, tagPlate(sceneTag(s)));
  add(`device:${s.form}`, 20, deviceSvg(s.form, screenOf(s)));
  yield;
  if (s.seats) add('seats', 21, seatRow(s));
  add(`flow:${s.form}`, 5, flowLine(s));
  if (s.privacy || s.usage) add(`flowlabel:${id}:${s.usage ?? ''}`, 6, flowLabel(s));
  if (CALLOUTS.length && calloutsDrawn()) add('callouts', 99, calloutsSvg());
  parts.sort((a, b) => a.order - b.order);
  return { parts, shuttles: [], bays: routeBays(s), extra: 0 };
}

/** Hit regions of a route scene: the cloud block (its candidate step) and the device. */
function routeBays(s) {
  const slot = s.cand?.action ? /^set:([^:]+):/.exec(s.cand.action)?.[1] : null;
  const bays = [];
  const cloud = bayShape(DC, 0, s.rental ? 30 : 39);
  bays.push({
    id: 'cloud',
    slots: slot ? [slot] : [],
    d: cloud.d,
    top: cloud.top,
    unit: null,
    dep: null,
    always: Boolean(slot),
    empty: !s.chosen,
    route: 'cloud',
  });
  const x0 = DEVICE_AT[s.form];
  const plan =
    s.form === 'phone'
      ? { x: x0, y: -44, w: 34, d: 64, r: 5 }
      : s.form === 'laptop'
        ? { x: x0, y: -44, w: 88, d: 62, r: 3 }
        : { x: x0 - 6, y: -70, w: 92, d: 62, r: 3 };
  const dev = bayShape(plan, 0, s.form === 'phone' ? 4 : 50);
  bays.push({
    id: 'device',
    slots: ['device'],
    d: dev.d,
    top: dev.top,
    unit: null,
    dep: null,
    always: true,
    empty: !s.deviceKnown,
    route: 'device',
  });
  return bays;
}

/** Text alternative for a route scene: what each drawn part says. */
export function describeScene(s) {
  if (s.kind === 'rack') return describeRack(s);
  if (s.kind === 'hybrid') return describeHybrid(s);
  const op = s.operator ?? 'an unknown operator';
  const where = s.where.join(' ').toLowerCase();
  let what;
  if (s.rental)
    what = `a rented GPU server (${sceneTag(s).join(', ')}); its meter reads ${meterLines(s.rental, s.chosen).join(', ').toLowerCase()}`;
  else if (s.route === 'assistant_app')
    what = s.cand
      ? `${s.cand.title}: its app tile on your screen${s.price ? ` (${s.price})` : ''}, served from ${op}'s datacenter; sign: ${where}`
      : `an assistant app not chosen yet: an empty tile on your screen and an unnamed datacenter`;
  else
    what = s.cand
      ? `code on your screen calling ${s.route === 'model_api' ? `${s.cand.title}, ${op}'s model API` : `${s.model ?? 'a model'} at ${s.cand.title}`}` +
        `${s.route === 'hosted_weights' ? `, its open weights${s.quant ? ` (${s.quant})` : ''} in the provider's server` : ''}` +
        `; token prices ${s.rates ? s.rates.join(' ') : 'not listed'}; sign: ${where}`
      : `code on your screen calling ${s.model ?? 'a model'} at ${/^[aeiou]/i.test(s.routeWord) ? 'an' : 'a'} ${s.routeWord} not chosen yet`;
  const seats = s.seats
    ? ` ${s.seats} seats, drawn as people in front of your device${s.seats > SEATS_DRAWN ? ` (${SEATS_DRAWN} drawn)` : ''}.`
    : '';
  const usage = s.usage ? ` On the link: ${s.usage}.` : '';
  return `Your setup: ${s.deviceWord} connected to ${what}.${seats} Where your data goes: ${s.privacy ?? 'unknown until a candidate is chosen'}.${usage}`;
}

// ---------- servers you run: the machine on your site or in a colocation rack; the split ----------
// own_server and buy_or_colo draw the machine itself, as the own route does (its board, GPUs and
// memory cells; several nodes as identical machines side by side, a spare one faded), with the
// facility at the back: the mains feed from the site and the power strip every node plugs into,
// called out with the power line (IT power × PUE × the tariff's price, and the month). In
// colocation (quote required, the market reference as a reference) a rack cage stands around the
// machines. Hybrid: each leg's own drawing, scaled down (the machine of a leg you run; the
// endpoint, the app's datacenter or the rented server of the others), joined to your device by
// its own data-flow line labelled with its data and share. Legs never connect to each other: no
// fallback is allowed, so no line is drawn between them.

/** A rack scene's servers: the node count (spare included), the spare, the server and engine. */
function rackOf(c, cand) {
  const load = cand?.load ?? c.load ?? null;
  const spare = Number(c.values?.nodesSpare ?? load?.spare ?? 0) > 0 ? 1 : 0;
  const nodes = Number(load?.nodes ?? load?.atTarget?.nodes) || null;
  const sol = load?.solution ?? null;
  return {
    nodes,
    spare: nodes ? spare : 0,
    server: sol?.hwShort ?? factText(factOf(cand, 'gpu')) ?? cand?.title ?? null,
    perNode: sol?.count ?? null,
    engine: sol?.engineName ?? null,
  };
}

/**
 * Machines a server scene draws one by one, as the machine itself (its board, cards and memory
 * cells); more than that, and servers to buy (which stand in racks), are drawn as nodes (nodesSvg).
 */
const NODES_DETAILED = 4;

/**
 * A system's machine from its own GPU and memory facts, when the catalog has no machine for it: a
 * server of its GPUs with the memory split evenly between them, or one accelerator holding all of
 * it. null when either fact is not published, or there are more GPUs than one chassis drawing holds.
 */
function factMachine(cand) {
  const gpus = Number(factOf(cand, 'gpus')?.value) || null;
  const gb = Number(factOf(cand, 'memory')?.value) || null;
  if (!gpus || !gb || gpus > 8) return null;
  const base = {
    id: cand.key,
    label: cand.title,
    short: cand.title,
    countUnit: 'machine',
    machines: 1,
    ramGb: null,
    capacityGb: gb,
    memoryWord: 'accelerator memory',
  };
  return gpus > 1
    ? { ...base, word: 'server', memory: 'dedicated', gpus, gpusPerMachine: gpus, split: 'tensor' }
    : { ...base, word: 'system', drawing: 'box', memory: 'unified', gpuShare: 1, gpus: 1 };
}

/** Machines for `nodes` builds of `hw` (a build of several identical machines counts each one). */
const machinesFor = (hw, nodes) =>
  Math.max(1, nodes ?? 1) * (hw.countUnit === 'machine' ? (hw.machines ?? 1) : 1);

/**
 * Whether a server stands in a rack: its system states rack units, or it is a multi-GPU server
 * (not a unified-memory box, a laptop or a desktop with one card).
 */
const rackMounted = (hw, cand) =>
  Number(factOf(cand, 'rackUnits')?.value) > 0 ||
  ((hw.gpusPerMachine ?? (hw.countUnit === 'machine' ? hw.gpus : 1) ?? 1) > 1 &&
    hw.memory !== 'unified' &&
    hw.drawing !== 'laptop');

/**
 * What a server route draws, as a context the own route's figure takes: `hw` the machine each
 * node is (several nodes: that many identical machines, `spare` the faded one) and no route of its
 * own; `nodes` how many machines stand there, all of them drawn: { n, compact (drawn as nodes in
 * racks or rows, not machine by machine), rack (rack servers), spare }. Your own servers: the
 * machine chosen, as many as counted, with its model, engine and use; servers to buy: the system's
 * catalog machine, else one from its own facts, for every node the load needs (no version, engine
 * or use is chosen on that route); no machine while none is known.
 */
function machineContext(c, route, cand, rack) {
  const own = route === 'own_server' || route === 'own_device';
  const hw = own ? (c.hw ?? null) : cand ? (cand.machine ?? factMachine(cand)) : null;
  const base = own
    ? { ...c, route: null, nodes: null }
    : {
        ...c,
        route: null,
        nodes: null,
        hw: null,
        chosen: null,
        deployments: null,
        engine: null,
        values: { ...c.values, hw: hw?.id ?? null },
      };
  if (!hw) return base;
  const n = own
    ? hw.countUnit === 'machine'
      ? Math.max(1, hw.machines ?? 1)
      : 1
    : machinesFor(hw, rack.nodes);
  const nodes = {
    n,
    compact: route === 'buy_or_colo' || n > NODES_DETAILED,
    rack: rackMounted(hw, cand),
    spare: n > 1 && rack.spare > 0,
  };
  // One machine: as chosen (its own count step still applies on your own servers).
  if (n <= 1) return { ...base, nodes, hw: own ? hw : { ...hw, countMax: 1 } };
  const perMachine = hw.gpusPerMachine ?? hw.gpus ?? 1;
  return {
    ...base,
    nodes,
    hw: {
      ...hw,
      countUnit: 'machine',
      machines: n,
      ...(perMachine > 1 ? { gpusPerMachine: perMachine } : {}),
      // The machines are the nodes the load needs, not a count to change on the bench.
      countMax: 1,
      spare: nodes.spare ? n - 1 : null,
    },
  };
}

/** What each node is, in words: its machine and memory (GPUs × their memory, system RAM). */
export function machineWords(hw, name = hw?.short, { ram = true } = {}) {
  if (!hw) return null;
  const gb = (n) => (n > 0 ? `${gb1(n)} GB` : 'size not published');
  let mem;
  if (hw.memory === 'unified') mem = `${gb(hw.capacityGb)} ${hw.memoryWord ?? 'unified memory'}`;
  else {
    const gpus = hw.gpusPerMachine ?? hw.gpus ?? 1;
    mem = `${gpus > 1 ? `${gpus} × ` : ''}${gb(cardsOf(hw).perGb)} ${hw.memoryWord ?? 'VRAM'}`;
  }
  return `${name}: ${mem}${ram && hw.ramGb != null ? ` + ${gb1(hw.ramGb)} GB RAM` : ''}`;
}

function rackScene(c) {
  const route = c.route;
  const list = c.shortlist ?? [];
  const cand = c.candidate ?? list.find((x) => x.route === route) ?? null;
  const fac = cand?.facility ?? c.facility ?? null;
  const facility = facilityText(fac);
  const rack = rackOf(c, cand);
  return {
    route,
    kind: 'rack',
    routeWord: ROUTE_WORD[route],
    ...deviceOf(c),
    cand,
    chosen: Boolean(c.candidate),
    rack,
    machine: machineContext(c, route, c.candidate ?? null, rack),
    facility,
    // On site (own_server, or colo stated false), colocation, or not decided yet.
    colo: fac?.colo ?? (route === 'own_server' ? false : null),
    privacy: 'Stays on servers you operate',
    rental: null,
  };
}

function hybridScene(c) {
  const legs = (c.legs ?? []).map((leg, i) => {
    const cand = leg.candidate ?? null;
    const local = RACK_ROUTES.has(leg.route) || leg.route === 'own_device';
    const rack = local ? rackOf(c, cand) : null;
    return {
      key: leg.key ?? `leg${i}`,
      route: leg.route ?? null,
      routeWord: ROUTE_WORD[leg.route] ?? 'way not chosen',
      cand,
      local,
      rack,
      machine: local ? machineContext(c, leg.route, cand, rack) : null,
      rates: leg.route === 'model_api' || leg.route === 'hosted_weights' ? rateLines(cand) : null,
      share: shareText(leg.share),
      // The stated share as a fraction (0..1), or null: legs and their flows are sized by it.
      pct:
        leg.share == null || !Number.isFinite(Number(leg.share))
          ? null
          : Math.min(
              1,
              Math.max(0, Number(leg.share) > 1 ? Number(leg.share) / 100 : Number(leg.share)),
            ),
      data: dataClassWord(leg.dataClass),
      blocked: leg.blocked ?? null,
      unconfirmed: leg.unconfirmed ?? false,
      operator: cand ? (factText(factOf(cand, 'provider')) ?? cand.vendor ?? null) : null,
    };
  });
  return {
    route: 'hybrid',
    kind: 'hybrid',
    routeWord: ROUTE_WORD.hybrid,
    ...deviceOf(c),
    legs,
    blockedReason: c.legsBlockedReason ?? null,
    total: c.hybridTotal ?? null,
    cand: null,
    chosen: legs.length > 0 && legs.every((l) => l.cand),
    privacy: null,
    rental: null,
  };
}

/** One machine of a server scene or a leg, as the own route draws it. */
function machineBody(c, opts) {
  const hw = c.hw;
  if (hw.drawing === 'phone') return phoneBody(c);
  if (hw.memory === 'unified') return unifiedBoard(c, opts);
  if ((hw.gpusPerMachine ?? 1) > 1 || (hw.countUnit === 'gpu' && hw.gpus > 1))
    return serverUnit(c, opts);
  return towerUnit(c, opts);
}

/**
 * A one-GPU machine drawn whole (board, RAM and card) as one of several: its memory cells count
 * as its own unit's, and only the first one calls out its RAM.
 */
function towerUnit(c, { unit = 0 } = {}) {
  const hulls = cellHulls.length;
  const said = CALLOUTS.length;
  const out = [motherboard(c)];
  if (c.hw.ramGb != null) out.push(dimms(c));
  if (unit > 0) CALLOUTS.length = said;
  out.push(gpuCard(c, 0, 1));
  for (const h of cellHulls.slice(hulls)) h.unit = unit;
  return out.join('');
}

/** Where a system is known by name only: its outline, dashed (what it holds is not published). */
function ghostMachine() {
  return `<g class="bench-ghost" data-accent-for="route">${L(slab(SERVER, 0, SERVER_H, 3, 0).outline, { tone: 'lo', dashed: true })}</g>`;
}

// ---------- nodes: servers in racks, machines in rows ----------
// Servers to buy, and more machines than are drawn one by one (NODES_DETAILED), stand as nodes,
// every one of them (`data-node`, the spare faded): rack servers stacked in cabinets, other
// machines as boxes in rows on the bench. A schematic: it claims no rack height and no number of
// servers a real cabinet takes, only how many nodes there are.

/** Nodes stacked in one drawn cabinet at most. */
const CAB_NODES = 8;
const CAB_H = 50;
const NODE_GAP = 0.8;

/**
 * Where `n` nodes stand in `zone`: `cabs` ({ plan, nodes: [{ i, z, h }] stacked bottom up, the
 * first cabinets holding one more when they do not share evenly}) for rack servers, else `boxes`
 * ({ i, plan, h }) in rows; `top` the height of the tallest.
 */
export function nodePlaces({ n, rack }, zone = BOARD_ZONE) {
  const inner = k.insetPlan(zone, 4);
  // `count` cells `ratio` deep for each unit wide, as large as fit (at most `most` wide), centred.
  const grid = (count, ratio, gap, most) => {
    let best = null;
    for (let cols = 1; cols <= count; cols++) {
      const rows = Math.ceil(count / cols);
      const w = Math.min(
        most,
        (inner.w - (cols - 1) * gap) / cols,
        (inner.d - (rows - 1) * gap) / rows / ratio,
      );
      if (!best || w > best.w + 1e-9) best = { cols, rows, w };
    }
    const { cols, rows, w } = best;
    const d = w * ratio;
    const x0 = inner.x + (inner.w - (cols * w + (cols - 1) * gap)) / 2;
    const y0 = inner.y + (inner.d - (rows * d + (rows - 1) * gap)) / 2;
    return Array.from({ length: count }, (_, j) => ({
      x: x0 + (j % cols) * (w + gap),
      y: y0 + Math.floor(j / cols) * (d + gap),
      w,
      d,
      r: Math.min(1.2, w / 10),
    }));
  };
  if (rack) {
    const count = Math.ceil(n / CAB_NODES);
    const per = Math.ceil(n / count);
    const h = Math.min(10, (CAB_H - 8 - per * NODE_GAP) / per);
    // As tall as its nodes need (a few servers stand in a low cabinet), at most CAB_H.
    const tall = Math.min(CAB_H, 2 + NODE_GAP + per * (h + NODE_GAP) + 6);
    let i = 0;
    const cabs = grid(count, 1.15, 6, 40).map((plan, j) => ({
      plan,
      h: tall,
      nodes: Array.from({ length: Math.floor(n / count) + (j < n % count ? 1 : 0) }, (_, q) => ({
        i: i++,
        z: 2 + NODE_GAP + q * (h + NODE_GAP),
        h,
      })),
    }));
    return { cabs, boxes: null, top: tall };
  }
  const boxes = grid(n, 1, 4, 44).map((cell, i) => {
    const s = cell.w * 0.8;
    return {
      i,
      plan: { x: cell.x + (cell.w - s) / 2, y: cell.y + (cell.d - s) / 2, w: s, d: s, r: s / 10 },
      h: s * 0.42,
    };
  });
  return { cabs: null, boxes, top: boxes[0]?.h ?? 0 };
}

/** One drawn cabinet: plinth, four posts and a top frame, its nodes stacked between them. */
function rackCabinet({ plan, h: tall, nodes }, node) {
  const { x, y, w, d } = plan;
  const post = (px, py) =>
    S(slab({ x: px, y: py, w: 1.8, d: 1.8, r: 0.3 }, 0, tall, 2), { tone: 'mid' });
  const out = [`<path class="iso-halo" d="${k.haloOf(plan, 0, tall, P)}"/>`];
  out.push(S(slab(plan, 0, 2, 3, 0.3), { tone: 'mid', crease: 'lo' }));
  out.push(post(x, y), post(x + w - 1.8, y));
  const np = { x: x + 2.2, y: y + 2.2, w: w - 4.4, d: d - 3.2, r: 0.4 };
  const face = np.y + np.d;
  for (const nd of nodes) {
    const zc = nd.z + nd.h / 2;
    out.push(
      node(
        nd.i,
        S(slab(np, nd.z, nd.h, 2, 0.25), { tone: 'hi', crease: 'lo' }) +
          `<g transform="${frontPlane(face)}">${L(`M${fx(np.x + 2)} ${fx(-zc)}h${fx(np.w * 0.55)}`, { tone: 'lo' })}</g>` +
          D([at([np.x + np.w - 3, face, zc])], { size: 0.5, tone: 'hi' }),
      ),
    );
  }
  out.push(post(x, y + d - 1.8), post(x + w - 1.8, y + d - 1.8));
  out.push(L(k.planOutline(plan, tall, P, 2), { tone: 'lo' }));
  return out.join('');
}

/** One machine standing as a node in a row: a box with a status light on its front. */
function nodeBox({ plan, h }) {
  const face = plan.y + plan.d;
  return (
    `<path class="iso-halo" d="${k.haloOf(plan, 0, h, P)}"/>` +
    S(slab(plan, 0, h, 3, 0.4), { tone: 'hi', crease: 'lo' }) +
    `<g transform="${frontPlane(face)}">${L(`M${fx(plan.x + plan.w * 0.15)} ${fx(-h / 2)}h${fx(plan.w * 0.5)}`, { tone: 'lo' })}</g>` +
    D([at([plan.x + plan.w * 0.85, face, h / 2])], { size: 0.5, tone: 'hi' })
  );
}

/** Every node (`nodes`: machineContext's) in `zone`, back to front; the spare faded. */
function nodesSvg(nodes, zone = BOARD_ZONE) {
  const lay = nodePlaces(nodes, zone);
  const spareAt = nodes.spare ? nodes.n - 1 : -1;
  const node = (i, svg) =>
    i === spareAt
      ? `<g data-node="${i}" class="bench-spare-unit" data-accent-for="spare">${svg}</g>`
      : `<g data-node="${i}" data-accent-for="count">${svg}</g>`;
  const back = (a, b) =>
    depth2([a.plan.x + a.plan.w / 2, a.plan.y + a.plan.d / 2]) -
    depth2([b.plan.x + b.plan.w / 2, b.plan.y + b.plan.d / 2]);
  if (lay.cabs)
    return [...lay.cabs]
      .sort(back)
      .map((cab) => rackCabinet(cab, node))
      .join('');
  return [...lay.boxes]
    .sort(back)
    .map((b) => node(b.i, nodeBox(b)))
    .join('');
}

/** Where servers are still to be picked: an empty cabinet, dashed, with its shelves dashed. */
function ghostRack() {
  const { plan } = nodePlaces({ n: 1, rack: true }).cabs[0];
  const shelves = [];
  for (let z = 10; z < CAB_H - 4; z += 10)
    shelves.push(`M${fx(plan.x + 3)} ${fx(-z)}h${fx(plan.w - 6)}`);
  return (
    `<g class="bench-ghost" data-accent-for="route">${L(slab(plan, 0, CAB_H, 2, 0).outline, { tone: 'mid', dashed: true })}` +
    `<g transform="${frontPlane(plan.y + plan.d)}">${L(shelves.join(''), { tone: 'lo', dashed: true })}</g></g>`
  );
}

/**
 * The site's words: colocation (quote required, the market reference at its scale, else the
 * published range at this load), your own site, or open.
 */
function siteLines(s) {
  if (s.colo === true) {
    const f = s.facility;
    if (f?.coloRate)
      return [
        'COLOCATION: QUOTE REQUIRED',
        `MARKET REFERENCE ${String(f.coloRate).toUpperCase()}`,
        `${f.coloScope ? `${String(f.coloScope).toUpperCase()}, ` : ''}NOT A QUOTE`,
      ];
    if (f?.coloMonthly)
      return [
        'COLOCATION: QUOTE REQUIRED',
        `PUBLISHED ${String(f.coloTier ?? 'rates').toUpperCase()}:`,
        `${String(f.coloMonthly).toUpperCase()}, NOT A QUOTE`,
      ];
    return ['COLOCATION: QUOTE REQUIRED', 'NO PUBLISHED RATE', 'FOR THIS SIZE'];
  }
  if (s.colo === false) return ['ON YOUR OWN SITE:', 'YOUR POWER AND COOLING'];
  return ['ON SITE OR COLOCATION:', 'NOT DECIDED'];
}

/**
 * The power line, whole (wrapped short, never cut): IT power × PUE × price × hours, and the
 * month; `key` the same in one line. The tariff and where it applies are in the strip's caption.
 */
function powerLines(s) {
  const f = s.facility;
  const [, month] = facilityLines(f);
  const lines = f
    ? [`power ${f.power} × PUE ${f.pue}`, `× ${f.rate} × ${f.hours}`, month]
    : ['power, PUE and tariff not known yet', month];
  return {
    lines: lines.flatMap((t) => wrapWords(t.toUpperCase(), 26)),
    key: (f ? [`${lines[0]} ${lines[1]}`, month] : lines).join(' · ').toUpperCase(),
  };
}

/** Whether the drawing calls out the machine's RAM itself (a board with DIMMs, not a server). */
const ramCalledOut = (hw) =>
  hw?.memory === 'dedicated' && hw.ramGb != null && (hw.gpusPerMachine ?? 1) <= 1;

/**
 * The count tag's two lines: servers (every one drawn; the spare included and said), and what
 * each one is. The count is the drawing's: the machines chosen, or the nodes the load needs.
 */
export function rackTag(s, { ram = true } = {}) {
  const r = s.rack;
  // Servers to buy before a system is picked: the shortlist is open, nothing is drawn as the pick.
  if (s.route === 'buy_or_colo' && !s.chosen)
    return ['servers not chosen yet', 'pick a system from the shortlist'];
  const m = s.machine;
  const hw = m?.hw ?? null;
  // Your own servers before a setup is picked: the setups list is open.
  if (s.route === 'own_server' && !hw)
    return ['server count not known yet', 'pick a setup from the list'];
  const n = m?.nodes?.n ?? r.nodes;
  const name = s.route === 'buy_or_colo' ? (s.cand?.title ?? hw?.short) : hw?.short;
  let what;
  if (hw) what = `${machineWords(hw, name, { ram })}${(n ?? 1) > 1 ? ', each' : ''}`;
  else if (s.cand) {
    const gpus = Number(factOf(s.cand, 'gpus')?.value) || null;
    const gb = Number(factOf(s.cand, 'memory')?.value) || null;
    what = `${s.cand.title}: ${gpus ? `${gpus} GPU${gpus === 1 ? '' : 's'}` : 'GPU count not published'}, ${gb ? `${gb1(gb)} GB memory` : 'memory not published'}`;
  } else what = r.perNode && r.server ? `${r.perNode} × ${r.server} each` : r.server;
  return [
    n == null
      ? 'server count not known yet'
      : `${n} ${n === 1 ? 'server' : 'servers'}${r.spare && n > 1 ? ', 1 spare (drawn faded)' : ''}`,
    [what, r.engine].filter(Boolean).join(' · ') || s.routeWord,
  ];
}

/** The facility strip's two lines: power × PUE × price, and the month (partial says so). */
export function facilityLines(f) {
  if (!f) return ['facility: power, PUE and tariff not known yet', 'monthly energy unknown'];
  return [
    `power ${f.power} × PUE ${f.pue} × ${f.rate} · ${f.tariff}`,
    f.unknown
      ? 'monthly energy unknown'
      : `about ${f.main}${f.period} energy${f.partial ? ', more not included' : ''}`,
  ];
}

/** The mains feed at the back edge, the power strip the nodes plug into and its cable to them. */
function powerSvg(s) {
  const out = [`<path class="iso-halo" d="${k.haloOf(FEED, 0, FEED_H, P)}"/>`];
  const fx0 = FEED.x + FEED.w / 2;
  out.push(
    `<g data-accent-for="colo">${S(slab(FEED, 0, FEED_H, 3, 0.4), { tone: 'mid', crease: 'lo' })}</g>`,
  );
  out.push(
    `<g transform="${frontPlane(FEED.y + FEED.d)}">${L(rectPath(FEED.x + 5, -(FEED_H - 4), FEED.w - 10, 6, 1), { tone: 'lo' })}</g>`,
  );
  out.push(
    cableOnBench([
      [fx0, FEED.y + FEED.d],
      [fx0, PDU.y],
    ]),
  );
  out.push(`<path class="iso-halo" d="${k.haloOf(PDU, 0, PDU_H, P)}"/>`);
  out.push(
    `<g data-accent-for="facility">${S(slab(PDU, 0, PDU_H, 3, 0.5), { tone: 'mid', crease: 'lo' })}</g>`,
  );
  const sockets = [];
  for (let x = PDU.x + 8; x + 7 < PDU.x + PDU.w - 12; x += 11)
    sockets.push(k.planOutline({ x, y: PDU.y + 2, w: 7, d: PDU.d - 4, r: 1 }, PDU_H, P, 2));
  out.push(L(sockets.join(''), { tone: 'lo' }));
  out.push(
    D([at([PDU.x + PDU.w - 6, PDU.y + PDU.d / 2, PDU_H])], { size: 0.6, tone: 'hi', pulse: true }),
  );
  // The nodes' power cable: from the strip's left end into the machines' zone.
  const y = PDU.y + PDU.d / 2;
  out.push(
    cableOnBench([
      [PDU.x, y],
      [ZONE.x + ZONE.w - 4, y],
    ]),
  );
  out.push(shell({ x: PDU.x - 5, y: y - 2.5, w: 5, d: 5, r: 0.8 }, 4));
  const power = powerLines(s);
  out.push(
    callout(at([PDU.x + PDU.w / 2, PDU.y + PDU.d / 2, PDU_H]), power.lines, { key: power.key }),
  );
  return out.join('');
}

/**
 * The colocation rack: a cage of four posts and top rails around the machines, mesh on its back
 * and side. `front`: the near posts and rails (painted over the machines), else the far ones.
 */
function cageSvg(s, front) {
  const g = { ...ZONE, x: ZONE.x - 3, y: ZONE.y - 3, w: ZONE.w + 6, d: ZONE.d + 6 };
  const [x0, y0, x1, y1] = [g.x, g.y, g.x + g.w, g.y + g.d];
  const post = ([x, y]) =>
    S(slab({ x: x - 1.4, y: y - 1.4, w: 2.8, d: 2.8, r: 0.4 }, 0, CAGE_H, 2), { tone: 'mid' });
  const rails = (pairs) =>
    L(pairs.map(([a, b]) => k.lineOnTop(a, b, CAGE_H, P)).join(''), { tone: 'lo' });
  const out = [];
  if (!front) {
    const mesh = [];
    for (let x = x0 + 8; x < x1 - 4; x += 8) mesh.push(`M${fx(x)} ${fx(-2)}V${fx(-(CAGE_H - 2))}`);
    out.push(`<g transform="${frontPlane(y0)}">${L(mesh.join(''), { tone: 'faint' })}</g>`);
    const side = [];
    for (let y = y0 + 8; y < y1 - 4; y += 8) side.push(`M${fx(-y)} ${fx(-2)}V${fx(-(CAGE_H - 2))}`);
    out.push(`<g transform="${sidePlane(x0)}">${L(side.join(''), { tone: 'faint' })}</g>`);
    out.push(post([x0, y0]), post([x1, y0]));
    out.push(
      rails([
        [
          [x0, y0],
          [x1, y0],
        ],
        [
          [x0, y0],
          [x0, y1],
        ],
      ]),
    );
  } else {
    out.push(post([x0, y1]), post([x1, y1]));
    out.push(
      rails([
        [
          [x0, y1],
          [x1, y1],
        ],
        [
          [x1, y0],
          [x1, y1],
        ],
      ]),
    );
    // Called out from the near left post's top, left of the servers' and the power's tags.
    out.push(callout(at([x0, y1, CAGE_H]), siteLines(s), { key: siteLines(s).join(' · ') }));
  }
  return `<g data-accent-for="colo">${out.join('')}</g>`;
}

/**
 * The parts a server scene adds to the own route's figure: the facility (feed, power strip,
 * callouts with the power line and the site), the cage in colocation, a system known by name only
 * drawn as an outline, and the tag saying how many servers and what each one is.
 */
function siteParts(s) {
  const parts = [];
  const add = (key, order, svg) => parts.push({ key, order, svg });
  if (s.colo === true) {
    add('cage:back', 7, cageSvg(s, false));
    add('cage:front', 26, cageSvg(s, true));
  }
  add('power', 8, powerSvg(s));
  if (s.chosen && !s.machine?.hw) add(`ghost:${s.cand.key}`, 10, ghostMachine());
  // Nothing picked yet: the rack waits empty, dashed.
  else if (!s.machine?.hw) add('ghost:rack', 10, ghostRack());
  // The tag also says where they stand, unless the cage's own callout does.
  const tag = rackTag(s, { ram: !ramCalledOut(s.machine?.hw) });
  const site = s.colo === true ? [] : siteLines(s);
  add(
    `racktag:${tag.join('|')}`,
    27,
    callout(
      at([ZONE.x + ZONE.w / 2, ZONE.y + ZONE.d, 0]),
      [...tag, ...site].flatMap((t) => wrapWords(String(t).toUpperCase(), 30)),
      { key: [...tag, ...(site.length ? [site.join(' ')] : [])].join(' · ').toUpperCase() },
    ),
  );
  return parts;
}

// Steps of the own route that servers to buy do not have: the system stands for the machine.
const NOT_ON_COLO = new Set(['ram', 'count', 'engine', 'usage', 'purpose']);

/**
 * Hit regions of a server scene: the own route's (servers to buy: the machine stands for the
 * system, and their steps only), the power strip (the tariff) and the mains feed (the way).
 */
function serverBays(own, s) {
  const colo = s.route === 'buy_or_colo';
  const slot = s.cand?.action ? /^set:([^:]+):/.exec(s.cand.action)?.[1] : null;
  const bays = [];
  const routeBay = (id, slots, shape, empty) => ({
    id,
    slots,
    d: shape.d,
    top: shape.top,
    unit: null,
    dep: null,
    always: true,
    empty,
    route: id,
  });
  for (const b of own) {
    if (colo && b.id === 'hw') bays.push(routeBay('racks', [slot ?? 'system'], b, !s.chosen));
    else if (colo && NOT_ON_COLO.has(b.id)) continue;
    else
      bays.push(
        colo && b.id === 'dock' ? { ...b, slots: b.slots.filter((x) => x !== 'recipe') } : b,
      );
  }
  bays.push(routeBay('facility', ['tariff'], bayShape(PDU, 0, PDU_H), !s.facility));
  bays.push(routeBay('colo', ['route'], bayShape(FEED, 0, FEED_H), s.colo == null));
  return bays;
}

/**
 * A plate lying on the bench with engraved lines (upper case, cut to fit). `read`: the words a
 * scene is about, also set as a callout (whole, wrapped at `wrap`) where the figure is large.
 */
function platePart(plan, lines, { size = 5.6, accent = '', read = false, wrap = 34 } = {}) {
  const per = Math.max(8, Math.floor((plan.w - 8) / (size * 0.62)));
  const out = [S(slab(plan, 0, 0.9, 3, 0.3), { tone: 'lo', crease: 'none' })];
  out.push(L(k.planOutline(k.insetPlan(plan, 1.6), 0.9, P, 2), { tone: 'faint' }));
  if (read && calloutsOn())
    out.push(
      callout(
        at([plan.x + plan.w / 2, plan.y + plan.d / 2, 0.9]),
        lines.flatMap((t) => wrapWords(String(t).toUpperCase(), wrap)),
        { key: lines.join(' · ').toUpperCase() },
      ),
    );
  else
    lines.forEach((t, i) =>
      out.push(
        faceText(
          `${topPlane(0.9)} translate(${plan.x + 5} ${plan.y + 8 + i * (size + 2)})`,
          wrapWords(String(t).toUpperCase(), per, 1)[0] ?? '',
          { size, tone: i === 0 ? 'hi' : 'mid' },
        ),
      ),
    );
  return accent ? `<g data-accent-for="${accent}">${out.join('')}</g>` : out.join('');
}

// The hybrid scene: two legs at the back (scaled), your device in front, a line to each leg.
const LEG_AT = [
  [-104, -48],
  [104, -48],
];
/** Legs are drawn smaller: a datacenter block more so than a machine. */
const LEG_SCALE = { local: 0.62, cloud: 0.62 };
/** Machines a leg you run draws side by side at most. */
const LEG_MACHINES = 4;
const HYB_DEVICE_AT = [0, 46];
const HYB_DEVICE_SCALE = 0.72;
const devicePlan = (form) => {
  const x0 = DEVICE_AT[form];
  return form === 'phone'
    ? { x: x0, y: -44, w: 34, d: 64, r: 5 }
    : form === 'laptop'
      ? { x: x0, y: -44, w: 88, d: 62, r: 3 }
      : { x: x0 - 6, y: -70, w: 92, d: 62, r: 3 };
};
const centreOf = (plan) => [plan.x + plan.w / 2, plan.y + plan.d / 2];
/** The projection that draws a sub-scene centred on `centre` at bench point `target`, scaled. */
const placed = (frame, centre, target, s) =>
  unitProjection(frame, s, [target[0] - s * centre[0], target[1] - s * centre[1]]);

function legBay(leg, i, shape) {
  const slot = leg.cand?.action ? /^set:([^:]+):/.exec(leg.cand.action)?.[1] : null;
  return {
    id: `leg${i}`,
    slots: [slot ?? 'legs'],
    d: shape.d,
    top: shape.top,
    unit: null,
    dep: null,
    always: true,
    empty: !leg.cand,
    route: `leg${i}`,
  };
}

/**
 * One leg's data-flow line on the bench: dashed and moving (still under reduced motion), over a
 * band as wide as the leg's share of the work (no band while the share is not stated).
 */
function hybridFlow(from, to, pct) {
  const d = k.lineOnTop(from, to, 0.4, P);
  let band = '';
  if (pct != null) {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    const half = (1.2 + 14 * pct) / 2;
    const [nx, ny] = [(-(to[1] - from[1]) / len) * half, ((to[0] - from[0]) / len) * half];
    const ring = [
      [from[0] + nx, from[1] + ny],
      [to[0] + nx, to[1] + ny],
      [to[0] - nx, to[1] - ny],
      [from[0] - nx, from[1] - ny],
    ];
    const outline = k.onTop(ring, 0.2, P, true);
    band = `<path class="bench-share" d="${outline}"/>${L(outline, { tone: 'lo' })}`;
  }
  return (
    `<g data-accent-for="route">${band}</g>` +
    `<g class="bench-flow">${L(d, { tone: 'hi', className: 'bench-flow-line' })}</g>` +
    D([at([...from, 0.4]), at([...to, 0.4])], { size: 1.1, tone: 'hi' })
  );
}

/** The words of a leg's label: its data and share, where it goes, and what that is. */
function legLines(leg) {
  const hw = leg.machine?.hw ?? null;
  const to = leg.blocked
    ? `not allowed: ${leg.routeWord}`
    : `to ${leg.cand?.title ?? (hw ? leg.routeWord : `${leg.routeWord} (${leg.unconfirmed ? 'not confirmed' : 'not chosen'})`)}`;
  const what = leg.blocked ? null : hw ? machineWords(hw) : leg.rates ? leg.rates.join(' ') : null;
  return [`${leg.data} · ${leg.share}`, to, ...(what ? [what] : [])];
}

/**
 * A leg you run: its machines side by side (as the own route draws them), every node in racks or
 * rows when there are more than LEG_MACHINES (or servers to buy), or the board's place dashed
 * while no machine is chosen. Returns the svg and the leg's floor plan on the bench.
 */
function localLeg(leg, frame, to, grow) {
  const m = leg.machine;
  const hw = m?.hw ?? null;
  const total = m?.nodes?.n ?? 1;
  const compact = Boolean(hw) && (m.nodes?.compact || total > LEG_MACHINES);
  const n = hw && !compact ? total : 1;
  const gap = 12;
  const span = n * ZONE.w + (n - 1) * gap;
  const s = Math.min(LEG_SCALE.local * grow, 0.7, 196 / span);
  const out = [];
  // The leg's label says what the machine is: its drawing calls nothing out of its own.
  const said = CALLOUTS.length;
  for (let j = 0; j < n; j++) {
    const dx = (j - (n - 1) / 2) * (ZONE.w + gap) * s;
    P = placed(frame, centreOf(ZONE), [to[0] + dx, to[1]], s);
    out.push(
      compact
        ? nodesSvg(m.nodes, ZONE)
        : hw
          ? `<g data-node="${j}">${machineBody(m, { headers: false, unit: j })}</g>`
          : `<g class="bench-ghost">${L(k.planOutline(ZONE, 0, P, 4), { tone: 'lo', dashed: true })}</g>`,
    );
  }
  P = frame;
  CALLOUTS.length = said;
  const plan = {
    x: to[0] - (span * s) / 2,
    y: to[1] - (ZONE.d * s) / 2,
    w: span * s,
    d: ZONE.d * s,
    r: 3,
  };
  return {
    svg: out.join(''),
    plan,
    h: hw ? (compact ? nodePlaces(m.nodes, ZONE).top : 50) * s : 0,
  };
}

/** A leg sent out: its endpoint (an API or a provider), its app's datacenter or the rented server. */
function cloudLeg(c, leg, frame, to, grow) {
  const sub = leg.route ? sceneOf({ ...c, route: leg.route, candidate: leg.cand, legs: [] }) : null;
  const s = LEG_SCALE.cloud * grow;
  let svg;
  let shape;
  if (sub?.rental) {
    P = placed(frame, centreOf(SERVER), to, s);
    svg = rentedServer(c, sub);
    shape = bayShape(SERVER, 0, 30);
  } else {
    P = placed(frame, centreOf(DC), to, s);
    svg = sub && sub.route !== 'assistant_app' ? endpointSvg(sub) : datacenter(sub ?? leg);
    shape = bayShape(DC, 0, 39);
  }
  P = frame;
  return { svg, shape };
}

function* hybridBench(c, s, frame) {
  setDepth(0);
  P = frame;
  cellHulls = [];
  stations = [];
  KINDS = FILL_KINDS;
  const parts = [];
  const add = (key, order, svg) => parts.push({ key, order, svg });
  add('bench', 0, bench(c, [s.legs.length > 0, s.chosen, c.values?.device != null]));
  const bays = [];
  const dPlan = devicePlan(s.form);
  // Each leg's flow leaves your device from the side facing it, so the device never hides it.
  const side = (dPlan.w * HYB_DEVICE_SCALE) / 2 + 3;
  // A data-flow line from your device to each leg, labelled with its data and share.
  for (const [i, leg] of s.legs.slice(0, 2).entries()) {
    const to = LEG_AT[i];
    const end = [to[0] * 0.8, to[1] + 30];
    // A blocked leg is not a flow: the boundary forbids it, so nothing is drawn to it.
    const from = [HYB_DEVICE_AT[0] + (i ? side : -side), HYB_DEVICE_AT[1]];
    if (!leg.blocked) add(`hflow:${leg.key}`, 5, hybridFlow(from, end, leg.pct));
    const mid = [(from[0] + end[0]) / 2, (from[1] + end[1]) / 2];
    const lines = legLines(leg);
    const plan = {
      x: i === 0 ? mid[0] - 104 : mid[0] + 4,
      y: mid[1] - 6,
      w: 100,
      d: lines.length > 2 ? 26 : 19,
      r: 1.4,
    };
    add(
      `hlabel:${leg.key}:${lines.join('|')}`,
      6,
      platePart(plan, lines, { size: 5, accent: 'route', read: true, wrap: 40 }),
    );
    // The leg's own drawing at the back, drawn larger the larger its share of the work (a share
    // not stated keeps the usual size); a wide one never reaches past the bench.
    const grow = leg.pct == null ? 1 : 0.7 + 0.6 * leg.pct;
    if (leg.local) {
      const l = localLeg(leg, frame, to, grow);
      bays.push(legBay(leg, i, bayShape(l.plan, 0, l.h)));
      add(`leg:${leg.key}:machine:${leg.machine?.hw?.id ?? '-'}`, 10 + i * 0.01, l.svg);
    } else {
      const l = cloudLeg(c, leg, frame, to, grow);
      bays.push(legBay(leg, i, l.shape));
      add(`leg:${leg.key}:cloud:${leg.route}:${leg.cand?.key ?? '-'}`, 10 + i * 0.01, l.svg);
    }
    yield;
  }
  // No line between the legs: nothing falls back from one to the other.
  if (s.legs.length > 1)
    add(
      'nofallback',
      7,
      calloutsOn()
        ? callout(at([0, -41.5, 0.2]), ['NO FALLBACK BETWEEN LEGS'])
        : faceText(`${topPlane(0.2)} translate(-34 -40)`, 'NO FALLBACK BETWEEN LEGS', {
            size: 4.4,
            tone: 'mid',
          }),
    );
  P = placed(frame, centreOf(dPlan), HYB_DEVICE_AT, HYB_DEVICE_SCALE);
  add(`device:${s.form}`, 20, deviceSvg(s.form));
  const dev = bayShape(dPlan, 0, s.form === 'phone' ? 4 : 50);
  P = frame;
  bays.push({
    id: 'device',
    slots: ['device'],
    d: dev.d,
    top: dev.top,
    unit: null,
    dep: null,
    always: true,
    empty: !s.deviceKnown,
    route: 'device',
  });
  if (CALLOUTS.length && calloutsDrawn()) add('callouts', 99, calloutsSvg());
  parts.sort((a, b) => a.order - b.order);
  return { parts, shuttles: [], bays, extra: 0 };
}

function describeRack(s) {
  const [count, what] = rackTag(s);
  const f = s.facility;
  const m = s.machine;
  const where =
    s.colo === true
      ? `in a colocation rack, drawn as a cage around them (quote required${f?.coloRef ? `; ${f.coloRef}` : ''})`
      : s.colo === false
        ? 'on your own site'
        : 'on site or in colocation, not decided yet';
  const nd = m?.nodes;
  const drawn = m?.hw
    ? nd?.compact
      ? ` ${nd.n > 1 ? `All ${nd.n} are` : 'It is'} drawn as ${nd.rack ? (nd.n > 1 ? `rack servers stacked in ${nd.n > CAB_NODES ? 'cabinets' : 'a cabinet'}` : 'a rack server in a cabinet') : nd.n > 1 ? 'boxes in rows on the bench' : 'a box on the bench'}${nd.spare ? ', the spare faded' : ''}.`
      : ` ${(m.hw.machines ?? 1) > 1 ? 'Each is' : 'It is'} drawn as the machine itself, with its GPUs and memory cells${nd?.spare ? ', the spare faded' : ''}.`
    : s.chosen
      ? ' The system is drawn as an outline: what it holds is not published.'
      : ' No machine is chosen yet: an empty rack stands dashed.';
  const model = m?.model
    ? ` ${m.model.name} stands on the dock${m.hw ? ' beside them' : ''}${m.chosen?.fits ? `, its ${m.chosen.key} version loaded` : ''}.`
    : '';
  return (
    `Your setup: ${count} ${where}; ${what}.${drawn}${model}` +
    (f
      ? ` A power strip at the back feeds them: ${f.formula}, ${f.tariff}; ${f.main}${f.period}${f.partial ? ' known so far' : ''}.`
      : ' A power strip at the back feeds them; facility power, PUE and tariff not known yet.')
  );
}

function describeHybrid(s) {
  if (!s.legs.length) return 'Your setup: split across two ways, legs not set yet.';
  const legs = s.legs.map((l) =>
    l.blocked
      ? `${l.share} of the work, ${l.data}, cannot go to ${l.routeWord}: ${l.blocked}`
      : l.unconfirmed
        ? `${l.share} of the work, ${l.data}, has no confirmed ${l.routeWord} yet`
        : `${l.share} of the work, ${l.data}, goes to ${l.cand?.title ?? (l.machine?.hw ? l.routeWord : `${l.routeWord} (not chosen yet)`)}${l.machine?.hw ? ` (${machineWords(l.machine.hw)})` : ''}`,
  );
  const stop = s.blockedReason ? ` ${s.blockedReason}.` : '';
  const sized = s.legs.some((l) => l.pct != null)
    ? ' Each leg is drawn larger, and its flow band wider, the larger its share.'
    : '';
  return `Your setup: from ${s.deviceWord}, ${legs.join('; ')}.${stop}${sized} No fallback between the legs: if one is down its work waits.`;
}

// ---------- the figure ----------
export const STEPS = ['family', 'model', 'hw', 'ram', 'recipe', 'engine', 'ctx', 'usage'];

/**
 * Parts of the bench for a context, fitted into `region` of the frame and seen from `azimuth`,
 * painted in `order`. Keys change only when what the part stands for changes, so a part keeps its
 * node (and morphs) while its numbers change.
 */
export function buildBench(c, opts) {
  const steps = benchSteps(c, opts);
  let step;
  while (!(step = steps.next()).done);
  return step.value;
}

// The module's drawing state (the projection, the depth, the callouts, the cells drawn so far).
const drawingState = () => ({
  BENCH,
  ZONE,
  STRIP_Y,
  PURPOSE_PLATE,
  P,
  cellHulls,
  stations,
  PX,
  REGION,
  CALLOUTS,
  KINDS,
  MB,
});
function setDrawingState(s) {
  ({
    BENCH,
    ZONE,
    STRIP_Y,
    PURPOSE_PLATE,
    P,
    cellHulls,
    stations,
    PX,
    REGION,
    CALLOUTS,
    KINDS,
    MB,
  } = s);
}

/**
 * buildBench a part at a time, for drawing between other work: each `next()` draws the next part
 * (or the bays last) and the last one returns what buildBench does. Each part is drawn in its own
 * build's state, so a figure drawn meanwhile (a comparison's, a data sheet's) does not mix in;
 * once done the state is this build's, as after buildBench (calloutKeys reads it).
 */
export function* buildBenchInSlices(c, opts) {
  const steps = benchSteps(c, opts);
  let own = null;
  for (;;) {
    if (own) setDrawingState(own);
    const step = steps.next();
    if (step.done) return step.value;
    own = drawingState();
    yield;
  }
}

function* benchSteps(
  c,
  { purposeLabel = '', region = frameRegion(), azimuth = AZIMUTH, px = 0 } = {},
) {
  PX = px;
  REGION = region;
  CALLOUTS = [];
  const scene = sceneOf(c);
  if (scene && scene.kind !== 'rack')
    return yield* routeBench(c, scene, projectionFor(region, 0, azimuth));
  // Servers you run: the own route's figure of their machine, with the facility around it.
  if (scene) c = scene.machine;
  const lay = layoutOf(c);
  const fit = lay.extra + (!scene ? 0 : scene.colo === true ? COLO_FIT : SITE_FIT);
  setDepth(lay.extra);
  const frame = projectionFor(region, fit, azimuth);
  P = frame;
  cellHulls = [];
  stations = [];
  const mix = mixOf(c);
  KINDS = mix ? mixKinds(mix.length) : FILL_KINDS;
  const v = c.values;
  const hw = c.hw;
  const decided = STEPS.map((s) => v[s] != null && v[s] !== false);
  const parts = [];
  const add = (key, order, svg) => parts.push({ key, order, svg });
  add('bench', 0, bench(c, decided));
  // A phone or tablet: the bus and the engine's cable plug into its port.
  const phone = hw?.drawing === 'phone' ? phoneOf(hw) : null;
  add(`purpose:${v.purpose ?? '-'}`, 1, purposePlate(c, purposeLabel));
  yield;
  if (hw) {
    const server = (hw.gpusPerMachine ?? 1) > 1;
    // One machine is node 0; several are each marked (the count drawn is the count chosen).
    const one = (svg) => `<g data-node="0">${svg}</g>`;
    if (lay.compact) {
      // Every node, in racks or rows (nodesSvg): servers to buy, or too many to draw one by one.
      add(
        `nodes:${hw.id}:${c.nodes.n}:${c.nodes.rack ? 'rack' : 'row'}:${c.nodes.spare ? 1 : 0}`,
        10,
        nodesSvg(c.nodes),
      );
    } else if (lay.units) {
      // Identical machines, each a smaller copy holding the whole model, back to front.
      add(`lan:${lay.units.length}`, 9, lanCables(lay.units));
      const order = [...lay.units].sort((a, b) => depth2(a.centre) - depth2(b.centre));
      for (const [rank, u] of order.entries()) {
        P = unitProjection(frame, u.s, u.t);
        const opts = { headers: false, unit: u.i };
        const body = machineBody(c, opts);
        P = frame;
        // A spare node: faded, held back until one of the others is down.
        const spare = u.i === hw.spare;
        add(
          `unit:${hw.id}:${u.i}${spare ? ':spare' : ''}`,
          10 + rank * 0.01,
          `<g data-node="${u.i}" ${spare ? 'class="bench-spare-unit" data-accent-for="spare"' : 'data-accent-for="count"'}>${body}</g>`,
        );
        yield;
      }
      add('switch', 11, switchBox(lay.units.length));
    } else if (phone) add(`board:${hw.id}`, 10, one(phoneBody(c)));
    else if (hw.memory === 'unified') add(`board:${hw.id}`, 10, one(unifiedBoard(c)));
    else if (server) add(`board:${hw.id}`, 10, one(serverUnit(c)));
    else {
      add(`board:${hw.id}`, 10, one(motherboard(c)));
      yield;
      if (hw.ramGb != null) add(`ram:${hw.ramGb}`, 15, dimms(c));
      for (let i = 0; i < lay.cards; i++) {
        yield;
        add(`gpu:${hw.id}:${i}`, 20 + i * 0.01, gpuCard(c, i, lay.cards));
      }
    }
    yield;
  }
  // A phone or tablet runs its app itself: the app is named on its screen (phoneBody), never an
  // engine box, a cable to it or a desktop monitor beside it.
  if (c.engine && !phone) {
    if (hw) add(`cable:${c.engine.id}:${hw.id}`, 12, engineCables());
    add(`engine:${c.engine.id}`, 40, engineBox(c));
    if (v.usage) add(`ocable:${v.usage}`, 41, outputCable());
  }
  if (v.usage && !phone) add(`out:${v.usage}`, 45, output(c));
  yield;
  const ch = c.chosen;
  // Each loaded model's token shuttle: where its slots are, its track, its pace, how many cars.
  const shuttles = [];
  if (mix) {
    // Several models: each loaded one at its own station on the dock, back to front; models
    // swapped out wait in the parking area behind it.
    const resident = mix.filter((d) => d.resident !== false);
    const parked = mix.filter((d) => d.resident === false);
    add('dock', 30, dockBase());
    if (resident.length) add('bus', 29, bus(phone));
    const places = stationsOf(resident.length);
    const placed = resident
      .map((d, i) => ({ d, st: places[i] }))
      .sort((a, b) => depth2(a.st.centre) - depth2(b.st.centre));
    for (const [rank, { d, st }] of placed.entries()) {
      const o = 30.1 + rank * 0.5;
      P = stationProjection(frame, st);
      // A member still being chosen (no model yet) gets an empty station: track and holder.
      const chosen = d.model && d.chosen ? { ...d.chosen, fits: true } : null;
      const g = d.model ? plateGeometry(d.model, chosen ? chosen.bits : 8) : null;
      stations.push({ dep: d.key, proj: P, top: g ? PLATES_Z + g.h + 2.2 : PLATES_Z + 10 });
      add(`station:${d.key}`, o, station());
      add(`shuttle:${d.key}:back`, o + 0.1, '');
      if (d.model)
        add(
          `plates:${d.key}:${d.model.id}:${chosen?.key ?? '-'}:${chosen ? 'docked' : 'ghost'}`,
          o + 0.2,
          plates({ model: d.model, chosen }),
        );
      add(`posts:${d.key}`, o + 0.3, holderPosts());
      add(`shuttle:${d.key}:front`, o + 0.4, '');
      // Only a loaded model runs: its speed and streams come from the load model.
      if (chosen && d.resident === true && d.result)
        shuttles.push({
          key: d.key,
          back: `shuttle:${d.key}:back`,
          front: `shuttle:${d.key}:front`,
          plates: `plates:${d.key}:`,
          svg: shuttleSvg(),
          lap: lapSeconds(d.result?.perStreamTps?.p50),
          cars: carsFor(d.result?.streams?.perMachine?.p95),
          ...shuttleTrack(g),
        });
      P = frame;
      yield;
    }
    if (parked.length) add(`park:${parked.map((d) => d.key).join('+')}`, 28, parking(parked));
    const over = overflowOf(c);
    if (over) add('overflow', 46, over.svg);
  } else if (v.family || c.model) {
    add('holder', 30, holder());
    add('shuttle:back', 31, '');
    if (c.model) {
      const state = !ch ? 'ghost' : ch.fits ? 'docked' : 'out';
      add(`plates:${c.model.id}:${ch?.key ?? '-'}:${state}`, 32, plates(c));
      if (state === 'docked') {
        add('bus', 29, bus(phone));
        const g = plateGeometry(c.model, ch.bits);
        shuttles.push({
          key: 'main',
          back: 'shuttle:back',
          front: 'shuttle:front',
          plates: 'plates:',
          svg: shuttleSvg(),
          lap: lapSeconds(ch.tps),
          cars: 1,
          ...shuttleTrack(g),
        });
      }
    }
    add('posts', 33, holderPosts());
    add('shuttle:front', 34, '');
  }
  yield;
  if (scene) {
    for (const p of siteParts(scene)) add(p.key, p.order, p.svg);
    yield;
  }
  if (CALLOUTS.length && calloutsDrawn()) add('callouts', 99, calloutsSvg());
  parts.sort((a, b) => a.order - b.order);
  return {
    parts,
    shuttles,
    bays: scene ? serverBays(baysOf(c), scene) : baysOf(c),
    extra: fit,
  };
}

/** Convex hull of screen points (monotone chain), as a closed path. */
function hullPath(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => {
    const out = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    return out.slice(0, -1);
  };
  const hull = [...half(p), ...half([...p].reverse())];
  return { d: k.pathOf(hull, true), top: hull.reduce((a, q) => (q[1] < a[1] ? q : a), hull[0]) };
}

/** The screen outline of a bay: its floor plan raised to `h` (a flat border when empty). */
function bayShape(plan, z0, z1) {
  const ring = k.roundedPlan(plan, 4);
  const pts = ring.flatMap(([x, y]) => [at([x, y, z0]), ...(z1 > z0 ? [at([x, y, z1])] : [])]);
  return hullPath(pts);
}

/**
 * Hit regions of the bench, one per bay, lowest first (a later bay sits over an earlier one): its
 * outline (the floor border when empty, the outside of what stands in it when filled), the slots
 * it can stand for, and the point its caption hangs from.
 */
function baysOf(c) {
  const v = c.values;
  const hw = c.hw;
  const bays = [];
  const add = (id, slots, shape, unit = null, dep = null) =>
    bays.push({ id, slots, d: shape.d, top: shape.top, unit, dep });
  if (!hw) add('hw', ['hw'], bayShape(BENCH, 0, 0));
  else {
    const tall = c.nodes?.compact
      ? nodePlaces(c.nodes, ZONE).top
      : hw.drawing === 'phone'
        ? phoneOf(hw).s.t + 4
        : hw.memory === 'unified'
          ? 24
          : (hw.gpusPerMachine ?? 1) > 1
            ? 34
            : 50;
    // A phone or tablet also stands for its app (and how it is used): they are drawn on it.
    add('hw', hw.drawing === 'phone' ? ['engine', 'usage', 'hw'] : ['hw'], bayShape(ZONE, 0, tall));
  }
  if (hw?.memory === 'dedicated' && hw.ramConfigurable)
    add(
      'ram',
      ['ram'],
      bayShape({ x: DIMM_X - 4, y: -86, w: DIMM_W + 8, d: 36, r: 2 }, 0, hw.ramGb != null ? 36 : 8),
    );
  // The memory cells: one bay per card or machine when there are several (its own share).
  const byUnit = new Map();
  for (const h of cellHulls) byUnit.set(h.unit, [...(byUnit.get(h.unit) ?? []), ...h.pts]);
  for (const [unit, pts] of byUnit)
    add(`ctx:${unit}`, ['ctx'], hullPath(pts), byUnit.size > 1 ? unit : null);
  // How many: the next PCIe slot in front of the last card, or a pad beside the machines. It is
  // offered whenever the machine can have more than one (the count step is optional otherwise).
  if (hw && hw.countMax > 1) {
    const gpus = hw.countUnit === 'gpu';
    const n = gpus ? hw.gpus : (hw.machines ?? 1);
    const more = n < hw.countMax;
    let plan;
    let z = 0;
    if (gpus) {
      const slotY = PCIE.y + SLOT_PITCH * n;
      plan = { x: PCIE.x - 2, y: slotY - 16, w: 118, d: 22, r: 3 };
      if (slotY + 5 <= MB.y + MB.d) z = MB_TOP;
    } else plan = COUNT_PAD;
    const shape = bayShape(plan, z, z);
    const cx = plan.x + plan.w / 2;
    const cy = plan.y + plan.d / 2;
    const mark = more
      ? k.lineOnTop([cx - 4, cy], [cx + 4, cy], z, P) +
        k.lineOnTop([cx, cy - 4], [cx, cy + 4], z, P)
      : '';
    const word = gpus ? 'GPU' : hw.word;
    bays.push({
      id: 'count',
      slots: ['count'],
      d: shape.d,
      top: shape.top,
      unit: null,
      always: true,
      empty: more,
      mark,
      label: n > 1 ? `Units: ${n}, change` : `Add another ${word}`,
    });
  }
  const mix = mixOf(c);
  if (mix) {
    // Several models: the dock is the family; each station and each parked model is its model.
    add('dock', ['family'], bayShape(DOCK, 0, DOCK_H));
    const plan = { x: STATION_C[0] - 50, y: STATION_C[1] - 44, w: 100, d: 88, r: 6 };
    const frame = P;
    for (const st of stations) {
      P = st.proj;
      add(`dock:${st.dep}`, ['model', 'recipe'], bayShape(plan, DOCK_H, st.top), null, st.dep);
    }
    P = frame;
    const parked = mix.filter((d) => d.resident === false);
    const w = PARK.w / Math.max(1, parked.length);
    parked.forEach((d, i) =>
      add(
        `park:${d.key}`,
        ['model'],
        bayShape({ x: PARK.x + i * w + 1, y: PARK.y + 1, w: w - 2, d: PARK.d - 2, r: 2 }, 0, 6),
        null,
        d.key,
      ),
    );
  } else {
    let dockTop = 0;
    if (c.model) {
      const g = plateGeometry(c.model, c.chosen ? c.chosen.bits : 8);
      dockTop = PLATES_Z + g.h + 2.2 + (c.chosen && !c.chosen.fits ? 16 : 0);
    } else if (v.family) dockTop = PLATES_Z + 10;
    add('dock', ['family', 'model', 'recipe'], bayShape(DOCK, 0, dockTop));
  }
  if (hw?.drawing !== 'phone') {
    add('engine', ['engine'], bayShape(ENGINE_ZONE, 0, c.engine ? 20 : 0));
    add('usage', ['usage'], bayShape(OUT_ZONE, 0, v.usage === 'chat' ? 57 : v.usage ? 17 : 0));
  }
  add('purpose', ['purpose'], bayShape(PURPOSE_PLATE, 0, 1));
  return bays;
}

/** Lap time of the token shuttle: faster builds run faster laps, on a log scale (estimate). */
export function lapSeconds(tps) {
  if (!(tps > 0)) return 8;
  return Math.max(1.4, Math.min(8, 7.5 - 2.2 * Math.log10(tps)));
}

// ---------- words on the card ----------

/** The count in words: GPUs in one machine, or identical machines each holding a full copy. */
export function countText(hw) {
  if (!hw) return '';
  if (hw.countUnit === 'gpu' && hw.gpus > 1)
    return `${hw.gpus} × ${hw.short} in one ${hw.word}${hw.split ? '' : ' (this engine uses one of them)'}`;
  if ((hw.machines ?? 1) > 1) return `${hw.machines} × ${hw.short}, each a full copy`;
  return '';
}

/** Bottom readout: true numbers only (estimates say so). */
export function readoutOf(c) {
  const ch = c.chosen;
  const hw = c.hw;
  const machines = hw?.machines ?? 1;
  const gpus = hw?.countUnit === 'gpu' ? hw.gpus : 1;
  if (ch) {
    if (!ch.fits) return `needs ${gb1(ch.totalGb)} GB est. · does not fit`;
    const speed = ch.tps ? ` · ~${tok(ch.tps)} tok/s est.` : '';
    if (ch.offloaded)
      return `${gb1(ch.gpuGb)} GB ${gpus > 1 ? `on ${gpus} GPUs` : 'GPU'} + ${gb1(ch.ramGb)} GB RAM${speed}`;
    const used = `${gb1(ch.gpuGb)} / ${gb1(ch.capacityGb)} GB`;
    if (machines > 1) return `${machines} × ${used}${speed} each`;
    if (gpus > 1) return `${used} on ${gpus} GPUs${speed}`;
    return `${used}${speed}`;
  }
  if (hw) {
    let mem = `${gb1(hw.capacityGb)} GB ${hw.memory === 'unified' ? 'unified' : 'VRAM'}`;
    if (machines > 1) mem = `${machines} × ${mem}`;
    else if (gpus > 1) mem += ` on ${gpus} GPUs`;
    return hw.ramGb != null ? `${mem} + ${gb1(hw.ramGb)} GB RAM` : mem;
  }
  if (c.model) return `${c.model.name} · ${c.model.paramsB} B params`;
  if (c.family) return c.family.name;
  return 'nothing decided yet';
}

/**
 * Text alternative for the whole figure. `said`: the decided answers in words, named when no
 * part stands on the bench yet ("Writing & emails"), so it never reads as nothing decided.
 */
export function describeBench(c, open, said = []) {
  const scene = sceneOf(c);
  if (scene) return describeScene(scene);
  const bits = [];
  const hw = c.hw;
  if (hw?.drawing === 'phone')
    // The drawing in words: what it shows and the catalog facts written on it.
    bits.push(
      `${hw.label}, drawn lying screen up with the screen cut away over its top end to show ` +
        `the chip${hw.cpu ? ` (${hw.cpu})` : ''} and its memory ` +
        `(${hw.capacityGb > 0 ? `${gb1(hw.capacityGb)} GB` : 'size not published'})`,
    );
  else if (hw)
    bits.push(
      `${countText(hw) || hw.label}${hw.ramGb != null ? ` with ${gb1(hw.ramGb)} GB system RAM` : ''}`,
    );
  const mix = mixOf(c);
  const ch = c.chosen;
  // A model still being chosen ("Model 2") is an open step, never part of a decided build.
  const pending = [];
  if (mix) {
    // Several models: each with its version, users, speed and memory; then whether they fit.
    for (const d of mix) {
      if (!d.model || !d.chosen || !d.engine) {
        const missing = [!d.model && 'model', !d.chosen && 'version', !d.engine && 'engine']
          .filter(Boolean)
          .join(', ');
        pending.push(`${d.model ? deploymentName(d) : `model ${(d.index ?? 0) + 1}`}: ${missing}`);
        if (!d.model) continue;
      }
      const r = d.result ?? {};
      const m = deploymentMemory(d);
      const parts = [`model ${deploymentName(d)}`];
      if (d.chosen) parts.push(`version ${d.chosen.key}`);
      if (d.engine) parts.push(`on ${d.engine.name}`);
      if (d.users != null) parts.push(`${d.users} ${d.users === 1 ? 'user' : 'users'}`);
      if (d.resident === false)
        parts.push(
          r.swap?.reloadSeconds != null
            ? `swapped out, reloads in about ${gb1(r.swap.reloadSeconds)} s (estimate)`
            : 'swapped out',
        );
      else if (d.ready) {
        // The headline speed (one conversation at its start), then each user's at busy times.
        if (d.startTps != null)
          parts.push(
            `about ${tok(d.startTps)} tokens per second at a conversation's start` +
              (d.tps != null ? `, about ${tok(d.tps)} per user at busy times` : '') +
              ' (estimates)',
          );
        parts.push(
          `${gb1(m.weights + m.overhead + m.reserved + m.busy)} GB of memory at busy moments (estimate)`,
        );
      }
      bits.push(parts.join(', '));
    }
    const mc = c.mix?.machine;
    if (c.mix?.fit === 'no')
      bits.push(`does not fit: ${c.mix.reason ?? 'needs more memory than there is'}`);
    else if (mc?.memoryGb && mc.poolGb)
      bits.push(`${gb1(mc.memoryGb.pq)} of ${gb1(mc.poolGb)} GB in use at busy moments (estimate)`);
  } else {
    if (c.model) bits.push(`model ${c.model.name}`);
    if (ch) {
      bits.push(`version ${ch.key}, ${ch.bits}-bit, ${gb1(ch.gb)} GB file`);
      if (!ch.fits) bits.push(`does not fit: needs about ${gb1(ch.totalGb)} GB`);
      else if (ch.offloaded)
        bits.push(
          `${gb1(ch.gpuGb)} GB on the GPU and ${gb1(ch.ramGb)} GB spilled to system RAM (estimate)`,
        );
      else bits.push(`${gb1(ch.gpuGb)} of ${gb1(ch.capacityGb)} GB used (estimate)`);
      if (ch.fits && ch.kvGb) bits.push(`KV cache ${gb1(ch.kvGb)} GB`);
      if (ch.fits && ch.tps)
        bits.push(`about ${tok(ch.tps)} tokens per second at a conversation's start (estimate)`);
    } else if (c.model) bits.push('version not chosen, so fit is unknown');
  }
  if (c.engine && !mix)
    bits.push(
      hw?.drawing === 'phone'
        ? `app ${c.engine.name}, named on the screen`
        : `engine ${c.engine.name}`,
    );
  if (c.contextLabel && c.values.ctx != null) bits.push(`context ${c.contextLabel}`);
  if (c.values.usage)
    bits.push(c.values.usage === 'chat' ? 'used through a chat app' : 'used through an API');
  const head = bits.length
    ? `Your build: ${bits.join('; ')}.`
    : said.length
      ? `Your build: no parts on the bench yet; decided so far: ${said.join(', ')}.`
      : 'Your build: nothing decided yet, an empty bench.';
  const still = [open.join(', '), pending.join('; ')].filter(Boolean).join('; ');
  return `${head}${still ? ` Still open: ${still}.` : ' Every step is decided.'}`;
}

export { esc };

/**
 * Patterns for the memory cells: KV cache dotted, engine overhead hatched, reserved cross-hatched;
 * with several models, each model's own pattern (the first is solid): hatched, cross-hatched,
 * striped, dotted, ruled.
 */
export const DEFS =
  '<defs>' +
  '<pattern id="bench-kv" width="1.6" height="1.6" patternUnits="userSpaceOnUse"><rect class="bench-pat-bg" width="1.6" height="1.6"/><circle class="bench-pat-kv" cx="0.8" cy="0.8" r="0.42"/></pattern>' +
  '<pattern id="bench-oh" width="1.8" height="1.8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="bench-pat-bg" width="1.8" height="1.8"/><path class="bench-pat-line" d="M0 0.9H1.8"/></pattern>' +
  '<pattern id="bench-os" width="2" height="2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path class="bench-pat-faint" d="M0 1H2M1 0V2"/></pattern>' +
  '<pattern id="bench-m1" width="1.5" height="1.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="bench-pat-bg" width="1.5" height="1.5"/><path class="bench-pat-ink" d="M0 0.75H1.5"/></pattern>' +
  '<pattern id="bench-m2" width="1.8" height="1.8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="bench-pat-bg" width="1.8" height="1.8"/><path class="bench-pat-ink" d="M0 0.9H1.8M0.9 0V1.8"/></pattern>' +
  '<pattern id="bench-m3" width="1.6" height="1.6" patternUnits="userSpaceOnUse"><rect class="bench-pat-bg" width="1.6" height="1.6"/><path class="bench-pat-ink" d="M0 0.8H1.6"/></pattern>' +
  '<pattern id="bench-m4" width="1.5" height="1.5" patternUnits="userSpaceOnUse"><rect class="bench-pat-bg" width="1.5" height="1.5"/><circle class="bench-pat-kv" cx="0.75" cy="0.75" r="0.5"/></pattern>' +
  '<pattern id="bench-m5" width="1.6" height="1.6" patternUnits="userSpaceOnUse"><rect class="bench-pat-bg" width="1.6" height="1.6"/><path class="bench-pat-ink" d="M0.8 0V1.6"/></pattern>' +
  '</defs>';

/** The whole figure as one still SVG (the reduced-motion frame; also used for offline renders). */
export function staticSvg(c, { label = '', accent = '', purposeLabel = '', height = HEIGHT } = {}) {
  const { parts, shuttles } = buildBench(c, { purposeLabel, region: frameRegion(height) });
  const fronts = new Map(shuttles.map((s) => [s.front, s]));
  const body = parts
    .map((p) => {
      if (fronts.has(p.key)) return `<g class="bench-part">${fronts.get(p.key).svg}</g>`;
      return `<g class="bench-part" data-key="${esc(p.key)}">${p.svg}</g>`;
    })
    .join('');
  return `<svg class="iso-svg bench-svg" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${esc(label)}" data-accent="${accent}">${DEFS}${body}</svg>`;
}
