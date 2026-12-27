// Speedometer for the build figure: estimated decode speed per stream (needle, log scale),
// aggregate speed at the chosen concurrency (outer ring) and memory use (bar), from one
// capacityOf() result (capacity.js). Every number is an estimate and says so ("est.").
// Unknown speed shows a dashed "?" dial, never a guess. Shared formatters and the speed bands
// are exported for the capacity map (capacity-map.js).
import catalog from './catalog.json' with { type: 'json' };
import { phrases } from './domain.js';
import { mixFiguresOf } from './providers.js';
import { UNKNOWN_CODES, fitVerdict, usableGb } from './verdict.js';
import { termHtml, termify } from './terms.js';
import { dayText } from './offers/sources.js';
import { fmtGb, fmtTps, usd } from './units.js';

const A = catalog.assumptions;
const NS = 'http://www.w3.org/2000/svg';
const still = matchMedia('(prefers-reduced-motion: reduce)');
/** A no-break space: a figure stays with its unit ("13.3 tok/s", "32K × 1") when a caption wraps. */
export const NB = '\u00a0';

/**
 * With several models on the machine (or users stated), the model in view as the load model sees
 * it: the mix's figures (providers.js mixFiguresOf, the context's own `figures`) with an invalid
 * mix worded, and the member's label. null when the build has no mix or the model in view is not
 * ready.
 */
export function mixGauge(c) {
  const figures = mixFiguresOf(c);
  if (!figures) return null;
  const d = c.deployments.find((m) => m.focused);
  const label = [
    d.name,
    `${d.users}${NB}×${NB}${d.profile?.label ?? ''}`.trim(),
    d.status === 'swapped' ? 'swapped out' : null,
  ]
    .filter(Boolean)
    .join(`${NB}· `);
  return {
    result:
      c.mixFit === 'invalid'
        ? { ...figures, reason: phrases.say('members.fit.invalid', c) }
        : figures,
    label,
  };
}

// ---------- shared: bands and number formats ----------

const MEMORY_CODES = new Set(['too_big', 'no_offload', 'concurrency']);

/** Speed band of one estimate: 'none' (does not fit), 'unknown', 'slow', 'usable', 'fast'. */
export function bandOf(r) {
  if (!r) return 'unknown';
  if (!r.fits) return UNKNOWN_CODES.has(r.reasonCode) ? 'unknown' : 'none';
  const t = r.perStreamTps;
  if (t == null) return 'unknown';
  if (t >= A.fastTps) return 'fast';
  return t >= A.minUsableTps ? 'usable' : 'slow';
}

export const BAND_LABEL = {
  fast: 'fast',
  usable: 'usable',
  slow: 'slow',
  none: "doesn't fit",
  unknown: 'unknown',
};

/** What a speed range is over while unsaid (providers.js buildSpeedSpanOf `over`). */
function spanWords(over) {
  const engine = over?.includes('engine');
  const ram = over?.includes('ram');
  if (engine && ram) return 'a range over the engines that run it and the RAM sizes offered';
  return ram
    ? 'a range over the RAM sizes offered, until yours is said'
    : 'a range over the engines that run it, until one is chosen';
}

/** A measured row as one plain line: "measured 54.7 tok/s with Q4_K_M (source, date)". */
export function measuredText(mz) {
  const near = measuredNear(mz);
  return `measured ${fmtTps(mz.tps)}${NB}tok/s${near ? ` ${near}` : ''} (${mz.sourceName}${mz.by ? ` ${mz.by}` : ''}${mz.date ? `, ${mz.date}` : ''})`;
}

const escHtml = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
/** What differs between a near measured row and the build (measured.js `differs`). */
export function measuredNear(mz) {
  const d = new Set(mz.differs ?? []);
  const parts = [
    d.has('version') && mz.quant ? `with ${mz.quant}` : null,
    d.has('engine') && mz.engineName ? `on ${mz.engineName}` : null,
    d.has('depth') ? `at ${fmtTokens(mz.kvTokens)} cached` : null,
    // The run's machine is a sibling configuration (another GPU core count or memory size).
    d.has('machine') && mz.machineLabel
      ? `on the ${mz.machineLabel.replace(/(\d) (?=GB\b)/g, `$1${NB}`)}`
      : null,
    d.has('split') ? 'with a different GPU split' : null,
    d.has('splitUnrecorded') ? 'with an unrecorded GPU split' : null,
  ].filter(Boolean);
  // A near row always says what differs, even when the named part has no wording of its own.
  if (!parts.length && (mz.match === 'near' || d.size)) parts.push('on a slightly different setup');
  return parts.join(' ');
}
/** One-line HTML for a measured row: value, what differs, and the source as a link with date. */
export function measuredHtml(mz) {
  const near = measuredNear(mz);
  const who = `${mz.sourceName}${mz.by ? ` ${mz.by}` : ''}`;
  return (
    `<span class="meas-k">◆ measured</span> <b>${fmtTps(mz.tps)}</b>&nbsp;tok/s` +
    (near ? ` <span class="meas-near">${escHtml(near)}</span>` : '') +
    `&nbsp;· <a class="meas-src" href="${escHtml(mz.url)}" target="_blank" rel="noopener noreferrer" aria-label="${escHtml(`${who}, measured run${mz.date ? ` of ${mz.date}` : ''}, opens in a new tab`)}">${escHtml(who)}</a>` +
    (mz.date ? `, <span class="meas-date">${escHtml(mz.date)}</span>` : '')
  );
}
/** The same as words, for screen readers and narration-free summaries. */
export function measuredWords(mz) {
  const near = measuredNear(mz);
  return `measured ${fmtTps(mz.tps)} tokens per second${near ? ` ${near}` : ''} (${mz.sourceName}${mz.date ? `, ${mz.date}` : ''})`;
}

/** Seconds as said for a first token: "90 ms", "1.4 s". */
const fmtSeconds = (s) =>
  s < 1 ? `${Math.round(s * 1000)}${NB}ms` : `${Math.round(s * 10) / 10}${NB}s`;
/**
 * Time to first token (context `ttft`: an estimate for the stated prompt, and a public run's where
 * one exists) as a short line and a sentence, or null when neither is known.
 */
export function ttftText(t) {
  if (!t || (t.seconds == null && t.measuredSeconds == null)) return null;
  const prompt = (n) => (n ? ` for a ${Math.round(n).toLocaleString('en')}-token prompt` : '');
  const est = t.seconds != null ? `~${fmtSeconds(t.seconds)}` : null;
  const meas = t.measuredSeconds != null ? `${fmtSeconds(t.measuredSeconds)} measured` : null;
  return {
    short: `first token ${[est, meas].filter(Boolean).join(' · ')}`,
    long: [
      est && `first token in about ${fmtSeconds(t.seconds)}${prompt(t.promptTokens)} (estimate)`,
      meas &&
        `first token measured at ${fmtSeconds(t.measuredSeconds)}${prompt(t.measuredPromptTokens)}`,
    ]
      .filter(Boolean)
      .join(', '),
  };
}

/**
 * What a build needs in memory, as said beside the reason ("15.3 GB"): weights, engine overhead
 * and the sessions' cache, also where it does not fit (a placement's usedGb stops at what is
 * available, QA 54). A mix carries no cache split: its stated use (plus any spill) stands.
 */
export function neededText(m) {
  if (!m) return null;
  const need =
    m.weightsGb != null && m.overheadGb != null && m.kvGb != null
      ? m.weightsGb + m.overheadGb + m.kvGb
      : m.usedGb != null
        ? m.usedGb + (m.offloadedGb ?? 0)
        : null;
  return need != null && Number.isFinite(need)
    ? `${m.lowerBound ? `at${NB}least${NB}` : ''}${fmtGb(need)}${NB}GB`
    : null;
}
/** The memory a model may use, said beside a need: "16 GB", or "12 of 16 GB usable". */
export function roomText(m) {
  const cap = m?.capacityGb;
  if (!(cap > 0)) return null;
  return usableGb(m) < cap
    ? `${fmtGb(m.poolGb)} of ${fmtGb(cap)}${NB}GB usable`
    : `${fmtGb(cap)}${NB}GB`;
}

export function fmtTokens(t) {
  if (t >= 1048576 && t % 1048576 === 0) return `${t / 1048576}M`;
  if (t >= 1024 && t % 1024 === 0) return `${t / 1024}K`;
  return t >= 1000 ? `${Math.round(t / 1000)}K` : String(t);
}

export const BOUND_LABEL = {
  bandwidth: 'memory bandwidth',
  compute: 'compute',
  engine: 'engine limit',
  memory: 'memory',
  host: 'system RAM bandwidth',
  link: 'GPU links (PCIe or NVLink)',
  layers: 'per-layer overhead',
};

// ---------- dial geometry ----------

const CX = 110;
// Room above the ring for "usable min", which stands up and left of its tick, past the ring (V-3):
// its two lines stay inside the dial's box.
const CY = 98;
const R = 70; // tick arc
const RING = 84; // aggregate ring
const START = 150; // degrees, SVG convention (0 = right, clockwise)
const SWEEP = 240;
// The dial's box: the arc's and the ring's ends at CY + 35, the unit's line under them, its
// descenders in.
const DIAL_H = CY + 64;
const DECADES = 3; // needle: 1 … 1,000 tok/s
const RING_DECADES = 5; // ring: 1 … 100K tok/s

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const fracOf = (v, decades) => (v > 0 ? clamp01(Math.log10(v) / decades) : 0);
const angleOf = (f) => START + SWEEP * f;
const rad = (deg) => (deg * Math.PI) / 180;
const pt = (deg, r) => [CX + r * Math.cos(rad(deg)), CY + r * Math.sin(rad(deg))];
const n2 = (x) => Math.round(x * 100) / 100;
// The aggregate ring ends level with the tick arc's ends: run on to the same angles it would end
// lower and wider, a circle that reads as cut flat under the dial (V-2).
const RING_START = 180 - (Math.asin((R * Math.sin(rad(START))) / RING) * 180) / Math.PI;
const ringAngleOf = (f) => RING_START + (540 - 2 * RING_START) * f;
/** A small diamond just outside the tick arc at dial fraction `f` (the measured speed). */
function diamondAt(f) {
  const [x, y] = pt(angleOf(f), R + 7);
  const s = 3.6;
  return `M${n2(x)} ${n2(y - s)}L${n2(x + s)} ${n2(y)}L${n2(x)} ${n2(y + s)}L${n2(x - s)} ${n2(y)}Z`;
}

/** The arc of radius `r` from dial fraction `f0` to `f1`, on the needle's angles or the ring's. */
function arc(f0, f1, r, at = angleOf) {
  const a0 = at(f0);
  const a1 = at(Math.max(f0 + 1e-4, f1));
  const [x0, y0] = pt(a0, r);
  const [x1, y1] = pt(a1, r);
  return `M${n2(x0)} ${n2(y0)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${n2(x1)} ${n2(y1)}`;
}

function el(name, attrs = {}, parent) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.append(e);
  return e;
}

/** Static parts of the dial: track, ticks, labels, min-usable marker. */
function drawFace(svg) {
  el('path', { class: 'spd-track', d: arc(0, 1, R) }, svg);
  el('path', { class: 'spd-ring-track', d: arc(0, 1, RING, ringAngleOf) }, svg);
  const ticks = el('g', { class: 'spd-ticks' }, svg);
  for (let d = 0; d < DECADES; d++) {
    for (let m = 1; m <= 9; m++) {
      const v = m * 10 ** d;
      const major = m === 1 || m === 3;
      const a = angleOf(fracOf(v, DECADES));
      const [x0, y0] = pt(a, R - (major ? 8 : 4));
      const [x1, y1] = pt(a, R);
      el(
        'line',
        { x1: n2(x0), y1: n2(y0), x2: n2(x1), y2: n2(y1), class: major ? 'is-major' : '' },
        ticks,
      );
      if (major) label(ticks, a, v);
    }
  }
  const aEnd = angleOf(1);
  const [ex0, ey0] = pt(aEnd, R - 8);
  const [ex1, ey1] = pt(aEnd, R);
  el('line', { x1: n2(ex0), y1: n2(ey0), x2: n2(ex1), y2: n2(ey1), class: 'is-major' }, ticks);
  label(ticks, aEnd, 1000);
  placeLabels(svg, TICK_FONT);

  // Below the minimum usable speed: a dashed warning band and a marked tick.
  const fMin = fracOf(A.minUsableTps, DECADES);
  el('path', { class: 'spd-slow', d: arc(0, fMin, R + 4) }, svg);
  const aMin = angleOf(fMin);
  const [mx0, my0] = pt(aMin, R + 1);
  const [mx1, my1] = pt(aMin, RING + 5);
  el('line', { class: 'spd-min', x1: n2(mx0), y1: n2(my0), x2: n2(mx1), y2: n2(my1) }, svg);
  // Named in words on the dial ("usable min" by its 10 tick); its speed is in the meter's text.
  // Both lines end at a point past the ring on the tick's ray and stand above it: up and left of
  // that point is further out still, so the words never touch the ring, the arc or a tick (V-3).
  const [tx, ty] = pt(aMin, RING + 9);
  const t = el(
    'text',
    { class: 'spd-min-label', x: n2(tx), y: n2(ty - 2), 'text-anchor': 'end' },
    svg,
  );
  el('tspan', { x: n2(tx), dy: '-1em' }, t).textContent = 'usable';
  el('tspan', { x: n2(tx), dy: '1em' }, t).textContent = 'min';
  el('title', {}, t).textContent = `Usable minimum: ${A.minUsableTps} tok/s`;
}

// The tick numbers (gauges.css .spd-ticks text): 12 px, more where the dial is drawn smaller than
// its viewBox (--spd-k), in JetBrains Mono, whose digits (and K) are 0.6 em wide and 0.73 em tall.
const TICK_FONT = 12;
const DIGIT_W = 0.6;
const DIGIT_H = 0.73;
// viewBox units between a number's glyphs and its tick (the stroke's half width, 0.7, included)
const TICK_GAP = 2.7;

function label(g, a, v) {
  const t = el('text', { 'text-anchor': 'middle', 'data-a': a }, g);
  t.textContent = v >= 1000 ? '1K' : String(v);
}

/**
 * Each tick number on its tick's ray, as near the tick as its glyphs (at `fs`, its font size in
 * viewBox units) can stand with a gap to it: the ray leaves the glyphs' box through its side at
 * the dial's sides, through its top or bottom near its top, so a wide number at the sides stands
 * further in than one at the top, and none touches its tick (r8 V-3).
 */
function placeLabels(svg, fs) {
  const h = DIGIT_H * fs;
  for (const t of svg.querySelectorAll('.spd-ticks text')) {
    const a = rad(Number(t.dataset.a));
    const w = t.textContent.length * DIGIT_W * fs;
    const reach = Math.min(w / 2 / Math.abs(Math.cos(a)), h / 2 / Math.abs(Math.sin(a)));
    const r = R - 8 - TICK_GAP - reach;
    t.setAttribute('x', n2(CX + r * Math.cos(a)));
    t.setAttribute('y', n2(CY + r * Math.sin(a) + h / 2));
  }
}

// The words under the hub: the needle turns from START to START + SWEEP, so under the hub a wedge
// of 2 × (START − 90)° is never crossed by it, its tail (10 units long) aside. The reading, the
// band word ("FAST") and the unit stand there, one under the other, never on the needle's way
// (r10 V-2). Their fonts in JetBrains Mono: digits and capitals 0.73 em tall, ascenders 0.77 em,
// descenders 0.24 em.
const READ_Y = CY + 33; // the reading's baseline: its digits' tops clear the needle's tail
const LINE_GAP = 3; // viewBox units between one line's glyphs and the next's
const CAP_H = 0.73;
const ASC_H = 0.77;
const DESC_H = 0.24;

/**
 * The band word and the unit under the reading, at `fs`, their font size in viewBox units (gauges
 * .spd-word, .spd-unit): the dial's box grows when the words grow past its height.
 */
function placeLines(svg, fs) {
  const word = READ_Y + LINE_GAP + CAP_H * fs;
  const unit = word + LINE_GAP + ASC_H * fs;
  svg.querySelector('.spd-word').setAttribute('y', n2(word));
  svg.querySelector('.spd-unit').setAttribute('y', n2(unit));
  const h = Math.max(DIAL_H, Math.ceil(unit + DESC_H * fs + 1));
  if (svg.viewBox.baseVal.height !== h) svg.setAttribute('viewBox', `0 0 220 ${h}`);
}

function needleShape(g) {
  // Drawn pointing right (0°) and rotated about the hub.
  el(
    'polygon',
    {
      class: 'spd-needle',
      points: `${CX - 10},${CY - 1.6} ${CX + R - 6},${CY} ${CX - 10},${CY + 1.6}`,
    },
    g,
  );
  el('circle', { class: 'spd-hub', cx: CX, cy: CY, r: 4.5 }, g);
}

// ---------- spring ----------

/** Lightly under-damped spring per channel; settles in ~0.6 s. Off under reduced motion. */
function springs(apply) {
  const s = new Map();
  let raf = 0;
  let last = 0;
  function frame(now) {
    // A frame's time stamp may precede the moment the spring was set: never step backwards.
    const step = (now - last) / 1000;
    const dt = step > 0 ? Math.min(0.032, step) : 0.016;
    last = now;
    let moving = false;
    for (const c of s.values()) {
      const a = 170 * (c.target - c.x) - 17 * c.v;
      c.v += a * dt;
      c.x += c.v * dt;
      if (Math.abs(c.target - c.x) > 1e-4 || Math.abs(c.v) > 1e-3) moving = true;
      else {
        c.x = c.target;
        c.v = 0;
      }
    }
    apply(s);
    raf = moving ? requestAnimationFrame(frame) : 0;
  }
  return {
    set(key, target) {
      const c = s.get(key) ?? { x: target, v: 0, target };
      c.target = target;
      s.set(key, c);
      if (still.matches) {
        c.x = target;
        c.v = 0;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        apply(s);
      } else if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    },
    /** Where a channel stands now (0 before its first target). */
    at: (key) => s.get(key)?.x ?? 0,
  };
}

// ---------- a route's option (route-gauge.js) ----------

const KIND_NOUN = { plan: 'plan', api: 'API model', endpoint: 'endpoint', rental: 'rental' };
/** The dial's words when an option has no speed: an endpoint the router never measured, else
 * an app plan or an API model whose provider publishes none. */
const noSpeedWords = (g) =>
  g.optionKind === 'endpoint' ? 'speed not measured' : 'speed not published';
const noSpeedText = (g) =>
  g.optionKind === 'endpoint'
    ? 'Speed not measured: no Hugging Face router measurement for this endpoint'
    : `Speed not published: no throughput figure for this ${KIND_NOUN[g.optionKind] ?? 'option'}`;
const sourceLink = (s) =>
  s?.url
    ? `<a href="${escHtml(s.url)}" target="_blank" rel="noopener">${escHtml(s.site ?? s.url)}</a>${s.checked ? `<span class="src-date">, ${escHtml(dayText(s.checked) ?? s.checked)}</span>` : ''}`
    : '';
/** Where a route option's speed comes from, as one line with its source link. */
export function routeSpeedHtml(g) {
  const s = g.speedSource;
  if (s.status === 'unpublished') return `<span class="src-k">${escHtml(noSpeedText(g))}</span>`;
  // An estimate's note names its basis first ("est. from 897 GB/s memory bandwidth; …").
  const what =
    s.status === 'measured' ? (s.note ?? 'measured') : (s.note?.split(';')[0] ?? 'estimated');
  const head = what.charAt(0).toUpperCase() + what.slice(1);
  return `<span class="src-k" data-how="${s.status}">${escHtml(head)}</span>${s.url ? `${NB}· ${sourceLink(s)}` : ''}`;
}
/** A route option's cost beside the gauge: the figure, then where it comes from. Phones show only
 * the short figure ("$0.52/1M out"), itself the link to its source, so the line stays one line. */
export function routeCostHtml(c) {
  const s = c.source;
  const src = s
    ? `<span class="cost-src">${NB}· <span class="cost-l">${escHtml(s.label)} </span>${sourceLink(s)}</span>`
    : '';
  const short = s
    ? `<a class="cost-short" href="${escHtml(s.url)}" target="_blank" rel="noopener" title="${escHtml(`${s.label}: ${s.site ?? s.url}${s.checked ? `, ${dayText(s.checked) ?? s.checked}` : ''}`)}">${escHtml(c.short)}</a>`
    : `<b class="cost-short">${escHtml(c.short)}</b>`;
  // An unknown cost says "cost unknown" itself.
  const key = c.amount == null ? '' : '<span class="cost-k">Cost </span>';
  return `${key}<b class="cost-long">${escHtml(c.text)}</b>${short}${src}`;
}
/**
 * A route option with no published speed: in place of an empty dial, what the rail's rows do not
 * show, drawn: where the words travel (your device, the vendor, where it keeps them, as its own
 * facts state it) and what the stated price comes to over a day, a month and a year of use (the
 * month's price ÷ 365/12 days and × 12; a token rate per thousand tokens and per million), each
 * with its source (route-gauge.js routeCost `ladder`).
 */
export function routeCardHtml(g) {
  const src = (s) =>
    s?.url
      ? `<span class="spd-card-src"><a href="${escHtml(s.url)}" target="_blank" rel="noopener">${escHtml(s.site ?? s.url)}</a>${s.checked ? `<span class="spd-card-date">checked ${escHtml(dayText(s.checked) ?? s.checked)}</span>` : ''}</span>`
      : '';
  const row = (k, v) => `<div class="spd-card-r"><dt>${k}</dt><dd>${v}</dd></div>`;
  const stop = (words, known = true) =>
    `<li class="spd-path-n"${known ? '' : ' data-unknown'}>${escHtml(words)}</li>`;
  const path =
    `<ol class="spd-path">${stop(g.optionKind === 'plan' ? 'You, in the app' : 'Your code')}` +
    `${stop(g.vendor ?? 'the vendor')}` +
    `${g.where ? stop(`kept: ${g.where.text}`) : stop('kept: location not stated', false)}</ol>` +
    src(g.where?.source);
  const c = g.cost;
  // The steps as route-gauge.js works them out (one day count, estimates rounded, units.js).
  const step = (s) => `<li class="spd-ladder-n"><b>${escHtml(s.text)}</b> ${escHtml(s.per)}</li>`;
  const ladder =
    c.amount == null || !c.ladder?.length
      ? `<span class="spd-card-unk">${escHtml(c.text)}</span>`
      : `<ol class="spd-ladder">${c.ladder.map(step).join('')}</ol>`;
  // "Where / your words go": the label breaks after its question word, never after "your".
  return row('Where your\u00a0words\u00a0go', path) + row('Over time', `${ladder}${src(c.source)}`);
}
/** The dial's caption in parts ("RTX 5090", "llama.cpp", "32K × 1"): a line breaks between two
 *  parts and never ends on a separator (gauges.css). */
const labelHtml = (label) =>
  `<span class="spd-lw">${String(label)
    .split(/\s·\s/)
    .filter(Boolean)
    .map((p) => `<span class="spd-lp">${escHtml(p)}</span>`)
    .join('')}</span>`;

// ---------- speedometer ----------

/**
 * Mount a speedometer in `host`. update(result, { label, concurrency }) redraws it from one
 * capacityOf() result (null = nothing known yet).
 */
export function createSpeedometer(host) {
  const root = document.createElement('div');
  root.className = 'spd';
  root.dataset.state = 'unknown';
  // Rows marked vb-adv show in advanced mode only (gauges.css): simple keeps the dial, its est.
  // label and the verdict under it.
  root.innerHTML =
    `<div class="spd-head"><span class="spd-label"></span><span class="spd-est" aria-hidden="true">est.</span></div>` +
    `<div class="spd-dial"></div>` +
    `<div class="spd-depth vb-adv" aria-hidden="true"></div>` +
    `<div class="spd-agg vb-adv" aria-hidden="true"></div>` +
    `<div class="spd-mem vb-adv" aria-hidden="true"><div class="spd-mem-bar"><i class="spd-mem-w"></i><i class="spd-mem-kv"></i></div>` +
    `<span class="spd-mem-text"></span></div>` +
    `<div class="spd-foot vb-adv" aria-hidden="true"></div>`;
  host.append(root);
  // Phones while a question is open (gauges.css): the dial gives way to one line, the speed and
  // the verdict side by side.
  const mini = document.createElement('p');
  mini.className = 'spd-mini';
  root.after(mini);
  // The plain verdict (fits / tight / doesn't fit), outside the meter so it is read as text.
  const verdict = document.createElement('p');
  verdict.className = 'spd-verdict';
  mini.after(verdict);
  // The measured speed of the same build, with its source link, outside the meter (a meter's
  // children are presentational, and the link must stay reachable).
  const meas = document.createElement('p');
  meas.className = 'spd-meas vb-adv';
  meas.hidden = true;
  verdict.after(meas);
  // A route's option (route-gauge.js): where its speed comes from and what it costs, each with
  // its source link, outside the meter for the same reason.
  const src = document.createElement('p');
  src.className = 'spd-src';
  src.hidden = true;
  meas.after(src);
  const cost = document.createElement('p');
  cost.className = 'spd-cost';
  cost.hidden = true;
  src.after(cost);
  // A route option with no published speed (routeCardHtml): its card stands where the dial was.
  const card = document.createElement('dl');
  card.className = 'spd-card';
  card.hidden = true;
  root.after(card);

  // The whole dial and its words inside the box (ui-walk gauge): the unit sits under the arc's
  // ends, clear of them, never on the line between them.
  const svg = el('svg', {
    viewBox: `0 0 220 ${DIAL_H}`,
    class: 'spd-svg',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  root.querySelector('.spd-dial').append(svg);
  // The dial's words stay at least 12 px on screen however small the dial is drawn: --spd-k is
  // viewBox units per screen px (gauges.css scales its text by it when above 1); the tick numbers
  // then stand clear of their ticks at that size.
  new ResizeObserver(([e]) => {
    const w = e.contentRect.width;
    if (w <= 0) return;
    svg.style.setProperty('--spd-k', (220 / w).toFixed(3));
    const fs = TICK_FONT * Math.max(1, 220 / w);
    placeLabels(svg, fs);
    placeLines(svg, fs);
    clearOfReading();
  }).observe(svg);
  const defs = el('defs', {}, svg);
  const glow = el(
    'filter',
    {
      id: `spd-glow-${Math.random().toString(36).slice(2, 8)}`,
      x: '-50%',
      y: '-50%',
      width: '200%',
      height: '200%',
    },
    defs,
  );
  el('feGaussianBlur', { stdDeviation: '2.2', result: 'b' }, glow);
  const merge = el('feMerge', {}, glow);
  el('feMergeNode', { in: 'b' }, merge);
  el('feMergeNode', { in: 'SourceGraphic' }, merge);
  const glowUrl = `url(#${glow.id})`;

  drawFace(svg);
  // Measured speed on the dial: a diamond outside the track (shape, not colour alone).
  const measMark = el('path', { class: 'spd-meas-mark', d: '' }, svg);
  const range = el('path', { class: 'spd-range' }, svg);
  const ring = el('path', { class: 'spd-ring', filter: glowUrl }, svg);
  const value = el('path', { class: 'spd-value', filter: glowUrl }, svg);
  const needle = el('g', { class: 'spd-needle-g', filter: glowUrl }, svg);
  needleShape(needle);
  const big = el('text', { class: 'spd-num', x: CX, y: READ_Y, 'text-anchor': 'middle' }, svg);
  const unit = el('text', { class: 'spd-unit', x: CX, 'text-anchor': 'middle' }, svg);
  const word = el('text', { class: 'spd-word', x: CX, 'text-anchor': 'middle' }, svg);
  placeLines(svg, TICK_FONT);

  const labelEl = root.querySelector('.spd-label');
  const memW = root.querySelector('.spd-mem-w');
  const memKv = root.querySelector('.spd-mem-kv');
  const memBar = root.querySelector('.spd-mem-bar');
  const memText = root.querySelector('.spd-mem-text');
  const foot = root.querySelector('.spd-foot');
  const ringText = root.querySelector('.spd-agg');
  const depthText = root.querySelector('.spd-depth');
  const estTag = root.querySelector('.spd-est');
  const memRow = root.querySelector('.spd-mem');

  // The digits: the estimate (shownTps), the number on screen (null while it shows ? or ✕) and
  // where the last move started. They run from the settled number on screen to the new estimate
  // as the needle travels, never from a spring's start state or past either end (QA 57).
  let shownTps = null;
  let digits = null;
  let fromTps = null;
  let fromF = 0;
  // A wide reading (a range, "23.4–25.6") reaches the dial's end numbers: those it would touch
  // step aside while it shows, so "1" and "1K" never read as part of it (r10 V-2).
  const READING_GAP = 3; // viewBox units kept between the reading and a tick number
  let readFor = '';
  function clearOfReading() {
    const key = `${big.textContent}|${svg.style.getPropertyValue('--spd-k')}`;
    if (key === readFor || !svg.isConnected) return;
    readFor = key;
    let b;
    try {
      b = big.getBBox();
    } catch {
      return; // not laid out yet
    }
    for (const t of svg.querySelectorAll('.spd-ticks text')) {
      t.removeAttribute('visibility');
      if (!b.width) continue;
      const r = t.getBBox();
      const near =
        r.x < b.x + b.width + READING_GAP &&
        r.x + r.width > b.x - READING_GAP &&
        r.y < b.y + b.height + READING_GAP &&
        r.y + r.height > b.y - READING_GAP;
      if (near) t.setAttribute('visibility', 'hidden');
    }
  }
  const spring = springs((s) => {
    const n = s.get('needle');
    const f = n?.x ?? 0;
    needle.setAttribute('transform', `rotate(${n2(angleOf(f))} ${CX} ${CY})`);
    value.setAttribute('d', f > 0.002 ? arc(0, f, R) : '');
    const g = s.get('ring')?.x ?? 0;
    ring.setAttribute('d', g > 0.002 ? arc(0, g, RING, ringAngleOf) : '');
    if (shownTps != null) {
      const span = (n?.target ?? 0) - fromF;
      const t =
        fromTps > 0 && shownTps > 0 && Math.abs(span) > 1e-6
          ? Math.min(1, Math.max(0, (f - fromF) / span))
          : 1;
      digits = t > 0.999 ? shownTps : fromTps * (shownTps / fromTps) ** t;
      big.textContent = fmtTps(digits);
      clearOfReading();
    }
  });

  function update(
    r,
    { label = '', concurrency = r?.concurrency ?? null, ttft = null, span = null } = {},
  ) {
    // A route's option (route-gauge.js): measured, estimated or not published, never a guess.
    const route = r?.kind === 'route' ? r : null;
    const how = route?.speedSource.status ?? 'estimated';
    const band = bandOf(r);
    const state = !r ? 'unknown' : band === 'none' ? 'none' : band === 'unknown' ? 'unknown' : 'ok';
    root.dataset.state = state;
    root.dataset.band = band;
    root.dataset.kind = route ? 'route' : 'build';
    root.dataset.how = how;
    estTag.textContent =
      how === 'measured' ? 'measured' : how === 'unpublished' ? 'unknown' : 'est.';
    labelEl.innerHTML = label ? labelHtml(label) : '';
    labelEl.title = label;
    memRow.hidden = Boolean(route);

    const per = state === 'ok' ? r.perStreamTps : null;
    const agg = state === 'ok' ? r.aggregateTps : null;
    // Until the engine or the RAM is said, the machine's card reads a range (providers.js
    // buildSpeedSpanOf): the dial reads the same range, its needle on this build's figure (DEP-5).
    const spanned =
      per != null && !route && span && fmtTps(span.min) !== fmtTps(span.max) ? span : null;
    const perText = spanned
      ? `${fmtTps(spanned.min)}–${fmtTps(spanned.max)}`
      : per != null
        ? fmtTps(per)
        : null;
    root.dataset.span = String(Boolean(spanned));
    // A new estimate starts from the number on screen and the needle where it stands.
    fromTps = per != null ? digits : null;
    fromF = spring.at('needle');
    shownTps = spanned ? null : per;
    if (per == null || spanned) {
      digits = null;
      big.textContent = spanned ? perText : state === 'none' ? '✕' : route ? '—' : '?';
    }
    clearOfReading();
    // Per session with every asked session busy, or each user at a mix's busy times
    // (providers.js figuresOf / mixFiguresOf `speedKey` 'many', 'busy').
    const each = r?.speedKey === 'many' || r?.speedKey === 'busy';
    unit.textContent =
      per != null
        ? how === 'measured'
          ? 'tok/s measured'
          : each
            ? 'tok/s each'
            : 'tok/s per stream'
        : state === 'none'
          ? "doesn't fit"
          : route
            ? noSpeedWords(route)
            : 'speed unknown';
    word.textContent = state === 'ok' ? BAND_LABEL[band] : '';
    // Several models or users: the busy streams at the percentile; else the sessions asked.
    const streams = r?.busyStreams ?? concurrency;
    const many = streams != null && streams > 1;
    const busyWords =
      r?.busyStreams != null
        ? `${streams}${NB}busy streams (p${Math.round((r.percentile ?? 0.95) * 100)})`
        : `${streams}${NB}sessions`;
    const idle = agg === 0 && r?.busyStreams === 0;
    ringText.textContent = idle
      ? `idle at p${Math.round((r.percentile ?? 0.95) * 100)}${r.aggregateTpsBusy != null ? `${NB}· busy: Σ${NB}${fmtTps(r.aggregateTpsBusy)}${NB}tok/s` : ''}`
      : agg != null && many
        ? `Σ${NB}${fmtTps(agg)}${NB}tok/s${NB}· ${busyWords}`
        : '';
    spring.set('needle', per != null ? fracOf(per, DECADES) : 0);
    spring.set('ring', agg != null && many ? fracOf(agg, RING_DECADES) : 0);
    // The headline is a conversation's start; the low end is the window filled (a dim arc from
    // there up to the needle, and one line under the dial).
    const full = per != null ? (r.speed?.full ?? null) : null;
    const filled = r?.speed ? fmtTokens(r.speed.fullTokens) : '';
    const drops = full != null && full < per * 0.99 && fmtTps(full) !== fmtTps(per);
    range.setAttribute(
      'd',
      spanned
        ? arc(fracOf(spanned.min, DECADES), fracOf(spanned.max, DECADES), R + 4)
        : drops
          ? arc(fracOf(full, DECADES), fracOf(per, DECADES), R + 4)
          : '',
    );
    // Each user at busy times (several models or users): labelled beside the headline.
    const busy = per != null && r.busyTps != null ? r.busyTps : null;
    const pct = `p${Math.round((r?.percentile ?? 0.95) * 100)}`;
    depthText.textContent = [
      spanned ? spanWords(spanned.over) : '',
      drops
        ? `at the start${NB}· ↓${NB}${fmtTps(full)} with ${filled}${NB}filled`
        : per != null && (r.speed || busy != null)
          ? 'at the start of a conversation'
          : '',
      busy != null ? `busy times ${fmtTps(busy)}${NB}per user (${pct})` : '',
      // One conversation alone, said as that beside the per-session figure.
      each && r.aloneTps != null ? `one chat alone ${fmtTps(r.aloneTps)}` : '',
    ]
      .filter(Boolean)
      .join(`${NB}· `);

    // Memory bar: weights, then KV cache + engine overhead, against the machine's memory.
    const m = r?.memory;
    const cap = m?.capacityGb;
    if (m && cap > 0 && m.usedGb != null) {
      const w = Math.min(1, (m.weightsGb ?? 0) / cap);
      const rest = Math.max(0, Math.min(1, m.usedGb / cap) - w);
      memW.style.width = `${(w * 100).toFixed(1)}%`;
      memKv.style.width = `${(rest * 100).toFixed(1)}%`;
      // Unified memory: the GPU may use only a share of it; tick where that share ends.
      const pool = m.poolGb != null && m.poolGb < cap ? m.poolGb / cap : null;
      memBar.style.setProperty('--pool', pool != null ? `${(pool * 100).toFixed(1)}%` : '');
      memBar.dataset.pool = String(pool != null);
      const over = m.usedGb > cap || (!r.fits && MEMORY_CODES.has(r.reasonCode));
      root.dataset.over = String(over);
      const each = r.machines > 1 ? ' each' : '';
      // A miss shows what the build would need, not a placement that cannot happen (QA 54).
      const need = neededText(m) ?? `?${NB}GB`;
      const off = m.offloadedGb > 0 ? `${NB}· ${fmtGb(m.offloadedGb)}${NB}GB in RAM` : '';
      const room =
        m.poolGb != null && m.poolGb < cap
          ? `${fmtGb(m.poolGb)}${NB}GB usable`
          : `${fmtGb(cap)}${NB}GB`;
      // Unified memory: the GPU's usable share is the denominator, the whole memory said apart.
      const shared = m.poolGb != null && m.poolGb < cap;
      memText.textContent = over
        ? `needs ${need}${NB}· ${room}${each}`
        : shared
          ? `${fmtGb(m.usedGb)}${NB}/${NB}${fmtGb(m.poolGb)}${NB}GB usable${NB}· ${fmtGb(cap)}${NB}GB total${each}${off}`
          : `${fmtGb(m.usedGb)}${NB}/${NB}${fmtGb(cap)}${NB}GB${each}${off}`;
    } else {
      memW.style.width = '0%';
      memBar.dataset.pool = 'false';
      memKv.style.width = '0%';
      root.dataset.over = 'false';
      memText.textContent = cap > 0 ? `?${NB}/${NB}${fmtGb(cap)}${NB}GB` : 'memory ?';
    }

    const bits = [];
    if (state === 'ok' && r.bound) bits.push(`limited by ${BOUND_LABEL[r.bound] ?? r.bound}`);
    if (state === 'ok' && (r.confidence ?? route?.speedSource.confidence) === 'low')
      bits.push('low-confidence estimate');
    // The line under the dial names the basis; the foot adds the rest of the note (the card's
    // bandwidth source, e.g. "H200 SXM and H200 NVL: 4.8 TB/s").
    const more = route?.speedSource.note?.split(';').slice(1).join(';').trim();
    if (more) bits.push(more);
    const kvTip = r?.kvSuggestion;
    if (kvTip?.fullTps?.[1] != null)
      bits.push(`${kvTip.bits}-bit KV cache: ${fmtTps(kvTip.fullTps[1])}${NB}when full`);
    if (state !== 'ok' && r?.reason) bits.push(r.reason);
    if (r?.powerW != null) bits.push(`${Math.round(r.powerW)}${NB}W`);
    const rate = usd(r?.electricityUsdPerHour);
    // Every running cost names its electricity basis ("home rate", "business rate × PUE 1.52").
    if (rate) bits.push(`${rate}/h at ${r.electricityBasis ?? 'home rate'}`);
    // Time to first token for the stated prompt (wow6): estimate, and a public run where one exists.
    const first = state === 'ok' && ttft ? ttftText(ttft) : null;
    if (first) bits.push(first.short);
    foot.textContent = bits.join(`${NB}· `);
    foot.title = foot.textContent;

    // Measured: the public run closest to this build (measured.js), beside the estimate.
    const mz = state === 'ok' ? (r.measured ?? null) : null;
    meas.hidden = !mz;
    measMark.setAttribute('d', mz ? diamondAt(fracOf(mz.tps, DECADES)) : '');
    if (mz) meas.innerHTML = measuredHtml(mz);
    src.hidden = !route;
    cost.hidden = !route;
    // No speed to point at: the card replaces the dial, and holds the cost and its source.
    const carded = Boolean(route) && how === 'unpublished';
    root.dataset.card = String(carded);
    card.hidden = !carded;
    if (route) {
      src.innerHTML = routeSpeedHtml(route);
      cost.innerHTML = routeCostHtml(route.cost);
      cost.title = route.cost.note;
    }
    if (carded) card.innerHTML = routeCardHtml(route);

    // The plain verdict: icon and words; its tone class (t-ok, t-warn, t-bad, t-m) is the one the
    // result summary's verdict line has (schema.json views.complete), never colour alone.
    const v = fitVerdict(r);
    verdict.hidden = !r || Boolean(route);
    verdict.dataset.fit = v.key;
    verdict.innerHTML = `<span class="spd-v-ic t-${v.tone}" aria-hidden="true">${v.icon}</span><span>${termify(v.text)}</span>`;
    mini.innerHTML =
      per != null
        ? `<b>${perText}</b>${NB}${termHtml('tok/s', 'tokens_per_second')} ${how === 'measured' ? '<span class="spd-est" data-how="measured">measured</span>' : termHtml('est.', 'estimate', 'spd-est')}`
        : state === 'none'
          ? ''
          : route
            ? noSpeedWords(route)
            : 'speed unknown';

    // Text alternative: one sentence with everything the dial shows.
    const say = [];
    if (route) {
      const s = route.speedSource;
      if (state === 'ok' && how === 'measured')
        say.push(`${fmtTps(per)} tokens per second (${BAND_LABEL[band]}), ${s.note ?? 'measured'}`);
      else if (state === 'ok')
        say.push(
          `Estimated ${fmtTps(per)} tokens per second per stream (${BAND_LABEL[band]})${s.note ? `, ${s.note}` : ''}`,
        );
      else say.push(noSpeedText(route));
      if (agg != null && many)
        say.push(`${fmtTps(agg)} tokens per second in total for ${busyWords}`);
      const price = route.cost;
      say.push(
        price.amount == null
          ? price.text
          : `cost ${price.text}${price.note ? ` (${price.note})` : ''}`,
      );
    } else if (state === 'ok') {
      say.push(
        `Estimated ${spanned ? `${fmtTps(spanned.min)} to ${fmtTps(spanned.max)}` : fmtTps(per)} tokens per second per stream at the start of a conversation (${BAND_LABEL[band]})${spanned ? `, ${spanWords(spanned.over)}` : ''}`,
      );
      if (drops)
        say.push(`dropping to about ${fmtTps(full)} when a ${filled} conversation is full`);
      if (busy != null)
        say.push(`about ${fmtTps(busy)} per user at busy times (${pct}), estimated`);
      if (agg != null && many)
        say.push(`${fmtTps(agg)} tokens per second in total for ${busyWords}`);
      if (first) say.push(first.long);
      if (r.bound) say.push(`limited by ${BOUND_LABEL[r.bound] ?? r.bound}`);
      if (r.confidence === 'low') say.push('a low-confidence estimate for this class of machine');
      if (mz) say.push(measuredWords(mz));
    } else if (state === 'none') say.push(`Does not fit${r?.reason ? `: ${r.reason}` : ''}`);
    else say.push(`Speed unknown${r?.reason ? `: ${r.reason}` : ''}`);
    if (m?.usedGb != null && cap > 0) say.push(`memory ${memText.textContent} (estimate)`);
    if (r?.powerW != null) say.push(`about ${Math.round(r.powerW)} watts`);
    if (rate) say.push(`${rate} electricity per hour`);
    say.push(`minimum usable speed ${A.minUsableTps} tokens per second`);
    const text = `${label ? `${label}: ` : ''}${say.join(', ')}.`;
    if (state === 'ok') {
      root.setAttribute('role', 'meter');
      root.setAttribute('aria-valuemin', '0');
      root.setAttribute('aria-valuemax', String(10 ** DECADES));
      root.setAttribute(
        'aria-valuenow',
        String(Math.round(Math.min(per, 10 ** DECADES) * 10) / 10),
      );
      root.setAttribute('aria-valuetext', text);
      root.setAttribute(
        'aria-label',
        route && how === 'measured' ? 'Measured speed' : 'Estimated speed per stream',
      );
    } else {
      root.setAttribute('role', 'img');
      for (const a of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext'])
        root.removeAttribute(a);
      root.setAttribute('aria-label', text);
    }
  }

  update(null);
  return { el: root, update };
}
