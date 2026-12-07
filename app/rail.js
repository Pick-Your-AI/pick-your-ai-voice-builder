// Option rail: the open question's options as small drawn tiles beside the bench. Each tile draws
// what it stands for (model size, memory capacity, bits and memory use, context cost) with a word
// or two; the full facts open on demand (hover, keyboard focus, the I key, long-press or the info
// button). Rendering is keyed: tiles that stay morph in place, new ones come in one by one,
// removed ones leave fast.

import { ICONS, iconSvg } from './icons.js';
import { chipText, gbOf, legCostWords, legsBlockedOnDevice, machineName } from './rail-words.js';
import {
  KIND_WORD,
  ROUTE_WORD,
  NO_RECORDS,
  actionSlot,
  costSources,
  costText,
  dataClassWord,
  evidenceFor,
  evidenceSources,
  facilityText,
  factSources,
  factValue,
  goodFor,
  keyFacts,
  licenseText,
  loadCaseText,
  plainValue,
  privacyLines,
  labelOf,
  privacySources,
  privacyText,
  reqWord,
  requirementRows,
  restrictedClass,
  seatRuleText,
  shareText,
  wantedRequirements,
  statusWord,
  subtitleOf,
  sourceButton,
  sourcePop,
} from './candidate-view.js';
import { SLOT, SLOTS, phrases } from './domain.js';

const WIDE = '(min-width: 1200px) and (orientation: landscape)';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const wideMedia = matchMedia(WIDE);
const LEAVE_MS = 130;
const LONG_PRESS_MS = 450;

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const NUM = /(\d[\d,]*(?:\.\d+)?)/;
const num = (s) => {
  const m = NUM.exec(s ?? '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
};
// "32.0 of 32.0 GB", "19.7 of 32 GB": a used/capacity pair, drawn as a gauge.
const ofGb = (s) => {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(?:GB\s*)?of\s*(\d[\d,]*(?:\.\d+)?)\s*GB/i.exec(s ?? '');
  return m ? clamp(Number(m[1].replace(/,/g, '')) / Number(m[2].replace(/,/g, ''))) : null;
};
const fmt = (x) => (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en');
const KV = /^([^:]{1,28}):\s+(.+)$/;
// Status text starts with its own shape (✓ fits, ◐ partly, ✗ does not, ? unknown); the tone
// colour only repeats it.
const SHAPES = { ok: '✓', warn: '◐', bad: '✗', m: '?' };
const shapeOf = (status) => {
  const first = [...String(status[1] ?? '')][0];
  return '✓◐✗?'.includes(first) ? first : (SHAPES[status[0]] ?? '•');
};
const toneOf = (cls) =>
  ['ok', 'warn', 'bad'].find((t) => String(cls).split(' ').includes(t)) ?? 'm';

// The demo's line icons (icons.js), placed inside a glyph's 48×48 drawing.
const icon = (id, x, y, s) =>
  ICONS[id]
    ? `<svg class="g-ic" x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 24 24">${ICONS[id]}</svg>`
    : '';
const glyph = (inner) =>
  `<svg class="g" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><circle class="g-orb" cx="24" cy="24" r="23"/>${inner}</svg>`;
const STAR =
  '<svg class="mk-ic" viewBox="0 0 12 12"><path d="M6 1l1.5 3.2 3.5.4-2.6 2.4.7 3.5L6 8.8 2.9 10.5l.7-3.5L1 4.6l3.5-.4z"/></svg>';
const DOT = '<svg class="mk-ic" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4"/></svg>';

// The steps the model chart (pareto.js) can stand in for, and the Chart / List switch under the
// first of their questions on screen (`group.picker`: the view in use). The switch's actions
// ("pareto:chart", "pareto:list") change only the view, never the build (app.js).
const PICKER_SLOTS = new Set(['family', 'model']);
function pickerSwitch(group) {
  const mode = group.picker;
  if (!mode) return '';
  const k = esc(group.key);
  const btn = (m, icon, word) =>
    `<button type="button" class="ra rg-vb" data-key="pv-${k}-${m}" data-action="pareto:${m}" aria-pressed="${m === mode}">${iconSvg(icon, 16)}<span>${word}</span></button>`;
  return (
    `<div class="rg-view" role="group" aria-label="Show the models as" data-key="pv-${k}" data-adv>` +
    btn('list', 'simpler', 'List') +
    btn('chart', 'chart', 'Compare on a chart') +
    `</div>` +
    (mode === 'chart'
      ? `<p class="rg-note" data-key="pv-${k}-n" data-adv>Each point on the chart is a model: quality against price or memory. Pick one there, or go back to the list.</p>`
      : '')
  );
}

// ---------- glyphs: the picture carries the number, the words wait in the details ----------

/** Capacity ring: log-scaled against the largest option shown, number in the middle. */
function ringGlyph(gb, max, badge) {
  const f = clamp(Math.log2(gb / 4) / Math.log2(Math.max(max, 8) / 4), 0.04, 1);
  return glyph(
    `<circle class="g-track" cx="24" cy="24" r="18"/>` +
      `<circle class="g-arc" cx="24" cy="24" r="18" pathLength="100" transform="rotate(-90 24 24)" style="stroke-dasharray:${(f * 100).toFixed(1)} 100"/>` +
      `<text class="g-num" x="24" y="22">${esc(fmt(gb))}</text><text class="g-unit" x="24" y="32">GB</text>` +
      (badge ? `<circle class="g-badge" cx="38" cy="38" r="8"/>${icon(badge, 32, 32, 12)}` : ''),
  );
}

// Parameter scale for the model glyph: 1 B at the centre, ~3 T at the rim (log10).
const paramR = (b) => 5 + 17 * clamp(Math.log10(Math.max(b, 1)) / Math.log10(3000));

/** Model size: faint rings per decade (1 B, 10 B, 100 B, 1 T), a disc out to the parameter
 *  count; a mixture of experts gets a dashed rim and a solid core with the active share's area. */
function modelGlyph({ params, active, moe }) {
  if (params == null) return glyph(icon('model', 12, 12, 24));
  const r = paramR(params);
  let s = [1, 10, 100, 1000]
    .filter((d) => d <= params)
    .map((d) => `<circle class="g-decade" cx="24" cy="24" r="${paramR(d).toFixed(1)}"/>`)
    .join('');
  s += `<g transform="translate(24 24)"><circle class="g-size g-scale${moe ? ' is-moe' : ''}" r="1" style="transform:scale(${r.toFixed(2)})"/>`;
  if (active) {
    const core = Math.max(1.6, r * Math.sqrt(clamp(active / params)));
    s += `<circle class="g-core g-scale" r="1" style="transform:scale(${core.toFixed(2)})"/>`;
  }
  return glyph(`${s}</g>`);
}

/** Bits as stacked plates (one per 2 bits) beside a GPU memory gauge, with the reserve line and a
 *  thin RAM gauge when part of the model spills into system RAM. Without memory figures (an
 *  "Also fits" chip) only the plates are drawn. */
function recipeGlyph(r) {
  const bits = r.bits;
  const gauge = r.memFrac != null;
  let s = '';
  if (bits) {
    const n = clamp(Math.round(bits / 2), 1, 8);
    const step = Math.min(4, 26 / n);
    const x = gauge ? 6 : 15;
    for (let i = 0; i < n; i++)
      s += `<rect class="g-plate" x="${x}" y="${(39.5 - i * step).toFixed(1)}" width="${gauge ? 14 : 18}" height="${Math.min(2.6, step - 0.8).toFixed(1)}" rx="1.2"/>`;
  }
  if (!gauge) return glyph(s);
  const g = (x, w, f, cls) =>
    `<rect class="g-gauge" x="${x}" y="15" width="${w}" height="27" rx="${w / 2}"/>` +
    `<rect class="g-fill g-vgrow ${cls}" x="${x}" y="15" width="${w}" height="27" rx="${w / 2}" style="transform:scaleY(${clamp(f).toFixed(3)})"/>`;
  s += g(23, 7, r.memFrac, '');
  if (r.reserveFrac != null) {
    const y = (42 - 27 * clamp(r.reserveFrac)).toFixed(1);
    s += `<line class="g-reserve" x1="21" x2="32" y1="${y}" y2="${y}"/>`;
  }
  if (r.ramFrac) s += g(32.5, 3.5, Math.max(r.ramFrac, 0.06), 'is-warn');
  return glyph(s);
}
// The option tiles only have the version's words ("8-bit GGUF"); the view model carries no bits.
const bitsOf = (text) => num(/(\d+)\s*-?\s*bit/i.exec(text ?? '')?.[1]);

// ---------- per-row badges (wow3): speed and fit of each option for the chosen model ----------
// capacity.js reason codes that mean "does not fit in memory" (a split option's miss).
const SPLIT_MISS = new Set(['too_big', 'no_offload', 'concurrency']);
// Fit enums (estimator placements) as short badge words: shape first, the tone repeats it.
const FIT_BADGE = {
  gpu: ['ok', '✓', 'fits on GPU'],
  unified: ['ok', '✓', 'fits'],
  offload: ['warn', '◐', 'part in RAM'],
  none: ['bad', '✗', 'too big'],
  beside_none: ['bad', '✗', 'no room next to the other model'],
  depends_ram: ['m', '?', 'depends on RAM'],
  unknown: ['m', '?', 'fit unknown'],
};
// The same fits, said for a version or context next to the models already on the machine.
const BESIDE_BADGE = {
  gpu: 'fits next to the other model',
  unified: 'fits next to the other model',
  offload: 'next to the other model: part in RAM',
  none: 'no room next to the other model',
  beside_none: 'no room next to the other model',
  unknown: 'fit next to the other model unknown',
};
const fmtTps = (x) => (x >= 100 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en');
/**
 * A row's badge from the option's own fields: { tps, measured, fit, beside, fastest }. Speed is
 * one conversation at its start (the headline, est.); a public run of the same build is marked.
 */
function badgeHtml(b) {
  if (!b) return { html: '', words: '' };
  const parts = [];
  const words = [];
  if (b.tps != null) {
    parts.push(`<span class="rt-bs">~${esc(fmtTps(b.tps))} tok/s</span>`);
    words.push(`about ${fmtTps(b.tps)} tokens a second at a conversation's start, estimated`);
  }
  // A context's cost in speed: the same conversation once its window is full (labelled).
  if (b.full != null && b.tps != null && b.full < b.tps * 0.98) {
    parts.push(`<span class="rt-bfull">↓ ${esc(fmtTps(b.full))} when full</span>`);
    words.push(`about ${fmtTps(b.full)} when the window is full`);
  }
  if (b.measured?.tps != null) {
    parts.push(`<span class="rt-bm">◆ ${esc(fmtTps(b.measured.tps))} measured</span>`);
    words.push(
      `measured ${fmtTps(b.measured.tps)}${b.measured.match === 'near' ? ' on a near build' : ''}`,
    );
  }
  const fit = b.fit && FIT_BADGE[b.fit];
  if (fit) {
    const w = (b.beside && BESIDE_BADGE[b.fit]) || fit[2];
    parts.push(`<span class="rt-bf t-${fit[0]}">${fit[1]} ${esc(w)}</span>`);
    words.push(w);
  }
  if (b.blocked) {
    parts.push(`<span class="rt-bf t-bad">✗ blocked</span>`);
    words.push('blocked: your words must stay on this device');
  }
  if (b.fastest) {
    parts.push(`<span class="rt-bx">fastest</span>`);
    words.push('the fastest here');
  }
  return parts.length
    ? { html: `<span class="rt-b">${parts.join('')}</span>`, words: sentences(words) }
    : { html: '', words: '' };
}

/** Context: a bubble whose area is the KV cache it adds, against the largest option shown. */
function bubbleGlyph(gb, max) {
  const r = 4 + 15 * Math.sqrt(clamp(gb / (max || gb || 1)));
  return glyph(
    `<g transform="translate(24 24)"><circle class="g-size g-scale" r="1" style="transform:scale(${r.toFixed(2)})"/></g>`,
  );
}

/** Units of a scale-out build: one cell per GPU or machine, the count underneath. */
function countGlyph(n, iconId) {
  const count = Math.max(1, Math.min(8, Math.round(Number(n) || 1)));
  if (count === 1)
    return glyph(`${icon(iconId, 14, 8, 20)}<text class="g-num" x="24" y="37">×1</text>`);
  const cols = Math.min(count, 4);
  const rows = Math.ceil(count / cols);
  const w = cols * 7 + (cols - 1) * 2;
  const y0 = rows === 1 ? 15 : 10;
  let s = '';
  for (let i = 0; i < count; i++)
    s += `<rect class="g-cell" x="${24 - w / 2 + (i % cols) * 9}" y="${y0 + Math.floor(i / cols) * 11}" width="7" height="9" rx="1.5"/>`;
  return glyph(`${s}<text class="g-num" x="24" y="37">×${count}</text>`);
}

const iconGlyph = (id) => glyph(icon(id, 12, 12, 24));
/** A choice's first character, or its whole leading number ("10 hours", "200 at once"): a first
 *  digit alone would draw 10, 100 and 1,000 the same. */
const letterGlyph = (label) => {
  const s = String(label ?? '').trim();
  const n = /^\d[\d,]*(?:\.\d+)?/.exec(s)?.[0];
  const t = n ?? [...s][0] ?? '?';
  return glyph(
    `<text class="g-letter${t.length > 2 ? ' is-long' : ''}" x="24" y="24">${esc(t)}</text>`,
  );
};
/** Words joined as sentences, without doubling a full stop a part already ends with ("est."). */
const sentences = (parts) =>
  parts
    .filter(Boolean)
    .map((s) => String(s).replace(/\.+$/, ''))
    .join('. ');
/** A name that starts with "Your" reads inside a sentence ("to your own server"). */
const lcYour = (s) => String(s ?? '').replace(/^Your\b/, 'your');
/** A pick in short form, for its step chip and "Keep …": without a "Kind: " lead-in; a version
 *  without its placement ("2-bit GGUF", the rest in the chip's tooltip). */
const SHORT_FIRST = new Set(['recipe']);
const shortPick = (label, slot = '') => {
  const s = String(label ?? '').replace(/^[^:]{1,16}:\s+/, '');
  return SHORT_FIRST.has(slot) ? s.split(' · ')[0] : s;
};
const cap = (s) => String(s ?? '').replace(/^./, (ch) => ch.toUpperCase());
/** A step's short name ("Machine"): phrasebook step.name.<slot>, else its schema label. */
const stepName = (slot) =>
  phrases.has(`step.name.${slot}`)
    ? phrases.say(`step.name.${slot}`)
    : cap(SLOT(slot)?.label ?? slot);
const slotOrder = (id) => SLOTS.findIndex((s) => s.id === id);
const CHEV = (d) =>
  `<svg class="pg-ic" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
/** A part's title without its kind in front ("Engine: llama.cpp", "Context 128K" under Context). */
const bareTitle = (title, kind) => {
  const t = String(title ?? '');
  if (!kind) return t;
  const k = kind.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return t.replace(new RegExp(`^${k}\\s*:?\\s+`, 'i'), '') || t;
};
/** Show all's kinds of machine (catalog `word`; a laptop by its drawing), in tab order. */
const MACHINE_KIND = {
  Mac: 'mac',
  desktop: 'pc',
  workstation: 'workstation',
  laptop: 'laptop',
  'mini PC': 'mini',
  server: 'server',
  phone: 'phone',
  iPhone: 'phone',
  iPad: 'phone',
};
const MACHINE_ORDER = ['laptop', 'mac', 'pc', 'workstation', 'mini', 'server', 'phone'];
/** A pick as its step chip shows it (rail-words.js chipText); a version in short form first. */
const chipValue = (label, slot) => chipText(shortPick(label, slot), stepName(slot));
/**
 * Up or down in a list of tiles laid out in rows: the nearest tile in the next row that way
 * (closest column); null when there is no row that way (the caller wraps through the list).
 */
function verticalOf(list, i, dir) {
  const r = list[i].getBoundingClientRect();
  let best = null;
  let score = Infinity;
  list.forEach((t, j) => {
    if (j === i) return;
    const q = t.getBoundingClientRect();
    const dy = (q.top - r.top) * dir;
    if (dy < 4) return;
    const s = dy * 4 + Math.abs(q.left - r.left);
    if (s < score) [best, score] = [j, s];
  });
  return best;
}

// ---------- view model → rail description ----------

const groupOf = (sec, prev) => (sec.key ? sec.key.split('-')[0] : prev);
const setParts = (action) => {
  const [verb, slot, value] = String(action ?? '').split(':');
  return verb === 'set' ? { slot, value } : null;
};

function modelFacts(lines, item) {
  const p = lines?.map((l) => /^Parameters:\s*([\d,.]+)\s*B\b/.exec(l)).find(Boolean);
  const params = p ? Number(p[1].replace(/,/g, '')) : null;
  const fromName = /A(\d+(?:\.\d+)?)B\b/.exec(item.l2 ?? '');
  const fromNote = lines?.map((l) => /~?(\d+(?:\.\d+)?)\s*B active/.exec(l)).find(Boolean);
  const active = Number((fromName ?? fromNote)?.[1]) || null;
  const moe = Boolean(active) || Boolean(lines?.some((l) => /\bexperts?\b/i.test(l)));
  return { params, active, moe };
}

// ---------- overview: one round tile per decided part of the build ----------

// Part kinds (a part's `glyph`), with the steps that map onto them when a part names none.
const KIND_OF_SLOT = {
  hw: 'machine',
  ram: 'ram',
  model: 'model',
  recipe: 'version',
  engine: 'engine',
  ctx: 'context',
  usage: 'usage',
  purpose: 'purpose',
  count: 'count',
  concurrency: 'sessions',
  users: 'sessions',
  kv: 'kv',
  split: 'split',
  link: 'link',
  reserve: 'reserve',
};
const KIND_LABEL = {
  machine: 'Machine',
  gpu: 'GPU',
  ram: 'System RAM',
  model: 'Model',
  version: 'Version',
  engine: 'Engine',
  context: 'Context',
  usage: 'Use',
  purpose: 'Purpose',
  count: 'Units',
  sessions: 'Sessions',
  reserve: 'Kept free',
  kv: 'KV cache',
  split: 'GPU split',
  link: 'GPU link',
};
const kindOf = (part) => part.glyph ?? KIND_OF_SLOT[part.slot] ?? part.icon ?? '';
// Capacity rings in the overview share one fixed scale, so sizes compare across parts.
const PART_GB_SCALE = 512;
const has = (x) => typeof x === 'number' && Number.isFinite(x);
// Parts without numbers draw their step's icon.
const PART_ICON = {
  engine: 'engine',
  usage: 'code',
  purpose: 'chat',
  sessions: 'chat',
  reserve: 'shield',
  kv: 'ram',
  split: 'gpu',
  link: 'rack',
};

/** An overview part's picture, drawn only from its numeric `value`; a missing number draws none. */
function partGlyph(part, kind) {
  const v = part.value ?? {};
  switch (kind) {
    case 'model':
      return modelGlyph({
        params: has(v.paramsB) ? v.paramsB : null,
        active: has(v.activeB) ? v.activeB : null,
        moe: has(v.activeB),
      });
    case 'machine':
    case 'gpu': {
      const badge = v.memoryKind === 'unified' ? 'cpu' : 'gpu';
      // Identical machines each hold their own memory: the ring counts all of them.
      return has(v.memoryGb)
        ? ringGlyph(v.memoryGb * (has(v.count) ? v.count : 1), PART_GB_SCALE, badge)
        : iconGlyph(badge);
    }
    case 'ram':
      return has(v.gb) ? ringGlyph(v.gb, PART_GB_SCALE, 'ram') : iconGlyph('ram');
    case 'version': {
      // A version that does not fit needs more than the whole memory: the gauge is full.
      const memFrac =
        v.fits === false
          ? 1
          : has(v.gpuGb) && has(v.gpuOfGb) && v.gpuOfGb > 0
            ? v.gpuGb / v.gpuOfGb
            : null;
      const ramFrac = has(v.ramGb) && has(v.ramOfGb) && v.ramOfGb > 0 ? v.ramGb / v.ramOfGb : 0;
      return recipeGlyph({ bits: has(v.bits) ? v.bits : null, memFrac, ramFrac });
    }
    case 'context':
      // The bubble is the KV cache's share of the machine's memory.
      return has(v.kvGb) && has(v.ofGb) && v.ofGb > 0
        ? bubbleGlyph(v.kvGb, v.ofGb)
        : iconGlyph('ctx');
    case 'count':
      return has(v.n)
        ? countGlyph(v.n, v.unit === 'machine' ? 'server' : 'gpu')
        : iconGlyph('rack');
    default:
      return PART_ICON[kind] ? iconGlyph(PART_ICON[kind]) : letterGlyph(part.title);
  }
}

export function createRail(
  root,
  {
    onAction,
    tipLines,
    optionItem = () => null,
    onFocusPart = () => {},
    onOverview = () => {},
    onOverviewClose = () => {},
  },
) {
  root.classList.add('rail');
  root.setAttribute('role', 'region');
  if (!root.hasAttribute('aria-label')) root.setAttribute('aria-label', 'Options');
  const uid = `rail${Math.random().toString(36).slice(2, 8)}`;
  const keysHint = Object.assign(document.createElement('span'), {
    id: `${uid}-keys`,
    className: 'rail-sr',
    textContent: 'Arrow keys move between options. Press I for details.',
  });
  // Options without details are not promised an I key.
  const keysOnly = Object.assign(document.createElement('span'), {
    id: `${uid}-keys0`,
    className: 'rail-sr',
    textContent: 'Arrow keys move between options.',
  });
  const body = document.createElement('div');
  body.className = 'rail-body';
  // The steps so far, one chip each, and the question on screen: any earlier pick is one tap
  // (or Enter) away (stepsHtml).
  const steps = document.createElement('nav');
  steps.className = 'rail-steps';
  steps.setAttribute('aria-label', phrases.say('ui.steps.label'));
  // Ways to the rail's other panels (models on this machine, evidence …) when they do not fit
  // beside the one in front (fit()).
  const nextBar = document.createElement('div');
  nextBar.className = 'rail-next';
  root.replaceChildren(keysHint, keysOnly, steps, body, nextBar);
  // The rail never scrolls: a list shows the rows that fit and pages through the rest (fit()).
  new ResizeObserver(() => fit()).observe(root);
  // Text measured before the fonts arrive runs a little shorter: measure again once they are in.
  document.fonts?.ready.then(() => fit());
  addEventListener('vb:mode', () => fit());
  /** Page shown per paged list, by its key: { page, auto } (auto: the page with the current pick). */
  const pages = new Map();
  /** Rows on a list's first page at the last fit, by key: a suggestion past them moves first. */
  const firstPage = new Map();
  /** The panel brought to the front from the rail's foot (its data-key); null: the first one. */
  let lead = null;
  let stepsOpen = false; // the earlier step chips, folded behind "+N" when they need a third line
  // What an export did (a print window, or a download when pop-ups are blocked), said in the page.
  const toastEl = Object.assign(document.createElement('p'), { className: 'rail-toast' });
  toastEl.setAttribute('role', 'status');
  document.body.append(toastEl);
  let toastTimer = 0;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 6500);
  }

  const pop = document.createElement('div');
  pop.className = 'rail-pop';
  pop.id = `${uid}-pop`;
  pop.setAttribute('role', 'tooltip');
  pop.hidden = true;
  document.body.append(pop);

  /** Facts for the details popover, by tile key; rebuilt every update. */
  let details = new Map();
  /** Builds behind the data-sheet buttons, by button key; rebuilt every update. */
  let sheets = new Map();
  let sheetModule = null;
  let sheetLoading = null;
  const loadSheet = () =>
    (sheetLoading ??= import('./datasheet.js').then(
      (m) => (sheetModule = m),
      (error) => {
        sheetLoading = null; // a later click tries again
        throw error;
      },
    ));
  function exportSheet(key) {
    const s = sheets.get(key);
    if (!s) return;
    // Called straight from the click when the module is loaded, so the print window may open.
    const run = (m) =>
      s.evidence
        ? m.exportEvidence(s.evidence, { format: s.format })
        : s.candidate
          ? m.exportCandidate(s.candidate, { format: s.format, routes: s.routes })
          : m.exportBuild(s.build, { format: s.format });
    const fail = (error) => {
      console.error('Data sheet export failed', error);
      toast(`The page could not be made: ${error.message}`);
    };
    const done = (how) =>
      toast(
        how === 'download'
          ? 'Pop-ups are blocked here, so the page was downloaded instead.'
          : how === 'window'
            ? 'Opened in a new window: print it there, or save it as PDF.'
            : 'Opening in a new window (downloaded instead if pop-ups are blocked).',
      );
    // Some exports return a promise, some nothing: both end in the same feedback.
    const go = (m) => {
      try {
        return Promise.resolve(run(m)).then(done, fail);
      } catch (error) {
        return fail(error);
      }
    };
    if (sheetModule) go(sheetModule);
    else loadSheet().then(go, fail);
  }

  /** A setup that meets a stated requirement: units × machine, engine and version, the numbers. */
  function solutionTiles(sec, group) {
    const items = sec.items;
    const fastest = Math.max(0, ...items.map((it) => Number(it.speedFrac) || 0));
    const out = items.map((item) => {
      const status = item.status ? item.status[1] : '';
      const tipL = tipOf(item);
      const meter = fastest && Number(item.speedFrac) ? Number(item.speedFrac) / fastest : null;
      const label = sentences([item.title, item.sub, item.speed, item.power, item.price, status]);
      const info = addDetails(
        item.key,
        item.title,
        [
          item.sub,
          item.speed,
          item.power,
          item.price,
          item.status && { text: status, tone: toneOf(item.status[0]) },
          ...(tipL ?? []),
        ],
        [item.title],
      );
      const sheetKey = `${item.key}-sheet`;
      sheets.set(sheetKey, { build: item.build, format: 'print' });
      const current = group.pill && item.hl;
      return (
        `<li class="rl rl-sol" data-key="${esc(item.key)}">` +
        `<button type="button" class="rt rt-sol${current ? ' is-current' : item.hl ? ' is-hint' : ''}" data-action="${esc(item.action)}"${info ? ` data-detail="${esc(item.key)}" aria-keyshortcuts="I"` : ''} tabindex="-1" aria-label="${esc(label)}">` +
        `<span class="rt-g">${countGlyph(item.count, item.icon ?? 'gpu')}${statusBadge(item.status)}</span>` +
        `<span class="rt-t"><span class="rt-l">${esc(item.title)}</span><span class="rt-s">${esc(item.sub)}</span>` +
        (meter
          ? `<span class="rt-meter" aria-hidden="true">${BOLT}<span class="rt-bar"><span class="rt-fill" style="transform:scaleX(${clamp(meter).toFixed(3)})"></span></span></span>`
          : '') +
        `<span class="rt-n">${esc(item.speed)}</span><span class="rt-n">${esc(item.power)}</span><span class="rt-n rt-price">${esc(item.price)}</span>` +
        `</span></button>` +
        (info
          ? `<button type="button" class="rt-i" data-info="${esc(item.key)}" tabindex="-1" aria-label="Details: ${esc(item.title)}" aria-expanded="false">i</button>`
          : '') +
        `<button type="button" class="rt-x" data-export="${esc(sheetKey)}" aria-label="${esc(`${item.sheet}: ${item.title}, ${item.sub}`)}">${iconSvg('sheet', 14)}<span>${esc(item.sheet)}</span></button>` +
        `</li>`
      );
    });
    return `<ul class="rg-tiles rg-rows rg-sols" role="list" data-key="tiles-${esc(sec.key)}" aria-label="${esc(group.headingText || 'Options')}">${out.join('')}</ul>`;
  }

  /** Data-sheet export buttons (the complete build). */
  function sheetButtons(sec, key) {
    const html = sec.items
      .map((it) => {
        const k = `${it.key}-sheet`;
        sheets.set(k, { build: it.build, format: it.format });
        return (
          `<button type="button" class="ra" data-key="${esc(k)}" data-export="${esc(k)}">` +
          `${iconSvg('sheet', 16)}<span>${esc(it.label)}</span></button>`
        );
      })
      .join('');
    return `<div class="rg-acts rg-sheet" data-key="sheet-${esc(key)}">${html}</div>`;
  }

  const tipCache = new Map();
  const tipOf = (item) => {
    const tip = item.tip ?? (setParts(item.action) ? item.action.slice(4) : null);
    if (!tip) return null;
    if (!tipCache.has(tip)) tipCache.set(tip, tipLines(tip) ?? null);
    return tipCache.get(tip);
  };

  function addDetails(key, title, lines, shown = []) {
    const all = lines.filter(Boolean).map((l) => (typeof l === 'string' ? { text: l } : l));
    // A bare value ("Aug 2026") that a labelled fact repeats ("Released: Aug 2026") goes.
    const values = new Set(
      all
        .map((l) => KV.exec(l.text)?.[2])
        .filter(Boolean)
        .map(norm),
    );
    const seen = new Set([title, ...shown].map(norm));
    const out = [];
    for (const l of all) {
      const n = norm(l.text);
      if (!n || seen.has(n) || (!KV.test(l.text) && values.has(n))) continue;
      seen.add(n);
      out.push(l);
    }
    details.set(key, { title, lines: out });
    return out.length > 0;
  }

  // ----- per-row badges: the option's own fields (`optionItem` reads them from the engine) -----
  const rawOf = (item) => {
    const set = setParts(item.action);
    return set ? optionItem(set.slot.split('@')[0], set.value) : null;
  };
  /** Speed and fit of one option for the chosen model (wow3), or null where none is known. */
  function badgeOf(item, sec) {
    const raw = rawOf(item);
    if (!raw) return null;
    const slot = setParts(item.action).slot.split('@')[0];
    if (slot === 'hw' && 'modelFit' in raw)
      return {
        tps: raw.modelTps,
        measured: raw.modelMeasured,
        fit: raw.modelFit,
        fastest: raw.fastestForModel,
      };
    if (slot === 'engine')
      return raw.compatible && raw.engineTps != null
        ? {
            tps: raw.engineTps,
            // A run on another engine says nothing about this one.
            measured: raw.engineMeasured?.differs?.includes('engine') ? null : raw.engineMeasured,
          }
        : null;
    if (slot === 'ctx' || slot === 'recipe') {
      // The row's own status already says how it fits alone; beside other models, that fit.
      const beside = raw.othersGb > 0;
      const runs = raw.fits || raw.fitBasis === 'measured';
      return {
        tps: runs ? raw.tps : null,
        // Contexts differ in how far the speed falls once the window fills; the run at a
        // conversation's start is the same for each, so it stays with the versions.
        full: slot === 'ctx' && runs ? raw.tpsFull : null,
        measured: slot === 'recipe' ? raw.measured : null,
        fit: beside ? raw.fitWithOthers : sec.type === 'chips' ? raw.fit : null,
        beside,
      };
    }
    // Several GPUs: this build's speed with each split or link (est.), the fastest marked.
    // One that cannot run the build is marked: too big where memory says so, else unknown.
    // A split or an add/remove edit under "device only": any leg off this device is blocked.
    if (slot === 'legs') {
      return legsBlockedOnDevice(lastVm?.routes?.legsDeviceOnly, raw.legs)
        ? { blocked: true }
        : null;
    }
    if (slot === 'split' || slot === 'link') {
      if (raw.tps != null) return { tps: raw.tps, fastest: raw.fastest };
      if (raw.fits === false)
        return { fit: SPLIT_MISS.has(raw.code) ? 'none' : 'unknown', fastest: false };
      return null;
    }
    return null;
  }

  // ----- tiles -----
  /** The current/suggested/tag mark; a tag the row's small line already says is not repeated. */
  function marks(item, current, sub = '', assumed = false) {
    let s = '';
    const said = item.tag && norm(sub).includes(norm(item.tag));
    if (current) s += `<span class="mk mk-cur">${DOT}current</span>`;
    if (current && assumed) s += `<span class="rm-assumed">assumed</span>`;
    else if (item.tag && /suggest/i.test(item.tag))
      s += `<span class="mk mk-sugg">${STAR}${esc(item.tag.toLowerCase())}</span>`;
    else if (item.tag && !said)
      s += `<span class="mk mk-tag">${esc(item.tag.toLowerCase())}</span>`;
    return s;
  }

  function statusBadge(status) {
    if (!status) return '';
    return `<span class="rt-st t-${esc(toneOf(status[0]))}" aria-hidden="true">${esc(shapeOf(status))}</span>`;
  }

  const BOLT =
    '<svg class="mk-ic" viewBox="0 0 12 12"><path d="M7 1L2.5 7H6l-1 4 4.5-6H6z"/></svg>';
  function tileHtml({
    key,
    item,
    kind,
    glyphHtml,
    main,
    mainHtml = esc(main),
    sub,
    meter,
    badge = '',
    label,
    fact = '',
    current,
    assumed = false,
    hint,
    info,
    grp = null,
  }) {
    // A chip of a step that holds several answers (must-haves) toggles: pressed, not current.
    const multi = SLOT(/^(?:set|clear):([^:@]+)/.exec(item.action ?? '')?.[1])?.multi;
    const on = multi ? Boolean(item.hl) : current;
    const cls = ['rt', `rt-${kind}`, on && 'is-current', !multi && hint && 'is-hint']
      .filter(Boolean)
      .join(' ');
    const state = multi
      ? ''
      : current
        ? assumed
          ? ' Current choice, assumed: an example, not stated.'
          : ' Current choice.'
        : hint
          ? ' Heard.'
          : '';
    const pressed = multi ? ` aria-pressed="${on}"` : current ? ' aria-current="true"' : '';
    return (
      `<li class="rl" data-key="${esc(key)}"${grp ? ` data-grp="${esc(grp)}"` : ''}>` +
      `<button type="button" class="${cls}" data-action="${esc(item.action)}"${info ? ` data-detail="${esc(key)}" aria-keyshortcuts="I"` : ''} tabindex="-1" aria-label="${esc(label + state)}"${pressed}>` +
      (glyphHtml ? `<span class="rt-g">${glyphHtml}${statusBadge(item.status)}</span>` : '') +
      `<span class="rt-t">${main ? `<span class="rt-l${kind === 'row' && String(main).length > 26 ? ' is-long' : ''}" title="${esc(main)}">${mainHtml}</span>` : ''}` +
      // Simple mode's one line (status or fit, speed est.); advanced shows the fuller lines.
      (fact ? `<span class="rt-f">${esc(fact)}</span>` : '') +
      `${sub ? `<span class="rt-s" title="${esc(sub)}">${esc(sub)}</span>` : ''}` +
      (meter || badge
        ? `<span class="rt-mb">${
            meter
              ? `<span class="rt-meter" aria-hidden="true">${BOLT}<span class="rt-bar"><span class="rt-fill" style="transform:scaleX(${clamp(meter).toFixed(3)})"></span></span></span>`
              : ''
          }${badge}</span>`
        : '') +
      `${marks(item, on, sub, assumed)}</span>` +
      `</button>` +
      (info
        ? `<button type="button" class="rt-i" data-info="${esc(key)}" tabindex="-1" aria-label="${esc(`Details: ${[main, sub].filter(Boolean).join(', ')}`)}" aria-expanded="false">i</button>`
        : '') +
      `</li>`
    );
  }

  /**
   * A row's one line in simple mode: its status or fit (shape and word, never colour alone) and its
   * speed, marked est.; else its own small line.
   */
  function factOf(item, bo, sub) {
    const parts = [];
    const speed =
      bo?.tps != null
        ? `~${fmtTps(bo.tps)} tok/s est.`
        : /tok\/s/.test(item.speed ?? '')
          ? /\best\b/.test(item.speed)
            ? item.speed
            : `${item.speed} est.`
          : '';
    // One estimate marker per line: the speed's "est." stands for the fit's too.
    const plain = (t) => (speed ? t.replace(/\s*·\s*(?:estimate|est\.?)\s*$/i, '') : t);
    if (item.status)
      parts.push(
        `${shapeOf(item.status)} ${plain(String(item.status[1]).replace(/^[✓◐✗?]\s*/, ''))}`,
      );
    else if (bo?.blocked) parts.push('✗ blocked');
    else if (bo?.fit && FIT_BADGE[bo.fit])
      parts.push(
        `${FIT_BADGE[bo.fit][1]} ${(bo.beside && BESIDE_BADGE[bo.fit]) || FIT_BADGE[bo.fit][2]}`,
      );
    if (speed) parts.push(speed);
    if (!parts.length && sub) parts.push(String(sub).split(' · ')[0]);
    return parts.join(' · ');
  }

  function tiles(sec, group) {
    if (sec.type === 'solutions') return solutionTiles(sec, group);
    const { pill } = group;
    const decided = Boolean(pill);
    // The chosen option of a decided step: its label is part of the step's pill.
    const p = norm(pill?.label);
    const named = (item) => {
      const c =
        sec.type === 'models'
          ? `${item.l1 ?? ''}${item.l2 ?? ''}`
          : (item.title ?? item.big ?? item.l1 ?? item.label);
      return Boolean(p && norm(c) && p.includes(norm(c)));
    };
    const anyNamed = decided && sec.items.some((it) => it.hl && named(it));
    // A step already decided elsewhere on screen (its pill in another group): its lit option is
    // the current choice, not something heard.
    const decidedSlot = (it) => {
      const set = setParts(it.action);
      return Boolean(set && group.decidedSlots?.has(set.slot));
    };
    const isCurrent = (it) => it.hl && (decided ? (anyNamed ? named(it) : true) : decidedSlot(it));

    // Every option is in the list: the pager shows the rows that fit (fit()).
    // A follow-up asked in the same question ("Which phone is it?" under "Phone"): the answer
    // that led to it is not offered again (choosing it only repeated the question).
    let items = [...sec.items, ...(sec.more ?? [])].filter(
      (it) => !(group.followUp && setParts(it.action)?.slot === group.slot && isCurrent(it)),
    );
    // Two suggestions that are the same build ("fastest" and "lightest" both one model): one row
    // that names both reasons.
    if (sec.type === 'recipes') {
      const same = new Map();
      const all = [...sec.items, ...(sec.more ?? [])];
      for (const it of all) {
        const k = `${it.title}|${it.memLabel ?? ''}|${it.speed ?? ''}`;
        const first = same.get(k);
        if (!first) same.set(k, { ...it, sub: it.sub ?? it.tag });
        else if ((it.sub ?? it.tag) && !String(first.sub).includes(it.sub ?? it.tag))
          first.sub = [first.sub, it.sub ?? it.tag].filter(Boolean).join(' · ');
      }
      const merged = [...same.values()];
      items = merged;
    }
    const maxGb = Math.max(0, ...items.map((it) => gbOf(it.l2 ?? it.label) ?? 0));
    // The suggestion and the current pick lead when they would not be on the first page otherwise
    // (fit()): simple mode shows that page only.
    const room = firstPage.get(sec.key);
    if (room != null) {
      const si = items.findIndex((it) => /suggest/i.test(it.tag ?? ''));
      const ci = items.findIndex(isCurrent);
      const up = [...new Set([si, ci])].filter((i) => i >= room);
      if (up.length)
        items = [...up.map((i) => items[i]), ...items.filter((_, i) => !up.includes(i))];
    }
    // An option's kind, for Show all's tabs: a machine's (Laptop, Mac, PC …), a model's series.
    const kindOfOption = (item) => {
      if (sec.type === 'models' && item.l1) return { id: `s-${item.l1}`, label: item.l1 };
      const k = item.kind && (item.shape === 'laptop' ? 'laptop' : MACHINE_KIND[item.kind]);
      return k ? { id: k, label: phrases.say(`ui.kind.${k}`), o: MACHINE_ORDER.indexOf(k) } : null;
    };
    let kind = 'row';
    // Short names ("Qwen models", "32 GB") become a grid of names.
    const orbs = sec.type === 'chips' && items.every((it) => String(it.label).length <= 18);
    const out = items.map((item) => {
      const current = isCurrent(item);
      const hint = item.hl && !current;
      const status = item.status ? item.status[1] : '';
      const tipL = tipOf(item);
      let glyphHtml;
      let main;
      let mainHtml;
      let sub = '';
      let meter = null;
      let label;
      let title;
      let lines = [];
      if (sec.type === 'models') {
        const f = modelFacts(tipL, item);
        glyphHtml = modelGlyph(f);
        // One name, series then size ("Qwen3.6 35B-A3B"): the series alone tells no model apart.
        main = `${item.l1} ${item.l2}`;
        // The size stays in one piece when the name wraps ("Qwen3.6" over "35B-A3B").
        mainHtml = `${esc(item.l1)} <span class="rt-nw">${esc(item.l2)}</span>`;
        title = `${item.l1} ${item.l2}`;
        label = sentences([
          `${item.tag ? `${item.tag}: ` : ''}${title}`,
          f.params != null &&
            `${fmt(f.params)} B parameters${f.active ? `, ${fmt(f.active)} B active` : ''}`,
          item.meta,
          status,
        ]);
        lines = [
          item.tag,
          item.meta,
          item.status && { text: status, tone: toneOf(item.status[0]) },
          ...(tipL ?? []),
        ];
      } else if (sec.type === 'recipes') {
        glyphHtml = recipeGlyph({ ...item, bits: bitsOf(`${item.title} ${item.sub ?? ''}`) });
        main = item.title;
        // Its own line (format, where it runs; for a suggested build, what it is best at); the tag
        // is the mark under it.
        sub = item.sub ?? item.tag;
        title = item.title;
        // Speed as a slim bar against the fastest version shown; the words wait in the details.
        const tps = (it) => num(/~\s*(\d[\d,.]*)/.exec(it.speed ?? '')?.[1]);
        const fastest = Math.max(0, ...items.map((it) => tps(it) ?? 0));
        if (tps(item) && fastest) meter = tps(item) / fastest;
        label = sentences([
          `${item.tag ? `${item.tag}: ` : ''}${item.title}`,
          item.sub,
          item.memLabel,
          item.ramLabel,
          item.speed && `Speed ${item.speed}`,
          status,
        ]);
        lines = [
          item.sub,
          item.memLabel,
          item.ramLabel,
          `Speed: ${item.speed}`,
          item.status && { text: status, tone: toneOf(item.status[0]) },
          ...(tipL ?? []),
        ];
      } else if (sec.type === 'options') {
        const kv = gbOf(item.l2);
        const maxKv = Math.max(...items.map((it) => gbOf(it.l2) ?? 0));
        glyphHtml = kv != null ? bubbleGlyph(kv, maxKv) : iconGlyph('ctx');
        main = item.big;
        sub = String(item.l2).split(' · ')[0];
        title = item.big;
        label = `${item.big}. ${item.l2}. ${status}`;
        lines = [
          tipL ? null : item.l2, // the facts list the same numbers, labelled
          item.status && { text: status, tone: toneOf(item.status[0]) },
          ...(tipL ?? []),
        ];
      } else if (sec.type === 'cards') {
        const gb = gbOf(item.l2);
        // "MacBook Pro · M5 Max" reads as one name; a generic kind ("Desktop · ") is its small
        // line, so the part that tells two machines apart is the name ("RTX 5090").
        const m = machineName(item.l1);
        glyphHtml = gb != null ? ringGlyph(gb, maxGb, item.icon) : iconGlyph(item.icon ?? 'model');
        main = m.name;
        sub = m.kind || (gb == null ? item.l2 : '');
        title = item.l1;
        label = `${item.tag ? `${item.tag}: ` : ''}${item.l1}. ${item.l2}`;
        lines = [item.tag, item.l2, ...(tipL ?? [])];
      } else if (orbs) {
        // Short choices of this step: a grid of names (no letter avatars); a size keeps its
        // ring beside the name in advanced mode.
        kind = 'name';
        const gb = gbOf(item.label);
        glyphHtml = gb != null ? ringGlyph(gb, maxGb) : '';
        main = item.label;
        title = item.label;
        label = item.label;
        lines = [...(tipL ?? [])];
      } else {
        // longer choices ("Also fits: 8-bit MLX"): a row, the lead-in as its small line
        const kv = KV.exec(item.label);
        main = kv ? kv[2] : item.label;
        // A version the engine lists beside the suggestions ("Also fits"): its memory too.
        const raw = rawOf(item);
        const mem =
          raw?.gb != null
            ? `${fmt(raw.gb)} GB file${raw.ramGb > 0 ? ` · ${fmt(raw.ramGb)} GB in RAM` : ''}`
            : '';
        sub = [kv ? kv[1] : '', mem].filter(Boolean).join(' · ');
        glyphHtml = bitsOf(main) ? recipeGlyph({ bits: bitsOf(main) }) : '';
        title = item.label;
        label = sentences([item.label, mem]);
        lines = [...(tipL ?? [])];
      }
      const bo = badgeOf(item, sec);
      const b = badgeHtml(bo);
      if (b.words) label = sentences([label, b.words]);
      const info = addDetails(item.key, title, lines, [main, sub]);
      const k = kindOfOption(item);
      if (k) {
        const had = group.kinds.get(k.id);
        group.kinds.set(k.id, { ...k, o: k.o ?? had?.o ?? group.kinds.size, n: (had?.n ?? 0) + 1 });
        if (current || (!group.kindNow && /suggest/i.test(item.tag ?? ''))) group.kindNow = k.id;
      } else group.kindless = true;
      return tileHtml({
        key: item.key,
        item,
        kind,
        glyphHtml,
        main,
        mainHtml,
        sub,
        meter,
        badge: b.html,
        fact: factOf(item, bo, sub),
        label,
        current,
        assumed: current && Boolean(pill?.assumed),
        hint,
        info,
        grp: k?.id,
      });
    });
    return `<ul class="rg-tiles rg-${kind}s" role="list" data-key="tiles-${esc(sec.key)}" data-pg="${esc(sec.key)}" data-pg-kind="options" aria-label="${esc(group.headingText || 'Options')}">${out.join('')}</ul>`;
  }

  // ----- action buttons: a step's own tools (remove, close, start over) are icons beside its
  // question; picks and toggles keep their words -----
  const ICON_ONLY = new Set(['remove', 'close', 'reset']);
  /** An icon-only button: its words are the accessible name and the tooltip. */
  const toolHtml = (attrs, glyphId, name, tip = name) =>
    `<button type="button" class="ra ra-ic" ${attrs} aria-label="${esc(name)}" data-tip="${esc(tip)}">${iconSvg(glyphId, 18)}</button>`;
  function pillHtml({ key, action, label, sr = '', solid, glyphId, pressed, adv = false }) {
    // `adv`: shown in advanced mode only (rail.css).
    const attrs = `data-key="${esc(key)}" data-action="${esc(action)}"${adv ? ' data-adv' : ''}`;
    if (ICON_ONLY.has(glyphId) && !solid)
      return toolHtml(attrs, glyphId, sr ? `${label} ${sr}` : label);
    return (
      `<button type="button" class="ra${solid ? ' is-solid' : ''}" ${attrs}${pressed != null ? ` aria-pressed="${pressed}"` : ''}>` +
      `${iconSvg(glyphId, 16)}` +
      `<span>${esc(label)}</span>${sr ? `<span class="rail-sr"> ${esc(sr)}</span>` : ''}</button>`
    );
  }
  const glyphFor = (action, slot) => {
    if (action === 'add') return 'model';
    if (action === 'reset') return 'reset';
    if (action === 'close') return 'close';
    if (action.startsWith('clear:')) return 'remove';
    const set = setParts(action);
    if (set && (set.value === 'true' || set.value === 'false')) return 'shield';
    // Picks inside the complete build swap a decided step; elsewhere they choose.
    return set && slot === 'complete' ? 'swap' : 'pick';
  };

  // ----- summary (complete build, inspect) -----
  function summaryHtml(sec) {
    const [first, ...rest] = sec.lines;
    let rows = '';
    for (const [cls, text] of rest) {
      const tone = toneOf(cls);
      if (/^[✓◐✗?]/.test(text)) {
        rows += `<li class="rs-st t-${tone}"><span class="rs-shape" aria-hidden="true">${esc([...text][0])}</span><span>${esc(text.slice(1).trim())}</span></li>`;
        continue;
      }
      // A short label reads as a key ("GPU", "Released"); a long lead-in stays a sentence.
      const kv = /^([^:]{1,16}):\s+(.+)$/.exec(text);
      const f = ofGb(text);
      if (kv)
        rows +=
          `<li class="rs-kv${cls.split(' ').includes('m') ? ' is-muted' : ''}"><span class="rs-k">${esc(kv[1])}</span><span class="rs-v">${esc(kv[2])}</span>` +
          (f != null
            ? `<span class="rs-bar" aria-hidden="true"><span class="rs-fill${f > 0.97 ? ' is-full' : ''}" style="transform:scaleX(${f.toFixed(3)})"></span></span>`
            : '') +
          `</li>`;
      else
        rows += `<li class="rs-tx${tone !== 'm' ? ` t-${tone}` : cls.split(' ').includes('m') ? ' is-muted' : ''}">${esc(text)}</li>`;
    }
    // The panel already shows every row: its details button only opens what the panel does not.
    const extra = addDetails(
      sec.key,
      first[1],
      rest.map(([cls, text]) => ({ text, tone: toneOf(cls) })),
      rest.map(([, text]) => text),
    );
    return (
      `<div class="rs" data-key="sum-${esc(sec.key)}">` +
      `<p class="rs-title"><span>${esc(first[1])}</span>` +
      (extra
        ? `<button type="button" class="rt-i is-inline" data-info="${esc(sec.key)}" aria-label="Details: ${esc(first[1])}" aria-expanded="false">i</button>`
        : '') +
      `</p><ul class="rs-rows" role="list" data-pg="sum-${esc(sec.key)}">${rows}</ul></div>`
    );
  }

  // ----- compare table: numbers as bars, short differences as words, the rest in details -----
  function tableHtml(sec) {
    const n = sec.cols.length;
    const head = sec.cols
      .map((col, i) => {
        const key = `${sec.key}-c${i}`;
        addDetails(
          key,
          col,
          sec.rows.map(([label, ...vals]) => `${label}: ${vals[i]}`),
        );
        return `<div class="rc-h"><span>${esc(col)}</span><button type="button" class="rt-i is-inline" data-info="${esc(key)}" aria-label="All facts: ${esc(col)}" aria-expanded="false">i</button></div>`;
      })
      .join('');
    // Each value names its column for screen readers: the grid reads row by row.
    const cell = (v, i, bar) =>
      `<div class="rc-c"><span class="rail-sr">${esc(sec.cols[i])}: </span>${bar}<span class="rc-v">${esc(v)}</span></div>`;
    let body = '';
    let hidden = 0;
    for (const [label, ...vals] of sec.rows) {
      // A number leads the cell ("30.9 GB", "up to ~16 …"); "FP8" or "none" are words.
      const nums = vals.map((v) => (/^(?:up to\s*)?~?\d/i.test(v) ? num(v) : null));
      const same = vals.every((v) => v === vals[0]);
      if (nums.every((x) => x != null) && !same) {
        const max = Math.max(...nums) || 1;
        body +=
          `<div class="rc-k">${esc(label)}</div>` +
          vals
            .map((v, i) => {
              const f = clamp(ofGb(v) ?? nums[i] / max);
              const bar = `<span class="rs-bar" aria-hidden="true"><span class="rs-fill" style="transform:scaleX(${f.toFixed(3)})"></span></span>`;
              return cell(v, i, bar);
            })
            .join('');
      } else if (!same && vals.every((v) => v.length <= 26)) {
        body +=
          `<div class="rc-k">${esc(label)}</div>` + vals.map((v, i) => cell(v, i, '')).join('');
      } else hidden += 1;
    }
    return (
      `<div class="rc" data-key="tbl-${esc(sec.key)}" role="group" aria-label="Comparison" style="--cols:${n}">` +
      `<div class="rc-row">${head}</div>${body}` +
      (hidden
        ? `<p class="rc-more">${hidden} more ${hidden === 1 ? 'fact' : 'facts'} behind each <span aria-hidden="true">ⓘ</span><span class="rail-sr">details button</span></p>`
        : '') +
      `</div>`
    );
  }

  // ----- models on this machine: one row per model, the machine's verdict -----
  // Users per model: the stepper moves between these round numbers; any whole number from 1 to
  // 1,000 can be typed.
  const USER_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
  const USERS_MIN = USER_STEPS[0];
  const USERS_MAX = USER_STEPS.at(-1);
  const BINDING_ICON = { memory: 'ram', bandwidth: 'gpu', compute: 'cpu', swap: 'swap' };
  const bitsText = (it) =>
    has(it.bits) ? `${it.bits}-bit${it.format ? ` ${String(it.format).toUpperCase()}` : ''}` : '';

  function membersHtml(sec) {
    const rows = sec.items.map((it) => {
      const name = it.title || it.placeholder;
      const sub = [bitsText(it), it.engine].filter(Boolean).join(' · ');
      const users = Number(it.users) || USERS_MIN;
      const up = USER_STEPS.find((n) => n > users);
      const down = [...USER_STEPS].reverse().find((n) => n < users);
      const who = `${it.ordinalText} model, ${name}`;
      const assumed = (stated) => (stated ? '' : `<span class="rm-assumed">assumed</span>`);
      const lim = it.bindingText
        ? `<span class="rm-lim">${iconSvg(BINDING_ICON[it.binding] ?? 'engine', 13)}<span>${esc(it.bindingText)}</span></span>`
        : '';
      const label = sentences([
        `${who[0].toUpperCase()}${who.slice(1)}`,
        sub,
        it.speedText,
        it.bindingText,
        it.focused ? 'In view' : 'Show its steps',
      ]);
      const step = (n, dir, word) =>
        n == null
          ? `<button type="button" class="rm-step" disabled aria-label="${esc(word)}">${dir}</button>`
          : `<button type="button" class="rm-step" data-key="${esc(`${it.key}-${word}`)}" data-action="${esc(`set:users@${it.dep}:${n}`)}" aria-label="${esc(`${word}: ${n}`)}">${dir}</button>`;
      const profiles = (it.profiles ?? [])
        .map(
          (p) =>
            `<option value="${esc(p.id)}"${p.id === it.profile ? ' selected' : ''}>${esc(p.label)}</option>`,
        )
        .join('');
      return (
        `<li class="rm${it.focused ? ' is-focused' : ''}" data-key="${esc(it.key)}">` +
        `<button type="button" class="rm-pick" data-action="dep:${esc(it.dep)}" aria-pressed="${it.focused ? 'true' : 'false'}" aria-label="${esc(label)}">` +
        `<span class="rt-g">${modelGlyph({ params: has(it.paramsB) ? it.paramsB : null, active: has(it.activeB) ? it.activeB : null, moe: has(it.activeB) })}</span>` +
        `<span class="rm-t"><span class="rm-l">${esc(name)}</span>` +
        (sub ? `<span class="rm-s">${esc(sub)}</span>` : '') +
        `<span class="rm-speed">${esc(it.speedText)}</span>${lim}` +
        (it.focused ? `<span class="mk mk-cur">${DOT}in view</span>` : '') +
        `</span></button>` +
        `<div class="rm-ctl" data-key="${esc(`${it.key}-ctl`)}">` +
        // How the users use it matters to the load model only, so it is offered once there is a mix,
        // and only for a chosen model: a row just added stays one line until its model is picked.
        (it.inMix && it.title
          ? `<label class="rm-prof"><span class="rail-sr">How ${esc(name)} is used</span>` +
            `<select data-set="profile@${esc(it.dep)}">${profiles}</select>${assumed(it.profileStated)}</label>`
          : '') +
        (it.title
          ? `<span class="rm-users" role="group" aria-label="${esc(`Users of ${name}`)}">` +
            step(down, '−', 'Fewer users') +
            `<input type="number" inputmode="numeric" min="${USERS_MIN}" max="${USERS_MAX}" step="1" value="${users}" data-set="users@${esc(it.dep)}" aria-label="${esc(`Users of ${name}`)}">` +
            step(up, '+', 'More users') +
            `<span class="rm-u" aria-hidden="true">${users === 1 ? 'user' : 'users'}</span>${assumed(it.usersStated)}</span>`
          : '') +
        (it.removable
          ? toolHtml(
              `data-key="${esc(`${it.key}-drop`)}" data-action="drop:${esc(it.dep)}"`,
              'remove',
              `Remove ${name} from this machine`,
            )
          : '') +
        `</div></li>`
      );
    });
    return `<ul class="rm-list" role="list" data-key="ml-${esc(sec.key)}" aria-label="Models on this machine">${rows.join('')}</ul>`;
  }

  /** Fits / swaps / doesn't fit, memory as weights | reserved cache | busy cache, and the limit. */
  function mixFitHtml(sec) {
    const it = sec.items[0];
    if (!it) return '';
    const tone = { yes: 'ok', swap: 'warn', no: 'bad' }[it.fit] ?? 'm';
    const text = String(it.fitText ?? '');
    const shape = '✓◐✗?⇄'.includes([...text][0]) ? [...text][0] : '?';
    let bar = '';
    if (has(it.poolGb) && it.poolGb > 0 && has(it.usedGb)) {
      const scale = Math.max(it.poolGb, it.usedGb);
      const pct = (gb) => `${(clamp((gb ?? 0) / scale) * 100 || 0).toFixed(2)}%`;
      const over = it.usedGb > it.poolGb;
      const words = sentences([it.memText, it.weightsText, it.reservedText, it.busyText]);
      // The engines' own overhead, drawn apart from the weights (QA 36): what the total holds
      // beyond the files and the caches.
      const overheadGb = Math.max(
        0,
        it.usedGb - (it.weightsGb ?? 0) - (it.reservedGb ?? 0) - (it.busyGb ?? 0),
      );
      const [weightsWords, engineWords] = String(it.weightsText ?? '').split(' + ');
      bar =
        `<div class="rmx-bar${over ? ' is-over' : ''}" role="img" aria-label="${esc(`Memory: ${words}`)}" data-key="${esc(`${sec.key}-bar`)}">` +
        `<span class="rmx-seg rmx-w" style="width:${pct(it.weightsGb)}"></span>` +
        `<span class="rmx-seg rmx-o" style="width:${pct(overheadGb)}"></span>` +
        `<span class="rmx-seg rmx-r" style="width:${pct(it.reservedGb)}"></span>` +
        `<span class="rmx-seg rmx-b" style="width:${pct(it.busyGb)}"></span>` +
        (over ? `<span class="rmx-pool" style="left:${pct(it.poolGb)}"></span>` : '') +
        `</div>` +
        `<p class="rmx-mem" aria-hidden="true">${esc(it.memText)}</p>` +
        `<ul class="rmx-legend" role="list" aria-hidden="true">` +
        [
          ['rmx-w', weightsWords],
          ['rmx-o', engineWords?.replace(/^./, (ch) => ch.toUpperCase())],
          ['rmx-r', it.reservedText],
          ['rmx-b', it.busyText],
        ]
          .filter(([, t]) => t)
          .map(([cls, t]) => `<li><i class="rmx-sw ${cls}"></i>${esc(t)}</li>`)
          .join('') +
        `</ul>`;
    }
    const lim = it.bindingText
      ? `<p class="rmx-lim">${iconSvg(BINDING_ICON[it.binding] ?? 'engine', 14)}<span>${esc(it.bindingText)}</span></p>`
      : '';
    return (
      `<div class="rmx" data-key="mf-${esc(sec.key)}" role="group" aria-label="This machine with all its models">` +
      `<p class="rmx-fit t-${tone}"><span class="rs-shape" aria-hidden="true">${esc(shape)}</span><span>${esc(text.replace(/^[✓◐✗?⇄]\s*/, ''))}</span></p>` +
      bar +
      lim +
      (it.note ? `<p class="rmx-note">${esc(it.note)}</p>` : '') +
      `</div>`
    );
  }

  /** A question with its tools in a small right-aligned toolbar beside it. */
  const headHtml = (k, text, tools, id = '') =>
    `<div class="rg-head" data-key="hd-${esc(k)}"><h2 class="rg-q"${id ? ` id="${esc(id)}"` : ''} data-key="h-${esc(k)}">${esc(text)}</h2>` +
    (tools.length ? `<div class="rg-tools" data-key="tb-${esc(k)}">${tools.join('')}</div>` : '') +
    `</div>`;

  /**
   * Under a list that does not fit: Previous / "2 of 5" / More options, and the "Show all (n)" or
   * "Show fewer" switch (simple mode shows one page; Show all opens the whole list). Filled in by
   * fit().
   */
  const pagerHtml = (k) =>
    `<div class="rg-pager" data-key="pg-${esc(k)}" data-pg-for="${esc(k)}" role="group" aria-label="${esc(phrases.say('ui.page.group'))}" hidden>` +
    `<button type="button" class="pg-b pg-prev" data-pg-go="-1">${CHEV('M7.5 2.5 4 6l3.5 3.5')}<span class="pg-w"></span></button>` +
    `<span class="pg-n" aria-live="polite"></span>` +
    `<button type="button" class="pg-b pg-next" data-pg-go="1"><span class="pg-w"></span>${CHEV('M4.5 2.5 8 6l-3.5 3.5')}</button>` +
    `<button type="button" class="pg-b pg-all" data-pg-all hidden></button>` +
    `</div>`;

  /** Steps whose chips the bar showed last: a pick set aside later stays as "kept" only if so. */
  let chipsShown = new Set();
  const DONE = '~done';
  const NEVER_FOLD = new Set(['model', 'hw']);
  /**
   * The step bar: one chip per decision so far (schema order). A chip shows the pick only; the
   * step's name leads its accessible name and tooltip. A pick a change made invalid says "new
   * pick" (icon and words); a pick the engine keeps while an earlier step is answered again stays
   * as a dimmed "kept" chip; the question on screen comes last as the active chip ("now"). A chip
   * reopens its question (`focus:<slot>`).
   */
  function stepsHtml(vm) {
    const say = (k, v) => phrases.say(k, v);
    const decided = new Map(vm.left.map((p) => [p.key, p]));
    const needs = (vm.needsPick ?? []).filter((s) => !decided.has(s) && SLOT(s));
    const now = overview || vm.explain ? null : (vm.displayed?.[0] ?? null);
    // Kept: picks after the question being answered again (an earlier step a pick replaces, like
    // the family once a model is chosen, is not kept).
    const kept = new Map(
      (vm.kept ?? [])
        .filter(
          (p) =>
            !decided.has(p.key) &&
            !needs.includes(p.key) &&
            chipsShown.has(p.key) &&
            now &&
            slotOrder(p.key) > slotOrder(now),
        )
        .map((p) => [p.key, p]),
    );
    chipsShown = new Set([...decided.keys(), ...kept.keys()]);
    const ids = [...new Set([...decided.keys(), ...needs, ...kept.keys()])].sort(
      (a, b) => slotOrder(a) - slotOrder(b),
    );
    if (now && !ids.includes(now)) ids.push(now);
    // Reopened an earlier step: the question it returns to comes last, as "up next"; with every
    // step decided, "Back to my build".
    const reopened = Boolean(now && decided.has(now));
    const upNext = reopened && vm.openStep && !ids.includes(vm.openStep) ? vm.openStep : null;
    if (upNext) ids.push(upNext);
    else if (reopened && !vm.openStep) ids.push(DONE);
    if (!decided.size && !needs.length) return '';
    const tag = (k) => `<span class="st-tag">${esc(say(k))}</span>`;
    const chip = (id) => {
      const isNow = id === now;
      const cls = `st-b${isNow ? ' is-now' : ''}`;
      const cur = isNow ? ' aria-current="step"' : '';
      const li = (html) =>
        `<li class="st" data-key="st-${esc(id)}" data-slot="${esc(id)}">${html}</li>`;
      if (id === DONE)
        return li(
          `<button type="button" class="st-b is-next" data-action="close" tabindex="-1"><span class="st-v">${esc(say('ui.steps.done'))}</span></button>`,
        );
      const name = stepName(id);
      const p = decided.get(id);
      if (p) {
        const pick = chipValue(p.label, id);
        return li(
          `<button type="button" class="${cls}" data-action="focus:${esc(id)}" title="${esc(`${name}: ${shortPick(p.label)}`)}" aria-label="${esc(say('ui.steps.change', { name, pick }))}"${cur} tabindex="-1"><span class="st-v">${esc(pick)}</span></button>`,
        );
      }
      const k = kept.get(id);
      // Kept: not a control (its step does not apply until the earlier one is answered).
      if (k) {
        const pick = chipValue(k.label, id);
        return li(
          `<span class="st-b is-kept" title="${esc(say('ui.steps.kept_label', { name, pick: shortPick(k.label) }))}"><span class="rail-sr">${esc(name)}: </span><span class="st-v">${esc(pick)}</span>${tag('ui.steps.kept')}</span>`,
        );
      }
      let attrs;
      let inner = `<span class="st-v">${esc(name)}</span>`;
      if (needs.includes(id)) {
        attrs = `class="${cls} is-need" data-action="focus:${esc(id)}" aria-label="${esc(say('ui.steps.need_label', { name }))}"`;
        inner = `<span class="st-v"><span class="st-warn" aria-hidden="true">⚠</span>${esc(name)}</span>${tag('ui.steps.need_short')}`;
      } else if (id === upNext) {
        attrs = `class="${cls} is-next" data-action="close" aria-label="${esc(say('ui.steps.next_label', { name }))}"`;
        inner += tag('ui.steps.next');
      } else {
        attrs = `class="${cls}" data-st-now aria-label="${esc(say('ui.steps.current', { name }))}"`;
        inner += tag('ui.steps.now');
      }
      return li(`<button type="button" ${attrs}${cur} tabindex="-1">${inner}</button>`);
    };
    return (
      `<ol class="st-list" role="list">` +
      // The first decision stays in view; the ones after it (never the model or the machine) fold
      // behind "+N" when they need more lines than the rail gives the bar (fit()).
      ids
        .map(chip)
        .map((html, i) =>
          i === 0
            ? html +
              `<li class="st st-fold" data-key="st-fold" hidden><button type="button" class="st-b st-more" data-steps-fold aria-expanded="false" tabindex="-1"></button></li>`
            : html,
        )
        .join('') +
      (decided.size
        ? `<li class="st st-ovl" data-key="st-ov" data-adv><button type="button" class="st-b st-ov" data-ov="open" aria-label="${esc(say('ui.steps.overview'))}" data-tip="${esc(say('ui.steps.overview'))}" tabindex="-1">${iconSvg('overview', 16)}</button></li>`
        : '') +
      `</ol>`
    );
  }

  /** One question (or panel) of the view model: its heading, tools, options and pager. */
  function groupHtml(group, vm) {
    const pills = new Map(vm.left.map((p) => [p.key, p]));
    const { key, slot, sections } = group;
    group.pill = pills.get(slot) ?? null;
    group.decidedSlots = new Set(pills.keys());
    group.headingText = sections.find((s) => s.type === 'heading')?.text ?? '';
    const heading = sections.some((s) => s.type === 'heading');
    const focused = Boolean(group.pill) && vm.displayed.includes(slot);
    // A chips section's options of this step are tiles; its other items are action buttons.
    const ownOf = (sec) =>
      sec.items.filter((it) => {
        const set = setParts(it.action);
        // An item marked `own: false` is an action button even though it answers this step.
        return (
          set &&
          set.slot === slot &&
          set.value !== 'true' &&
          set.value !== 'false' &&
          it.own !== false
        );
      });
    let actions = sections
      .filter((sec) => sec.type === 'chips')
      .flatMap((sec) => {
        const own = ownOf(sec);
        return sec.items.filter((it) => it.action && !own.includes(it));
      });
    // A step reopened from the step bar: "Keep <pick>" goes back without a change; removing the
    // answer is an advanced tool.
    if (focused)
      actions = [
        {
          key: `${slot}-remove`,
          action: group.pill.action,
          label: 'Remove',
          sr: group.pill.label,
          adv: true,
        },
        {
          key: `${slot}-keep`,
          action: 'close',
          label: phrases.say('ui.steps.keep', { pick: shortPick(group.pill.label) }),
          icon: 'back',
          toggle: false,
        },
        ...actions,
      ];
    let tools = [];
    const words = [];
    const routes = [];
    for (const a of actions) {
      // The other ways to use AI ("Use an app", "From my code", "For a team"): one row of short
      // pills under the first question, in both modes; the full words are the tooltip.
      if (a.route) {
        routes.push(
          `<button type="button" class="ra ra-route" data-key="${esc(a.key)}" data-action="${esc(a.action)}" title="${esc(a.label)}">${esc(a.short ?? a.label)}</button>`,
        );
        continue;
      }
      const set = setParts(a.action);
      // An item may name its own icon and say it is not a toggle ("Not sure? Help me choose").
      const toggle = a.toggle ?? Boolean(set && (set.value === 'true' || set.value === 'false'));
      const glyphId = a.icon ?? glyphFor(a.action, slot);
      // A solid action keeps its words even when its icon is a tool's ("Start over" when stuck).
      (ICON_ONLY.has(glyphId) && heading && !a.solid ? tools : words).push(
        pillHtml({
          key: a.key,
          action: a.action,
          label: a.label,
          sr: a.sr,
          solid: a.solid,
          glyphId,
          pressed: toggle ? Boolean(a.hl) : null,
          // A toggle beside a question ("Keep 4 GB free for my apps") is an advanced tool.
          adv: a.adv || toggle,
        }),
      );
    }
    // The concept behind this step (knowledge.json), one tap away from its question.
    const topic = vm.topics?.[slot];
    if (topic)
      tools = [
        toolHtml(
          `data-key="kx-${esc(slot)}" data-adv data-action="explain:${esc(topic.id)}"`,
          'help',
          `Explain: ${topic.title}`,
        ),
        ...tools,
      ];
    const bar =
      (routes.length
        ? `<div class="rg-routes" data-key="routes-${esc(key)}" role="group" aria-label="${esc(phrases.say('ui.routes.label'))}">${routes.join('')}</div>`
        : '') +
      (words.length
        ? `<div class="rg-acts" data-key="acts-${esc(key)}">${words.join('')}</div>`
        : '');
    // A question and its own options share a pin: its heading stays at the rail's top only while
    // they pass under it, never over a summary, a table or buttons further down (QA 44).
    let s = '';
    let pin = null;
    let pinKey = '';
    const close = () => {
      if (pin == null) return;
      s += `<div class="rg-pin" data-key="pin-${esc(pinKey)}">${pin}</div>`;
      pin = null;
    };
    const add = (html, own = true) => {
      if (!html) return;
      if (own && pin != null) pin += html;
      else {
        close();
        s += html;
      }
    };
    // The group's lists (or rows) page together through what does not fit (fit()); the pager
    // follows the last of them and carries the first one's key.
    let paged = null;
    const MARK = '<!--pg-->';
    // "Show all" with kinds (Mac, PC, Laptop …): their tabs go above the first list.
    const TABS = '<!--tabs-->';
    group.kinds = new Map();
    group.kindless = false;
    group.followUp = sections.some(
      (sec) =>
        sec.type === 'cards' &&
        sec.items?.some((it) => {
          const set = setParts(it.action);
          return set && set.slot !== slot;
        }),
    );
    const addPaged = (html, own = true) => {
      const pg = /data-pg="([^"]+)"/.exec(html ?? '')?.[1];
      add(pg ? (paged == null ? TABS : '') + html + MARK : html, own);
      paged ??= pg ?? null;
    };
    // The model question drawn as a chart (pareto.js, beside the rail): its tiles stay off the
    // rail while the chart is the view; the List switch brings them back.
    const charted = vm.picker === 'chart' && PICKER_SLOTS.has(slot);
    sections.forEach((sec, i) => {
      const k = sec.key ?? `${key}-${i}`;
      if (sec.type === 'heading') {
        close();
        pinKey = k;
        // On a revisited step the worded controls sit right under the question.
        pin = headHtml(k, sec.text, tools) + (focused ? bar : '') + pickerSwitch(group);
      } else if (sec.type === 'text') {
        // "1 more: …" stands in for options the "+N" tile unfolds; with the tile it goes.
        // In the chart view the model tiles stay off the rail, and so does their "N more" line.
        const moreLine = sections.some(
          (o) =>
            (o.more?.length || (charted && o.type === 'models')) && sec.key === `${o.key}-more`,
        );
        if (!moreLine)
          add(
            `<p class="rg-note${sec.cls === 'warn' ? ' is-warn' : ''}" data-key="n-${esc(k)}"${sec.cls === 'detail' ? ' data-adv' : ''}>${esc(sec.text)}</p>`,
          );
      } else if (sec.type === 'summary') addPaged(summaryHtml({ ...sec, key: k }), false);
      else if (sec.type === 'table') add(tableHtml({ ...sec, key: k }), false);
      else if (sec.type === 'datasheet') add(sheetButtons(sec, k), false);
      else if (sec.type === 'members') add(membersHtml({ ...sec, key: k }), false);
      else if (sec.type === 'membersFit') add(mixFitHtml({ ...sec, key: k }), false);
      else if (sec.type === 'chips') {
        const own = ownOf(sec);
        if (own.length && !charted) addPaged(tiles({ ...sec, key: k, items: own }, group));
      } else if (sec.items && !(charted && sec.type === 'models'))
        addPaged(tiles({ ...sec, key: k }, group));
    });
    // The step that chooses among the shortlist: its cards under its question, the other ways on
    // after them.
    const cards = hasCards(vm.routes) && slot === shortlistSlot(vm.routes);
    if (cards) addPaged(shortlistList(vm.routes, vm.detail ?? 2));
    // Pinned beside the list (fit() never pages them): "Not sure? Help me choose", the routes.
    if (!(focused && heading)) add(bar, cards);
    close();
    if (paged) {
      const at = s.lastIndexOf(MARK);
      s = s.slice(0, at) + pagerHtml(paged) + s.slice(at + MARK.length);
    }
    s = s.replaceAll(MARK, '').replace(TABS, paged ? tabsHtml(group, paged) : '');
    return `<section class="rg${focused ? ' is-focused' : ''}" data-key="g-${esc(key)}" data-slot="${esc(slot)}"${heading ? ' data-q' : ''} data-title="${esc(group.headingText)}">${s}</section>`;
  }

  /** Lists opened with "Show all", by their pager's key: { tab } (the kind shown, if any). */
  const allOpen = new Map();
  const OTHER = 'other';
  /**
   * A Show-all list's kinds as a row of tabs (Laptop · Mac · PC …, a model family's series): one
   * kind at a time, so each fits a page. Only for a list with a few kinds of several options each.
   */
  function tabsHtml(group, k) {
    const all = allOpen.get(k);
    const kinds = [...group.kinds].sort((a, b) => a[1].o - b[1].o);
    if (group.kindless && kinds.length)
      kinds.push([OTHER, { label: phrases.say('ui.kind.other'), o: Infinity, n: 0 }]);
    const total = kinds.reduce((n, [, x]) => n + x.n, 0);
    if (!all || kinds.length < 2 || kinds.length > 8 || (total && kinds.length * 2 > total))
      return '';
    if (!kinds.some(([id]) => id === all.tab)) all.tab = group.kindNow ?? kinds[0][0];
    return (
      `<div class="rg-tabs" data-key="tabs-${esc(k)}" role="group" aria-label="${esc(phrases.say('ui.all.kinds'))}">` +
      kinds
        .map(
          ([id, x]) =>
            `<button type="button" class="rg-tab" data-key="tab-${esc(id)}" data-grp-go="${esc(id)}" aria-pressed="${id === all.tab}">${esc(x.label)}</button>`,
        )
        .join('') +
      `</div>`
    );
  }
  function railHtml(vm) {
    const groups = [];
    let prev = null;
    for (const sec of vm.sections) {
      const g = groupOf(sec, prev);
      prev = g;
      const last = groups.at(-1);
      if (last && last.key === g) last.sections.push(sec);
      else groups.push({ key: g, slot: g, sections: [sec] });
    }
    // A group key could repeat (same step twice); keep keys unique.
    const seen = new Map();
    for (const g of groups) {
      const n = seen.get(g.key) ?? 0;
      seen.set(g.key, n + 1);
      if (n) g.key = `${g.key}~${n}`;
    }
    const note = vm.note
      ? `<p class="rail-note is-warn" role="status" data-key="note-${esc(vm.note)}"><span aria-hidden="true">⚠ </span>${esc(vm.note)}</p>`
      : '';
    // "Explain a term" sits in the dock's More menu and the overview at the step bar's end.
    // A shortlist whose step has no question on screen gets its own group, first.
    const r = vm.routes;
    const own =
      hasCards(r) && !groups.some((g) => g.slot === shortlistSlot(r))
        ? shortlistGroup(r, vm.detail ?? 2)
        : '';
    // The split, capacity and evidence panels follow the shortlist (or open the rail without one).
    const panels = panelsHtml(r);
    // The Chart / List switch goes under the first model question on screen.
    const picker = vm.picker ? groups.find((g) => PICKER_SLOTS.has(g.slot)) : null;
    if (picker) picker.picker = vm.picker;
    const html = groups.map((g) => groupHtml(g, vm));
    // The question being asked comes first, before a shortlist or panels that are not questions:
    // simple mode shows only the panel in front, and that must be what the reply asks.
    const nowAt = groups.findIndex(
      (g) => g.slot === vm.displayed?.[0] && g.sections.some((s) => s.type === 'heading'),
    );
    const first = nowAt >= 0 ? html[nowAt] : '';
    const at = own ? -1 : groups.findIndex((g) => hasCards(r) && g.slot === shortlistSlot(r));
    if (at >= 0) html.splice(at + 1, 0, panels);
    return (
      explainHtml(vm.explain) +
      note +
      first +
      own +
      (at < 0 ? panels : '') +
      html.filter((h) => h !== first).join('')
    );
  }

  // ----- Explain panel: a concept at the speaker's detail level, what it means for this build,
  // related concepts and dated sources; or the index of every concept by category -----
  function explainHtml(x) {
    if (!x) return '';
    const L = x.labels;
    const chip = (it) =>
      `<button type="button" class="ra kx-chip" data-key="kx-c-${esc(it.id)}" data-action="explain:${esc(it.id)}">${esc(it.title)}</button>`;
    const tools = [
      ...(x.id
        ? [
            toolHtml('data-key="kx-less" data-action="detail:-1"', 'simpler', L.simpler),
            toolHtml('data-key="kx-more" data-action="detail:1"', 'more', L.more),
          ]
        : []),
      toolHtml('data-key="kx-close" data-action="close"', 'close', L.close),
    ];
    let s = headHtml('kx', L.heading, tools, `${uid}-kx-h`);
    // Its blocks page like options when they do not fit (fit()).
    const blocks = [];
    if (!x.id) {
      s += `<p class="rg-note" data-key="kx-n">${esc(L.index)}</p>`;
      for (const cat of x.index)
        blocks.push(
          `<h3 class="kx-h">${esc(cat.label)}</h3>` +
            `<div class="kx-chips">${cat.items.map(chip).join('')}</div>`,
        );
    } else {
      s += `<p class="kx-cat" data-key="kx-cat">${esc(x.category)} · <span>${esc(L.level)}</span></p>`;
      blocks.push(...x.texts.map((t) => `<p class="kx-p">${esc(t)}</p>`));
      if (x.build.length)
        blocks.push(
          `<h3 class="kx-h">${esc(L.yourBuild)}</h3>` +
            `<ul class="kx-build">${x.build.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`,
        );
      if (x.related.length)
        blocks.push(
          `<h3 class="kx-h">${esc(L.related)}</h3>` +
            `<div class="kx-chips">${x.related.map(chip).join('')}</div>`,
        );
      const src = x.sources
        .map((v) => {
          const web = /^https:\/\//.test(v.url);
          const name = web ? v.url.replace(/^https:\/\/(www\.)?/, '') : v.url;
          const link = web
            ? `<a href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>`
            : `<code>${esc(name)}</code>`;
          return `<li>${link} <span class="kx-when">${esc(v.checkedText)}</span></li>`;
        })
        .join('');
      blocks.push(
        `<details class="kx-src"><summary>${esc(L.sources)} (${x.sources.length})</summary><ul>${src}</ul></details>`,
      );
    }
    const pg = `kx-${x.id ?? 'index'}`;
    s +=
      `<div class="kx-pg" data-key="kx-pg" data-pg="${esc(pg)}" data-pg-kind="other">` +
      blocks.map((b, i) => `<div class="kx-blk" data-key="kx-b${i}">${b}</div>`).join('') +
      `</div>` +
      pagerHtml(pg);
    return `<section class="rg rg-kx" data-key="g-kx-${esc(x.id ?? 'index')}" aria-labelledby="${uid}-kx-h">${s}</section>`;
  }

  // ----- shortlist: 2–3 candidates of a route that is not your own machine -----
  // Each card: title, cost at this use (or unknown with its reason), three key facts, the privacy
  // line, "you have this", Choose, Compare, the official site (new tab) and its data sheet. Every
  // number and policy line has a "Show source" button (URL, checked date, status).
  /** Sources behind the "Show source" buttons, by key; rebuilt every update. */
  let srcs = new Map();
  const srcBtn = (key, title, value, sources, derived = null) => {
    srcs.set(key, { title, value, sources, derived });
    return sourceButton(key, title);
  };
  /** Whether the route has option cards: a shortlist, options listed apart or options left out. */
  const hasCards = (r) =>
    Boolean(r?.shortlist?.length || r?.notConfirmed?.length || r?.excluded?.length);
  const shortlistSlot = (r) =>
    actionSlot(
      [...(r.shortlist ?? []), ...(r.notConfirmed ?? [])].find((x) => x.route === r.route)?.action,
    );
  const idOf = (key) => `${uid}-sl-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`;

  /**
   * Simple mode's shortlist row: name · cost at your use (or what it is good for) · Choose, on one
   * line. Facts, sources and the official site are the advanced card's.
   */
  function rowHtml(cand, r, cost) {
    const chosen = r.candidate?.key === cand.key;
    const fact = cand.notConfirmed
      ? `? ${phrases.say('ui.short.unconfirmed')}`
      : cost.unknown
        ? (goodFor(cand, r.scenario?.needs, r.info?.forNeed)?.text ??
          phrases.say('ui.short.cost_unknown'))
        : `${cost.main}${cost.period ?? ''}`;
    return (
      `<li class="sl sl-r${chosen ? ' is-chosen' : ''}" data-key="slr-${esc(cand.key)}">` +
      `<span class="sl-rn" title="${esc(cand.title)}">${esc(cand.title)}</span>` +
      `<span class="sl-rf" title="${esc(fact)}">${esc(fact)}</span>` +
      `<button type="button" class="ra is-solid sl-rc" data-action="${esc(cand.action)}"${chosen ? ' aria-current="true"' : ''}>${chosen ? iconSvg('pick', 16) : ''}<span>${chosen ? 'Chosen' : 'Choose'}</span><span class="rail-sr"> ${esc(cand.title)}</span></button>` +
      `</li>`
    );
  }

  /**
   * One shortlist card (advanced): title, cost at your use, the "good for" line, where the data
   * goes, Choose and the official site, the facts, Compare and the data sheet. Values are plain
   * words; their notes, status, source and date are in the "Show source" popover.
   */
  function cardHtml(cand, r, mixed, detail) {
    const cost = costText(cand.monthlyCost, r.market);
    if (detail < 3) return rowHtml(cand, r, cost);
    const k = `sl-${cand.key}`;
    const tid = idOf(cand.key);
    const chosen = r.candidate?.key === cand.key;
    const costLine =
      `<div class="sl-cost${cost.unknown ? ' is-unknown' : ''}">` +
      `<span class="sl-k">Cost at your use</span>` +
      `<span class="sl-fig"><b>${esc(cost.main)}</b>${cost.period ? `<span class="sl-per">${esc(cost.period)}</span>` : ''}` +
      srcBtn(
        `${k}-cost`,
        `${cand.title}: cost at your use`,
        [`${cost.main}${cost.period ?? ''}`, cost.basis, cost.sub !== cost.basis ? cost.sub : '']
          .filter(Boolean)
          .join(' · '),
        costSources(cand.monthlyCost),
      ) +
      `</span>` +
      (cost.basis && cost.basis !== cost.sub
        ? `<span class="sl-sub">${esc(cost.basis)}</span>`
        : '') +
      (cost.sub
        ? `<span class="sl-sub${cost.unknown || cost.partial ? ' is-warn' : ''}">${esc(cost.sub)}</span>`
        : '') +
      `</div>`;
    const good = goodFor(cand, r.scenario?.needs, r.info?.forNeed);
    const goodLine = good
      ? `<p class="sl-good">${iconSvg('pick', 14)}<span>${esc(good.text)}</span>` +
        srcBtn(
          `${k}-good`,
          `${cand.title}: ${labelOf(good.fact)}`,
          factValue(good.fact) ?? 'unknown',
          factSources(good.fact),
        ) +
        `</p>`
      : cand.why
        ? `<p class="sl-good">${iconSvg('pick', 14)}<span>${esc(cand.why)}</span></p>`
        : '';
    const facts = keyFacts(cand, 3)
      .map((f, i) => [f, i])
      .filter(([f]) => f !== good?.fact)
      .map(([f, i]) => {
        const full = factValue(f);
        const v = plainValue(full);
        return (
          `<li><span class="sl-k">${esc(labelOf(f))}</span>` +
          `<span class="sl-v${v == null ? ' is-unknown' : ''}">${esc(v ?? 'Unknown')}</span>` +
          srcBtn(
            `${k}-f${i}`,
            `${cand.title}: ${labelOf(f)}`,
            [full ?? 'unknown', f.note].filter(Boolean).join(' · '),
            factSources(f),
          ) +
          `</li>`
        );
      })
      .join('');
    const p = cand.privacy;
    const privacy =
      `<p class="sl-priv${p ? '' : ' is-unknown'}">${iconSvg('lock', 14)}` +
      `<span>${esc(privacyText(p, cand))}</span>` +
      srcBtn(
        `${k}-priv`,
        `${cand.title}: where your data goes`,
        [privacyText(p, cand), ...privacyLines(p)].join(' · '),
        privacySources(p),
      ) +
      `</p>`;
    // Team plans: the license (seats × price; seats are accounts, not people at the same moment),
    // the stated requirements as ✓ / ✗ / ? with words, and the admin facts. Each opens its source.
    const lic = licenseText(cand.license, cand.monthlyCost?.currency ?? 'USD');
    const rule = seatRuleText(cand.seatRules);
    const license = lic
      ? `<div class="sl-lic"><span class="sl-k">License</span>` +
        `<span class="sl-row"><span class="sl-v">${esc(lic.formula)} = <b>${esc(lic.main)}</b>${esc(lic.period)}</span>` +
        srcBtn(
          `${k}-lic`,
          `${cand.title}: license`,
          [`${lic.formula} = ${lic.main}${lic.period}`, lic.sub].filter(Boolean).join(' · '),
          lic.sources,
        ) +
        `</span>` +
        (lic.sub ? `<span class="sl-sub is-warn">${esc(lic.sub)}</span>` : '') +
        `<span class="sl-sub">Seats are accounts, not people using it at the same moment.</span>` +
        (rule
          ? `<span class="sl-row"><span class="sl-sub">Plan allows ${esc(rule.charAt(0).toLowerCase() + rule.slice(1))}</span>` +
            srcBtn(
              `${k}-seats`,
              `${cand.title}: seat rules`,
              rule,
              cand.seatRules.source
                ? [
                    {
                      label: 'Seat rules',
                      url: cand.seatRules.source,
                      checked: cand.seatRules.checked ?? null,
                      status: cand.seatRules.status ?? 'sourced',
                    },
                  ]
                : [],
            ) +
            `</span>`
          : '') +
        `</div>`
      : '';
    const rows = requirementRows(cand, wantedRequirements(r));
    const stated = wantedRequirements(r).length > 0;
    const reqs = rows.length
      ? `<div class="sl-reqs"><p class="sl-k" id="${esc(tid)}-req">${stated ? 'Your requirements' : 'What the vendor states'}</p>` +
        `<ul class="sl-req" role="list" aria-labelledby="${esc(tid)}-req">` +
        rows
          .map(
            (row, i) =>
              `<li data-tone="${row.tone}"><span class="req-ic" aria-hidden="true">${row.icon}</span>` +
              `<span class="req-l">${esc(row.label)}</span><span class="req-w">${esc(row.word)}</span>` +
              srcBtn(
                `${k}-r${i}`,
                `${cand.title}: ${row.label}`,
                [row.word, row.fact ? factValue(row.fact) : null, row.note]
                  .filter(Boolean)
                  .join(' · '),
                row.fact ? factSources(row.fact) : [],
              ) +
              `</li>`,
          )
          .join('') +
        `</ul></div>`
      : '';
    const adminFacts = (cand.admin ?? [])
      .map((f, i) => {
        const full = factValue(f);
        const v = plainValue(full);
        return (
          `<li><span class="sl-k">${esc(labelOf(f))}</span>` +
          `<span class="sl-v${v == null ? ' is-unknown' : ''}">${esc(v ?? 'Unknown')}</span>` +
          srcBtn(
            `${k}-a${i}`,
            `${cand.title}: ${labelOf(f)}`,
            [full ?? 'unknown', statusWord(f.status), f.note].filter(Boolean).join(' · '),
            factSources(f),
          ) +
          `</li>`
        );
      })
      .join('');
    const admin = adminFacts
      ? `<div class="sl-admin"><p class="sl-k" id="${esc(tid)}-adm">Admin and agreements, as the vendor states them</p>` +
        `<ul class="sl-facts" role="list" aria-labelledby="${esc(tid)}-adm">${adminFacts}</ul></div>`
      : '';
    const unresolved = (cand.unresolved ?? []).map(reqWord);
    const marks =
      (mixed ? `<span class="mk mk-tag">${esc(KIND_WORD[cand.kind] ?? cand.route)}</span>` : '') +
      (cand.notConfirmed
        ? `<span class="mk mk-nc"><span aria-hidden="true">? </span>not confirmed${unresolved.length ? `: ${esc(unresolved.join(', '))}` : ''}</span>`
        : '') +
      (cand.have ? `<span class="mk mk-have">${DOT}you have this</span>` : '') +
      (chosen ? `<span class="mk mk-cur">${DOT}chosen</span>` : '');
    const sheetKey = `${k}-sheet`;
    sheets.set(sheetKey, { candidate: cand, routes: r, format: 'print' });
    const name = `<span class="rail-sr"> ${esc(cand.title)}</span>`;
    const choose = `<button type="button" class="ra is-solid" data-action="${esc(cand.action)}"${chosen ? ' aria-current="true"' : ''}>${chosen ? iconSvg('pick', 16) : ''}<span>${chosen ? 'Chosen' : 'Choose'}</span>${name}</button>`;
    const site = cand.start?.url
      ? `<a class="ra sl-link" href="${esc(cand.start.url)}" target="_blank" rel="noopener noreferrer"><span>Official site</span>${name}<span class="rail-sr"> (opens in a new tab)</span><span class="sl-ext" aria-hidden="true">↗</span></a>`
      : '';
    const tools =
      `<div class="sl-acts">` +
      `<button type="button" class="ra" data-cmp="${esc(cand.key)}">${iconSvg('swap', 16)}<span>Compare</span>${name}</button>` +
      `<button type="button" class="ra ra-ic" data-export="${esc(sheetKey)}" aria-label="${esc(`Data sheet: ${cand.title}`)}" data-tip="Data sheet">${iconSvg('sheet', 16)}</button>` +
      `</div>`;
    const more =
      (facts ? `<ul class="sl-facts" role="list">${facts}</ul>` : '') +
      admin +
      (good && cand.why ? `<p class="sl-why">${esc(cand.why)}</p>` : '') +
      tools;
    return (
      `<li class="sl${chosen ? ' is-chosen' : ''}" data-key="${esc(k)}">` +
      `<article class="sl-card" aria-labelledby="${esc(tid)}">` +
      `<div class="sl-head"><h3 class="sl-t" id="${esc(tid)}">${esc(cand.title)}</h3>` +
      (subtitleOf(cand) ? `<p class="sl-s">${esc(subtitleOf(cand))}</p>` : '') +
      (marks ? `<p class="sl-marks">${marks}</p>` : '') +
      `</div>` +
      costLine +
      goodLine +
      privacy +
      license +
      reqs +
      `<div class="sl-acts">${choose}${site}</div>` +
      more +
      `</article></li>`
    );
  }

  function shortlistList(r, detail) {
    const all = [...r.shortlist, ...(r.notConfirmed ?? [])];
    const mixed = all.some((x) => x.route !== all[0]?.route);
    const nc = r.notConfirmed ?? [];
    const out = r.excluded ?? [];
    // Simple mode's one page holds the shortlist; options listed apart and those left out wait
    // for Show all (unless nothing is confirmed: then those listed apart are the list).
    const rows = detail < 3;
    const later = rows ? ' data-all' : '';
    const apart = rows && r.shortlist.length ? later : rows ? ' data-pg-cap="3"' : '';
    return (
      (r.shortlist.length
        ? `<p class="rg-note" data-key="sl-note">A shortlist, sorted by cost at your use, then name. Not a ranking.</p>` +
          // Simple mode: three one-line rows on its one page; Show all brings the rest (fit()).
          `<ul class="sl-list${detail < 3 ? ' is-rows' : ''}" role="list" data-key="sl-list" data-pg="sl-list" data-pg-kind="short"${detail < 3 ? ' data-pg-cap="3"' : ''} aria-label="Shortlist">${r.shortlist.map((cand) => cardHtml(cand, r, mixed, detail)).join('')}</ul>`
        : `<p class="rg-note is-warn" data-key="sl-none" role="status"><span aria-hidden="true">? </span>No option is confirmed to have everything you must have.</p>`) +
      (nc.length
        ? `<h3 class="sl-h" data-key="sl-nc-h"${later}>Listed apart: not confirmed</h3>` +
          `<p class="rg-note" data-key="sl-nc-note"${later}>Something these need is not confirmed (each card says what). Ask before you rely on them.</p>` +
          `<ul class="sl-list${rows ? ' is-rows' : ''}" role="list" data-key="sl-nc"${apart} aria-label="Not confirmed">${nc.map((cand) => cardHtml(cand, r, mixed, detail)).join('')}</ul>`
        : '') +
      (out.length
        ? `<h3 class="sl-h" data-key="sl-out-h"${later}>Left out</h3>` +
          `<ul class="sl-out" role="list" data-key="sl-out"${later} aria-label="Left out">` +
          out
            .map(
              (x) =>
                `<li><span class="req-ic" aria-hidden="true">✗</span><span><b>${esc(x.title)}</b>: ${esc(x.why ?? (x.req ? `the vendor states it does not offer ${reqWord(x.req).toLowerCase()}` : 'reason not recorded'))}</span></li>`,
            )
            .join('') +
          `</ul>`
        : '')
    );
  }
  const shortlistGroup = (r, detail) =>
    `<section class="rg rg-sl" data-key="g-shortlist" data-slot="shortlist">` +
    headHtml('sl', 'Your shortlist', []) +
    shortlistList(r, detail) +
    (r.shortlist.length ? pagerHtml('sl-list') : '') +
    `</section>`;

  // ----- evidence, hybrid legs, capacity and facility (teams, regulated, on-prem, hybrid) -----
  /**
   * The evidence panel for the active option at the stated data class: what is missing, what the
   * vendor states and the questions to ask, each opening its source; and the printable decision
   * and evidence request. Never a verdict: it lists evidence, gaps and questions.
   */
  function evidenceHtml(r) {
    const cand = r.candidate ?? r.shortlist?.[0] ?? r.notConfirmed?.[0] ?? null;
    const ev = evidenceFor(cand, r);
    const met = ev?.met ?? [];
    const missing = ev?.missing ?? [];
    const checklist = ev?.checklist ?? [];
    const records = restrictedClass(r.dataClass);
    if (!met.length && !missing.length && !checklist.length && !records) return '';
    const who = cand?.title ?? 'your setup';
    const id = `${uid}-ev`;
    const item = (x, i, kind) => {
      const label = x.label ?? reqWord(x.req);
      const no = x.outcome === 'no';
      const icon = kind === 'met' ? '✓' : no ? '✗' : '?';
      const tone = kind === 'met' ? 'ok' : no ? 'bad' : 'unknown';
      const text =
        kind === 'met'
          ? `Vendor states: ${plainValue(factValue(x)) ?? 'yes'}`
          : `${no ? 'Not offered' : 'Not confirmed'}: ${x.why ?? 'no published statement found'}`;
      return (
        `<li data-tone="${tone}"><span class="req-ic" aria-hidden="true">${icon}</span>` +
        `<span class="ev-l"><span class="ev-t">${esc(label)}</span><span class="ev-w">${esc(text)}</span></span>` +
        srcBtn(
          `ev-${kind}-${i}`,
          `${who}: ${label}`,
          [kind === 'met' ? (factValue(x) ?? text) : text, x.note].filter(Boolean).join(' · '),
          evidenceSources(x),
        ) +
        `</li>`
      );
    };
    const list = (key, title, items, kind) =>
      items.length
        ? `<h3 class="ev-h" data-key="ev-${key}-h" id="${id}-${key}">${esc(title)} (${items.length})</h3>` +
          `<ul class="ev-list" role="list" data-key="ev-${key}" aria-labelledby="${id}-${key}">${items.map((x, i) => item(x, i, kind)).join('')}</ul>`
        : '';
    sheets.set('ev-sheet', {
      evidence: { candidate: cand, evidence: { met, missing, checklist }, routes: r },
      format: 'print',
    });
    return (
      `<section class="rg rg-ev" data-key="p3-evidence" aria-labelledby="${id}-h">` +
      headHtml('ev', `Evidence for ${who}`, [], `${id}-h`) +
      `<p class="rg-note" data-key="ev-note">What the vendor states, what is missing and what to ask${r.dataClass ? ` for ${esc(dataClassWord(r.dataClass))}` : ''}. Evidence, not an approval.</p>` +
      // One way to the printable request (QA 74), above the lists so it never needs a scroll.
      `<div class="sl-acts" data-key="ev-acts"><button type="button" class="ra" data-export="ev-sheet">${iconSvg('sheet', 16)}<span>Decision and evidence request</span><span class="rail-sr"> (printable page)</span></button></div>` +
      (records
        ? `<p class="ev-rec" role="note" data-key="ev-rec"><span aria-hidden="true">⚠ </span>${esc(NO_RECORDS)}</p>`
        : '') +
      list('missing', 'Missing evidence', missing, 'missing') +
      list('met', 'What the vendor states', met, 'met') +
      (checklist.length
        ? `<h3 class="ev-h" data-key="ev-q-h" id="${id}-q">Questions to ask (${checklist.length})</h3>` +
          `<ol class="ev-list ev-q" data-key="ev-q" aria-labelledby="${id}-q">` +
          checklist
            .map(
              (q, i) =>
                `<li><span class="req-ic" aria-hidden="true">${i + 1}</span><span class="ev-l"><span class="ev-t">${esc(q.question)}</span>${q.why ? `<span class="ev-w">${esc(q.why)}</span>` : ''}</span>` +
                srcBtn(
                  `ev-q-${i}`,
                  `Question ${i + 1}`,
                  q.question,
                  evidenceSources({ ...q, label: 'Why ask this', note: q.why }),
                ) +
                `</li>`,
            )
            .join('') +
          `</ol>`
        : '') +
      `</section>`
    );
  }

  /** Hybrid: each leg's data, share, option and cost; the shares' sum; no fallback between legs. */
  function legsHtml(r) {
    const legs = r.legs ?? [];
    if (!legs.length) return '';
    const total = r.hybridTotal ?? null;
    const pctOf = (s) => (Number(s) <= 1 ? Number(s) * 100 : Number(s));
    const pct =
      total?.shareSum != null
        ? pctOf(total.shareSum)
        : legs.reduce((a, l) => a + (Number.isFinite(Number(l.share)) ? pctOf(l.share) : 0), 0);
    // Nothing stated yet is not an error: the shares are asked for next.
    const stated = Boolean(total?.sharesSet) || legs.some((l) => l.share != null);
    const blocked = legs.filter((l) => l.blocked);
    const unconfirmed = legs.filter((l) => l.unconfirmed);
    const ok = Math.abs(pct - 100) < 0.5 && !blocked.length && !unconfirmed.length;
    // The total names each leg whose cost is unknown by what it is, not by its key.
    const legName = (key) => {
      const leg = legs.find((l) => l.key === key);
      if (!leg) return String(key);
      const what = leg.candidate?.title ?? ROUTE_WORD[leg.route] ?? 'unchosen';
      return /^Your\b/.test(what) ? `${lcYour(what)} leg` : `the ${what} leg`;
    };
    const t = total
      ? costText({ ...total, unknowns: (total.unknowns ?? []).map(legName) }, r.market)
      : null;
    const id = `${uid}-lg`;
    return (
      `<section class="rg rg-lg" data-key="p3-legs" aria-labelledby="${id}-h">` +
      headHtml('lg', 'Your split', [], `${id}-h`) +
      `<ul class="lg-list" role="list" data-key="lg-list">` +
      legs
        .map((leg, i) => {
          const mc = leg.monthlyCost ?? leg.candidate?.monthlyCost ?? null;
          const c = costText(
            mc && { ...mc, unknowns: (mc.unknowns ?? []).filter((u) => u !== 'leg') },
            r.market,
          );
          return (
            `<li class="lg">` +
            `<p class="lg-t"><b>${esc(shareText(leg.share))}</b> ${esc(dataClassWord(leg.dataClass))}</p>` +
            (leg.blocked
              ? `<p class="lg-s lg-blocked" data-key="lg-${i}-blocked">cannot go to ${esc(lcYour(ROUTE_WORD[leg.route] ?? 'an option'))}: ${esc(leg.blocked)}</p>`
              : `<p class="lg-s">to ${esc(leg.candidate ? lcYour(leg.candidate.title) : `${lcYour(ROUTE_WORD[leg.route] ?? 'an option')}, not chosen yet`)}${leg.candidate && leg.example ? ' <span class="lg-auto">(an example: the first on that shortlist, not your choice yet)</span>' : ''}${leg.unconfirmed ? ' <span class="lg-auto">(no option confirmed to meet your requirements)</span>' : ''}</p>`) +
            `<p class="lg-c${c.unknown ? ' is-unknown' : ''}"><span>${esc(legCostWords(leg, c))}</span>` +
            (leg.blocked
              ? ''
              : srcBtn(
                  `lg-${i}-cost`,
                  `${leg.candidate?.title ?? 'Leg'}: cost`,
                  [`${c.main}${c.period ?? ''}`, c.basis, c.sub].filter(Boolean).join(' · '),
                  costSources(mc),
                )) +
            `</p></li>`
          );
        })
        .join('') +
      `</ul>` +
      `<p class="lg-sum" data-key="lg-sum" data-tone="${ok ? 'ok' : stated || blocked.length ? 'bad' : 'unknown'}"><span aria-hidden="true">${ok ? '✓' : stated || blocked.length ? '✗' : '?'} </span>${ok ? 'Shares add up to 100%' : blocked.length ? 'Blocked: your words must stay on this device, so this split cannot be used as set' : unconfirmed.length ? 'Not ready: a leg has no option confirmed to meet your requirements' : stated ? `Shares add up to ${Math.round(pct)}%; they must add up to 100%` : 'Shares not set yet: choose how the work divides below (they add up to 100%).'}</p>` +
      `<p class="rg-note" data-key="lg-fb">No fallback between the legs: if one is down, its work waits. Nothing moves to the other leg.</p>` +
      (total?.blocked
        ? `<p class="lg-total" data-key="lg-total"><span class="sl-k">Total</span> <b>blocked</b><span class="sl-sub is-warn">this split cannot be used, so nothing is billed</span></p>`
        : t
          ? `<p class="lg-total" data-key="lg-total"><span class="sl-k">Total</span> <b>${esc(t.main)}</b>${esc(t.period ?? '')}${t.unknown || t.partial ? `<span class="sl-sub is-warn">${esc(t.sub)}</span>` : ''}</p>`
          : '') +
      `</section>`
    );
  }

  /** Load unknowns in words (codes from the engine). */
  const UNKNOWN_WORD = {
    speed: 'speed (sized from memory alone)',
    vendor_capacity: 'the vendor’s capacity for your plan',
  };
  /** Own server or buy/colocate: at target vs one node down, and the facility cost. */
  function capacityHtml(r) {
    const load = r.load ?? null;
    const fac = facilityText(r.facility);
    if (!load && !fac) return '';
    const id = `${uid}-cap`;
    const LOAD_DERIVED =
      'Worked out here with load.js from your peak at once: an estimate, not a measurement.';
    const loadRow = (key, label, x) => {
      const t = loadCaseText(x);
      return (
        `<li data-tone="${t.tone}"><span class="sl-k">${esc(label)}</span>` +
        `<span class="cap-v"><span>${esc(t.main)}</span><span class="cap-verdict">${esc(t.verdict)}</span>${t.sub ? `<span class="sl-sub">${esc(t.sub)}</span>` : ''}</span>` +
        srcBtn(
          `cap-${key}`,
          label,
          [t.main, t.verdict, t.sub].filter(Boolean).join(' · '),
          [],
          LOAD_DERIVED,
        ) +
        `</li>`
      );
    };
    const spare = Number(r.values?.nodesSpare ?? load?.spare ?? 0) > 0;
    // What one node down does, from the row above, never a fixed promise.
    const down = load?.withNodeDown ?? null;
    const downFits = down?.fits ?? null;
    const spareText = spare
      ? `Includes one spare node (drawn dashed on the bench).${downFits === false ? ' Even so, with one node down the peak does not fit.' : ''}`
      : downFits === true
        ? 'No spare node needed: with one down, the rest still carry the peak.'
        : downFits === false
          ? `No spare node: with one down, ${down?.nodes ? 'the rest cannot carry the peak' : 'nothing is left to serve the peak'}. A spare node would cover it.`
          : 'No spare node: whether the rest carry the peak with one down is unknown.';
    return (
      `<section class="rg rg-cap" data-key="p3-capacity" aria-labelledby="${id}-h">` +
      headHtml('cap', fac ? 'Capacity and facility' : 'Load', [], `${id}-h`) +
      (load?.vendorRun
        ? // A service someone else runs: the peak is its own row, apart from seats (licenses).
          `<ul class="cap-list" role="list" data-key="cap-load">` +
          `<li data-tone="unknown"><span class="sl-k">Peak at once</span>` +
          `<span class="cap-v"><span>${esc(load.peakStreams)} ${Number(load.peakStreams) === 1 ? 'person' : 'people'} at the same moment</span>` +
          `<span class="sl-sub">The vendor runs the capacity; its limits for your plan are not published.</span></span></li></ul>`
        : load
          ? `<ul class="cap-list" role="list" data-key="cap-load">` +
            loadRow('target', 'At target', load.atTarget) +
            loadRow('down', 'With one node down', load.withNodeDown) +
            `</ul>` +
            `<p class="rg-note" data-key="cap-spare">${esc(spareText)}${load.unknowns?.length ? ` Unknown: ${esc(load.unknowns.map((u) => UNKNOWN_WORD[u] ?? String(u).replace(/_/g, ' ')).join(', '))}.` : ''}</p>`
          : '') +
      (fac
        ? `<div class="cap-fac" data-key="cap-fac"><span class="sl-k">Facility power</span>` +
          `<span class="sl-row"><span class="sl-v"><b>${esc(fac.main)}</b>${esc(fac.period)}</span>` +
          srcBtn(
            'cap-fac',
            'Facility power cost',
            [fac.formula, `${fac.main}${fac.period}`, fac.sub].filter(Boolean).join(' · '),
            fac.sources,
          ) +
          `</span>` +
          `<span class="sl-sub">${esc(fac.formula)}</span>` +
          `<span class="sl-sub">${esc(fac.tariff)}${fac.pueUser ? '' : '; PUE is an industry average assumption you can change'}</span>` +
          (fac.sub ? `<span class="sl-sub is-warn">${esc(fac.sub)}</span>` : '') +
          `<span class="sl-row"><span class="sl-v">${esc(fac.colo)}${fac.coloRef ? ` · ${esc(fac.coloRef)}` : ''}</span>` +
          (fac.refSources.length
            ? srcBtn('cap-colo', 'Colocation market reference', fac.coloRef ?? '', fac.refSources)
            : '') +
          `</span></div>`
        : '') +
      `</section>`
    );
  }

  /** The phase-3 panels in reading order: the split, capacity and facility, then the evidence. */
  const panelsHtml = (r) => (r ? legsHtml(r) + capacityHtml(r) + evidenceHtml(r) : '');

  // ---------- keyed reconcile ----------
  const SKIP = new Set(['tabindex', 'aria-describedby', 'aria-expanded']);
  let entered = [];
  let leaving = 0;
  let refocus = false; // focus sat in a tile that left: hand it to the new step

  function leave(el) {
    if (el.contains(document.activeElement)) refocus = true;
    if (pop.dataset.for && el.querySelector(`[data-detail="${CSS.escape(pop.dataset.for)}"]`))
      hide();
    if (reduceMotion.matches) return el.remove();
    leaving += 1;
    el.classList.add('leaving');
    el.removeAttribute('data-key');
    el.inert = true;
    setTimeout(() => el.remove(), LEAVE_MS);
  }

  function enter(el) {
    entered.push(el);
    for (const d of el.querySelectorAll('[data-key]')) entered.push(d);
  }

  const isKeyed = (n) => n.nodeType === 1 && n.hasAttribute('data-key');
  function patch(a, b) {
    for (const { name, value } of [...b.attributes])
      if (!SKIP.has(name) && a.getAttribute(name) !== value) a.setAttribute(name, value);
    for (const { name } of [...a.attributes])
      if (!SKIP.has(name) && !b.hasAttribute(name)) a.removeAttribute(name);
    patchChildren(a, b);
  }
  function patchChildren(a, b) {
    const an = [...a.childNodes].filter((n) => !n.classList?.contains('leaving'));
    const bn = [...b.childNodes];
    if ((an.length || bn.length) && an.every(isKeyed) && bn.every(isKeyed)) return keyed(a, an, bn);
    if (an.length === bn.length && an.every((n, i) => n.nodeName === bn[i].nodeName)) {
      an.forEach((n, i) => {
        if (n.nodeType === 1) patch(n, bn[i]);
        else if (n.data !== bn[i].data) n.data = bn[i].data;
      });
      return;
    }
    a.replaceChildren(...bn);
  }
  function keyed(parent, an, bn) {
    const old = new Map(an.map((n) => [n.dataset.key, n]));
    const next = bn.map((b) => {
      const a = old.get(b.dataset.key);
      if (!a) {
        enter(b);
        return b;
      }
      old.delete(b.dataset.key);
      patch(a, b);
      return a;
    });
    for (const a of old.values()) leave(a);
    let ref = parent.firstChild;
    for (const n of next) {
      while (ref && ref !== n && ref.classList?.contains('leaving')) ref = ref.nextSibling;
      if (ref === n) ref = ref.nextSibling;
      else parent.insertBefore(n, ref);
    }
  }

  // ---------- roving focus ----------
  function rove(list) {
    // Tiles on their way out (inert, removed after the leave animation) never hold the tab stop.
    const tiles = [...list.querySelectorAll(':scope > .rl > .rt')].filter(
      (t) => !t.closest('.leaving'),
    );
    if (!tiles.length || tiles.some((t) => t.tabIndex === 0)) return;
    const pick =
      tiles.find((t) => t.classList.contains('is-current')) ??
      tiles.find((t) => t.classList.contains('is-hint')) ??
      tiles[0];
    pick.tabIndex = 0;
  }
  function moveTo(tile, focusOptions) {
    const list = tile.closest('.rg-tiles');
    for (const t of list.querySelectorAll(':scope > .rl > .rt')) t.tabIndex = t === tile ? 0 : -1;
    tile.focus(focusOptions);
    if (overview && tile.dataset.part) showPart(tile.dataset.part);
  }

  // ---------- details popover ----------
  let pinned = false;
  let hoverTimer = 0;
  let anchor = null;

  function show(key, el, pin) {
    const d = details.get(key);
    if (!d) return;
    clearTimeout(hoverTimer);
    if (anchor && anchor !== el) unlink();
    anchor = el;
    pinned = pin;
    pop.dataset.for = key;
    pop.classList.toggle('is-pinned', pin);
    pop.innerHTML =
      `<p class="rp-t">${esc(d.title)}</p><ul class="rp-l" role="list">` +
      d.lines
        .map((l) => {
          const kv = KV.exec(l.text);
          const tone = l.tone && l.tone !== 'm' ? ` t-${l.tone}` : '';
          return kv
            ? `<li class="rp-kv${tone}"><span class="rp-k">${esc(kv[1])}</span><span>${esc(kv[2])}</span></li>`
            : `<li class="rp-x${tone}">${esc(l.text)}</li>`;
        })
        .join('') +
      `</ul>`;
    pop.hidden = false;
    place();
    const tile = el.closest('.rl')?.querySelector('.rt') ?? el;
    tile.setAttribute('aria-describedby', `${pop.id} ${keysHint.id}`);
    el.closest('.rl, .rs, .rc-h')?.querySelector('.rt-i')?.setAttribute('aria-expanded', 'true');
  }
  function place() {
    if (pop.hidden || !anchor?.isConnected) return;
    const r = (anchor.closest('.rl, .rs, .rc-h') ?? anchor).getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const vw = innerWidth;
    const vh = innerHeight;
    let left;
    let top;
    // Wide: beside the whole rail (so a compare column's facts never cover the table).
    const edge = Math.min(r.left, root.getBoundingClientRect().left);
    if (wideMedia.matches && edge - pw - 14 >= 8) {
      left = edge - pw - 14;
      top = clamp(r.top + r.height / 2 - ph / 2, 8, vh - ph - 8);
    } else {
      left = clamp(r.left + r.width / 2 - pw / 2, 8, vw - pw - 8);
      top = r.top - ph - 10 >= 8 ? r.top - ph - 10 : Math.min(r.bottom + 10, vh - ph - 8);
    }
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
  function unlink() {
    if (!anchor) return;
    const scope = anchor.closest('.rl, .rs, .rc-h');
    scope?.querySelector('.rt')?.setAttribute('aria-describedby', keysHint.id);
    scope?.querySelector('.rt-i')?.setAttribute('aria-expanded', 'false');
  }
  function hide() {
    clearTimeout(hoverTimer);
    unlink();
    anchor = null;
    pinned = false;
    pop.hidden = true;
    delete pop.dataset.for;
  }
  const toggle = (key, el) =>
    !pop.hidden && pinned && pop.dataset.for === key ? hide() : show(key, el, true);

  // ---------- overview ----------
  let lastVm = null;
  /** { parts, shown } while the overview is shown (shown: the part the figure glides to); null
   *  shows the open questions. */
  let overview = null;

  /** The build's parts, each a button that reopens its question: the step bar's long form. */
  function overviewHtml() {
    const items = overview.parts.map((p) => {
      const kind = kindOf(p);
      const kindLabel = KIND_LABEL[kind] ?? stepName(p.slot);
      // The part's own words without its kind repeated ("Engine: llama.cpp" under "Engine").
      const name = bareTitle(p.title, kindLabel);
      const key = `ov-${p.slot}`;
      // Its facts (estimates marked) are in the details: hover, focus, the I key or long-press.
      const info = addDetails(key, p.title, p.lines ?? [], [name]);
      const label = phrases.say('ui.steps.change', { name: kindLabel, pick: name });
      return (
        `<li class="rl ov-part" data-key="${esc(key)}">` +
        `<button type="button" class="rt rt-row rt-part" data-part="${esc(p.slot)}" data-action="focus:${esc(p.slot)}"${info ? ` data-detail="${esc(key)}" aria-keyshortcuts="I"` : ''} tabindex="-1" aria-label="${esc(label)}">` +
        `<span class="rt-g">${partGlyph(p, kind)}</span>` +
        `<span class="rt-t"><span class="rt-l">${esc(name)}</span><span class="rt-f">${esc(kindLabel)}</span></span></button></li>`
      );
    });
    return (
      `<section class="rg rg-ov" data-key="g-overview" aria-labelledby="${uid}-ov-h">` +
      headHtml(
        'ov',
        'Your build',
        [toolHtml('data-key="ov-back" data-ov="back"', 'back', 'Back to choices')],
        `${uid}-ov-h`,
      ) +
      `<ul class="rg-tiles rg-rows ov-list" role="list" data-key="ov-list" data-pg="ov-list" data-pg-kind="other" aria-label="Parts of your build">${items.join('')}</ul>` +
      pagerHtml('ov-list') +
      `</section>`
    );
  }

  const partTile = (slot) => body.querySelector(`[data-part="${CSS.escape(slot)}"]`);
  /** Glide the figure to a part while it is hovered or focused in the overview. */
  function showPart(slot) {
    if (!overview || overview.shown === slot) return;
    overview.shown = slot;
    onFocusPart(slot);
  }

  function leaveOverview({ notify }) {
    if (!overview) return;
    const had = root.contains(document.activeElement);
    const shown = overview.shown;
    overview = null;
    if (shown) onFocusPart(null);
    render();
    if (had)
      (steps.querySelector('[data-ov="open"]') ?? body.querySelector('.rt[tabindex="0"]'))?.focus({
        preventScroll: true,
      });
    if (notify) onOverviewClose();
  }

  /** Show the parts of the build (or, with null, the open questions again). */
  function showOverview(parts) {
    if (!parts) return leaveOverview({ notify: false });
    const entering = !overview;
    const had = root.contains(document.activeElement);
    overview = { parts, shown: overview?.shown ?? null };
    if (entering) lead = null;
    render();
    if (entering && had)
      (partTile(parts[0]?.slot ?? '') ?? body.querySelector('[data-ov="back"]'))?.focus({
        preventScroll: true,
      });
  }

  // ---------- events ----------
  let suppressClick = false;
  let press = null;

  body.addEventListener('click', (e) => {
    const info = e.target.closest('[data-info]');
    if (info) {
      e.preventDefault();
      toggle(info.dataset.info, info);
      return;
    }
    const sheet = e.target.closest('[data-export]');
    if (sheet) {
      e.preventDefault();
      hide();
      exportSheet(sheet.dataset.export);
      return;
    }
    const go = e.target.closest('[data-pg-go]');
    if (go) {
      e.preventDefault();
      if (go.getAttribute('aria-disabled') === 'true') return;
      pageBy(go.closest('[data-pg-for]').dataset.pgFor, Number(go.dataset.pgGo));
      return;
    }
    const ov = e.target.closest('[data-ov]');
    if (ov) {
      e.preventDefault();
      hide();
      leaveOverview({ notify: true });
      return;
    }
    // A part of the build reopens its question, like its chip in the step bar.
    const part = e.target.closest('[data-part]');
    if (part) {
      e.preventDefault();
      hide();
      const rect = part.getBoundingClientRect();
      leaveOverview({ notify: true });
      onAction(part.dataset.action, rect);
      return;
    }
    const src = e.target.closest('[data-src]');
    if (src) {
      e.preventDefault();
      hide();
      const entry = srcs.get(src.dataset.src);
      if (entry) sourcePop().open(src, entry);
      return;
    }
    // "Show all (n)" opens the whole list (its kinds as tabs); "Show fewer" closes it.
    const all = e.target.closest('[data-pg-all]');
    const tab = !all && e.target.closest('[data-grp-go]');
    if (all || tab) {
      e.preventDefault();
      hide();
      const key = all
        ? all.closest('[data-pg-for]').dataset.pgFor
        : tab.closest('.rg').querySelector('.rg-pager')?.dataset.pgFor;
      if (all && allOpen.has(key)) allOpen.delete(key);
      else if (all) allOpen.set(key, { tab: null });
      else if (allOpen.has(key)) allOpen.get(key).tab = tab.dataset.grpGo;
      const st = pages.get(key);
      if (st) Object.assign(st, { page: 0, auto: true });
      render();
      return;
    }
    const cmp = e.target.closest('[data-cmp]');
    if (cmp) {
      e.preventDefault();
      hide();
      onAction(`cmpc:${cmp.dataset.cmp}`, cmp.getBoundingClientRect());
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    e.preventDefault();
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    hide();
    onAction(btn.dataset.action, btn.getBoundingClientRect());
  });

  body.addEventListener('keydown', (e) => {
    const tile = e.target.closest('.rt');
    if (e.key === 'Escape' && !pop.hidden) {
      e.preventDefault();
      hide();
      return;
    }
    if (e.key === 'Escape' && overview) {
      e.preventDefault();
      leaveOverview({ notify: true });
      return;
    }
    if (!tile) return;
    if (e.key === 'i' || e.key === 'I' || e.key === '?') {
      e.preventDefault();
      toggle(tile.dataset.detail, tile);
      return;
    }
    // The group's lists page together (pageIn): arrows run through all of this page's options.
    const group = tile.closest('.rg') ?? tile.closest('.rg-tiles');
    const key = group.querySelector('.rg-pager')?.dataset.pgFor;
    const lists = tile.closest('[data-pg]')
      ? [...group.querySelectorAll('.rg-tiles[data-pg]')]
      : [tile.closest('.rg-tiles')];
    const shown = () =>
      lists.flatMap((l) => [...l.querySelectorAll(':scope > .rl:not([hidden]) > .rt')]);
    const list = shown();
    const i = list.indexOf(tile);
    // Turn the page (wrapping from the last to the first) and land on its first or last option.
    const turn = (delta, at, wrap) => {
      if (!key || !pageBy(key, delta, wrap)) return false;
      const now = shown();
      const t = at === 'last' ? now.at(-1) : now[0];
      if (t) moveTo(t);
      return true;
    };
    if (e.key === 'PageDown' || e.key === 'PageUp') {
      e.preventDefault();
      turn(e.key === 'PageDown' ? 1 : -1, 'first', false);
      return;
    }
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    let j = null;
    // In a grid (names in rows) up and down move by row, to the nearest tile in the column.
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') j = verticalOf(list, i, step);
    if (j == null && step) {
      j = i + step;
      // Past a page's first or last option the arrows turn the page.
      if (j < 0 || j >= list.length) {
        e.preventDefault();
        if (turn(step, step > 0 ? 'first' : 'last', true)) return;
        j = (j + list.length) % list.length;
      }
    } else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = list.length - 1;
    if (j == null) return;
    e.preventDefault();
    moveTo(list[j]);
  });

  // A model's usage (select) and users (number field): a change is one click action. Typing commits
  // on Enter or when the field is left; arrow keys and the spinner settle for a moment first, so
  // one held key is one turn.
  let typed = null;
  const commitField = (el) => {
    clearTimeout(typed);
    typed = null;
    let value = el.value;
    if (el.type === 'number') {
      const n = Math.round(Number(value));
      if (!Number.isFinite(n)) return;
      value = String(clamp(n, USERS_MIN, USERS_MAX));
      el.value = value;
    }
    delete el.dataset.dirty;
    if (value !== el.getAttribute('value') || el.tagName === 'SELECT')
      onAction(`set:${el.dataset.set}:${value}`, el.getBoundingClientRect());
  };
  body.addEventListener('input', (e) => {
    const el = e.target.closest?.('input[data-set]');
    if (el) el.dataset.dirty = '1';
  });
  body.addEventListener('change', (e) => {
    const el = e.target.closest?.('[data-set]');
    if (!el) return;
    if (el.tagName === 'SELECT') return commitField(el);
    clearTimeout(typed);
    typed = setTimeout(() => commitField(el), 450);
  });
  body.addEventListener('keydown', (e) => {
    const el = e.target.closest?.('input[data-set]');
    if (el && e.key === 'Enter') {
      e.preventDefault();
      commitField(el);
    }
  });

  body.addEventListener('focusin', (e) => {
    const tile = e.target.closest('.rt');
    if (!tile) return;
    for (const t of tile.closest('.rg-tiles').querySelectorAll(':scope > .rl > .rt'))
      t.tabIndex = t === tile ? 0 : -1;
    if (tile.matches(':focus-visible')) show(tile.dataset.detail, tile, false);
    if (overview && tile.dataset.part) showPart(tile.dataset.part);
  });
  body.addEventListener('focusout', (e) => {
    if (!pinned && e.target.closest('.rt')) hide();
  });

  // A click or tap puts hover details away. They come back only once the mouse really moves (a
  // tile that slides in under a resting pointer does not count), and not on the clicked option
  // until the pointer has left it.
  let quiet = null;
  let still = false;
  const hoverTile = (tile) => {
    if (!tile || pinned || anchor === tile || quiet?.contains(tile)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => show(tile.dataset.detail, tile, false), 280);
  };
  body.addEventListener('pointerdown', (e) => {
    quiet = e.target.closest('.rl');
    still = true;
    if (!pinned) hide();
  });
  body.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'mouse' && !still) hoverTile(e.target.closest('.rt'));
    const part = overview && e.target.closest('[data-part]');
    if (part) showPart(part.dataset.part);
  });
  document.addEventListener(
    'pointermove',
    (e) => {
      if (!still || e.pointerType !== 'mouse' || !(e.movementX || e.movementY)) return;
      still = false;
      if (body.contains(e.target)) hoverTile(e.target.closest('.rt'));
    },
    { passive: true },
  );
  body.addEventListener('pointerout', (e) => {
    if (e.pointerType !== 'mouse' || pinned) return;
    const from = e.target.closest('.rl');
    if (!from || from.contains(e.relatedTarget)) return;
    if (from === quiet) quiet = null;
    clearTimeout(hoverTimer);
    // Details stay only for a tile reached from the keyboard; a clicked tile keeps no tooltip.
    const keyed = document.activeElement === anchor && anchor?.matches(':focus-visible');
    if (anchor && from.contains(anchor) && !keyed) hide();
  });

  // Long-press on touch opens the details instead of choosing.
  body.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const tile = e.target.closest('.rt');
    if (!tile?.dataset.detail) return;
    press = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        suppressClick = true;
        show(tile.dataset.detail, tile, true);
      }, LONG_PRESS_MS),
    };
  });
  const endPress = () => press && (clearTimeout(press.timer), (press = null));
  body.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) endPress();
  });
  body.addEventListener('pointerup', endPress);
  body.addEventListener('pointercancel', endPress);
  body.addEventListener('contextmenu', (e) => e.target.closest('.rt') && e.preventDefault());

  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && pinned && !root.contains(e.target) && !pop.contains(e.target)) hide();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden && !root.contains(e.target)) hide();
  });
  root.addEventListener('scroll', () => !pop.hidden && place(), { capture: true, passive: true });
  addEventListener('resize', () => !pop.hidden && place(), { passive: true });

  // ---------- step bar and the rail's foot ----------
  /** Focus the options of the question in front (its roving tile), else its first control. */
  const focusOptions = () => {
    const shown = (el) => !el.closest('[hidden], .leaving');
    (
      [...body.querySelectorAll('.rt[tabindex="0"]')].find(shown) ??
      [...body.querySelectorAll('.rg button')].find(shown)
    )?.focus({ preventScroll: true });
  };
  steps.addEventListener('click', (e) => {
    const b = e.target.closest('button.st-b');
    if (!b) return;
    e.preventDefault();
    hide();
    if (b.hasAttribute('data-steps-fold')) {
      stepsOpen = !stepsOpen;
      fit();
      return;
    }
    if (b.dataset.ov === 'open') return onOverview();
    if (overview) leaveOverview({ notify: true });
    // The active chip: its question is already in front; go to its options.
    if (b.hasAttribute('data-st-now')) return focusOptions();
    onAction(b.dataset.action, b.getBoundingClientRect());
  });
  // One tab stop for the step bar; arrows (Home, End) move between its chips.
  steps.addEventListener('keydown', (e) => {
    const b = e.target.closest('button.st-b');
    if (!b) return;
    const all = [...steps.querySelectorAll('button.st-b')].filter((c) => c.offsetParent);
    const i = all.indexOf(b);
    const j =
      { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key] ??
      (e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null);
    if (j == null) return;
    e.preventDefault();
    const t = all[(j + all.length) % all.length];
    for (const c of all) c.tabIndex = c === t ? 0 : -1;
    t.focus();
  });
  nextBar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lead]');
    if (!b) return;
    hide();
    lead = b.dataset.lead;
    fit();
    focusOptions();
  });

  // An opened <details> (an Explain panel's sources) changes what fits.
  body.addEventListener('toggle', () => fit(), true);

  let stepsLast = null;
  /** Draw the step bar; focus stays on the chip it was on (by key). */
  function renderSteps() {
    const html = lastVm ? stepsHtml(lastVm) : '';
    if (html === stepsLast) return;
    stepsLast = html;
    const had = steps.contains(document.activeElement)
      ? document.activeElement.closest('.st')?.dataset.key
      : null;
    steps.innerHTML = html;
    steps.hidden = !html;
    const back = had && steps.querySelector(`[data-key="${CSS.escape(had)}"] .st-b`);
    const home = back || steps.querySelector('.st-b[aria-current]');
    if (home) home.tabIndex = 0;
    if (back) back.focus({ preventScroll: true });
  }

  // ---------- fitting: the rail never scrolls ----------
  const over = () => body.scrollHeight > body.clientHeight + 1;
  let fitting = false;
  let promote = false; // a suggestion past the first page: draw it first (tiles())
  let nextLast = '';
  /**
   * Fit the rail to its height: earlier step chips fold behind "+N" past two lines; the panel in
   * front shows the rows of its list that fit, with a pager for the rest; other panels show only
   * when they fit too (advanced), else as a way to them at the foot.
   */
  function fit() {
    if (fitting || !root.isConnected || !body.clientHeight) return;
    fitting = true;
    // Rows on their way out (leave animation) take no room.
    root.classList.add('is-fitting');
    try {
      fitSteps();
      fitBody();
    } finally {
      root.classList.remove('is-fitting');
      fitting = false;
    }
    if (promote) {
      promote = false;
      render();
    }
  }

  function fitSteps() {
    const fold = steps.querySelector('.st-fold');
    if (!fold) return;
    const chips = [...steps.querySelectorAll('.st:not(.st-fold)')];
    for (const li of chips) li.hidden = false;
    fold.hidden = true;
    const rows = () =>
      new Set([fold, ...chips].filter((li) => li.offsetParent).map((li) => li.offsetTop)).size;
    // Folded first: kept chips (dimmed, not controls), then the oldest picks. Never the first
    // chip, the model or the machine (the picks changed most), nor the active ones.
    const foldable = chips
      .filter(
        (li, i) =>
          i > 0 &&
          !NEVER_FOLD.has(li.dataset.slot) &&
          !li.querySelector('.is-now, .is-need, .is-next') &&
          !li.hasAttribute('data-adv'),
      )
      .sort((a, b) => Number(b.matches(':has(.is-kept)')) - Number(a.matches(':has(.is-kept)')));
    let n = 0;
    // Two lines of chips on a wide rail, one on a phone; the rest fold behind "+N".
    const most = root.clientWidth < 520 ? 1 : 2;
    if (rows() > most) {
      fold.hidden = false;
      if (!stepsOpen) while (rows() > most && n < foldable.length) foldable[n++].hidden = true;
    } else stepsOpen = false;
    // Nothing left to fold (only the first chip and the active ones): no "+0".
    if (!stepsOpen && !n) fold.hidden = true;
    const b = fold.firstElementChild;
    b.textContent = stepsOpen ? '−' : `+${n}`;
    b.setAttribute(
      'aria-label',
      stepsOpen ? phrases.say('ui.steps.fewer') : phrases.say('ui.steps.earlier', { n }),
    );
    b.setAttribute('aria-expanded', String(stepsOpen));
    // The tab stop stays on a chip that is shown.
    const shown = [...steps.querySelectorAll('button.st-b')].filter((c) => c.offsetParent);
    if (shown.length && !shown.some((c) => c.tabIndex === 0)) {
      for (const c of steps.querySelectorAll('button.st-b')) c.tabIndex = -1;
      (shown.find((c) => c.hasAttribute('aria-current')) ?? shown.at(-1)).tabIndex = 0;
    }
  }

  function fitBody() {
    const groups = [...body.children].filter(
      (g) => g.classList.contains('rg') && !g.classList.contains('leaving'),
    );
    for (const g of groups) g.hidden = false;
    const front = groups.find((g) => g.dataset.key === lead) ?? groups[0];
    if (front === groups[0]) lead = null;
    const others = groups.filter((g) => g !== front);
    for (const g of others) g.hidden = true;
    // Simple mode: one question at a time; panels that are not questions keep a way to them.
    const adv = document.documentElement.dataset.mode === 'advanced';
    const linkable = (g) => adv || !g.hasAttribute('data-q') || g === groups[0];
    // One way on at the foot: the next panel after the one in front, else back to the first.
    const foot = (list) => {
      const at = groups.indexOf(front);
      const one = list.find((g) => groups.indexOf(g) > at) ?? list[0];
      const html = (one ? [one] : [])
        .map((g) => {
          const title =
            g.dataset.title ||
            g.querySelector('.rg-q, .rs-title')?.textContent.trim() ||
            g.getAttribute('aria-label') ||
            '';
          if (!title) return '';
          const word = groups.indexOf(g) < groups.indexOf(front) ? 'ui.next.back' : 'ui.next.panel';
          return `<button type="button" class="rail-link" data-lead="${esc(g.dataset.key)}">${esc(phrases.say(word, { title }))}${CHEV('M4.5 2.5 8 6l-3.5 3.5')}</button>`;
        })
        .join('');
      if (html === nextLast) return;
      nextLast = html;
      nextBar.innerHTML = html;
      nextBar.hidden = !html;
    };
    foot(others.filter(linkable));
    if (front) pageIn(front);
    if (!adv) return;
    for (const g of others) {
      g.hidden = false;
      if (over()) {
        g.hidden = true;
        break;
      }
    }
    foot(others.filter((g) => g.hidden && linkable(g)));
  }

  /**
   * Page a panel: its content opened up into rows (list items, a summary's rows, a card's parts
   * when the card alone is taller than the room), as many whole rows as fit. Simple mode shows the
   * first page only (the suggestion and the current pick lead it) and "Show all (n)"; Show all
   * (one kind at a time when the list has kinds) and advanced mode page through the rest. The
   * question, "Keep …", the worded actions and the route pills stay on every page.
   */
  function pageIn(g) {
    // Rows hidden by an earlier fit come back first (template `hidden` stays as it is).
    for (const el of g.querySelectorAll('[data-pgh]')) {
      el.hidden = false;
      delete el.dataset.pgh;
    }
    let pager = g.querySelector('.rg-pager');
    if (!pager) {
      // A panel without a list of its own (evidence, capacity, legs) pages too.
      g.insertAdjacentHTML('beforeend', pagerHtml(g.dataset.key ?? 'panel'));
      pager = g.lastElementChild;
    }
    const key = pager.dataset.pgFor;
    let st = pages.get(key);
    if (!st) pages.set(key, (st = { page: 0, auto: true, count: 1 }));
    const lists = [...g.querySelectorAll('[data-pg]')].filter((l) => !l.closest('.leaving'));
    const all = allOpen.get(key) ?? null;
    const one = !all && document.documentElement.dataset.mode !== 'advanced';
    g.classList.toggle('is-all', Boolean(all));
    const out = (el) => {
      if (el.hidden) return 0;
      el.hidden = true;
      el.dataset.pgh = '';
      return 1;
    };
    // Show all with kinds: the rows of the kind chosen.
    if (all && g.querySelector('.rg-tabs'))
      for (const l of lists)
        for (const li of l.children) if ((li.dataset.grp ?? OTHER) !== all.tab) out(li);
    // Simple mode's one page: a capped list (a shortlist: three rows), and parts for Show all only.
    let capped = 0;
    if (one) {
      for (const l of g.querySelectorAll('[data-pg-cap]'))
        for (const li of [...l.children].slice(+l.dataset.pgCap)) capped += out(li);
      for (const el of g.querySelectorAll('[data-all]')) capped += out(el);
    }
    const allBtn = pager.querySelector('.pg-all');
    const options = lists.some((l) => /^(?:options|short)$/.test(l.dataset.pgKind));
    const many = new Set(g.querySelectorAll('[data-pg] > li, .sl-list > li')).size;
    allBtn.textContent = all
      ? phrases.say('ui.all.fewer')
      : options
        ? phrases.say('ui.all.show', { n: many })
        : phrases.say('ui.all.more');
    const showPager = (on, paged) => {
      pager.hidden = !on;
      allBtn.hidden = !(all || one);
      pager.classList.toggle('no-pages', !paged);
    };
    showPager(Boolean(all || capped), false);
    if (!over()) {
      st.count = 1;
      st.page = 0;
      tabStops(lists);
      return;
    }
    showPager(true, !one);
    // Only what is laid out counts (advanced-only parts are display: none in simple mode); what
    // is pinned stays on every page: the question, "Keep …" under it, the route pills, the kind
    // tabs and, in simple mode, the one worded action ("Not sure? Help me choose"). Advanced's
    // many worded actions (must-haves, other ways on) page like rows.
    const pinned = `.rg-head, .rg-head + .rg-acts, .rg-pager, .rg-routes, .rg-tabs${one ? ', .rg-acts' : ''}`;
    const keep = (el) =>
      !el.matches(`${pinned}, .leaving, [hidden]`) && el.getClientRects().length > 0;
    const OPEN_ACTS = one ? '' : ', .rg-acts:not(.rg-head + .rg-acts)';
    const kids = (el) => [...el.children].filter(keep);
    // Containers of rows open up; the question and its tools stay on every page.
    const OPEN = `[data-pg], .rg-pin, .rs, .sl-list, .sl-out, ul, ol, .kx-pg${OPEN_ACTS}`;
    const units = [];
    const walk = (el) => {
      if (el.matches(OPEN) && kids(el).length) kids(el).forEach(walk);
      else units.push(el);
    };
    kids(g).forEach(walk);
    if (units.length < 2) return;
    const excess = () => body.scrollHeight - body.clientHeight;
    const budget =
      units.at(-1).getBoundingClientRect().bottom -
      units[0].getBoundingClientRect().top -
      excess() -
      1;
    // A unit taller than the room (a long card) pages by its own parts; a one-line shortlist row
    // never does.
    for (let depth = 0; depth < 4; depth++) {
      let opened = false;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u.getBoundingClientRect().height > budget && !u.matches('.sl-r') && kids(u).length) {
          units.splice(i, 1, ...kids(u));
          opened = true;
        }
      }
      if (!opened) break;
    }
    const hideRows = (from, to) =>
      units.forEach((u, i) => {
        const hide = i < from || i >= to;
        u.hidden = hide;
        if (hide) u.dataset.pgh = '';
        else delete u.dataset.pgh;
      });
    // Rows as laid out with everything shown: units side by side (a grid) share one.
    hideRows(0, units.length);
    const rowStart = [];
    let lastTop = null;
    units.forEach((u, i) => {
      const top = u.getBoundingClientRect().top;
      rowStart.push(lastTop != null && Math.abs(top - lastTop) < 2 ? rowStart[i - 1] : i);
      lastTop = top;
    });
    // Each page takes the longest run of whole rows that leaves the rail without overflow,
    // measured (a binary search over where the page ends); a single row too tall still gets
    // a page of its own. Simple mode needs the first page only.
    const starts = [0];
    for (let s = 0; s < units.length && !(one && starts.length > 1);) {
      let lo = s + 1;
      let hi = units.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        hideRows(s, mid);
        if (excess() <= 1) lo = mid;
        else hi = mid - 1;
      }
      let end = lo;
      if (end < units.length && rowStart[end] !== end && rowStart[end] > s) end = rowStart[end];
      if (end < units.length) starts.push(end);
      s = end;
    }
    const room = starts[1] ?? units.length;
    // The suggestion and the current pick belong on the first page: past it, they move first
    // (tiles()) and the rail draws again.
    for (const l of all ? [] : lists) {
      const own = [...l.children];
      const first = own.filter((el) => {
        const i = units.indexOf(el);
        return i >= 0 && i < room;
      }).length;
      if (l.dataset.pgKind === 'options') {
        const lead = own.findLastIndex(
          (it) => it.querySelector('.mk-sugg') || it.querySelector('.is-current'),
        );
        if (lead >= first && firstPage.get(l.dataset.pg) !== first) promote = true;
      }
      firstPage.set(l.dataset.pg, first);
    }
    if (one) {
      st.count = 1;
      st.page = 0;
      hideRows(0, room);
      tabStops(lists);
      return;
    }
    // Until the pages are turned by hand, the page with the current pick (or the one heard).
    if (st.auto) {
      const cur = units.findIndex(
        (u) => u.matches('.is-current') || u.querySelector('.is-current'),
      );
      const at = cur >= 0 ? cur : units.findIndex((u) => u.querySelector('.is-hint'));
      st.page = at >= 0 ? starts.findLastIndex((s) => s <= at) : 0;
    }
    const count = starts.length;
    st.count = count;
    st.page = Math.max(0, Math.min(count - 1, st.page));
    hideRows(starts[st.page], starts[st.page + 1] ?? units.length);
    const kind = options ? 'options' : 'other';
    const n = st.page + 1;
    const prev = pager.querySelector('.pg-prev');
    const next = pager.querySelector('.pg-next');
    const pw = phrases.say(`ui.page.prev.${kind}`);
    const nw = phrases.say(`ui.page.next.${kind}`);
    prev.querySelector('.pg-w').textContent = pw;
    next.querySelector('.pg-w').textContent = nw;
    prev.setAttribute(
      'aria-label',
      phrases.say('ui.page.aria', { label: pw, page: Math.max(1, n - 1), pages: count }),
    );
    next.setAttribute(
      'aria-label',
      phrases.say('ui.page.aria', { label: nw, page: Math.min(count, n + 1), pages: count }),
    );
    prev.setAttribute('aria-disabled', String(n === 1));
    next.setAttribute('aria-disabled', String(n === count));
    pager.querySelector('.pg-n').textContent = phrases.say('ui.page.count', {
      page: n,
      pages: count,
    });
    tabStops(lists);
  }
  /** Each list's tab stop sits on an option shown. */
  function tabStops(lists) {
    for (const l of lists) {
      if (!l.matches('.rg-tiles')) continue;
      const vis = [...l.querySelectorAll(':scope > .rl:not([hidden]) > .rt')];
      if (vis.length && !vis.some((t) => t.tabIndex === 0)) {
        for (const t of l.querySelectorAll(':scope > .rl > .rt')) t.tabIndex = -1;
        (vis.find((t) => t.classList.contains('is-current')) ?? vis[0]).tabIndex = 0;
      }
    }
  }

  /** Turn a list's page; false at its first or last page (unless `wrap`) or with one page. */
  function pageBy(key, delta, wrap = false) {
    const st = pages.get(key);
    if (!st || st.count < 2) return false;
    let p = st.page + delta;
    if (p < 0 || p >= st.count) {
      if (!wrap) return false;
      p = (p + st.count) % st.count;
    }
    st.page = p;
    st.auto = false;
    hide();
    fit();
    return true;
  }
  /** "More", "next" or "previous" said aloud: turn the page of the list in front. */
  function page(delta) {
    const g = [...body.children].find(
      (x) => x.classList.contains('rg') && !x.hidden && !x.classList.contains('leaving'),
    );
    const pager = g?.querySelector('.rg-pager:not([hidden])');
    if (!pager) return false;
    const key = pager.dataset.pgFor;
    // Simple mode's one page: "more" opens Show all.
    if (pager.classList.contains('no-pages')) {
      if (delta < 0 || allOpen.has(key)) return false;
      allOpen.set(key, { tab: null });
      render();
      return true;
    }
    return pageBy(key, delta);
  }

  // ---------- update ----------
  /** Rebuild the rail from `build()`, which fills the details and data-sheet maps afresh. */
  function paint(build) {
    details = new Map();
    srcs = new Map();
    sheets = new Map();
    tipCache.clear();
    entered = [];
    leaving = 0;
    refocus = false;
    const tpl = document.createElement('template');
    tpl.innerHTML = build();
    const next = document.createElement('div');
    next.append(tpl.content);
    // One option name under two questions ("Data in the EU" as a must and as a nice-to-have):
    // each button also says which question it answers.
    const byName = new Map();
    for (const b of next.querySelectorAll('button[aria-label]')) {
      const k = b.getAttribute('aria-label');
      byName.set(k, [...(byName.get(k) ?? []), b]);
    }
    for (const [k, same] of byName) {
      if (same.length < 2) continue;
      const qs = same.map((b) => b.closest('section')?.querySelector('.rg-q')?.textContent ?? '');
      if (new Set(qs).size < 2) continue;
      same.forEach((b, i) => qs[i] && b.setAttribute('aria-label', `${k} (${qs[i]})`));
    }
    patchChildren(body, next);

    for (const list of body.querySelectorAll('.rg-tiles')) rove(list);
    // Fields show the build's values unless someone is typing in them.
    for (const el of body.querySelectorAll('[data-set]')) {
      if (el.dataset.dirty && el === document.activeElement) continue;
      const want =
        el.tagName === 'SELECT'
          ? (el.querySelector('option[selected]')?.value ?? el.value)
          : el.getAttribute('value');
      if (el.value !== want) el.value = want;
    }
    if (sheets.size) loadSheet().catch(() => {});
    for (const t of body.querySelectorAll('.rt:not([aria-describedby])'))
      t.setAttribute('aria-describedby', t.dataset.detail ? keysHint.id : keysOnly.id);

    // New content: the question and its tools show at once; only the options (rows, tiles, notes)
    // come in, quickly staggered. Containers never fade, or their heading would wait with them.
    if (entered.length && !reduceMotion.matches) {
      const d0 = leaving ? LEAVE_MS - 40 : 0;
      let i = 0;
      const leaves = entered.filter(
        (el) =>
          !el.matches('.rg, .rg-head, .rg-q, .rg-tools, .rg-tools *, h2, h3, [data-key^="sep"]') &&
          !el.querySelector('[data-key]'),
      );
      for (const el of leaves) {
        el.classList.add('enter');
        if (el.classList.contains('rl') || el.classList.contains('ra')) i += 1;
        el.style.setProperty('--i', String(Math.min(i, 8)));
        el.style.setProperty('--d0', `${d0}ms`);
      }
      body.getBoundingClientRect(); // commit the start state so the transitions run
      requestAnimationFrame(() => {
        for (const el of leaves) el.classList.remove('enter');
      });
    }

    // Focus that sat in a tile that left goes to the new question's options (its roving tile),
    // not to a rail-wide tool above them.
    if (refocus) {
      const live = (el) => !el.closest('.leaving');
      const first =
        [...body.querySelectorAll('.rt[tabindex="0"]')].find(live) ??
        [...body.querySelectorAll('.rg .ra')].find(live);
      first?.focus({ preventScroll: true });
    }
    if (pop.dataset.for && (!details.has(pop.dataset.for) || !anchor?.isConnected)) hide();
    else if (pop.dataset.for) show(pop.dataset.for, anchor, pinned);
  }

  function render() {
    if (overview) paint(overviewHtml);
    else if (lastVm) {
      const vm = lastVm;
      paint(() => railHtml(vm));
    } else return;
    // A list that left the screen starts again at the page with its current pick.
    const live = new Set([
      ...[...body.querySelectorAll('[data-pg]')].map((l) => l.dataset.pg),
      ...[...body.querySelectorAll('.rg')].map((g) => g.dataset.key),
    ]);
    for (const k of pages.keys()) if (!live.has(k)) pages.delete(k);
    for (const k of allOpen.keys()) if (!live.has(k)) allOpen.delete(k);
    renderSteps();
    fit();
  }

  let lastFront = null;
  function update(vm) {
    // A new question in front brings the rail's first panel back to the front.
    const front = `${vm.displayed?.[0] ?? ''}|${vm.explain ? 'kx' : ''}|${vm.sections[0]?.key ?? ''}`;
    if (front !== lastFront) lead = null;
    lastFront = front;
    lastVm = vm;
    // Nothing decided any more (start over): there is no build to look at.
    if (overview && !vm.left.length) leaveOverview({ notify: true });
    else render();
  }

  return { update, showOverview, page };
}
