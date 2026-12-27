// Offline regression checks for app/offers/router-refresh.mjs:
//   node app/router-refresh.check.mjs
// Verifies that empty, malformed, unmatched, truncated, or unpriced Hugging Face router responses
// fail closed (throw / exit non-zero) without mutating inputs, advancing sources.hf.checked, or
// rewriting endpoints.json, while valid single- and multi-sample responses update cleanly.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import {
  MIN_LISTED_SHARE,
  fetchRouterReading,
  parseArgs,
  parseRouterReading,
  refreshRouter,
  withRouterReadings,
} from './offers/router-refresh.mjs';

const SCRIPT = fileURLToPath(new URL('./offers/router-refresh.mjs', import.meta.url));
const REAL_ENDPOINTS = fileURLToPath(new URL('./offers/endpoints.json', import.meta.url));

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

function makeSnapshot({ checked = '2026-12-08', snapshot = '2026-12-02', endpoints } = {}) {
  return {
    snapshot,
    sources: {
      hf: {
        url: 'https://router.huggingface.co/v1/models',
        checked,
        label: 'Hugging Face router model list',
      },
      together: {
        url: 'https://www.together.ai/pricing',
        checked: snapshot,
        label: 'Together pricing',
      },
    },
    endpoints: endpoints ?? [
      {
        id: 'nebius:m1:hf',
        provider: 'nebius',
        model: { openModelId: 'm1', catalogId: 'm1', hfId: 'org/model-1', name: 'Model 1' },
        via: ['hf-router'],
        in: 0.5,
        cachedIn: 0.1,
        out: 1.5,
        measured: { ttftMs: 400, tps: 100, samples: [[snapshot, 100, 400]] },
        hfRouterPrice: null,
        src: { price: 'hf', measured: 'hf' },
        routerChecked: checked,
      },
      {
        id: 'fireworks:m2',
        provider: 'fireworks',
        model: { openModelId: 'm2', catalogId: 'm2', hfId: 'org/model-2', name: 'Model 2' },
        via: ['direct', 'hf-router'],
        in: 0.8,
        cachedIn: null,
        out: 2.0,
        measured: { ttftMs: 300, tps: 120 },
        hfRouterPrice: { in: 0.8, out: 2.0 },
        src: { price: 'together', measured: 'hf' },
        routerChecked: checked,
      },
      {
        id: 'groq:m3',
        provider: 'groq',
        model: { openModelId: 'm3', catalogId: 'm3', hfId: 'org/model-3', name: 'Model 3' },
        via: ['direct', 'hf-router'],
        in: null,
        cachedIn: null,
        out: null,
        measured: null,
        hfRouterPrice: { in: 0.6, out: 0.9 },
        src: { price: 'together', measured: 'hf' },
        routerChecked: checked,
      },
      {
        id: 'together:m4:hf',
        provider: 'together',
        model: { openModelId: 'm4', catalogId: 'm4', hfId: 'org/model-4', name: 'Model 4' },
        via: ['hf-router'],
        in: 1.0,
        cachedIn: null,
        out: 3.0,
        measured: { ttftMs: 500, tps: 80, samples: [[snapshot, 80, 500]] },
        hfRouterPrice: null,
        src: { price: 'hf', measured: 'hf' },
        routerChecked: snapshot,
      },
      {
        id: 'together:direct-only',
        provider: 'together',
        model: { openModelId: 'm5', catalogId: 'm5', hfId: 'org/model-5', name: 'Model 5' },
        via: ['direct'],
        in: 2.0,
        cachedIn: null,
        out: 6.0,
        measured: null,
        hfRouterPrice: null,
        src: { price: 'together' },
      },
    ],
  };
}

function makeBody(entries) {
  return {
    object: 'list',
    data: entries.map(([id, providers]) => ({ id, providers })),
  };
}

function mockResponse(body, { ok = true, status = 200, jsonError = null } = {}) {
  return {
    ok,
    status,
    async json() {
      if (jsonError) throw jsonError;
      return body;
    },
  };
}

check('parseRouterReading rejects malformed payloads and empty listings', () => {
  for (const bad of [
    null,
    undefined,
    'bad',
    42,
    true,
    [],
    {},
    { data: null },
    { data: 'bad' },
    { data: {} },
    { data: 123 },
  ]) {
    assert.throws(() => parseRouterReading(bad), /expected a JSON object with a data array/);
  }
  for (const bad of [
    { data: [null] },
    { data: ['bad'] },
    { data: [[]] },
    { data: [{}] },
    { data: [{ id: '', providers: [] }] },
    { data: [{ id: '   ', providers: [] }] },
    { data: [{ id: 123, providers: [] }] },
  ]) {
    assert.throws(() => parseRouterReading(bad), /model object with an id/);
  }
  for (const bad of [
    { data: [{ id: 'org/m1', providers: null }] },
    { data: [{ id: 'org/m1', providers: 'bad' }] },
    { data: [{ id: 'org/m1', providers: {} }] },
  ]) {
    assert.throws(() => parseRouterReading(bad), /expected providers array/);
  }
  for (const bad of [
    { data: [{ id: 'org/m1', providers: [null] }] },
    { data: [{ id: 'org/m1', providers: ['nebius'] }] },
    { data: [{ id: 'org/m1', providers: [{}] }] },
    { data: [{ id: 'org/m1', providers: [{ provider: ' ' }] }] },
  ]) {
    assert.throws(() => parseRouterReading(bad), /object with a provider id/);
  }
  for (const empty of [
    { data: [] },
    { data: [{ id: 'org/m1', providers: [] }] },
    { data: [{ id: 'org/m1' }] },
  ]) {
    assert.throws(() => parseRouterReading(empty), /0 provider listings/);
  }

  const parsed = parseRouterReading({
    data: [
      { id: 'org/no-providers' },
      {
        id: 'org/model-1',
        providers: [{ provider: 'nebius', throughput: 150, pricing: { input: 0.4, output: 1.2 } }],
      },
    ],
  });
  assert.equal(parsed.size, 1);
  assert.equal(parsed.get('org/model-1|nebius').throughput, 150);
});

check('withRouterReadings rejects bad inputs, unmatched, truncated, and unpriced responses', () => {
  const today = '2026-12-26';
  const base = makeSnapshot();
  const before = structuredClone(base);

  const validReading = parseRouterReading(
    makeBody([
      [
        'org/model-1',
        [{ provider: 'nebius', throughput: 140, pricing: { input: 0.45, output: 1.35 } }],
      ],
    ]),
  );

  for (const badBase of [null, [], {}, { endpoints: null }]) {
    assert.throws(() => withRouterReadings(badBase, [validReading], today), /endpoints snapshot/);
  }
  for (const badToday of [null, '', '2026/12/26', 'today']) {
    assert.throws(() => withRouterReadings(base, [validReading], badToday), /YYYY-MM-DD/);
  }
  for (const badShare of [0, -0.5, 1.5, NaN, Infinity, '0.25']) {
    assert.throws(
      () => withRouterReadings(base, [validReading], today, { minListedShare: badShare }),
      /invalid minListedShare/,
    );
  }
  for (const badReadings of [null, [], [new Map()], [{}]]) {
    assert.throws(() => withRouterReadings(base, badReadings, today), /HF router:/);
  }

  const unmatched = parseRouterReading(
    makeBody([
      [
        'unknown/model',
        [{ provider: 'unknown', throughput: 100, pricing: { input: 1, output: 2 } }],
      ],
    ]),
  );
  assert.throws(
    () => withRouterReadings(base, [unmatched], today),
    /reading 1 matched 0 of 4 tracked endpoints/,
  );

  // Truncated response: 10 previously listed endpoints, only 2 matched (< ceil(10 * 0.25) = 3).
  const tenTracked = makeSnapshot({
    endpoints: Array.from({ length: 10 }, (_, i) => ({
      id: `nebius:m${i}:hf`,
      provider: 'nebius',
      model: { openModelId: `m${i}`, catalogId: `m${i}`, hfId: `org/m-${i}`, name: `M${i}` },
      via: ['hf-router'],
      in: 0.5,
      cachedIn: null,
      out: 1.5,
      measured: { ttftMs: 400, tps: 100, samples: [['2026-12-02', 100, 400]] },
      hfRouterPrice: null,
      src: { price: 'hf', measured: 'hf' },
      routerChecked: '2026-12-08',
    })),
  });
  const tenBefore = structuredClone(tenTracked);
  const partialTwo = parseRouterReading(
    makeBody([
      ['org/m-0', [{ provider: 'nebius', throughput: 110, pricing: { input: 0.5, output: 1.5 } }]],
      ['org/m-1', [{ provider: 'nebius', throughput: 120, pricing: { input: 0.5, output: 1.5 } }]],
    ]),
  );
  assert.throws(
    () => withRouterReadings(tenTracked, [partialTwo], today),
    /reading 1 matched only 2 of 10 tracked endpoints \(expected at least 3/,
  );
  assert.deepEqual(tenTracked, tenBefore);

  // Second reading in a multi-sample run cannot silently mask a collapse.
  const fullTen = parseRouterReading(
    makeBody(
      Array.from({ length: 10 }, (_, i) => [
        `org/m-${i}`,
        [{ provider: 'nebius', throughput: 110, pricing: { input: 0.5, output: 1.5 } }],
      ]),
    ),
  );
  assert.throws(
    () => withRouterReadings(tenTracked, [fullTen, partialTwo], today),
    /reading 2 matched only 2 of 10 tracked endpoints/,
  );

  // Non-positive, non-finite, non-numeric, or missing prices across all listed endpoints fail closed.
  for (const badPricing of [
    undefined,
    null,
    'bad',
    [],
    {},
    { input: 0, output: 1.5 },
    { input: 0.5, output: 0 },
    { input: -0.5, output: 1.5 },
    { input: 0.5, output: -1.5 },
    { input: NaN, output: 1.5 },
    { input: Infinity, output: 1.5 },
    { input: '0.5', output: '1.5' },
    { input: true, output: 1.5 },
  ]) {
    const r = parseRouterReading(
      makeBody([
        ['org/model-1', [{ provider: 'nebius', throughput: 140, pricing: badPricing }]],
        ['org/model-2', [{ provider: 'fireworks-ai', throughput: 160, pricing: badPricing }]],
      ]),
    );
    assert.throws(
      () => withRouterReadings(base, [r], today),
      /0 of 2 listed price-tracked endpoints had valid positive prices/,
    );
  }

  // Price collapse on a larger catalog: 10 listed endpoints, only 2 have usable prices (< 3).
  const collapsedPricing = parseRouterReading(
    makeBody(
      Array.from({ length: 10 }, (_, i) => [
        `org/m-${i}`,
        [
          {
            provider: 'nebius',
            throughput: 110,
            pricing: i < 2 ? { input: 0.5, output: 1.5 } : { input: 0, output: 0 },
          },
        ],
      ]),
    ),
  );
  assert.throws(
    () => withRouterReadings(tenTracked, [collapsedPricing], today),
    /only 2 of 10 listed price-tracked endpoints had valid positive prices/,
  );

  assert.deepEqual(base, before);
});

check('withRouterReadings updates valid listings and protects per-endpoint freshness', () => {
  const today = '2026-12-26';
  const base = makeSnapshot();
  const before = structuredClone(base);

  const r1 = parseRouterReading(
    makeBody([
      [
        'org/model-1',
        [
          {
            provider: 'nebius',
            throughput: 120,
            first_token_latency_ms: 350,
            pricing: { input: 0.4, output: 1.2, input_cache_read: 0.08 },
          },
        ],
      ],
      [
        'org/model-2',
        [
          {
            provider: 'fireworks-ai',
            throughput: 150,
            first_token_latency_ms: 250,
            pricing: { input: 0.75, output: 1.9 },
          },
        ],
      ],
      [
        'org/model-3',
        [
          {
            provider: 'groq',
            // Sub-0.5 throughput rounds to 0 and must not be written as a 0 tok/s sample.
            throughput: 0.2,
            pricing: { input: 0, output: 0 },
          },
        ],
      ],
    ]),
  );
  const r2 = parseRouterReading(
    makeBody([
      [
        'org/model-1',
        [
          {
            provider: 'nebius',
            throughput: 140,
            first_token_latency_ms: 310,
            pricing: { input: 0.42, output: 1.25, input_cache_read: -1 },
          },
        ],
      ],
      [
        'org/model-2',
        [
          {
            provider: 'fireworks-ai',
            throughput: 170,
            first_token_latency_ms: 210,
            pricing: { input: 0.75, output: 1.9 },
          },
        ],
      ],
      [
        'org/model-3',
        [
          {
            provider: 'groq',
            throughput: 0.2,
            pricing: { input: 0, output: 0 },
          },
        ],
      ],
    ]),
  );

  const { file, counts } = withRouterReadings(base, [r1, r2], today);
  assert.deepEqual(base, before);
  assert.equal(file.sources.hf.checked, today);
  assert.equal(counts.listed, 3);
  assert.equal(counts.unlisted, 1);
  assert.equal(counts.sampled, 2);
  assert.equal(counts.priced, 2);
  assert.equal(counts.repriced, 2);

  // nebius:m1:hf updated prices (negative cache read ignored), median speed, and routerChecked.
  const e1 = file.endpoints[0];
  assert.equal(e1.in, 0.42);
  assert.equal(e1.out, 1.25);
  assert.equal(e1.cachedIn, 0.1);
  assert.equal(e1.routerChecked, today);
  assert.deepEqual(e1.measured.samples, [
    ['2026-12-02', 100, 400],
    [today, 130, 330],
  ]);
  assert.equal(e1.measured.tps, 115);
  assert.equal(e1.measured.ttftMs, 365);

  // fireworks:m2 matched via fireworks-ai, backfilled snapshot sample, kept vendor in/out, updated hfRouterPrice.
  const e2 = file.endpoints[1];
  assert.equal(e2.in, 0.8);
  assert.equal(e2.out, 2.0);
  assert.deepEqual(e2.hfRouterPrice, { in: 0.75, out: 1.9 });
  assert.equal(e2.routerChecked, today);
  assert.deepEqual(e2.measured.samples, [
    ['2026-12-02', 120, 300],
    [today, 160, 230],
  ]);

  // groq:m3 relies on hfRouterPrice for displayed pricing; zero price kept old price and old routerChecked,
  // and sub-0.5 throughput did not create a 0 tok/s measurement.
  const e3 = file.endpoints[2];
  assert.deepEqual(e3.hfRouterPrice, { in: 0.6, out: 0.9 });
  assert.equal(e3.routerChecked, '2026-12-08');
  assert.equal(e3.measured, null);

  // together:m4:hf was unlisted today; old readings and routerChecked stayed intact.
  const e4 = file.endpoints[3];
  assert.equal(e4.routerChecked, '2026-12-02');
  assert.equal(e4.in, 1.0);
  assert.equal(e4.out, 3.0);

  // Direct-only endpoint is untouched.
  assert.deepEqual(file.endpoints[4], base.endpoints[4]);

  // Running again on the same day replaces that day's sample rather than appending a duplicate.
  const r3 = parseRouterReading(
    makeBody([
      [
        'org/model-1',
        [
          {
            provider: 'nebius',
            throughput: 200,
            first_token_latency_ms: 280,
            pricing: { input: 0.42, output: 1.25, input_cache_read: 0.05 },
          },
        ],
      ],
    ]),
  );
  const rerun = withRouterReadings(file, [r3], today);
  assert.deepEqual(rerun.file.endpoints[0].measured.samples, [
    ['2026-12-02', 100, 400],
    [today, 200, 280],
  ]);
  assert.equal(rerun.file.endpoints[0].cachedIn, 0.05);

  // With no tracked HF endpoints, sources.hf.checked does not advance.
  const noHf = makeSnapshot({ endpoints: [base.endpoints[4]] });
  const untouched = withRouterReadings(noHf, [r1], today);
  assert.equal(untouched.file.sources.hf.checked, '2026-12-08');
  assert.equal(untouched.counts.tracked, 0);
});

check('real endpoints.json snapshot: full reading passes, truncated/unpriced fail closed', () => {
  const prevChecked = endpointsFile.sources.hf.checked;
  const today = prevChecked === '2026-12-26' ? '2026-12-27' : '2026-12-26';
  const hfEndpoints = endpointsFile.endpoints.filter((e) => e.via?.includes('hf-router'));
  const liveEndpoints = hfEndpoints.filter(
    (e) => (e.routerChecked ?? endpointsFile.snapshot) === prevChecked,
  );
  assert.ok(hfEndpoints.length > 0);
  assert.ok(liveEndpoints.length >= 1);

  const toEntry = (e, pricingOverride = null) => {
    const provider = e.provider === 'fireworks' ? 'fireworks-ai' : e.provider;
    const price = e.src.price === 'hf' ? { in: e.in, out: e.out } : e.hfRouterPrice;
    return [
      e.model.hfId,
      [
        {
          provider,
          throughput: e.measured?.tps ?? 100,
          first_token_latency_ms: e.measured?.ttftMs ?? 300,
          pricing: pricingOverride ?? {
            input: price.in,
            output: price.out,
            ...(e.cachedIn != null ? { input_cache_read: e.cachedIn } : {}),
          },
        },
      ],
    ];
  };

  // Group by hfId so models with multiple providers produce one model entry each.
  const buildGroupedBody = (list, pricingOverride = null) => {
    const byModel = new Map();
    for (const e of list) {
      const [id, providers] = toEntry(e, pricingOverride);
      const arr = byModel.get(id) ?? [];
      arr.push(...providers);
      byModel.set(id, arr);
    }
    return makeBody([...byModel.entries()]);
  };

  const fullReading = parseRouterReading(buildGroupedBody(liveEndpoints));
  const { file, counts } = withRouterReadings(endpointsFile, [fullReading], today);
  assert.equal(counts.listed, liveEndpoints.length);
  assert.equal(counts.unlisted, hfEndpoints.length - liveEndpoints.length);
  assert.equal(file.sources.hf.checked, today);
  assert.equal(endpointsFile.sources.hf.checked, prevChecked);

  const minExpected = Math.max(1, Math.ceil(liveEndpoints.length * MIN_LISTED_SHARE));
  assert.ok(minExpected >= 1 && minExpected <= liveEndpoints.length);

  const atThreshold = parseRouterReading(buildGroupedBody(liveEndpoints.slice(0, minExpected)));
  const thresholdResult = withRouterReadings(endpointsFile, [atThreshold], today);
  assert.equal(thresholdResult.counts.listed, minExpected);
  assert.equal(thresholdResult.counts.unlisted, hfEndpoints.length - minExpected);
  assert.equal(thresholdResult.file.sources.hf.checked, today);

  if (minExpected > 1) {
    const truncated = parseRouterReading(buildGroupedBody(liveEndpoints.slice(0, minExpected - 1)));
    assert.throws(
      () => withRouterReadings(endpointsFile, [truncated], today),
      new RegExp(`expected at least ${minExpected} from ${liveEndpoints.length} previously listed`),
    );
  } else {
    const unmatched = parseRouterReading(
      makeBody([
        [
          'unknown/model',
          [{ provider: 'unknown', throughput: 100, pricing: { input: 1, output: 2 } }],
        ],
      ]),
    );
    assert.throws(
      () => withRouterReadings(endpointsFile, [unmatched], today),
      new RegExp(`reading 1 matched 0 of ${hfEndpoints.length} tracked endpoints`),
    );
  }

  const unpriced = parseRouterReading(buildGroupedBody(liveEndpoints, { input: 0, output: 0 }));
  assert.throws(
    () => withRouterReadings(endpointsFile, [unpriced], today),
    /0 of \d+ listed price-tracked endpoints had valid positive prices/,
  );
});

check(
  'refreshRouter and fetchRouterReading with mock fetch fail closed and write cleanly',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pyai-router-refresh-'));
    try {
      const target = join(dir, 'endpoints.json');
      const base = makeSnapshot();
      const initial = `${JSON.stringify(base, null, 2)}\n`;
      writeFileSync(target, initial);

      const validBody = makeBody([
        [
          'org/model-1',
          [
            {
              provider: 'nebius',
              throughput: 150,
              first_token_latency_ms: 320,
              pricing: { input: 0.45, output: 1.3 },
            },
          ],
        ],
        [
          'org/model-2',
          [
            {
              provider: 'fireworks-ai',
              throughput: 180,
              first_token_latency_ms: 210,
              pricing: { input: 0.78, output: 1.95 },
            },
          ],
        ],
      ]);

      const failureFetchers = [
        ['HTTP 500', async () => mockResponse({}, { ok: false, status: 500 }), /HTTP 500/],
        [
          'invalid JSON',
          async () => mockResponse(null, { jsonError: new SyntaxError('Unexpected token <') }),
          /Unexpected token/,
        ],
        ['missing data', async () => mockResponse({}), /data array/],
        ['null data', async () => mockResponse({ data: null }), /data array/],
        ['string data', async () => mockResponse({ data: 'bad' }), /data array/],
        ['array body', async () => mockResponse([]), /data array/],
        ['empty data', async () => mockResponse({ data: [] }), /0 provider listings/],
        [
          'all zero prices',
          async () =>
            mockResponse(
              makeBody([
                [
                  'org/model-1',
                  [{ provider: 'nebius', throughput: 150, pricing: { input: 0, output: 0 } }],
                ],
              ]),
            ),
          /0 of 1 listed price-tracked endpoints/,
        ],
      ];

      for (const [label, fetchImpl, pattern] of failureFetchers) {
        await assert.rejects(
          () =>
            refreshRouter({
              filePath: target,
              samples: 1,
              gap: 0,
              today: '2026-12-26',
              fetchImpl,
              sleep: async () => {},
              log: () => {},
            }),
          pattern,
          label,
        );
        assert.equal(readFileSync(target, 'utf8'), initial, `${label} must leave file untouched`);
      }

      // Multi-sample run fails closed if reading 2 of 2 returns empty data.
      let call = 0;
      await assert.rejects(
        () =>
          refreshRouter({
            filePath: target,
            samples: 2,
            gap: 0,
            today: '2026-12-26',
            fetchImpl: async () => mockResponse(call++ === 0 ? validBody : { data: [] }),
            sleep: async () => {},
            log: () => {},
          }),
        /0 provider listings/,
      );
      assert.equal(readFileSync(target, 'utf8'), initial);

      // Invalid samples/gap rejected before touching disk.
      await assert.rejects(
        () =>
          refreshRouter({
            filePath: target,
            samples: 0,
            fetchImpl: async () => mockResponse(validBody),
          }),
        /invalid samples/,
      );
      await assert.rejects(
        () =>
          refreshRouter({
            filePath: target,
            samples: 1,
            gap: -1,
            fetchImpl: async () => mockResponse(validBody),
          }),
        /invalid gap/,
      );

      // Dry run does not write.
      const dry = await refreshRouter({
        filePath: target,
        samples: 2,
        gap: 0,
        dryRun: true,
        today: '2026-12-26',
        fetchImpl: async () => mockResponse(validBody),
        sleep: async () => {},
        log: () => {},
      });
      assert.equal(dry.written, false);
      assert.equal(readFileSync(target, 'utf8'), initial);

      // Direct fetchRouterReading check.
      const directMap = await fetchRouterReading({
        fetchImpl: async () => mockResponse(validBody),
      });
      assert.equal(directMap.size, 2);

      // Real write updates snapshot, and a second identical run is idempotent.
      const first = await refreshRouter({
        filePath: target,
        samples: 2,
        gap: 0,
        today: '2026-12-26',
        fetchImpl: async () => mockResponse(validBody),
        sleep: async () => {},
        log: () => {},
      });
      assert.equal(first.written, true);
      const saved = JSON.parse(readFileSync(target, 'utf8'));
      assert.equal(saved.sources.hf.checked, '2026-12-26');
      assert.equal(saved.endpoints[0].in, 0.45);
      assert.equal(saved.endpoints[1].hfRouterPrice.out, 1.95);

      const second = await refreshRouter({
        filePath: target,
        samples: 2,
        gap: 0,
        today: '2026-12-26',
        fetchImpl: async () => mockResponse(validBody),
        sleep: async () => {},
        log: () => {},
      });
      assert.equal(second.written, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

check('parseArgs and offline CLI fail closed without rewriting endpoints.json', () => {
  assert.deepEqual(parseArgs(['--dry-run', '--samples', '2', '--gap', '5']), {
    dryRun: true,
    from: null,
    filePath: REAL_ENDPOINTS,
    samples: 2,
    gap: 5,
  });
  for (const bad of [
    ['--from'],
    ['--from', '--dry-run'],
    ['--file'],
    ['--samples', '0'],
    ['--samples', 'abc'],
    ['--samples', '1.5'],
    ['--gap', '-1'],
    ['--gap', 'abc'],
    ['--unknown'],
  ]) {
    assert.throws(() => parseArgs(bad), /missing value|invalid|unknown option/);
  }

  const dir = mkdtempSync(join(tmpdir(), 'pyai-router-cli-'));
  try {
    const target = join(dir, 'endpoints.json');
    const initial = `${JSON.stringify(makeSnapshot({ checked: '2020-01-01' }), null, 2)}\n`;
    writeFileSync(target, initial);

    const badPayloads = [
      ['empty-data', '{"data":[]}'],
      ['empty-object', '{}'],
      ['null-data', '{"data":null}'],
      ['string-data', '{"data":"bad"}'],
      ['array-body', '[]'],
      ['invalid-json', '{"data":['],
      [
        'unmatched',
        '{"data":[{"id":"unknown/model","providers":[{"provider":"unknown","throughput":100,"pricing":{"input":1,"output":2}}]}]}',
      ],
      [
        'zero-prices',
        '{"data":[{"id":"org/model-1","providers":[{"provider":"nebius","throughput":150,"pricing":{"input":0,"output":0}}]}]}',
      ],
    ];
    for (const [name, raw] of badPayloads) {
      const fromFile = join(dir, `${name}.json`);
      writeFileSync(fromFile, raw);
      const res = spawnSync(process.execPath, [SCRIPT, '--from', fromFile, '--file', target], {
        encoding: 'utf8',
      });
      assert.notEqual(res.status, 0, `${name}: expected non-zero exit`);
      assert.match(res.stderr, /endpoints\.json not refreshed:/, `${name}: expected error message`);
      assert.equal(readFileSync(target, 'utf8'), initial, `${name}: file must stay byte-identical`);
    }

    // Invalid CLI flags exit non-zero and leave the file untouched.
    for (const args of [
      ['--samples', 'abc', '--file', target],
      ['--samples', '0', '--file', target],
      ['--from'],
    ]) {
      const res = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
      assert.notEqual(res.status, 0, args.join(' '));
      assert.equal(readFileSync(target, 'utf8'), initial);
    }

    // Default target (real app/offers/endpoints.json) stays byte-identical on an empty response.
    const realBefore = readFileSync(REAL_ENDPOINTS, 'utf8');
    const emptyFile = join(dir, 'empty-real.json');
    writeFileSync(emptyFile, '{"data":[]}');
    const realRes = spawnSync(process.execPath, [SCRIPT, '--from', emptyFile], {
      encoding: 'utf8',
    });
    assert.notEqual(realRes.status, 0);
    assert.match(realRes.stderr, /0 provider listings/);
    assert.equal(readFileSync(REAL_ENDPOINTS, 'utf8'), realBefore);

    // Valid --from payload: --dry-run exits 0 without writing; normal run writes cleanly.
    const goodFile = join(dir, 'good.json');
    writeFileSync(
      goodFile,
      JSON.stringify(
        makeBody([
          [
            'org/model-1',
            [
              {
                provider: 'nebius',
                throughput: 160,
                first_token_latency_ms: 290,
                pricing: { input: 0.48, output: 1.4 },
              },
            ],
          ],
        ]),
      ),
    );
    const dryRes = spawnSync(
      process.execPath,
      [SCRIPT, '--from', goodFile, '--file', target, '--dry-run'],
      { encoding: 'utf8' },
    );
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.equal(readFileSync(target, 'utf8'), initial);

    const writeRes = spawnSync(process.execPath, [SCRIPT, '--from', goodFile, '--file', target], {
      encoding: 'utf8',
    });
    assert.equal(writeRes.status, 0, writeRes.stderr);
    assert.match(writeRes.stdout, /1 endpoints listed \(1 with a speed\)/);
    const updated = JSON.parse(readFileSync(target, 'utf8'));
    assert.equal(updated.endpoints[0].in, 0.48);
    assert.equal(updated.endpoints[0].out, 1.4);
    assert.match(updated.sources.hf.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.notEqual(updated.sources.hf.checked, '2020-01-01');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}\n  ${err.stack ?? err.message}`);
  }
}
if (failed) {
  console.error(`router-refresh: ${failed} of ${checks.length} checks failed`);
  process.exit(1);
}
console.log(`router-refresh: ${checks.length}/${checks.length} checks passed`);
