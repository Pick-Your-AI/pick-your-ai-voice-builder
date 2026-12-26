// Option rail: the open question's options as small drawn tiles beside the bench. Each tile draws
// what it stands for (model size, memory capacity, bits and memory use, context cost) with a word
// or two; the full facts open on demand (hover, keyboard focus, the I key, long-press or the info
// button). Rendering is keyed: tiles that stay morph in place, new ones come in one by one,
// removed ones leave fast.

import { ICONS, iconSvg, markSvg } from './icons.js';
import {
  briefText,
  chipText,
  gbOf,
  legCostWords,
  legsBlockedOnDevice,
  machineName,
} from './rail-words.js';
import {
  KIND_WORD,
  ROUTE_WORD,
  NO_RECORDS,
  actionSlot,
  billingText,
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
  hostOf,
  startLinkName,
  privacySources,
  rentalHostText,
  purchaseText,
  ratesText,
  communityPriceText,
  costFigureText,
  measuredSpeedText,
  privacyText,
  reqWord,
  requirementRows,
  restrictedClass,
  seatRuleText,
  shareText,
  wantedRequirements,
  subtitleOf,
  sourceButton,
  sourcePop,
  termText,
} from './candidate-view.js';
import { SLOT, SLOTS, phrases } from './domain.js';
import { FIT_WORDS } from './estimator.js';
import { termify, termsIn, termsLine } from './terms.js';
import { dayText } from './offers/sources.js';
import { fmtGb, fmtTps, money } from './units.js';

const WIDE = '(min-width: 1200px) and (orientation: landscape)';
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const wideMedia = matchMedia(WIDE);
const shortPhone = matchMedia('(min-width: 320px) and (max-width: 560px) and (max-height: 760px)');
const LEAVE_MS = 80; // rail.css .leaving
const LONG_PRESS_MS = 450;
const WARM_SLICE_MS = 8; // warm(): layout per idle slice, a part at a time
// The lines a panel's one page does without before a row (pageIn): the terms line, the
// shortlist's note, the speeds' basis.
const OPTIONAL_LINES = '.terms-line, [data-key="sl-note"], [data-opt]';
// The most an optional line takes besides its own height: its margins (rail.css .terms-line: 16
// px) and the gap after it (.rail-body: 24 px at most).
const OPT_SLACK_PX = 48;
// A first page worked out from the layout with every row shown (pageIn plainFrom) is laid out to
// confirm it when it ends this close to the room, either way.
const PLAIN_SLACK_PX = 3;
// A row of a paged list (an option, a plan's label and value, a shortlist card): paged whole,
// never opened into its parts (pageIn).
const ROW = '.sl, [data-pg] > li';
// A question with this many options or fewer shows them all at once (pageIn); a longer list is a
// catalog: its first page and "Show all (n)". One that takes several answers (the must-haves) is
// ticked through, not searched: up to twice as many show at once, paging if they must.
const QUESTION_MAX = 10;
const questionMax = (g) => (SLOT(g?.dataset.slot)?.multi ? 2 * QUESTION_MAX : QUESTION_MAX);
// A plan's primary rows (summaryHtml data-pin) stay on the first page when they fit.
const PLAN_PRIMARY = new Set(['Parts', 'Cost', 'Price', 'Speed']);
// Where a group's "Words used here" line goes (groupHtml): under its question, or under a result.
// It is filled from what is on screen once the group is laid out (fillTerms).
const TERMS_AT = '<!--terms-->';
const TERMS_LINE = '<p class="terms-line" data-key="terms-line" data-terms></p>';

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
// A status mark drawn (icons.js markSvg); "?" and anything else stays text.
const shapeHtml = (shape) => markSvg(shape) ?? esc(shape);
/** Text that may start with a status mark ("✓ Likely fits"), as HTML with the mark drawn. */
const markedHtml = (text) => {
  const s = String(text ?? '');
  const svg = markSvg(s[0]);
  return svg ? `${svg}${esc(s.slice(1))}` : esc(s);
};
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
// One formatter: Number#toLocaleString('en') builds a new one on every call.
const EN = new Intl.NumberFormat('en');
const fmt = (x) => EN.format(x >= 100 ? Math.round(x) : Math.round(x * 10) / 10);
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
const CHECK =
  '<svg class="mk-ic" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5l2.3 2.3L9.5 3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * A List / "Compare on a chart" switch (advanced) and, in the chart view, the note on what the
 * points are. `verb` names its actions ("pareto:chart", "offers:list"): they change only the
 * view, never the build (app.js).
 */
function viewSwitch(k, mode, verb, label, note) {
  const btn = (m, icon, word) =>
    `<button type="button" class="ra rg-vb" data-key="pv-${k}-${m}" data-action="${verb}:${m}" aria-pressed="${m === mode}">${iconSvg(icon, 16)}<span>${word}</span></button>`;
  return (
    `<div class="rg-view" role="group" aria-label="${esc(label)}" data-key="pv-${k}" data-adv>` +
    btn('list', 'simpler', 'List') +
    btn('chart', 'chart', 'Compare on a chart') +
    `</div>` +
    (mode === 'chart' ? `<p class="rg-note" data-key="pv-${k}-n" data-adv>${esc(note)}</p>` : '')
  );
}
// The steps the model chart (pareto.js) can stand in for, and the switch under the first of their
// questions on screen (`group.picker`: the view in use).
const PICKER_SLOTS = new Set(['family', 'model']);
const pickerSwitch = (group) =>
  group.picker
    ? viewSwitch(
        esc(group.key),
        group.picker,
        'pareto',
        'Show the models as',
        'Each point on the chart is a model: quality against price or memory. Pick one there, or go back to the list.',
      )
    : '';

// ---------- glyphs: the picture carries the number, the words wait in the details ----------

/** Capacity ring: log-scaled against the largest option shown, number in the middle. */
function ringGlyph(gb, max, badge) {
  const f = clamp(Math.log2(gb / 4) / Math.log2(Math.max(max, 8) / 4), 0.04, 1);
  return glyph(
    `<circle class="g-track" cx="24" cy="24" r="18"/>` +
      `<circle class="g-arc" cx="24" cy="24" r="18" pathLength="100" transform="rotate(-90 24 24)" style="stroke-dasharray:${(f * 100).toFixed(1)} 100"/>` +
      `<text class="g-num" x="24" y="22">${esc(fmtGb(gb))}</text><text class="g-unit" x="24" y="32">GB</text>` +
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
// Fit enums (estimator placements) as short badge words, from the one fit vocabulary
// (estimator FIT_WORDS): shape first, the tone repeats it.
const lowerFirst = (s) => s[0].toLowerCase() + s.slice(1);
const FIT_BADGE = Object.fromEntries(
  Object.entries(FIT_WORDS).map(([k, w]) => [k, [w.tone, w.icon, lowerFirst(w.text)]]),
);
// The same fits, said for a version or context next to the models already on the machine.
const BESIDE_BADGE = Object.fromEntries(
  Object.entries(FIT_WORDS).map(([k, w]) => [k, lowerFirst(w.beside)]),
);
// A row's speed: one figure, or a range ("175–246") while its engine or RAM is not said.
const tpsText = (b) => {
  const lo = fmtTps(b.tpsLow ?? b.tps);
  const hi = fmtTps(b.tpsHigh ?? b.tps);
  return lo === hi ? fmtTps(b.tps) : `${lo}–${hi}`;
};
/**
 * A row's badge from the option's own fields: { tps, measured, fit, beside, fastest }. Speed is
 * one conversation at its start (the headline, est.); a public run of the same build is marked.
 */
function badgeHtml(b) {
  if (!b) return { html: '', words: '' };
  const parts = [];
  const words = [];
  if (b.tps != null) {
    parts.push(`<span class="rt-bs">~${esc(tpsText(b))} tok/s</span>`);
    words.push(
      `about ${tpsText(b).replace('–', ' to ')} tokens a second at a conversation's start, estimated`,
    );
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
    parts.push(`<span class="rt-bf t-${fit[0]}">${shapeHtml(fit[1])} ${esc(w)}</span>`);
    words.push(w);
  }
  if (b.blocked) {
    parts.push(`<span class="rt-bf t-bad">${shapeHtml('✗')} blocked</span>`);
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
const MACHINE_ORDER = ['laptop', 'mac', 'pc', 'pcx', 'workstation', 'mini', 'server', 'phone'];
/** A pick as its step chip shows it (rail-words.js chipText); a version in short form first. */
const chipValue = (label, slot) => chipText(shortPick(label, slot), stepName(slot));
/** A step chip's words, one line: the pick's lead part, without its trailing aside or the split
 *  that follows a " · " ("Microsoft 365 Copilot Business", "10 requests a day"); the whole pick is
 *  the chip's tooltip and leads its accessible name. */
const chipShort = (label, slot) =>
  chipValue(label, slot)
    .split(' · ')[0]
    .replace(/\s+\([^()]*\)$/, '');
/** Escaped words with a hyphen ("add-on", "35B-A3B") kept whole: a title never breaks inside one. */
const keepWhole = (html) =>
  html.replace(/[^\s<>]+-[^\s<>]+/g, (w) => `<span class="rail-nw">${w}</span>`);
/**
 * A sentence's lead-in: its words before the first colon outside brackets ("Why a desktop, not a
 * rack server: it …"). A colon inside brackets ends the lead before them, so a bracket is never
 * left open ("Speed measured on a near setup (not matched: …)", r9 V-5). Null when the lead is
 * shorter than `min` or longer than `max` characters, or there is no colon.
 */
const leadIn = (text, min = 8, max = 60) => {
  let depth = 0;
  let open = -1;
  for (let i = 0; i < text.length - 1; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') {
      if (!depth) open = i;
      depth += 1;
    } else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ':' && /\s/.test(text[i + 1])) {
      const lead = text.slice(0, depth ? open : i).trimEnd();
      return lead.length >= min && lead.length <= max ? lead : null;
    }
  }
  return null;
};
/** A price's full words for a description, when its row shows them shortened and `said` lacks them. */
const fullPrice = (price, said = '') =>
  price && briefText(price) !== price && !String(said).includes(price)
    ? ` Price in full: ${String(price).replace(/\.$/, '')}.`
    : '';
/** A status's words without its drawn mark ("✓ Meets it (est.)" → "Meets it (est.)"). */
const statusWords = (status) => String(status?.[1] ?? '').replace(/^[✓◐✗?]\s*/, '');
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
/** A view model with a finished build ("Your plan"). */
const hasPlan = (vm) => Boolean(vm?.sections.some((s) => groupOf(s) === 'complete'));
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
    // The rail's room (app.js railRoom): measures it (reads only) and returns the write that
    // sets it. The rail measures it beside its own measures and sets it before it fits.
    onRoom = () => () => {},
    // A panel brought in front by its link (Next, Back) with no turn: its slot, for the reply.
    onLead = () => {},
    // The options on screen changed (shownActions): a price band or kind tab, a page turned.
    onShown = () => {},
  },
) {
  root.classList.add('rail');
  root.setAttribute('role', 'region');
  if (!root.hasAttribute('aria-label')) root.setAttribute('aria-label', 'Options');
  const uid = `rail${Math.random().toString(36).slice(2, 8)}`;
  // The keys, said once: as the description of the option in focus (aria-describedby), never as
  // text read in the flow (hidden: a description still reads it).
  const keysHint = Object.assign(document.createElement('span'), {
    id: `${uid}-keys`,
    hidden: true,
    textContent: 'Arrow keys move between options. Press I for details.',
  });
  // Options without details are not promised an I key.
  const keysOnly = Object.assign(document.createElement('span'), {
    id: `${uid}-keys0`,
    hidden: true,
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
  // A size the last fit already laid out for (the turn's own render fitted it) is not fitted again.
  let fitSize = '';
  /** The mode the rail was last drawn for (tileHtml draws each mode's own lines). */
  let advanced = document.documentElement.dataset.mode === 'advanced';
  /** The tallest the rail's body has been at this window size (fit()): drawRows' room. */
  let roomPx = 0;
  let roomAt = '';
  new ResizeObserver(() => {
    if (`${root.clientWidth}x${root.clientHeight}` !== fitSize) fit();
  }).observe(root);
  // Text measured before the fonts arrive runs a little shorter: measure again once they are in.
  document.fonts?.ready.then(() => fit());
  addEventListener('vb:mode', () => fit());
  /** Page shown per paged list, by its key: { page, auto } (auto: the page with the current pick). */
  const pages = new Map();
  /** Rows on a list's first page at the last fit, by key: a suggestion past them moves first. */
  const firstPage = new Map();
  /** The panel brought to the front from the rail's foot (its data-key); null: the first one. */
  let lead = null;
  // What an export did (a print window, or a download when pop-ups are blocked), said in the page.
  const toastEl = Object.assign(document.createElement('p'), { className: 'rail-toast' });
  toastEl.setAttribute('role', 'status');
  document.body.append(toastEl);
  let toastTimer = 0;
  // The next tap or key elsewhere (a panel opening, Compare) takes the note away: it never sits
  // over another panel's controls.
  const toastOff = (e) => {
    if (!toastEl.classList.contains('is-on') || toastEl.contains(e.target)) return;
    clearTimeout(toastTimer);
    toastEl.classList.remove('is-on');
  };
  document.addEventListener('pointerdown', toastOff, true);
  document.addEventListener('keydown', toastOff, true);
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
          : m.exportBuild(s.build, { format: s.format, focus: s.focus, view: s.view });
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

  /** Simple mode's shortlist of setups: this many machines, when the list has them (narrow.js
   *  FITS.solutions less its "Other setups" card: as many as fit, S-6). */
  const SIMPLE_SETUPS = 6;
  /** A setup that meets a stated requirement: units × machine, engine and version, the numbers. */
  function solutionTiles(sec, group, nav = null) {
    // Simple mode hides a setup's engine and version line, so the same machine with another engine
    // or version would read as a copy: there it shows the best-ranked setup per machine only, and
    // takes the next machines from past the list's limit (sec.more) until it has SIMPLE_SETUPS.
    let items = sec.items;
    if (!advanced && sec.more?.length) {
      const machines = new Set(items.map((it) => it.title));
      const extra = [];
      for (const it of sec.more) {
        if (machines.size >= SIMPLE_SETUPS) break;
        if (machines.has(it.title)) continue;
        machines.add(it.title);
        extra.push(it);
      }
      items = [...items, ...extra];
    }
    const fastest = Math.max(0, ...items.map((it) => Number(it.speedFrac) || 0));
    const seen = new Set();
    const out = items.map((item) => {
      const variant = seen.has(item.title);
      seen.add(item.title);
      const status = item.status ? statusWords(item.status) : '';
      const meter = fastest && Number(item.speedFrac) ? Number(item.speedFrac) / fastest : null;
      // Its name is the words it shows, in order (Choose last); the rest is its description (S-8).
      const describe = sentences([advanced ? '' : item.sub, status]) + fullPrice(item.price);
      const info = addDetails(
        item.key,
        item.title,
        [
          item.sub,
          item.speed,
          item.power,
          item.price,
          item.status && { text: status, tone: toneOf(item.status[0]) },
        ],
        [item.title],
        () => tipOf(item),
      );
      const sheetKey = `${item.key}-sheet`;
      sheets.set(sheetKey, { build: item.build, format: 'print' });
      const current = group.pill && item.hl;
      // Simple mode draws neither the other engines' and versions' copies nor the advanced lines.
      if (variant && !advanced) return '';
      return (
        `<li class="rl rl-sol" data-key="${esc(item.key)}"${variant ? ' data-adv' : ''}>` +
        `<button type="button" class="rt rt-sol${current ? ' is-current' : item.hl ? ' is-hint' : ''}" data-action="${esc(item.action)}"${info ? ` data-detail="${esc(item.key)}" aria-keyshortcuts="I"` : ''} tabindex="-1"${describe.trim() ? ` aria-description="${esc(describe.trim())}"` : ''}>` +
        (advanced
          ? `<span class="rt-g">${countGlyph(item.count, item.icon ?? 'gpu')}${statusBadge(item.status)}</span>`
          : '') +
        `<span class="rt-t"><span class="rt-l">${keepWhole(esc(item.title))}</span>${advanced ? `<span class="rt-s">${esc(item.sub)}</span>` : ''}` +
        (meter
          ? `<span class="rt-meter" aria-hidden="true">${BOLT}<span class="rt-bar"><span class="rt-fill" style="transform:scaleX(${clamp(meter).toFixed(3)})"></span></span></span>`
          : '') +
        `<span class="rt-n">${esc(item.speed)}</span><span class="rt-n">${esc(item.power)}</span><span class="rt-n rt-price">${esc(briefText(item.price))}</span>` +
        `</span>` +
        // The shortlist's shared card: Choose at the card's foot on the right, the data sheet on
        // the left (rail.css .rt-sol).
        `<span class="sl-rc">${current ? `${iconSvg('pick', 16)}Chosen` : 'Choose'}</span></button>` +
        (advanced && info
          ? `<button type="button" class="rt-i" data-info="${esc(item.key)}" tabindex="-1" aria-label="Details: ${esc(item.title)}" aria-expanded="false">i</button>`
          : '') +
        `<button type="button" class="rt-x" data-export="${esc(sheetKey)}" aria-label="${esc(`${item.sheet}: ${item.title}, ${item.sub}`)}">${iconSvg('sheet', 14)}<span>${esc(item.sheet)}</span></button>` +
        `</li>`
      );
    });
    // Its "Other setups (n)": narrow.js's, else one pageIn shows when they do not all fit.
    nav ??= foldNav(
      sec,
      group,
      items.filter((it, i) => out[i]),
    );
    const list = `<ul class="rg-tiles rg-rows rg-sols${nav ? ' rg-in' : ''}" role="list" data-key="tiles-${esc(sec.key)}" aria-label="${esc(group.headingText || 'Options')}">${out.join('')}</ul>`;
    return nav
      ? `<div class="rg-tiles rg-rows rg-join" data-key="join-${esc(sec.key)}">${list}${nav.map((it) => navTile(it, 'row')).join('')}</div>`
      : list;
  }

  /** Data-sheet export buttons (the complete build), with `more` (its comparisons) on their row. */
  function sheetButtons(sec, key, more = []) {
    const html = sec.items
      .map((it) => {
        const k = `${it.key}-sheet`;
        sheets.set(k, { build: it.build, focus: it.focus, view: it.view, format: it.format });
        return (
          `<button type="button" class="ra" data-key="${esc(k)}" data-export="${esc(k)}">` +
          `${iconSvg('sheet', 16)}<span>${esc(it.label)}</span></button>`
        );
      })
      .join('');
    return `<div class="rg-acts rg-sheet" data-key="sheet-${esc(key)}">${html}${more.join('')}</div>`;
  }

  // An option's facts (tipLines) are asked for when its details popover opens, not for every row
  // on every paint: a row whose own lines already give it a details button waits (`later`).
  const tipCache = new Map();
  const tipOf = (item) => {
    const tip = item.tip ?? (setParts(item.action) ? item.action.slice(4) : null);
    if (!tip) return null;
    if (!tipCache.has(tip)) tipCache.set(tip, tipLines(tip) ?? null);
    return tipCache.get(tip);
  };

  function addDetails(key, title, lines, shown = [], later = null) {
    const tidy = (extra) => {
      const all = [...lines, ...extra]
        .filter(Boolean)
        .map((l) => (typeof l === 'string' ? { text: l } : l));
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
      return out;
    };
    const now = tidy([]);
    if (!later || !now.length) {
      const out = later ? tidy(later() ?? []) : now;
      details.set(key, { title, lines: out });
      return out.length > 0;
    }
    let out = null;
    details.set(key, {
      title,
      get lines() {
        return (out ??= tidy(later() ?? []));
      },
    });
    return true;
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
        tpsLow: raw.modelTpsLow ?? null,
        tpsHigh: raw.modelTpsHigh ?? null,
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
  /** A model's plain line: its size, then what it is for (" · good for …"), apart. */
  function useHtml(use) {
    const [size, ...rest] = String(use).split(' · ');
    return (
      `<span class="rt-u"><span class="rt-us">${esc(size)}</span>` +
      (rest.length ? `<span class="rt-ug"> · ${esc(rest.join(' · '))}</span>` : '') +
      `</span>`
    );
  }
  /** The current/suggested/tag mark; a tag the row's small line already says is not repeated. */
  function marks(item, current, sub = '', assumed = false) {
    let s = '';
    const said = item.tag && norm(sub).includes(norm(item.tag));
    if (current) s += `<span class="mk mk-cur">${CHECK}Selected</span>`;
    if (current && assumed) s += `<span class="rm-assumed">assumed</span>`;
    else if (item.tag && /suggest/i.test(item.tag))
      s += `<span class="mk mk-sugg">${STAR}${esc(item.tag.toLowerCase())}</span>`;
    else if (item.tag && !said)
      s += `<span class="mk mk-tag">${esc(item.tag.toLowerCase())}</span>`;
    return s;
  }

  function statusBadge(status) {
    if (!status) return '';
    return `<span class="rt-st t-${esc(toneOf(status[0]))}" aria-hidden="true">${shapeHtml(shapeOf(status))}</span>`;
  }

  const BOLT =
    '<svg class="mk-ic" viewBox="0 0 12 12"><path d="M7 1L2.5 7H6l-1 4 4.5-6H6z"/></svg>';
  /** A chip of a step that holds several answers (must-haves) toggles: pressed, not current. */
  const pressedOf = (item, current) => {
    const multi = SLOT(/^(?:set|clear):([^:@]+)/.exec(item.action ?? '')?.[1])?.multi;
    return { multi, on: multi ? Boolean(item.hl) : current };
  };
  // A tile draws only its own mode's lines (rail.css hides the other mode's): simple mode's is its
  // name, its one fact or plain line, its price and its mark; advanced mode's adds the glyph, the
  // small line, the speed bar, the badges and the details button. A mode switch draws the rail
  // again (app.js setMode).
  function tileHtml({
    key,
    item,
    kind,
    glyphHtml,
    main,
    mainHtml = keepWhole(esc(main)),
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
    use = null,
    desc,
    several = false,
  }) {
    const { multi, on } = pressedOf(item, current);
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
    // The options of a question are radios (one answer) or a list box's options (several): the
    // role tells a screen reader the arrow keys move between them (S-10).
    const pressed = several
      ? ` role="option" aria-selected="${on}"`
      : ` role="radio" aria-checked="${on}"`;
    // Its name is the text it shows, in order, so a voice-control user can say what they see; the
    // rest of what it is (the full name, a tag, the speed in words, its state) is its description.
    // The words go apart with a space each (a flex item's space is not drawn).
    const text = [
      main
        ? `<span class="rt-l${kind === 'row' && String(main).length > 26 ? ' is-long' : ''}" title="${esc(main)}">${mainHtml}</span>`
        : '',
      // Simple mode's one line (status or fit, speed est.); advanced rows show the fuller lines.
      fact && !(advanced && kind === 'row') ? `<span class="rt-f">${markedHtml(fact)}</span>` : '',
      // Simple mode's plain line about a model (size, what it is for); advanced has it as `sub`.
      // Phones keep the size on the name's line and what it is for on the suggested and chosen
      // rows only (rail.css), so a family's models take one page.
      use && !advanced ? useHtml(use) : '',
      advanced && sub ? `<span class="rt-s" title="${esc(sub)}">${esc(sub)}</span>` : '',
      advanced && (meter || badge)
        ? `<span class="rt-mb">${
            meter
              ? `<span class="rt-meter" aria-hidden="true">${BOLT}<span class="rt-bar"><span class="rt-fill" style="transform:scaleX(${clamp(meter).toFixed(3)})"></span></span></span>`
              : ''
          }${badge}</span>`
        : '',
      // A machine's list price and what kind of price it is ("$1,599 · NVIDIA launch price"), or
      // why it has none (schema `price`); its basis and date in full are in its description, once,
      // and in its details (V-8, S-8).
      item.price ? `<span class="rt-p">${esc(briefText(item.price))}</span>` : '',
      marks(item, on, sub, assumed),
    ]
      .filter(Boolean)
      .join(' ');
    return (
      `<li class="rl" role="none" data-key="${esc(key)}"${grp ? ` data-grp="${esc(grp)}"` : ''}${/suggest/i.test(item.tag ?? '') ? ' data-sug=""' : ''}>` +
      `<button type="button" class="${cls}" data-action="${esc(item.action)}"${info ? ` data-detail="${esc(key)}" aria-keyshortcuts="I"` : ''} data-desc="${esc(desc)}" tabindex="-1"${pressed}>` +
      (advanced && glyphHtml
        ? `<span class="rt-g">${glyphHtml}${statusBadge(item.status)}</span>`
        : '') +
      `<span class="rt-t">${text}</span>` +
      `</button>` +
      (advanced && info
        ? `<button type="button" class="rt-i" data-info="${esc(key)}" tabindex="-1" aria-label="${esc(`Details: ${[main, sub].filter(Boolean).join(', ')}`)}" aria-expanded="false">i</button>`
        : '') +
      // Its description (aria-describedby), never read in the flow.
      `<span id="${esc(desc)}" hidden>${esc(`${label}${state}${fullPrice(item.price, label)}`.trim())}</span>` +
      `</li>`
    );
  }

  /**
   * A row's one line in simple mode: why it is offered when the row says so (a suggested build's
   * "fastest"), its status or fit (shape and word, never colour alone) and its speed, marked est.;
   * else its own small line.
   */
  function factOf(item, bo, sub) {
    const parts = item.reason ? [item.reason[0].toUpperCase() + item.reason.slice(1)] : [];
    const speed =
      bo?.tps != null
        ? `~${tpsText(bo)} tok/s est.`
        : /tok\/s/.test(item.speed ?? '')
          ? /\best\b/.test(item.speed)
            ? item.speed
            : `${item.speed} est.`
          : '';
    // One estimate marker per line: the speed's "est." stands for the fit's too.
    const plain = (t) =>
      speed ? t.replace(/\s*(?:·\s*(?:estimate|est\.?)|\(est\.\))\s*$/i, '') : t;
    if (item.status)
      parts.push(
        `${shapeOf(item.status)} ${plain(String(item.status[1]).replace(/^[✓◐✗?]\s*/, ''))}`,
      );
    else if (bo?.blocked) parts.push('✗ blocked');
    else if (bo?.fit && FIT_BADGE[bo.fit])
      parts.push(
        `${FIT_BADGE[bo.fit][1]} ${plain((bo.beside && BESIDE_BADGE[bo.fit]) || FIT_BADGE[bo.fit][2])}`,
      );
    if (speed) parts.push(speed);
    if (parts.length === (item.reason ? 1 : 0) && sub) parts.push(String(sub).split(' · ')[0]);
    return parts.join(' · ');
  }

  // Simple mode's "Other … (n)" and a narrowing's cards (narrow.js) ask the step again with other
  // options: buttons, never one of its choices (S-6). An "Other" right after a list of options is
  // one more cell of that list's grid, the same size and gap as its options (V-1): the list and
  // the button share a box (rail.css .rg-join), the list itself still the radio group.
  const isNav = (it) => String(it?.action ?? '').startsWith('narrow:');
  // A row's "Other setups (n)" also says which of the list the page shows ("1–6 of 21 shown",
  // S-6): narrow.js's `first` and `total`, and its `from`, where the rest starts: the count shown
  // up to it (navHolds keeps it).
  const rangeOf = (first, from, total) =>
    phrases.say('narrow.range', { first, last: Math.max(first, from), total });
  const navTile = (it, kind = 'name') => {
    const range = kind === 'row' && it.total != null && it.from != null;
    return `<div class="rl" data-key="${esc(it.key)}"${it.hidden ? ' hidden' : ''}><button type="button" class="rt rt-${kind} rt-nav" data-action="${esc(it.action)}"${it.from != null ? ` data-from="${it.from}"` : ''}${it.n != null ? ` data-n="${it.n}" data-other="${esc(it.other)}"` : ''}${range ? ` data-first="${it.first}" data-total="${it.total}"` : ''}><span class="rt-t"><span class="rt-l">${keepWhole(esc(it.label))}</span>${range ? ` <span class="rt-f rt-range">${esc(rangeOf(it.first, it.from, it.total))}</span>` : ''}</span></button></div>`;
  };
  // Simple mode: a list of a step's options narrow.js left whole (it fits by count) gets a hidden
  // "Other … (n)" of its own, which pageIn shows when the list does not fit its page after all
  // (foldOther): never a pager (S-1). `items`: the options as drawn, in order. A narrowed
  // shortlist narrow.js left whole gets one too (groupHtml): `from`, the rows it shows.
  const FOLDS = new Set(['chips', 'models', 'cards', 'solutions']);
  // `from`: where the rest starts (an options list); none for a shortlist, whose "Other" opens its
  // narrowing (narrow.js offerPages), not the rows after it.
  const otherFold = (slot, from = null) => {
    const other = phrases.say(
      phrases.has(`narrow.other.${slot}`) ? `narrow.other.${slot}` : 'narrow.other',
    );
    return {
      key: `${slot}-narrow-fold`,
      action: `narrow:${slot}`,
      label: other,
      other,
      n: 0,
      from,
      first: 1,
      total: from,
      hidden: true,
    };
  };
  const foldNav = (sec, group, items) => {
    const slot = group.slot;
    if (advanced || !FOLDS.has(sec.type) || items.length < 2 || items.some((it) => it.kind))
      return null;
    // A step's options only; a step of several answers' only pick toggles off as `clear:<slot>`
    // (one layout before and after the first tap, r11 S3).
    const own = (it) =>
      setParts(it.action)?.slot === slot || (it.action === `clear:${slot}` && SLOT(slot)?.multi);
    if (!items.every(own)) return null;
    return [otherFold(slot, items.length)];
  };
  function navTiles(sec, group) {
    // Several cards (a narrowing's price bands): a group named by its question.
    const ask = group.sections?.find((s) => s.key === `${group.slot}-narrow-ask`)?.text;
    const many = sec.items.length > 1;
    return `<div class="rg-tiles rg-names rg-navs" data-key="tiles-${esc(sec.key)}"${many ? ` role="group" aria-label="${esc(ask || group.headingText || 'Options')}"` : ''}>${sec.items.map((it) => navTile(it)).join('')}</div>`;
  }

  function tiles(sec, group, nav = null) {
    if (sec.items?.length && sec.items.every(isNav)) return navTiles(sec, group);
    if (sec.type === 'solutions') return solutionTiles(sec, group, nav);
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
        else {
          if ((it.sub ?? it.tag) && !String(first.sub).includes(it.sub ?? it.tag))
            first.sub = [first.sub, it.sub ?? it.tag].filter(Boolean).join(' · ');
          if (it.reason && !String(first.reason).includes(it.reason))
            first.reason = [first.reason, it.reason].filter(Boolean).join(', ');
        }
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
      // PCs split by their graphics card's maker (catalog speedClass), so each kind fits a page.
      let k = item.kind && (item.shape === 'laptop' ? 'laptop' : MACHINE_KIND[item.kind]);
      if (k === 'pc' && item.maker && !item.maker.startsWith('nvidia')) k = 'pcx';
      return k ? { id: k, label: phrases.say(`ui.kind.${k}`), o: MACHINE_ORDER.indexOf(k) } : null;
    };
    let kind = 'row';
    // Short names ("Qwen models", "32 GB") become a grid of names.
    const orbs = sec.type === 'chips' && items.every((it) => String(it.label).length <= 18);
    // One answer: a radio group; several (the must-haves): a list box that takes several (S-10).
    const several = items.some((it) => pressedOf(it, false).multi);
    const out = items.map((item) => {
      const current = isCurrent(item);
      const hint = item.hl && !current;
      const status = item.status ? item.status[1] : '';
      // A model's glyph (advanced) and a size's row read the facts now; other rows wait for
      // their popover.
      const tipL =
        (sec.type === 'models' && advanced) || sec.type === 'options' ? tipOf(item) : null;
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
        mainHtml = `${keepWhole(esc(item.l1))} <span class="rt-nw">${esc(item.l2)}</span>`;
        title = `${item.l1} ${item.l2}`;
        // One plain line: its size and what its makers built it for (catalog paramsB, goodFor).
        sub = item.use ?? '';
        label = sentences([
          `${item.tag ? `${item.tag}: ` : ''}${title}`,
          item.use,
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
        // "MacBook Pro · M5 Max" is the name as its title writes it; a generic kind ("Desktop · ")
        // is its small line, so the part that tells two machines apart is the name ("RTX 5090").
        const m = machineName(item.l1);
        glyphHtml = gb != null ? ringGlyph(gb, maxGb, item.icon) : iconGlyph(item.icon ?? 'model');
        main = m.name;
        sub = m.kind || (gb == null ? item.l2 : '');
        title = item.l1;
        label = `${item.tag ? `${item.tag}: ` : ''}${item.l1}. ${item.l2}`;
        lines = [item.tag, item.l2];
      } else if (orbs) {
        // Short choices of this step: a grid of names (no letter avatars); a size keeps its
        // ring beside the name in advanced mode.
        kind = 'name';
        const gb = gbOf(item.label);
        glyphHtml = gb != null ? ringGlyph(gb, maxGb) : '';
        main = item.label;
        // A small line under the name where the option carries one (a family's maker).
        sub = item.sub ?? '';
        title = item.label;
        label = sub ? `${item.label}, ${sub}` : item.label;
        lines = [];
      } else {
        // longer choices ("Also fits: 8-bit MLX"): a row, the lead-in as its small line
        const kv = KV.exec(item.label);
        main = kv ? kv[2] : item.label;
        // A version the engine lists beside the suggestions ("Also fits"): its memory too.
        const raw = rawOf(item);
        const mem =
          raw?.gb != null
            ? `${fmtGb(raw.gb)} GB file${raw.ramGb > 0 ? ` · ${fmtGb(raw.ramGb)} GB in RAM` : ''}`
            : '';
        sub = [kv ? kv[1] : '', mem].filter(Boolean).join(' · ');
        glyphHtml = bitsOf(main) ? recipeGlyph({ bits: bitsOf(main) }) : '';
        title = item.label;
        label = sentences([item.label, mem]);
        lines = [];
      }
      const bo = badgeOf(item, sec);
      const b = badgeHtml(bo);
      if (b.words) label = sentences([label, b.words]);
      const info = addDetails(item.key, title, lines, [main, sub], tipL ? null : () => tipOf(item));
      const k = kindOfOption(item);
      if (k) {
        const had = group.kinds.get(k.id);
        group.kinds.set(k.id, { ...k, o: k.o ?? had?.o ?? group.kinds.size, n: (had?.n ?? 0) + 1 });
        if (current || (!group.kindNow && /suggest/i.test(item.tag ?? ''))) group.kindNow = k.id;
        if (current) group.kindCur = k.id;
      } else group.kindless = true;
      const html = tileHtml({
        key: item.key,
        item,
        kind,
        glyphHtml,
        main,
        mainHtml,
        sub,
        meter,
        badge: b.html,
        // The small line stands in for a fact in simple mode only: advanced shows it as itself.
        fact: factOf(item, bo, sec.type === 'models' || advanced ? '' : sub),
        use: sec.type === 'models' ? item.use : null,
        label,
        current,
        assumed: current && Boolean(pill?.assumed),
        hint,
        info,
        grp: k?.id,
        desc: `${uid}-ds-${safeId(sec.key)}-${safeId(item.key)}`,
        several,
      });
      return {
        html,
        grp: k?.id ?? null,
        lead: /suggest/i.test(item.tag ?? '') || pressedOf(item, current).on,
        // A model's row with its plain line: one line on phones in simple mode (rail.css).
        oneLine: sec.type === 'models' && Boolean(item.use),
      };
    });
    // The rows go in once the group knows which of them it shows (drawRows).
    const at = group.rows.push({ rows: out, kind }) - 1;
    const role = several ? 'listbox" aria-multiselectable="true' : 'radiogroup';
    // Must-haves fold too: what has no room goes behind "Other must-haves (n)" (S-1).
    nav ??= foldNav(sec, group, items);
    // A question's second list (the versions that also fit) is named apart from its first: no
    // two groups on screen share a name (S-6).
    const listName = group.headingText || 'Options';
    const list = `<ul class="rg-tiles rg-${kind}s${nav ? ' rg-in' : ''}" role="${role}" data-key="tiles-${esc(sec.key)}" data-pg="${esc(sec.key)}" data-pg-kind="options"${REST(at)} aria-label="${esc(at ? `${listName}: more options` : listName)}">${ROWS(at)}</ul>`;
    return nav
      ? `<div class="rg-tiles rg-${kind}s rg-join" data-key="join-${esc(sec.key)}">${list}${nav.map((it) => navTile(it, kind)).join('')}</div>`
      : list;
  }

  // ----- action buttons: a step's own tools (remove, close, start over) are icons beside its
  // question; picks and toggles keep their words -----
  const ICON_ONLY = new Set(['remove', 'close', 'reset']);
  /** An icon-only button: its words are the accessible name and the tooltip. */
  const toolHtml = (attrs, glyphId, name, tip = name) =>
    `<button type="button" class="ra ra-ic" ${attrs} aria-label="${esc(name)}" data-tip="${esc(tip)}">${iconSvg(glyphId, 18)}</button>`;
  function pillHtml({
    key,
    action,
    label,
    sr = '',
    solid,
    glyphId,
    pressed,
    adv = false,
    opt = false,
  }) {
    // `adv`: shown in advanced mode only (rail.css). `opt`: an optional line, which steps aside
    // when the page has no room for it (pageIn).
    const attrs = `data-key="${esc(key)}" data-action="${esc(action)}"${adv ? ' data-adv' : ''}${opt ? ' data-opt' : ''}`;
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
    if (action.startsWith('compare:')) return 'compare';
    const set = setParts(action);
    if (set && (set.value === 'true' || set.value === 'false')) return 'shield';
    // Picks inside the complete build swap a decided step; elsewhere they choose.
    return set && slot === 'complete' ? 'swap' : 'pick';
  };

  /**
   * A summary row's value: the figure, then the clause that qualifies it ("about $126 a month" |
   * "not counting …", "… up to 12" | "with one node down, …") on a line of its own, whole: the
   * first comma or semicolon outside brackets in a long value starts it. Screen readers hear the
   * punctuation. A long bracketed qualifier chain ("$1,599 (NVIDIA launch price, graphics card
   * only, …)") shows short (briefText), and a qualifier that would take the value past VALUE_MAX
   * characters is left out, each with a button whose popover (`info`: its key and title) holds
   * the whole value (V-8): the figure stays on screen, the fine print one tap away.
   */
  function valueHtml(v, seen, info = null) {
    const whole = String(v);
    let s = info ? briefText(whole) : whole;
    let depth = 0;
    let at = -1;
    if (s.length > 40)
      for (let i = 0; i < s.length - 1 && at < 0; i++) {
        const ch = s[i];
        if (ch === '(' || ch === '[') depth++;
        else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
        else if (i >= 8 && !depth && (ch === ',' || ch === ';') && s[i + 1] === ' ') at = i;
      }
    // A primary row (the speed: its total and one chat alone) keeps its qualifier on screen and
    // gains the popover; another row's qualifier moves into it.
    const long = Boolean(info) && at >= 0 && s.length > VALUE_MAX;
    if (long && !info.keep) [s, at] = [s.slice(0, at), -1];
    // The row's sources (domain.js lineSources, D-3): a figure's pages, or how it is worked out.
    // A row without a `src` is words only: its popover holds the whole words, no source claim.
    const src = info?.src ?? null;
    const sourced = Boolean(src?.sources?.length || src?.derived);
    const more =
      info && (s !== whole || long || sourced)
        ? srcBtn(info.key, info.title, whole, src?.sources ?? [], src?.derived ?? null, !src)
        : '';
    if (at < 0) return `<span class="rs-v">${glue(termify(s, seen), more)}</span>`;
    return (
      `<span class="rs-v">${termify(s.slice(0, at), seen)}<span class="rail-sr">${s[at]} </span>` +
      `<span class="rs-q">${glue(termify(s.slice(at + 2), seen), more)}</span></span>`
    );
  }
  /**
   * Words, then the button that holds their source: the last word (or term) and the button on one
   * line, so the button never wraps alone onto a line of its own (V-4).
   */
  function glue(html, btn) {
    if (!btn) return html;
    const close = /<\/(\w+)>\s*$/.exec(html);
    const at = close
      ? html.lastIndexOf(`<${close[1]}`)
      : (/[^\s>]+\s*$/.exec(html)?.index ?? html.length);
    return `${html.slice(0, at)}<span class="rs-nw">${html.slice(at).trimEnd()} ${btn}</span>`;
  }
  /** A value's words on screen at most, its qualifiers past them in its popover (ui-walk brief). */
  const VALUE_MAX = 60;
  // ----- summary (complete build, inspect) -----
  function summaryHtml(sec, plan = false) {
    const [first, ...rest] = sec.lines;
    let rows = '';
    // Jargon in the rows is a term (terms.js), each underlined once in the summary.
    const seen = new Set();
    // The cost leads the plan's rows, including when a short phone has to page them.
    const isCost = ([cls]) => plan && String(cls).split(' ').includes('cost');
    for (const line of plan ? [...rest.filter(isCost), ...rest.filter((l) => !isCost(l))] : rest) {
      const [cls, text] = line;
      const tone = toneOf(cls);
      // Warnings and caveats stay out of the secondary facts popover.
      const warn = plan && (tone === 'warn' || tone === 'bad') ? ' data-warn' : '';
      // A plan's secondary row (no warning, not primary) carries its words, for the popover that
      // holds it when the plan folds it away (pageIn foldRows).
      const fold = (words) => (plan && !warn ? ` data-line="${esc(words)}"` : '');
      if (/^[✓◐✗?]/.test(text)) {
        rows += `<li class="rs-st t-${tone}"${warn}${fold(text.slice(1).trim())}><span class="rs-shape" aria-hidden="true">${shapeHtml([...text][0])}</span><span>${termify(text.slice(1).trim(), seen)}</span></li>`;
        continue;
      }
      // A short label reads as a key ("GPU", "Released"); a long lead-in stays a sentence.
      const kv = /^([^:]{1,16}):\s+(.+)$/.exec(text);
      const f = ofGb(text);
      // The plan's cost and its primary rows (phrasebook summary.parts, .price, .speed,
      // .route.cost and .route.speed) are pinned unless those rows alone overflow.
      const pin = isCost(line) || (plan && kv && PLAN_PRIMARY.has(kv[1])) ? ' data-pin' : '';
      const folds = pin ? '' : fold(text);
      if (kv)
        rows +=
          `<li class="rs-kv${cls.split(' ').includes('m') ? ' is-muted' : ''}"${warn}${pin}${folds}><span class="rs-k">${termify(kv[1], seen)}</span>${valueHtml(kv[2], seen, { key: `sum-${sec.key}-${kv[1]}`, title: `${first[1]}: ${kv[1]}`, keep: kv[1] === 'Speed', src: line[3] ?? null })}` +
          (f != null
            ? `<span class="rs-bar" aria-hidden="true"><span class="rs-fill${f > 0.97 ? ' is-full' : ''}" style="transform:scaleX(${f.toFixed(3)})"></span></span>`
            : '') +
          `</li>`;
      else {
        // A long sentence of a plan with a lead-in ("Why a desktop, not a rack server: it …")
        // shows its lead-in, the rest in its popover (V-8); warnings stay whole.
        const lead = plan && !warn && text.length > VALUE_MAX ? leadIn(text) : null;
        const words = lead
          ? glue(
              termify(lead, seen),
              srcBtn(
                `sum-${sec.key}-${lead}`,
                `${first[1]}: ${lead}`,
                text,
                line[3]?.sources ?? [],
                line[3]?.derived ?? null,
                !line[3],
              ),
            )
          : termify(text, seen);
        rows += `<li class="rs-tx${tone !== 'm' ? ` t-${tone}` : cls.split(' ').includes('m') ? ' is-muted' : ''}"${warn}${pin}${folds}>${words}</li>`;
      }
    }
    // Where a plan's secondary rows go when they do not fit its page: one row whose popover
    // holds them (pageIn foldRows shows it).
    if (plan)
      rows += `<li class="rs-fold" hidden><button type="button" class="rs-fold-b" data-info="fold-${esc(sec.key)}" aria-expanded="false"></button></li>`;
    // The panel already shows every row: its details button only opens what the panel does not.
    const extra = addDetails(
      sec.key,
      first[1],
      rest.map(([cls, text]) => ({ text, tone: toneOf(cls) })),
      rest.map(([, text]) => text),
    );
    return (
      `<div class="rs" data-key="sum-${esc(sec.key)}">` +
      (plan ? `<p class="rs-kicker">${esc(phrases.say('ui.plan.kicker'))}</p>` : '') +
      // The plan is a heading of its own, as each question is; a panel's summary sits under its.
      `<${plan ? 'h2' : 'h3'} class="rs-title"><span>${keepWhole(esc(first[1]))}</span>` +
      (extra
        ? `<button type="button" class="rt-i is-inline" data-info="${esc(sec.key)}" aria-label="Details: ${esc(first[1])}" aria-expanded="false">i</button>`
        : '') +
      `</${plan ? 'h2' : 'h3'}><ul class="rs-rows" role="list" data-pg="sum-${esc(sec.key)}">${rows}</ul></div>`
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
      `<p class="rmx-fit t-${tone}"><span class="rs-shape" aria-hidden="true">${shapeHtml(shape)}</span><span>${esc(text.replace(/^[✓◐✗?⇄]\s*/, ''))}</span></p>` +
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
   * How a list is worked out (its order, what its speeds assume): in Simple mode an (i) by the
   * question opens it in the details popover, so the question and its options come first (S2).
   */
  const methodInfo = (key, text) => {
    const title = phrases.say('ui.method.title');
    addDetails(key, title, [text]);
    return `<button type="button" class="rt-i is-inline is-method" data-info="${esc(key)}" aria-label="${esc(title)}" aria-expanded="false">i</button>`;
  };
  /**
   * The pinned question with `btn` at the end of its line of words: beside its heading, never in
   * it, so the heading's name is the question alone (S-8); it flows on the heading's last line.
   */
  const withMethod = (head, btn) =>
    head.replace(
      /<h2 [^>]*data-key="h-([^"]*)"[^>]*>[\s\S]*?<\/h2>/,
      (h2, k) => `<div class="rg-ql" data-key="ql-${k}">${h2}${btn}</div>`,
    );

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
  /** The answer chips "+n" folded are open (until a new question; foldSteps). */
  let stepsOpen = false;
  const DONE = '~done';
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
    // Skipped with a Next link (engine.js, S-3): marked so; a tap asks it again.
    const skipped = (vm.skipped ?? []).filter((s) => !decided.has(s) && !needs.includes(s));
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
    const ids = [...new Set([...decided.keys(), ...needs, ...skipped, ...kept.keys()])].sort(
      (a, b) => slotOrder(a) - slotOrder(b),
    );
    if (now && !ids.includes(now)) ids.push(now);
    // Reopened an earlier step, or one only speech asks ("What it is for") with every step
    // decided: the question it returns to comes last, as "up next"; with every step decided,
    // "Back to my build" (S1: never a question with no way back but answering it).
    const reopened = Boolean(now && (decided.has(now) || vm.complete));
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
        const pick = chipValue(p.chip ?? p.label, id);
        // A pick no question of its own asks again ("Help me choose"): its words, not a control
        // (a tap would bring an empty rail, S1).
        if (p.fixed)
          return li(
            `<span class="st-b is-fixed" title="${esc(`${name}: ${pick}`)}"><span class="rail-sr">${esc(name)}: ${esc(pick)}</span><span class="st-v" aria-hidden="true">${esc(chipShort(p.chip ?? p.label, id))}</span></span>`,
          );
        // A machine or RAM taken as an example for a bare name ("a gaming PC") says so until the
        // visitor names their own.
        const said = p.assumed ? 'ui.steps.change_assumed' : 'ui.steps.change';
        return li(
          `<button type="button" class="${cls}" data-action="focus:${esc(id)}" title="${esc(`${name}: ${pick}${p.assumed ? ` (${say('ui.steps.assumed')})` : ''}`)}" aria-description="${esc(say(said, { name, pick }))}"${cur} tabindex="-1"><span class="st-v">${esc(chipShort(p.chip ?? p.label, id))}</span>${p.assumed ? ` ${tag('ui.steps.assumed')}` : ''}</button>`,
        );
      }
      const k = kept.get(id);
      // Kept: not a control (its step does not apply until the earlier one is answered).
      if (k) {
        const pick = chipValue(k.chip ?? k.label, id);
        return li(
          `<span class="st-b is-kept" title="${esc(say('ui.steps.kept_label', { name, pick }))}"><span class="rail-sr">${esc(name)}: ${esc(pick)}</span>${CHECK}<span class="st-v" aria-hidden="true">${esc(chipShort(k.chip ?? k.label, id))}</span></span>`,
        );
      }
      // Its name is its text ("Model Now"); what a tap does is its description.
      let attrs;
      let inner = `<span class="st-v">${esc(name)}</span> `;
      if (needs.includes(id)) {
        attrs = `class="${cls} is-need" data-action="focus:${esc(id)}" aria-description="${esc(say('ui.steps.need_label', { name }))}"`;
        inner = `<span class="st-v"><span class="st-warn" aria-hidden="true">⚠</span>${esc(name)}</span> ${tag('ui.steps.need_short')}`;
      } else if (skipped.includes(id) && id !== now) {
        attrs = `class="${cls} is-skipped" data-action="focus:${esc(id)}" aria-description="${esc(say('ui.steps.skipped_label', { name }))}"`;
        inner += tag('ui.steps.skipped');
      } else if (id === upNext) {
        attrs = `class="${cls} is-next" data-action="close" aria-description="${esc(say('ui.steps.next_label', { name }))}"`;
        inner += tag('ui.steps.next');
      } else {
        attrs = `class="${cls}" data-st-now aria-description="${esc(say('ui.steps.current', { name }))}"`;
        inner += tag('ui.steps.now');
      }
      return li(`<button type="button" ${attrs}${cur} tabindex="-1">${inner}</button>`);
    };
    // The chips that do not fit the bar's lines fold behind "+n" (foldSteps), the earliest first,
    // so "+n" leads the bar: it is drawn here with room for two digits, measured, then numbered or
    // hidden.
    return (
      `<ol class="st-list" role="list">` +
      `<li class="st st-more" data-key="st-more"><button type="button" class="st-b st-moreb" data-steps-open aria-expanded="false" tabindex="-1"><span class="st-v">${esc(say('ui.steps.earlier', { n: 99 }))}</span></button></li>` +
      ids.map(chip).join('') +
      (decided.size
        ? `<li class="st st-ovl" data-key="st-ov" data-adv><button type="button" class="st-b st-ov" data-ov="open" aria-label="${esc(say('ui.steps.overview'))}" tabindex="-1">${iconSvg('overview', 16)}<span class="st-v">${esc(say('ui.steps.overview_short'))}</span></button></li>`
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
    // A step that takes several answers keeps its layout while it stays open for more taps.
    const revisit = focused && !SLOT(slot)?.multi;
    // A chips section's options of this step are tiles; its other items are action buttons.
    // A toggle that takes off a step's last answer ("clear:requirements") is one of its tiles.
    const ownOf = (sec) =>
      sec.items.filter((it) => {
        const set = setParts(it.action);
        // An item marked `own: false` is an action button even though it answers this step.
        return (
          it.own !== false &&
          ((set
            ? set.slot === slot && set.value !== 'true' && set.value !== 'false'
            : it.action === `clear:${slot}` && SLOT(slot)?.multi) ||
            // Simple mode's "Other … (n)" and narrowing cards (narrow.js) are this step's tiles.
            String(it.action ?? '').startsWith(`narrow:${slot}`))
        );
      });
    let actions = sections
      .filter((sec) => sec.type === 'chips')
      .flatMap((sec) => {
        const own = ownOf(sec);
        return sec.items.filter((it) => it.action && !own.includes(it));
      });
    // A step reopened from the step bar: "Keep <pick>" goes back without a change; removing the
    // answer is an advanced tool. With every other step decided the step bar's "Back to my build"
    // (stepsHtml) does that already: one way back.
    if (focused)
      actions = [
        {
          key: `${slot}-remove`,
          action: group.pill.action,
          label: 'Remove',
          sr: group.pill.label,
          adv: true,
        },
        // A step that takes several answers stays open while they are tapped: its Next is Done.
        ...(SLOT(slot)?.multi || !vm.openStep
          ? []
          : [
              {
                key: `${slot}-keep`,
                action: 'close',
                label: phrases.say('ui.steps.keep', { pick: shortPick(group.pill.label) }),
                icon: 'back',
                toggle: false,
              },
            ]),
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
          // A plan's ways on past its first (more comparisons, rail.css shows them in advanced
          // mode only) step aside on a first page short of room; Show more has them.
          opt: slot === 'complete' && words.length > 0,
        }),
      );
    }
    // The concept behind this step (knowledge.json), one tap away from its question; an advanced
    // tool, so simple mode keeps only its place among the tools.
    const topic = vm.topics?.[slot];
    if (topic)
      tools = [
        advanced
          ? toolHtml(
              `data-key="kx-${esc(slot)}" data-adv data-action="explain:${esc(topic.id)}"`,
              'help',
              `Explain: ${topic.title}`,
            )
          : '',
        ...tools,
      ];
    const bar = () =>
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
    group.rows = [];
    group.kindless = false;
    group.kindCur = null;
    group.simple = (vm.detail ?? 2) < 3;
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
    const drawSec = (sec, i) => {
      const k = sec.key ?? `${key}-${i}`;
      if (sec.type === 'heading') {
        close();
        pinKey = k;
        // On a revisited step the worded controls sit right under the question.
        pin =
          headHtml(k, sec.text, tools) +
          TERMS_AT +
          (revisit ? bar() : '') +
          (advanced ? pickerSwitch(group) : '');
      } else if (sec.type === 'text') {
        // "1 more: …" stands in for options the "+N" tile unfolds; with the tile it goes.
        // In the chart view the model tiles stay off the rail, and so does their "N more" line.
        const moreLine = sections.some(
          (o) =>
            (o.more?.length || (charted && o.type === 'models')) && sec.key === `${o.key}-more`,
        );
        // A list's basis ("Speeds (est.): …", cls "opt") steps aside for its rows (pageIn); in
        // Simple mode it waits behind an (i) by the question instead (methodInfo).
        if (sec.cls === 'opt' && group.simple && pin != null)
          pin = withMethod(pin, methodInfo(`method-${k}`, sec.text));
        else if (!moreLine) {
          add(
            `<p class="rg-note${sec.cls === 'warn' ? ' is-warn' : ''}" data-key="n-${esc(k)}"${sec.cls === 'detail' ? ' data-adv' : sec.cls === 'opt' ? ' data-opt' : ''}>${termify(sec.text)}</p>`,
          );
          // The opening (nothing decided yet): a quiet way into the guided tour under its "Try
          // saying…" line (r9 S-7). A link to ?tour=1 until tour.js is in, which plays it here.
          if (!vm.left.length && sections.find((o) => o.type === 'text' && !o.cls) === sec)
            add(
              `<p class="rg-note rg-tour" data-key="tour-link">${esc(phrases.say('ui.tour.ask'))} <a href="?tour=1" data-tour>${esc(phrases.say('ui.tour.link'))}</a></p>`,
            );
        }
      } else if (sec.type === 'summary') {
        addPaged(summaryHtml({ ...sec, key: k }, slot === 'complete'), false);
        // A route's end screen: what the chosen offer gives and its official link (D4), paged
        // with the plan (its pager follows them); then the terms its step chips use (a chip is a
        // button, so its words are explained here).
        if (slot === 'complete') add(startHtml(vm.routes) + MARK + TERMS_AT, false);
      } else if (sec.type === 'table') add(tableHtml({ ...sec, key: k }), false);
      else if (sec.type === 'datasheet') {
        // A complete build: the data sheet and the comparisons are one row of quiet links under
        // the result; Run it (or the offer's own link) is the one primary action. On phones the
        // steps only the figure offered follow as plain links, on the plan's first page (V-5).
        add(sheetButtons(sec, k, slot === 'complete' ? words.splice(0) : []), false);
        if (slot === 'complete' && figActs.length)
          add(
            `<div class="rg-acts rg-figacts" data-key="figacts-${esc(k)}">${figureButtons().join('')}</div>`,
            false,
          );
      } else if (sec.type === 'members') add(membersHtml({ ...sec, key: k }), false);
      else if (sec.type === 'membersFit') add(mixFitHtml({ ...sec, key: k }), false);
      else if (sec.type === 'chips') {
        const own = ownOf(sec);
        if (own.length && !charted)
          addPaged(tiles({ ...sec, key: k, items: own }, group, navAfter(sec, i)));
      } else if (sec.items && !(charted && sec.type === 'models'))
        addPaged(tiles({ ...sec, key: k }, group, navAfter(sec, i)));
    };
    // Simple mode's narrowed shortlist (narrow.js): its rows, then its question and cards.
    const narrowed = vm.narrow?.slot === slot ? vm.narrow : null;
    const after = (sec) => Boolean(narrowed) && String(sec.key ?? '').startsWith(`${slot}-narrow`);
    // An "Other … (n)" right after a list of options goes in that list's grid (tiles()).
    const joined = new Set();
    const navAfter = (sec, i) => {
      const next = sections[i + 1];
      if (sec.items?.every(isNav) || next?.type !== 'chips') return null;
      if (after(next) || !next.items.length || !next.items.every(isNav)) return null;
      joined.add(next);
      return next.items;
    };
    sections.forEach((sec, i) => after(sec) || joined.has(sec) || drawSec(sec, i));
    // The step that chooses among the shortlist: its cards under its question, the other ways on
    // after them.
    const cards = hasCards(vm.routes) && slot === shortlistSlot(vm.routes);
    if (cards) {
      // Simple mode: the list's order behind the question's (i); Advanced: a note above it.
      const aside = group.simple && pin != null && vm.routes.shortlist.length > 0;
      if (aside) pin = withMethod(pin, methodInfo('method-sl', orderOf(vm.routes)));
      addPaged(shortlistList(vm.routes, vm.detail ?? 2, vm.offerChart, aside, narrowed?.keys));
      if (narrowed?.keys.length > 1 && !sections.some((sec) => after(sec) && sec.items?.length))
        addPaged(
          tiles(
            {
              type: 'chips',
              key: `${slot}-narrow`,
              items: [otherFold(slot)],
            },
            group,
          ),
        );
    }
    sections.forEach((sec, i) => after(sec) && drawSec(sec, i));
    // Pinned beside the list (fit() never pages them): "Not sure? Help me choose", the routes.
    if (!(revisit && heading)) add(bar(), cards);
    close();
    if (paged) {
      const at = s.lastIndexOf(MARK);
      s = s.slice(0, at) + pagerHtml(paged) + s.slice(at + MARK.length);
    }
    const tabs = paged ? tabsHtml(group, paged) : '';
    s = drawRows(s.replaceAll(MARK, '').replace(TABS, tabs), group, paged, Boolean(tabs));
    s = s.replace(TERMS_AT, TERMS_LINE).replaceAll(TERMS_AT, '');
    // The finished build's panel is "Your plan" wherever a link names it ("Next: Your plan").
    const title = group.headingText || (slot === 'complete' ? phrases.say('ui.plan.kicker') : '');
    return `<section class="rg${revisit ? ' is-focused' : ''}" data-key="g-${esc(key)}" data-slot="${esc(slot)}"${heading ? ' data-q' : ''} data-title="${esc(title)}">${s}</section>`;
  }

  /**
   * Lists opened with "Show all", by their pager's key: { tab } (the kind shown, if any; `first`:
   * opened by simple mode's kind question, which shows no kind until one is chosen).
   */
  const allOpen = new Map();
  const OTHER = 'other';
  const ASK = '*ask';
  /** The price band simple mode's app plans show (priceBands), for the list it was chosen on. */
  const slBand = { id: null, at: '' };
  /**
   * App plans by price, as tabs over simple mode's shortlist (shortlistList): the best three (in
   * the list's order) that are free, under 10 a month, or 10 or more, each band that has a plan;
   * the first suggestion's band shows until another is chosen. Null on other routes, for plans
   * priced per seat, and when three hold them all.
   */
  function priceBands(r, list) {
    if (r.route !== 'assistant_app' || list.length <= 3 || list.some((x) => x.perSeat)) return null;
    const amount = (x) => x.monthlyCost?.amount;
    const ten = money(10, list.find((x) => x.monthlyCost?.currency)?.monthlyCost.currency);
    const bands = [
      { id: 'free', label: 'Free', test: (x) => Boolean(x.free) },
      { id: 'low', label: `Under ${ten}`, test: (x) => !x.free && amount(x) > 0 && amount(x) < 10 },
      { id: 'high', label: `${ten}+`, test: (x) => !x.free && amount(x) >= 10 },
    ].filter((b) => list.some(b.test));
    if (!bands.length) return null;
    const at = list.map((x) => x.key).join();
    const chosen = (r.candidate ?? r.legChosen)?.key;
    const lead = list.find((x) => x.key === chosen) ?? list[0];
    if (slBand.at !== at || !bands.some((b) => b.id === slBand.id))
      Object.assign(slBand, { id: (bands.find((b) => b.test(lead)) ?? bands[0]).id, at });
    return bands;
  }
  /**
   * A Show-all list's kinds as a row of tabs (Laptop · Mac · PC …, a model family's series): one
   * kind at a time, so each fits a page. Only for a list with a few kinds of several options each.
   * Simple mode asks a machine's kind before its list: the kinds are the question (with the
   * suggestion beside them), and the list a kind opens fits its page.
   */
  function tabsHtml(group, k) {
    const kinds = [...group.kinds].sort((a, b) => a[1].o - b[1].o);
    if (group.kindless && kinds.length)
      kinds.push([OTHER, { label: phrases.say('ui.kind.other'), o: Infinity, n: 0 }]);
    const total = kinds.reduce((n, [, x]) => n + x.n, 0);
    if (kinds.length < 2 || kinds.length > 8 || (total && kinds.length * 2 > total)) return '';
    let all = allOpen.get(k);
    if (!all && group.simple && kinds.every(([id]) => !id.startsWith('s-')))
      allOpen.set(k, (all = { tab: group.kindCur, first: true }));
    if (!all) return '';
    // "Other kinds" asks again (simple mode); a kind no longer listed falls back.
    if (all.tab === ASK) all.tab = null;
    else if ((all.tab != null || !all.first) && !kinds.some(([id]) => id === all.tab))
      all.tab = all.first ? group.kindCur : (group.kindNow ?? kinds[0][0]);
    const ask = all.tab == null;
    // Once simple mode's question has its kind, that kind alone stands for the tabs; a step
    // revisited (its pick made) shows every kind, so another is one tap (S-2).
    const shown = all.first && !ask && !group.pill ? kinds.filter(([id]) => id === all.tab) : kinds;
    // One tab stop for the group, on its pressed kind (else its first); arrows move within it (S-9).
    const stop = shown.some(([id]) => id === all.tab) ? all.tab : shown[0][0];
    return (
      `<div class="rg-tabs${ask ? ' is-ask' : ''}" data-key="tabs-${esc(k)}" role="group" aria-label="${esc(phrases.say('ui.all.kinds'))}">` +
      shown
        .map(
          ([id, x]) =>
            `<button type="button" class="rg-tab" data-key="tab-${esc(id)}" data-grp-go="${esc(id)}" aria-pressed="${id === all.tab}" tabindex="${id === stop ? 0 : -1}">${esc(x.label)}${ask && x.n ? ` <span class="rg-tab-n">${x.n}</span>` : ''}</button>`,
        )
        .join('') +
      (shown !== kinds
        ? `<button type="button" class="rg-tab" data-key="tab-ask" data-grp-go="${ASK}" tabindex="-1">${esc(phrases.say('ui.kind.others'))}</button>`
        : '') +
      `</div>`
    );
  }
  // A list draws the rows it shows: its first page's (at most what the rail's body could hold), the
  // kind chosen, or every row once Show all pages through them. The rest wait until Show all or a
  // kind opens them (render()); `data-pg-rest` counts those left out ("Show all (n)").
  const ROWS = (i) => `<!--rows:${i}-->`;
  const REST = (i) => `<!--rest:${i}-->`;
  const SIMPLE_ROW_PX = 58; // simple mode's shortest row (rail.css: 52 px) and the gap under it
  const PHONE_MODEL_ROW_PX = 37; // a model's one-line row on phones (rail.css: 34 px, gap 3 px)
  /** Pager keys whose first page reached past the rows drawn (pageIn): they draw every row. */
  const drawAll = new Set();
  /**
   * Show all's shortlist (shortlistList): by pager key, the rows to draw (up to one page past the
   * page shown; pageIn draws further as the pages turn) and the most rows a page has held.
   */
  const drawTo = new Map();
  const pageHeld = new Map();
  /**
   * Rows a page of the shortlist holds: as measured; else one more than simple mode's one page
   * shows when the room (not its cap of three) ended it (its rows are tight: a page of Show all
   * holds no more); else by the height of a row on screen, or as many as the rail could ever hold.
   */
  const pageRows = () => {
    const held = pageHeld.get('sl-list');
    if (held) return held;
    const list = body.querySelector('[data-pg="sl-list"]');
    const lis = list ? rowsOf(list) : [];
    const shown = lis.filter((li) => !li.hidden);
    if (shown.length && shown.length < Math.min(lis.length, Number(list.dataset.pgCap) || Infinity))
      return shown.length + 1;
    const h = shown[0]?.offsetHeight;
    return Math.ceil((roomPx || innerHeight) / (h || (advanced ? LAZY_ROW_PX : SIMPLE_ROW_PX))) + 1;
  };
  const restOf = (list) => Number(list.dataset.pgRest) || 0;
  /** A list's rows, less those of the last draw still fading out (leave(): gone after LEAVE_MS). */
  const rowsOf = (list) => [...list.children].filter((li) => !li.classList.contains('leaving'));
  function drawRows(html, group, key, tabbed) {
    const lists = group.rows;
    if (!lists.length) return html;
    const all = key == null ? null : (allOpen.get(key) ?? null);
    // As pageIn shows them: with kinds, the kind chosen, or while simple mode's kind question
    // waits for one, the suggestion and the current pick.
    const keep =
      all && tabbed
        ? all.tab == null
          ? (r) => r.lead
          : (r) => (r.grp ?? OTHER) === all.tab
        : () => true;
    // One page: a catalog's (a question's own options all show: twice as many for a question of
    // several answers, questionMax) or a kind's before its Show all.
    const most = SLOT(group.slot)?.multi ? 2 * QUESTION_MAX : QUESTION_MAX;
    const onePage = all
      ? Boolean(all.first && all.tab != null && !all.more)
      : lists.reduce((n, l) => n + l.rows.length, 0) > most;
    const rowPx = advanced
      ? LAZY_ROW_PX
      : phone.matches && lists.every((l) => l.rows.every((r) => r.oneLine))
        ? PHONE_MODEL_ROW_PX
        : SIMPLE_ROW_PX;
    const cap =
      onePage && !drawAll.has(key) && lists.every((l) => l.kind === 'row')
        ? Math.ceil((roomPx || innerHeight) / rowPx) + 1
        : Infinity;
    let n = 0;
    lists.forEach(({ rows }, i) => {
      let rest = 0;
      let drawn = '';
      for (const r of rows) {
        if (!keep(r)) continue;
        // The suggestion and the current pick past the first page are drawn wherever they stand:
        // they move up when the rail draws again (tiles()).
        if (n < cap || (!all && r.lead)) {
          n += 1;
          drawn += r.html;
        } else rest += 1;
      }
      html = html.replace(REST(i), rest ? ` data-pg-rest="${rest}"` : '').replace(ROWS(i), drawn);
    });
    return html;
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
    // A turn's note: information gets an info mark, a warning (a pick refused, cannot be built
    // here) the warning sign and the warning colour.
    const note = vm.note
      ? `<p class="rail-note${vm.note.info ? ' is-info' : ' is-warn'}" role="status" data-key="note-${esc(vm.note.text)}">` +
        (vm.note.info
          ? `<svg class="rn-ic" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.4"/><path d="M8 7.3v4.2M8 4.7v.2"/></svg>`
          : `<span class="rn-ic" aria-hidden="true">⚠</span><span class="rail-sr">Warning: </span>`) +
        `${esc(vm.note.text)}</p>`
      : '';
    // "Explain a term" sits in the dock's More menu and the overview at the step bar's end.
    // A shortlist whose step has no question on screen gets its own group, first.
    const r = vm.routes;
    const own =
      hasCards(r) && !groups.some((g) => g.slot === shortlistSlot(r))
        ? shortlistGroup(r, vm.detail ?? 2, vm.offerChart)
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
      // The index's note is optional and on every page: it steps aside before its first block
      // goes behind More (pageIn), so the first page always shows terms.
      s += `<p class="rg-note" data-key="kx-n" data-opt>${esc(L.index)}</p>`;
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
  const srcBtn = (key, title, value, sources, derived = null, words = false) => {
    srcs.set(key, { title, value, sources, derived, words });
    return sourceButton(key, title, words ? 'more' : 'source');
  };
  /** Whether the route has option cards: a shortlist, options listed apart or options left out. */
  const hasCards = (r) =>
    Boolean(r?.shortlist?.length || r?.notConfirmed?.length || r?.excluded?.length);
  const shortlistSlot = (r) =>
    actionSlot(
      [...(r.shortlist ?? []), ...(r.notConfirmed ?? [])].find(
        (x) => x.route === r.route || r.route === 'hybrid',
      )?.action,
    );
  const idOf = (key) => `${uid}-sl-${String(key).replace(/[^A-Za-z0-9_-]/g, '_')}`;
  /** Text as an id's part. */
  const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');
  /** A tile's description: its own words (tileHtml), then `ids` (the details, the keys). */
  const describe = (tile, ids) =>
    tile.setAttribute('aria-describedby', [tile.dataset.desc, ids].filter(Boolean).join(' '));

  // ----- what each offer gives beside its price: an app plan's model, limits and paid tier; an
  // API's or a provider's score for the task. Short words for the rows, sourced rows for the card
  // and the end screen. A value the data does not hold says so ("not published", "unknown").
  const firstClause = (s) =>
    String(s)
      .split(/\s*[;(]\s*/)[0]
      .trim();
  const NOT_PUBLISHED = 'not published';
  const priceOf = (t) =>
    `${money(t.amount, t.currency) ?? t.amount}${t.perSeat ? '/user' : ''}/${t.period}`;
  /**
   * Where a provider's price was read (offers.js endpointsFor priceFrom), for the Price row's
   * popover beside its rates: [what the row adds to them, full words].
   */
  const PRICE_FROM = {
    vendor: ['', "from the provider's own price sheet (checked)"],
    router: ['', "from the Hugging Face router's price list (checked)"],
    community: [
      ', not checked',
      'from models.dev community data, not checked against the provider',
    ],
  };
  /**
   * [label, short words, full words, sources, warning, how it is worked out] per thing an offer
   * gives, in reading order; the last two only where the row has them.
   * `plan`: the chosen offer's end screen. In a list, a provider's task score is left to the
   * list's note: every provider of the model has the same one.
   */
  function offerRows(cand, { plan = false } = {}) {
    const rows = [];
    const src = (f, label) =>
      f?.source ? [{ label, url: f.source, checked: f.checked, status: f.status }] : [];
    // A plan's billing basis: its annual-commitment and monthly prices, each sourced and dated.
    // Always for team plans; for one person only when there is a choice or the term is not monthly.
    const terms = cand.kind === 'plan' ? (cand.monthlyCost?.terms ?? []) : [];
    if (
      terms.length &&
      (cand.scope === 'team' ||
        cand.scope === 'enterprise' ||
        terms.length > 1 ||
        terms[0].kind !== 'monthly')
    )
      rows.push([
        'Billing',
        billingText(cand.monthlyCost),
        terms
          .map(
            (t) =>
              `${termText(t, cand.monthlyCost.currency)} (${[t.note, t.checked && `checked ${dayText(t.checked)}`].filter(Boolean).join('; ')})`,
          )
          .join('; '),
        costSources(cand.monthlyCost),
      ]);
    // An app plan's fit to what it is for and how much it is used (providers.js planFit).
    if (cand.kind === 'plan' && cand.fit)
      rows.push(['Fit', cand.fit.short, cand.fit.full, cand.fit.sources]);
    if (cand.kind === 'plan' && cand.model) {
      const m = cand.model;
      rows.push([
        'Model',
        m.value ? firstClause(m.value) : NOT_PUBLISHED,
        m.value ?? NOT_PUBLISHED,
        src(m, 'plan page'),
      ]);
      const { said, caps } = cand.limits ?? {};
      const capWords = caps?.value ? caps.value : 'no numbers published';
      rows.push([
        'Limits',
        capWords,
        [said?.value, caps?.value ? `caps: ${caps.value}` : 'numeric caps: not published']
          .filter(Boolean)
          .join('; '),
        src(said ?? caps, 'plan page'),
      ]);
      if (cand.free) {
        const t = cand.paidTier;
        rows.push([
          'Paid tier',
          t ? `${t.title} ${priceOf(t)}` : 'none listed',
          t ? `${t.title}: ${priceOf(t)} (US price)` : 'no paid plan of this app in the data',
          t ? src(t, 'price') : [],
        ]);
      }
    }
    // Servers to buy: how many nodes the load takes (the plan's "for N nodes"), on the card itself.
    // Worked out here from the node's spec pages (its GPUs and memory) and the peak asked (D-3).
    if (cand.kind === 'system' && cand.nodes != null) {
      const spare = Number(cand.load?.spare ?? 0);
      const f = (key) => (cand.facts ?? []).find((x) => x.key === key) ?? null;
      const peak = cand.load?.peakStreams;
      rows.push([
        'Nodes',
        `${cand.nodes}${spare ? ` (${spare} spare)` : ''}`,
        `${cand.nodes} ${cand.nodes === 1 ? 'node' : 'nodes'} for the sessions asked${spare ? `, ${spare} of them spare` : ''} (est.)`,
        [...factSources(f('gpus')), ...factSources(f('memory'))],
        null,
        [
          peak != null ? phrases.say('src.derived.node_count', { peak }) : null,
          spare ? phrases.say('src.derived.node_spare', { spare }) : null,
        ]
          .filter(Boolean)
          .join(' ') || null,
      ]);
    }
    // A rented GPU: whether the model fits on it and how fast it runs there, both estimates.
    if (cand.kind === 'rental') {
      const f = (key) => (cand.facts ?? []).find((x) => x.key === key) ?? null;
      const need = f('need');
      const vram = f('vram');
      const tps = f('tps');
      // The version the fit assumes ("8-bit GGUF"), as the own route names it (r9 D-13).
      const version = need?.bits
        ? `${need.bits}-bit ${phrases.say(`format.short.${need.format ?? 'gguf'}`)}`
        : null;
      if (need?.value != null && vram?.value != null)
        rows.push([
          'Fit',
          `${need.value} of ${vram.value} GB${version ? `, ${version}` : ''} (est.)`,
          `fits: needs about ${need.value} GB of ${vram.value} GB GPU memory${version ? ` for the ${version} version` : ''} (est.)${need.note ? `; ${need.note}` : ''}`,
          // The model file's size and the GPU's memory, each from its own page (D-3).
          [...factSources(need), ...factSources(vram)],
        ]);
      rows.push(
        tps?.value != null
          ? [
              'Speed',
              `~${tps.value} tok/s each (est.)`,
              `about ${tps.value} tokens/s per session (est.)${tps.note ? `; ${tps.note}` : ''}`,
              tps.source
                ? [
                    {
                      label: 'bandwidth',
                      url: tps.source,
                      checked: tps.checked,
                      status: 'estimated',
                    },
                  ]
                : [],
            ]
          : ['Speed', 'unknown', 'not estimated for this GPU', []],
      );
      // Who runs the machine and its stock (marketplace offers), and the price's age (every offer).
      // What may not hold (low stock, a price that may be gone) is its warning: the plan says it
      // first and keeps the row on its first page (5th and 6th: the warning, the rest).
      const host = rentalHostText(cand);
      if (host) rows.push([host.label, host.short, host.full, host.sources, host.warn, host.rest]);
    }
    // A provider of an open model: its speed as the Hugging Face router measured it, where its
    // price was read and the number format it serves (DE-5).
    if (cand.kind === 'endpoint') {
      const f = (key) => (cand.facts ?? []).find((x) => x.key === key) ?? null;
      const tps = f('tps');
      const ttft = f('ttft');
      const quant = f('quantization');
      // The router's readings as a range with their days (r9 D-6): its speed moves.
      const speed = measuredSpeedText(tps);
      rows.push(
        speed
          ? [
              'Speed',
              speed.short,
              `${speed.full}${ttft?.value != null ? `, first token after ${Math.round(ttft.value)} ms` : ''}, ${tps.note ?? 'measured'}`,
              tps.source
                ? [{ label: 'speed', url: tps.source, checked: tps.checked, status: 'sourced' }]
                : [],
            ]
          : ['Speed', 'not measured', 'no measured speed for this provider', []],
      );
      // Its rates in the row, where they were read in its popover; a models.dev price with the
      // day models.dev last updated it (r9 D-5).
      const from = PRICE_FROM[cand.priceFrom];
      const rates = ratesText(f('inputRate'), f('outputRate'));
      const community = communityPriceText([f('inputRate'), f('outputRate')]);
      if (from && !(plan && cand.priceFrom === 'community'))
        rows.push([
          'Price',
          rates ? `${rates.short}${community ? `, ${community}` : from[0]}` : NOT_PUBLISHED,
          rates ? `${rates.full}, ${from[1]}` : 'no input and output rates in the data',
          costSources(cand.monthlyCost),
        ]);
      if (quant?.value)
        rows.push([
          'Format',
          quant.value,
          [quant.value, quant.note].filter(Boolean).join(', '),
          factSources(quant),
        ]);
    }
    const q = cand.kind === 'endpoint' && !plan ? null : cand.quality;
    if (q) {
      const s = q.score;
      // The reasoning setting the score assumes ("high reasoning"), short: it is the row's 2nd line.
      const words = s
        ? `${s.text} on ${s.name}${s.vendor ? ' (vendor-reported)' : ''}${s.reasoning ? `, ${s.reasoning} reasoning` : ''}`
        : 'unknown';
      rows.push([
        `${q.task.label} score`,
        words,
        s
          ? [
              `${s.text}${s.unitWord ? ` (${s.unitWord})` : ''} on ${s.name}`,
              s.vendor ? 'reported by the vendor' : s.label,
              s.setting && `setting: ${s.setting}`,
              `checked ${dayText(s.checked)}`,
            ]
              .filter(Boolean)
              .join(' · ')
          : `Unknown: ${String(q.gap ?? 'no published score').replace(/^[A-Z](?=[a-z])/, (ch) => ch.toLowerCase())}`,
        s
          ? [
              {
                label: s.sourceName,
                url: s.url,
                checked: s.checked,
                status: s.vendor ? 'vendor' : 'sourced',
              },
            ]
          : [],
      ]);
    }
    // Rows and cards show the short words, a price's qualifiers left for the row's popover (the
    // whole words, `full`): V-8.
    return rows.map(([label, short, ...rest]) => [label, briefText(short), ...rest]);
  }
  /** The chosen offer's start link, the primary action of the end screen, named for what it opens. */
  function startLink(cand) {
    const url = cand?.start?.url;
    const host = url && hostOf(url);
    if (!host) return '';
    return `<a class="ra is-solid rs-go" data-key="go-${esc(cand.key)}" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><span>Open ${esc(host)}</span><span class="rail-sr">: ${esc(startLinkName(cand))} (opens in a new tab)</span><span class="sl-ext" aria-hidden="true">↗</span></a>`;
  }
  /** End screen of a route: what the chosen offer gives (sourced) and its official link. */
  function startHtml(r) {
    const cand = r?.candidate;
    if (!cand) return '';
    const k = `end-${cand.key}`;
    // The plan's own Speed line (summary) stands for the offer's speed row.
    const rows = offerRows(cand, { plan: true })
      .filter(([label]) => !(label === 'Speed' && cand.speedLine))
      .map(([label, short, full, sources, warn, derived], i) => {
        // The short words, the warning first where the row has one; the whole line is the row's
        // popover (V-8).
        const rest = warn
          ? short
              .split(' · ')
              .filter((p) => p !== warn)
              .join(' · ')
          : '';
        return (
          `<li${warn ? ' data-warn' : ''}${PLAN_PRIMARY.has(label) ? ' data-pin' : ''}><span class="ro-k">${esc(label)}</span><span class="ro-v${short === NOT_PUBLISHED || short === 'unknown' ? ' is-unknown' : ''}">${warn ? `<b class="ro-warn">${esc(warn)}</b>${rest ? `<span class="ro-rest"> · ${esc(rest)}</span>` : ''}` : esc(short)}</span>` +
          srcBtn(`${k}-${i}`, `${cand.title}: ${label}`, full, sources, derived) +
          `</li>`
        );
      })
      .join('');
    // The official link (the screen's one filled action) right under the plan, on its first
    // page; what the offer gives follows and pages on.
    return (
      `<div class="rs-start" data-key="start-${esc(cand.key)}">` +
      startLink(cand) +
      // A rented GPU runs the model you start on it: the launch command for its sized file.
      (cand.run
        ? `<button type="button" class="ra rs-run" data-key="run-${esc(cand.key)}" data-lab="launch">${iconSvg('engine', 16)}<span>Run it</span><span class="rail-sr">: the launch command for ${esc(cand.run.label)}</span></button>`
        : '') +
      `</div>` +
      (rows
        ? `<ul class="rs-offer" role="list" data-key="offer-${esc(cand.key)}">${rows}</ul>`
        : '')
    );
  }

  /**
   * Simple mode's shortlist row, one button that chooses it: the name on its own line, what the
   * offer gives (an app's model, limits and paid tier; an API's task score) under it, then the
   * cost at your use (a purchase: up front, and over three years) with Choose at the line's end.
   * The chosen row is marked, never a second filled button. Sources and the official site are
   * the advanced card's and the end screen's.
   */
  function rowHtml(cand, r, cost) {
    const chosen = (r.candidate ?? r.legChosen)?.key === cand.key;
    const buy = purchaseText(cand);
    const fact = cost.unknown
      ? (goodFor(cand, r.scenario?.needs, r.info?.forNeed)?.text ??
        phrases.say('ui.short.cost_unknown'))
      : costFigureText(cost);
    // A row listed apart keeps its price, marked not confirmed beside it (r9 D-5).
    const unconfirmed = cand.notConfirmed ? `? ${phrases.say('ui.short.unconfirmed')}` : null;
    // An intro price says when it ends and the regular month, on the row itself. A server's month
    // is its energy plus colocation rent at the published range (purchaseText `month`, D-2), else
    // its energy alone: said so. A models.dev price says so, with its date (D-5).
    const figures = buy
      ? [
          buy.upfront,
          buy.total,
          cost.unknown ? fact : (buy.month ?? `${fact} energy`),
          cost.then,
          unconfirmed,
        ]
      : [fact, cost.community, cost.then, unconfirmed];
    // What tells the rows apart (who hosts it, its stock, its price's age; an app's model and
    // limits) on one line, and how the model fits and runs on it on its own: neither is cut.
    const rows = offerRows(cand);
    const card = (label) => label === 'Fit' || label === 'Speed';
    const words = (list) =>
      list
        .map(([label, short]) =>
          label === 'Model' && short !== NOT_PUBLISHED ? short : `${label.toLowerCase()}: ${short}`,
        )
        .join(' · ');
    const gives = words(rows.filter(([l]) => !card(l)));
    const runs = words(rows.filter(([l]) => card(l)));
    return (
      `<li class="sl sl-r${chosen ? ' is-chosen' : ''}" data-key="slr-${esc(cand.key)}">` +
      `<button type="button" class="sl-rb" data-action="${esc(cand.action)}"${chosen ? ' aria-current="true"' : ''}>` +
      `<span class="sl-rn">${keepWhole(esc(cand.title))}${cand.pickText ? ` · ${esc(cand.pickText)}` : ''}</span>` +
      (gives ? `<span class="sl-rd">${esc(gives)}</span>` : '') +
      (runs ? `<span class="sl-rd sl-rp">${esc(runs)}</span>` : '') +
      // One wrapped line: each figure keeps its " ·" (never a lone dot on a line of its own). A
      // purchase's three figures, or a free tier beside the paid month, take the row's full width
      // under what it gives, Choose beside the name: in the price's column they would not fit.
      `<span class="sl-rl"><span class="sl-rf${buy ? ' is-buy' : cost.free ? ' is-free' : ''}${cand.notConfirmed || cost.unknown ? ' is-words' : ''}">${figures
        .filter(Boolean)
        .map(
          (f, i, all) =>
            `<span>${esc(f)}${i < all.length - 1 ? '<span aria-hidden="true">\u00a0·</span>' : ''}</span>`,
        )
        .join(' ')}</span>` +
      `<span class="sl-rc">${chosen ? `${iconSvg('pick', 16)}Chosen` : 'Choose'}</span></span>` +
      `</button></li>`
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
    const chosen = (r.candidate ?? r.legChosen)?.key === cand.key;
    const costLine =
      `<div class="sl-cost${cost.unknown ? ' is-unknown' : ''}">` +
      // A server's month is its energy, plus colocation rent where its published range is known
      // (D-2): never "cost".
      `<span class="sl-k">${cand.kind !== 'system' ? 'Cost at your use' : cand.monthlyCost?.total ? 'Energy and colocation rent' : 'Energy at your use'}</span>` +
      `<span class="sl-fig">${cost.free ? `${esc(cost.free)} or ` : ''}<b>${esc(cost.main)}</b>${cost.period ? `<span class="sl-per">${esc(cost.period)}</span>` : ''}${cost.free ? ' paid' : ''}` +
      srcBtn(
        `${k}-cost`,
        `${cand.title}: cost at your use`,
        [costFigureText(cost), cost.basis, cost.sub !== cost.basis ? cost.sub : '', cost.billing]
          .filter(Boolean)
          .join(' · '),
        costSources(cand.monthlyCost),
      ) +
      `</span>` +
      // A partial or unknown cost always says what is missing; the basis is in Details.
      (cost.sub && (cost.unknown || cost.partial)
        ? `<span class="sl-sub is-warn">${esc(cost.sub)}</span>`
        : '') +
      (cost.then ? `<span class="sl-sub is-warn">${esc(cost.then)}</span>` : '') +
      // A models.dev price says so, with the day it was last updated (r9 D-5).
      (cost.community ? `<span class="sl-sub">${esc(cost.community)}</span>` : '') +
      `</div>`;
    // A server to buy: what it costs up front and over three years, beside the month.
    const buy = purchaseText(cand);
    const buyLine = buy
      ? `<p class="sl-buy">${[buy.upfront, buy.total]
          .filter(Boolean)
          .map((t) => `<span>${esc(t)}</span>`)
          .join('<span aria-hidden="true"> · </span>')}</p>`
      : '';
    const good = goodFor(cand, r.scenario?.needs, r.info?.forNeed);
    // What the offer gives (an app's model, limits and paid tier; an API's task score), sourced;
    // without those, one key fact beside where the data goes (the rest in Details).
    const given = offerRows(cand)
      .map(
        ([label, short, full, sources, , derived], i) =>
          `<li><span class="sl-k">${esc(label)}</span>` +
          `<span class="sl-v${short === NOT_PUBLISHED || short === 'unknown' ? ' is-unknown' : ''}">${esc(short)}</span>` +
          srcBtn(`${k}-g${i}`, `${cand.title}: ${label}`, full, sources, derived) +
          `</li>`,
      )
      .join('');
    const facts = (given ? [] : keyFacts(cand, 3))
      .map((f, i) => [f, i])
      .filter(([f]) => f !== good?.fact)
      // One key fact beside where the data goes: two facts on the card, the rest in Details.
      .slice(0, 1)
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
    // Team plans: the license (seats × price) and the seat rules, in Details.
    const lic = licenseText(cand.license, cand.monthlyCost?.currency ?? 'USD');
    const rule = seatRuleText(cand.seatRules);
    const rows = requirementRows(cand, wantedRequirements(r));
    const unresolved = (cand.unresolved ?? []).map(reqWord);
    const marks =
      (mixed ? `<span class="mk mk-tag">${esc(KIND_WORD[cand.kind] ?? cand.route)}</span>` : '') +
      (cand.pickText ? `<span class="mk mk-tag">${esc(cand.pickText)}</span>` : '') +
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
      ? `<a class="ra sl-link" href="${esc(cand.start.url)}" target="_blank" rel="noopener noreferrer"><span>Site</span><span class="rail-sr">: ${esc(startLinkName(cand))} (opens in a new tab)</span><span class="sl-ext" aria-hidden="true">↗</span></a>`
      : '';
    // The rest of the card (what it is good for, the license, every requirement, the admin facts,
    // why) opens in the details popover: the card stays one compact block, never paged in parts.
    const detailKey = `${k}-details`;
    const more = addDetails(detailKey, cand.title, [
      subtitleOf(cand) && `By: ${subtitleOf(cand)}`,
      good && `Good for: ${good.text}`,
      ...keyFacts(cand, Infinity)
        .filter((f) => f !== good?.fact)
        .slice(1)
        .map((f) => `${labelOf(f)}: ${plainValue(factValue(f)) ?? 'Unknown'}`),
      cost.basis && `Cost basis: ${cost.basis}`,
      cost.sub &&
        cost.sub !== cost.basis && {
          text: cost.sub,
          tone: cost.unknown || cost.partial ? 'warn' : 'm',
        },
      lic && `License: ${lic.formula} = ${lic.main}${lic.period}`,
      lic?.sub,
      lic && 'Seats are accounts, not people using it at the same moment.',
      rule && `Seat rules: ${rule}`,
      ...rows.map((row) => `${row.label}: ${row.icon} ${row.word}`),
      ...(cand.admin ?? []).map((f) => `${labelOf(f)}: ${plainValue(factValue(f)) ?? 'Unknown'}`),
      cand.why,
    ]);
    const tools =
      (more
        ? `<button type="button" class="ra sl-det" data-info="${esc(detailKey)}" aria-expanded="false"><span>Details</span>${name}</button>`
        : '') +
      `<button type="button" class="ra ra-ic" data-cmp="${esc(cand.key)}" aria-label="${esc(`Compare: ${cand.title}`)}" data-tip="Compare">${iconSvg('swap', 16)}</button>` +
      `<button type="button" class="ra ra-ic" data-export="${esc(sheetKey)}" aria-label="${esc(`Data sheet: ${cand.title}`)}" data-tip="Data sheet">${iconSvg('sheet', 16)}</button>`;
    return (
      `<li class="sl${chosen ? ' is-chosen' : ''}" data-key="${esc(k)}">` +
      `<article class="sl-card is-compact" aria-labelledby="${esc(tid)}">` +
      `<div class="sl-head"><h3 class="sl-t" id="${esc(tid)}">${esc(cand.title)}</h3>` +
      (marks ? `<p class="sl-marks">${marks}</p>` : '') +
      `</div>` +
      costLine +
      buyLine +
      (given || facts ? `<ul class="sl-facts" role="list">${given}${facts}</ul>` : '') +
      privacy +
      `<div class="sl-acts">${choose}${site}${tools}</div>` +
      `</article></li>`
    );
  }

  /** How the shortlist is ordered, in words. */
  function orderOf(r) {
    // APIs: best score, best value and cheapest first, then the rest (providers.js apiRanked);
    // the context words the order and the benchmark (domain.js orderNote).
    return r.info?.orderNote
      ? r.info.orderNote
      : r.shortlist.some((cand) => cand.fit)
        ? 'Sorted by fit to your use (what it is for, how much), then cost; not a ranking.'
        : r.shortlist.some((cand) => cand.offer?.stale)
          ? 'Sorted by cost at your use, then name; prices that were already old at the last price refresh come last; not a ranking.'
          : 'Sorted by cost at your use, then name; not a ranking.';
  }

  /**
   * The shortlist's cards (or simple mode's rows), those listed apart and those left out. `view`
   * (advanced, app.js): 'list' or 'chart' puts the List / "Compare on a chart" switch first; in
   * the chart view the offers are the chart's points (pareto.js), so only the switch stays here.
   * `aside`: the order is behind the question's (i) (methodInfo), so the note above the list
   * keeps only why free plans come later (domain.js freeLine).
   */
  function shortlistList(r, detail, view = null, aside = false, keys = null) {
    const toggle = view
      ? viewSwitch(
          'sl',
          view,
          'offers',
          'Show the shortlist as',
          'Each point on the chart is an offer: its score for the task against its cost at your use. Choose one there, or go back to the list.',
        )
      : '';
    if (view === 'chart') return toggle;
    const all = [...r.shortlist, ...(r.notConfirmed ?? [])];
    const mixed = all.some((x) => x.route !== all[0]?.route);
    const nc = r.notConfirmed ?? [];
    const out = r.excluded ?? [];
    // Simple mode's narrowed shortlist (narrow.js): the rows the engine names, in its order; the
    // rest is one of its narrowing cards away, never behind Show all.
    if (keys) {
      const pool = [...r.shortlist, ...(r.more ?? []), ...nc];
      const shown = keys.map((k) => pool.find((x) => x.action === k)).filter(Boolean);
      const note = [aside ? '' : orderOf(r), r.info?.freeLine ?? ''].filter(Boolean).join(' ');
      return (
        toggle +
        (r.shortlist.length
          ? note
            ? `<p class="rg-note" data-key="sl-note">${esc(note)}</p>`
            : ''
          : `<p class="rg-note is-warn" data-key="sl-none" role="status"><span aria-hidden="true">? </span>No option is confirmed to have everything you must have.</p>`) +
        (shown.length
          ? `<ul class="sl-list is-rows" role="list" data-key="sl-list" data-pg="sl-list" data-pg-kind="short" aria-label="Shortlist">${shown.map((cand) => cardHtml(cand, r, mixed, detail)).join('')}</ul>`
          : '')
      );
    }
    // Simple mode's one page holds the shortlist; options listed apart and those left out wait
    // for Show all (unless nothing is confirmed: then those listed apart are the list).
    const rows = detail < 3;
    const later = rows ? ' data-all' : '';
    const apart = rows && r.shortlist.length ? later : rows ? ' data-pg-cap="3"' : '';
    // Show all draws the rows up to one page past the page shown (pageIn turns it further), and
    // the chosen one wherever it stands; `data-pg-rest` counts the rest, as drawRows does.
    // Options priced only from models.dev community data come last, as their own group (D-4):
    // a heading row with their count, before the first of them.
    const community = (x) => x.origin === 'models.dev';
    const more = r.more ?? [];
    const list = [...r.shortlist, ...more.filter((x) => !community(x)), ...more.filter(community)];
    const firstCommunity = r.shortlist.length + more.filter((x) => !community(x)).length;
    const communityHead = (cand) =>
      list.indexOf(cand) === firstCommunity && more.some(community)
        ? `<li class="sl-grp" data-key="sl-com-h"><h3 class="sl-h">${esc(phrases.say('shortlist.community_head', { n: more.filter(community).length }))}</h3><p class="rg-note">${esc(phrases.say('shortlist.community_note'))}</p></li>`
        : '';
    const open = allOpen.has('sl-list');
    if (!open) drawTo.delete('sl-list');
    const chosenAt = open
      ? list.findIndex((cand) => (r.candidate ?? r.legChosen)?.key === cand.key)
      : -1;
    const drawn = open
      ? Math.min(
          list.length,
          Math.max(
            drawTo.get('sl-list') ?? 2 * pageRows(),
            chosenAt < 0 ? 0 : chosenAt + pageRows(),
          ),
        )
      : list.length;
    const note = [aside ? '' : orderOf(r), r.info?.freeLine ?? ''].filter(Boolean).join(' ');
    // App plans in simple mode: the question's one page holds the best three of a price band
    // (priceBands; the chosen plan's, else the first suggestion's); "All n" opens every plan
    // (Show all), whose pager comes back with Show fewer.
    const bands = rows && !open && !nc.length && !out.length ? priceBands(r, list) : null;
    const band = bands?.find((b) => b.id === slBand.id);
    const shown = band ? list.filter(band.test).slice(0, 3) : list.slice(0, drawn);
    return (
      toggle +
      (r.shortlist.length
        ? (note ? `<p class="rg-note" data-key="sl-note">${esc(note)}</p>` : '') +
          (band
            ? `<div class="sl-bands" data-key="sl-bands" role="group" aria-label="Plans by price">${[
                ...bands.map((b) => ({ ...b, n: list.filter(b.test).length })),
                { id: 'all', label: 'All', n: list.length },
              ]
                .map(
                  (b) =>
                    `<button type="button" class="rg-tab" data-key="slb-${b.id}" data-sl-band="${b.id}" aria-pressed="${b.id === band.id}" tabindex="${b.id === band.id ? 0 : -1}">${esc(b.label)}${b.n ? ` <span class="rg-tab-n">${b.n}</span>` : ''}</button>`,
                )
                .join('')}</div>`
            : '') +
          // Simple mode: three one-line rows on its one page; Show all brings the rest (fit()).
          `<ul class="sl-list${detail < 3 ? ' is-rows' : ''}" role="list" data-key="sl-list" data-pg="sl-list" data-pg-kind="short"${detail < 3 ? ' data-pg-cap="3"' : ''}${!band && drawn < list.length ? ` data-pg-rest="${list.length - drawn}"` : ''} aria-label="Shortlist">${shown
            .map((cand) => communityHead(cand) + cardHtml(cand, r, mixed, detail))
            .join('')}</ul>`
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
                `<li><span class="req-ic" aria-hidden="true">${shapeHtml('✗')}</span><span><b>${esc(x.title)}</b>: ${esc(x.why ?? (x.req ? `the vendor states it does not offer ${reqWord(x.req).toLowerCase()}` : 'reason not recorded'))}</span></li>`,
            )
            .join('') +
          `</ul>`
        : '')
    );
  }
  const shortlistGroup = (r, detail, view) =>
    `<section class="rg rg-sl" data-key="g-shortlist" data-slot="shortlist">` +
    (detail < 3 && r.shortlist.length
      ? withMethod(headHtml('sl', 'Your shortlist', []), methodInfo('method-sl-plan', orderOf(r)))
      : headHtml('sl', 'Your shortlist', [])) +
    shortlistList(r, detail, view, detail < 3) +
    (r.shortlist.length && view !== 'chart' ? pagerHtml('sl-list') : '') +
    `</section>`;

  // ----- evidence, hybrid legs, capacity and facility (teams, regulated, on-prem, hybrid) -----
  /**
   * The evidence panel for the active option at the stated data class: what is missing, what the
   * vendor states and the questions to ask, each opening its source; and the printable decision
   * and evidence request. Never a verdict: it lists evidence, gaps and questions.
   */
  function evidenceHtml(r) {
    // A hybrid's evidence is for the option its hosted leg chose, not the shortlist's first.
    const cand = r.candidate ?? r.legChosen ?? r.shortlist?.[0] ?? r.notConfirmed?.[0] ?? null;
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
        `<li data-tone="${tone}"><span class="req-ic" aria-hidden="true">${shapeHtml(icon)}</span>` +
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
      // Titled by its questions when it has them: the plan's foot links it by that name.
      `<section class="rg rg-ev" data-key="p3-evidence" aria-labelledby="${id}-h"${checklist.length ? ` data-title="${esc(phrases.say('evidence.questions_title', { count: checklist.length }))}"` : ''}>` +
      headHtml('ev', `Evidence for ${who}`, [], `${id}-h`) +
      // A warning leads the panel: the first row after the heading, so it is always on the first
      // page, above the fold (paging keeps at least one row per page).
      (records
        ? `<p class="ev-rec" role="note" data-key="ev-rec"><span aria-hidden="true">⚠ </span>${esc(NO_RECORDS)}</p>`
        : '') +
      `<p class="rg-note" data-key="ev-note">What the vendor states, what is missing and what to ask${r.dataClass ? ` for ${esc(dataClassWord(r.dataClass))}` : ''}. Evidence, not an approval.</p>` +
      // One way to the printable request (QA 74), above the lists so it never needs a scroll.
      `<div class="sl-acts" data-key="ev-acts"><button type="button" class="ra" data-export="ev-sheet">${iconSvg('sheet', 16)}<span>Decision and evidence request</span><span class="rail-sr"> (printable page)</span></button></div>` +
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
      list('missing', 'Missing evidence', missing, 'missing') +
      list('met', 'What the vendor states', met, 'met') +
      `</section>`
    );
  }

  /** Legs whose option is a hosted offer, picked on that route's shortlist. */
  const HOSTED_LEG = new Set(['assistant_app', 'model_api', 'hosted_weights', 'rented_gpu']);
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
            `</p>` +
            // Choose (or change) this leg's option: the step that picks it, on its own shortlist.
            (leg.pick && (leg.chosen || !HOSTED_LEG.has(leg.route) || leg.index === r.legPickIndex)
              ? `<button type="button" class="ra lg-pick" data-key="lg-${i}-pick" data-action="${esc(leg.pick.action)}"><span>${leg.chosen || (leg.candidate && !leg.example) ? 'Change' : 'Choose'}</span><span class="rail-sr"> the option for ${esc(dataClassWord(leg.dataClass))}</span></button>`
              : '') +
            `</li>`
          );
        })
        .join('') +
      `</ul>` +
      `<p class="lg-sum" data-key="lg-sum" data-tone="${ok ? 'ok' : stated || blocked.length ? 'bad' : 'unknown'}"><span aria-hidden="true">${ok ? '✓' : stated || blocked.length ? '✗' : '?'} </span>${ok ? 'Shares add up to 100%' : blocked.length ? 'Blocked: your words must stay on this device, so this split cannot be used as set' : unconfirmed.length ? 'Not ready: a leg has no option confirmed to meet your requirements' : stated ? `Shares add up to ${Math.round(pct)}%; they must add up to 100%` : 'Shares not set yet: choose how the work divides below (they add up to 100%).'}</p>` +
      // Share presets: how the work divides, one tap (other splits can be said).
      (r.legSplits?.length && !blocked.length
        ? `<div class="lg-splits" role="group" aria-label="How the work divides" data-key="lg-splits">` +
          r.legSplits
            .map(
              (s, j) =>
                `<button type="button" class="ra lg-split" data-key="lg-split-${j}" data-action="${esc(s.action)}" aria-pressed="${s.current}"><span>${esc(s.shares.map((x) => `${x}%`).join(' / '))}</span><span class="rail-sr"> (${esc(legs.map((l, k) => `${s.shares[k]}% ${dataClassWord(l.dataClass)}`).join(', '))})</span></button>`,
            )
            .join('') +
          `</div>`
        : '') +
      `<p class="rg-note" data-key="lg-fb">No fallback between the legs: if one is down, its work waits. Nothing moves to the other leg.</p>` +
      (total?.blocked
        ? `<p class="lg-total" data-key="lg-total"><span class="sl-k">Total</span> <b>blocked</b><span class="sl-sub is-warn">this split cannot be used, so nothing is billed</span></p>`
        : t
          ? `<p class="lg-total" data-key="lg-total"><span class="sl-k">Total</span> <b>${esc(t.main)}</b>${esc(t.period ?? '')}${t.unknown || t.partial ? `<span class="sl-sub is-warn">${esc(t.sub)}</span>` : ''}${t.then ? `<span class="sl-sub is-warn">${esc(t.then)}</span>` : ''}</p>`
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
      headHtml('cap', fac ? 'Capacity and facility' : 'How it handles your peak', [], `${id}-h`) +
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
          `<span class="sl-sub">${esc(fac.tariff)}${fac.pueUser ? '' : `; ${esc(fac.pueWhy)}`}</span>` +
          (fac.sub ? `<span class="sl-sub is-warn">${esc(fac.sub)}</span>` : '') +
          `<span class="sl-row"><span class="sl-v">${esc(fac.colo)}${fac.coloRef ? ` · ${esc(fac.coloRef)}` : ''}</span>` +
          (fac.refSources.length
            ? srcBtn(
                'cap-colo',
                fac.coloRate ? 'Colocation market reference' : 'Colocation rates',
                fac.coloRef ?? '',
                fac.refSources,
              )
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
  let refocusTask = null; // that handing, after the frame (render)
  let paintedHtml = ''; // the drawing paint last patched in (its markup)

  function leave(el) {
    if (el.contains(document.activeElement)) refocus = true;
    if (pop.dataset.for && el.querySelector(`[data-detail="${CSS.escape(pop.dataset.for)}"]`))
      hide();
    // Layout adds a pager to panels without a list. Remove it before pageIn looks for the
    // next one, or More reuses an inert pager that disappears when the animation ends.
    if (reduceMotion.matches || el.classList.contains('rg-pager')) return el.remove();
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
  function patchAttrs(a, b) {
    for (const { name, value } of [...b.attributes])
      if (!SKIP.has(name) && a.getAttribute(name) !== value) a.setAttribute(name, value);
    for (const { name } of [...a.attributes])
      if (!SKIP.has(name) && !b.hasAttribute(name)) a.removeAttribute(name);
  }
  function patch(a, b) {
    patchAttrs(a, b);
    patchChildren(a, b);
  }
  // Simple mode shows one panel at a time. Those already behind it (a shortlist of hundreds of
  // cards) keep their contents through the click and are patched after the frame that shows the
  // question (patchBehind), or as soon as one comes forward (fitBody): `behind` holds each one's
  // new drawing by key, `holdKeys` the keys paint leaves as they are.
  const behind = new Map();
  let holdKeys = null;
  let behindTask = false;
  // After the frame and what it brings (a click's next screen worked out, its figure): last.
  const inBackground = (fn) =>
    globalThis.scheduler?.postTask
      ? scheduler.postTask(fn, { priority: 'background' })
      : setTimeout(fn);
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
      if (parent === body && holdKeys?.has(b.dataset.key)) {
        // Its own attributes now (its title, what it is), still behind; its contents later.
        patchAttrs(a, b);
        a.hidden = true;
        behind.set(b.dataset.key, b);
      } else patch(a, b);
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
    describe(tile, `${pop.id} ${keysHint.id}`);
    expander(el)?.setAttribute('aria-expanded', 'true');
  }
  /** The button that says the popover is open: the one pressed, else its row's (i). */
  const expander = (el) =>
    el.matches('button[aria-expanded]')
      ? el
      : el.closest('.rl, .rs, .rc-h')?.querySelector('.rt-i');
  // The popover stands by what opened it: a row, a plan's fold row, a column's head, a summary.
  function place() {
    if (pop.hidden || !anchor?.isConnected) return;
    const r = (anchor.closest('.rs-fold, .rl, .rs, .rc-h') ?? anchor).getBoundingClientRect();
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
    const tile = scope?.querySelector('.rt');
    if (tile) describe(tile, keysHint.id);
    expander(anchor)?.setAttribute('aria-expanded', 'false');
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
  let figActs = [];
  let figKey = '';
  const FIG_ICON = { count: 'gpu', purpose: 'chat' };
  const figureButtons = () =>
    figActs.map(
      (a) =>
        `<button type="button" class="ra" data-key="fig-${esc(a.slot)}" data-action="${esc(a.action)}">` +
        `${FIG_ICON[a.slot] ? iconSvg(FIG_ICON[a.slot], 16) : ''}<span>${esc(a.label)}</span></button>`,
    );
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
      // Its name is its words as shown (the part, then its kind); what a tap does is its
      // description (S-8).
      const label = phrases.say('ui.steps.change', { name: kindLabel, pick: name });
      return (
        `<li class="rl ov-part" data-key="${esc(key)}">` +
        `<button type="button" class="rt rt-row rt-part" data-part="${esc(p.slot)}" data-action="focus:${esc(p.slot)}"${info ? ` data-detail="${esc(key)}" aria-keyshortcuts="I"` : ''} tabindex="-1" aria-description="${esc(label)}">` +
        `<span class="rt-g">${partGlyph(p, kind)}</span>` +
        `<span class="rt-t"><span class="rt-l">${keepWhole(esc(name))}</span><span class="rt-f">${esc(kindLabel)}</span></span></button></li>`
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
    // Run it on a rented GPU: the lab's launch panel, as for your own build.
    if (e.target.closest('[data-lab]')) {
      e.preventDefault();
      hide();
      dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'launch' } }));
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
    // App plans' price bands (priceBands): a band's best three, or "All" (Show all).
    const band = e.target.closest('[data-sl-band]');
    if (band) {
      e.preventDefault();
      hide();
      const id = band.dataset.slBand;
      const key = band.closest('.rg')?.querySelector('.rg-pager')?.dataset.pgFor ?? 'sl-list';
      if (id === 'all') allOpen.set(key, { tab: null });
      else slBand.id = id;
      const st = pages.get(key);
      if (st) Object.assign(st, { page: 0, auto: true });
      const held = document.activeElement === band;
      render();
      // Keyboard focus stays with the band pressed, or with the pager once every plan is open.
      if (held && !body.contains(document.activeElement)) {
        const live = '.rg:not(.leaving)';
        (id === 'all'
          ? body.querySelector(`${live} .rg-pager[data-pg-for="${CSS.escape(key)}"] .pg-all`)
          : body.querySelector(`${live} [data-sl-band="${CSS.escape(id)}"]`)
        )?.focus({ preventScroll: true });
      }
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
      const open = allOpen.get(key);
      // Simple mode's kind: Show all / Show fewer page through that kind's rows.
      if (all && open?.first && open.tab != null) open.more = !open.more;
      else if (all && open) allOpen.delete(key);
      else if (all) allOpen.set(key, { tab: null });
      else if (open) Object.assign(open, { tab: tab.dataset.grpGo, more: false });
      const st = pages.get(key);
      if (st) Object.assign(st, { page: 0, auto: true });
      const held = document.activeElement === (all || tab);
      render();
      // Keyboard focus stays with what was pressed: the pager (Show all, Show fewer) or the kind
      // chosen, never dropped to the page when the rail draws again.
      if (held && !body.contains(document.activeElement)) {
        const pager = [...body.querySelectorAll('.rg-pager')].find(
          (p) => p.dataset.pgFor === key && !p.closest('.leaving'),
        );
        const shown = (b) => b && !b.hidden && b.getClientRects().length > 0;
        const to = all
          ? [pager?.querySelector('.pg-all'), ...(pager?.querySelectorAll('.pg-b') ?? [])].find(
              (b) => shown(b) && b.getAttribute('aria-disabled') !== 'true',
            )
          : [...(pager?.closest('.rg')?.querySelectorAll('[data-grp-go]') ?? [])].find(
              (b) => b.dataset.grpGo === tab.dataset.grpGo && shown(b),
            );
        (to ?? pager?.closest('.rg')?.querySelector('.rt[tabindex="0"]'))?.focus({
          preventScroll: true,
        });
      }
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
    // An "Other … (n)" goes on from the first option it holds (navTile, foldOther).
    const action =
      btn.dataset.from != null && /^narrow:[^:]+$/.test(btn.dataset.action)
        ? `${btn.dataset.action}:from:${btn.dataset.from}`
        : btn.dataset.action;
    onAction(action, btn.getBoundingClientRect());
  });

  body.addEventListener('keydown', (e) => {
    // An "Other … (n)" is a button of its own (navTile): one tab stop, no arrows.
    const tile = e.target.closest('.rt:not(.rt-nav)');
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
    const tile = e.target.closest('.rt:not(.rt-nav)');
    if (!tile) return;
    for (const t of tile.closest('.rg-tiles').querySelectorAll(':scope > .rl > .rt'))
      t.tabIndex = t === tile ? 0 : -1;
    if (tile.matches(':focus-visible')) show(tile.dataset.detail, tile, false);
    if (overview && tile.dataset.part) showPart(tile.dataset.part);
  });
  body.addEventListener('focusout', (e) => {
    if (!pinned && e.target.closest('.rt')) hide();
  });

  // A click, tap or key anywhere (a menu, the tour) puts hover details away. They come back only
  // once the mouse really moves (a tile that slides in under a resting pointer, or a menu closing
  // over one, does not count), and not on the clicked option until the pointer has left it.
  let quiet = null;
  let still = false;
  const hoverTile = (tile) => {
    if (!tile || pinned || anchor === tile || quiet?.contains(tile)) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => show(tile.dataset.detail, tile, false), 280);
  };
  const settle = (e) => {
    clearTimeout(hoverTimer);
    still = true;
    if (e.type !== 'pointerdown') return;
    quiet = body.contains(e.target) ? e.target.closest('.rl') : null;
    if (!pinned && body.contains(e.target)) hide();
  };
  document.addEventListener('pointerdown', settle, true);
  document.addEventListener('keydown', settle, true);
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
    if (b.dataset.ov === 'open') return onOverview();
    // "N earlier answers": open or close the list of the answers that do not fit the bar, each a
    // chip that goes straight to its question, laid over the rail (S-4). With one folded, it is
    // that answer's chip: a tap goes to its question.
    if (b.hasAttribute('data-steps-open') && !b.dataset.action) {
      stepsOpen = !stepsOpen;
      foldSteps();
      if (stepsOpen && earlierDown()) {
        onRoom()();
        fit();
        foldSteps();
      }
      // Opened: its first answer takes the focus (arrows move on through them).
      if (stepsOpen) steps.querySelector('.st-pop .st-b')?.focus({ preventScroll: true });
      return;
    }
    const at = b.getBoundingClientRect();
    foldAway();
    if (overview) leaveOverview({ notify: true });
    // The active chip: its question is already in front; go to its options.
    if (b.hasAttribute('data-st-now')) return focusOptions();
    onAction(b.dataset.action, at);
  });
  /** Close the list of earlier answers, if it is open (foldSteps draws it). */
  function foldAway() {
    if (!stepsOpen) return;
    stepsOpen = false;
    foldSteps();
  }
  // It closes as a menu does: Esc (back on its chip), a tap or the focus elsewhere.
  document.addEventListener(
    'pointerdown',
    (e) => stepsOpen && !steps.contains(e.target) && foldAway(),
    true,
  );
  steps.addEventListener('focusout', (e) => {
    if (stepsOpen && e.relatedTarget && !steps.contains(e.relatedTarget)) foldAway();
  });
  /** Arrows (Home, End) move the one tab stop between `all`, from `b`. */
  const arrowTo = (e, b, all) => {
    const i = all.indexOf(b);
    const j =
      { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1 }[e.key] ??
      (e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null);
    if (i < 0 || j == null) return;
    e.preventDefault();
    const t = all[(j + all.length) % all.length];
    for (const c of all) c.tabIndex = c === t ? 0 : -1;
    t.focus();
  };
  // One tab stop for the step bar; arrows (Home, End) move between its chips.
  steps.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && stepsOpen) {
      e.preventDefault();
      e.stopPropagation();
      foldAway();
      steps.querySelector('.st-moreb')?.focus({ preventScroll: true });
      return;
    }
    const b = e.target.closest('button.st-b');
    if (b)
      arrowTo(
        e,
        b,
        [...steps.querySelectorAll('button.st-b')].filter((c) => c.offsetParent),
      );
  });
  // A list's kinds (and a shortlist's price bands): one tab stop, arrows within (S-9).
  body.addEventListener('keydown', (e) => {
    const b = e.target.closest?.('.rg-tab');
    const group = b?.closest('.rg-tabs, .sl-bands');
    if (group)
      arrowTo(
        e,
        b,
        [...group.querySelectorAll('.rg-tab')].filter((c) => c.offsetParent),
      );
  });
  nextBar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lead]');
    if (!b) return;
    hide();
    const key = b.dataset.lead;
    lead = key;
    fit();
    // Next from a step that stays open for more taps (the must-haves) is its Done: the
    // conversation moves on with the screen.
    if (b.hasAttribute('data-close')) onAction('close');
    else {
      // By the link's key: fit() forgets `lead` when the panel is the rail's first.
      const g = [...body.children].find(
        (x) => x.dataset.key === key && !x.classList.contains('leaving'),
      );
      const slot = g?.dataset.slot;
      // The shortlist's own group answers the step its cards choose; a panel that is no step
      // (the evidence, the split, capacity) is named by its key and title.
      if (slot)
        onLead(slot === 'shortlist' && lastVm?.routes ? shortlistSlot(lastVm.routes) : slot);
      else if (g) onLead(null, { key, title: titleOf(g) });
    }
    focusOptions();
  });

  // An opened <details> (an Explain panel's sources) changes what fits.
  body.addEventListener('toggle', () => fit(), true);

  let stepsLast = null;
  /** Draw the step bar; focus stays on the chip it was on (by key). */
  function renderSteps(read) {
    const html = lastVm ? stepsHtml(lastVm) : '';
    if (html === stepsLast) {
      // The overview chip is an advanced tool: a mode switch changes what fits.
      if (chipMode !== advanced) foldSteps(read);
      return;
    }
    stepsLast = html;
    const had = steps.contains(document.activeElement)
      ? document.activeElement.closest('.st')?.dataset.key
      : null;
    steps.innerHTML = html;
    steps.hidden = !html;
    chipW = null;
    foldSteps(read);
    const back = had && steps.querySelector(`[data-key="${CSS.escape(had)}"] .st-b`);
    const home = back || steps.querySelector('.st-b[aria-current]');
    if (home) home.tabIndex = 0;
    if (back?.offsetParent) back.focus({ preventScroll: true });
    else if (back) steps.querySelector('.st-moreb')?.focus({ preventScroll: true });
  }

  // ---------- folding the answer chips: three lines at most ----------
  const STEP_GAP = 6; // px, .st-list gap (rail.css)
  // The fold chip measured at its widest words (two digits, or "Hide earlier answers" when open).
  const foldWidest = () =>
    [phrases.say('ui.steps.earlier', { n: 99 }), phrases.say('ui.steps.hide')].reduce((a, b) =>
      b.length > a.length ? b : a,
    );
  /** The bar's items' widths as drawn (all unfolded), and the mode they were measured in. */
  let chipW = null;
  let chipMode = null;
  let foldW = 0;
  // Leave room for at least one whole row above the pager. The build's key chips
  // still stay on screen even if they take more than two lines.
  const chipRows = () =>
    shortPhone.matches && document.documentElement.classList.contains('vb-result') ? 2 : 3;
  let foldedRows = 3;
  // The build's own chips: how it is used (the route, its split), what it runs (the model, its
  // family until one is picked, an app plan or a model API) and on what (the machine, a rental,
  // a provider, a server, a setup). They never fold behind "+n" (foldSteps).
  const KEY_STEPS = new Set([
    'route',
    'legs',
    'family',
    'model',
    'hostedPlan',
    'apiModel',
    'hw',
    'rental',
    'endpoint',
    'system',
    'solutions',
  ]);
  /** What the open "earlier answers" list may lie over: it covers each whole or not at all. */
  const COVERED = 'a[href], button, [role="button"], li, .rail-link';
  /**
   * The open list's foot never cuts a row or link of the rail in half ("Back: Your shortlist"
   * under its edge, r9 V-8): it reaches on past the last one it lies across. Read only while open.
   */
  function coverWhole(open) {
    const limit = Math.min(innerHeight, root.getBoundingClientRect().bottom);
    for (let k = 0; k < 4; k += 1) {
      const pop = open.getBoundingClientRect();
      let foot = pop.bottom;
      for (const el of root.querySelectorAll(COVERED)) {
        if (open.contains(el) || el.contains(open) || el.closest('[hidden], .leaving')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.left >= pop.right || r.right <= pop.left) continue;
        if (r.top < pop.bottom - 1 && r.bottom > pop.bottom + 1)
          foot = Math.max(foot, r.bottom + 4);
      }
      foot = Math.min(foot, limit);
      if (foot <= pop.bottom + 0.5) return;
      open.style.minHeight = `${Math.ceil(foot - pop.top)}px`;
    }
  }
  /**
   * Fold the answer chips that would not fit the step bar's three lines into "N earlier answers"
   * at its start (V-7): the most recent picks stay and the earliest fold first. The chip in front
   * (now, up next, a needed pick: the step revisited too) and the build's own chips (its route,
   * model and hardware: KEY_STEPS) always show, so changing any of them is one tap (S-3); only the
   * settings derived around them fold. With one folded, the chip goes straight to it (S-4); with
   * more, it opens a list of them all over the rail (stepsOpen, .st-pop), each one tap from its
   * question. The widths are read once per draw (or mode) and the lines
   */
  function foldSteps(read) {
    const list = steps.querySelector('.st-list');
    if (!list) return;
    const items = [...list.children];
    const more = list.querySelector('.st-more');
    if (!chipW || chipMode !== advanced) {
      // Measured unfolded (a redraw is, already): every chip, and "+n" with room for two digits.
      for (const li of items) li.classList.remove('is-folded');
      more.hidden = false;
      more.querySelector('.st-v').textContent = foldWidest();
      chipW = new Map(items.map((li) => [li, li.getBoundingClientRect().width]));
      chipMode = advanced;
    }
    const room = list.clientWidth + 0.5;
    foldW = steps.clientWidth;
    // What else the caller measures, in the same layout (render: the rail's room).
    read?.();
    foldedRows = chipRows();
    const fits = (shown) => {
      let n = 1;
      let x = 0;
      for (const li of shown) {
        const w = chipW.get(li) ?? 0;
        if (!w) continue;
        if (x && x + STEP_GAP + w > room) {
          n += 1;
          x = w;
        } else x += (x ? STEP_GAP : 0) + w;
      }
      return n <= foldedRows;
    };
    const ov = items.filter((li) => li.classList.contains('st-ovl'));
    const chips = items.filter((li) => li !== more && !ov.includes(li));
    const front = (li) =>
      KEY_STEPS.has(li.dataset.slot) || Boolean(li.querySelector('.is-now, .is-need, .is-next'));
    // `keep`: how many of the latest chips stay.
    let keep = chips.length;
    const kept = (li, i) => i >= chips.length - keep || front(li);
    if (!fits([...chips, ...ov]))
      while (keep > 0 && !fits([more, ...chips.filter(kept), ...ov])) keep -= 1;
    const folded = chips.filter((li, i) => !kept(li, i));
    const n = folded.length;
    for (const li of chips) li.classList.toggle('is-folded', folded.includes(li));
    more.hidden = !n;
    if (!n) stepsOpen = false;
    const btn = more.querySelector('.st-b');
    // The open list: the folded chips as they are, laid over the rail under the bar.
    let open = steps.querySelector('.st-pop');
    if (stepsOpen && !open) {
      open = document.createElement('div');
      open.className = 'st-pop';
      open.id = `${uid}-stpop`;
      open.setAttribute('role', 'group');
      open.setAttribute('aria-label', phrases.say('ui.steps.earlier_group'));
      steps.append(open);
    }
    if (open) {
      open.hidden = !stepsOpen;
      // Drawn again only when its chips change: the focus stays on the one it is on.
      const html = stepsOpen
        ? `<ul class="st-list" role="list">${folded.map((li) => `<li class="st" data-slot="${esc(li.dataset.slot ?? '')}">${li.querySelector('.st-b').outerHTML}</li>`).join('')}</ul>`
        : '';
      if (open.dataset.drawn !== html) {
        open.innerHTML = html;
        open.dataset.drawn = html;
      }
      open.style.minHeight = '';
      if (stepsOpen) coverWhole(open);
    }
    // One folded answer: the chip goes straight to it (its action, its words as the description).
    const only = n === 1 ? folded[0].querySelector('.st-b[data-action]') : null;
    if (only) {
      btn.dataset.action = only.dataset.action;
      btn.setAttribute('aria-description', only.getAttribute('aria-description') ?? '');
      btn.removeAttribute('aria-expanded');
      btn.removeAttribute('aria-controls');
    } else {
      // A show/hide control (S-1): open, its words say how to close it again.
      delete btn.dataset.action;
      btn.setAttribute('aria-expanded', String(stepsOpen));
      btn.setAttribute('aria-controls', `${uid}-stpop`);
      btn.setAttribute(
        'aria-description',
        phrases.say(stepsOpen ? 'ui.steps.hide_label' : 'ui.steps.more_label', { n }),
      );
    }
    btn.querySelector('.st-v').textContent = phrases.say(
      n === 1 ? 'ui.steps.earlier_one' : stepsOpen ? 'ui.steps.hide' : 'ui.steps.earlier',
      { n },
    );
    btn.dataset.tip = btn.getAttribute('aria-description');
    // Focus on a chip that folded goes to "+n".
    if (n && folded.some((li) => li.contains(document.activeElement))) {
      btn.tabIndex = 0;
      btn.focus({ preventScroll: true });
    }
  }
  // A narrower or wider bar folds again (its height then changes what the rail fits).
  new ResizeObserver(() => {
    if (steps.hidden || steps.clientWidth === foldW) return;
    foldSteps();
    fit();
  }).observe(steps);
  // Text measured before the fonts arrive runs a little narrower: measure again once they are in.
  document.fonts?.ready.then(() => {
    if (!chipW) return;
    chipW = null;
    foldSteps();
    fit();
  });

  // ---------- fitting: the rail never scrolls ----------
  const over = () => body.scrollHeight > body.clientHeight + 1;
  let fitting = false;
  // Draw again once fitted: a suggestion past the first page goes first (tiles()), or a first page
  // reached past the rows drawn (drawRows).
  let promote = false;
  let nextLast = '';
  let roomMoved = false;
  // The first question, the page's first content: the browser lays it out in a frame of its own,
  // with the rail out of sight, and the fitting runs in the task after that frame. Its first layout
  // (fresh text) and the fitting are then two short tasks, not one long one; the rail shows fitted.
  // A hidden tab has no frames: it fits at once. Every later fit runs at once.
  let firstFit = 'due'; // due | waiting | done
  function fitFirst() {
    firstFit = 'waiting';
    root.style.visibility = 'hidden';
    requestAnimationFrame(() =>
      setTimeout(() => {
        firstFit = 'done';
        measureFit();
        root.style.removeProperty('visibility');
      }),
    );
  }
  /** The first question, not fitted yet, in a tab with frames: it fits after its frame. */
  const firstDue = () =>
    firstFit === 'due' && Boolean(body.firstElementChild) && root.isConnected && !document.hidden;
  /**
   * The step chips folded and the rail's room measured in one layout, the room set, then the
   * fit. The first question's (fitFirst) runs in the task after its frame: its first layout is
   * the browser's own, in that frame, not one read in the task that drew it.
   */
  function measureFit() {
    let setRoom = null;
    renderSteps(() => (setRoom = onRoom()));
    (setRoom ?? onRoom())();
    fit();
  }
  /**
   * Fit the rail to its height: earlier step chips fold behind "+N" past two lines; the panel in
   * front shows the rows of its list that fit, with a pager for the rest; other panels show only
   * when they fit too (advanced), else as a way to them at the foot.
   */
  function fit() {
    if (firstFit === 'waiting') return;
    if (firstFit === 'due' && body.firstElementChild && root.isConnected) {
      if (!document.hidden) return fitFirst();
      firstFit = 'done';
    }
    if (fitting || !root.isConnected || !body.clientHeight) return;
    fitSize = `${root.clientWidth}x${root.clientHeight}`;
    const at = `${innerWidth}x${innerHeight}`;
    if (at !== roomAt) [roomAt, roomPx] = [at, 0];
    roomPx = Math.max(roomPx, body.clientHeight);
    fitting = true;
    if (foldedRows !== chipRows()) foldSteps();
    fitSteps();
    // Rows on their way out (leave animation) take no room.
    root.classList.add('is-fitting');
    try {
      fitBody();
    } finally {
      root.classList.remove('is-fitting');
      fitting = false;
    }
    // The rail was given its new room while it fitted (fitBody): that size is fitted already.
    if (roomMoved) {
      roomMoved = false;
      fitSize = `${root.clientWidth}x${root.clientHeight}`;
    }
    if (promote) {
      promote = false;
      render(true);
    }
    noteShown();
  }

  /**
   * The options on screen: drawn, and neither in a panel behind nor paged or tabbed away (another
   * price band's plans are not drawn at all). The typing field's example names one of them.
   */
  function shownActions() {
    return new Set(
      [...body.querySelectorAll('[data-action^="set:"]')]
        .filter((b) => !b.closest('[hidden], .leaving'))
        .map((b) => b.dataset.action),
    );
  }
  let shownKey = '';
  /** The options on screen changed (a tab, a page, a fit): onShown, once per change. */
  function noteShown() {
    const key = [...shownActions()].join('\n');
    if (key === shownKey) return;
    shownKey = key;
    onShown();
  }

  /** The step bar's one tab stop sits on the current chip (else the last one). */
  function fitSteps() {
    const shown = [...steps.querySelectorAll('button.st-b')].filter((c) => c.offsetParent);
    if (shown.length && !shown.some((c) => c.tabIndex === 0)) {
      for (const c of steps.querySelectorAll('button.st-b')) c.tabIndex = -1;
      (shown.find((c) => c.hasAttribute('aria-current')) ?? shown.at(-1)).tabIndex = 0;
    }
  }

  // Phones: a question or shortlist that does not fit its page with the figure's usual strip (it
  // pages, or its cards trim) takes a thin strip (bench.css vb-list) for as long as it is in front,
  // so it takes one page, or as few as it can. The drawing never folds away: it is the build, kept
  // on every screen at a legible height (N-1). The first screen keeps its strip: the opening cloud
  // is sized for it (cloud.css).
  const phone = matchMedia('(max-width: 600px)');
  let listKey = null;
  let listLevel = 0; // 1: thin strip
  // fitBody's first paging of a list that may take the thin strip: true while pageIn may find it
  // does (its rows page), 'thin' once it did.
  let thinFirst = false;
  // A plan whose first page does not fit under the result's figure (planDown): its key.
  let planKey = null;
  /**
   * A complete build in front: on phones the figure steps down so the whole result fits without
   * "Show more" (bench.css); a list that took the thin strip keeps it while it stays in front.
   * in front. True when that changed the page (the rail's room moves with it).
   */
  function stepDown(front) {
    // On phones, give the models panel the plan's compact drawing. Otherwise even
    // the More button can fall below the rail, or a single control can take a whole page.
    const members = phone.matches && front?.dataset.slot === 'members';
    const result = front?.dataset.slot === 'complete' || members;
    if (!result || front.dataset.key !== planKey) planKey = null;
    // Its Show more open, or its first page short of room (planDown): on phones the drawing steps
    // down to its thumbnail as well (bench.css), leaving more room for the plan.
    const more =
      members ||
      (result && (planKey != null || allOpen.has(front.querySelector('.rg-pager')?.dataset.pgFor)));
    if (result || front?.dataset.key !== listKey) [listKey, listLevel] = [null, 0];
    const html = document.documentElement;
    if (
      html.classList.contains('vb-result') === result &&
      html.classList.contains('vb-plan-more') === more &&
      html.classList.contains('vb-list') === listLevel > 0
    )
      return false;
    html.classList.toggle('vb-result', result);
    html.classList.toggle('vb-plan-more', more);
    html.classList.toggle('vb-list', listLevel > 0);
    return true;
  }
  /**
   * A plan in front, fitted, still over its room (the rows every page keeps: the price, the parts,
   * the speed, its warnings, with the pager): on phones the drawing steps down to its thumbnail,
   * as its Show more does, while that plan stays in front. True when it stepped down.
   */
  function planDown(front) {
    if (!phone.matches || front.dataset.slot !== 'complete' || planKey != null || !over())
      return false;
    planKey = front.dataset.key;
    document.documentElement.classList.add('vb-plan-more');
    return true;
  }
  /**
   * A fitted panel short of room: its cards trimmed, a shortlist (of plans or of setups) showing
   * fewer than its rows (up to its cap), or options of the list (of the kind shown) paged away.
   */
  const SHORTLISTS = '.sl-list, .rg-sols';
  function cramped(g) {
    if (g.classList.contains('is-tight')) return true;
    for (const l of g.querySelectorAll(SHORTLISTS)) {
      const rows = [...l.children].filter((li) => !li.hasAttribute('data-all'));
      const want = Math.min(rows.length, Number(l.dataset.pgCap ?? rows.length));
      if (rows.filter((li) => !li.hidden).length < want) return true;
    }
    const all = allOpen.get(g.querySelector('.rg-pager')?.dataset.pgFor);
    // Simple mode's kind question before a kind is chosen hides the rows on purpose.
    if (all?.first && all.tab == null) return false;
    return [...g.querySelectorAll('[data-pg-kind="options"] > li[data-pgh]')].some(
      (li) => all?.tab == null || (li.dataset.grp ?? OTHER) === all.tab,
    );
  }
  /**
   * The open "earlier answers" list running past the rail on a phone, the plan in front under its
   * full figure: the figure steps down as for a plan short of room (planDown), so every answer the
   * list holds shows whole. True when it stepped down (the rail's room moves with it).
   */
  function earlierDown() {
    const open = steps.querySelector('.st-pop:not([hidden])');
    const front = body.querySelector('.rg[data-slot="complete"]:not([hidden], .leaving)');
    if (!phone.matches || !open || !front || planKey != null) return false;
    if (open.getBoundingClientRect().bottom <= root.getBoundingClientRect().bottom + 0.5)
      return false;
    planKey = front.dataset.key;
    document.documentElement.classList.add('vb-plan-more');
    return true;
  }
  /** The list in front, fitted, takes the thin strip if it is short of room. */
  function listDown(front) {
    if (!phone.matches || front.dataset.slot === 'complete' || !lastVm?.left?.length) return false;
    if (listLevel > 0) return false;
    if (!cramped(front)) return false;
    stepList(front);
    return true;
  }
  function stepList(front) {
    listKey = front.dataset.key;
    listLevel = 1;
    document.documentElement.classList.add('vb-list');
  }

  /** A panel's name for its Next or Back link (and the reply that link brings). */
  const titleOf = (g) =>
    g.dataset.title ||
    g.querySelector('.rg-q, .rs-title')?.textContent.trim() ||
    g.getAttribute('aria-label') ||
    '';

  /**
   * A fitted panel's closed list switch says what it does: "More (n)", the rows not on screen
   * (it pages through them; the whole list rarely fits at once); a plan's, "n more facts", as
   * its fold row says it (V-5). Open, it is "Show fewer" (pageIn).
   */
  function labelAll(g) {
    const pager = g.querySelector('.rg-pager');
    const btn = pager?.querySelector('.pg-all');
    if (!btn || btn.hidden || pager.hidden) return;
    const all = allOpen.get(pager.dataset.pgFor);
    const kindTop = Boolean(all?.first && all.tab != null && !all.more);
    if (all && !kindTop) return;
    const lists = [...g.querySelectorAll('[data-pg]')].filter((l) => !l.closest('.leaving'));
    if (!lists.some((l) => /^(?:options|short)$/.test(l.dataset.pgKind)) && !kindTop) {
      const facts = g.dataset.slot === 'complete' && g.querySelectorAll('li[data-pgh]').length;
      btn.textContent = facts
        ? phrases.say('ui.plan.fold', { n: facts })
        : phrases.say('ui.all.more');
      return;
    }
    const inKind = (li) => !kindTop || (li.dataset.grp ?? OTHER) === all.tab;
    const rows = [...g.querySelectorAll('[data-pg] > li, .sl-list > li')].filter(
      (li) => !li.closest('.leaving') && inKind(li),
    );
    const shown = rows.filter((li) => !li.hidden && li.getClientRects().length).length;
    const rest = rows.length - shown + lists.reduce((n, l) => n + restOf(l), 0);
    btn.textContent = phrases.say('ui.all.show', { n: Math.max(1, rest) });
  }

  function fitBody() {
    body.classList.remove('is-scroll');
    const groups = [...body.children].filter(
      (g) => g.classList.contains('rg') && !g.classList.contains('leaving'),
    );
    // A panel held behind (paint) is patched before it can show: brought forward, or advanced
    // mode's panels that fit.
    if (
      behind.size &&
      (document.documentElement.dataset.mode === 'advanced' ||
        behind.has((groups.find((g) => g.dataset.key === lead) ?? groups[0])?.dataset.key))
    )
      patchBehind();
    for (const g of groups) g.hidden = false;
    const front = groups.find((g) => g.dataset.key === lead) ?? groups[0];
    if (front === groups[0]) lead = null;
    const others = groups.filter((g) => g !== front);
    for (const g of others) g.hidden = true;
    // The figure steps down for a result in front (stepDown): the rail takes its new room before
    // it measures, so it is fitted once. render() did both already.
    if (stepDown(front)) {
      onRoom()();
      roomMoved = true;
    }
    // Simple mode: one question at a time; panels that are not questions keep a way to them.
    const adv = document.documentElement.dataset.mode === 'advanced';
    const linkable = (g) => adv || !g.hasAttribute('data-q') || g === groups[0];
    // One way on at the foot: the next panel after the one in front, else back to the first. Going
    // on from the question asked now when it takes several answers (the must-haves) also closes
    // it (data-close), as its Done does.
    const open =
      front && SLOT(front.dataset.slot)?.multi && lastVm?.displayed?.[0] === front.dataset.slot;
    // Once one of its answers is in, that way on is the step's Done: a solid button, not a link.
    const done = open && front.querySelector('[role="option"][aria-selected="true"]');
    const foot = (list) => {
      const at = groups.indexOf(front);
      const one = list.find((g) => groups.indexOf(g) > at) ?? list[0];
      // Replies name the questions to ask the vendor by this link (domain.js evidenceTapLine): from
      // the plan or a panel that asks nothing, their panel is one tap away, after the way on. A
      // question being asked keeps its foot to the way on alone.
      const asks =
        front?.dataset.slot === 'complete' || !front?.hasAttribute('data-q')
          ? list.find((g) => g.dataset.key === 'p3-evidence' && g.dataset.title && g !== one)
          : null;
      const html = [one, asks]
        .filter(Boolean)
        .map((g) => {
          const title = titleOf(g);
          if (!title) return '';
          if (g === asks)
            return `<button type="button" class="rail-link" data-lead="${esc(g.dataset.key)}">${esc(title)}${CHEV('M4.5 2.5 8 6l-3.5 3.5')}</button>`;
          const back = groups.indexOf(g) < groups.indexOf(front);
          // The plan's own "Choose another" (clear:<slot>) reopens that list, the panel of that
          // step or the shortlist it was picked from: no second way back.
          if (
            back &&
            [...front.querySelectorAll('[data-action^="clear:"]')].some((b) => {
              const s = b.dataset.action.slice(6);
              return (
                g.dataset.slot === s || g.querySelector(`[data-action^="set:${CSS.escape(s)}:"]`)
              );
            })
          )
            return '';
          if (done && !back)
            return `<button type="button" class="rail-link is-done" data-lead="${esc(g.dataset.key)}" data-close>${esc(phrases.say('ui.next.done', { title }))}${CHEV('M4.5 2.5 8 6l-3.5 3.5')}</button>`;
          return `<button type="button" class="rail-link" data-lead="${esc(g.dataset.key)}"${open && !back ? ' data-close' : ''}>${esc(phrases.say(back ? 'ui.next.back' : 'ui.next.panel', { title }))}${CHEV('M4.5 2.5 8 6l-3.5 3.5')}</button>`;
        })
        .join('');
      if (html === nextLast) return;
      nextLast = html;
      nextBar.innerHTML = html;
      nextBar.hidden = !html;
    };
    foot(others.filter(linkable));
    if (front) {
      // A first-page fit resets the pager. Keep the requested page in case the plan still
      // overflows after the drawing steps down.
      const planPage =
        phone.matches && front.dataset.slot === 'complete'
          ? (pages.get(front.querySelector('.rg-pager')?.dataset.pgFor)?.page ?? 0)
          : null;
      // Phones: a list whose rows page in the figure's usual strip takes the thin strip before
      // it is paged (pageIn): paged once, in the room it keeps.
      thinFirst =
        phone.matches &&
        listLevel === 0 &&
        front.dataset.slot !== 'complete' &&
        Boolean(lastVm?.left?.length);
      pageIn(front);
      if (thinFirst === 'thin') {
        thinFirst = false;
        stepList(front);
        onRoom()();
        roomMoved = true;
        pageIn(front);
      }
      thinFirst = false;
      clearLazy();
      // A plan still over its room once paged (its pinned rows alone), its terms line not filled
      // yet, steps the figure down (planDown) whatever that line adds: it is paged again only in
      // the room that gives.
      const planOver =
        front.dataset.slot === 'complete' &&
        phone.matches &&
        planKey == null &&
        !front.querySelector('[data-terms]')?.dataset.terms &&
        over();
      // The line takes room: lay the panel out again with it.
      if (fillTerms(front) && over() && !retrim?.(front) && !planOver) pageIn(front);
      // A list too long for its page steps the figure down (listDown), and pages again in the
      // room that gives; so does a plan whose kept rows do not fit (planDown).
      while (listDown(front) || planDown(front)) {
        onRoom()();
        roomMoved = true;
        pageIn(front);
        clearLazy();
      }
      if (planPage != null && over()) pageIn(front, false, planPage);
      labelAll(front);
    }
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
   * A group's "Words used here" line: the jargon on screen inside its controls (an option or a
   * chip is a button, so its words cannot be terms themselves), less what the group already
   * shows as a term. A complete build adds its step chips and, with a machine, the readout's
   * tok/s and est. Read from the visible text, so hidden rows and advanced-only lines never count.
   * True when the line changed.
   */
  function fillTerms(g) {
    const line = g.querySelector('[data-terms]');
    // Leave a paged-away heading alone. Filling it from a later page changes the earlier
    // page's height and can move the next model's controls past the page being opened.
    if (!line || line.parentElement.closest('[data-pgh]')) return false;
    const shown = new Set(
      [...g.querySelectorAll('.term')].filter((t) => !line.contains(t)).map((t) => t.dataset.term),
    );
    let text = [...g.querySelectorAll('button:not(.term)')]
      .filter((b) => b.getClientRects().length && !line.contains(b))
      .map((b) => b.innerText)
      .join(' ');
    if (g.dataset.slot === 'complete') {
      text += ` ${[...steps.querySelectorAll('.st-v')].map((c) => c.innerText).join(' ')}`;
      // The speedometer's own words as it shows them (DE-8): a route gauge without tok/s or est.
      // adds neither.
      const speed = document.getElementById('speedo');
      if (speed && !speed.hidden && speed.getClientRects().length)
        text += ` ${speed.innerText} ${[...speed.querySelectorAll('svg text')]
          .filter((t) => t.getClientRects().length)
          .map((t) => t.textContent)
          .join(' ')}`;
    }
    const html = termsLine(termsIn(text).filter(([id]) => !shown.has(id)));
    const was = line.dataset.terms;
    if (was === html) return false;
    line.dataset.terms = html;
    line.innerHTML = html ? html.replace(/^<p class="terms-line">|<\/p>$/g, '') : '';
    return true;
  }

  // A long list's rows past what the rail could ever show at once are drawn without their
  // contents (rail.css .pg-lazy: content-visibility) until a page needs them: a new question's
  // first fit lays out the text of the rows it can show, not of every row. pageIn draws each row
  // it shows, and pages again with every row drawn when the first page reaches them.
  const LAZY_ROW_PX = 32; // no row of a paged list is shorter
  const lazy = new Set();
  /**
   * Simple mode's last first page, laid out with less room (its "Words used here" line grew): the
   * rows that no longer fit go behind Show all, as paging it again would leave them, without
   * measuring every row again. False when only paging again does (pageIn decides).
   */
  let retrim = null;
  function clearLazy() {
    for (const el of lazy) el.classList.remove('pg-lazy');
    lazy.clear();
  }
  /** The panel in front (as fitBody picks it): rows past those the rail's height could hold. */
  function markLazy() {
    clearLazy();
    const groups = [...body.children].filter(
      (g) => g.classList.contains('rg') && !g.classList.contains('leaving'),
    );
    const g = groups.find((x) => x.dataset.key === lead) ?? groups[0];
    const key = g?.querySelector('.rg-pager')?.dataset.pgFor;
    if (key == null || allOpen.has(key)) return;
    const lists = [...g.querySelectorAll('[data-pg]')].filter((l) => !l.closest('.leaving'));
    const own = lists.filter((l) => l.dataset.pgKind === 'options');
    // A question's own options all show at once (pageIn).
    if (own.length && own.reduce((n, l) => n + rowsOf(l).length + restOf(l), 0) <= questionMax(g))
      return;
    const from = Math.ceil((Number(fitSize.split('x')[1]) || innerHeight) / LAZY_ROW_PX) + 1;
    let i = 0;
    for (const l of lists) {
      if (l.hasAttribute('data-pg-cap')) continue;
      for (const li of rowsOf(l)) {
        if (li.matches('[data-all], [data-warn], [data-pin], .sl') || li.querySelector('.sl'))
          continue;
        if (i++ < from) continue;
        li.classList.add('pg-lazy');
        lazy.add(li);
      }
    }
  }

  /**
   * An "Other … (n)" holding `k` more options than narrow.js gave it (pageIn foldOther): its
   * count, and the first of them, where it goes on from (a last page's "Back to the first" turns
   * into the way to them; a list's own hidden one shows). 0: as it was drawn.
   */
  function navHolds(nav, k) {
    const label = nav.querySelector('.rt-l');
    const cell = nav.parentElement;
    // Which rows the page shows, as the card's `from` now says (navTile).
    const range = () => {
      const el = nav.querySelector('.rt-range');
      if (el)
        el.textContent = rangeOf(
          Number(nav.dataset.first),
          Number(nav.dataset.from),
          Number(nav.dataset.total),
        );
    };
    nav.dataset.was ??= JSON.stringify([
      nav.dataset.action,
      nav.dataset.from,
      label.textContent,
      cell.hidden,
    ]);
    const [action, from, words, hidden] = JSON.parse(nav.dataset.was);
    if (!k) {
      nav.dataset.action = action;
      if (from != null) nav.dataset.from = from;
      label.textContent = words;
      cell.hidden = hidden;
      delete nav.dataset.was;
      range();
      return;
    }
    cell.hidden = false;
    nav.dataset.action = action.replace(/:first$/, '');
    if (from != null) nav.dataset.from = String(Number(from) - k);
    label.textContent = phrases.say('narrow.count', {
      label: nav.dataset.other,
      n: Number(nav.dataset.n) + k,
    });
    range();
  }

  /**
   * How many of a list's foldable rows (pageIn foldOther: `rows`, the last ones fold first) give
   * back `excess` px, read in the layout as it is: `k` to try first, and `short(j)`, true when j
   * rows surely give back too little. A column gives back each row's height and its gap; a grid
   * (two columns, rows as tall as its tallest cell) a line per `cols` cells, at least: a tall row
   * gone may shorten the others, so it says no number is short.
   */
  function foldBy(list, rows, excess) {
    const join = list.closest('.rg-join') ?? list;
    const cs = getComputedStyle(join);
    const gap = parseFloat(cs.rowGap) || 0;
    const need = excess - 1;
    const n = rows.length;
    const hs = rows.map((li) => li.getBoundingClientRect().height);
    let back;
    let exact = true;
    if (!hs.some(Boolean)) back = () => 0;
    else if (cs.display === 'grid') {
      const cells = [...join.children]
        .flatMap((c) => (c === list ? [...c.children] : [c]))
        .map((c) => c.getBoundingClientRect())
        .filter((r) => r.height > 0);
      const cols = new Set(cells.map((r) => Math.round(r.left))).size;
      const h = Math.max(...cells.map((r) => r.height));
      const lines = (m) => Math.ceil(m / cols);
      back = (j) => (lines(cells.length) - lines(cells.length - j)) * (h + gap);
      exact = false;
    } else back = (j) => hs.slice(n - j).reduce((a, h) => a + (h && h + gap), 0);
    let k = 1;
    while (k < n - 1 && back(k) < need) k += 1;
    return { k, short: (j) => exact && back(j) < need - PLAIN_SLACK_PX };
  }

  /**
   * Page a panel: its content opened up into rows (list items, a summary's rows, a card's parts
   * when the card alone is taller than the room), as many whole rows as fit. A question's own
   * options (QUESTION_MAX or fewer) never page: they tighten, then take two columns. A longer
   * catalog shows its first page (the suggestion and the current pick lead it) and "Show all (n)";
   * Show all (one kind at a time when the list has kinds) pages through the rest. Both modes alike:
   * Advanced adds detail, never a different layout. The question, "Keep …", the worded actions
   * and the route pills stay on every page.
   */
  function pageIn(g, tight = false, planPage = null) {
    retrim = null;
    // Rows hidden by an earlier fit come back first (template `hidden` stays as it is).
    for (const el of g.querySelectorAll('[data-pgh]')) {
      el.hidden = false;
      delete el.dataset.pgh;
    }
    // A plan's fold row shows only when foldRows below folds rows into it.
    for (const el of g.querySelectorAll('.rs-fold')) el.hidden = true;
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
    if (planPage != null) {
      // The full pager replaces Show fewer. A later resize must not reopen that list.
      allOpen.delete(key);
      st.page = planPage;
    }
    const all = allOpen.get(key) ?? null;
    const one = !all && planPage == null;
    // Simple mode's chosen kind: the rows its first page holds, the rest behind "Show all (n)"
    // (all.more pages through them).
    const kindTop = Boolean(all?.first && all.tab != null && !all.more);
    let onePage = one || kindTop;
    if (all) clearLazy();
    g.classList.toggle('is-all', Boolean(all));
    g.classList.toggle('is-tight', tight);
    g.classList.remove('is-dense', 'is-cols');
    // An "Other … (n)" an earlier fit folded rows into holds its own again (foldOther).
    for (const nav of g.querySelectorAll('.rt-nav[data-was]')) navHolds(nav, 0);
    const out = (el) => {
      if (el.hidden) return 0;
      el.hidden = true;
      el.dataset.pgh = '';
      return 1;
    };
    // Show all with kinds: the rows of the kind chosen; while simple mode's kind question waits
    // for one, the suggestion and the current pick.
    if (all && g.querySelector('.rg-tabs'))
      for (const l of lists)
        for (const li of l.children)
          if (
            all.tab == null
              ? !li.hasAttribute('data-sug') && !li.querySelector('.is-current')
              : (li.dataset.grp ?? OTHER) !== all.tab
          )
            out(li);
    // A question's own options (questionMax or fewer) all show at once; a longer list is a
    // catalog.
    const ownLists = lists.filter((l) => l.dataset.pgKind === 'options');
    const ownCount = ownLists.reduce((n, l) => n + rowsOf(l).length + restOf(l), 0);
    const kindN =
      all?.first && all.tab != null
        ? lists.reduce(
            (n, l) =>
              n +
              rowsOf(l).filter((li) => (li.dataset.grp ?? OTHER) === all.tab).length +
              restOf(l),
            0,
          )
        : 0;
    // Simple mode's chosen kind (a machine kind's few rows) is a question too: it tightens rather
    // than put a row behind "More (1)" (S-1).
    const question =
      (!all && ownLists.length > 0 && ownCount <= questionMax(g)) ||
      (kindTop && kindN <= questionMax(g));
    const asked = (el) => question && ownLists.some((l) => l.contains(el));
    // One page: a capped list (a shortlist: three rows), and parts for Show all only.
    let capped = 0;
    if (one) {
      for (const l of g.querySelectorAll('[data-pg-cap]'))
        if (!asked(l)) for (const li of rowsOf(l).slice(+l.dataset.pgCap)) capped += out(li);
      for (const el of g.querySelectorAll('[data-all]')) if (!asked(el)) capped += out(el);
    }
    const allBtn = pager.querySelector('.pg-all');
    const options = lists.some((l) => /^(?:options|short)$/.test(l.dataset.pgKind));
    // Rows fading out are not counted: fit() runs once per draw, before they go, and the count it
    // writes stays until the next fit.
    const rows = g.querySelectorAll('[data-pg] > li, .sl-list > li');
    const many =
      [...rows].filter((li) => !li.closest('.leaving')).length +
      lists.reduce((n, l) => n + restOf(l), 0);
    allBtn.textContent = kindTop
      ? phrases.say('ui.all.show', { n: kindN })
      : all
        ? phrases.say('ui.all.fewer')
        : options
          ? phrases.say('ui.all.show', { n: many })
          : phrases.say('ui.all.more');
    const showPager = (on, paged, cut = false) => {
      pager.hidden = !on;
      // The kind question's tabs stay on screen: they are its way back, not Show fewer. A kind
      // whose rows do not all fit has Show all.
      allBtn.hidden = !(all || one) || Boolean(all?.first && !all.more && !(kindTop && cut));
      pager.classList.toggle('no-pages', !paged);
    };
    showPager(Boolean(all || capped), false);
    // Rows drawn without their contents count as overflowing only when the rows drawn already
    // overflow; else every row is drawn for the measures below.
    if (lazy.size && !over()) clearLazy();
    // Simple mode's kind question: the optional lines (the speeds' basis, then the terms line)
    // step aside for the rows before any row pages.
    if (all?.first && over())
      for (const el of g.querySelectorAll('[data-opt], .terms-line')) if (over()) out(el);
    // Every row drawn shows: one page. Rows left undrawn (drawRows draws a catalog's first page
    // by an estimate of its rows' height) are then drawn too, and the rail fits again.
    const whole = () => {
      st.count = 1;
      st.page = 0;
      tabStops(lists);
      if (one && lists.some((l) => restOf(l) > 0)) {
        drawAll.add(key);
        promote = true;
      }
    };
    if (!over()) return whole();
    // A plan folds its last secondary rows (data-line: no warning, not a primary row, not its way
    // to start it) into one row whose popover holds them, rather than page (S-1): the whole plan
    // takes one page, without More. When its other rows overflow alone, it pages.
    const foldRows = () => {
      const fold = g.querySelector('.rs-fold');
      if (!fold) return false;
      const btn = fold.firstElementChild;
      const rows = [...g.querySelectorAll('.rs-rows > li[data-line]')].filter(
        (li) => !li.hidden && li.getClientRects().length > 0,
      );
      const gone = [];
      fold.hidden = false;
      btn.textContent = phrases.say('ui.plan.fold', { n: 1 });
      // How many of the last rows go, read in one layout: hiding the last k of rows that follow
      // one another gives back the room from the row shown before them to the last one's end.
      // A number clear by PLAIN_SLACK_PX either way is taken at once (the loop below confirms a
      // fold); rows that leave it over even all folded are not folded one at a time.
      const excess = body.scrollHeight - body.clientHeight;
      if (excess > 1 && rows.length) {
        const n = rows.length;
        const end = rows[n - 1].getBoundingClientRect().bottom;
        const shown = (c) => !c.hidden && c.getClientRects().length > 0;
        // The row shown before the last k (k - 1 of them following one another), if they follow it.
        const before = (k) => {
          let c = rows[n - k].previousElementSibling;
          while (c && !shown(c)) c = c.previousElementSibling;
          return k === n || c === rows[n - 1 - k] ? c : null;
        };
        const gives = (k) => {
          const c = before(k);
          return c ? end - c.getBoundingClientRect().bottom : null;
        };
        let k = 0;
        let back = null;
        while (k < n && (back = gives(k + 1)) != null && back <= excess - 1 - PLAIN_SLACK_PX)
          k += 1;
        if (k === n) {
          // Over with every one of them folded: the plan pages.
          btn.textContent = phrases.say('ui.plan.fold', { n });
          fold.hidden = true;
          return false;
        }
        if (back != null && back >= excess - 1 + PLAIN_SLACK_PX)
          for (let i = 0; i <= k; i++) {
            const li = rows.pop();
            out(li);
            gone.unshift(li);
          }
        if (gone.length) btn.textContent = phrases.say('ui.plan.fold', { n: gone.length });
      }
      while (rows.length && over()) {
        const li = rows.pop();
        out(li);
        gone.unshift(li);
        btn.textContent = phrases.say('ui.plan.fold', { n: gone.length });
      }
      if (gone.length && !over()) {
        details.set(btn.dataset.info, {
          title: g.querySelector('.rs-title > span')?.textContent ?? '',
          lines: gone.map((li) => ({ text: li.dataset.line })),
        });
        return true;
      }
      fold.hidden = true;
      for (const li of gone) {
        li.hidden = false;
        delete li.dataset.pgh;
      }
      return false;
    };
    if (g.dataset.slot === 'complete' && foldRows()) return whole();
    // A list of options longer than a question's (a family's models) that fits whole without the
    // optional lines (the terms line) shows whole: they step aside rather than rows go behind
    // Show all. Read in the layout over() just took: when the rows are over by more than the
    // lines could give back (each its height, its margins and a gap: OPT_SLACK_PX), they would
    // not fit without them either, and the panel pages with no layout spent on finding out.
    if (one && !question && ownLists.length) {
      const opt = [...g.querySelectorAll(OPTIONAL_LINES)].filter((el) => !el.hidden);
      const back = opt.reduce((n, el) => n + el.getBoundingClientRect().height + OPT_SLACK_PX, 0);
      if (opt.length && body.scrollHeight - body.clientHeight <= back) {
        opt.forEach(out);
        if (!over()) return whole();
        for (const el of opt) {
          el.hidden = false;
          delete el.dataset.pgh;
        }
      }
    }
    // Simple mode: the options past what fits fold into the question's "Other … (n)" (narrow.js),
    // which then counts them and goes on from the first of them (S-1): one page, never a pager.
    // How many fold is read in one layout (foldBy), then confirmed with a layout or two rather than
    // one per row. A phone list that folds in the figure's usual strip takes the thin strip first
    // (thinFirst, as listDown would after it): it is folded once, in the room it keeps.
    const foldOther = () => {
      // Not one on its way out (paint: a list redrawn leaves): it takes no room (is-fitting). A
      // narrowed shortlist's "Other … (n)" is a card of its own after its rows (groupHtml).
      const nav = [
        ...g.querySelectorAll(
          '.rg-join > .rl > .rt-nav[data-from], .rg-navs > .rl > .rt-nav[data-n]',
        ),
      ].find((el) => !el.closest('.leaving'));
      const list = nav?.closest('.rg-join')
        ? nav.closest('.rg-join').querySelector(':scope > .rg-in')
        : nav && g.querySelector('.sl-list[data-pg="sl-list"]');
      if (!list) return false;
      const rows = rowsOf(list).filter(
        (li) => !li.hidden && !li.hasAttribute('data-sug') && !li.querySelector('.is-current'),
      );
      // It shows (a list's own one is hidden until now) before the rows are measured without it.
      navHolds(nav, 1);
      const gone = [];
      const hide = (k) => {
        while (gone.length < k) {
          const li = rows.pop();
          out(li);
          gone.push(li);
        }
      };
      const show = (k) => {
        while (gone.length > k) {
          const li = gone.pop();
          li.hidden = false;
          delete li.dataset.pgh;
          rows.push(li);
        }
      };
      const excess = rows.length > 1 ? body.scrollHeight - body.clientHeight : 0;
      const { k, short } = excess > 1 ? foldBy(list, rows, excess) : {};
      let isOver = true;
      // Folding all but one surely leaves it over (as measured): it is not tried.
      if (k && !short(rows.length - 1)) {
        hide(k);
        isOver = over();
        while (isOver && rows.length > 1) {
          hide(gone.length + 1);
          isOver = over();
        }
        if (!isOver && thinFirst === true && cramped(g)) {
          thinFirst = 'thin';
          return true;
        }
        // Fewer would not do either: as measured, else read.
        while (!isOver && gone.length > 1 && !short(gone.length - 1)) {
          show(gone.length - 1);
          if (over()) {
            hide(gone.length + 1);
            break;
          }
        }
      }
      if (!gone.length || isOver) {
        show(0);
        navHolds(nav, 0);
        return false;
      }
      navHolds(nav, gone.length);
      return true;
    };
    // Too tall as they are: tighter rows, then two columns, then without the optional lines (the
    // terms line); still too tall, they page in whole rows, every page turned by the pager:
    // nothing goes behind Show all and the rail never scrolls.
    if (question) {
      // Setup cards carry a meter and two buttons: too narrow in two columns.
      for (const tier of g.querySelector('.rg-sols') ? ['is-dense'] : ['is-dense', 'is-cols']) {
        g.classList.add(tier);
        if (!over()) {
          st.count = 1;
          st.page = 0;
          tabStops(lists);
          return;
        }
      }
      for (const el of g.querySelectorAll(OPTIONAL_LINES)) if (over()) out(el);
      if (!over()) {
        st.count = 1;
        st.page = 0;
        tabStops(lists);
        return;
      }
      if (!advanced && foldOther()) {
        st.count = 1;
        st.page = 0;
        tabStops(lists);
        return;
      }
      // One column again (advanced rows carry their meters and tags), a page at a time.
      g.classList.remove('is-cols');
      onePage = false;
    }
    // A narrowed shortlist's rows take one line of facts each (is-tight) and its optional lines
    // step aside before any of them folds into its "Other … (n)" (groupHtml), as they would
    // before any went behind More.
    if (
      !advanced &&
      one &&
      !question &&
      g.querySelector('.rg-navs > .rl > .rt-nav[data-n]') &&
      g.querySelector('.sl-list[data-pg="sl-list"]')
    ) {
      if (!tight) return pageIn(g, true);
      for (const el of g.querySelectorAll(OPTIONAL_LINES)) if (over()) out(el);
      if (!over()) {
        st.count = 1;
        st.page = 0;
        tabStops(lists);
        return;
      }
    }
    if (!advanced && one && !question && foldOther()) {
      st.count = 1;
      st.page = 0;
      tabStops(lists);
      return;
    }
    showPager(true, !onePage, true);
    if (question) allBtn.hidden = true;
    // Only what is laid out counts (advanced-only parts are display: none in simple mode); what
    // is pinned stays on every page: the question, "Keep …" under it, the route pills, the kind
    // tabs and the worded actions ("Not sure? Help me choose").
    // The shortlist's note ("sorted by cost …, not a ranking") and the terms index's note belong
    // to every page of it, and a plan's way to start it (its official link, Run it), its primary
    // rows (data-pin: parts, cost, speed), its warnings and caveats (data-warn: a row that may not
    // hold, a host low on stock) and its heading stay on the first page when they fit.
    // Show more on a plan pages all of it: its primary rows, warnings and way to start it lead
    // its first page rather than take every page's room; its terms line and its ways on (Data
    // sheet, Choose another) stay on every page.
    const planAll = all && g.dataset.slot === 'complete';
    // A question paged a page at a time pages its worded actions (advanced mode's toggles) too.
    const pinActs = one && onePage;
    // If the pinned content itself still overflows, page the whole plan in order,
    // including the actions. Only the pager stays on every page.
    const pinned =
      planPage != null
        ? '.rg-pager'
        : `.rg-head, .rg-head + .rg-acts, .rg-pager, .rg-routes, .rg-tabs, .sl-bands, .terms-line, [data-key="sl-note"], [data-key="kx-n"], .rs-kicker, .rs-kicker + .rs-title${planAll ? ', .rg-acts:not(.rg-figacts)' : ', .rs-start, [data-pin], [data-warn]'}${pinActs ? ', .rg-acts' : ''}`;
    const keep = (el) =>
      !el.matches(`${pinned}, .leaving, [hidden]`) && el.getClientRects().length > 0;
    const OPEN_ACTS = pinActs ? '' : ', .rg-acts:not(.rg-head + .rg-acts)';
    const kids = (el) => [...el.children].filter(keep);
    // Containers of rows open up; the question and its tools stay on every page.
    const OPEN = `[data-pg], .rg-pin, .rs, .sl-list, .sl-out, ul, ol, .kx-pg${OPEN_ACTS}`;
    const units = [];
    const walk = (el) => {
      if (el.matches(OPEN) && kids(el).length) kids(el).forEach(walk);
      else units.push(el);
    };
    kids(g).forEach(walk);
    if (!units.length) return;
    const excess = () => body.scrollHeight - body.clientHeight;
    const budget =
      units.at(-1).getBoundingClientRect().bottom -
      units[0].getBoundingClientRect().top -
      excess() -
      1;
    // fitBody's first paging of a list on a phone: with every row shown it is over its room, and
    // its last row is one of the list's (options or a shortlist's), which pages first. Paged here,
    // it would be short of room (cramped), and listDown would step the figure down and page it
    // again: the strip is stepped down now, and the list paged once, in the room it keeps.
    if (
      thinFirst === true &&
      one &&
      units.length > 1 &&
      excess() > 1 &&
      units.at(-1).closest(`[data-pg-kind="options"], ${SHORTLISTS}`)
    ) {
      thinFirst = 'thin';
      return;
    }
    // A shortlist card taller than the room keeps its name, cost and actions (is-tight); its
    // facts wait in Details. It is never paged in parts.
    if (!tight && units.some((u) => u.matches('.sl') && u.getBoundingClientRect().height > budget))
      return pageIn(g, true);
    if (units.length < 2) return;
    // A unit taller than the room (a long panel) pages by its own parts; a row never does (a
    // label stays with its value; a card's rest is in its Details).
    for (let depth = 0; depth < 4; depth++) {
      let opened = false;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u.getBoundingClientRect().height > budget && !u.matches(ROW) && kids(u).length) {
          units.splice(i, 1, ...kids(u));
          opened = true;
        }
      }
      if (!opened) break;
    }
    // What holds the rows (a list, an item opened into its parts), deepest first: one whose rows
    // are all on other pages goes too, or its gaps and padding would take the page's room (an
    // evidence list of empty items left a blank band and pushed the panel out of the rail).
    const depthOf = (el) => {
      let d = 0;
      for (let e = el; e && e !== g; e = e.parentElement) d++;
      return d;
    };
    const holders = [
      ...new Set(
        units.flatMap((u) => {
          const up = [];
          for (let e = u.parentElement; e && e !== g; e = e.parentElement) up.push(e);
          return up;
        }),
      ),
    ].sort((a, b) => depthOf(b) - depthOf(a));
    // Paging writes `hidden` and reads nothing back: what takes room is read once, with every row
    // shown (one layout). A holder shows while any of its children does: a row of the page, a
    // holder still showing, or anything else that took room with every row shown.
    const unitSet = new Set(units);
    const holderSet = new Set(holders);
    const room0 = new Map();
    const hideRows = (from, to) => {
      units.forEach((u, i) => {
        const hide = i < from || i >= to;
        u.hidden = hide;
        if (hide) u.dataset.pgh = '';
        else delete u.dataset.pgh;
        if (!hide && lazy.size) {
          const lz = u.closest('.pg-lazy');
          if (lz && lazy.delete(lz)) lz.classList.remove('pg-lazy');
        }
      });
      for (const h of holders) {
        const shown = [...h.children].some((c) =>
          unitSet.has(c) || holderSet.has(c) ? !c.hidden : room0.get(c),
        );
        h.hidden = !shown;
        if (shown) delete h.dataset.pgh;
        else h.dataset.pgh = '';
      }
    };
    // Rows as laid out with everything shown: units side by side (a grid) share one.
    for (const h of holders)
      if (h.dataset.pgh != null) {
        h.hidden = false;
        delete h.dataset.pgh;
      }
    for (const u of units) {
      u.hidden = false;
      delete u.dataset.pgh;
    }
    const tops = [];
    const bottoms = [];
    for (const u of units) {
      const r = u.getBoundingClientRect();
      tops.push(r.top);
      bottoms.push(r.bottom);
    }
    for (const h of holders)
      for (const c of h.children)
        if (!unitSet.has(c) && !holderSet.has(c))
          room0.set(c, !c.hidden && c.getClientRects().length > 0);
    const rowStart = [];
    tops.forEach((top, i) => {
      rowStart.push(i > 0 && Math.abs(top - tops[i - 1]) < 2 ? rowStart[i - 1] : i);
    });
    // Rows still drawn without their contents (markLazy) sit from here on: their own tops are
    // where they belong, the rest of their measures are not.
    const firstLazy = lazy.size ? units.findIndex((u) => u.closest('.pg-lazy')) : -1;
    // Each page takes the longest run of whole rows that leaves the rail without overflow,
    // measured; a single row too tall still gets a page of its own. Where the run ends is
    // estimated from the rows as laid out with everything shown, then laid out to confirm: one
    // layout either side of the end instead of a search over every row. Simple mode needs the
    // first page only.
    const fitted = new Set(); // first-page ends known to fit, in the layout they were measured
    const fits = (s, e) => {
      hideRows(s, e);
      const ok = excess() <= 1;
      if (ok && s === 0) fitted.add(e);
      return ok;
    };
    // The rows at the end of the last list, each on a line of its own, with nothing after them in
    // that list (from plainFrom on): hiding the last of them gives back their own room and nothing
    // else (no list empties, no row moves up beside another). Whether a first page that ends among
    // them fits is then known to the pixel from the layout with every row shown (allRoom: the
    // rows' height the room holds), with no layout to confirm it, PLAIN_SLACK_PX either side.
    let plainFrom = units.length;
    if (firstLazy < 0) {
      let i = units.length - 1;
      const list = units[i].parentElement;
      for (let c = list.lastElementChild; c && i >= 0; c = c.previousElementSibling) {
        if (c === units[i]) {
          if (rowStart[i] !== i) break;
          plainFrom = i;
          i -= 1;
        } else if (!c.hidden && !c.classList.contains('leaving') && c.getClientRects().length)
          break;
      }
    }
    const allRoom = bottoms.at(-1) - tops[0] - excess();
    const plainFits = (e) =>
      e - 1 >= plainFrom && bottoms[e - 1] - tops[0] <= allRoom - PLAIN_SLACK_PX;
    const plainOver = (e) =>
      e >= plainFrom && e < units.length && bottoms[e] - tops[0] > allRoom + PLAIN_SLACK_PX;
    const trust = (e) => {
      hideRows(0, e);
      fitted.add(e);
      return true;
    };
    const starts = [0];
    for (let s = 0; s < units.length && !(onePage && starts.length > 1);) {
      let lo = s + 1;
      let reach = bottoms[s];
      while (lo < units.length && Math.max(reach, bottoms[lo]) - tops[s] <= budget + 1)
        reach = Math.max(reach, bottoms[lo++]);
      if (lo === s + 1 || (s === 0 && plainFits(lo) ? trust(lo) : fits(s, lo))) {
        while (lo < units.length && !(s === 0 && plainOver(lo)) && fits(s, lo + 1)) lo += 1;
      } else {
        do lo -= 1;
        while (lo > s + 1 && !fits(s, lo));
      }
      let end = lo;
      if (end < units.length && rowStart[end] !== end && rowStart[end] > s) end = rowStart[end];
      if (end < units.length) starts.push(end);
      s = end;
    }
    let room = starts[1] ?? units.length;
    // The first page reaches rows whose measures were not taken: page again with every row drawn.
    if (firstLazy >= 0 && room > firstLazy) {
      clearLazy();
      return pageIn(g, tight);
    }
    // Simple mode: shortlist rows that do not all fit take one line of facts each (is-tight,
    // rail.css) before any goes behind Show all.
    if (one && !tight && room < units.length && units.slice(room).some((u) => u.matches('.sl')))
      return pageIn(g, true);
    // Simple mode's one page: a second row comes before the optional lines (the terms line, the
    // shortlist's note), which step aside for it; one layout confirms it. True when it fits.
    const secondRow = () => {
      const opt = [...g.querySelectorAll(OPTIONAL_LINES)].filter((el) => !el.hidden);
      if (!opt.length) return false;
      opt.forEach(out);
      hideRows(0, 2);
      // Measured with the optional lines out, and they stay out.
      if (!over()) return true;
      for (const el of opt) {
        el.hidden = false;
        delete el.dataset.pgh;
      }
      return false;
    };
    if (one && room === 1 && units.length > 1 && secondRow()) {
      room = 2;
      fitted.add(2);
    }
    // The suggestion and the current pick belong on the first page: past it, they move first
    // (tiles()) and the rail draws again.
    const leadPast = (end) => {
      for (const l of all ? [] : lists) {
        const own = rowsOf(l);
        const first = own.filter((el) => {
          const i = units.indexOf(el);
          return i >= 0 && i < end;
        }).length;
        if (l.dataset.pgKind === 'options') {
          const lead = own.findLastIndex(
            (it) => it.querySelector('.mk-sugg') || it.querySelector('.is-current'),
          );
          if (lead >= first && firstPage.get(l.dataset.pg) !== first) promote = true;
        }
        firstPage.set(l.dataset.pg, first);
      }
    };
    leadPast(room);
    // A kind one row short of whole: every row instead of Show all, when they fit without it.
    const undrawn = lists.some((l) => restOf(l) > 0);
    if (kindTop && room === units.length - 1 && !undrawn) {
      pager.hidden = true;
      if (fits(0, units.length)) room = units.length;
      else pager.hidden = false;
    }
    // The first page reaches past the rows drawn (drawRows): draw them all and fit again.
    if (onePage && undrawn && room >= units.length) {
      drawAll.add(key);
      promote = true;
    }
    if (onePage) {
      st.count = 1;
      st.page = 0;
      // Nothing is ever cut: what still overflows (the pinned parts and a row taller than the
      // room) goes behind Show all, the last row first down to one, then the optional pinned
      // lines, then that row: a page keeps a row while a line that can step aside takes its room.
      const cut = (end) => {
        while (end > 1 && over()) hideRows(0, --end);
        for (const el of g.querySelectorAll(OPTIONAL_LINES)) if (over()) out(el);
        while (end > 0 && over()) hideRows(0, --end);
      };
      hideRows(0, room);
      // An end measured to fit still fits: the same rows as then, and nothing shown since.
      if (!fitted.has(room) && over()) cut(room);
      tabStops(lists);
      if (one && !tight)
        retrim = (el) => {
          retrim = null;
          if (el !== g || !g.isConnected) return false;
          // As paging again would: the longest run of whole rows that fits, then what still
          // overflows.
          let end = units.findIndex((u) => u.hidden);
          if (end < 0) end = units.length;
          const from = end;
          while (end > 1 && over()) hideRows(0, --end);
          if (end < units.length && rowStart[end] !== end && rowStart[end] > 0) {
            end = rowStart[end];
            hideRows(0, end);
          }
          // Paging again decides when no row is left or shortlist rows went (they take the tight
          // layout first).
          if (end === 0 || units.slice(end, from).some((u) => u.matches('.sl'))) return false;
          // One row left: the optional lines step aside for a second, as paging again has them.
          let whole = false;
          if (end === 1 && units.length > 1) {
            whole = secondRow();
            if (whole) end = 2;
            else hideRows(0, 1);
          }
          leadPast(end);
          if (!whole && over()) cut(end);
          tabStops(lists);
          return true;
        };
      return;
    }
    // A last page of optional lines only (the terms line) is no page: they step aside.
    if (starts.length > 1 && units.slice(starts.at(-1)).every((u) => u.matches(OPTIONAL_LINES))) {
      for (const u of units.splice(starts.pop())) out(u);
      if (starts.length === 1) showPager(true, false);
    }
    // Until the pages are turned by hand, the page with the current pick (or the one heard).
    if (st.auto) {
      const cur = units.findIndex(
        (u) => u.matches('.is-current') || u.querySelector('.is-current'),
      );
      const at = cur >= 0 ? cur : units.findIndex((u) => u.querySelector('.is-hint'));
      st.page = at >= 0 ? starts.findLastIndex((s) => s <= at) : 0;
    }
    // Show all's shortlist draws its rows a page ahead (shortlistList): the page with the last row
    // drawn, and what follows it, is not shown; a page next to it draws further, and the rows not
    // drawn count as pages of the size those before it hold.
    let count = starts.length;
    const undrawnLists = all ? lists.filter((l) => restOf(l)) : [];
    if (undrawnLists.length) {
      const rest = undrawnLists.reduce((n, l) => n + restOf(l), 0);
      const end = units.findLastIndex((u) => undrawnLists.some((l) => l.contains(u)));
      const last = starts.findLastIndex((s) => s <= end);
      if (last)
        pageHeld.set(
          key,
          Math.max(
            pageHeld.get(key) ?? 0,
            ...starts.slice(1, last + 1).map((s, i) => s - starts[i]),
          ),
        );
      if (st.page + 1 >= last) {
        const drawn = undrawnLists.reduce((n, l) => n + rowsOf(l).length, 0);
        // A page past those drawn (the pager wrapped to the last) draws up to it and one more.
        drawTo.set(key, drawn + Math.max(2, st.page + 3 - last) * pageRows());
        promote = true;
      }
      // The rows from the last page on count by the rows a page held; what follows them (listed
      // apart, left out) by its measured height against a page's.
      const per = last ? starts[last] / last : end + 1;
      const pageH = last ? (tops[starts[last]] - tops[0]) / last : bottoms[end] - tops[0];
      const after = end + 1 < units.length ? (bottoms.at(-1) - tops[end + 1]) / pageH : 0;
      count = last + Math.ceil((end + 1 - starts[last] + rest) / per + after);
    }
    st.count = count;
    st.page = Math.max(0, Math.min(count - 1, st.page));
    // A page past those drawn shows the last drawn until the rail draws again (promote, at once).
    const at = Math.min(st.page, starts.length - 1);
    hideRows(starts[at], starts[at + 1] ?? units.length);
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
  /**
   * Rebuild the rail from `build()`, which fills the details and data-sheet maps afresh. `again`
   * (fit's promote): a drawing the same as the last one leaves the rail as it was fitted, and
   * paint says so (false).
   */
  function paint(build, again = false) {
    advanced = document.documentElement.dataset.mode === 'advanced';
    details = new Map();
    srcs = new Map();
    sheets = new Map();
    tipCache.clear();
    const html = build();
    if (again && html === paintedHtml) return false;
    paintedHtml = html;
    entered = [];
    leaving = 0;
    refocus = false;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const next = document.createElement('div');
    next.append(tpl.content);
    // One option name under two questions ("Data in the EU" as a must and as a nice-to-have):
    // each button's description also says which question it answers (its name stays its text).
    const byName = new Map();
    for (const b of next.querySelectorAll('button[aria-label], button[data-desc]')) {
      const k = b.getAttribute('aria-label') ?? b.textContent.trim();
      byName.set(k, [...(byName.get(k) ?? []), b]);
    }
    for (const same of byName.values()) {
      if (same.length < 2) continue;
      const qs = same.map((b) => b.closest('section')?.querySelector('.rg-q')?.textContent ?? '');
      if (new Set(qs).size < 2) continue;
      same.forEach((b, i) => {
        if (!qs[i]) return;
        const own = b.dataset.desc && next.querySelector(`#${CSS.escape(b.dataset.desc)}`);
        if (own) own.textContent = `${own.textContent} (${qs[i]})`;
        else b.setAttribute('aria-description', qs[i]);
      });
    }
    // Simple mode: the panels already behind the one in front stay as they are until after the
    // frame (patchBehind). The one in front is fitBody's: `lead`'s, else the first.
    behind.clear();
    if (!advanced && !overview) {
      const groups = [...next.children].filter((g) => g.classList.contains('rg'));
      const front = groups.find((g) => g.dataset.key === lead) ?? groups[0];
      const was = new Map(
        [...body.children]
          .filter((g) => g.hidden && g.dataset.key && !g.classList.contains('leaving'))
          .map((g) => [g.dataset.key, g]),
      );
      holdKeys = new Set(
        groups.filter((g) => g !== front && was.has(g.dataset.key)).map((g) => g.dataset.key),
      );
    }
    try {
      patchChildren(body, next);
    } finally {
      holdKeys = null;
    }
    markLazy();
    drawnIn([...body.children].filter((g) => !behind.has(g.dataset.key)));
    if (sheets.size) loadSheet().catch(() => {});
    if (behind.size && !behindTask) {
      behindTask = true;
      requestAnimationFrame(() => inBackground(patchBehind));
    }

    // New content: the question and its tools show at once; only the options (rows, tiles, notes)
    // fade in, all together, as the old ones go (rail.css: the whole change within 200 ms).
    // Containers never fade, or their heading would wait with them; a summary's kicker and title
    // (the plan's "Your plan" and its name) are its heading.
    if (entered.length && !reduceMotion.matches) {
      const late = leaving ? LEAVE_MS - 30 : 0;
      const leaves = entered
        .flatMap((el) =>
          el.matches('.rs')
            ? [...el.children].filter((c) => !c.matches('.rs-kicker, .rs-title'))
            : [el],
        )
        .filter(
          (el) =>
            !el.matches(
              '.rg, .rg-head, .rg-ql, .rg-q, .rg-tools, .rg-tools *, h2, h3, [data-key^="sep"]',
            ) && !el.querySelector('[data-key]'),
        );
      for (const el of leaves) el.classList.add('enter');
      // The frame that ends the click draws the rows at their start (opacity 0: nothing to
      // paint); the fade starts in the next one, as long after the first as it was due to.
      requestAnimationFrame((t1) =>
        requestAnimationFrame((t2) => {
          const d0 = Math.max(0, late - (t2 - t1));
          for (const el of leaves) {
            el.style.setProperty('--d0', `${d0}ms`);
            el.classList.remove('enter');
          }
        }),
      );
    }
    return true;
  }
  /** What a drawing needs once patched in: the tiles' tab stop, the fields' values, the keys. */
  function drawnIn(roots) {
    for (const root of roots) {
      for (const list of root.querySelectorAll('.rg-tiles')) rove(list);
      // Fields show the build's values unless someone is typing in them.
      for (const el of root.querySelectorAll('[data-set]')) {
        if (el.dataset.dirty && el === document.activeElement) continue;
        const want =
          el.tagName === 'SELECT'
            ? (el.querySelector('option[selected]')?.value ?? el.value)
            : el.getAttribute('value');
        if (el.value !== want) el.value = want;
      }
      for (const t of root.querySelectorAll('.rt:not([aria-describedby])'))
        describe(t, t.dataset.detail ? keysHint.id : keysOnly.id);
    }
  }
  /** The panels behind, patched to their drawing (paint held them); fitted again if a title moved. */
  function patchBehind() {
    behindTask = false;
    if (!behind.size) return;
    const held = [...body.children].filter((g) => behind.has(g.dataset.key));
    const titles = held.map(titleOf);
    const saved = entered;
    entered = [];
    for (const a of held) {
      patchChildren(a, behind.get(a.dataset.key));
      a.hidden = true;
    }
    entered = saved;
    behind.clear();
    drawnIn(held);
    prunePages();
    if (held.some((g, i) => titleOf(g) !== titles[i])) fit();
  }
  /** A list that left the screen starts again at the page with its current pick. */
  function prunePages() {
    // A panel held behind (paint) counts by its new drawing.
    const live = new Set();
    for (const root of [body, ...behind.values()]) {
      if (root !== body) live.add(root.dataset.key);
      for (const l of root.querySelectorAll('[data-pg]')) live.add(l.dataset.pg);
      for (const g of root.querySelectorAll('.rg')) live.add(g.dataset.key);
    }
    for (const k of pages.keys()) if (!live.has(k)) pages.delete(k);
    for (const k of allOpen.keys()) if (!live.has(k)) allOpen.delete(k);
    for (const k of drawAll) if (!live.has(k)) drawAll.delete(k);
  }

  /** `again`: drawn again once fitted (fit: promote); nothing to do when the drawing is the same. */
  function render(again = false) {
    if (!overview && !lastVm) return;
    const vm = lastVm;
    if (!paint(overview ? overviewHtml : () => railHtml(vm), again)) return;
    prunePages();
    // The figure steps down for a result in front before anything is measured, and the page
    // measures the rail's room in the layout that measures the step chips: one layout, then the
    // writes; fit() then lays the rail out once more. The panels behind the one in front are
    // hidden first, as fitBody hides them: that layout is the front panel's alone, not every
    // panel's (a hidden shortlist's hundred cards), and advanced mode's fitBody shows those that
    // fit.
    const groups = [...body.children].filter(
      (g) => g.classList.contains('rg') && !g.classList.contains('leaving'),
    );
    const front = groups.find((g) => g.dataset.key === lead) ?? groups[0];
    for (const g of groups) if (g !== front) g.hidden = true;
    stepDown(front);
    if (firstDue()) fitFirst();
    else if (firstFit !== 'waiting') measureFit();
    // Focus that sat in a tile that left goes to the new question: its heading when the step in
    // front is a new one (a screen reader reads the question, and Tab reaches its kind tabs
    // before its options; the plan's own heading when the plan came, S-5), else its options (its
    // roving tile), never a rail-wide tool above them:
    // once the frame that draws them is done, so moving it reads no layout of its own (the new
    // rail's is done by then). Focus put somewhere else meanwhile stays. An open details popover
    // follows its row.
    // The Explain panel opened with focus lost (a term's "More about …": its popover closed):
    // focus goes to the panel's heading (S2, WCAG 2.4.3).
    const lost = () => !document.activeElement || document.activeElement === document.body;
    if (kxTurn === 'open' && lost()) refocus = true;
    // Closed: back to the term it was opened from, where it still shows.
    const back = kxTurn === 'close' ? kxFrom : null;
    if (kxTurn === 'close') kxFrom = null;
    if (back && lost()) refocus = true;
    kxTurn = null;
    if (refocus) {
      refocus = false;
      const toHead = stepMoved;
      refocusTask ??= requestAnimationFrame(() =>
        setTimeout(() => {
          refocusTask = null;
          const at = document.activeElement;
          if (at && at !== document.body && !at.closest('.leaving, [inert]')) return;
          const term = back && termOf(back);
          if (term) return void term.focus({ preventScroll: true });
          const staying = (el) => !el.closest('.leaving, [hidden]');
          const head = toHead
            ? [
                ...body.querySelectorAll('.rg .rg-head .rg-q, .rg[data-slot="complete"] .rs-title'),
              ].find(staying)
            : null;
          if (head) head.tabIndex = -1;
          const first =
            head ??
            [...body.querySelectorAll('.rt[tabindex="0"]')].find(staying) ??
            [...body.querySelectorAll('.rg .ra')].find(staying);
          first?.focus({ preventScroll: true });
        }),
      );
    }
    stepMoved = false;
    if (pop.dataset.for && (!details.has(pop.dataset.for) || !anchor?.isConnected)) hide();
    else if (pop.dataset.for) show(pop.dataset.for, anchor, pinned);
  }
  let lastFront = null;
  // The step in front changed since the last draw: focus moving off a pick goes to its heading.
  let stepMoved = false;
  // The Explain panel's turn this draw ('open', 'close' or null), and the term whose "More about"
  // opened it ({ el, id }: explainFrom), for focus to go back to on Close (S2).
  let kxTurn = null;
  let kxFrom = null;
  /** The term to go back to: the one that opened the panel, else one for the same concept. */
  const termOf = ({ el, id }) => {
    const shown = (t) => t?.isConnected && t.getClientRects().length && !t.closest('[inert]');
    if (shown(el)) return el;
    return [...document.querySelectorAll(`.term[data-term="${CSS.escape(id)}"]`)].find(shown);
  };
  /** The term whose "More about …" is opening the Explain panel (terms.js onMore). */
  function explainFrom(term) {
    kxFrom = term?.dataset?.term ? { el: term, id: term.dataset.term } : null;
  }
  function update(vm) {
    // A new question in front brings the rail's first panel back to the front.
    const front = `${vm.displayed?.[0] ?? ''}|${vm.explain ? 'kx' : ''}|${vm.sections[0]?.key ?? ''}`;
    if (front !== lastFront) {
      lead = null;
      foldAway();
      stepMoved = lastFront != null;
    }
    kxTurn =
      vm.explain && !lastVm?.explain ? 'open' : !vm.explain && lastVm?.explain ? 'close' : null;
    // The last pick made, or a shared link that opens with every step decided: the plan comes to
    // the front ("Your plan"), not a "Next:" link to it.
    if (hasPlan(vm) && !hasPlan(lastVm)) lead = 'g-complete';
    lastFront = front;
    lastVm = vm;
    // Nothing decided any more (start over): there is no build to look at.
    if (overview && !vm.left.length) leaveOverview({ notify: true });
    else render();
  }

  /**
   * Phones: the steps only the figure's bays offered (bench.actions: add another GPU, what it is
   * for), shown by the complete build's data sheet. The rail draws again when they change and
   * the plan is on screen.
   */
  function figureActions(list) {
    const key = list.map((a) => `${a.action}|${a.label}`).join('\n');
    if (key === figKey) return;
    figKey = key;
    figActs = list;
    // Only the plan shows them (groupHtml).
    if (!lastVm || overview || !hasPlan(lastVm)) return;
    render();
  }

  /**
   * A screen the next click may bring (app.js speculation), laid out out of sight ahead of it: the
   * first layout of text the browser has not laid out yet (its fonts' glyphs and runs) is most of
   * a click that brings a new kind of screen (the plan). The copy sits beside the rail, as wide
   * and in its fonts, hidden and contained, and is dropped once laid out. Building it leaves the
   * rail as it was (the maps a draw fills, the lists opened). `step(deadline)` does the next part
   * of the work, a slice at a time (the markup; its parse; the copy put beside the rail; the
   * fonts its text is set in that no text on the page was set in yet, found a few at a time and
   * each laid out alone; then rows a few at a time, the panel in front first); false once all of
   * it is laid out and the copy is gone. The caller may stop between any two slices (drop).
   * `fontsOnly`: its fonts, not its rows.
   */
  function warm(vm, { fontsOnly = false } = {}) {
    let stage = 'draw'; // draw | parse | attach | lay
    let html = null;
    let tpl = null;
    let host = null;
    let parts = null;
    let fonts = null;
    function draw() {
      const kept = [details, srcs, sheets];
      const tips = [...tipCache];
      const open = [...allOpen].map(([k, v]) => [k, { ...v }]);
      details = new Map();
      srcs = new Map();
      sheets = new Map();
      try {
        html = railHtml(vm);
      } finally {
        [details, srcs, sheets] = kept;
        tipCache.clear();
        for (const [k, v] of tips) tipCache.set(k, v);
        allOpen.clear();
        for (const [k, v] of open) allOpen.set(k, v);
      }
    }
    function parse() {
      tpl = document.createElement('template');
      tpl.innerHTML = html;
      html = null;
      // Not a second rail for the page's own lookups (an id, an option by its action, a name):
      // nothing in it to reach, click or read out.
      for (const el of tpl.content.querySelectorAll('[id], [data-action], [aria-label]'))
        for (const a of ['id', 'data-action', 'aria-label']) el.removeAttribute(a);
      const groups = [...tpl.content.children];
      const front = (hasPlan(vm) && groups.find((g) => g.dataset.slot === 'complete')) || groups[0];
      // Rows (as pageIn opens a panel into them) start hidden and show a few per slice.
      const OPEN = '[data-pg], .rg-pin, .rs, .sl-list, .sl-out, ul, ol, .kx-pg, .rg-acts';
      parts = [];
      const walk = (el) => {
        if (el.matches(OPEN) && el.children.length) [...el.children].forEach(walk);
        else parts.push(el);
      };
      for (const g of front ? [front, ...groups.filter((x) => x !== front)] : [])
        [...g.children].forEach(walk);
      for (const el of parts) el.hidden = true;
    }
    function attach() {
      host = document.createElement('div');
      host.className = 'rail';
      host.inert = true;
      host.setAttribute('aria-hidden', 'true');
      host.style.cssText = `position:absolute;top:0;left:0;width:${root.clientWidth}px;height:${root.clientHeight}px;visibility:hidden;contain:strict;pointer-events:none`;
      const inner = document.createElement('div');
      inner.className = 'rail-body';
      inner.append(tpl.content);
      tpl = null;
      host.append(inner);
      root.after(host);
    }
    const drop = () => {
      host?.remove();
      host = null;
      html = tpl = null;
      parts = [];
    };
    const next = { draw: 'parse', parse: 'attach', attach: 'lay' };
    return {
      drop,
      step(deadline) {
        if (overview || !root.isConnected) return (drop(), false);
        if (stage !== 'lay') {
          ({ draw, parse, attach })[stage]();
          stage = next[stage];
          return true;
        }
        const end = performance.now() + Math.min(WARM_SLICE_MS, deadline?.timeRemaining() ?? 0);
        fonts ??= fontsOf(host);
        if (!fonts.scan(end)) return true;
        while (fonts.list.length) {
          setFont(fonts.list.shift());
          if (performance.now() >= end) return true;
        }
        if (fontsOnly) return (drop(), false);
        while (parts.length) {
          const el = parts.shift();
          el.hidden = false;
          // Laid out now, in this slice, not in the next frame's rendering.
          el.getBoundingClientRect();
          if (performance.now() >= end) break;
        }
        if (parts.length) return true;
        drop();
        return false;
      },
    };
  }

  // ---------- fonts: each one the page sets text in, laid out once before a click needs it ----------
  // A font (family, weight, style, size) no text on the page was set in yet loads its face and
  // builds its shaper in the layout that first needs it: 5 to 40 ms each on a phone, and a new
  // kind of screen brings several (a route's first question). warm() finds those of a screen to
  // come (their computed styles: no layout) and lays each out alone, with the text it will set,
  // in a slice of its own, so no click and no single task carries them all.
  const FONT_PROPS = [
    'fontStyle',
    'fontVariantCaps',
    'fontWeight',
    'fontStretch',
    'fontSize',
    'fontFamily',
  ];
  const fontsSet = new Set(); // the fonts laid out so far, by key
  let fontHost = null;
  /**
   * The fonts a copy's text is set in that are not set yet, found a slice at a time: `scan(end)`
   * reads the computed styles of its text until `end` (true once it has read all of it); `list`
   * holds what it found, [{ key, style, text }].
   */
  function fontsOf(copy) {
    const found = new Set();
    const list = [];
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    return {
      list,
      scan(end) {
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
          const text = t.data.trim();
          if (!text) continue;
          const cs = getComputedStyle(t.parentElement);
          const style = Object.fromEntries(FONT_PROPS.map((p) => [p, cs[p]]));
          const key = FONT_PROPS.map((p) => style[p]).join('|');
          if (!fontsSet.has(key) && !found.has(key)) {
            found.add(key);
            style.textTransform = cs.textTransform;
            list.push({ key, style, text: text.slice(0, 80) });
          }
          if (performance.now() >= end) return false;
        }
        return true;
      },
    };
  }
  function setFont({ key, style, text }) {
    if (fontsSet.has(key)) return;
    if (!fontHost) {
      fontHost = document.createElement('div');
      fontHost.setAttribute('aria-hidden', 'true');
      fontHost.style.cssText =
        'position:absolute;top:0;left:0;width:0;height:0;overflow:hidden;visibility:hidden;contain:strict;pointer-events:none';
      root.after(fontHost);
    }
    const span = document.createElement('span');
    Object.assign(span.style, style);
    span.textContent = text;
    fontHost.replaceChildren(span);
    span.getBoundingClientRect();
    // Its face and shaper stay in the browser's font cache; the span has done its work.
    span.remove();
    fontsSet.add(key);
  }

  return { update, showOverview, page, fit, figureActions, warm, shownActions, explainFrom };
}
