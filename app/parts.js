// Board-partner card facts for a catalog GPU (length, slot width, power connectors, TDP, memory)
// and the CPU and motherboard of its host, from BuildCores OpenDB (parts.buildcores.json).
// Non-commercial data under CC BY-NC-SA 4.0 (LICENSE-buildcores.md), always labelled so, with its
// source and licence. Optional: when the file is missing, or NC_ALLOWED in rights.js is false,
// every function here returns null or [] and the app works as before. Pure apart from the load.
import catalog from './catalog.json' with { type: 'json' };
import { NC_ALLOWED } from './rights.js';

/** The dataset, or null when it is switched off or absent. */
export const PARTS = NC_ALLOWED
  ? await import('./parts.buildcores.json', { with: { type: 'json' } }).then(
      (m) => m.default,
      () => null,
    )
  : null;

const CONNECTOR = { pcie6: '6-pin', pcie8: '8-pin', v12hpwr: '12VHPWR', v12x6: '12V-2x6' };
/** OpenDB's power_connectors keys, by our names. */
const OPENDB_CONNECTOR = {
  pcie6: 'pcie_6_pin',
  pcie8: 'pcie_8_pin',
  v12hpwr: 'pcie_12VHPWR',
  v12x6: 'pcie_12V_2x6',
};

// ---------- reading OpenDB (parts-import.mjs): unknown is never 0 ----------
/** A measure: a positive finite number, else unknown (OpenDB writes 0 for "not entered"). */
export const measure = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
/**
 * A card's power connector counts. A count is "Number of … connectors" (OpenDB schema), so a 0 is
 * kept, but only when the card lists at least one connector: all zeros, or none listed, is
 * unknown (null). A count that is not a whole number makes the set unknown.
 */
export function connectorsOf(p) {
  if (!p) return null;
  const c = {};
  for (const [k, key] of Object.entries(OPENDB_CONNECTOR)) {
    const v = p[key];
    if (v != null && !(Number.isInteger(v) && v >= 0)) return null;
    c[k] = v ?? null;
  }
  return Object.values(c).some((n) => n > 0) ? c : null;
}

// ---------- summaries for the data sheet and the hardware popover ----------
/** The share of cards the "typical" range covers: the middle 80% once there are 10 cards. */
const TYPICAL_FROM = 10;
const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
/** Nearest-rank percentile of sorted numbers. */
const pct = (sorted, p) => sorted[Math.round(p * (sorted.length - 1))];
/** The spread of one field over the cards: the typical (middle 80%) and the full range. */
function spread(cards, key) {
  const v = cards
    .map((c) => c[key])
    .filter((x) => x != null)
    .sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length >= TYPICAL_FROM;
  return {
    n: v.length,
    min: mid ? pct(v, 0.1) : v[0],
    max: mid ? pct(v, 0.9) : v.at(-1),
    lowest: v[0],
    highest: v.at(-1),
    middle: mid,
  };
}
/**
 * The usual values of one field among the cards that state it: the most common, plus any other
 * held by at least a quarter of them ("2× 8-pin or 3× 8-pin" on the RX 9070 XT), with counts.
 */
function common(cards, keyOf) {
  const counts = new Map();
  for (const c of cards) {
    const k = keyOf(c);
    if (k != null) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  if (!counts.size) return null;
  const of = [...counts.values()].reduce((a, b) => a + b, 0);
  const top = [...counts]
    .sort((a, b) => b[1] - a[1])
    .filter(([, n], i) => i === 0 || n / of >= 0.25)
    .map(([value, n]) => ({ value, n }));
  return { value: top.map((t) => t.value).join(' or '), top, of };
}
/** A card's connector set in words ("1× 12V-2x6"); null when its connectors are unknown. */
export function connectorText(power) {
  if (!power) return null;
  const parts = Object.entries(CONNECTOR)
    .filter(([k]) => power[k] > 0)
    .map(([k, name]) => `${power[k]}× ${name}`);
  return parts.length ? parts.join(' + ') : null;
}
const range = (s, unit, d = 0) =>
  s
    ? `${round(s.min, d) === round(s.max, d) ? round(s.min, d) : `${round(s.min, d)}–${round(s.max, d)}`}${unit}`
    : null;

const source = () => ({
  name: PARTS.source.name,
  url: PARTS.source.url,
  commit: PARTS.source.commit,
  licence: 'CC BY-NC-SA 4.0',
  licenceUrl: PARTS.licenceUrl,
  credit: PARTS.credit,
  checked: PARTS.checked,
  rights: PARTS.rights,
});

/**
 * The board-partner cards of a catalog GPU (desktop5090), summarised: typical length, slot width,
 * TDP (middle 80% from 10 cards on, with the full range), the most common power connectors and
 * memory, the card count and the source. Null when there are none or the data is off.
 */
export function cardsFor(hwId) {
  if (!PARTS) return null;
  const cards = PARTS.gpus.filter((g) => g.hw === hwId);
  if (!cards.length) return null;
  return {
    hw: hwId,
    chip: cards[0].chip,
    cards: cards.length,
    lengthMm: spread(cards, 'lengthMm'),
    slotWidth: spread(cards, 'slotWidth'),
    tdpW: spread(cards, 'tdpW'),
    power: common(cards, (c) => connectorText(c.power)),
    memoryType: common(cards, (c) => c.memoryType),
    busBits: common(cards, (c) => c.busBits),
    ...source(),
  };
}

/** The summary in one line: "280–359 mm, 2.5–4 slots, 1× 12V-2x6, 575 W (GDDR7, 512-bit)". */
export function cardsText(s) {
  if (!s) return null;
  const memory = [s.memoryType?.value, s.busBits ? `${s.busBits.value}-bit` : null].filter(Boolean);
  return [
    range(s.lengthMm, ' mm'),
    range(s.slotWidth, ' slots', 1),
    s.power?.value,
    range(s.tdpW, ' W'),
  ]
    .filter(Boolean)
    .join(', ')
    .concat(memory.length ? ` (${memory.join(', ')})` : '');
}

/** What the summary rests on, in words: card count, the full range, the connector share. */
export function cardsBasis(s) {
  if (!s) return null;
  const l = s.lengthMm;
  return [
    `${s.cards} board-partner ${s.cards === 1 ? 'card' : 'cards'}`,
    l?.middle
      ? `middle 80% shown; all ${round(l.lowest)}–${round(l.highest)} mm`
      : s.cards > 1
        ? 'full range'
        : null,
    s.power && s.power.top[0].n < s.power.of
      ? `${s.power.top.map((t) => `${t.value} on ${t.n}`).join(', ')} of ${s.power.of}`
      : null,
  ]
    .filter(Boolean)
    .join('; ');
}

/** The catalog host of a hardware id and its BuildCores CPU and motherboard, or null. */
export function hostParts(hwId) {
  if (!PARTS) return null;
  const host = catalog.hardware.find((h) => h.id === hwId)?.host;
  if (!host) return null;
  const cpu = PARTS.cpus.find((c) => c.host === host) ?? null;
  const board = PARTS.motherboards.find((b) => b.host === host) ?? null;
  return cpu || board ? { host, cpu, board, ...source() } : null;
}

function hostText(p) {
  const cpu = p.cpu
    ? `${p.cpu.name} (${[
        p.cpu.socket,
        p.cpu.memoryChannels ? `${p.cpu.memoryChannels} memory channels` : null,
        p.cpu.maxMemoryGb
          ? `up to ${p.cpu.maxMemoryGb} GB ${p.cpu.memoryTypes?.join('/') ?? ''}`.trim()
          : null,
      ]
        .filter(Boolean)
        .join(', ')})`
    : null;
  const board = p.board
    ? `${p.board.name} (${[
        p.board.memorySlots ? `${p.board.memorySlots} DIMM slots` : null,
        ...p.board.pcieSlots.map((s) => `${s.count}× PCIe ${s.gen} x${s.lanes}`),
      ]
        .filter(Boolean)
        .join(', ')})`
    : null;
  return [cpu, board].filter(Boolean).join('; ');
}

/**
 * "Label: value" lines for the hardware details popover: the typical cards, the host parts, and
 * the source with its licence, labelled non-commercial data. [] when there is nothing to add.
 */
export function partsLines(hwId) {
  const s = cardsFor(hwId);
  const h = hostParts(hwId);
  if (!s && !h) return [];
  const src = s ?? h;
  return [
    s ? `Typical cards: ${cardsText(s)}` : null,
    h ? `Host parts: ${hostText(h)}` : null,
    `Parts data: ${src.name}, ${[s ? cardsBasis(s) : null, `commit ${src.commit.slice(0, 7)}`].filter(Boolean).join('; ')}; ${src.licence}, non-commercial data`,
  ].filter(Boolean);
}
