// Offline checks for the comparison's own measures and economics (compare.js).
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import plansFile from './offers/plans.json' with { type: 'json' };

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// Browser-free stubs: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { applyTurn, initialState } = await import('./engine.js');
const { deriveContext } = await import('./providers.js');
const { makeContext } = await import('./domain.js');
const { breakEven, economicsFor } = await import('./offers.js');
const { breakEvenWords, compareCostParts, localCandidate, measure, withHostedReference } =
  await import('./compare.js');
const built = (acts) =>
  deriveContext(
    acts.reduce(
      (s, [slot, value]) => applyTurn(s, [{ type: 'set', slot, value }]).state,
      initialState(),
    ).values,
  );

check('compare: distinguish price ties and workloads beyond capacity from cheaper options', () => {
  const caption = (requestsPerDay, capacityRequestsPerDay = 150) => {
    const be = breakEven({
      fixedMonthly: 30,
      apiPerRequest: 0.01,
      days: 30,
      requestsPerDay,
      capacityRequestsPerDay,
    });
    return breakEvenWords(be, { kind: 'rental' }, 'Example API');
  };
  assert.match(caption(90), /the API is cheaper/);
  assert.match(caption(150), /renting is cheaper/);
  assert.match(caption(100, 99.99999999999999), /cost the same/);
  assert.match(caption(100, 99.99), /exceeds/);
  const tie = caption(100, 100);
  assert.match(tie, /cost the same/);
  assert.doesNotMatch(tie, /cheaper|beats/);
  // The quotient is 100.00000000000001 in floating point.
  const rounded = breakEven({
    fixedMonthly: 27,
    apiPerRequest: 0.009,
    days: 30,
    requestsPerDay: 100,
    capacityRequestsPerDay: 100,
  });
  assert.equal(rounded.within, true);
  assert.equal(rounded.series[12].fixed, 27);
  assert.match(breakEvenWords(rounded, { kind: 'system' }, 'Example API'), /cost the same/);
  for (const cap of [80, 150]) {
    const over = caption(200, cap);
    assert.match(over, /200 requests a day exceeds/);
    assert.doesNotMatch(over, /cheaper|beats/);
  }
});

check('compare: a colocation range can put the API price between two ownership estimates', () => {
  const caption = (requestsPerDay, overrides = {}) => {
    const be = breakEven({
      fixedMonthly: 30,
      fixedLow: 30,
      fixedHigh: 45,
      apiPerRequest: 0.01,
      days: 30,
      requestsPerDay,
      capacityRequestsPerDay: 200,
      ...overrides,
    });
    return breakEvenWords(be, { kind: 'system' }, 'Example API');
  };
  // The API costs $37.50 at 125 requests a day. Owning can cost $30 to $45.
  for (const rate of [100, 125, 150]) {
    const words = caption(rate);
    assert.match(words, /100 to 150 requests a day/);
    assert.match(words, /depends on the colocation rate/);
    assert.doesNotMatch(words, /is cheaper|cost the same/);
  }
  assert.match(caption(99), /the API is cheaper/);
  assert.match(caption(151), /owning is cheaper/);
  // A single estimate can fit even when the high end of the range exceeds capacity.
  const split = caption(110, { fixedMonthly: 36, capacityRequestsPerDay: 120 });
  assert.match(split, /would break even with Example API at about 100 to 150 requests a day/);
  assert.match(split, /serves up to about 120/);
  assert.match(caption(125, { capacityRequestsPerDay: 120 }), /exceeds that capacity/);
  assert.match(caption(100, { fixedHigh: 30 }), /cost the same/);
});

check('compare: the capacity warning agrees with the chart at an exact daily limit', () => {
  // 32.12 tokens/s for 20 h a month at 256 tokens per request serves exactly 297 a day.
  const cand = { kind: 'rental', hourly: { amount: 1 }, throughput: { tokensPerSecond: 32.12 } };
  const reference = {
    kind: 'endpoint',
    facts: [
      { key: 'inputRate', value: 1 },
      { key: 'outputRate', value: 10 },
    ],
  };
  for (const requestsPerDay of [296, 297, 298]) {
    const { breakEven: be, perMtok } = economicsFor(cand, {
      reference,
      scenario: { requestsPerDay, hoursPerMonth: 20, inputTokens: 1000, outputTokens: 256 },
    });
    const words = breakEvenWords(be, cand, 'Example API');
    assert.equal(words.includes('exceeds'), requestsPerDay > 297, words);
    assert.equal(perMtok.overCapacity, requestsPerDay > 297);
  }
});

check('compare: a same-model endpoint keeps a local build break-even calculable', () => {
  const c = built([
    ['model', 'gptoss20'],
    ['hw', 'desktop5090'],
    ['ram', 64],
    ['ctx', 32768],
    ['requestsPerDay', 1000],
    ['inputTokens', 1000],
    ['outputTokens', 200],
    ['hoursPerMonth', 730],
  ]);
  const m = measure(c);
  const cand = localCandidate(c, m, { perKwh: 0.15, currency: 'USD' }, c.scenario);
  const ctx = {
    scenario: c.scenario,
    reference: c.routeTops?.model_api ?? null,
    rental: c.routeTops?.rented_gpu ?? null,
    rentalSessions: 1,
    state: 'US',
    tariff: 'residential',
  };
  const e = economicsFor(cand, ctx);
  assert.ok(e.breakEven?.requestsPerDay > 0, 'break-even is worked out against the API');
  const hosted = c.routeTops?.hosted_weights;
  assert.equal(hosted?.kind, 'endpoint', 'a hosted endpoint serves this model');
  const h = withHostedReference(cand, e, hosted, ctx);
  assert.equal(h.reference.key, hosted.key);
  assert.ok(h.breakEven?.requestsPerDay > 0, 'break-even survives the endpoint reference');
  assert.deepEqual(h.breakEven.unknowns ?? [], [], 'nothing it needs is unknown');
  // An endpoint with no rates falls back to the labelled API reference.
  const bare = withHostedReference(cand, e, { ...hosted, facts: [] }, ctx);
  assert.equal(bare.reference.key, e.reference.key);
  assert.ok(bare.breakEven?.requestsPerDay > 0);
});

check('compare: an invalid workload shows memory as unknown, not the single model figure', () => {
  const c = deriveContext({
    model: 'q122',
    hw: 'rtxproserver',
    ctx: 32768,
    recipe: 'FP8',
    engine: 'vllm',
    concurrency: 64,
    users: 50,
    profile: 'agent',
  });
  assert.equal(c.mixFit, 'invalid');
  const m = measure(c);
  assert.equal(m.r.memory.usedGb, null);
  const ok = measure(deriveContext({ ...c.values, profile: 'chat' }));
  assert.ok(ok.r.memory.usedGb > 0, 'a valid workload still has its figure');
});

check(
  'compare: cost row labels regular monthly price and calculates intro and first-year totals',
  () => {
    const promo = plansFile.plans
      .find((p) => p.id === 'workspace-business-starter')
      .billing.find((b) => b.kind === 'promo');
    const beforeCutoff = Date.parse(promo.checked) + 15 * 86_400_000 - 1000;
    mock.timers.enable({ apis: ['Date'], now: beforeCutoff });
    try {
      const starterNew = makeContext({
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan: 'workspace-business-starter',
        workspaceCustomer: 'new',
      });
      const partsNew = compareCostParts(starterNew.candidate.monthlyCost, starterNew.market);
      assert.equal(partsNew.t.main, '$350');
      assert.equal(partsNew.period, '/month (regular monthly price)');
      assert.ok(partsNew.sub.includes('Introductory total from $280/month for the first 3 months'));
      assert.ok(partsNew.sub.includes('(20 × $3.50 + 30 × $7)'));
      assert.ok(partsNew.sub.includes('first-year estimate from $3,990'));

      // Unknown customer status shows regular price, $4,200/year at list, and the conditional offer.
      const starterUnknown = makeContext({
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan: 'workspace-business-starter',
      });
      const partsUnknown = compareCostParts(
        starterUnknown.candidate.monthlyCost,
        starterUnknown.market,
      );
      assert.equal(partsUnknown.t.main, '$350');
      assert.equal(partsUnknown.period, '/month (regular monthly price)');
      assert.ok(partsUnknown.sub.includes('$4,200/year at list'));
      assert.ok(
        partsUnknown.sub.includes(
          'new Google Workspace customers: introductory total from $280/month',
        ),
      );
      assert.ok(partsUnknown.sub.includes('first-year estimate from $3,990'));

      // Existing customer (without naming a tier) sees list price only.
      const starterExisting = makeContext({
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan: 'workspace-business-starter',
        workspaceCustomer: 'existing',
      });
      const partsExisting = compareCostParts(
        starterExisting.candidate.monthlyCost,
        starterExisting.market,
      );
      assert.equal(partsExisting.t.main, '$350');
      assert.equal(partsExisting.period, '/month');
      assert.doesNotMatch(partsExisting.sub, /\$280|\$3,990|regular monthly price/);

      // Calculated from the billing term (not hardcoded): 50 Business Standard seats ($14 list, $7 promo).
      const standardNew = makeContext({
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan: 'workspace-business-standard',
        workspaceCustomer: 'new',
      });
      const partsStandard = compareCostParts(standardNew.candidate.monthlyCost, standardNew.market);
      assert.equal(partsStandard.t.main, '$700');
      assert.equal(partsStandard.period, '/month (regular monthly price)');
      assert.ok(partsStandard.sub.includes('Introductory total from $560/month'));
      assert.ok(partsStandard.sub.includes('(20 × $7 + 30 × $14)'));
      assert.ok(partsStandard.sub.includes('first-year estimate from $7,980'));

      // Reopening Compare after the UTC cutoff with the exact same inputs drops the offer.
      mock.timers.tick(1000);
      const afterCutoff = makeContext({
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan: 'workspace-business-starter',
        workspaceCustomer: 'new',
      });
      const partsAfter = compareCostParts(afterCutoff.candidate.monthlyCost, afterCutoff.market);
      assert.equal(partsAfter.t.main, '$350');
      assert.equal(partsAfter.period, '/month');
      assert.doesNotMatch(partsAfter.sub, /\$280|\$3,990|Introductory total/);
    } finally {
      mock.timers.reset();
    }
  },
);

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
