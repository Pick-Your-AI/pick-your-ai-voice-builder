// The facts in an option's details popover (rail.js, the "i" beside a machine, model or version).
// Simple mode shows the few that decide a pick: memory, speed (est.), price with its source, and
// whether it fits. Advanced adds the full sheet: every catalog fact, the BuildCores parts rows,
// the Epoch-filled figures and the model's quality scores with their sources. Advanced lines
// carry `tone: 'adv'` (rendered as .t-adv, hidden in simple mode by gauges.css).
import { fmtGb, fmtTps, usd } from './units.js';
import { SLOT } from './domain.js';
import { qualityLines } from './quality.js';
import { fitWords } from './estimator.js';
import { STREET_NOTE } from './capacity.js';
// The BuildCores rows (parts.js and its 330 KB of data) load after the first view (app.js calls
// loadPartsLines); a hardware popover opened before then shows the rest of its sheet.
let parts = null;
export const loadPartsLines = () =>
  import('./parts.js').then(
    (m) => (parts = m),
    () => null,
  );

/** A fit in the one fit vocabulary (estimator FIT_WORDS): shape, then words. */
const fitLine = (fit, basis) => {
  const w = fitWords(fit ?? 'unknown', basis);
  return `Fit: ${w.icon} ${w.text}`;
};
const hostOf = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return null;
  }
};

/**
 * A list price with what it covers and where it comes from; without one, why: not public, not
 * checked, not one price (the catalog's basis), else unknown.
 */
export function priceText(price) {
  if (price?.usd == null)
    return price?.status === 'not_public'
      ? 'not public'
      : price?.status === 'not_verified'
        ? 'not checked'
        : (price?.basis ?? 'unknown');
  const from = [hostOf(price.source), price.date].filter(Boolean).join(', ');
  const scope = price.scope === 'gpu' ? ', graphics card only' : '';
  // A maker's launch or recommended price is not what shops ask today (capacity.js STREET_NOTE).
  const street = price.kind === 'maker' ? `; maker's price, ${STREET_NOTE}` : '';
  return `${usd(price.usd)}${scope}${from ? ` (${from}${street})` : ` (no source${street})`}`;
}

/**
 * The 3–4 facts that decide a pick, from the option's own fields (the rail's `optionItem`):
 * "Label: value" lines, estimates marked est., unknown said as unknown. [] when the step has
 * none of them (its full facts are shown instead).
 */
export function essentialLines(slotId, item) {
  if (!item) return [];
  // One figure, or the range a machine row shows while the engine or RAM is not said.
  const speed = (tps, low = null, high = null) => {
    if (tps == null) return 'unknown';
    const lo = fmtTps(low ?? tps);
    const hi = fmtTps(high ?? tps);
    return `~${lo === hi ? fmtTps(tps) : `${lo}–${hi}`} tok/s (est.)`;
  };
  if (slotId === 'hw') {
    const lines = [`Memory: ${item.sub ?? 'unknown'}`];
    if ('modelFit' in item) {
      lines.push(
        `Speed: ${item.modelFits ? speed(item.modelTps, item.modelTpsLow, item.modelTpsHigh) : 'unknown'}`,
      );
      lines.push(fitLine(item.modelFit));
    }
    lines.push(`Price: ${priceText(item.price)}`);
    return lines;
  }
  if (slotId === 'recipe') {
    const fit = item.shownFit ?? item.fit;
    return [
      `Memory: ${item.gb != null ? `${fmtGb(item.gb)} GB file` : 'unknown'}${item.totalGb != null ? `, ${fmtGb(item.totalGb)} GB with its cache (est.)` : ''}`,
      `Speed: ${item.fits || item.fitBasis === 'measured' ? speed(item.tps) : 'unknown'}`,
      fitLine(fit, item.fitBasis),
    ];
  }
  if (slotId === 'model') {
    const lines = [
      `Memory: ${item.smallestGb != null ? `from ${fmtGb(item.smallestGb)} GB (smallest version)` : 'unknown'}`,
    ];
    if (item.fit) lines.push(fitLine(item.fit));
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
  const more =
    slotId === 'model'
      ? qualityLines(value)
      : slotId === 'hw'
        ? (parts?.partsLines(value) ?? [])
        : [];
  const key = essentialLines(slotId, itemOf(slotId, value));
  // A model's headline quality score is one of the facts that decide it.
  if (slotId === 'model' && more.length && key.length) key.push(more[0]);
  const full = [...facts, ...more];
  if (!key.length) return full;
  return [...key, ...full.filter((l) => !key.includes(l)).map((text) => ({ text, tone: 'adv' }))];
}
