// The speedometer on the app, API, hosted and rented routes (route-gauge.js) traced back to its
// data, offline (no network):
//   node app/route-gauge.check.mjs
// - a hosted endpoint's speed is its row's `measured.tps` in offers/endpoints.json, cited to the
//   Hugging Face router and labelled "measured by …"; an endpoint the router never measured shows
//   no speed;
// - a rented GPU's speed is the estimate for the rented card (capacity.js rentalSpeedOf), redone
//   here from the rental's own run, labelled an estimate with its source;
// - an app plan and an API model publish no throughput: no speed, never a number;
// - the cost beside it is the plan's price, the API's or endpoint's list output rate per 1M tokens
//   (or the month at a stated use) or the rental's hourly rate over the month, each with the URL
//   its row cites;
// - other routes have no route gauge.
import assert from 'node:assert/strict';
import { artifactKey, rentalSpeedOf } from './capacity.js';
import catalog from './catalog.json' with { type: 'json' };
import { context, initialState } from './engine.js';
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import plansFile from './offers/plans.json' with { type: 'json' };
import { apiModels, endpointsFor, openModels } from './offers.js';
import { figuresOf } from './providers.js';
import { GAUGE_ROUTES, routeGauge } from './route-gauge.js';
import { fmtTps } from './units.js';

const failures = [];
let checked = 0;
const check = (name, fn) => {
  try {
    fn();
    checked++;
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};
const ctxOf = (values) => context({ ...initialState(), values });
const near = (a, b, tol = 0.006) => Math.abs(a - b) <= tol;
const ENDPOINTS = new Map(endpointsFile.endpoints.map((e) => [e.id, e]));
const APIS = new Map(apiFile.models.map((m) => [m.id, m]));
const PLANS = new Map(plansFile.plans.map((p) => [p.id, p]));
const MODELS = new Map(catalog.models.map((m) => [m.id, m]));
const SRC = endpointsFile.sources;
const API_OFFERS = new Map(apiModels({ includeOlder: true }).map((m) => [m.id, m]));
const USE = { requestsPerDay: 2000, inputTokens: 1500, outputTokens: 400 };

/**
 * The options of a route, each as the chosen one (`slot` holds its id): `ids`, else the
 * shortlist. An id the route rules out (an excluded offer) is no option and is skipped.
 */
function optionsOf(values, slot, ids = null) {
  return (ids ?? (ctxOf(values).shortlist ?? []).map((x) => x.id)).flatMap((id) => {
    const c = ctxOf({ ...values, [slot]: id });
    return c.candidate ? [{ x: c.candidate, c }] : [];
  });
}
const noSpeed = (g, why) => {
  assert.equal(g.perStreamTps, null, `${why}: a speed was shown`);
  assert.equal(g.aggregateTps, null, `${why}: a total was shown`);
  assert.equal(g.speedSource.status, 'unpublished', why);
};

// ---------- hosted endpoints: the Hugging Face router's measurement ----------
let measured = 0;
let unmeasured = 0;
const hostedModels = openModels()
  .map((m) => m.catalogId)
  .filter(Boolean);
for (const model of hostedModels) {
  const offered = new Map(endpointsFor({ openModelId: model }).map((e) => [e.endpointId, e]));
  for (const { x, c } of optionsOf({ route: 'hosted_weights', model }, 'endpoint', [
    ...offered.keys(),
  ])) {
    check(`hosted ${x.id}`, () => {
      const g = routeGauge(c);
      const e = offered.get(x.id);
      // The vendor file's row; community rows (models.dev) carry prices only.
      const row = ENDPOINTS.get(x.id) ?? null;
      assert.ok(e, 'not an offers.js endpoint');
      assert.equal(g.id, x.id, 'the gauge is not about the chosen endpoint');
      assert.equal(g.chosen, true);
      if (e.measured?.tps != null) {
        measured++;
        assert.ok(row, 'a measured speed with no endpoints.json row');
        assert.equal(e.measured.tps, row.measured.tps, 'offers.js changed the measurement');
        assert.equal(g.perStreamTps, row.measured.tps, 'speed is not the row measured.tps');
        assert.equal(g.speedSource.status, 'measured');
        assert.equal(g.speedSource.url, SRC[row.src.measured].url, 'not cited to the router');
        assert.match(g.speedSource.note, /^measured by the Hugging Face router$/);
      } else {
        unmeasured++;
        assert.equal(row?.measured?.tps ?? null, null);
        noSpeed(g, 'unmeasured endpoint');
      }
      // No use stated: the list output rate per 1M tokens, cited to the row's price source; an
      // unpriced offer ("Contact Sales") says cost unknown, never 0.
      const out = x.facts.find((f) => f.key === 'outputRate');
      assert.equal(g.cost.per, e.price.out == null ? null : '1M output tokens');
      assert.equal(g.cost.amount, e.price.out ?? null, 'cost is not the offer output rate');
      if (e.price.out == null) assert.match(g.cost.text, /^cost unknown/);
      assert.equal(g.cost.source?.url, out.source, 'cost source is not the output rate source');
      if (row) {
        // The provider's own sheet first; the Hugging Face router's price where the sheet has none.
        const router =
          (row.in == null || row.out == null) &&
          row.hfRouterPrice?.in != null &&
          row.hfRouterPrice?.out != null;
        const rate = router ? row.hfRouterPrice.out : (row.out ?? null);
        const src = router ? 'hf' : row.src.price;
        assert.equal(g.cost.amount, rate, 'cost is not the row (or router) output rate');
        assert.equal(g.cost.source?.url, SRC[src].url, 'not the row (or router) price source');
      }
    });
  }
}
check('hosted coverage', () => {
  assert.ok(measured >= 20, `only ${measured} measured endpoints traced`);
  assert.ok(unmeasured >= 1, 'no unmeasured endpoint seen');
});

// ---------- rented GPUs: the estimate for the rented card ----------
let rentals = 0;
for (const model of MODELS.keys()) {
  for (const { x, c } of optionsOf({ route: 'rented_gpu', model }, 'rental')) {
    check(`rental ${model} ${x.id}`, () => {
      const g = routeGauge(c);
      const run = x.run;
      const entry = MODELS.get(run.modelId);
      const artifact = entry.artifacts.find((a) => artifactKey(entry, a) === run.recipe);
      assert.ok(artifact, `no catalog file ${run.recipe}`);
      const est = rentalSpeedOf({
        modelId: run.modelId,
        artifact,
        gpu: run.rental.gpu,
        hwId: run.rental.hwId,
        vramGb: run.rental.vramGb,
        count: run.rental.count,
        sessions: run.concurrency,
      });
      if (!est) {
        noSpeed(g, 'no estimate for this card');
        return;
      }
      rentals++;
      assert.ok(near(g.perStreamTps, est.perStreamTps, 1e-9), 'speed is not the card estimate');
      assert.equal(g.speedSource.status, 'estimated');
      assert.equal(g.speedSource.url, est.source, 'estimate not cited to the bandwidth source');
      assert.match(g.speedSource.note, /^est\. from [\d,.]+ GB\/s memory bandwidth/);
      // The month: the hourly rate × the hours billed, cited to the offer's own rate source.
      assert.equal(g.cost.per, 'month');
      assert.ok(near(g.cost.amount, x.hourly.amount * 730, 0.01 * Math.max(1, x.hourly.amount)));
      assert.equal(g.cost.source?.url, x.hourly.source, 'cost source is not the rental rate');
    });
  }
}
check('rental coverage', () => assert.ok(rentals >= 60, `only ${rentals} rentals traced`));

// ---------- API models: no throughput published ----------
let apis = 0;
let monthly = 0;
for (const values of [{ route: 'model_api' }, { route: 'model_api', ...USE }]) {
  for (const { x, c } of optionsOf(values, 'apiModel', [...API_OFFERS.keys()])) {
    check(`api ${x.id}${values.requestsPerDay ? ' at a stated use' : ''}`, () => {
      const g = routeGauge(c);
      // The vendor file's row, else the community row (models.dev) as offers.js merges it.
      const row = APIS.get(x.id) ?? API_OFFERS.get(x.id);
      assert.ok(row, 'no API model row');
      const raw = JSON.stringify(row);
      assert.doesNotMatch(raw, /"(tps|tokensPerSecond|throughput)"/, 'the row now has a speed');
      noSpeed(g, 'API model');
      apis++;
      const out = x.facts.find((f) => f.key === 'outputRate');
      const rate = API_OFFERS.get(x.id)?.output;
      assert.equal(out.value ?? null, rate?.value ?? null, 'the card is not the offer rate');
      if (x.monthlyCost.amount != null) {
        // A stated use prices the month: the card's own figure and source.
        assert.ok(values.requestsPerDay, 'a month priced with no use stated');
        monthly++;
        assert.equal(g.cost.per, 'month');
        assert.equal(g.cost.amount, x.monthlyCost.amount);
        assert.equal(g.cost.source?.url, x.monthlyCost.sources[0]?.url);
      } else if (rate?.value != null) {
        assert.equal(g.cost.per, '1M output tokens');
        assert.equal(g.cost.amount, rate.value, 'cost is not the offer output rate');
        assert.equal(g.cost.source?.url, out.source);
        assert.ok(raw.includes(out.source), 'output rate source is not in the row');
      } else {
        // Unpriced ("Contact Sales"): unknown, never 0, and the page that says so.
        assert.equal(g.cost.per, null);
        assert.equal(g.cost.amount, null);
        assert.match(g.cost.text, /^cost unknown/);
      }
    });
  }
}
check('api coverage', () => {
  assert.ok(apis >= 100, `only ${apis} API models traced`);
  assert.ok(monthly >= 50, `only ${monthly} API months traced`);
});

// ---------- app plans: no throughput published ----------
let plans = 0;
for (const { x, c } of optionsOf({ route: 'assistant_app' }, 'hostedPlan', [...PLANS.keys()])) {
  check(`plan ${x.id}`, () => {
    const g = routeGauge(c);
    const row = PLANS.get(x.id);
    assert.ok(row, 'no plans.json row');
    noSpeed(g, 'app plan');
    plans++;
    if (row.price?.value != null) {
      assert.equal(g.cost.per, 'month');
      assert.equal(g.cost.amount, row.price.value, 'cost is not the plan price');
    } else {
      // Sales-led plans publish no price: unknown, never 0.
      assert.equal(g.cost.amount, null);
      assert.match(g.cost.text, /^cost unknown/);
    }
    if (row.price?.source)
      assert.equal(g.cost.source?.url, row.price.source, 'not the plan price source');
  });
}
check('plan coverage', () => assert.ok(plans >= 20, `only ${plans} plans traced`));

// ---------- the first on the list before a choice; no gauge elsewhere ----------
check('first option before a choice', () => {
  const c = ctxOf({ route: 'hosted_weights', model: 'llama70' });
  const g = routeGauge(c);
  assert.equal(g.chosen, false);
  assert.equal(g.id, c.shortlist[0].id);
  assert.equal(g.label, `First on the list: ${c.shortlist[0].title}`, 'not said as the first');
  const chosen = routeGauge(ctxOf({ ...c.values, endpoint: g.id }));
  assert.equal(chosen.label, c.shortlist[0].title, 'a chosen option said as the first');
});
// ---------- servers to buy: the build at the target sessions, as figuresOf gives it ----------
let systems = 0;
for (const [model, sessions] of [
  ['q4_35', 1],
  ['q36', 8],
  ['q36', 256],
  ['gptoss120', 32],
]) {
  const values = {
    forTeam: true,
    org: 'company',
    route: 'buy_or_colo',
    family: MODELS.get(model).family,
    model,
    concurrency: sessions,
    nodesSpare: 0,
  };
  for (const { x, c } of optionsOf(values, 'system')) {
    if (!x.figures) continue;
    check(`buy ${model} × ${sessions} on ${x.title}`, () => {
      const g = routeGauge(c);
      assert.ok(g, 'servers to buy have no gauge');
      const hw = catalog.hardware.find((h) => h.id === x.catalogHw);
      const unitGpu = hw.scaleOut?.unit === 'gpu';
      const f = figuresOf({
        modelId: model,
        recipe: x.figures.recipe,
        hwId: hw.id,
        contextTokens: x.figures.contextTokens,
        count: unitGpu ? hw.gpus : x.figures.nodes,
        concurrency: unitGpu ? Math.ceil(sessions / x.figures.nodes) : sessions,
      });
      assert.ok(
        near(g.perStreamTps, f.perStreamTps, 1e-9),
        `${g.perStreamTps} vs ${f.perStreamTps}`,
      );
      assert.equal(g.speedSource.status, 'estimated');
      if (sessions > 1) assert.ok(g.aggregateTps > g.perStreamTps, 'no total at several sessions');
      // The plan's Speed line says the same figure.
      assert.match(
        x.speedLine ?? '',
        new RegExp(`~${fmtTps(f.perStreamTps).replace('.', '\\.')} tok/s`),
      );
    });
    systems++;
  }
}
check('servers-to-buy coverage', () => assert.ok(systems >= 4, `only ${systems} servers traced`));
check('other routes', () => {
  for (const route of ['own_device', 'own_server', 'hybrid', null]) {
    assert.ok(!GAUGE_ROUTES.has(route));
    assert.equal(routeGauge(ctxOf(route ? { route } : {})), null, `${route} has a route gauge`);
  }
});

if (failures.length) {
  console.error(`route-gauge: ${failures.length} failed\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(
  `route-gauge: ${checked} checks passed (${measured} measured and ${unmeasured} unmeasured endpoints, ${rentals} rentals, ${apis} API models, ${plans} plans)`,
);
