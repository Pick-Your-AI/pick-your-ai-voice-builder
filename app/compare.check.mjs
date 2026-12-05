// Offline checks for the comparison's own measures and economics (compare.js).
import assert from 'node:assert/strict';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// Browser-free stubs: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { applyTurn, initialState } = await import('./engine.js');
const { deriveContext } = await import('./providers.js');
const { economicsFor } = await import('./offers.js');
const { localCandidate, measure, withHostedReference } = await import('./compare.js');
const built = (acts) =>
  deriveContext(
    acts.reduce(
      (s, [slot, value]) => applyTurn(s, [{ type: 'set', slot, value }]).state,
      initialState(),
    ).values,
  );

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
