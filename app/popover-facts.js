// The facts in an option's details popover (rail.js, the "i" beside a machine, model or version).
// Simple mode shows the few that decide a pick: memory, speed (est.), price with its source, and
// whether it fits. Advanced adds the full sheet: every catalog fact, the BuildCores parts rows,
// the Epoch-filled figures and the model's quality scores with their sources. Advanced lines
// carry `tone: 'adv'` (rendered as .t-adv, hidden in simple mode by gauges.css).
import { fmtGb, fmtTps } from './gauge.js';
import { SLOT } from './domain.js';
import { partsLines } from './parts.js';
import { qualityLines } from './quality.js';

const FIT_WORDS = {
  gpu: '✓ fits on the GPU',
  unified: '✓ fits in memory',
  offload: '! tight: part in system RAM',
  none: "✕ doesn't fit",
  unknown: '? unknown',
  depends_ram: '? depends on your RAM',
};
const hostOf = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return null;
  }
};
const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}`;

/** A list price with what it covers and where it comes from, or "not public". */
export function priceText(price) {
  if (!price?.usd) return 'not public';
  const from = [hostOf(price.source), price.date].filter(Boolean).join(', ');
  const scope = price.scope === 'gpu' ? ', graphics card only' : '';
  return `${usd(price.usd)}${scope}${from ? ` (${from})` : ' (no source)'}`;
}

/**
 * The 3–4 facts that decide a pick, from the option's own fields (the rail's `optionItem`):
 * "Label: value" lines, estimates marked est., unknown said as unknown. [] when the step has
 * none of them (its full facts are shown instead).
 */
export function essentialLines(slotId, item) {
  if (!item) return [];
  const speed = (tps) => (tps != null ? `~${fmtTps(tps)} tok/s (est.)` : 'unknown');
  if (slotId === 'hw') {
    const lines = [`Memory: ${item.sub ?? 'unknown'}`];
    if ('modelFit' in item) {
      lines.push(`Speed: ${item.modelFits ? speed(item.modelTps) : 'unknown'}`);
      lines.push(`Fit: ${FIT_WORDS[item.modelFit] ?? 'unknown'}`);
    }
    lines.push(`Price: ${priceText(item.price)}`);
    return lines;
  }
  if (slotId === 'recipe') {
    const fit = item.shownFit ?? item.fit;
    return [
      `Memory: ${item.gb != null ? `${fmtGb(item.gb)} GB file` : 'unknown'}${item.totalGb != null ? `, ${fmtGb(item.totalGb)} GB with its cache (est.)` : ''}`,
      `Speed: ${item.fits || item.fitBasis === 'measured' ? speed(item.tps) : 'unknown'}`,
      `Fit: ${FIT_WORDS[fit] ?? 'unknown'}`,
    ];
  }
  if (slotId === 'model') {
    const lines = [
      `Memory: ${item.smallestGb != null ? `from ${fmtGb(item.smallestGb)} GB (smallest version)` : 'unknown'}`,
    ];
    if (item.fit) lines.push(`Fit: ${FIT_WORDS[item.fit] ?? 'unknown'}`);
    return lines;
  }
  return [];
}

/**
 * Every line of the popover for `tip` ("slot:value"): the essentials first, then the full sheet
 * marked advanced. `itemOf(slotId, value)` is the option's own record. null when the step has no
 * facts.
 */
export function popoverLines(tip, c, itemOf) {
  const [slotId, value] = tip.split(':');
  const slot = SLOT(slotId);
  if (!slot?.facts) return null;
  const facts = slot.facts(c, value).map(([k, v], i) => (i === 0 ? v : `${k}: ${v}`));
  const more = slotId === 'model' ? qualityLines(value) : slotId === 'hw' ? partsLines(value) : [];
  const key = essentialLines(slotId, itemOf(slotId, value));
  // A model's headline quality score is one of the facts that decide it.
  if (slotId === 'model' && more.length && key.length) key.push(more[0]);
  const full = [...facts, ...more];
  if (!key.length) return full;
  return [...key, ...full.filter((l) => !key.includes(l)).map((text) => ({ text, tone: 'adv' }))];
}
