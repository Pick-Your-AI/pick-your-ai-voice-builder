// The build's memory verdict, one per build: the dial says it under the speedometer (gauge.js) and
// the result summary says it from the derived context's `fitVerdict` (providers.js,
// schema.json views.complete), so both name the same verdict in the same style (its `tone` is the
// style class: ok, warn, bad, m).
import catalog from './catalog.json' with { type: 'json' };
import { FIT_WORDS } from './estimator.js';

const A = catalog.assumptions;

// Failures that mean "we don't know" rather than "it doesn't fit" (capacity.js reasonCode).
export const UNKNOWN_CODES = new Set([
  'kv_unknown',
  'speed_unknown',
  'ram_unknown',
  'unknown_model',
  'unknown_hardware',
  'unknown_engine',
  'unknown_recipe',
]);

/** The memory a model may use: the usable pool when it is smaller than the total, else the total. */
export function usableGb(m) {
  const cap = m?.capacityGb;
  if (!(cap > 0)) return null;
  return m.poolGb != null && m.poolGb < cap ? m.poolGb : cap;
}

/**
 * The verdict of one capacityOf()-shaped result in plain words, in the one fit vocabulary
 * (estimator FIT_WORDS): likely fits, tight (part of it in system RAM, or less than the pick
 * headroom of the usable memory left free), doesn't fit, or unknown; every fit marked est.
 * Always an icon and words, never colour alone.
 */
export function fitVerdict(r) {
  const say = (key, w, text = w.text) => ({ key, tone: w.tone, icon: w.icon, text });
  if (r && !r.fits && !UNKNOWN_CODES.has(r.reasonCode)) return say('no', FIT_WORDS.none);
  if (!r?.fits) return say('unknown', FIT_WORDS.unknown);
  const m = r.memory;
  const room = usableGb(m);
  if (m?.offloadedGb > 0) return say('tight', FIT_WORDS.offload);
  if (room && m?.usedGb != null && m.usedGb > room * (1 - (A.pickHeadroom ?? 0.1)))
    return say('tight', FIT_WORDS.offload, 'Likely fits, little memory left (est.)');
  if (m?.usedGb == null) return say('unknown', FIT_WORDS.unknown);
  return say('fits', FIT_WORDS.unified);
}

/**
 * With several models on the machine (or users stated), how the model in view fits as the load
 * model sees it: the fit fields of a capacityOf() result. null when the build has no mix or the
 * model in view is not ready (the single model's own result then speaks).
 */
export function mixFitOf(c) {
  const d = c.deployments?.find((m) => m.focused);
  if (!c.mix || !d?.ready) return null;
  const m = c.mix.machine;
  const fits = c.mixFit === 'yes' || c.mixFit === 'swap';
  return {
    fits,
    // A failed requested-capacity verdict (providers.js requestedFirst) keeps its own code.
    reasonCode:
      c.mixFit === 'no'
        ? (c.mix.requestedFailure?.code ?? 'too_big')
        : fits
          ? null
          : c.mixUnknown === 'kv'
            ? 'kv_unknown'
            : 'speed_unknown',
    memory: m
      ? {
          capacityGb: c.memoryUse?.capacityGb ?? m.poolGb,
          poolGb: m.poolGb,
          usedGb: m.memoryGb.pq,
        }
      : null,
  };
}
