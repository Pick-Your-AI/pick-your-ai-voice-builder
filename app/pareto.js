// The model picker as a Pareto chart (pareto.css), in the style of the LLM Pareto frontier
// (paraplouis.github.io/llm-pareto-frontier): every model's quality (the LMArena text arena
// score, or the Epoch Capabilities Index with its interval) against what it takes to use it:
// - price per million tokens at a token mix (input:output), the cheapest priced offer per model
//   (offers/api.json list prices, offers/endpoints.json serverless endpoints, then models.dev
//   community data for what those don't price, labelled in the card; OpenRouter data is excluded
//   everywhere on rights grounds);
// - the memory of its smallest version that keeps 8 or more bits (or 4), file sizes from the
//   Hugging Face API (catalog.json);
// - once a machine is chosen, its estimated speed there (estimator.js, labelled est.).
// A stepped line joins the models that no cheaper (lighter, faster) model beats on quality. A
// model without a score or without an x value is never drawn at 0: it is listed in a strip under
// the chart, and stays pickable. Picking sends the rail's own click actions (set:family:…, then
// set:model:…), so the voice and the tiles stay the way to decide; the chart only draws and clicks.
//
// buildPareto, frontierOf, gapBelow and blendPrice are pure (pareto.check.mjs); createPareto
// draws them as SVG with keyboard support (arrow keys between points, Enter picks).
//
// The shortlist of an API, a hosted open model or a rented GPU can be drawn the same way
// (buildOfferChart, createOfferChart): each offer's cost at your use (offers data, with its
// basis) against its score for the task (quality.json, with its source). An offer without a
// score or a cost is listed in a strip under the chart, never drawn at 0; a click chooses it.
import { CATALOG, COLLECTIONS } from './providers.js';
import { SNAPSHOT, apiModels, endpointsFor, openModels } from './offers.js';
import { QUALITY_CHECKED, QUALITY_TASKS, qualityFor } from './quality.js';
import { FITS, enginesFor, placeArtifact } from './estimator.js';
import { pageInto, unpage } from './pager.js';
import { basisOf, costSources, costText, offersOf } from './candidate-view.js';
import { dayText } from './offers/sources.js';
import { fmtGb, fmtTps, usd as money } from './units.js';

/** Models shown per reason in the "Not on the chart" strip (the rest: search or the table). */
const STRIP_MAX = 6;

// ---------- data: what is plotted ----------

/** The quality measures on the y axis. */
export const QUALITY = {
  elo: {
    id: 'elo',
    label: 'Arena score',
    long: 'LMArena text arena score (style control on)',
    short: 'Arena',
  },
  eci: {
    id: 'eci',
    label: 'Epoch Capabilities Index',
    long: 'Epoch Capabilities Index (bars: credible interval)',
    short: 'ECI',
  },
};

/** The x axes: `better` says which way is better ("no other model is both cheaper and better"). */
export const AXES = {
  price: {
    id: 'price',
    label: 'Price per 1M tokens',
    phrase: 'price per 1M tokens',
    unit: 'USD per 1M tokens',
    better: 'lower',
    word: 'cheaper',
  },
  memory: {
    id: 'memory',
    label: 'Memory for the weights',
    phrase: 'memory for the weights',
    unit: 'GB',
    better: 'lower',
    word: 'lighter',
  },
  speed: {
    id: 'speed',
    label: 'Est. speed on your machine',
    phrase: 'est. speed',
    unit: 'tokens per second, estimated',
    better: 'higher',
    word: 'faster',
  },
};

/** Token mixes, input:output, as on the reference chart; 3:1 by default. */
export const MIXES = [
  { id: '1:3', in: 1, out: 3 },
  { id: '1:1', in: 1, out: 1 },
  { id: '3:1', in: 3, out: 1 },
  { id: '10:1', in: 10, out: 1 },
];
export const DEFAULT_MIX = '3:1';

/** Routes where the model runs on hardware the person sizes: x is memory (or speed). */
const OWN_ROUTES = new Set(['own_device', 'own_server', 'buy_or_colo', 'rented_gpu']);

/** The x axis a route starts on: memory where the person runs the model, else price. */
export function defaultAxis({ route = null, hw = null } = {}) {
  if (OWN_ROUTES.has(route)) return 'memory';
  return !route && hw ? 'memory' : 'price';
}
/** The x axes on offer: speed only once a machine is chosen. */
export const axesFor = ({ hw = null } = {}) => ['price', 'memory', ...(hw ? ['speed'] : [])];

/**
 * Price per million tokens at a token mix: (in × input rate + out × output rate) / (in + out).
 * null when either rate is unknown: a missing price is never 0.
 */
export function blendPrice(input, output, mix) {
  if (!Number.isFinite(input) || !Number.isFinite(output) || !mix) return null;
  return (mix.in * input + mix.out * output) / (mix.in + mix.out);
}

/**
 * The Pareto frontier of points { id, x, y }: the points no other point beats on both, i.e. with
 * nothing at an equal or better x that scores higher. `better`: 'lower' (price, memory) or
 * 'higher' (speed). Returned from the best x on, so the scores rise along it.
 */
export function frontierOf(points, better = 'lower') {
  const sign = better === 'higher' ? -1 : 1;
  const sorted = [...points]
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .sort((a, b) => sign * (a.x - b.x) || b.y - a.y);
  const out = [];
  let best = -Infinity;
  for (const p of sorted)
    if (p.y > best) {
      out.push(p);
      best = p.y;
    }
  return out;
}

/**
 * How far a point sits below the frontier: the best score reachable at its x or better, minus its
 * own (0 on the frontier), and the frontier point that reaches it.
 */
export function gapBelow(point, frontier, better = 'lower') {
  const within = frontier.filter((f) => (better === 'higher' ? f.x >= point.x : f.x <= point.x));
  if (!within.length) return { gap: 0, to: null };
  const top = within.reduce((a, b) => (b.y > a.y ? b : a));
  return top.y > point.y ? { gap: top.y - point.y, to: top.id } : { gap: 0, to: null };
}

const FAMILIES = CATALOG.families.map((f, index) => ({
  id: f.id,
  name: f.name.replace(/ models$/, ''),
  index,
}));
const FAMILY = new Map(FAMILIES.map((f) => [f.id, f]));
// The catalog's file sizes come from the Hugging Face API, checked on the date its header states.
const SIZES_CHECKED = /checked (\d{4}-\d{2}-\d{2})/.exec(CATALOG.about)?.[1] ?? null;
// Made on first use: the open models need the late data (offers.js, late-data.js).
let openByCatalog = null;
const OPEN_BY_CATALOG = () =>
  (openByCatalog ??= new Map(openModels().map((m) => [m.catalogId, m])));

/** Shapes per family (8 shapes, solid or ringed: 16 families), hollow per API vendor. */
export const SHAPES = [
  'circle',
  'square',
  'diamond',
  'triangle',
  'down',
  'pentagon',
  'hexagon',
  'star',
];

/**
 * Every model the chart can show: one per catalog model (open weights) and one per current API
 * model we price (offers/api.json), each with the click actions that pick it.
 */
export function paretoModels() {
  const open = CATALOG.models.map((m) => {
    const fam = FAMILY.get(m.family);
    return {
      id: m.id,
      kind: 'open',
      name: `${m.l1} ${m.l2}`,
      group: m.family,
      groupName: fam?.name ?? m.family,
      glyph: {
        shape: SHAPES[(fam?.index ?? 0) % SHAPES.length],
        style: (fam?.index ?? 0) < SHAPES.length ? 'solid' : 'ring',
      },
      model: m,
      actions: [`set:family:${m.family}`, `set:model:${m.id}`],
    };
  });
  const api = apiModels();
  const vendors = [...new Set(api.map((a) => a.vendor))].sort();
  return [
    ...open,
    ...api.map((a) => ({
      id: a.id,
      kind: 'api',
      name: a.name,
      group: 'api',
      groupName: `${a.vendor} API`,
      vendor: a.vendor,
      glyph: { shape: SHAPES[vendors.indexOf(a.vendor) % SHAPES.length], style: 'hollow' },
      api: a,
      actions: ['set:route:model_api', `set:apiModel:${a.id}`],
    })),
  ];
}

/** The filter groups: the catalog's families, then the closed API models together. */
export const GROUPS = [
  ...FAMILIES.map((f) => ({
    id: f.id,
    name: f.name,
    glyph: {
      shape: SHAPES[f.index % SHAPES.length],
      style: f.index < SHAPES.length ? 'solid' : 'ring',
    },
  })),
  { id: 'api', name: 'Closed APIs', glyph: { shape: 'circle', style: 'hollow' } },
];

/** A model's score on the y measure, with source and date; null with the reason when missing. */
export function scoreOf(id, quality = 'elo') {
  const q = qualityFor(id);
  const s = quality === 'eci' ? q.eci : q.all.conversation?.independent;
  if (!s || (quality === 'elo' && s.by !== 'lmarena') || !Number.isFinite(s.value))
    return {
      score: null,
      why: `No ${quality === 'eci' ? 'Epoch Capabilities Index score' : 'LMArena text arena score'} in the sources checked on ${q.checked}.`,
      gap: q.gap ?? null,
    };
  return {
    score: {
      value: s.value,
      text: s.text,
      ci: s.ci,
      ciText: s.ciText,
      source: s.sourceName,
      url: s.url,
      licence: s.licence,
      credit: s.credit,
      setting: s.setting,
      votes: s.votes,
      date: s.published ?? s.checked,
      dateWord: s.published ? 'published' : 'checked',
    },
  };
}

/** Price statuses the chart plots: vendor-sourced, and models.dev community data (labelled). */
export const PRICED = new Set(['sourced', 'community']);

/**
 * The model's price per million tokens at the mix: an API model's list price, or the cheapest of
 * the priced serverless offers for an open model. `key` names why it is missing. A community
 * price (models.dev) carries its label in `community`.
 */
export function priceOf(rec, mix) {
  if (rec.kind === 'api') {
    const { input, output } = rec.api;
    const ok = PRICED.has(input?.status) && PRICED.has(output?.status);
    const value = ok ? blendPrice(input.value, output.value, mix) : null;
    if (value == null) return { x: null, key: 'noprice', why: 'No sourced list price.' };
    const community = [input, output].find((f) => f.status === 'community');
    return {
      x: {
        value,
        in: input.value,
        out: output.value,
        offer: `${rec.vendor}'s own API`,
        offers: 1,
        cheapest: false,
        url: input.source,
        checked: input.checked,
        community: community ? community.note : null,
      },
    };
  }
  const om = OPEN_BY_CATALOG().get(rec.id);
  const offers = om
    ? endpointsFor({ openModelId: om.openModelId })
        .filter((e) => PRICED.has(e.price.status))
        .map((e) => ({ e, value: blendPrice(e.price.in, e.price.out, mix) }))
        .filter((o) => o.value != null)
    : [];
  if (!offers.length)
    return om
      ? { x: null, key: 'noprice', why: 'No serverless offer with a sourced price.' }
      : { x: null, key: 'nooffer', why: 'No serverless offer found for these weights.' };
  const best = offers.reduce((a, b) => (b.value < a.value ? b : a));
  const community = best.e.price.status === 'community';
  return {
    x: {
      value: best.value,
      in: best.e.price.in,
      out: best.e.price.out,
      offer: best.e.providerName,
      via: best.e.via.includes('direct')
        ? null
        : best.e.via.includes('hf-router')
          ? 'the Hugging Face router list'
          : null,
      preview: best.e.flags.includes('preview'),
      quantization: best.e.quantization?.value ?? null,
      offers: offers.length,
      communityOffers: offers.filter((o) => o.e.price.status === 'community').length,
      cheapest: true,
      url: best.e.price.source,
      checked: best.e.price.checked,
      community: community ? best.e.price.note : null,
    },
  };
}

/**
 * The version a model is drawn with: its smallest file of `minBits` bits or more (on a chosen
 * machine, one that some engine runs there), with its placement on that machine.
 */
export function versionOf(model, minBits = 8, hw = null, opts = null) {
  const files = model.artifacts
    .filter((a) => a.bits >= minBits && Number.isFinite(a.gb))
    .sort((a, b) => a.gb - b.gb);
  if (!hw) return files[0] ? { artifact: files[0], placement: null } : null;
  for (const artifact of files) {
    const placement = placeArtifact(model, artifact, hw, opts);
    if (enginesFor(hw, artifact, placement).length) return { artifact, placement };
  }
  return null;
}

function memoryOf(rec, bits, hw, opts) {
  const v = versionOf(rec.model, bits, hw, opts);
  if (!v)
    return hw
      ? { x: null, key: 'noversion', why: `No version of ${bits} bits or more that runs on it.` }
      : { x: null, key: 'noversion', why: `No version of ${bits} bits or more published.` };
  const a = v.artifact;
  return {
    x: {
      value: a.gb,
      version: a.q,
      bits: a.bits,
      format: a.format ?? 'gguf',
      totalGb: v.placement && FITS.has(v.placement.fit) ? v.placement.totalGb : null,
      url: `https://huggingface.co/${a.repo}`,
      source: 'file size from the Hugging Face API',
      checked: SIZES_CHECKED,
    },
  };
}

function speedOf(rec, bits, hw, opts) {
  const v = versionOf(rec.model, bits, hw, opts);
  if (!v)
    return { x: null, key: 'noversion', why: `No version of ${bits} bits or more runs on it.` };
  const p = v.placement;
  if (!FITS.has(p.fit))
    return { x: null, key: 'nofit', why: `Its ${v.artifact.q} version does not fit (est.).` };
  if (!Number.isFinite(p.tps) || p.tps <= 0)
    return { x: null, key: 'nospeed', why: 'Its speed cannot be estimated here.' };
  return {
    x: {
      value: p.tps,
      est: true,
      version: v.artifact.q,
      bits: v.artifact.bits,
      fit: p.fit,
      confidence: p.speedConfidence ?? null,
      totalGb: p.totalGb,
      source: 'estimate from memory bandwidth (estimator, DATA_SOURCES.md §5)',
    },
  };
}

const CLOSED = {
  x: null,
  key: 'closed',
  why: 'Closed model: it runs only on its maker’s API, so it has no download size or local speed.',
};

/**
 * Everything the chart draws, from the build context `c` (route, machine, options): the points
 * with x and y, the strip of models missing either, and the frontier in order. `groups`: the
 * families to show (null: all).
 */
export function buildPareto({
  c = null,
  quality = 'elo',
  axis = null,
  mix = DEFAULT_MIX,
  bits = 8,
  groups = null,
  models = paretoModels(),
} = {}) {
  const hw = c?.hw ?? null;
  const opts = c?.opts ?? null;
  const axisId = axesFor({ hw }).includes(axis) ? axis : defaultAxis({ route: c?.route, hw });
  const ax = AXES[axisId];
  const m = MIXES.find((x) => x.id === mix) ?? MIXES.find((x) => x.id === DEFAULT_MIX);
  const q = QUALITY[quality] ? quality : 'elo';
  // What the rail's model tiles say about fitting the chosen machine (providers.js modelStatus).
  const fits = hw ? new Map(COLLECTIONS.models(c).map((o) => [o.id, o.fit])) : null;
  const points = models
    .filter((r) => !groups || groups.has(r.group))
    .map((r) => {
      const s = scoreOf(r.id, q);
      const xr =
        ax.id === 'price'
          ? priceOf(r, m)
          : r.kind === 'api'
            ? CLOSED
            : ax.id === 'memory'
              ? memoryOf(r, bits, hw, opts)
              : speedOf(r, bits, hw, opts);
      const fit = r.kind === 'open' && fits ? (fits.get(r.id) ?? null) : null;
      return {
        id: r.id,
        kind: r.kind,
        name: r.name,
        group: r.group,
        groupName: r.groupName,
        glyph: r.glyph,
        openWeights: r.kind === 'api' ? (r.api?.openWeights ?? null) : null,
        actions: r.actions,
        y: s.score,
        x: xr.x,
        missing: [
          !s.score && { what: 'score', key: 'noscore', why: s.why, gap: s.gap },
          !xr.x && { what: ax.id, key: xr.key, why: xr.why },
        ].filter(Boolean),
        fit,
        // Can't run on the chosen machine: drawn dimmed, never hidden.
        dimmed: fit === 'none' || fit === 'beside_none',
        frontier: false,
        gap: null,
        gapTo: null,
      };
    });
  const plotted = points.filter((p) => p.x && p.y);
  const front = frontierOf(
    plotted.map((p) => ({ id: p.id, x: p.x.value, y: p.y.value })),
    ax.better,
  );
  const onFront = new Set(front.map((f) => f.id));
  for (const p of plotted) {
    p.frontier = onFront.has(p.id);
    const g = gapBelow({ x: p.x.value, y: p.y.value }, front, ax.better);
    p.gap = g.gap;
    p.gapTo = g.to;
  }
  return {
    quality: QUALITY[q],
    axis: ax,
    axes: axesFor({ hw }),
    mix: m,
    bits,
    hw: hw ? { id: hw.id, name: hw.short ?? hw.name ?? hw.id } : null,
    points,
    plotted,
    strip: points.filter((p) => !(p.x && p.y)),
    frontier: front.map((f) => f.id),
  };
}

/** How many models have a score, an x value, both or neither (for the check's report). */
export function paretoCoverage(args = {}) {
  const { points } = buildPareto(args);
  return {
    models: points.length,
    scored: points.filter((p) => p.y).length,
    valued: points.filter((p) => p.x).length,
    both: points.filter((p) => p.x && p.y).length,
    neither: points.filter((p) => !p.x && !p.y).length,
  };
}

// ---------- drawing ----------

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch],
  );
const PICKER_KEY = 'vb.pareto';

function polygon(n, r, rot = -Math.PI / 2, inner = null) {
  const pts = [];
  const k = inner ? n * 2 : n;
  for (let i = 0; i < k; i++) {
    const a = rot + (i * 2 * Math.PI) / k;
    const rr = inner && i % 2 ? inner : r;
    pts.push(`${(rr * Math.cos(a)).toFixed(2)},${(rr * Math.sin(a)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}
/** An SVG path for a glyph shape centred on 0,0 at radius r. */
export function shapePath(shape, r) {
  switch (shape) {
    case 'square':
      return `M${-r * 0.86},${-r * 0.86}h${r * 1.72}v${r * 1.72}h${-r * 1.72}Z`;
    case 'diamond':
      return polygon(4, r * 1.2);
    case 'triangle':
      return polygon(3, r * 1.25);
    case 'down':
      return polygon(3, r * 1.25, Math.PI / 2);
    case 'pentagon':
      return polygon(5, r * 1.1);
    case 'hexagon':
      return polygon(6, r * 1.08, 0);
    case 'star':
      return polygon(5, r * 1.35, -Math.PI / 2, r * 0.6);
    default:
      return `M${-r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0Z`;
  }
}
function glyphSvg(glyph, r, cls = '') {
  const hole =
    glyph.style === 'ring' ? `<circle class="pp-hole" r="${(r * 0.42).toFixed(2)}"/>` : '';
  return `<path class="pp-mk is-${glyph.style}${cls}" d="${shapePath(glyph.shape, r)}"/>${hole}`;
}
const chipGlyph = (glyph) =>
  `<svg class="pp-cg" viewBox="-8 -8 16 16" width="14" height="14" aria-hidden="true" focusable="false">${glyphSvg(glyph, 5)}</svg>`;

const trim = (v, d) => String(Number(v.toPrecision(d)));
function xText(ax, v) {
  if (ax.id === 'price') return money(v);
  if (ax.id === 'memory') return `${fmtGb(v)} GB`;
  return `~${fmtTps(v)} tok/s`;
}
function tickText(ax, v) {
  if (ax.id === 'price') return `$${trim(v, 2)}`;
  if (ax.id === 'memory') return v >= 1000 ? `${trim(v / 1000, 2)} TB` : `${trim(v, 2)} GB`;
  return `${trim(v, 2)}`;
}
const dateText = (d) => dayText(d) ?? 'date not stated';
const fitWord = {
  gpu: 'fits in GPU memory',
  unified: 'fits in unified memory',
  offload: 'fits with part in system RAM',
  none: 'does not fit',
  beside_none: 'does not fit next to the other models',
  depends_ram: 'fits only with more system RAM',
};

function logTicks(d0, d1) {
  const out = [];
  for (let k = Math.floor(Math.log10(d0)); k <= Math.ceil(Math.log10(d1)); k++)
    for (const m of [1, 2, 5]) {
      const v = m * 10 ** k;
      if (v >= d0 * 0.999 && v <= d1 * 1.001) out.push({ v, major: m === 1 });
    }
  return out;
}
function niceStep(range, n) {
  const raw = range / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

/**
 * Names beside points where they collide with no other name and cover no other point: `items`
 * ({ id, text, cls }) in priority order, `geo` id → { x, y } in plot pixels; a name with no free
 * place is left out (the point's own label and card still name it).
 */
function placeLabels(items, geo, { narrow, W, M }) {
  const boxes = [];
  let out = '';
  for (const it of items) {
    const g = geo.get(it.id);
    if (!g) continue;
    const w = it.text.length * (narrow ? 5.6 : 6.2) + 4;
    const h = 13;
    const tries = [
      [g.x + 9, g.y - 8, 'start'],
      [g.x - 9, g.y - 8, 'end'],
      [g.x + 9, g.y + 16, 'start'],
      [g.x - 9, g.y + 16, 'end'],
    ];
    for (const [x, y, anchor] of tries) {
      const bx = anchor === 'start' ? x : x - w;
      const box = { x0: bx, x1: bx + w, y0: y - h + 3, y1: y + 3 };
      if (box.x0 < M.l || box.x1 > W - 4 || box.y0 < 2) continue;
      if (boxes.some((b) => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1))
        continue;
      // nor over another point
      if (
        [...geo.entries()].some(
          ([id, q]) =>
            id !== it.id &&
            q.x > box.x0 - 4 &&
            q.x < box.x1 + 4 &&
            q.y > box.y0 - 4 &&
            q.y < box.y1 + 4,
        )
      )
        continue;
      boxes.push(box);
      out += `<text class="pp-lb${it.cls ? ` ${it.cls}` : ''}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}">${esc(it.text)}</text>`;
      break;
    }
  }
  return out;
}

/**
 * The chart in `root`. `onPick(actions, point)` commits a pick (app.js, the rail's click actions);
 * `update({ c, show, chosen })` redraws it for the build context and hides it when `show` is false.
 */
export function createPareto(root, { onPick }) {
  const uid = `pp${Math.random().toString(36).slice(2, 7)}`;
  const saved = (() => {
    try {
      return JSON.parse(localStorage.getItem(PICKER_KEY) ?? '{}');
    } catch {
      return {};
    }
  })();
  const view = {
    quality: QUALITY[saved.quality] ? saved.quality : 'elo',
    axis: null,
    mix: MIXES.some((m) => m.id === saved.mix) ? saved.mix : DEFAULT_MIX,
    bits: saved.bits === 4 ? 4 : 8,
    groups: new Set(),
    search: '',
    table: false,
  };
  const remember = () =>
    localStorage.setItem(
      PICKER_KEY,
      JSON.stringify({ quality: view.quality, mix: view.mix, bits: view.bits }),
    );
  let ctx = null;
  let chosen = { family: null, model: null, apiModel: null };
  let data = null;
  let focusId = null;
  let cardId = null;
  let hideTimer = 0;
  let lastPointer = 'mouse';
  const geo = new Map(); // id → { x, y } in plot pixels

  root.classList.add('pp');
  root.setAttribute('aria-labelledby', `${uid}-h`);
  root.innerHTML =
    `<div class="pp-bar"><h2 class="pp-h" id="${uid}-h"></h2>` +
    // Phones: one button folds the settings, the family chips and the sources (pareto.css).
    `<button type="button" class="pp-filt vb-adv" aria-expanded="false" aria-controls="${uid}-ctl ${uid}-chips ${uid}-credit">Filter</button>` +
    `<p class="pp-sub" id="${uid}-sub"></p>` +
    `<div class="pp-ctl vb-adv" id="${uid}-ctl">` +
    `<label class="pp-f"><span>Score</span><select data-pp="quality">` +
    Object.values(QUALITY)
      .map((q) => `<option value="${q.id}">${esc(q.label)}</option>`)
      .join('') +
    `</select></label>` +
    `<label class="pp-f"><span>Across</span><select data-pp="axis"></select></label>` +
    `<label class="pp-f" data-only="price"><span>Tokens in:out</span><select data-pp="mix">` +
    MIXES.map((m) => `<option value="${m.id}">${m.id}</option>`).join('') +
    `</select></label>` +
    `<label class="pp-f" data-only="memory speed"><span>Precision</span><select data-pp="bits">` +
    `<option value="8">8-bit or more</option><option value="4">4-bit allowed</option></select></label>` +
    `<label class="pp-f pp-find"><span>Search</span><input type="search" data-pp="search" placeholder="Model name" autocomplete="off" spellcheck="false"/></label>` +
    `<button type="button" class="pp-tview" aria-pressed="false" aria-controls="${uid}-table">Table of every model</button>` +
    `</div></div>` +
    `<div class="pp-chips vb-adv" id="${uid}-chips" role="group" aria-label="Show families"></div>` +
    `<div class="pp-plot"><svg class="pp-svg" role="group" aria-labelledby="${uid}-h" aria-describedby="${uid}-keys"></svg>` +
    `<span class="pp-sr" id="${uid}-keys">Arrow keys move between models, Enter picks one, Escape closes the details.</span>` +
    `<div class="pp-card" role="group" hidden></div></div>` +
    `<p class="pp-status" role="status" aria-live="polite"></p>` +
    `<section class="pp-strip vb-adv" aria-labelledby="${uid}-strip"></section>` +
    // Advanced: every model as a table in the chart's place, paged by rows (pager.js).
    `<div class="pp-table" id="${uid}-table" hidden><div class="pp-tw"></div>` +
    `<nav class="pp-pg" aria-label="Rows of the table" hidden><button type="button" data-rows="-1">Previous rows</button>` +
    `<span class="pp-pg-n" aria-live="polite"></span><button type="button" data-rows="1">Next rows</button></nav></div>` +
    `<p class="pp-credit" id="${uid}-credit"></p>`;
  const $ = (sel) => root.querySelector(sel);
  const heading = $('.pp-h');
  const sub = $('.pp-sub');
  const sel = {
    quality: $('[data-pp="quality"]'),
    axis: $('[data-pp="axis"]'),
    mix: $('[data-pp="mix"]'),
    bits: $('[data-pp="bits"]'),
  };
  const search = $('[data-pp="search"]');
  const chips = $('.pp-chips');
  const plot = $('.pp-plot');
  const svg = $('.pp-svg');
  const card = $('.pp-card');
  const status = $('.pp-status');
  const strip = $('.pp-strip');
  const table = $('.pp-table');
  const credit = $('.pp-credit');
  const filt = $('.pp-filt');
  filt.addEventListener('click', () => {
    const open = filt.getAttribute('aria-expanded') !== 'true';
    filt.setAttribute('aria-expanded', String(open));
    filt.textContent = open ? 'Show the chart' : 'Filter';
    if (open) root.dataset.filters = 'open';
    else delete root.dataset.filters;
  });
  const memo = new WeakMap(); // element → last markup written
  const put = (el, html) => {
    if (memo.get(el) === html) return false;
    memo.set(el, html);
    el.innerHTML = html;
    return true;
  };

  const byId = (id) => data?.points.find((p) => p.id === id) ?? null;
  const isChosen = (p) =>
    (p.kind === 'open' && p.id === chosen.model) || (p.kind === 'api' && p.id === chosen.apiModel);
  const matches = (p) => !view.search || p.name.toLowerCase().includes(view.search.toLowerCase());

  // ----- words -----
  function scoreLine(p) {
    if (!p.y) return p.missing.find((m) => m.what === 'score')?.why ?? 'No score.';
    const y = p.y;
    return `${y.text}${y.ciText ? ` (${y.ciText})` : ''}`;
  }
  function xLine(p, ax, mix) {
    const x = p.x;
    if (!x) return p.missing.find((m) => m.what === ax.id)?.why ?? 'Unknown.';
    if (ax.id === 'price')
      return `${money(x.value)} per 1M tokens at ${mix.id} (in ${money(x.in)}, out ${money(x.out)})`;
    if (ax.id === 'memory')
      return `${xText(ax, x.value)}: ${x.version} (${x.bits}-bit ${x.format})`;
    return `${xText(ax, x.value)} est., ${x.version} (${x.bits}-bit)`;
  }
  function gapLine(p, ax, q) {
    if (!p.x || !p.y) return null;
    if (p.frontier) return `On the frontier: no ${ax.word} model scores higher.`;
    const to = byId(p.gapTo);
    const pts = q.id === 'elo' ? Math.round(p.gap) : p.gap.toFixed(1);
    return `${pts} ${q.short} points below the frontier: ${to?.name ?? 'another model'} scores ${to?.y.text} at ${to ? xText(ax, to.x.value) : '?'}${ax.better === 'lower' ? ' or less' : ' or more'}.`;
  }
  function pointName(p) {
    const ax = data.axis;
    const q = data.quality;
    const bits = [
      p.name,
      p.kind === 'api'
        ? `${p.groupName}, ${p.openWeights ? 'open weights through the vendor API' : 'closed'}`
        : `${p.groupName} family, open weights`,
      p.x?.community ? 'price from community data' : null,
      p.y ? `${q.short} ${p.y.text}` : `no ${q.short} score`,
      p.x ? (ax.id === 'speed' ? `${xText(ax, p.x.value)} est.` : xText(ax, p.x.value)) : null,
      p.x && p.y ? (p.frontier ? 'on the frontier' : 'below the frontier') : null,
      p.fit && fitWord[p.fit] ? `on your ${data.hw?.name}: ${fitWord[p.fit]}` : null,
      isChosen(p) ? 'chosen' : null,
    ];
    return bits.filter(Boolean).join(', ');
  }
  function cardHtml(p) {
    const ax = data.axis;
    const q = data.quality;
    const y = p.y;
    const x = p.x;
    const link = (url, text = 'source') =>
      url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : '';
    const scoreSrc = y
      ? `<small>${esc(y.source)}, ${esc(y.setting)} · ${esc(y.dateWord)} ${esc(dateText(y.date))} · ${esc(y.licence)}${link(y.url)}</small>`
      : p.missing.find((m) => m.what === 'score')?.gap
        ? `<small>${esc(p.missing.find((m) => m.what === 'score').gap)}</small>`
        : '';
    let xSrc = '';
    if (x && ax.id === 'price')
      xSrc = `<small>${
        x.cheapest
          ? `${x.offers === 1 ? 'The only priced offer' : `Cheapest of ${x.offers} priced offers`}${x.communityOffers ? ` (${x.communityOffers} from models.dev community data)` : ''}: ${esc(x.offer)}${x.via ? `, via ${esc(x.via)}` : ''}${x.quantization ? `, ${esc(x.quantization)}` : ''}${x.preview ? ', preview' : ''}`
          : `List price on ${esc(x.offer)}`
      } · checked ${esc(dateText(x.checked))}${link(x.url)}${x.community ? `<br/><span class="pp-community">Community data, not checked against the vendor: ${esc(x.community)}</span>` : ''}</small>`;
    else if (x && ax.id === 'memory')
      xSrc = `<small>Smallest version with ${data.bits} bits or more; ${esc(x.source)}, checked ${esc(dateText(x.checked))}${link(x.url)}${x.totalGb != null ? `<br/>About ${xText(ax, x.totalGb)} with the context cache on your ${esc(data.hw?.name)} (est.)` : '; the context cache comes on top'}</small>`;
    else if (x && ax.id === 'speed')
      xSrc = `<small>One conversation at its start, ${esc(x.source)}${x.confidence ? `, confidence ${esc(x.confidence)}` : ''}</small>`;
    const gap = gapLine(p, ax, q);
    const fit =
      p.fit && fitWord[p.fit] ? `On your ${data.hw?.name}: ${fitWord[p.fit]} (est.)` : null;
    const mine = isChosen(p);
    const pick =
      p.kind === 'api' && ctx?.route !== 'model_api'
        ? `Use ${p.name} through its API`
        : `Pick ${p.name}`;
    return (
      `<p class="pp-c-n">${chipGlyph(p.glyph)}<span>${esc(p.name)}</span></p>` +
      `<p class="pp-c-f">${esc(p.kind === 'api' ? `${p.groupName} · ${p.openWeights ? 'open weights, vendor API' : 'closed model'}` : `${p.groupName} family · open weights`)}</p>` +
      `<dl>` +
      `<dt>${esc(q.label)}</dt><dd>${esc(scoreLine(p))}${scoreSrc ? `<br/>${scoreSrc}` : ''}</dd>` +
      `<dt>${esc(ax.label)}</dt><dd>${esc(xLine(p, ax, data.mix))}${xSrc ? `<br/>${xSrc}` : ''}</dd>` +
      (gap ? `<dt>Frontier</dt><dd>${esc(gap)}</dd>` : '') +
      (fit ? `<dt>Fit</dt><dd>${esc(fit)}</dd>` : '') +
      `</dl>` +
      `<button type="button" class="pp-pick" data-pick="${esc(p.id)}"${mine ? ' aria-current="true"' : ''}>${esc(mine ? `Chosen: ${p.name}` : pick)}</button>`
    );
  }

  // ----- controls -----
  function syncControls() {
    sel.quality.value = data.quality.id;
    put(
      sel.axis,
      data.axes
        .map(
          (id) =>
            `<option value="${id}">${esc(id === 'speed' ? `Est. speed on ${data.hw?.name}` : AXES[id].label)}</option>`,
        )
        .join(''),
    );
    sel.axis.value = data.axis.id;
    sel.mix.value = data.mix.id;
    sel.bits.value = String(data.bits);
    for (const label of root.querySelectorAll('[data-only]'))
      label.hidden = !label.dataset.only.split(' ').includes(data.axis.id);
    const famChosen = chosen.family;
    put(
      chips,
      `<button type="button" class="pp-chip" data-group="" aria-pressed="${view.groups.size ? 'false' : 'true'}">All</button>` +
        GROUPS.map((g) => {
          const on = view.groups.has(g.id);
          const mine = g.id === famChosen;
          return `<button type="button" class="pp-chip${mine ? ' is-chosen' : ''}" data-group="${esc(g.id)}" aria-pressed="${on}">${chipGlyph(g.glyph)}<span>${esc(g.name)}</span>${mine ? '<span class="pp-mine" aria-hidden="true">✓</span><span class="pp-sr"> (your family)</span>' : ''}</button>`;
        }).join(''),
    );
  }

  // ----- the plot -----
  function drawPlot() {
    const W = Math.max(280, plot.clientWidth || 600);
    const H = Math.max(220, plot.clientHeight || 360);
    const narrow = W < 520;
    const M = { l: narrow ? 46 : 60, r: narrow ? 12 : 24, t: 14, b: narrow ? 40 : 46 };
    const ax = data.axis;
    const q = data.quality;
    const shown = data.plotted;
    geo.clear();
    if (!shown.length) {
      put(
        svg,
        `<text class="pp-empty" x="${W / 2}" y="${H / 2}">No model in this view has both a score and ${esc(ax.phrase)}.</text>`,
      );
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      return;
    }
    const xs = shown.map((p) => p.x.value);
    const ys = shown.flatMap((p) => [p.y.value, ...(p.y.ci ?? [])]);
    const x0 = Math.min(...xs) / 1.6;
    const x1 = Math.max(...xs) * 1.6;
    const yr = Math.max(...ys) - Math.min(...ys) || 1;
    const y0 = Math.min(...ys) - yr * 0.06;
    const y1 = Math.max(...ys) + yr * 0.1;
    const l0 = Math.log10(x0);
    const l1 = Math.log10(x1);
    const sx = (v) => M.l + ((Math.log10(v) - l0) / (l1 - l0)) * (W - M.l - M.r);
    const sy = (v) => H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b);
    let s = '';
    // grid and ticks
    const xt = logTicks(x0, x1);
    const xtShown = narrow ? xt.filter((t) => t.major || xt.length < 6) : xt;
    for (const t of xt)
      s += `<line class="pp-grid${t.major ? ' is-major' : ''}" x1="${sx(t.v).toFixed(1)}" x2="${sx(t.v).toFixed(1)}" y1="${M.t}" y2="${H - M.b}"/>`;
    for (const t of xtShown)
      s += `<text class="pp-tick" x="${sx(t.v).toFixed(1)}" y="${H - M.b + 16}" text-anchor="middle">${esc(tickText(ax, t.v))}</text>`;
    const step = niceStep(y1 - y0, narrow ? 4 : 6);
    for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step)
      s +=
        `<line class="pp-grid" x1="${M.l}" x2="${W - M.r}" y1="${sy(v).toFixed(1)}" y2="${sy(v).toFixed(1)}"/>` +
        `<text class="pp-tick" x="${M.l - 6}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end">${Math.round(v)}</text>`;
    s += `<line class="pp-axis" x1="${M.l}" x2="${W - M.r}" y1="${H - M.b}" y2="${H - M.b}"/><line class="pp-axis" x1="${M.l}" x2="${M.l}" y1="${M.t}" y2="${H - M.b}"/>`;
    const xLabel = narrow
      ? ax.id === 'price'
        ? `USD per 1M tokens at ${data.mix.id} in:out (log)`
        : ax.id === 'memory'
          ? `GB, ${data.bits}-bit or more (log)`
          : `Est. tok/s on ${data.hw?.name} (log)`
      : ax.id === 'price'
        ? `${ax.label}, USD, at ${data.mix.id} input:output (log scale)`
        : ax.id === 'memory'
          ? `${ax.label}, GB, smallest version at ${data.bits} bits or more (log scale)`
          : `Est. tok/s on ${data.hw?.name}, ${data.bits}-bit or more (log scale; right is faster)`;
    s += `<text class="pp-al" x="${(M.l + W - M.r) / 2}" y="${H - 6}" text-anchor="middle">${esc(xLabel)}</text>`;
    s += `<text class="pp-al" transform="translate(13 ${(M.t + H - M.b) / 2}) rotate(-90)" text-anchor="middle">${esc(q.id === 'elo' ? 'LMArena text arena score' : 'Epoch Capabilities Index')}</text>`;
    // the stepped frontier
    const fr = data.frontier.map(byId).filter(Boolean);
    if (fr.length) {
      let d = `M${sx(fr[0].x.value).toFixed(1)},${sy(fr[0].y.value).toFixed(1)}`;
      for (let i = 1; i < fr.length; i++)
        d += `H${sx(fr[i].x.value).toFixed(1)}V${sy(fr[i].y.value).toFixed(1)}`;
      d += `H${(ax.better === 'higher' ? M.l : W - M.r).toFixed(1)}`;
      s += `<path class="pp-front" d="${d}"/>`;
    }
    // points, frontier last so they sit on top
    const famChosen = chosen.family;
    const order = [...shown].sort(
      (a, b) =>
        Number(a.frontier) - Number(b.frontier) || Number(isChosen(a)) - Number(isChosen(b)),
    );
    const roving = rovingId();
    let pts = '';
    let whiskers = '';
    for (const p of order) {
      const px = sx(p.x.value);
      const py = sy(p.y.value);
      geo.set(p.id, { x: px, y: py });
      if (p.y.ci)
        whiskers += `<line class="pp-ci" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${sy(p.y.ci[0]).toFixed(1)}" y2="${sy(p.y.ci[1]).toFixed(1)}"/>`;
      const mine = isChosen(p);
      const cls = [
        'pp-pt',
        p.frontier && 'is-front',
        p.dimmed && 'is-dim',
        famChosen && p.group !== famChosen && !mine && 'is-other',
        view.search && (matches(p) ? 'is-match' : 'is-miss'),
        mine && 'is-chosen',
      ]
        .filter(Boolean)
        .join(' ');
      const r = p.frontier ? 6.5 : 5;
      pts +=
        `<g class="${cls}" data-id="${esc(p.id)}" role="button" tabindex="${p.id === roving ? 0 : -1}" aria-label="${esc(pointName(p))}"${mine ? ' aria-current="true"' : ''} transform="translate(${px.toFixed(1)} ${py.toFixed(1)})">` +
        `<circle class="pp-hit" r="12"/>${mine ? `<circle class="pp-ring" r="${r + 5}"/>` : ''}${glyphSvg(p.glyph, r)}</g>`;
    }
    s += `<g class="pp-cis" aria-hidden="true">${whiskers}</g><g class="pp-pts">${pts}</g>`;
    s += `<g class="pp-labels" aria-hidden="true">${labels(shown, narrow, W, M)}</g>`;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    const had = svg.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    if (put(svg, s) && had) svg.querySelector(`[data-id="${CSS.escape(had)}"]`)?.focus();
  }

  /** Names beside the frontier, the chosen model and search matches, where they do not collide. */
  function labels(shown, narrow, W, M) {
    const want = shown.filter(
      (p) =>
        p.frontier ||
        isChosen(p) ||
        (view.search && matches(p)) ||
        (chosen.family && p.group === chosen.family),
    );
    const prio = (p) => (isChosen(p) ? 0 : view.search && matches(p) ? 1 : p.frontier ? 2 : 3);
    return placeLabels(
      [...want]
        .sort((a, b) => prio(a) - prio(b))
        .map((p) => ({
          id: p.id,
          text: p.name,
          cls: isChosen(p) ? 'is-chosen' : p.frontier ? 'is-front' : '',
        })),
      geo,
      { narrow, W, M },
    );
  }

  /** The point that takes Tab: the focused one, the chosen model, else the cheapest frontier point. */
  function rovingId() {
    const ids = new Set(data.plotted.map((p) => p.id));
    if (focusId && ids.has(focusId)) return focusId;
    const mine = data.plotted.find(isChosen);
    if (mine) return mine.id;
    return data.frontier[0] ?? data.plotted[0]?.id ?? null;
  }

  // ----- strip and table -----
  function stripGroups() {
    const groups = new Map();
    const q = data.quality;
    const ax = data.axis;
    const name = (p) => {
      const noScore = !p.y;
      const noX = p.missing.find((m) => m.what === ax.id);
      if (noScore && noX)
        return `No ${q.short} score and no ${ax.id === 'price' ? 'price' : ax.id === 'memory' ? 'size' : 'speed'}`;
      if (noScore) return `No ${q.short} score`;
      return {
        noprice: 'No sourced price',
        nooffer: 'No serverless offer',
        closed: 'Closed: API only',
        noversion: `No version at ${data.bits} bits or more${data.hw ? ` that runs on your ${data.hw.name}` : ''}`,
        nofit: `Doesn't fit your ${data.hw?.name ?? 'machine'} (est.)`,
        nospeed: 'Speed unknown',
      }[noX.key];
    };
    for (const p of data.strip) {
      const k = name(p);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
    return groups;
  }
  function drawStrip() {
    const groups = stripGroups();
    const n = data.strip.length;
    if (!n) return put(strip, '');
    let s = `<h3 class="pp-sh" id="${uid}-strip">Not on the chart: ${n} model${n === 1 ? '' : 's'} without a score or ${esc(data.axis.id === 'price' ? 'a price' : data.axis.id === 'memory' ? 'a size' : 'a speed')} (never drawn at 0)</h3>`;
    for (const [label, ps] of groups) {
      s += `<div class="pp-sg"><span class="pp-sgh">${esc(label)} (${ps.length})</span><ul role="list">`;
      // Summarised, never a scroll box: the first few of each reason; search or the table finds
      // the rest.
      for (const p of ps.slice(0, STRIP_MAX))
        s += `<li><button type="button" class="pp-sb${isChosen(p) ? ' is-chosen' : ''}${view.search && !matches(p) ? ' is-miss' : ''}" data-id="${esc(p.id)}" aria-label="${esc(`${pointName(p)}. ${label}. Pick it.`)}"${isChosen(p) ? ' aria-current="true"' : ''}>${chipGlyph(p.glyph)}<span>${esc(p.name)}</span></button></li>`;
      if (ps.length > STRIP_MAX)
        s += `<li class="pp-smore">+${ps.length - STRIP_MAX} more: search, or open the table</li>`;
      s += `</ul></div>`;
    }
    put(strip, s);
  }
  function drawTable() {
    if (!view.table) return;
    const ax = data.axis;
    const q = data.quality;
    const rows = [...data.points].sort(
      (a, b) =>
        (b.y?.value ?? -Infinity) - (a.y?.value ?? -Infinity) || a.name.localeCompare(b.name),
    );
    const cell = (v) => `<td>${esc(v)}</td>`;
    put(
      $('.pp-tw'),
      `<table><caption class="pp-sr">${esc(`${q.label} against ${ax.phrase}`)}</caption><thead><tr><th scope="col">Model</th><th scope="col">Family</th><th scope="col">${esc(q.label)}</th><th scope="col">${esc(ax.label)}</th><th scope="col">Frontier</th><th scope="col"><span class="pp-sr">Pick</span></th></tr></thead><tbody>` +
        rows
          .map(
            (p) =>
              `<tr${isChosen(p) ? ' aria-current="true"' : ''}><th scope="row">${esc(p.name)}</th>` +
              cell(p.kind === 'api' ? p.groupName : `${p.groupName} (open)`) +
              cell(p.y ? `${p.y.text}${p.y.ciText ? ` (${p.y.ciText})` : ''}` : 'no score') +
              cell(
                p.x ? xLine(p, ax, data.mix) : (p.missing.find((m) => m.what === ax.id)?.why ?? ''),
              ) +
              cell(
                !p.x || !p.y
                  ? 'not plotted'
                  : p.frontier
                    ? 'on the frontier'
                    : `${q.id === 'elo' ? Math.round(p.gap) : p.gap.toFixed(1)} below`,
              ) +
              `<td><button type="button" class="pp-tb" data-pick="${esc(p.id)}" aria-label="${esc(`Pick ${p.name}`)}">Pick</button></td></tr>`,
          )
          .join('') +
        `</tbody></table>`,
    );
    pageRows();
  }

  function drawHead() {
    const ax = data.axis;
    heading.textContent = `${data.quality.label} against ${ax.id === 'speed' ? `est. speed on ${data.hw?.name}` : ax.phrase}`;
    sub.textContent =
      `${data.plotted.length} models plotted. The stepped line joins the models no ${ax.word} model beats; ` +
      (ax.id === 'price'
        ? 'each open model at its cheapest priced offer (community data labelled).'
        : ax.id === 'memory'
          ? 'each at its smallest version that keeps the precision.'
          : 'speeds are estimates.');
    credit.textContent =
      `Scores: ${data.quality.id === 'elo' ? 'LMArena leaderboard dataset (arena.ai), text arena, style control on' : 'Epoch AI, Epoch Capabilities Index'}, CC BY 4.0, checked ${dateText(QUALITY_CHECKED)}. ` +
      (ax.id === 'price'
        ? `Prices: model makers' API price sheets (${dateText(SNAPSHOT.api)}) and serverless providers' pages and the Hugging Face router list (${dateText(SNAPSHOT.endpoints)}); no OpenRouter data. US list prices, before tax.`
        : ax.id === 'memory'
          ? `Sizes: file sizes from the Hugging Face API, checked ${dateText(SIZES_CHECKED)}.`
          : 'Speeds: estimates from published memory bandwidth (est.), not measurements.');
  }

  function paint() {
    if (!ctx) return;
    data = buildPareto({
      c: ctx,
      quality: view.quality,
      axis: view.axis,
      mix: view.mix,
      bits: view.bits,
      groups: view.groups.size ? view.groups : null,
    });
    syncControls();
    drawHead();
    drawPlot();
    drawStrip();
    drawTable();
    const m = view.search ? data.points.filter(matches).length : null;
    status.textContent = m == null ? '' : `${m} model${m === 1 ? '' : 's'} match “${view.search}”.`;
    if (cardId) {
      const p = byId(cardId);
      if (p) showCard(p, anchorOf(p));
      else hideCard();
    }
  }

  // ----- the details card -----
  function anchorOf(p) {
    const g = geo.get(p.id);
    if (g) return { x: g.x, y: g.y, inPlot: true };
    const b = strip.querySelector(`[data-id="${CSS.escape(p.id)}"]`);
    if (!b) return null;
    const pr = plot.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return { x: r.left - pr.left + r.width / 2, y: r.top - pr.top, inPlot: false };
  }
  function showCard(p, at) {
    clearTimeout(hideTimer);
    cardId = p.id;
    put(card, cardHtml(p));
    card.setAttribute('aria-label', `Details: ${p.name}`);
    card.hidden = false;
    if (!at) return;
    const W = plot.clientWidth;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    let left = at.x + 16;
    if (left + cw > W - 4) left = at.x - 16 - cw;
    left = Math.max(4, Math.min(left, W - cw - 4));
    let top = at.inPlot ? at.y - ch / 2 : at.y - ch - 8;
    top = Math.max(4, top);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }
  function hideCard() {
    clearTimeout(hideTimer);
    cardId = null;
    card.hidden = true;
  }
  const hideSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!card.matches(':hover') && !card.contains(document.activeElement)) hideCard();
    }, 250);
  };

  function pick(id) {
    const p = byId(id);
    if (!p) return;
    hideCard();
    onPick(p.actions, p);
  }

  // ----- keyboard -----
  function moveFocus(from, key) {
    const pts = data.plotted.filter((p) => geo.has(p.id));
    if (!pts.length) return null;
    const g = geo.get(from) ?? geo.get(pts[0].id);
    const sorted = [...pts].sort(
      (a, b) => geo.get(a.id).x - geo.get(b.id).x || geo.get(b.id).y - geo.get(a.id).y,
    );
    const i = sorted.findIndex((p) => p.id === from);
    if (key === 'Home') return sorted[0].id;
    if (key === 'End') return sorted.at(-1).id;
    if (key === 'ArrowRight') return sorted[Math.min(sorted.length - 1, i + 1)].id;
    if (key === 'ArrowLeft') return sorted[Math.max(0, i - 1)].id;
    const up = key === 'ArrowUp';
    let best = null;
    let bestD = Infinity;
    for (const p of pts) {
      const q = geo.get(p.id);
      const dy = up ? g.y - q.y : q.y - g.y;
      if (p.id === from || dy <= 0.5) continue;
      const d = dy + 2 * Math.abs(q.x - g.x);
      if (d < bestD) {
        bestD = d;
        best = p.id;
      }
    }
    return best ?? from;
  }
  function focusPoint(id) {
    focusId = id;
    for (const el of svg.querySelectorAll('.pp-pt'))
      el.setAttribute('tabindex', el.dataset.id === id ? '0' : '-1');
    const el = svg.querySelector(`[data-id="${CSS.escape(id)}"]`);
    el?.focus();
  }

  svg.addEventListener('keydown', (e) => {
    const el = e.target.closest?.('.pp-pt');
    if (!el) return;
    const id = el.dataset.id;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const next = moveFocus(id, e.key);
      if (next) focusPoint(next);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(id);
    } else if (e.key === 'Escape' && !card.hidden) {
      e.preventDefault();
      e.stopPropagation();
      hideCard();
    }
  });
  root.addEventListener('focusin', (e) => {
    const pt = e.target.closest?.('.pp-pt, .pp-sb');
    if (!pt) return;
    const p = byId(pt.dataset.id);
    if (!p) return;
    if (pt.classList.contains('pp-pt')) {
      focusId = p.id;
      for (const el of svg.querySelectorAll('.pp-pt'))
        el.setAttribute('tabindex', el === pt ? '0' : '-1');
    }
    showCard(p, anchorOf(p));
  });
  root.addEventListener('focusout', (e) => {
    if (!root.contains(e.relatedTarget) || !e.relatedTarget?.closest?.('.pp-pt, .pp-sb, .pp-card'))
      hideSoon();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !card.hidden) {
      const from = card.contains(document.activeElement) ? cardId : null;
      hideCard();
      if (from)
        (
          svg.querySelector(`[data-id="${CSS.escape(from)}"]`) ??
          strip.querySelector(`[data-id="${CSS.escape(from)}"]`)
        )?.focus();
    }
  });

  // ----- pointer -----
  root.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType || 'mouse';
  });
  root.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const pt = e.target.closest?.('.pp-pt, .pp-sb');
    if (pt) {
      const p = byId(pt.dataset.id);
      if (p) showCard(p, anchorOf(p));
    } else if (e.target.closest?.('.pp-card')) clearTimeout(hideTimer);
  });
  root.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    if (
      e.target.closest?.('.pp-pt, .pp-sb, .pp-card') &&
      !e.relatedTarget?.closest?.('.pp-card, .pp-pt, .pp-sb')
    )
      hideSoon();
  });
  root.addEventListener('click', (e) => {
    const pickBtn = e.target.closest('[data-pick]');
    if (pickBtn) return pick(pickBtn.dataset.pick);
    const pt = e.target.closest('.pp-pt, .pp-sb');
    if (pt) {
      // A tap shows the details first; a second tap (or the card's button) picks.
      if (lastPointer === 'touch' && cardId !== pt.dataset.id) {
        const p = byId(pt.dataset.id);
        if (p) showCard(p, anchorOf(p));
        return;
      }
      return pick(pt.dataset.id);
    }
    const chip = e.target.closest('.pp-chip');
    if (chip) {
      const g = chip.dataset.group;
      if (!g) view.groups.clear();
      else if (view.groups.has(g)) view.groups.delete(g);
      else view.groups.add(g);
      return paint();
    }
    if (!e.target.closest('.pp-card')) hideCard();
  });
  root.addEventListener('change', (e) => {
    const k = e.target.dataset?.pp;
    if (!k || k === 'search') return;
    if (k === 'axis') view.axis = e.target.value;
    else if (k === 'bits') view.bits = Number(e.target.value);
    else view[k] = e.target.value;
    remember();
    hideCard();
    paint();
  });
  search.addEventListener('input', () => {
    view.search = search.value.trim();
    paint();
  });
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const hit = data?.plotted.find(matches);
    if (hit) focusPoint(hit.id);
  });
  // The table takes the chart's place (advanced mode); back to simple brings the chart back.
  let rowPage = 0;
  const tview = $('.pp-tview');
  function setTable(on) {
    view.table = on;
    rowPage = 0;
    root.dataset.view = on ? 'table' : 'chart';
    table.hidden = !on;
    tview.setAttribute('aria-pressed', String(on));
    if (on) drawTable();
    else drawPlot();
  }
  tview.addEventListener('click', () => setTable(!view.table));
  table.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rows]');
    if (!b) return;
    rowPage += Number(b.dataset.rows);
    pageRows();
    if (b.disabled) b.parentElement.querySelector('button:not(:disabled)')?.focus();
  });
  addEventListener('vb:mode', (e) => {
    if (e.detail.mode !== 'advanced' && view.table) setTable(false);
  });
  /** One page of table rows in the chart's place: never a scroll box. */
  function pageRows() {
    const tw = $('.pp-tw');
    const nav = $('.pp-pg');
    const t = tw.querySelector('table');
    if (!t || table.hidden) return;
    unpage(t);
    nav.hidden = true;
    if (tw.scrollHeight <= tw.clientHeight + 1) return;
    nav.hidden = false;
    for (const el of [t.caption, t.tHead]) el?.setAttribute('data-pin', '');
    t.tBodies[0]?.setAttribute('data-split', '');
    const at = pageInto(t, tw.getBoundingClientRect().bottom, rowPage);
    rowPage = at.page;
    nav.querySelector('.pp-pg-n').textContent = `${at.page + 1} of ${at.count}`;
    nav.querySelector('[data-rows="-1"]').disabled = at.page === 0;
    nav.querySelector('[data-rows="1"]').disabled = at.page === at.count - 1;
  }
  new ResizeObserver(() => {
    if (!root.hidden && data) {
      drawPlot();
      if (cardId) hideCard();
    }
  }).observe(plot);
  // The table pages again when its box changes: shown after the phone's Filter sheet closes, or
  // the screen turns.
  new ResizeObserver(pageRows).observe(table);
  let shownRoute;

  /**
   * Redraw for the build context `c` (route, machine) and the chosen family and model; `show`
   * false hides the chart (the question is not on screen, or the list view is chosen).
   */
  function update({ c, show }) {
    root.hidden = !show;
    if (!show) {
      hideCard();
      return;
    }
    ctx = c;
    chosen = {
      family: c?.values?.family ?? null,
      model: c?.values?.model ?? null,
      apiModel: c?.values?.apiModel ?? null,
    };
    // A route change brings that route's axis back; an axis no longer on offer falls back too.
    if (view.axis && !axesFor({ hw: c?.hw }).includes(view.axis)) view.axis = null;
    if (shownRoute !== (c?.route ?? null)) {
      shownRoute = c?.route ?? null;
      view.axis = null;
    }
    paint();
  }

  return { update };
}

// ---------- the shortlist as a chart: cost at your use against the task score ----------

/** The task scored when none is chosen or implied: conversation (the LMArena text arena). */
const generalTask = () => QUALITY_TASKS.find((t) => t.id === 'conversation');
/** A model's score for a task, as the shortlist shows it: independent first, else the vendor's. */
function taskScoreOf(modelId, taskId) {
  const t = modelId ? qualityFor(modelId).all[taskId] : null;
  return t?.independent ?? t?.vendor ?? null;
}

/**
 * The shortlist (`r`: the route view, providers.js) as points: x the cost at your use (costText
 * of the offer's monthly cost), y the score for the task (the shortlist's task, else conversation)
 * of the offer's model (an API's own; for hosted and rented offers the chosen `model`). One test
 * on the y axis: the one most offers are scored on, independent before vendor-reported. An offer
 * without a score, scored on another test, or without a known cost goes in `strip` with its
 * reason (`missing`: 'noscore' | 'other' | 'cost'). The stepped line joins the offers no cheaper
 * offer beats on the score.
 */
export function buildOfferChart(r, { model = null } = {}) {
  const task = r.task
    ? { id: r.task.id, label: r.task.label, general: false }
    : { id: generalTask().id, label: generalTask().label, general: true };
  const chosenKey = (r.candidate ?? r.legChosen)?.key ?? null;
  const scores = new Map();
  const scoreFor = (id) => {
    if (!scores.has(id)) scores.set(id, taskScoreOf(id, task.id));
    return scores.get(id);
  };
  const points = offersOf(r).map((cand) => {
    const cost = costText(cand.monthlyCost, r.market);
    const modelId = cand.kind === 'api' ? cand.id : model;
    const score = scoreFor(modelId);
    return {
      id: cand.key,
      name: cand.title,
      action: cand.action,
      chosen: cand.key === chosenKey,
      notConfirmed: Boolean(cand.notConfirmed),
      cost,
      sources: costSources(cand.monthlyCost),
      // The record's own words, else its basis code in words ("at your requests and tokens").
      basis: cost.basis || basisOf(cand.monthlyCost?.basisCode) || null,
      x: !cost.unknown && cost.amount > 0 ? cost.amount : null,
      score,
      y: typeof score?.value === 'number' ? score.value : null,
      gapWhy: score || !modelId ? null : qualityFor(modelId).gap,
      missing: null,
      frontier: false,
      gap: 0,
      gapTo: null,
    };
  });
  // The test on the y axis: the most offers' (independent first on a tie).
  const testOf = (s) => `${s.name}|${s.vendor ? 'vendor' : 'independent'}`;
  const tests = new Map();
  for (const p of points)
    if (p.y != null) tests.set(testOf(p.score), [...(tests.get(testOf(p.score)) ?? []), p]);
  const top = [...tests.values()].sort(
    (a, b) => b.length - a.length || Number(a[0].score.vendor) - Number(b[0].score.vendor),
  )[0];
  const axis = top?.[0].score ?? null;
  for (const p of points)
    p.missing =
      p.y == null
        ? 'noscore'
        : testOf(p.score) !== testOf(axis)
          ? 'other'
          : p.x == null
            ? 'cost'
            : null;
  const plotted = points.filter((p) => !p.missing);
  const front = frontierOf(plotted.map((p) => ({ id: p.id, x: p.x, y: p.y })));
  const onFront = new Set(front.map((f) => f.id));
  for (const p of plotted) {
    p.frontier = onFront.has(p.id);
    const g = gapBelow({ x: p.x, y: p.y }, front);
    p.gap = g.gap;
    p.gapTo = g.to;
  }
  const m = model && CATALOG.models.find((x) => x.id === model);
  return {
    route: r.route,
    task,
    axis,
    // The axis's basis: the route's kind of cost ("at your hours a month"); each card states its
    // offer's own working ("1 × GPU × $3.30/h × 100 h").
    basis:
      basisOf(offersOf(r).find((x) => x.monthlyCost?.basisCode)?.monthlyCost.basisCode) ||
      (new Set(points.map((p) => p.basis)).size === 1 ? points[0].basis : null),
    currency: points.find((p) => p.cost.currency)?.cost.currency ?? 'USD',
    // Hosted and rented offers all run the chosen model: one score, so the chart compares cost.
    oneModel: m && offersOf(r).every((x) => x.kind !== 'api') ? `${m.l1} ${m.l2}` : null,
    points,
    plotted,
    strip: points.filter((p) => p.missing),
    frontier: front.map((f) => f.id),
  };
}

/** A score as a tick: percent for fractions and percentages, whole points for Arena and ECI. */
function scoreTick(unit, v) {
  if (unit === 'fraction') return `${trim(v * 100, 3)}%`;
  if (unit === 'percent') return `${trim(v, 3)}%`;
  return unit === 'eci' ? trim(v, 3) : String(Math.round(v));
}
const costTick = (v) => (v >= 1000 ? `$${trim(v / 1000, 2)}k` : `$${trim(v, 2)}`);
/** Ticks for a cost axis (log): 1-2-5 per decade, finer where that leaves fewer than three. */
function costTicks(x0, x1) {
  const coarse = logTicks(x0, x1);
  if (coarse.length >= 3) return coarse;
  const out = [];
  for (let k = Math.floor(Math.log10(x0)); k <= Math.ceil(Math.log10(x1)); k++)
    for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9]) {
      const v = m * 10 ** k;
      if (v >= x0 && v <= x1) out.push({ v, major: m === 1 });
    }
  return out;
}
/** Where the costs come from, by route (offers.js snapshots). */
const COST_SOURCE = {
  model_api: () => `model makers' API price sheets, checked ${dateText(SNAPSHOT.api)}`,
  hosted_weights: () =>
    `serverless providers' price pages and the Hugging Face router list, checked ${dateText(SNAPSHOT.endpoints)}`,
  rented_gpu: () => `GPU rental providers' price pages, checked ${dateText(SNAPSHOT.rentals)}`,
};

/**
 * The shortlist chart in `root` (index.html #pp-offers, placed as the model chart). `onPick(action)`
 * chooses an offer (the rail's own click action); `update({ routes, model, show })` redraws it.
 */
export function createOfferChart(root, { onPick }) {
  const uid = `po${Math.random().toString(36).slice(2, 7)}`;
  root.classList.add('pp', 'pp-offers');
  root.setAttribute('aria-labelledby', `${uid}-h`);
  root.innerHTML =
    `<div class="pp-bar"><h2 class="pp-h" id="${uid}-h"></h2><p class="pp-sub"></p></div>` +
    `<div class="pp-plot"><svg class="pp-svg" role="group" aria-labelledby="${uid}-h" aria-describedby="${uid}-keys"></svg>` +
    `<span class="pp-sr" id="${uid}-keys">Arrow keys move between offers, Enter chooses one, Escape closes the details.</span>` +
    `<div class="pp-card" role="group" hidden></div></div>` +
    `<section class="pp-strip" aria-labelledby="${uid}-strip"></section>` +
    `<p class="pp-credit"></p>`;
  const $ = (sel) => root.querySelector(sel);
  const heading = $('.pp-h');
  const sub = $('.pp-sub');
  const plot = $('.pp-plot');
  const svg = $('.pp-svg');
  const card = $('.pp-card');
  const strip = $('.pp-strip');
  const credit = $('.pp-credit');
  const memo = new WeakMap();
  const put = (el, html) => {
    if (memo.get(el) === html) return false;
    memo.set(el, html);
    el.innerHTML = html;
    return true;
  };
  let data = null;
  let focusId = null;
  let cardId = null;
  let hideTimer = 0;
  const geo = new Map();
  const byId = (id) => data?.points.find((p) => p.id === id) ?? null;

  // ----- words -----
  const costLine = (p) => `${p.cost.main}${p.cost.period ?? ''}`;
  const scoreLine = (p) =>
    p.score
      ? `${p.score.text} on ${p.score.name}${p.score.vendor ? ' (vendor-reported)' : ''}`
      : `not scored for ${data.task.label.toLowerCase()}`;
  function gapLine(p) {
    if (p.missing) return null;
    const to = byId(p.gapTo);
    if (data.oneModel) {
      const least = byId(data.frontier[0]);
      return p.frontier || !least
        ? 'The cheapest offer here for this model.'
        : `${money(p.x - least.x)} a month more than ${least.name}, for the same model.`;
    }
    if (p.frontier) return 'On the line: no cheaper offer scores higher.';
    return `${scoreTick(data.axis.unit, p.gap)} below the line: ${to?.name ?? 'another offer'} scores ${to?.score.text ?? '?'} for ${to ? costLine(to) : '?'}.`;
  }
  const missingWord = {
    noscore: () => `Not scored for ${data.task.label.toLowerCase()}`,
    other: () => 'Scored on another test',
    cost: () => 'Cost unknown at your use',
  };
  const pointName = (p) =>
    [
      p.name,
      p.notConfirmed && 'not confirmed',
      `${data.task.label} score ${scoreLine(p)}`,
      `cost ${p.cost.unknown ? 'unknown' : costLine(p)}`,
      p.missing ? missingWord[p.missing]() : p.frontier ? 'on the line' : 'below the line',
      p.chosen && 'chosen',
    ]
      .filter(Boolean)
      .join(', ');
  const link = (url, text) =>
    url ? ` · <a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>` : '';
  function cardHtml(p) {
    const s = p.score;
    const scoreSrc = s
      ? `<small>${esc([s.sourceName, s.setting].filter(Boolean).join(', '))} · checked ${esc(dateText(s.checked))}${link(s.url, 'source')}</small>`
      : p.gapWhy
        ? `<small>${esc(p.gapWhy)}</small>`
        : '';
    const c = p.cost;
    const costSrc = `<small>${esc([p.basis, c.sub && c.sub !== p.basis ? c.sub : null].filter(Boolean).join(' · ') || 'basis not stated')}${p.sources
      .map((x) =>
        link(x.url, `${x.label ?? 'price'}${x.checked ? ` (checked ${dateText(x.checked)})` : ''}`),
      )
      .join('')}</small>`;
    const gap = gapLine(p);
    return (
      `<p class="pp-c-n"><span>${esc(p.name)}</span></p>` +
      (p.notConfirmed
        ? `<p class="pp-c-f">Not confirmed: something you must have (the list says what)</p>`
        : '') +
      `<dl>` +
      `<dt>${esc(data.task.label)} score</dt><dd>${esc(scoreLine(p))}${scoreSrc ? `<br/>${scoreSrc}` : ''}</dd>` +
      `<dt>Cost at your use</dt><dd>${esc(costLine(p))}<br/>${costSrc}</dd>` +
      (gap ? `<dt>Against the others</dt><dd>${esc(gap)}</dd>` : '') +
      `</dl>` +
      `<button type="button" class="pp-pick" data-pick="${esc(p.id)}"${p.chosen ? ' aria-current="true"' : ''}>${esc(p.chosen ? `Chosen: ${p.name}` : `Choose ${p.name}`)}</button>`
    );
  }

  // ----- the plot -----
  function drawPlot() {
    const W = Math.max(280, plot.clientWidth || 600);
    const H = Math.max(200, plot.clientHeight || 320);
    const narrow = W < 520;
    // Percent ticks ("51.5%") are wider than Arena points: the axis title keeps clear of them.
    const wide = ['fraction', 'percent'].includes(data.axis?.unit) ? 8 : 0;
    const M = { l: (narrow ? 46 : 60) + wide, r: narrow ? 12 : 24, t: 14, b: narrow ? 40 : 46 };
    const shown = data.plotted;
    geo.clear();
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    if (!shown.length) {
      put(
        svg,
        `<text class="pp-empty" x="${W / 2}" y="${H / 2}">No offer here has both a score for ${esc(data.task.label.toLowerCase())} and a cost.</text>`,
      );
      return;
    }
    const unit = data.axis.unit;
    const xs = shown.map((p) => p.x);
    const ys = shown.flatMap((p) => [p.y, ...(p.score.ci ?? [])]);
    // The costs with room around them on a log scale: offers a few dollars apart stay apart.
    const lmin = Math.log10(Math.min(...xs));
    const lmax = Math.log10(Math.max(...xs));
    const pad = Math.max((lmax - lmin) * 0.15, 0.06);
    // One score for every offer (one model, or a tie): a band around it, never a zero range.
    const yr = Math.max(...ys) - Math.min(...ys) || Math.abs(ys[0]) * 0.08 || 1;
    const y0 = Math.min(...ys) - yr * 0.25;
    const y1 = Math.max(...ys) + yr * 0.25;
    const l0 = lmin - pad;
    const l1 = lmax + pad;
    const sx = (v) => M.l + ((Math.log10(v) - l0) / (l1 - l0)) * (W - M.l - M.r);
    const sy = (v) => H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b);
    let s = '';
    let lastTick = -Infinity;
    for (const t of costTicks(10 ** l0, 10 ** l1)) {
      const at = sx(t.v);
      s += `<line class="pp-grid${t.major ? ' is-major' : ''}" x1="${at.toFixed(1)}" x2="${at.toFixed(1)}" y1="${M.t}" y2="${H - M.b}"/>`;
      // A tick's words only where they clear the last ones.
      if (at - lastTick < 44) continue;
      lastTick = at;
      s += `<text class="pp-tick" x="${at.toFixed(1)}" y="${H - M.b + 16}" text-anchor="middle">${esc(costTick(t.v))}</text>`;
    }
    const step = niceStep(y1 - y0, narrow ? 4 : 5);
    for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step)
      s +=
        `<line class="pp-grid" x1="${M.l}" x2="${W - M.r}" y1="${sy(v).toFixed(1)}" y2="${sy(v).toFixed(1)}"/>` +
        `<text class="pp-tick" x="${M.l - 6}" y="${(sy(v) + 4).toFixed(1)}" text-anchor="end">${esc(scoreTick(unit, v))}</text>`;
    s += `<line class="pp-axis" x1="${M.l}" x2="${W - M.r}" y1="${H - M.b}" y2="${H - M.b}"/><line class="pp-axis" x1="${M.l}" x2="${M.l}" y1="${M.t}" y2="${H - M.b}"/>`;
    const per = data.currency === 'USD' ? 'USD a month' : `${data.currency} a month`;
    const xLabel = narrow
      ? `${per}${data.basis ? `, ${data.basis}` : ''} (log)`
      : `Cost at your use, ${per}${data.basis ? `, ${data.basis}` : ''} (log scale)`;
    const yLabel = `${data.task.label} score, ${data.axis.name}${data.axis.vendor ? ' (vendor-reported)' : ''}`;
    s += `<text class="pp-al" x="${(M.l + W - M.r) / 2}" y="${H - 6}" text-anchor="middle">${esc(xLabel)}</text>`;
    s += `<text class="pp-al" transform="translate(13 ${(M.t + H - M.b) / 2}) rotate(-90)" text-anchor="middle">${esc(yLabel)}</text>`;
    // The stepped line, unless every offer runs one model: one score, nothing to step between.
    const fr = data.oneModel ? [] : data.frontier.map(byId).filter(Boolean);
    if (fr.length) {
      let d = `M${sx(fr[0].x).toFixed(1)},${sy(fr[0].y).toFixed(1)}`;
      for (let i = 1; i < fr.length; i++)
        d += `H${sx(fr[i].x).toFixed(1)}V${sy(fr[i].y).toFixed(1)}`;
      s += `<path class="pp-front" d="${d}H${(W - M.r).toFixed(1)}"/>`;
    }
    const roving = rovingId();
    let pts = '';
    let whiskers = '';
    const order = [...shown].sort(
      (a, b) => Number(a.frontier) - Number(b.frontier) || Number(a.chosen) - Number(b.chosen),
    );
    for (const p of order) {
      const px = sx(p.x);
      const py = sy(p.y);
      geo.set(p.id, { x: px, y: py });
      if (p.score.ci)
        whiskers += `<line class="pp-ci" x1="${px.toFixed(1)}" x2="${px.toFixed(1)}" y1="${sy(p.score.ci[0]).toFixed(1)}" y2="${sy(p.score.ci[1]).toFixed(1)}"/>`;
      const cls = [
        'pp-pt',
        p.frontier && 'is-front',
        p.notConfirmed && 'is-other',
        p.chosen && 'is-chosen',
      ]
        .filter(Boolean)
        .join(' ');
      const r = p.frontier ? 6.5 : 5;
      const glyph = { shape: 'circle', style: p.score.vendor ? 'hollow' : 'solid' };
      pts +=
        `<g class="${cls}" data-id="${esc(p.id)}" role="button" tabindex="${p.id === roving ? 0 : -1}" aria-label="${esc(pointName(p))}"${p.chosen ? ' aria-current="true"' : ''} transform="translate(${px.toFixed(1)} ${py.toFixed(1)})">` +
        `<circle class="pp-hit" r="12"/>${p.chosen ? `<circle class="pp-ring" r="${r + 5}"/>` : ''}${glyphSvg(glyph, r)}</g>`;
    }
    s += `<g class="pp-cis" aria-hidden="true">${whiskers}</g><g class="pp-pts">${pts}</g>`;
    const prio = (p) => (p.chosen ? 0 : p.frontier ? 1 : 2);
    s += `<g class="pp-labels" aria-hidden="true">${placeLabels(
      [...shown]
        .sort((a, b) => prio(a) - prio(b) || a.x - b.x)
        .map((p) => ({
          id: p.id,
          // Wide: the cost beside the name ("$67.50+/month": known so far, the card says what
          // is not included).
          text: `${p.notConfirmed ? '? ' : ''}${p.name}${narrow ? '' : ` · ${costLine(p)}`}`,
          cls: p.chosen ? 'is-chosen' : p.frontier ? 'is-front' : '',
        })),
      geo,
      { narrow, W, M },
    )}</g>`;
    const had = svg.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    if (put(svg, s) && had) svg.querySelector(`[data-id="${CSS.escape(had)}"]`)?.focus();
  }
  /** The point that takes Tab: the focused one, the chosen offer, else the cheapest on the line. */
  function rovingId() {
    const ids = new Set(data.plotted.map((p) => p.id));
    if (focusId && ids.has(focusId)) return focusId;
    return data.plotted.find((p) => p.chosen)?.id ?? data.frontier[0] ?? data.plotted[0]?.id;
  }

  // ----- the strip: offers not on the chart, by reason -----
  function drawStrip() {
    const n = data.strip.length;
    if (!n) return put(strip, '');
    const groups = new Map();
    for (const p of data.strip) groups.set(p.missing, [...(groups.get(p.missing) ?? []), p]);
    // One reason: it is the heading; several: each heads its own offers.
    const one = groups.size === 1 ? missingWord[data.strip[0].missing]() : null;
    let s = `<h3 class="pp-sh" id="${strip.getAttribute('aria-labelledby')}">${esc(one ? `${one} (never drawn at 0):` : 'Not on the chart (never drawn at 0):')}</h3>`;
    for (const [why, ps] of groups) {
      s += `<div class="pp-sg">${one ? '' : `<span class="pp-sgh">${esc(missingWord[why]())} (${ps.length})</span>`}<ul role="list">`;
      for (const p of ps)
        s += `<li><button type="button" class="pp-sb${p.chosen ? ' is-chosen' : ''}" data-id="${esc(p.id)}" aria-label="${esc(`${pointName(p)}. Choose it.`)}"${p.chosen ? ' aria-current="true"' : ''}><span>${esc(`${p.notConfirmed ? '? ' : ''}${p.name}`)}</span><span class="pp-sbc">${esc(p.cost.unknown ? 'cost unknown' : costLine(p))}</span></button></li>`;
      s += `</ul></div>`;
    }
    put(strip, s);
  }

  function drawHead() {
    const { task, plotted, points } = data;
    heading.textContent = `${task.label} score against cost at your use`;
    sub.textContent = [
      `${plotted.length} of ${points.length} offers plotted.`,
      task.general ? 'No task chosen: conversation score.' : null,
      data.oneModel
        ? `All run ${data.oneModel}: one score, so this compares cost.`
        : 'The stepped line joins the offers no cheaper offer beats.',
      'Click or tap a point to choose it.',
    ]
      .filter(Boolean)
      .join(' ');
    const a = data.axis;
    credit.textContent =
      (a
        ? `Scores: ${a.sourceName}${a.licence ? `, ${a.licence}` : ''}, checked ${dateText(a.checked)}${a.vendor ? '; reported by the vendors' : ''}. `
        : '') + `Costs: ${COST_SOURCE[data.route]?.() ?? 'the offers data'}.`;
  }

  function paint() {
    drawHead();
    drawPlot();
    drawStrip();
    if (cardId) {
      const p = byId(cardId);
      if (p) showCard(p, anchorOf(p));
      else hideCard();
    }
  }

  // ----- the details card (hover and keyboard focus) -----
  function anchorOf(p) {
    const g = geo.get(p.id);
    if (g) return { x: g.x, y: g.y, inPlot: true };
    const b = strip.querySelector(`[data-id="${CSS.escape(p.id)}"]`);
    if (!b) return null;
    const pr = plot.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return { x: r.left - pr.left + r.width / 2, y: r.top - pr.top, inPlot: false };
  }
  function showCard(p, at) {
    clearTimeout(hideTimer);
    cardId = p.id;
    put(card, cardHtml(p));
    card.setAttribute('aria-label', `Details: ${p.name}`);
    card.hidden = false;
    if (!at) return;
    const W = plot.clientWidth;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    let left = at.x + 16;
    if (left + cw > W - 4) left = at.x - 16 - cw;
    left = Math.max(4, Math.min(left, W - cw - 4));
    let top = at.inPlot ? at.y - ch / 2 : at.y - ch - 8;
    // No room beside the point (a narrow plot): above or below it. The card never covers the
    // point being clicked; with no room anywhere it stays closed (the point's name says it all).
    if (at.inPlot && left < at.x + 14 && left + cw > at.x - 14) {
      top = at.y + 18 + ch <= plot.clientHeight ? at.y + 18 : at.y - 18 - ch;
      if (top < 0) return hideCard();
    }
    card.style.left = `${left}px`;
    card.style.top = `${Math.max(4, top)}px`;
  }
  function hideCard() {
    clearTimeout(hideTimer);
    cardId = null;
    card.hidden = true;
  }
  const hideSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!card.matches(':hover') && !card.contains(document.activeElement)) hideCard();
    }, 250);
  };
  function pick(id) {
    const p = byId(id);
    if (!p) return;
    hideCard();
    onPick(p.action, p);
  }

  // ----- keyboard: arrows move along the cost axis, Enter chooses -----
  svg.addEventListener('keydown', (e) => {
    const el = e.target.closest?.('.pp-pt');
    if (!el) return;
    const sorted = [...data.plotted].sort((a, b) => a.x - b.x || b.y - a.y);
    const i = sorted.findIndex((p) => p.id === el.dataset.id);
    const j = {
      ArrowRight: i + 1,
      ArrowDown: i + 1,
      ArrowLeft: i - 1,
      ArrowUp: i - 1,
      Home: 0,
      End: sorted.length - 1,
    }[e.key];
    if (j != null) {
      e.preventDefault();
      focusId = sorted[Math.max(0, Math.min(sorted.length - 1, j))].id;
      for (const g of svg.querySelectorAll('.pp-pt'))
        g.setAttribute('tabindex', g.dataset.id === focusId ? '0' : '-1');
      svg.querySelector(`[data-id="${CSS.escape(focusId)}"]`)?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      pick(el.dataset.id);
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || card.hidden) return;
    e.preventDefault();
    e.stopPropagation();
    const from = cardId;
    hideCard();
    root.querySelector(`[data-id="${CSS.escape(from)}"]`)?.focus();
  });
  root.addEventListener('focusin', (e) => {
    const pt = e.target.closest?.('.pp-pt, .pp-sb');
    const p = pt && byId(pt.dataset.id);
    if (!p) return;
    if (pt.classList.contains('pp-pt')) focusId = p.id;
    // Keyboard focus shows the details; the focus a click or a tap gives never puts the card
    // over the point being chosen.
    if (pt.matches(':focus-visible')) showCard(p, anchorOf(p));
  });
  root.addEventListener('focusout', (e) => {
    if (!e.relatedTarget?.closest?.('.pp-pt, .pp-sb, .pp-card')) hideSoon();
  });
  // ----- pointer: hover shows the details; a click (or a tap) on a point chooses the offer -----
  root.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const pt = e.target.closest?.('.pp-pt, .pp-sb');
    const p = pt && byId(pt.dataset.id);
    if (p) showCard(p, anchorOf(p));
    else if (e.target.closest?.('.pp-card')) clearTimeout(hideTimer);
  });
  root.addEventListener('pointerout', (e) => {
    if (e.pointerType === 'touch') return;
    if (
      e.target.closest?.('.pp-pt, .pp-sb, .pp-card') &&
      !e.relatedTarget?.closest?.('.pp-card, .pp-pt, .pp-sb')
    )
      hideSoon();
  });
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pick], .pp-pt, .pp-sb');
    if (b) return pick(b.dataset.pick ?? b.dataset.id);
    if (!e.target.closest('.pp-card')) hideCard();
  });
  new ResizeObserver(() => {
    if (!root.hidden && data) {
      drawPlot();
      hideCard();
    }
  }).observe(plot);

  /**
   * Redraw for the route view `routes` and the chosen open `model` (hosted and rented offers run
   * it); `show` false hides the chart (the shortlist is not the question, or the list is chosen).
   */
  function update({ routes, model = null, show }) {
    root.hidden = !show;
    if (!show) {
      hideCard();
      return;
    }
    data = buildOfferChart(routes, { model });
    paint();
  }

  return { update };
}
