// Checks the models.dev community source (offers/models-dev.js, offers/models-dev.json) offline:
//   node app/modelsdev.check.mjs
// On a small fixture shaped like models.dev's api.json and models.json, then on the snapshot the
// app loads:
// - OpenRouter, and any provider whose data names it, gives nothing;
// - vendor values win over models.dev, which fills only models and limits we don't have;
// - every community value is labelled, with its licence;
// - a value models.dev leaves out or writes as 0 is null (unknown), never 0;
// - long-context tiers map to bands, lowest first, and a prompt pays the highest it passes;
// - the diff reports prices that differ and models new or removed upstream, and changes nothing.
import assert from 'node:assert/strict';
import communityFile from './offers/models-dev.json' with { type: 'json' };
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import {
  buildCommunity,
  diffMarkdown,
  diffUpstream,
  mergeApiModels,
  mergeEndpoints,
} from './offers/models-dev.js';
import { apiModels, apiQuote, endpointsFor, longContextBand } from './offers.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const LABEL = /^source: models\.dev \(community, MIT\), last_updated \S+/;
const CHECKED = '2026-12-04';

// ---------------------------------------------------------------- fixture
const chat = (extra) => ({
  attachment: false,
  reasoning: false,
  tool_call: true,
  modalities: { input: ['text'], output: ['text'] },
  open_weights: false,
  release_date: '2026-10-01',
  last_updated: '2026-11-01',
  ...extra,
});
const md = {
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    api: 'https://openrouter.ai/api/v1',
    npm: '@openrouter/ai-sdk-provider',
    doc: 'https://openrouter.ai/models',
    models: {
      'acme/acme-1': chat({
        name: 'Acme 1',
        open_weights: true,
        canonical_model_id: 'acme/acme-1',
        cost: { input: 0.01, output: 0.02 },
        limit: { context: 131072, output: 8192 },
      }),
    },
  },
  // Its own entry looks clean; one model says it is served through OpenRouter.
  resold: {
    id: 'resold',
    name: 'Resold Inference',
    api: 'https://api.resold.example/v1',
    npm: '@ai-sdk/openai-compatible',
    doc: 'https://resold.example/docs',
    models: {
      'acme-1': chat({
        name: 'Acme 1',
        open_weights: true,
        canonical_model_id: 'acme/acme-1',
        cost: { input: 0.02, output: 0.04 },
        limit: { context: 131072, output: 8192 },
        provider: { npm: '@openrouter/ai-sdk-provider' },
      }),
    },
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    npm: '@ai-sdk/openai',
    doc: 'https://platform.openai.com/docs/models',
    models: {
      // We price it from the vendor: models.dev's 10/50 must not replace 8/40.
      'gpt-9': chat({
        name: 'GPT-9',
        cost: { input: 10, output: 50, cache_read: 1, cache_write: 12.5 },
        limit: { context: 1000000, output: 64000 },
      }),
      // Not priced by us: a community record. Cache read written as 0, output limit 0.
      'gpt-9-mini': chat({
        name: 'GPT-9 Mini',
        knowledge: '2026-06-30',
        cost: {
          input: 0.5,
          output: 2,
          cache_read: 0,
          tiers: [{ input: 1, output: 4, tier: { type: 'context', size: 200000 } }],
        },
        limit: { context: 400000, output: 0 },
        last_updated: '2026-11-15',
      }),
      'gpt-9-mini-latest': chat({
        name: 'GPT-9 Mini (latest)',
        cost: { input: 0.5, output: 2 },
        limit: { context: 400000 },
      }),
      'gpt-1': chat({ name: 'GPT-1', status: 'deprecated', cost: { input: 1, output: 2 } }),
      // A subscription-style entry: 0 and 0 is no price at all.
      'gpt-9-free': chat({ name: 'GPT-9 Free', cost: { input: 0, output: 0 } }),
    },
  },
  acme: {
    id: 'acme',
    name: 'Acme',
    api: 'https://api.acme.example/v1',
    npm: '@ai-sdk/openai-compatible',
    doc: 'https://acme.example/docs',
    models: {
      'acme-1': chat({
        name: 'Acme 1',
        open_weights: true,
        cost: {
          input: 0.2,
          output: 0.8,
          cache_write: 0,
          tiers: [
            { input: 0.6, output: 2.4, tier: { type: 'context', size: 128000 } },
            { input: 0.4, output: 1.6, tier: { type: 'context', size: 32000 } },
          ],
        },
        limit: { context: 256000, output: 32000 },
        release_date: '2026-10-01',
        last_updated: '2026-10-10',
      }),
    },
  },
  host: {
    id: 'host',
    name: 'Host Inference',
    api: 'https://api.host.example/v1',
    npm: '@ai-sdk/openai-compatible',
    doc: 'https://host.example/docs',
    models: {
      'acme/acme-1': chat({
        name: 'Acme 1',
        open_weights: true,
        canonical_model_id: 'acme/acme-1',
        cost: { input: 0.1, output: 0.3 },
        limit: { context: 131072, output: 8192 },
        last_updated: '2026-11-20',
      }),
    },
  },
  togetherai: {
    id: 'togetherai',
    name: 'Together AI',
    npm: '@ai-sdk/togetherai',
    doc: 'https://docs.together.ai/docs/serverless-models',
    models: {
      'acme/Acme-1': chat({
        name: 'Acme 1',
        open_weights: true,
        canonical_model_id: 'acme/acme-1',
        cost: { input: 0.15, output: 0.5 },
        limit: { context: 262144, output: 8192 },
      }),
    },
  },
};
const labModels = {
  'acme/acme-1': {
    id: 'acme/acme-1',
    name: 'Acme 1',
    weights: [{ label: 'Hugging Face', url: 'https://huggingface.co/acme/Acme-1' }],
  },
};
const vendorFact = (value, unit = 'USD per 1M tokens') => ({
  value,
  unit,
  source: 'https://openai.example/pricing',
  checked: '2026-12-02',
  status: value == null ? 'unknown' : 'sourced',
});
const fixtureApi = {
  providers: [{ id: 'openai', name: 'OpenAI API', vendor: 'OpenAI' }],
  models: [
    {
      id: 'openai:gpt-9',
      modelId: 'gpt-9',
      name: 'GPT-9',
      provider: 'openai',
      vendor: 'OpenAI',
      status: 'current',
      rates: { input: vendorFact(8), cachedInput: vendorFact(0.8), output: vendorFact(40) },
      cacheWrites: [],
      longContext: null,
      contextLimit: vendorFact(null, 'tokens'),
      maxOutput: vendorFact(128000, 'tokens'),
    },
  ],
};
const fixtureEndpoints = {
  sources: { together: { url: 'https://www.together.ai/pricing', checked: '2026-12-02' } },
  providers: [{ id: 'together', name: 'Together AI (serverless)' }],
  models: [
    {
      openModelId: 'acme-1',
      catalogId: 'acme1',
      hfId: 'acme/Acme-1',
      name: 'Acme-1',
      endpoints: 1,
    },
  ],
  endpoints: [
    {
      id: 'together:acme-1',
      provider: 'together',
      model: { openModelId: 'acme-1', catalogId: 'acme1', hfId: 'acme/Acme-1', name: 'Acme-1' },
      via: ['direct'],
      in: 0.12,
      cachedIn: null,
      out: 0.5,
      priceStatus: 'sourced',
      contextLimit: null,
      src: { price: 'together', context: 'together', start: 'together' },
    },
  ],
};
const fixtureCatalog = { models: [{ id: 'acme1', repo: 'acme/Acme-1' }] };
const input = {
  md,
  labModels,
  apiFile: fixtureApi,
  endpointsFile: fixtureEndpoints,
  catalog: fixtureCatalog,
  checked: CHECKED,
};
const built = buildCommunity(input);
const apiById = (id) => built.api.models.find((m) => m.id === id);

/** Every fact ({value, status}) in a record, with its path. */
function facts(obj, path = '', out = []) {
  if (Array.isArray(obj)) obj.forEach((x, i) => facts(x, `${path}[${i}]`, out));
  else if (obj && typeof obj === 'object') {
    if ('value' in obj && 'status' in obj) out.push([path, obj]);
    for (const [k, v] of Object.entries(obj)) facts(v, `${path}.${k}`, out);
  }
  return out;
}

// ---------------------------------------------------------------- OpenRouter
check('OpenRouter is excluded, and so is a provider whose data names it', () => {
  assert.deepEqual(
    built.excluded.openRouter.map((x) => x.provider),
    ['openrouter', 'resold'],
  );
  const upstreams = [
    ...built.api.models.map((m) => m.upstream),
    ...built.endpoints.endpoints.map((e) => e.upstream),
    ...Object.values(built.matched.api),
    ...Object.values(built.matched.endpoints),
  ];
  for (const u of upstreams) assert.doesNotMatch(u, /^(openrouter|resold)\//, u);
  // The cheapest Acme 1 prices (0.01, 0.02) are OpenRouter's: the cheapest left is the host's.
  const rows = built.endpoints.endpoints.filter((e) => e.model.hfId === 'acme/Acme-1');
  assert.deepEqual(
    rows.map((e) => [e.provider, e.in, e.out]),
    [['host', 0.1, 0.3]],
  );
});

check('snapshot: OpenRouter left out, nothing in a community record names it', () => {
  assert.ok(communityFile.excluded.openRouter.some((x) => x.provider === 'openrouter'));
  const left = new Set(communityFile.excluded.openRouter.map((x) => x.provider));
  for (const r of [...communityFile.api.models, ...communityFile.endpoints.endpoints]) {
    assert.ok(!left.has(r.upstream.split('/')[0]), r.id);
    assert.doesNotMatch(JSON.stringify(r), /openrouter/i, r.id);
  }
});

// ---------------------------------------------------------------- vendor first
check('vendor values win: a priced model or endpoint is never a community record', () => {
  assert.equal(apiById('openai:gpt-9'), undefined);
  assert.equal(built.matched.api['openai:gpt-9'], 'openai/gpt-9');
  const merged = mergeApiModels(fixtureApi.models, built);
  const gpt9 = merged.find((m) => m.id === 'openai:gpt-9');
  assert.deepEqual(gpt9.rates, fixtureApi.models[0].rates);
  assert.deepEqual(gpt9.maxOutput, fixtureApi.models[0].maxOutput, 'a vendor limit stays');
  // Only the limit the vendor left unknown is filled, and labelled as community data.
  assert.equal(gpt9.contextLimit.value, 1000000);
  assert.equal(gpt9.contextLimit.status, 'community');
  assert.match(gpt9.contextLimit.note, LABEL);
  // A stale community record for a model the vendor file now prices is dropped at merge.
  const stale = { ...apiById('openai:gpt-9-mini'), id: 'openai:gpt-9-x', modelId: 'gpt-9' };
  const again = mergeApiModels(fixtureApi.models, { api: { models: [stale] } });
  assert.deepEqual(
    again.map((m) => m.id),
    ['openai:gpt-9'],
  );
  // Endpoints: Together's own row keeps its price; its unknown context limit is filled.
  assert.ok(!built.endpoints.endpoints.some((e) => e.provider === 'together'));
  const eps = mergeEndpoints(fixtureEndpoints, built);
  const together = eps.endpoints.find((e) => e.id === 'together:acme-1');
  assert.deepEqual([together.in, together.out, together.priceStatus], [0.12, 0.5, 'sourced']);
  assert.equal(together.contextLimit, 262144);
  assert.equal(together.contextStatus, 'community');
  assert.equal(eps.sources.together, fixtureEndpoints.sources.together);
  assert.equal(eps.models.find((m) => m.openModelId === 'acme-1').endpoints, 2);
});

check('colliding endpoint provider id keeps its qualified provider record through merge', () => {
  const collidingMd = {
    ...md,
    liquid: {
      id: 'liquid',
      name: 'Liquid Inference',
      api: 'https://api.liquidinference.example/v1',
      npm: '@ai-sdk/openai-compatible',
      doc: 'https://liquidinference.example/docs',
      models: {
        'acme/acme-1': chat({
          name: 'Acme 1',
          open_weights: true,
          canonical_model_id: 'acme/acme-1',
          cost: { input: 0.09, output: 0.27 },
          limit: { context: 131072, output: 8192 },
          last_updated: '2026-11-22',
        }),
      },
    },
  };
  const collidingEndpoints = {
    ...fixtureEndpoints,
    providers: [...fixtureEndpoints.providers, { id: 'liquid', name: 'Liquid AI' }],
  };
  const community = buildCommunity({
    ...input,
    md: collidingMd,
    endpointsFile: collidingEndpoints,
  });
  const ep = community.endpoints.endpoints.find(
    (e) => e.id === 'liquid.models-dev:acme-1:models.dev',
  );
  assert.ok(ep, 'colliding models.dev provider emits a qualified endpoint');
  assert.equal(ep.provider, 'liquid.models-dev');
  assert.equal(
    community.endpoints.providers.find((p) => p.id === 'liquid'),
    undefined,
    'colliding models.dev provider must not reuse the vendor id',
  );
  assert.deepEqual(
    community.endpoints.providers.find((p) => p.id === 'liquid.models-dev'),
    {
      id: 'liquid.models-dev',
      name: 'Liquid Inference',
      policy: null,
      origin: 'models.dev',
    },
  );
  const merged = mergeEndpoints(collidingEndpoints, community);
  const byId = new Map(merged.providers.map((p) => [p.id, p]));
  assert.equal(byId.get('liquid')?.name, 'Liquid AI');
  assert.equal(byId.get('liquid.models-dev')?.name, 'Liquid Inference');
  assert.equal(merged.sources[ep.src.start]?.url, 'https://liquidinference.example/docs');
  for (const row of merged.endpoints) {
    assert.ok(byId.has(row.provider), `${row.id} references a merged provider`);
  }
});

check('snapshot: every vendor rate reaches the app unchanged', () => {
  // On the snapshot's own day, so an announced price change has not replaced the sheet's rates.
  const today = apiFile.snapshot;
  const shown = new Map(apiModels({ includeOlder: true, today }).map((m) => [m.id, m]));
  for (const m of apiFile.models) {
    const s = shown.get(m.id);
    const pc = m.priceChange;
    // An intro price (import.mjs: priceChange.kind 'intro_end', introUntil) is shown as the
    // vendor's rate plus a note naming its last day and the regular rate after it.
    const intro = pc?.kind === 'intro_end' && today < pc.effective;
    for (const k of ['input', 'cachedInput', 'output']) {
      const after = k === 'cachedInput' && pc?.cachedInput?.value == null ? m.rates[k] : pc?.[k];
      const { note, ...rate } = s[k];
      const { note: vendorNote, ...vendorRate } = m.rates[k];
      assert.deepEqual(rate, vendorRate, `${m.id} ${k}`);
      assert.equal(
        note,
        intro && after?.value != null
          ? `intro price until ${pc.introUntil}; $${after.value} ${apiFile.unit} from ${pc.effective}`
          : vendorNote,
        `${m.id} ${k} note`,
      );
      assert.deepEqual(s.regular?.[k] ?? null, intro ? after : null, `${m.id} regular ${k}`);
    }
    assert.deepEqual(
      s.promo,
      intro ? { kind: 'intro', until: pc.introUntil, from: pc.effective } : null,
      m.id,
    );
    assert.equal(s.origin, 'vendor');
  }
  const rows = new Map(endpointsFile.endpoints.map((e) => [e.id, e]));
  const seen = new Set();
  for (const m of endpointsFile.models)
    for (const e of endpointsFor({ openModelId: m.openModelId })) {
      const r = rows.get(e.endpointId);
      if (!r) continue;
      seen.add(e.endpointId);
      // The provider's own sheet first; the Hugging Face router's price where the sheet has none.
      const router =
        (r.in == null || r.out == null) &&
        r.hfRouterPrice?.in != null &&
        r.hfRouterPrice?.out != null;
      const want = router
        ? [r.hfRouterPrice.in, r.hfRouterPrice.out, null]
        : [r.in, r.out, r.cachedIn];
      assert.deepEqual([e.price.in, e.price.out, e.price.cachedIn], want, e.endpointId);
      assert.notEqual(e.price.status, 'community', e.endpointId);
    }
  assert.equal(seen.size, endpointsFile.endpoints.length);
  const mergedSnapshot = mergeEndpoints(endpointsFile, communityFile);
  const mergedProviderIds = new Set(mergedSnapshot.providers.map((p) => p.id));
  for (const row of mergedSnapshot.endpoints) {
    assert.ok(mergedProviderIds.has(row.provider), `${row.id} references a merged provider`);
  }
});

// ---------------------------------------------------------------- labels
check('community values are labelled, with their licence and date', () => {
  const mini = apiById('openai:gpt-9-mini');
  assert.equal(mini.origin, 'models.dev');
  assert.equal(mini.vendor, 'OpenAI');
  for (const [path, f] of facts(mini)) {
    assert.equal(f.licence, 'MIT', path);
    assert.equal(f.source, 'https://models.dev/api.json', path);
    assert.equal(f.checked, CHECKED, path);
    assert.equal(f.note, 'source: models.dev (community, MIT), last_updated 2026-11-15', path);
    assert.equal(f.status, f.value == null ? 'unknown' : 'community', path);
  }
  assert.equal(mini.knowledgeCutoff.value, '2026-06-30');
  assert.equal(mini.releaseDate.value, '2026-10-01');
  assert.deepEqual(mini.modalities.value, { input: ['text'], output: ['text'] });
  assert.equal(mini.openWeights.value, false);
  // One record per name: the '-latest' alias gives way; deprecated and unpriced models stay out.
  assert.deepEqual(
    built.api.models.map((m) => m.id),
    ['acme:acme-1', 'openai:gpt-9-mini'],
  );
  const host = built.endpoints.endpoints[0];
  assert.equal(host.priceStatus, 'community');
  assert.match(host.priceNote, LABEL);
  assert.equal(built.endpoints.sources['models.dev'].licence, 'MIT');
});

check('snapshot: community values in the app carry the label', () => {
  const community = apiModels({ includeOlder: true }).filter((m) => m.origin === 'models.dev');
  assert.ok(community.length > 0);
  for (const m of community)
    for (const [path, f] of facts(m))
      if (f.status === 'community') {
        assert.match(f.note, LABEL, `${m.id}${path}`);
        assert.equal(f.licence, 'MIT', `${m.id}${path}`);
      }
  const q = apiQuote({
    modelId: community[0].id,
    requestsPerDay: 1,
    inputTokens: 10,
    outputTokens: 10,
  });
  for (const l of q.lines) if (l.amount != null) assert.match(l.note, LABEL, l.label);
  const rows = communityFile.endpoints.endpoints;
  assert.ok(rows.length > 0);
  const e = endpointsFor({ openModelId: rows[0].model.openModelId }).find(
    (x) => x.endpointId === rows[0].id,
  );
  assert.equal(e.price.status, 'community');
  assert.match(e.price.note, LABEL);
  assert.equal(e.priceFacts.out.licence, 'MIT');
});

// ---------------------------------------------------------------- unknown is null
check('a missing or 0 value is null (unknown), never 0', () => {
  const mini = apiById('openai:gpt-9-mini');
  assert.equal(mini.rates.cachedInput.value, null, 'cache_read: 0');
  assert.equal(mini.rates.cachedInput.status, 'unknown');
  assert.equal(mini.maxOutput.value, null, 'limit.output: 0');
  assert.equal(mini.maxOutput.status, 'unknown');
  assert.deepEqual(mini.cacheWrites, [], 'no cache_write');
  assert.deepEqual(apiById('acme:acme-1').cacheWrites, [], 'cache_write: 0');
  assert.equal(apiById('openai:gpt-9-free'), undefined, '0 and 0 is no price');
  assert.equal(built.endpoints.endpoints[0].cachedIn, null);
});

check('snapshot: no community price or limit is 0', () => {
  for (const m of communityFile.api.models)
    for (const [path, f] of facts(m)) assert.notEqual(f.value, 0, `${m.id}${path}`);
  for (const e of communityFile.endpoints.endpoints)
    for (const k of ['in', 'cachedIn', 'out', 'contextLimit']) assert.notEqual(e[k], 0, e.id);
});

// ---------------------------------------------------------------- long context
check('long-context tiers: bands lowest first; a prompt pays the highest it passes', () => {
  const mini = apiById('openai:gpt-9-mini');
  assert.equal(mini.longContext.thresholdInputTokens, 200000);
  assert.equal(mini.longContext.compare, 'gt');
  assert.deepEqual([mini.longContext.input.value, mini.longContext.output.value], [1, 4]);
  assert.equal(mini.longContext.cachedInput.value, null);
  assert.equal(mini.longContextBands, undefined, 'one tier is the single band');
  const acme = apiById('acme:acme-1');
  assert.deepEqual(
    acme.longContextBands.map((b) => [b.thresholdInputTokens, b.input.value, b.output.value]),
    [
      [32000, 0.4, 1.6],
      [128000, 0.6, 2.4],
    ],
  );
  assert.equal(acme.longContext, acme.longContextBands[0]);
  assert.equal(longContextBand(acme, 32000), null, 'exactly the threshold is standard');
  assert.equal(longContextBand(acme, 32001).input.value, 0.4);
  assert.equal(longContextBand(acme, 128001).input.value, 0.6);
  assert.equal(longContextBand(mini, 250000).output.value, 4);
  assert.equal(longContextBand(mini, null), null);
});

check('snapshot: a quote past the top context tier pays the top band', () => {
  const m = communityFile.api.models.find((x) => x.longContextBands);
  assert.ok(m, 'a community model with several context tiers');
  const top = m.longContextBands.at(-1);
  const low = m.longContextBands[0];
  const quote = (inputTokens) =>
    apiQuote({ modelId: m.id, requestsPerDay: 1, inputTokens, outputTokens: 10 });
  const past = quote(top.thresholdInputTokens + 1);
  assert.equal(past.band, 'long_context');
  assert.equal(past.lines[0].rate, top.input.value);
  assert.equal(past.lines.at(-1).rate, top.output.value);
  assert.equal(quote(low.thresholdInputTokens + 1).lines[0].rate, low.input.value);
  assert.equal(quote(low.thresholdInputTokens).lines[0].rate, m.rates.input.value);
});

// ---------------------------------------------------------------- the diff
check('diff: prices that differ, new and removed upstream; nothing is changed', () => {
  const before = JSON.stringify([fixtureApi, fixtureEndpoints]);
  const previous = {
    api: { models: [{ id: 'acme:acme-0', upstream: 'acme/acme-0' }] },
    endpoints: { endpoints: [] },
    matched: { api: {}, endpoints: {} },
  };
  const d = diffUpstream({ ...input, previous });
  assert.equal(JSON.stringify([fixtureApi, fixtureEndpoints]), before);
  const row = (record, field) => d.prices.find((p) => p.record === record && p.field === field);
  assert.deepEqual(
    [row('openai:gpt-9', 'input').ours, row('openai:gpt-9', 'input').theirs],
    [8, 10],
  );
  assert.deepEqual(
    [row('openai:gpt-9', 'output').ours, row('openai:gpt-9', 'output').theirs],
    [40, 50],
  );
  assert.equal(row('openai:gpt-9', 'cached input').theirs, 1);
  assert.deepEqual(
    [row('together:acme-1', 'input').ours, row('together:acme-1', 'input').theirs],
    [0.12, 0.15],
  );
  assert.equal(row('together:acme-1', 'output'), undefined, 'same price: not listed');
  assert.deepEqual(
    d.newUpstream.map((x) => x.record),
    ['acme:acme-1', 'host:acme-1:models.dev', 'openai:gpt-9-mini'],
  );
  assert.deepEqual(
    d.removedUpstream.map((x) => [x.record, x.why]),
    [['acme:acme-0', 'no longer listed']],
  );
  // Already in the snapshot: not new any more.
  const d2 = diffUpstream({ ...input, previous: built });
  assert.deepEqual(d2.newUpstream, []);
  const text = diffMarkdown(d);
  assert.match(text, /## Prices that differ \(\d+\)/);
  assert.match(text, /## New upstream \(3\)/);
  assert.match(text, /## Removed upstream \(1\)/);
});

check('diff: AICostBudget as a second opinion; ours flagged only when it differs from both', () => {
  const withOffPeak = {
    ...fixtureApi,
    models: fixtureApi.models.map((m) => ({ ...m, offPeak: { output: vendorFact(50) } })),
  };
  const aicost = {
    date: '2026-12-03',
    byRecord: new Map([
      [
        'openai:gpt-9',
        {
          input: 12,
          cachedInput: 0.8,
          output: 40,
          url: 'https://openai.com/api/pricing/',
          verified: '2026-12-02',
        },
      ],
    ]),
  };
  const d = diffUpstream({ ...input, apiFile: withOffPeak, previous: built, aicost });
  const row = (field) => d.prices.find((p) => p.record === 'openai:gpt-9' && p.field === field);
  // Input: 8 against models.dev 10 and AICostBudget 12.
  assert.deepEqual([row('input').ours, row('input').theirs, row('input').aicost], [8, 10, 12]);
  assert.equal(row('input').both, true);
  assert.equal(row('input').flag, 'differs from both');
  // Cached input and output: AICostBudget agrees with ours; models.dev's output is our off-peak rate.
  assert.equal(row('cached input').both, false);
  assert.equal(row('cached input').flag, 'AICostBudget agrees with ours');
  assert.equal(row('output').flag, 'AICostBudget agrees with ours; models.dev = our off-peak rate');
  const text = diffMarkdown(d);
  assert.match(text, /## Ours differs from both \(1\)/);
  assert.match(
    text,
    /\| `openai:gpt-9` \| input \| 8 \| 10 \| 12 \| https:\/\/openai\.com\/api\/pricing\/ \(2026-12-02\) \|/,
  );
  assert.match(text, /AICostBudget LLM API Price History.*CC BY 4\.0.*snapshot 2026-12-03/);
  // An endpoint is never in AICostBudget: its cell says so rather than 'unknown'.
  assert.match(text, /\| `together:acme-1` \| input \| 0\.12 \| 0\.15 \| — \|/);
  // Without AICostBudget the rows are the models.dev ones, as before.
  const plain = diffUpstream({ ...input, previous: built });
  assert.ok(plain.prices.every((p) => p.aicost === undefined && !p.both));
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}
console.log(`${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exitCode = 1;
