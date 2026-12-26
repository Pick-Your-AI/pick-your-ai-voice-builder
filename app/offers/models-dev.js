// models.dev (github.com/anomalyco/models.dev, MIT licence) as a labelled community source: the
// pure part. Shared by the import and diff script (offers/models-dev.mjs), the browser (offers.js
// merges models-dev.json under the vendor files) and modelsdev.check.mjs.
//
// Read from models.dev's api.json (its v1 API, generated from the v2 files described in
// packages/core/src/schema-v2.ts) and models.json (lab models, with their Hugging Face weights):
// - API price sheets of chat models sold by the lab that made them: the vendors api.json prices
//   and labs it does not price yet. Input, cache read, cache write and output per 1M tokens,
//   long-context tiers, context and output limits, modalities, open weights, release date and
//   knowledge cutoff;
// - serverless endpoints of the open-weight models we list (endpoints.json, catalog.json), joined
//   on the Hugging Face repo that models.json names for the model;
// - context and output limits that our vendor records leave unknown.
// Vendor-sourced values stay primary: a model or endpoint we already price never becomes a
// community record, and a fill only replaces a null. Every community value has status
// 'community', licence MIT and the label `source: models.dev (community, MIT), last_updated <date>`.
// Left out: OpenRouter and any provider whose data names it (OpenRouter's terms §12); China-region
// providers (a '-cn' id, '(China)' in the name or a '.cn' API host) and subscription-plan
// providers, whose prices are not US pay-per-token prices; for endpoints, providers that relay
// other labs' closed APIs, routers and altered-weights hosts, and the Hugging Face router
// (endpoints.json reads it at the source);
// deprecated models; and every price or limit models.dev writes as 0. A free tier, a plan and an
// unfilled field all read 0 there (Bedrock's Nova cache_write: 0), so 0 is unknown, never free.

import { AICOSTBUDGET } from './aicostbudget.js';

export const MODELS_DEV = Object.freeze({
  name: 'models.dev',
  api: 'https://models.dev/api.json',
  models: 'https://models.dev/models.json',
  repo: 'https://github.com/anomalyco/models.dev',
  licence: 'MIT',
  licenceUrl: 'https://github.com/anomalyco/models.dev/blob/dev/LICENSE',
  credit: 'models.dev (github.com/anomalyco/models.dev), MIT licence, © 2025 models.dev',
});

export const COMMUNITY = 'community';
const PER_M = 'USD per 1M tokens';

/** The label every community value carries. */
export const communityLabel = (lastUpdated) =>
  `source: models.dev (community, MIT), last_updated ${lastUpdated ?? 'not stated'}`;

/** A models.dev price or limit: a positive finite number, else null (0 is never a price). */
export const upstreamNumber = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

/** Why a provider's data comes from OpenRouter, or null when nothing in it names OpenRouter. */
export function openRouterReason(provider) {
  if (provider?.id === 'openrouter') return 'the OpenRouter provider';
  const { models, ...head } = provider ?? {};
  if (/openrouter/i.test(JSON.stringify(head))) return 'its provider entry names OpenRouter';
  for (const [id, m] of Object.entries(models ?? {}))
    if (/openrouter/i.test(id) || /openrouter/i.test(JSON.stringify(m)))
      return `its model ${id} names OpenRouter`;
  return null;
}

/** Our api.json provider ids and the models.dev provider that sells the same models. */
export const VENDOR_API = Object.freeze({
  openai: { md: 'openai' },
  anthropic: { md: 'anthropic' },
  google: { md: 'google' },
  xai: { md: 'xai' },
  mistral: { md: 'mistral' },
  deepseek: { md: 'deepseek' },
  cohere: { md: 'cohere' },
  // Bedrock resells many labs; only its own Nova models (no regional prefix) are Amazon's sheet.
  'amazon-nova': { md: 'amazon-bedrock', only: /^amazon\.nova-/ },
});

/**
 * Our endpoints.json provider ids whose models.dev id differs (checked by name and API URL), and
 * null where models.dev's provider of the same id is another company: our 'liquid' is Liquid AI
 * through the HF router, models.dev's 'liquid' is Liquid Inference (liquidinference.ai).
 */
export const ENDPOINT_ALIAS = Object.freeze({
  together: 'togetherai',
  fireworks: 'fireworks-ai',
  cloudflare: 'cloudflare-workers-ai',
  'near-ai': 'nearai',
  wafer: 'wafer.ai',
  'inference-net': 'inference',
  'pareto-inference': 'pareto',
  coreweave: 'wandb', // models.dev names it "CoreWeave" (W&B Inference, api.inference.wandb.ai)
  liquid: null,
});

// Closed models only their maker serves: a provider listing one of these labs' closed models
// (and not being that lab) relays someone else's API rather than serving weights.
const RELAYED_LABS = new Set(['openai', 'anthropic', 'google']);
// The HF router list is read directly for endpoints.json; models.dev's copy would duplicate it.
const AT_SOURCE = new Set(['huggingface']);

const lower = (s) => (s == null ? null : String(s).trim().toLowerCase());
const labOf = (m) => (m?.canonical_model_id ? String(m.canonical_model_id).split('/')[0] : null);
const isChat = (m) =>
  (m.type == null || m.type === 'chat') &&
  Boolean(m.modalities?.input?.includes('text')) &&
  Boolean(m.modalities?.output?.includes('text'));
const isPriced = (m) =>
  upstreamNumber(m.cost?.input) != null && upstreamNumber(m.cost?.output) != null;
const isLive = (m) => m.status !== 'deprecated';
const relays = (pid, p) =>
  !RELAYED_LABS.has(pid) &&
  Object.values(p.models ?? {}).some((m) => m.open_weights === false && RELAYED_LABS.has(labOf(m)));
const chinaRegion = (pid, p) =>
  /-cn$/.test(pid) ||
  /\(china\)/i.test(p.name ?? '') ||
  /^https?:\/\/[^/]+\.cn(?::\d+)?(\/|$)/i.test(p.api ?? '');
const plan = (pid) => /(^|-)(coding|token)-plan(-|$)/.test(pid);
// Providers that say they route or relay requests to other hosts, and providers that say they
// serve altered weights (abliterated, uncensored): their price is not a price for these weights.
const router = (pid, p) => /router|relay|gateway|proxy/i.test(`${pid} ${p.name} ${p.api ?? ''}`);
const altered = (pid, p) => /abliterat|uncensor|refuseless/i.test(`${pid} ${p.name}`);

/** Why a provider we don't list yet gives no community endpoints, or null. */
function hostExclusion(pid, p) {
  if (AT_SOURCE.has(pid)) return 'readAtSource';
  if (chinaRegion(pid, p)) return 'chinaRegion';
  if (plan(pid)) return 'plans';
  if (relays(pid, p)) return 'relays';
  if (router(pid, p)) return 'routers';
  if (altered(pid, p)) return 'alteredWeights';
  return null;
}

/**
 * A model id compared across vendor and models.dev spellings: lower case, without a regional
 * prefix, a version suffix ('-v1:0'), a '-latest' alias or a date, dots and underscores as dashes.
 */
export const idKey = (id) =>
  String(id ?? '')
    .toLowerCase()
    .replace(/^(us|eu|apac|global|jp|ca|au)\./, '')
    .replace(/-v\d+(:\d+)?$/, '')
    .replace(/-latest$/, '')
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, '')
    .replace(/[._]/g, '-');
/** A display name compared across sources: letters and digits only, '+' as 'plus', '(latest)' dropped. */
export const nameKey = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/\(latest\)/g, '')
    .replace(/\+/g, 'plus')
    .replace(/[^a-z0-9]/g, '');

/** The Hugging Face repo models.json names for a lab model, or null. */
function hfOf(canonical, labModels) {
  for (const w of labModels?.[canonical]?.weights ?? []) {
    const m = /^https:\/\/huggingface\.co\/([^/?#]+\/[^/?#]+)/.exec(w?.url ?? '');
    if (m) return m[1];
  }
  return null;
}

// One entry per display name: a '-latest' alias or a dated duplicate gives way to the plain id.
function onePerName(entries) {
  const better = ([a], [b]) =>
    Number(/-latest$/.test(a)) - Number(/-latest$/.test(b)) ||
    a.length - b.length ||
    a.localeCompare(b);
  const best = new Map();
  for (const e of entries) {
    const k = nameKey(e[1].name) || idKey(e[0]);
    if (!best.has(k) || better(e, best.get(k)) < 0) best.set(k, e);
  }
  return [...best.values()];
}

/** A community fact maker for one check date. */
export function communityFact(checked) {
  return (value, lastUpdated, unit) => ({
    value: value ?? null,
    ...(unit ? { unit } : {}),
    source: MODELS_DEV.api,
    checked,
    status: value == null ? 'unknown' : COMMUNITY,
    licence: MODELS_DEV.licence,
    note: communityLabel(lastUpdated),
  });
}

/**
 * models.dev context tiers as long-context bands, lowest threshold first. Its v1 API gives each
 * tier's size only (the source files' gt/gte is not published), so a request of exactly that size
 * is read as standard ('gt').
 */
export function contextBands(cost, fact) {
  return (cost?.tiers ?? [])
    .filter((t) => t?.tier?.type === 'context' && upstreamNumber(t.tier.size) != null)
    .sort((a, b) => a.tier.size - b.tier.size)
    .map((t) => ({
      thresholdInputTokens: t.tier.size,
      compare: 'gt',
      appliesTo: 'whole request',
      input: fact(upstreamNumber(t.input), PER_M),
      cachedInput: fact(upstreamNumber(t.cache_read), PER_M),
      output: fact(upstreamNumber(t.output), PER_M),
      note: `models.dev: requests over ${t.tier.size.toLocaleString('en-US')} tokens of context pay these rates for the whole request`,
    }));
}

function apiRecord({ id, m, pid, provider, vendor, providerId, checked }) {
  const fact = communityFact(checked);
  const at = m.last_updated ?? m.release_date ?? null;
  const f = (v, unit) => fact(v, at, unit);
  const cost = m.cost ?? {};
  const bands = contextBands(cost, f);
  const write = upstreamNumber(cost.cache_write);
  return {
    id: `${providerId}:${id}`,
    modelId: id,
    name: m.name ?? id,
    nameSource: { url: MODELS_DEV.api, checked },
    qualifier: null,
    provider: providerId,
    vendor,
    tier: null,
    tierNote: null,
    // models.dev marks a model no longer served 'deprecated' (left out); alpha and beta are previews.
    status: m.status === 'alpha' || m.status === 'beta' ? 'preview' : 'current',
    rates: {
      input: f(upstreamNumber(cost.input), PER_M),
      cachedInput: f(upstreamNumber(cost.cache_read), PER_M),
      output: f(upstreamNumber(cost.output), PER_M),
    },
    cacheWrites: write == null ? [] : [{ label: 'cache write', ...f(write, PER_M) }],
    cacheStorage: null,
    longContext: bands[0] ?? null,
    ...(bands.length > 1 ? { longContextBands: bands } : {}),
    batch: null,
    offPeak: null,
    priceChange: null,
    regionalRates: null,
    pricingScope: null,
    contextLimit: f(upstreamNumber(m.limit?.context), 'tokens'),
    maxOutput: f(upstreamNumber(m.limit?.output), 'tokens'),
    concurrencyLimit: null,
    modalities: f(
      m.modalities ? { input: [...m.modalities.input], output: [...m.modalities.output] } : null,
    ),
    openWeights: f(typeof m.open_weights === 'boolean' ? m.open_weights : null),
    releaseDate: f(m.release_date ?? null, 'date'),
    knowledgeCutoff: f(m.knowledge ?? null, 'date'),
    notes: [],
    start: provider.doc ? { url: provider.doc, kind: 'official' } : null,
    affiliate: null,
    origin: 'models.dev',
    upstream: `${pid}/${id}`,
  };
}

/**
 * The community records for one models.dev fetch: `md` its api.json, `labModels` its models.json,
 * against our vendor files (`apiFile`, `endpointsFile`) and `catalog`. `checked` is the fetch date.
 */
export function buildCommunity({ md, labModels, apiFile, endpointsFile, catalog, checked }) {
  const excluded = {
    openRouter: [],
    readAtSource: [],
    chinaRegion: [],
    plans: [],
    relays: [],
    routers: [],
    alteredWeights: [],
  };
  const providers = [];
  for (const [pid, p] of Object.entries(md).sort(([a], [b]) => a.localeCompare(b))) {
    const why = openRouterReason({ id: pid, ...p });
    if (why) excluded.openRouter.push({ provider: pid, reason: why });
    else providers.push([pid, p]);
  }
  const labs = new Set(Object.keys(labModels ?? {}).map((k) => k.split('/')[0]));
  const vendorByMd = new Map(Object.entries(VENDOR_API).map(([ours, v]) => [v.md, { ours, ...v }]));
  const ourApiProviders = new Map(apiFile.providers.map((p) => [p.id, p]));
  const matched = { api: {}, endpoints: {} };
  const fills = { api: {}, endpoints: {} };
  const matchedModels = new Map();
  const apiModels = [];
  const apiProviders = [];

  // ------------------------------------------------ API price sheets (first party)
  for (const [pid, p] of providers) {
    const vendor = vendorByMd.get(pid) ?? null;
    if (!vendor && !labs.has(pid)) continue;
    if (!vendor && chinaRegion(pid, p)) {
      excluded.chinaRegion.push(pid);
      continue;
    }
    const relay = relays(pid, p);
    const own = Object.entries(p.models ?? {}).filter(([id, m]) =>
      vendor?.only ? vendor.only.test(id) : labOf(m) === pid || (labOf(m) == null && !relay),
    );
    const ours = vendor ? apiFile.models.filter((r) => r.provider === vendor.ours) : [];
    // A served entry is matched before a deprecated one of the same id or name.
    const byId = new Map();
    const byName = new Map();
    const keep = (map, k, e) => {
      if (!map.has(k) || (!isLive(map.get(k)[1]) && isLive(e[1]))) map.set(k, e);
    };
    for (const e of own) {
      keep(byId, idKey(e[0]), e);
      keep(byName, nameKey(e[1].name), e);
    }
    for (const r of ours) {
      const hit = byId.get(idKey(r.modelId)) ?? byName.get(nameKey(r.name));
      if (!hit) continue;
      const [id, m] = hit;
      matched.api[r.id] = `${pid}/${id}`;
      const f = communityFact(checked);
      const at = m.last_updated ?? m.release_date ?? null;
      const fill = {};
      if (r.contextLimit?.value == null && upstreamNumber(m.limit?.context) != null)
        fill.contextLimit = f(upstreamNumber(m.limit.context), at, 'tokens');
      if (r.maxOutput?.value == null && upstreamNumber(m.limit?.output) != null)
        fill.maxOutput = f(upstreamNumber(m.limit.output), at, 'tokens');
      if (Object.keys(fill).length) fills.api[r.id] = fill;
    }
    const ourIds = new Set(ours.map((r) => idKey(r.modelId)));
    const ourNames = new Set(ours.map((r) => nameKey(r.name)));
    const usable = onePerName(
      own.filter(
        ([id, m]) =>
          isChat(m) &&
          isLive(m) &&
          isPriced(m) &&
          !ourIds.has(idKey(id)) &&
          !ourNames.has(nameKey(m.name)),
      ),
    );
    if (!usable.length) continue;
    const providerId = vendor?.ours ?? pid;
    const vendorName = vendor ? (ourApiProviders.get(vendor.ours)?.vendor ?? p.name) : p.name;
    if (!vendor)
      apiProviders.push({
        id: pid,
        name: `${p.name} API`,
        vendor: p.name,
        pricingUrl: p.doc ?? null,
        checked,
        origin: 'models.dev',
      });
    for (const [id, m] of usable)
      apiModels.push(
        apiRecord({ id, m, pid, provider: p, vendor: vendorName, providerId, checked }),
      );
  }

  // ------------------------------------------------ serverless endpoints of open models we list
  // Every open model we list is matched (vendor rows: fills and the diff); community endpoints
  // are added only for catalog models, the ones the endpoint lists and the chart show.
  const catalogByRepo = new Map(
    catalog.models.filter((c) => c.repo).map((c) => [lower(c.repo), c.id]),
  );
  const tracked = new Map();
  for (const m of endpointsFile.models)
    if (m.hfId)
      tracked.set(lower(m.hfId), {
        openModelId: m.openModelId,
        catalogId: m.catalogId ?? catalogByRepo.get(lower(m.hfId)) ?? null,
        hfId: m.hfId,
        name: m.name,
        known: true,
      });
  const listedCatalog = new Set(endpointsFile.models.map((m) => m.catalogId).filter(Boolean));
  for (const c of catalog.models)
    if (c.repo && !tracked.has(lower(c.repo)) && !listedCatalog.has(c.id))
      tracked.set(lower(c.repo), {
        openModelId: c.id,
        catalogId: c.id,
        hfId: c.repo,
        name: null,
        known: false,
      });
  const vendorRows = new Map();
  for (const e of endpointsFile.endpoints) {
    const k = `${e.provider}|${lower(e.model.hfId)}`;
    vendorRows.set(k, [...(vendorRows.get(k) ?? []), e]);
  }
  const mdToOurs = new Map(
    endpointsFile.providers
      .filter((p) => ENDPOINT_ALIAS[p.id] !== null)
      .map((p) => [ENDPOINT_ALIAS[p.id] ?? p.id, p.id]),
  );
  const ourProviderIds = new Set(endpointsFile.providers.map((p) => p.id));
  const sources = {
    'models.dev': {
      url: MODELS_DEV.api,
      checked,
      label: 'models.dev api.json (community data, MIT)',
      licence: MODELS_DEV.licence,
    },
  };
  const endpointProviders = [];
  const endpoints = [];
  const newModels = new Map();
  for (const [pid, p] of providers) {
    const ours = mdToOurs.get(pid) ?? null;
    const why = AT_SOURCE.has(pid) ? 'readAtSource' : ours ? null : hostExclusion(pid, p);
    if (why) {
      if (!excluded[why].includes(pid)) excluded[why].push(pid);
      continue;
    }
    // Another company under one of our ids keeps a models.dev-qualified id.
    const providerId = ours ?? (ourProviderIds.has(pid) ? `${pid}.models-dev` : pid);
    const best = new Map();
    for (const [id, m] of Object.entries(p.models ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      if (m.open_weights !== true || !isChat(m)) continue;
      const hf = hfOf(m.canonical_model_id, labModels);
      const t = hf && tracked.get(lower(hf));
      if (!t) continue;
      const rows = vendorRows.get(`${providerId}|${lower(hf)}`);
      if (rows) {
        // Ours already: vendor values win; only an unknown context limit is filled. Of several
        // entries for one row, a served one first, then the one listed under the row's own name.
        for (const e of rows) {
          const rank = (x, xid) =>
            (isLive(x) ? 0 : 2) + (lower(xid) === lower(e.model.listedAs) ? 0 : 1);
          const prev = matchedModels.get(e.id);
          if (prev && rank(prev[1], prev[0]) <= rank(m, id)) continue;
          matchedModels.set(e.id, [id, m]);
          matched.endpoints[e.id] = `${pid}/${id}`;
          const limit = upstreamNumber(m.limit?.context);
          if (e.contextLimit == null && limit != null)
            fills.endpoints[e.id] = {
              contextLimit: limit,
              contextNote: communityLabel(m.last_updated ?? m.release_date ?? null),
            };
          else delete fills.endpoints[e.id];
        }
        continue;
      }
      // A lab's own model goes to the API route above.
      if (labs.has(pid) && (labOf(m) === pid || labOf(m) == null)) continue;
      if (!t.catalogId || !isLive(m) || !isPriced(m)) continue;
      const cur = best.get(t.hfId);
      const out = upstreamNumber(m.cost.output);
      const curOut = cur && upstreamNumber(cur[1].cost.output);
      if (!cur || out < curOut) best.set(t.hfId, [id, m, t]);
    }
    if (!best.size) continue;
    if (!ours)
      endpointProviders.push({
        id: providerId,
        name: p.name,
        policy: null,
        origin: 'models.dev',
      });
    sources[`models.dev:${pid}`] = {
      url: p.doc ?? MODELS_DEV.api,
      checked,
      label: `${p.name} docs, as linked from models.dev`,
    };
    for (const [id, m, t] of best.values()) {
      const at = m.last_updated ?? m.release_date ?? null;
      const tiers = (m.cost.tiers ?? [])
        .map((x) => x?.tier?.size)
        .filter((n) => upstreamNumber(n) != null)
        .sort((a, b) => a - b);
      const label = communityLabel(at);
      const name = t.name ?? labModels?.[m.canonical_model_id]?.name ?? t.hfId.split('/')[1];
      if (!t.known) newModels.set(t.openModelId, { ...t, name });
      endpoints.push({
        id: `${providerId}:${t.openModelId}:models.dev`,
        provider: providerId,
        model: {
          openModelId: t.openModelId,
          catalogId: t.catalogId,
          hfId: t.hfId,
          name,
          listedAs: id,
        },
        variant: null,
        flags: m.status === 'alpha' || m.status === 'beta' ? ['preview'] : [],
        via: ['models.dev'],
        in: upstreamNumber(m.cost.input),
        cachedIn: upstreamNumber(m.cost.cache_read),
        out: upstreamNumber(m.cost.output),
        priceStatus: COMMUNITY,
        priceNote: tiers.length
          ? `${label}; higher rates above ${tiers.map((n) => n.toLocaleString('en-US')).join(', ')} tokens of context are not applied`
          : label,
        variants: [],
        quantization: null,
        contextLimit: upstreamNumber(m.limit?.context),
        contextStatus: COMMUNITY,
        contextNote: label,
        measured: null,
        claimedTps: null,
        hfRouterPrice: null,
        src: {
          price: 'models.dev',
          quantization: 'models.dev',
          context: 'models.dev',
          start: `models.dev:${pid}`,
        },
        upstream: `${pid}/${id}`,
      });
    }
  }
  const counts = new Map();
  for (const e of endpoints)
    counts.set(e.model.openModelId, (counts.get(e.model.openModelId) ?? 0) + 1);
  const byId = (a, b) => a.id.localeCompare(b.id);
  return {
    snapshot: checked,
    source: { ...MODELS_DEV },
    rights: `Community-maintained data from models.dev (${MODELS_DEV.repo}), MIT licence, © 2025 models.dev; not checked against the vendors. Each value carries the label "${communityLabel('<date>')}". Vendor-sourced values in api.json and endpoints.json stay primary.`,
    label: COMMUNITY,
    excluded,
    api: { providers: apiProviders.sort(byId), models: apiModels.sort(byId) },
    endpoints: {
      sources,
      providers: endpointProviders.sort(byId),
      models: [...newModels.values()]
        .map((t) => ({
          openModelId: t.openModelId,
          catalogId: t.catalogId,
          hfId: t.hfId,
          name: t.name,
          endpoints: counts.get(t.openModelId) ?? 0,
          origin: 'models.dev',
        }))
        .sort((a, b) => a.openModelId.localeCompare(b.openModelId)),
      endpoints: endpoints.sort(byId),
    },
    fills,
    matched,
  };
}

// ---------------------------------------------------------------- merged under the vendor files

/**
 * Our api.json models with the community ones after them. Vendor records keep every value they
 * have; an unknown context or output limit takes the community fill. A community model that a
 * vendor record now covers (same provider and id or name) is dropped.
 */
export function mergeApiModels(vendorModels, community) {
  const fills = community?.fills?.api ?? {};
  const ids = new Set(vendorModels.map((m) => m.id));
  const keys = new Set(
    vendorModels.flatMap((m) => [
      `${m.provider}|id:${idKey(m.modelId)}`,
      `${m.provider}|name:${nameKey(m.name)}`,
    ]),
  );
  const filled = vendorModels.map((m) => {
    const f = fills[m.id];
    if (!f) return m;
    return {
      ...m,
      contextLimit:
        m.contextLimit?.value == null && f.contextLimit ? f.contextLimit : m.contextLimit,
      maxOutput: m.maxOutput?.value == null && f.maxOutput ? f.maxOutput : m.maxOutput,
    };
  });
  const extra = (community?.api?.models ?? []).filter(
    (c) =>
      !ids.has(c.id) &&
      !keys.has(`${c.provider}|id:${idKey(c.modelId)}`) &&
      !keys.has(`${c.provider}|name:${nameKey(c.name)}`),
  );
  return [...filled, ...extra];
}

/**
 * endpoints.json with the community endpoints, providers, sources and open models added. Vendor
 * rows, providers and sources win; a vendor row's unknown context limit takes the community fill.
 */
export function mergeEndpoints(vendorFile, community) {
  const c = community?.endpoints ?? {};
  const fills = community?.fills?.endpoints ?? {};
  const have = new Set(vendorFile.endpoints.map((e) => `${e.provider}|${lower(e.model.hfId)}`));
  const extra = (c.endpoints ?? []).filter(
    (e) => !have.has(`${e.provider}|${lower(e.model.hfId)}`),
  );
  const endpoints = [
    ...vendorFile.endpoints.map((e) => {
      const f = fills[e.id];
      if (!f || e.contextLimit != null) return e;
      return {
        ...e,
        contextLimit: f.contextLimit,
        contextStatus: COMMUNITY,
        contextNote: f.contextNote,
        src: { ...e.src, context: 'models.dev' },
      };
    }),
    ...extra,
  ];
  const added = new Map();
  for (const e of extra) added.set(e.model.openModelId, (added.get(e.model.openModelId) ?? 0) + 1);
  const known = new Set(vendorFile.models.map((m) => m.openModelId));
  const providerIds = new Set(vendorFile.providers.map((p) => p.id));
  return {
    sources: { ...(c.sources ?? {}), ...vendorFile.sources },
    providers: [
      ...vendorFile.providers,
      ...(c.providers ?? []).filter((p) => !providerIds.has(p.id)),
    ],
    models: [
      ...vendorFile.models.map((m) =>
        added.has(m.openModelId) ? { ...m, endpoints: m.endpoints + added.get(m.openModelId) } : m,
      ),
      ...(c.models ?? [])
        .filter((m) => !known.has(m.openModelId) && added.has(m.openModelId))
        .map((m) => ({ ...m, endpoints: added.get(m.openModelId) })),
    ],
    endpoints,
  };
}

// ---------------------------------------------------------------- the daily diff

const same = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** The words for a rate of ours that an upstream price equals: off-peak, in-region or batch. */
const OTHER_RATES = [
  ['offPeak', 'off-peak'],
  ['regionalRates', 'in-region'],
  ['batch', 'batch'],
];
const otherRate = (r, field, v) =>
  OTHER_RATES.find(([k]) => r?.[k]?.[field]?.value != null && same(r[k][field].value, v))?.[1] ??
  null;

/**
 * models.dev against our vendor files: prices that differ, models new upstream (in scope, neither
 * a vendor nor a community record in `previous`) and models removed upstream (gone or deprecated
 * since `previous`, or behind a vendor record). Reads only; nothing is written back.
 * `aicost` ({ date, byRecord: Map record id → AICostBudget entry }, offers/aicostbudget.js) adds
 * a second opinion on API input, cached-input and output prices: a row is listed when either
 * source differs, and flagged when ours differs from both.
 */
export function diffUpstream({
  md,
  labModels,
  apiFile,
  endpointsFile,
  catalog,
  previous,
  checked,
  aicost = null,
}) {
  const now = buildCommunity({ md, labModels, apiFile, endpointsFile, catalog, checked });
  const upstreamOf = (key) => {
    const i = key.indexOf('/');
    return md[key.slice(0, i)]?.models?.[key.slice(i + 1)] ?? null;
  };
  const prices = [];
  const push = (record, field, ours, theirs, key, m) => {
    // Nothing to compare when models.dev has no price; a price only it has is listed.
    if (theirs == null) return;
    if (ours != null && same(ours, theirs)) return;
    prices.push({
      record,
      field,
      ours,
      theirs,
      upstream: key,
      lastUpdated: m.last_updated ?? m.release_date ?? null,
    });
  };
  const off = (ours, v) => v != null && (ours == null || !same(ours, v));
  // An API price against both sources. `ac` is undefined when AICostBudget has no such model.
  const pushBoth = (r, field, label, theirs, key, m, ac) => {
    const ours = r.rates[field]?.value ?? null;
    const acValue = ac === undefined ? undefined : (ac?.[field] ?? null);
    const mdOff = off(ours, theirs);
    const acOff = off(ours, acValue);
    if (!mdOff && !acOff) return;
    const flags = [];
    if (ours == null) flags.push('ours unknown');
    else if (mdOff && acOff) flags.push('differs from both');
    else if (mdOff && acValue != null) flags.push('AICostBudget agrees with ours');
    else if (acOff && theirs != null) flags.push('models.dev agrees with ours');
    const mdRate = mdOff && ours != null ? otherRate(r, field, theirs) : null;
    if (mdRate) flags.push(`models.dev = our ${mdRate} rate`);
    const acRate = acOff && ours != null ? otherRate(r, field, acValue) : null;
    if (acRate) flags.push(`AICostBudget = our ${acRate} rate`);
    prices.push({
      record: r.id,
      field: label,
      ours,
      theirs: m ? theirs : undefined,
      aicost: acValue,
      both: ours != null && mdOff && acOff,
      flag: flags.join('; ') || null,
      aicostSource: ac?.url ?? null,
      aicostVerified: ac?.verified ?? null,
      upstream: key,
      lastUpdated: m ? (m.last_updated ?? m.release_date ?? null) : null,
    });
  };
  const api = new Map(apiFile.models.map((m) => [m.id, m]));
  const acBy = aicost?.byRecord ?? new Map();
  for (const r of apiFile.models) {
    const key = now.matched.api[r.id] ?? null;
    const m = key ? upstreamOf(key) : null;
    const c = m?.cost ?? {};
    const ac = aicost ? (acBy.get(r.id) ?? undefined) : undefined;
    if (!m && ac === undefined) continue;
    pushBoth(r, 'input', 'input', upstreamNumber(c.input), key, m, ac);
    pushBoth(r, 'cachedInput', 'cached input', upstreamNumber(c.cache_read), key, m, ac);
    pushBoth(r, 'output', 'output', upstreamNumber(c.output), key, m, ac);
  }
  for (const [id, key] of Object.entries(now.matched.api)) {
    const r = api.get(id);
    const m = upstreamOf(key);
    const c = m.cost ?? {};
    if (r.cacheWrites?.length === 1)
      push(
        id,
        'cache write',
        r.cacheWrites[0].value ?? null,
        upstreamNumber(c.cache_write),
        key,
        m,
      );
    const tier = [...(c.tiers ?? [])]
      .filter((t) => t?.tier?.type === 'context')
      .sort((a, b) => a.tier.size - b.tier.size)[0];
    const lc = r.longContext;
    if (lc || tier) {
      push(
        id,
        'long-context threshold',
        lc?.thresholdInputTokens ?? null,
        tier?.tier?.size ?? null,
        key,
        m,
      );
      push(id, 'long-context input', lc?.input?.value ?? null, upstreamNumber(tier?.input), key, m);
      push(
        id,
        'long-context output',
        lc?.output?.value ?? null,
        upstreamNumber(tier?.output),
        key,
        m,
      );
    }
  }
  const rows = new Map(endpointsFile.endpoints.map((e) => [e.id, e]));
  for (const [id, key] of Object.entries(now.matched.endpoints)) {
    const e = rows.get(id);
    const m = upstreamOf(key);
    const c = m.cost ?? {};
    push(id, 'input', e.in, upstreamNumber(c.input), key, m);
    push(id, 'cached input', e.cachedIn, upstreamNumber(c.cache_read), key, m);
    push(id, 'output', e.out, upstreamNumber(c.output), key, m);
  }

  const before = new Set([
    ...(previous?.api?.models ?? []).map((r) => r.upstream),
    ...(previous?.endpoints?.endpoints ?? []).map((r) => r.upstream),
  ]);
  const newUpstream = [
    ...now.api.models.map((r) => ({ record: r.id, upstream: r.upstream, route: 'model_api' })),
    ...now.endpoints.endpoints.map((r) => ({
      record: r.id,
      upstream: r.upstream,
      route: 'hosted_weights',
    })),
  ]
    .filter((x) => !before.has(x.upstream))
    .sort((a, b) => a.record.localeCompare(b.record));

  const removedUpstream = [];
  const gone = (key) => {
    const m = upstreamOf(key);
    return m == null
      ? 'no longer listed'
      : m.status === 'deprecated'
        ? 'deprecated upstream'
        : null;
  };
  for (const r of [...(previous?.api?.models ?? []), ...(previous?.endpoints?.endpoints ?? [])]) {
    const why = gone(r.upstream);
    if (why) removedUpstream.push({ record: r.id, upstream: r.upstream, kind: 'community', why });
  }
  const vendorKeys = new Map([
    ...Object.entries(previous?.matched?.api ?? {}),
    ...Object.entries(previous?.matched?.endpoints ?? {}),
    ...Object.entries(now.matched.api),
    ...Object.entries(now.matched.endpoints),
  ]);
  for (const [record, key] of vendorKeys) {
    const why = gone(key);
    if (why) removedUpstream.push({ record, upstream: key, kind: 'vendor', why });
  }
  removedUpstream.sort((a, b) => a.record.localeCompare(b.record));
  return {
    checked,
    prices: prices.sort(
      (a, b) => a.record.localeCompare(b.record) || a.field.localeCompare(b.field),
    ),
    newUpstream,
    removedUpstream,
    counts: {
      vendorApiMatched: Object.keys(now.matched.api).length,
      vendorApi: apiFile.models.length,
      vendorEndpointsMatched: Object.keys(now.matched.endpoints).length,
      vendorEndpoints: endpointsFile.endpoints.length,
      communityApi: now.api.models.length,
      communityEndpoints: now.endpoints.endpoints.length,
      aicostDate: aicost?.date ?? null,
      aicostMatched: aicost ? acBy.size : null,
    },
    excluded: now.excluded,
  };
}

const cell = (v) => (v == null ? 'unknown' : String(v)).replace(/\|/g, '\\|');
// '—' where the source has no such model (or was not read), 'unknown' where it has the model but
// no price for the field.
const optCell = (v) => (v === undefined ? '—' : cell(v));

/** The diff as Markdown. */
export function diffMarkdown(d) {
  const c = d.counts;
  const out = [
    '# Price diff: models.dev and AICostBudget',
    '',
    `Generated by \`npm run prices:diff\` on ${d.checked} from [models.dev](${MODELS_DEV.repo}) (${MODELS_DEV.api}, community data, MIT licence). It compares models.dev with \`api.json\` and \`endpoints.json\` and changes neither: vendor-sourced values stay as they are until someone checks the vendor's own page.`,
    '',
    `Matched on models.dev: ${c.vendorApiMatched} of ${c.vendorApi} API models and ${c.vendorEndpointsMatched} of ${c.vendorEndpoints} endpoints. Community records it would give today: ${c.communityApi} API models and ${c.communityEndpoints} endpoints. Left out: ${d.excluded.openRouter.map((x) => x.provider).join(', ') || 'none'} (OpenRouter).`,
    '',
    c.aicostDate
      ? `Second opinion on API prices: [${AICOSTBUDGET.name} LLM API Price History](${AICOSTBUDGET.dataset}) (${AICOSTBUDGET.licence}), snapshot ${c.aicostDate}, ${c.aicostMatched} of ${c.vendorApi} API models matched. Each of its rows names the official pricing page it was verified against. '—' means it has no such model.`
      : 'Second opinion on API prices: AICostBudget not read for this run.',
    '',
  ];
  const both = d.prices.filter((p) => p.both);
  out.push(`## Ours differs from both (${both.length})`, '');
  if (both.length) {
    out.push(
      'Re-check these on the vendor’s own page first.',
      '',
      '| Our record | Field | Ours (vendor) | models.dev | AICostBudget | AICostBudget verified against | Note |',
      '| --- | --- | --- | --- | --- | --- | --- |',
      ...both.map(
        (p) =>
          `| \`${cell(p.record)}\` | ${p.field} | ${cell(p.ours)} | ${optCell(p.theirs)} | ${optCell(p.aicost)} | ${cell(p.aicostSource)} (${cell(p.aicostVerified)}) | ${p.flag ?? ''} |`,
      ),
    );
  } else out.push('None.');
  out.push('', `## Prices that differ (${d.prices.length})`, '');
  if (d.prices.length) {
    out.push(
      '| Our record | Field | Ours (vendor) | models.dev | AICostBudget | Note | models.dev entry | last_updated |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...d.prices.map(
        (p) =>
          `| \`${cell(p.record)}\` | ${p.field} | ${cell(p.ours)} | ${optCell(p.theirs)} | ${optCell(p.aicost)} | ${p.flag ?? ''} | ${p.upstream ? `\`${cell(p.upstream)}\`` : '—'} | ${cell(p.lastUpdated)} |`,
      ),
    );
  } else out.push('None.');
  out.push('', `## New upstream (${d.newUpstream.length})`, '');
  if (d.newUpstream.length) {
    out.push(
      'In scope, not in our vendor files and not in the current `models-dev.json`; `npm run prices:models-dev` adds them as community records.',
      '',
      '| Record it would be | Route | models.dev entry |',
      '| --- | --- | --- |',
      ...d.newUpstream.map(
        (x) => `| \`${cell(x.record)}\` | ${x.route} | \`${cell(x.upstream)}\` |`,
      ),
    );
  } else out.push('None.');
  out.push('', `## Removed upstream (${d.removedUpstream.length})`, '');
  if (d.removedUpstream.length) {
    out.push(
      '| Our record | Kind | models.dev entry | What changed |',
      '| --- | --- | --- | --- |',
      ...d.removedUpstream.map(
        (x) => `| \`${cell(x.record)}\` | ${x.kind} | \`${cell(x.upstream)}\` | ${x.why} |`,
      ),
    );
  } else out.push('None.');
  out.push('');
  return out.join('\n');
}
