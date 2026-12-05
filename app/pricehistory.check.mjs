// Checks the API price history (offers/price-history.js, offers/price-history.json, LiteLLM, MIT),
// the AICostBudget cross-check (offers/aicostbudget.js, CC BY 4.0) and the re-checked Amazon Nova
// and DeepSeek rates offline:
//   node app/pricehistory.check.mjs
// - OpenRouter, routers, plans and resellers of closed models are left out of LiteLLM's keys;
// - a price LiteLLM held for under a day, or 50 times off, is a correction, not history; 0 is unknown;
// - a record is matched to the seller's own key, and a field is kept only at the price we show;
// - the popover line reads 'was $X until <date> (LiteLLM, MIT)' and only beside that price;
// - AICostBudget's latest snapshot is read without retired models, 0 or empty prices;
// - DeepSeek's peak and off-peak rates and Amazon Nova's cache reads are on our sheet.
import assert from 'node:assert/strict';
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import communityFile from './offers/models-dev.json' with { type: 'json' };
import historyFile from './offers/price-history.json' with { type: 'json' };
import { latestPrices, matchApi, parseCsv } from './offers/aicostbudget.js';
import {
  LITELLM,
  buildShown,
  excludedReason,
  fieldSeries,
  historyBuilder,
  historyText,
  ourRecords,
  perMillion,
} from './offers/price-history.js';
import { apiQuote, endpointsFor, priceHistory } from './offers.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

// ---------------------------------------------------------------- LiteLLM history, on a fixture
const tok = (input, output, cached) => ({
  input_cost_per_token: input,
  output_cost_per_token: output,
  ...(cached == null ? {} : { cache_read_input_token_cost: cached }),
});
const v = (entries) => entries;
const versions = [
  [
    '2026-01-01T10:00:00.000Z',
    'c1',
    v({
      sample_spec: { litellm_provider: 'one of https://docs.litellm.ai/docs/providers' },
      'acme-9': { ...tok(1e-6, 4e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'openrouter/acme/acme-9': { ...tok(1e-6, 4e-6), litellm_provider: 'openrouter' },
      'vercel_ai_gateway/acme/acme-9': {
        ...tok(1e-6, 4e-6),
        litellm_provider: 'vercel_ai_gateway',
      },
      'gmi/anthropic/claude-opus-9': { ...tok(5e-6, 25e-6), litellm_provider: 'gmi' },
      'github_copilot/acme-9': { ...tok(1e-6, 4e-6), litellm_provider: 'github_copilot' },
      'host/acme/Acme-9-Open': { ...tok(2e-7, 8e-7), litellm_provider: 'host' },
      'acme-free': { ...tok(0, 0), litellm_provider: 'acme' },
    }),
  ],
  // A typo fixed within the hour: a correction, not a price.
  [
    '2026-02-01T10:00:00.000Z',
    'c2',
    v({
      'acme-9': { ...tok(1e-3, 4e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'host/acme/Acme-9-Open': { ...tok(2e-7, 8e-7), litellm_provider: 'host' },
    }),
  ],
  [
    '2026-02-01T10:30:00.000Z',
    'c3',
    v({
      'acme-9': { ...tok(1e-6, 4e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'host/acme/Acme-9-Open': { ...tok(2e-7, 8e-7), litellm_provider: 'host' },
    }),
  ],
  // The real change: input halves, output halves, cache read unchanged.
  [
    '2026-03-15T09:00:00.000Z',
    'c4',
    v({
      'acme-9': { ...tok(5e-7, 2e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'host/acme/Acme-9-Open': { ...tok(2e-7, 8e-7), litellm_provider: 'host' },
    }),
  ],
  // Off by a factor of 1000 for a week (per-1K typed as per-token), then right again.
  [
    '2026-04-01T09:00:00.000Z',
    'c5',
    v({
      'acme-9': { ...tok(5e-7, 2e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'host/acme/Acme-9-Open': { ...tok(2e-4, 8e-4), litellm_provider: 'host' },
    }),
  ],
  [
    '2026-04-08T09:00:00.000Z',
    'c6',
    v({
      'acme-9': { ...tok(5e-7, 2e-6, 1e-7), litellm_provider: 'acme', mode: 'chat' },
      'host/acme/Acme-9-Open': { ...tok(1.5e-7, 6e-7), litellm_provider: 'host' },
    }),
  ],
];
const builder = historyBuilder();
for (const [at, commit, version] of versions) builder.add(version, at, commit);
const raw = builder.done();

check('LiteLLM: OpenRouter, routers, plans and resold closed models are left out', () => {
  assert.equal(
    excludedReason('openrouter/acme/acme-9', { litellm_provider: 'openrouter' }),
    'openrouter',
  );
  assert.equal(excludedReason('acme/x', { litellm_provider: 'openrouter' }), 'openrouter');
  assert.equal(
    excludedReason('vercel_ai_gateway/x', { litellm_provider: 'vercel_ai_gateway' }),
    'router',
  );
  assert.equal(
    excludedReason('fireworks_ai/accounts/fireworks/routers/x', {
      litellm_provider: 'fireworks_ai',
    }),
    'router',
  );
  assert.equal(
    excludedReason('github_copilot/acme-9', { litellm_provider: 'github_copilot' }),
    'plan',
  );
  assert.equal(
    excludedReason('gmi/anthropic/claude-opus-9', { litellm_provider: 'gmi' }),
    'reseller',
  );
  assert.equal(excludedReason('kyma/gpt-9', { litellm_provider: 'kyma' }), 'reseller');
  // The maker, a cloud selling under its own sheet, and open weights on a host are kept.
  assert.equal(excludedReason('claude-opus-9', { litellm_provider: 'anthropic' }), null);
  assert.equal(excludedReason('azure_ai/gpt-9', { litellm_provider: 'azure_ai' }), null);
  assert.equal(
    excludedReason('us.anthropic.claude-9', { litellm_provider: 'bedrock_converse' }),
    null,
  );
  assert.equal(
    excludedReason('deepinfra/openai/gpt-oss-120b', { litellm_provider: 'deepinfra' }),
    null,
  );
  assert.deepEqual(Object.keys(raw.keys).sort(), ['acme-9', 'host/acme/Acme-9-Open']);
  assert.deepEqual(raw.excluded.openrouter, ['openrouter/acme/acme-9']);
});

check('LiteLLM: per-token prices read per 1M tokens; 0, empty or text is unknown', () => {
  assert.equal(perMillion(3e-6), 3);
  assert.equal(perMillion(1.25e-7), 0.125);
  assert.equal(perMillion('1.5e-6'), 1.5);
  assert.equal(perMillion(0), null);
  assert.equal(perMillion(undefined), null);
  assert.equal(perMillion('n/a'), null);
  assert.equal(raw.keys['acme-free'], undefined, 'a key priced 0/0 has no price');
});

check('LiteLLM: a correction within a day or 50 times off is not history', () => {
  const acme = raw.keys['acme-9'].points;
  assert.deepEqual(
    fieldSeries(acme, 'input').map((x) => [x.from, x.value, x.commit]),
    [
      ['2026-01-01', 1, 'c1'],
      ['2026-03-15', 0.5, 'c4'],
    ],
  );
  assert.deepEqual(
    fieldSeries(acme, 'cachedInput').map((x) => x.value),
    [0.1],
    'unchanged',
  );
  const host = raw.keys['host/acme/Acme-9-Open'].points;
  assert.deepEqual(
    fieldSeries(host, 'input').map((x) => [x.from, x.value]),
    [
      ['2026-01-01', 0.2],
      ['2026-04-08', 0.15],
    ],
  );
});

check('LiteLLM: records match the seller’s own key; only fields at our price are kept', () => {
  const fixtureApi = {
    models: [
      {
        id: 'acme:acme-9',
        modelId: 'acme-9',
        provider: 'acme',
        rates: { input: { value: 0.5 }, cachedInput: { value: 0.1 }, output: { value: 2.5 } },
      },
    ],
  };
  const fixtureEndpoints = {
    endpoints: [
      {
        id: 'host:acme-9-open',
        provider: 'host',
        model: { hfId: 'acme/Acme-9-Open', listedAs: 'Acme-9-Open' },
        in: 0.15,
        cachedIn: null,
        out: 0.6,
      },
    ],
  };
  const shown = buildShown({
    raw,
    apiFile: fixtureApi,
    endpointsFile: fixtureEndpoints,
    communityFile: { api: { models: [] }, endpoints: { endpoints: [] } },
  });
  // Output 2.5 is not LiteLLM's 2: left out (reported), input kept, cache read never changed.
  assert.deepEqual(shown.records['acme:acme-9'].input, [
    ['2026-01-01', 1, 'c1'],
    ['2026-03-15', 0.5, 'c4'],
  ]);
  assert.equal(shown.records['acme:acme-9'].output, undefined);
  assert.equal(shown.records['acme:acme-9'].cachedInput, undefined);
  assert.deepEqual(
    shown.disagree.map((d) => [d.record, d.field, d.ours, d.litellm]),
    [['acme:acme-9', 'output', 2.5, 2]],
  );
  assert.equal(shown.records['host:acme-9-open'].key, 'host/acme/Acme-9-Open');
  assert.deepEqual(shown.counts, { shown: 2, matched: 2, agreeing: 2, kept: 2 });
});

check('LiteLLM: the popover line names the earlier price, the date and the source', () => {
  assert.equal(historyText([['2026-01-01', 1, 'a']]), null, 'no earlier price, no line');
  assert.equal(
    historyText([
      ['2026-01-01', 0.6, 'a'],
      ['2026-10-17', 0.3, 'b'],
    ]),
    'was $0.60 until 2026-10-17 (LiteLLM, MIT)',
  );
  assert.equal(
    historyText([
      ['2025-01-01', 1.2, 'a'],
      ['2026-03-01', 0.00875, 'b'],
      ['2026-10-17', 0.3, 'c'],
    ]),
    'was $0.00875 until 2026-10-17, $1.20 before 2026-03-01 (LiteLLM, MIT)',
  );
});

// ---------------------------------------------------------------- the app file
const shownIds = new Map(
  ourRecords({ apiFile, endpointsFile, communityFile }).map((r) => [r.id, r]),
);

check(
  'price-history.json: LiteLLM, MIT; no reseller key; every series ends at the price we show',
  () => {
    assert.equal(historyFile.source.licence, 'MIT');
    assert.equal(historyFile.source.repo, LITELLM.repo);
    assert.match(historyFile.source.commit, /^[0-9a-f]{40}$/);
    assert.match(historyFile.rights, /LiteLLM.*MIT/);
    const ids = Object.keys(historyFile.records);
    assert.ok(ids.length >= 20, `only ${ids.length} records`);
    for (const [id, r] of Object.entries(historyFile.records)) {
      const ours = shownIds.get(id);
      assert.ok(ours, `${id} is not a record we show`);
      assert.equal(
        excludedReason(r.key, { litellm_provider: r.provider }),
        null,
        `${id}: ${r.key} is left out by the rules`,
      );
      assert.equal(r.kind, ours.kind, id);
      let fields = 0;
      for (const f of ['input', 'cachedInput', 'output']) {
        const s = r[f];
        if (!s) continue;
        fields++;
        assert.ok(s.length >= 2, `${id} ${f}: kept without an earlier price`);
        for (let i = 0; i < s.length; i++) {
          assert.match(s[i][0], /^\d{4}-\d{2}-\d{2}$/, `${id} ${f}`);
          assert.ok(s[i][1] > 0, `${id} ${f}: ${s[i][1]}`);
          if (i) assert.ok(s[i][0] >= s[i - 1][0], `${id} ${f}: dates out of order`);
        }
        assert.ok(
          close(s.at(-1)[1], ours.prices[f]),
          `${id} ${f}: LiteLLM's latest ${s.at(-1)[1]} is not our ${ours.prices[f]}; run npm run prices:history`,
        );
      }
      assert.ok(fields > 0, id);
    }
  },
);

check('price history on screen: beside the standard API rate and the endpoint rate only', () => {
  const [id, r] = Object.entries(historyFile.records).find(
    ([, x]) => x.kind === 'api' && x.input && x.output,
  );
  const q = apiQuote({ modelId: id, requestsPerDay: 100, inputTokens: 1000, outputTokens: 500 });
  assert.equal(q.lines[0].label, 'Input');
  assert.equal(q.lines[0].history[0].text, historyText(r.input));
  assert.match(
    q.lines[0].history[0].text,
    /^was \$\d+\.\d{2,} until \d{4}-\d{2}-\d{2}.* \(LiteLLM, MIT\)$/,
  );
  assert.match(
    q.lines[0].history[0].url,
    /^https:\/\/github\.com\/BerriAI\/litellm\/commit\/[0-9a-f]+$/,
  );
  assert.equal(q.lines.at(-1).history[0].field, 'output');
  // Not beside a price that has moved on since the file was built.
  assert.deepEqual(priceHistory(id, { input: r.input.at(-1)[1] * 2 }), []);
  assert.deepEqual(priceHistory('nobody:nothing', { input: 1 }), []);
  const [eid, er] = Object.entries(historyFile.records).find(([, x]) => x.kind === 'endpoint');
  const row = [...endpointsFile.endpoints, ...communityFile.endpoints.endpoints].find(
    (x) => x.id === eid,
  );
  const e = endpointsFor({ openModelId: row.model.openModelId }).find((x) => x.endpointId === eid);
  assert.deepEqual(
    e.price.history.map((h) => h.field),
    ['input', 'cachedInput', 'output'].filter((f) => er[f]),
  );
});

// ---------------------------------------------------------------- AICostBudget
const CSV = [
  'snapshot_date,provider_id,model_id,model,status,input_price,cached_input_price,output_price,currency,unit,last_verified_at,official_source_url',
  '2026-12-02,anthropic,claude-haiku-4.5,"Claude Haiku 4.5, old",active,9,,9,USD,1M tokens,2026-12-01,https://example.com/a',
  '2026-12-03,anthropic,claude-haiku-4.5,"Claude ""Haiku"" 4.5, latest",active,1.0,0.1,5.0,USD,1M tokens,2026-12-02,https://docs.anthropic.com/pricing',
  '2026-12-03,amazon-nova,nova-2-lite,Nova 2 Lite,active,0.3,0,2.5,USD,1M tokens,2026-12-02,https://pricing.example/aws.json',
  '2026-12-03,deepseek,deepseek-v4-flash,DeepSeek V4 Flash,retired,0.44,0.014,1.32,USD,1M tokens,2026-10-09,https://api-docs.deepseek.com/quick_start/pricing',
  '2026-12-03,openai,tts,TTS,active,15,,,USD,1M characters,2026-12-02,https://example.com/tts',
].join('\r\n');

check('AICostBudget: latest snapshot only; retired, 0 and empty prices are left out', () => {
  const rows = parseCsv(CSV);
  assert.equal(rows.length, 5);
  assert.equal(rows[1].model, 'Claude "Haiku" 4.5, latest');
  const latest = latestPrices(rows);
  assert.equal(latest.date, '2026-12-03');
  assert.deepEqual([...latest.prices.keys()].sort(), [
    'amazon-nova/nova-2-lite',
    'anthropic/claude-haiku-4-5',
  ]);
  const nova = latest.prices.get('amazon-nova/nova-2-lite');
  assert.deepEqual([nova.input, nova.cachedInput, nova.output], [0.3, null, 2.5]);
  const byRecord = matchApi(
    [
      { id: 'anthropic:claude-haiku-4-5', provider: 'anthropic', modelId: 'claude-haiku-4-5' },
      {
        id: 'amazon-nova:amazon.nova-2-lite',
        provider: 'amazon-nova',
        modelId: 'amazon.nova-2-lite',
      },
      { id: 'deepseek:deepseek-v4-flash', provider: 'deepseek', modelId: 'deepseek-v4-flash' },
    ],
    latest,
  );
  assert.deepEqual(
    [...byRecord.keys()],
    ['anthropic:claude-haiku-4-5', 'amazon-nova:amazon.nova-2-lite'],
  );
  assert.equal(
    byRecord.get('anthropic:claude-haiku-4-5').url,
    'https://docs.anthropic.com/pricing',
  );
});

// ---------------------------------------------------------------- re-checked vendor rates
const apiById = (id) => apiFile.models.find((m) => m.id === id);
const PRICE_LIST =
  'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrock/current/us-east-1/index.json';

check('DeepSeek: peak rates on the sheet, off-peak at half (models.dev lists off-peak)', () => {
  for (const [id, input, cached, output] of [
    ['deepseek:deepseek-flash', 0.3, 0.006, 1.2],
    ['deepseek:deepseek-v4-pro', 1.32, 0.044, 3.96],
  ]) {
    const m = apiById(id);
    assert.deepEqual(
      [m.rates.input.value, m.rates.cachedInput.value, m.rates.output.value],
      [input, cached, output],
    );
    for (const f of ['input', 'cachedInput', 'output'])
      assert.ok(close(m.offPeak[f].value, m.rates[f].value / 2), `${id} off-peak ${f}`);
  }
});

check(
  'Amazon Nova: cache reads from the AWS Price List; Nova 2 Lite in-region beside global',
  () => {
    const lite = apiById('amazon-nova:amazon.nova-2-lite');
    assert.equal(lite.pricingScope, 'Global cross-region inference');
    assert.deepEqual(
      [lite.rates.input.value, lite.rates.cachedInput.value, lite.rates.output.value],
      [0.3, 0.075, 2.5],
    );
    assert.equal(lite.rates.cachedInput.status, 'sourced');
    assert.equal(lite.rates.cachedInput.source, PRICE_LIST);
    assert.deepEqual(
      [
        lite.regionalRates.input.value,
        lite.regionalRates.cachedInput.value,
        lite.regionalRates.output.value,
      ],
      [0.33, 0.0825, 2.75],
    );
    for (const [id, cached] of [
      ['amazon-nova:amazon.nova-premier', 0.625],
      ['amazon-nova:amazon.nova-pro', 0.2],
      ['amazon-nova:amazon.nova-lite', 0.015],
      ['amazon-nova:amazon.nova-micro', 0.00875],
    ]) {
      const c = apiById(id).rates.cachedInput;
      assert.deepEqual(
        [c.value, c.status, c.source, c.checked],
        [cached, 'sourced', PRICE_LIST, '2026-12-04'],
        id,
      );
    }
  },
);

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
