// Checks the model chart's data (pareto.js) offline (no network):
//   node app/pareto.check.mjs
// - the stepped Pareto frontier on a small fixture (cheaper is better, and faster is better) and on
//   the real data, against a brute-force reading of "no other model is both cheaper and better";
// - the gap below the frontier;
// - no model without a score or an x value is plotted, let alone at 0: it is in the strip, with
//   its reason;
// - every plotted point has a source and a date for its score and for its price or size (speeds
//   are labelled estimates); no price comes from OpenRouter;
// - the token-mix blend, and the cheapest sourced offer per open model;
// - a point's actions are the rail's own click actions, and the engine takes them;
// - models that don't fit the chosen machine are dimmed, not hidden;
// - the shortlist chart (buildOfferChart): one test on the score axis, every cost with its basis,
//   an offer without a score or a cost in the strip (never at 0), and a point's action chooses it.
import assert from 'node:assert/strict';
import { offerChartable } from './candidate-view.js';
import catalog from './catalog.json' with { type: 'json' };
import { applyTurn, context, initialState, parseAction } from './engine.js';
import { apiModels, endpointsFor, openModels } from './offers.js';
import {
  MIXES,
  PRICED,
  blendPrice,
  buildOfferChart,
  buildPareto,
  defaultAxis,
  frontierOf,
  gapBelow,
  paretoCoverage,
  paretoModels,
} from './pareto.js';

const failures = [];
const check = (name, fn) => {
  try {
    fn();
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};
const ctxOf = (values) => context({ ...initialState(), values });
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Brute force: on the frontier when no other point is at least as good on x and better on y. */
function bruteFrontier(points, better = 'lower') {
  const atLeast = (a, b) => (better === 'lower' ? a.x <= b.x : a.x >= b.x);
  const strictly = (a, b) => (better === 'lower' ? a.x < b.x : a.x > b.x);
  return new Set(
    points
      .filter(
        (p) =>
          !points.some(
            (q) => q !== p && ((atLeast(q, p) && q.y > p.y) || (strictly(q, p) && q.y >= p.y)),
          ),
      )
      .map((p) => p.id),
  );
}

// ---------- the frontier on a fixture ----------
const FIXTURE = [
  { id: 'a', x: 1, y: 10 },
  { id: 'b', x: 2, y: 30 }, // beats a on score at a higher price: on the frontier
  { id: 'c', x: 3, y: 20 }, // dearer than b and worse: below
  { id: 'd', x: 4, y: 40 },
  { id: 'e', x: 4, y: 35 }, // same price as d, worse: below
  { id: 'f', x: 0.5, y: 5 }, // the cheapest: on the frontier
  { id: 'g', x: 8, y: 40 }, // dearer than d for the same score: below
];
check('fixture frontier, cheaper is better', () => {
  const f = frontierOf(FIXTURE, 'lower');
  assert.deepEqual(
    f.map((p) => p.id),
    ['f', 'a', 'b', 'd'],
  );
  assert.deepEqual(new Set(f.map((p) => p.id)), bruteFrontier(FIXTURE, 'lower'));
});
check('fixture frontier, faster is better', () => {
  const f = frontierOf(FIXTURE, 'higher');
  // Fastest first (g at 8), then nothing beats it on score: g alone.
  assert.deepEqual(
    f.map((p) => p.id),
    ['g'],
  );
  const pts = [
    { id: 'slowGood', x: 10, y: 50 },
    { id: 'fastOk', x: 80, y: 30 },
    { id: 'fastBad', x: 60, y: 20 },
  ];
  assert.deepEqual(
    frontierOf(pts, 'higher').map((p) => p.id),
    ['fastOk', 'slowGood'],
  );
  assert.deepEqual(
    new Set(frontierOf(pts, 'higher').map((p) => p.id)),
    bruteFrontier(pts, 'higher'),
  );
});
check('fixture gap below the frontier', () => {
  const f = frontierOf(FIXTURE, 'lower');
  assert.deepEqual(gapBelow({ x: 3, y: 20 }, f, 'lower'), { gap: 10, to: 'b' });
  assert.deepEqual(gapBelow({ x: 8, y: 40 }, f, 'lower'), { gap: 0, to: null });
  assert.deepEqual(gapBelow({ x: 2, y: 30 }, f, 'lower'), { gap: 0, to: null });
});
check('missing values never enter the frontier', () => {
  const f = frontierOf([...FIXTURE, { id: 'z', x: null, y: 99 }, { id: 'n', x: 1, y: NaN }]);
  assert.ok(!f.some((p) => p.id === 'z' || p.id === 'n'));
});

// ---------- the token-mix blend ----------
check('token-mix blend', () => {
  const mix = (id) => MIXES.find((m) => m.id === id);
  assert.equal(blendPrice(1, 5, mix('3:1')), 2); // (3×1 + 1×5) / 4
  assert.equal(blendPrice(1, 5, mix('1:1')), 3);
  assert.equal(blendPrice(2, 10, mix('1:3')), 8); // (2 + 30) / 4
  assert.equal(blendPrice(1, 12, mix('10:1')), 2); // (10 + 12) / 11
  assert.equal(blendPrice(null, 5, mix('3:1')), null, 'a missing rate is unknown, never 0');
  assert.equal(blendPrice(1, undefined, mix('3:1')), null);
});
check('API points blend their own list rates', () => {
  for (const id of ['1:1', '3:1', '10:1']) {
    const m = MIXES.find((x) => x.id === id);
    const data = buildPareto({ mix: id, axis: 'price' });
    for (const a of apiModels()) {
      const p = data.points.find((x) => x.id === a.id);
      if (!PRICED.has(a.input.status) || !PRICED.has(a.output.status)) {
        assert.equal(p.x, null, `${a.id}: an unknown rate is no price`);
        continue;
      }
      const want = (m.in * a.input.value + m.out * a.output.value) / (m.in + m.out);
      assert.ok(p.x, `${a.id} has a price`);
      assert.ok(Math.abs(p.x.value - want) < 1e-9, `${a.id} at ${id}: ${p.x.value} ≠ ${want}`);
    }
  }
});
check('open points take the cheapest sourced serverless offer at the mix', () => {
  const byCatalog = new Map(openModels().map((m) => [m.catalogId, m.openModelId]));
  for (const mixId of ['1:3', '3:1']) {
    const m = MIXES.find((x) => x.id === mixId);
    const data = buildPareto({ mix: mixId, axis: 'price' });
    for (const model of catalog.models) {
      const p = data.points.find((x) => x.id === model.id);
      const om = byCatalog.get(model.id);
      const offers = om
        ? endpointsFor({ openModelId: om })
            .filter((e) => PRICED.has(e.price.status) && e.price.in != null && e.price.out != null)
            .map((e) => (m.in * e.price.in + m.out * e.price.out) / (m.in + m.out))
        : [];
      if (!offers.length) assert.equal(p.x, null, `${model.id} has no sourced offer`);
      else {
        assert.ok(Math.abs(p.x.value - Math.min(...offers)) < 1e-9, `${model.id} at ${mixId}`);
        assert.equal(p.x.offers, offers.length);
      }
    }
  }
});

// ---------- the real data ----------
const VIEWS = [
  { name: 'Arena × price 3:1', args: { quality: 'elo', axis: 'price', mix: '3:1' } },
  { name: 'Arena × price 1:1', args: { quality: 'elo', axis: 'price', mix: '1:1' } },
  { name: 'ECI × price', args: { quality: 'eci', axis: 'price' } },
  { name: 'Arena × memory 8-bit', args: { quality: 'elo', axis: 'memory', bits: 8 } },
  { name: 'Arena × memory 4-bit', args: { quality: 'elo', axis: 'memory', bits: 4 } },
  {
    name: 'Arena × speed on an M5 Max',
    args: { quality: 'elo', axis: 'speed', c: ctxOf({ hw: 'm5max' }) },
  },
  {
    name: 'ECI × memory on an RTX 4090 desktop',
    args: { quality: 'eci', axis: 'memory', c: ctxOf({ hw: 'desktop4090' }) },
  },
];
for (const { name, args } of VIEWS) {
  const data = buildPareto(args);
  check(`${name}: the axis asked for`, () => assert.equal(data.axis.id, args.axis));
  check(`${name}: frontier matches brute force`, () => {
    const pts = data.plotted.map((p) => ({ id: p.id, x: p.x.value, y: p.y.value }));
    assert.ok(pts.length >= 5, `only ${pts.length} points plotted`);
    assert.deepEqual(new Set(data.frontier), bruteFrontier(pts, data.axis.better));
    // Scores rise along the frontier while x gets worse.
    const fr = data.frontier.map((id) => data.plotted.find((p) => p.id === id));
    for (let i = 1; i < fr.length; i++) {
      assert.ok(fr[i].y.value > fr[i - 1].y.value, `${fr[i].id} does not score higher`);
      const worse =
        data.axis.better === 'lower'
          ? fr[i].x.value > fr[i - 1].x.value
          : fr[i].x.value < fr[i - 1].x.value;
      assert.ok(worse, `${fr[i].id} is not ${data.axis.better === 'lower' ? 'dearer' : 'slower'}`);
    }
    for (const p of data.plotted) assert.equal(p.frontier, data.frontier.includes(p.id), p.id);
  });
  check(`${name}: gaps below the frontier`, () => {
    for (const p of data.plotted) {
      const best = Math.max(
        ...data.plotted
          .filter((q) =>
            data.axis.better === 'lower' ? q.x.value <= p.x.value : q.x.value >= p.x.value,
          )
          .map((q) => q.y.value),
      );
      assert.ok(Math.abs(p.gap - (best - p.y.value)) < 1e-9, `${p.id}: gap ${p.gap}`);
      if (p.frontier) assert.equal(p.gap, 0, p.id);
      else
        assert.ok(p.gap > 0 && data.frontier.includes(p.gapTo), `${p.id} names its frontier point`);
    }
  });
  check(`${name}: nothing unscored or without x is plotted, nothing at 0`, () => {
    assert.equal(data.plotted.length + data.strip.length, data.points.length);
    for (const p of data.plotted) {
      assert.ok(Number.isFinite(p.y.value) && p.y.value > 0, `${p.id} score ${p.y.value}`);
      assert.ok(Number.isFinite(p.x.value) && p.x.value > 0, `${p.id} x ${p.x.value}`);
      assert.equal(p.missing.length, 0, p.id);
    }
    for (const p of data.strip) {
      assert.ok(!p.y || !p.x, `${p.id} has both and is not plotted`);
      // The half it does have is real; the missing half is null, never a 0 standing in for it.
      if (p.y) assert.ok(p.y.value > 0, `${p.id} score ${p.y.value}`);
      if (p.x) assert.ok(p.x.value > 0, `${p.id} x ${p.x.value}`);
      for (const m of p.missing) assert.equal(m.what === 'score' ? p.y : p.x, null, p.id);
      assert.ok(p.missing.length, `${p.id} gives no reason`);
      for (const m of p.missing) assert.ok(m.why && m.key, `${p.id}: ${m.what} without words`);
      assert.ok(!data.plotted.includes(p));
    }
  });
  check(`${name}: every point has a source`, () => {
    for (const p of data.plotted) {
      assert.ok(p.y.source && /^https:\/\//.test(p.y.url), `${p.id} score source`);
      assert.match(p.y.date, DATE, `${p.id} score date`);
      assert.ok(p.y.licence, `${p.id} score licence`);
      if (data.axis.id === 'price') {
        assert.match(p.x.url, /^https:\/\//, `${p.id} price source`);
        assert.doesNotMatch(p.x.url, /openrouter/i, `${p.id} priced from OpenRouter`);
        assert.match(p.x.checked, DATE, `${p.id} price date`);
      } else if (data.axis.id === 'memory') {
        assert.match(p.x.url, /^https:\/\/huggingface\.co\//, `${p.id} size source`);
        assert.match(p.x.checked, DATE, `${p.id} size date`);
        assert.ok(p.x.bits >= data.bits, `${p.id} drawn at ${p.x.bits} bits`);
      } else {
        assert.equal(p.x.est, true, `${p.id} speed not labelled an estimate`);
        assert.match(p.x.source, /estimate/, `${p.id} speed source`);
      }
    }
  });
}

check('models without a score or a price stay off the chart, with the reason', () => {
  const data = buildPareto({ axis: 'price' });
  const at = (id) => data.points.find((p) => p.id === id);
  // A world model with no general benchmark: never plotted, its gap said.
  assert.ok(data.strip.includes(at('q35b')));
  assert.ok(at('q35b').missing.some((m) => m.what === 'score' && m.gap));
  // Scored, and no vendor-sourced offer serves it: priced only through models.dev community
  // data, and the point says so.
  assert.ok(at('q122').y && at('q122').x);
  assert.match(at('q122').x.community, /^source: models\.dev \(community, MIT\), last_updated /);
  assert.ok(at('q35b').missing.some((m) => m.key === 'nooffer'));
  // Closed models have no size: on the memory axis they are listed, not drawn.
  const mem = buildPareto({ axis: 'memory' });
  for (const p of mem.points.filter((x) => x.kind === 'api'))
    assert.ok(mem.strip.includes(p) && p.missing.some((m) => m.key === 'closed'), p.id);
});

check('one point per catalog model and per current API model', () => {
  const ids = paretoModels().map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    new Set(ids),
    new Set([...catalog.models.map((m) => m.id), ...apiModels().map((a) => a.id)]),
  );
});

check('a point picks through the rail’s own actions, which the engine takes', () => {
  for (const r of paretoModels()) {
    if (r.kind === 'open') {
      assert.deepEqual(r.actions, [`set:family:${r.model.family}`, `set:model:${r.id}`]);
      let s = initialState();
      for (const a of r.actions) s = applyTurn(s, parseAction(s, a)).state;
      assert.equal(s.values.model, r.id, `${r.id} not chosen`);
      assert.equal(s.values.family, r.model.family);
    } else {
      assert.deepEqual(r.actions, ['set:route:model_api', `set:apiModel:${r.id}`]);
      let s = initialState();
      for (const a of r.actions) s = applyTurn(s, parseAction(s, a)).state;
      assert.equal(s.values.apiModel, r.id, `${r.id} not chosen`);
    }
  }
});

check('the axis follows the route; speed only with a machine', () => {
  assert.equal(defaultAxis({ route: 'own_device' }), 'memory');
  assert.equal(defaultAxis({ route: 'rented_gpu' }), 'memory');
  assert.equal(defaultAxis({ route: 'hosted_weights' }), 'price');
  assert.equal(defaultAxis({ route: 'model_api' }), 'price');
  assert.equal(defaultAxis({}), 'price');
  assert.equal(defaultAxis({ hw: { id: 'm5max' } }), 'memory');
  assert.equal(buildPareto({ axis: 'speed' }).axis.id, 'price', 'no machine: no speed axis');
  assert.equal(buildPareto({ c: ctxOf({ route: 'own_device' }) }).axis.id, 'memory');
});

check('models that do not fit the chosen machine are dimmed, not hidden', () => {
  const c = ctxOf({ hw: 'desktop4090', ram: 32 });
  const data = buildPareto({ c, axis: 'price' });
  const dim = data.points.filter((p) => p.dimmed);
  assert.ok(dim.length > 0, 'something does not fit a 24 GB card with 32 GB RAM');
  for (const p of dim) assert.ok(['none', 'beside_none'].includes(p.fit), p.id);
  assert.ok(
    dim.some((p) => data.plotted.includes(p)),
    'a dimmed model is still drawn',
  );
  assert.ok(!data.points.some((p) => p.kind === 'api' && p.dimmed), 'API models are not judged');
});

check('the shortlist chart: cost at your use against the task score; a click chooses', () => {
  let s = initialState();
  for (const a of [
    'set:fromCode:true',
    'set:route:model_api',
    'set:task:coding',
    'set:requestsPerDay:1000',
    'set:inputTokens:20000',
    'set:outputTokens:500',
  ])
    s = applyTurn(s, parseAction(s, a)).state;
  const c = context(s);
  assert.ok(offerChartable(c), 'an API shortlist can be charted');
  const data = buildOfferChart(c);
  assert.equal(data.task.id, 'coding');
  assert.ok(data.plotted.length >= 2, 'offers to compare');
  assert.ok(data.basis, 'the cost axis says its basis');
  for (const p of data.plotted) {
    assert.ok(p.x > 0 && Number.isFinite(p.y), p.name);
    assert.equal(p.score.name, data.axis.name, `${p.name}: one test on the y axis`);
    assert.ok(p.score.sourceName && p.score.checked, `${p.name}: the score names its source`);
  }
  for (const p of data.points.filter((x) => x.y == null))
    assert.ok(p.missing === 'noscore' && !data.plotted.includes(p), `${p.name}: never drawn at 0`);
  const p = data.plotted[0];
  const chosen = context(applyTurn(s, parseAction(s, p.action)).state);
  assert.equal(chosen.candidate?.key, p.id, 'the point’s action chooses that offer');
});

check('the shortlist chart: an offer without a score or a cost is in the strip, not at 0', () => {
  const scored = 'anthropic:claude-haiku-5-5';
  const cand = (key, id, amount) => ({
    key,
    title: key,
    kind: 'api',
    id,
    action: `set:apiModel:${id}`,
    monthlyCost: { amount, currency: 'USD', basisCode: 'usage', unknowns: [], sources: [] },
  });
  const data = buildOfferChart({
    route: 'model_api',
    task: { id: 'coding', label: 'Coding' },
    shortlist: [cand('a', scored, 10), cand('b', 'no-such-model', 5), cand('c', scored, null)],
  });
  assert.deepEqual(
    data.plotted.map((x) => x.id),
    ['a'],
  );
  assert.deepEqual(Object.fromEntries(data.strip.map((x) => [x.id, x.missing])), {
    b: 'noscore',
    c: 'cost',
  });
  assert.deepEqual(data.frontier, ['a']);
});

if (failures.length) {
  console.error(`pareto: ${failures.length} failure(s)\n${failures.join('\n')}`);
  process.exit(1);
}
const price = paretoCoverage({ axis: 'price' });
const eci = paretoCoverage({ quality: 'eci', axis: 'price' });
const mem = paretoCoverage({ axis: 'memory' });
console.log(
  `pareto: ${price.models} models (${catalog.models.length} catalog, ${price.models - catalog.models.length} API); ` +
    `Arena score ${price.scored}, ECI ${eci.scored}; sourced price ${price.valued} (both ${price.both}, ` +
    `neither ${price.neither}); size at 8 bits or more ${mem.valued} (with Arena ${mem.both}); all checks pass`,
);
