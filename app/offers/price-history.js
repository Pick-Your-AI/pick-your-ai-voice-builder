// API price history from LiteLLM (github.com/BerriAI/litellm, MIT licence): the pure part. Shared
// by the build script (offers/price-history.mjs), the browser (offers.js puts one "price history"
// line on a rate's source popover) and pricehistory.check.mjs.
//
// LiteLLM keeps every model's list price in model_prices_and_context_window.json. Walking that
// file's git history along the main branch (first parent) gives, per key, the dated changes of the
// input, cache-read and output price per token. The date is the day the change landed on LiteLLM's
// main branch, not the vendor's effective date.
// Left out: OpenRouter (any key or provider naming it; OpenRouter's terms §12), routers and
// gateways (a key or provider saying router, gateway, proxy or relay), subscription plans
// (github_copilot, chatgpt) and keys of a closed OpenAI, Anthropic, Google or xAI model on a
// provider that is neither its maker nor a cloud selling it under its own sheet (Azure, Bedrock,
// Vertex): those resell someone else's API. A price of 0 or a missing price is unknown, never free.
//
// The app file (price-history.json) keeps only records we show: api.json models, endpoints.json
// endpoints and the models.dev community records, each matched to one LiteLLM key of the same
// seller and model. A field is kept only when LiteLLM's current price equals the one we show, so
// "was $X until <date>" always describes the price on screen. A price LiteLLM held for less than a
// day is read as a correction and dropped.

export const LITELLM = Object.freeze({
  name: 'LiteLLM',
  repo: 'https://github.com/BerriAI/litellm',
  file: 'model_prices_and_context_window.json',
  licence: 'MIT',
  licenceUrl: 'https://github.com/BerriAI/litellm/blob/main/LICENSE',
  credit:
    'LiteLLM (github.com/BerriAI/litellm), model_prices_and_context_window.json, MIT licence, © 2023 Berri AI',
});

/** The price fields followed, as our name and LiteLLM's per-token key. */
export const FIELDS = Object.freeze({
  input: 'input_cost_per_token',
  cachedInput: 'cache_read_input_token_cost',
  output: 'output_cost_per_token',
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RATIO = 50;

/** A LiteLLM per-token price as USD per 1M tokens, or null (0, missing or not a number). */
export function perMillion(v) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  return Number((n * 1e6).toPrecision(12));
}

const CLOSED = /(^|[/.])(gpt-(?!oss)|o[134](-|$)|chatgpt|claude|gemini-|grok-)/i;
const MAKERS =
  /^(openai|text-completion-openai|anthropic|gemini|vertex_ai.*|xai|azure.*|bedrock.*)$/;
const PLANS = new Set(['github_copilot', 'chatgpt']);

/** Why a LiteLLM key is left out, or null when it is kept. */
export function excludedReason(key, entry) {
  const provider = String(entry?.litellm_provider ?? '');
  const both = `${key} ${provider}`;
  if (/openrouter/i.test(both)) return 'openrouter';
  if (/router|gateway|proxy|relay/i.test(both)) return 'router';
  if (PLANS.has(provider) || PLANS.has(key.split('/')[0])) return 'plan';
  if (CLOSED.test(key) && !MAKERS.test(provider)) return 'reseller';
  return null;
}

/** The three followed prices of one entry (USD per 1M tokens, null when unknown). */
export const pricesOf = (entry) =>
  Object.fromEntries(Object.entries(FIELDS).map(([f, k]) => [f, perMillion(entry?.[k])]));

const hasPrice = (p) => p.input != null || p.output != null;
const samePrices = (a, b) =>
  Object.keys(FIELDS).every((f) => (a?.[f] ?? null) === (b?.[f] ?? null));

/**
 * Feeds file versions (oldest first) into a per-key history. `add(version, at, commit)` takes the
 * parsed JSON of one version; `done()` returns { keys, excluded } where each key holds
 * { provider, mode, points: [{ at, commit, input, cachedInput, output } | { at, commit, removed: true }] }
 * with a point only where a price changed, the key appeared, or it went away.
 */
export function historyBuilder() {
  const keys = {};
  const excluded = {};
  const last = new Map();
  return {
    add(version, at, commit) {
      const seen = new Set();
      for (const [key, entry] of Object.entries(version ?? {})) {
        if (key === 'sample_spec' || entry == null || typeof entry !== 'object') continue;
        const why = excludedReason(key, entry);
        if (why) {
          excluded[why] = (excluded[why] ?? new Set()).add(key);
          continue;
        }
        const p = pricesOf(entry);
        if (!hasPrice(p)) continue;
        seen.add(key);
        const rec = (keys[key] ??= { provider: null, mode: null, points: [] });
        rec.provider = entry.litellm_provider ?? rec.provider;
        rec.mode = entry.mode ?? rec.mode;
        const prev = last.get(key);
        if (prev && samePrices(prev, p)) continue;
        rec.points.push({ at, commit, ...p });
        last.set(key, p);
      }
      for (const key of last.keys()) {
        if (seen.has(key)) continue;
        keys[key].points.push({ at, commit, removed: true });
        last.delete(key);
      }
    },
    done: () => ({
      keys,
      excluded: Object.fromEntries(
        Object.entries(excluded).map(([why, set]) => [why, [...set].sort()]),
      ),
    }),
  };
}

/**
 * One field's dated prices from a key's points: [{ from, value, commit }], oldest first. Removals
 * and unknown values are skipped, a price held for less than a day before the next one is dropped
 * as a correction, so is one more than 50 times above or below the current price (a per-1K or
 * per-1M figure typed as per-token), and repeats are merged.
 */
export function fieldSeries(points, field) {
  const raw = [];
  for (const p of points ?? []) {
    if (p.removed || p[field] == null) continue;
    if (raw.length && raw.at(-1).value === p[field]) continue;
    raw.push({ at: p.at, value: p[field], commit: p.commit });
  }
  const now = raw.at(-1)?.value;
  const kept = raw.filter(
    (x, i) =>
      i === raw.length - 1 ||
      (Date.parse(raw[i + 1].at) - Date.parse(x.at) >= DAY_MS &&
        Math.max(x.value / now, now / x.value) <= MAX_RATIO),
  );
  const out = [];
  for (const x of kept) {
    if (out.length && out.at(-1).value === x.value) continue;
    out.push({ from: x.at.slice(0, 10), value: x.value, commit: x.commit });
  }
  return out;
}

// ---------------------------------------------------------------- matching our records

/** Our provider ids and the LiteLLM providers that are the same seller. */
export const LITELLM_PROVIDERS = Object.freeze({
  google: ['gemini'],
  cohere: ['cohere_chat', 'cohere'],
  'amazon-nova': ['bedrock_converse', 'bedrock'],
  'amazon-bedrock': ['bedrock_converse', 'bedrock', 'bedrock_mantle'],
  alibaba: ['dashscope'],
  moonshotai: ['moonshot'],
  xiaomi: ['xiaomi_mimo'],
  together: ['together_ai'],
  fireworks: ['fireworks_ai'],
  'featherless-ai': ['featherless_ai'],
  'google-vertex': ['vertex_ai'],
  azure: ['azure_ai', 'azure'],
});
const litellmProviders = (provider) =>
  LITELLM_PROVIDERS[provider] ?? [String(provider).replace(/-/g, '_')];

/** A model name compared across spellings: lower case, no seller path, region prefix, version or date. */
export const modelKey = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/^(us|eu|apac|global|jp|ca|au)\./, '')
    .replace(/-v\d+(:\d+)?$/, '')
    .replace(/-latest$/, '')
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '')
    .replace(/[._]/g, '-');

/** The model part of a LiteLLM key: the key without its provider's path prefix. */
function modelPart(key, provider) {
  const parts = key.split('/');
  const head = parts[0].replace(/-/g, '_');
  return parts.length > 1 && (head === provider || provider?.startsWith(head))
    ? parts.slice(1).join('/')
    : key;
}

const sameValue = (a, b) =>
  a != null && b != null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Our shown records with their current prices: { id, kind, provider, names, prices }. */
export function ourRecords({ apiFile, endpointsFile, communityFile }) {
  const api = (m, origin) => ({
    id: m.id,
    kind: 'api',
    origin,
    provider: m.provider,
    names: [m.modelId],
    prices: {
      input: m.rates?.input?.value ?? null,
      cachedInput: m.rates?.cachedInput?.value ?? null,
      output: m.rates?.output?.value ?? null,
    },
  });
  const endpoint = (e, origin) => ({
    id: e.id,
    kind: 'endpoint',
    origin,
    provider: e.provider,
    names: [e.model?.hfId, e.model?.listedAs, e.model?.hfId?.split('/').pop()].filter(Boolean),
    prices: { input: e.in ?? null, cachedInput: e.cachedIn ?? null, output: e.out ?? null },
  });
  return [
    ...(apiFile?.models ?? []).map((m) => api(m, 'vendor')),
    ...(communityFile?.api?.models ?? []).map((m) => api(m, 'models.dev')),
    ...(endpointsFile?.endpoints ?? []).map((e) => endpoint(e, 'vendor')),
    ...(communityFile?.endpoints?.endpoints ?? []).map((e) => endpoint(e, 'models.dev')),
  ];
}

/**
 * Our records matched to LiteLLM keys and cut down to what the app shows. Returns
 * { records, counts, disagree } where `records[id]` is { key, kind, since, fields: { input: [...] } }
 * and each field series ends at the price we show. `disagree` lists matched keys whose current
 * price is not ours, field by field (kept out of the app file).
 */
export function buildShown({ raw, apiFile, endpointsFile, communityFile }) {
  const byProvider = new Map();
  for (const [key, rec] of Object.entries(raw.keys)) {
    const last = rec.points.at(-1);
    if (!last || last.removed) continue;
    const provider = rec.provider ?? key.split('/')[0];
    const m = modelKey(modelPart(key, provider));
    const idx = byProvider.get(provider) ?? new Map();
    byProvider.set(provider, idx);
    idx.set(m, [...(idx.get(m) ?? []), key]);
  }
  const ours = ourRecords({ apiFile, endpointsFile, communityFile });
  const records = {};
  const disagree = [];
  let matched = 0;
  let agreeing = 0;
  for (const r of ours) {
    const names = new Set(r.names.map(modelKey));
    const candidates = litellmProviders(r.provider).flatMap((p) =>
      [...names].flatMap((n) => byProvider.get(p)?.get(n) ?? []),
    );
    if (!candidates.length) continue;
    matched++;
    const current = (key) => raw.keys[key].points.at(-1);
    const agreeCount = (key) =>
      Object.keys(FIELDS).filter((f) => sameValue(current(key)[f], r.prices[f])).length;
    const exact = (key) =>
      r.names.some(
        (n) => String(n).toLowerCase() === modelPart(key, raw.keys[key].provider).toLowerCase(),
      );
    const firstAt = (key) => raw.keys[key].points[0].at;
    const key = [...new Set(candidates)].sort(
      (a, b) =>
        agreeCount(b) - agreeCount(a) ||
        Number(exact(b)) - Number(exact(a)) ||
        firstAt(a).localeCompare(firstAt(b)) ||
        a.localeCompare(b),
    )[0];
    const fields = {};
    let agrees = false;
    for (const f of Object.keys(FIELDS)) {
      const ourValue = r.prices[f];
      const theirs = current(key)[f];
      if (ourValue == null || theirs == null) continue;
      if (!sameValue(theirs, ourValue)) {
        disagree.push({ record: r.id, key, field: f, ours: ourValue, litellm: theirs });
        continue;
      }
      agrees = true;
      // Only a price with an earlier one says anything on screen.
      const series = fieldSeries(raw.keys[key].points, f);
      if (series.length > 1 && sameValue(series.at(-1).value, ourValue))
        fields[f] = series.map((x) => [x.from, x.value, x.commit]);
    }
    if (agrees) agreeing++;
    if (!Object.keys(fields).length) continue;
    records[r.id] = {
      key,
      provider: raw.keys[key].provider,
      kind: r.kind,
      since: raw.keys[key].points[0].at.slice(0, 10),
      ...fields,
    };
  }
  return {
    records: Object.fromEntries(Object.entries(records).sort(([a], [b]) => a.localeCompare(b))),
    disagree: disagree.sort(
      (a, b) => a.record.localeCompare(b.record) || a.field.localeCompare(b.field),
    ),
    counts: { shown: ours.length, matched, agreeing, kept: Object.keys(records).length },
  };
}

// ---------------------------------------------------------------- the line on screen

/** A USD price per 1M tokens in short form: at least two decimals, no float noise. */
export function money(v) {
  const s = String(Number(v.toPrecision(6)));
  if (/e/i.test(s)) return `$${v.toFixed(8).replace(/0+$/, '')}`;
  const [i, d = ''] = s.split('.');
  return `$${i}.${d.padEnd(2, '0')}`;
}

/**
 * The price history line for one field's series ([[from, value, commit], ...], ending at the
 * price on screen): "was $X until <date>" for the last earlier price, and the one before it when
 * there is one. Null when LiteLLM never listed another price.
 */
export function historyText(series) {
  if (!Array.isArray(series) || series.length < 2) return null;
  const [prev, last] = series.slice(-2);
  const older = series.length > 2 ? series.at(-3) : null;
  return (
    `was ${money(prev[1])} until ${last[0]}` +
    (older ? `, ${money(older[1])} before ${prev[0]}` : '') +
    ` (${LITELLM.name}, ${LITELLM.licence})`
  );
}

/** The commit page where LiteLLM's current price for a series landed. */
export const changeUrl = (series) =>
  Array.isArray(series) && series.length > 1 ? `${LITELLM.repo}/commit/${series.at(-1)[2]}` : null;
