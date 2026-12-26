// Guards for the depth findings of review r8, one per class: setups compared in one list share a
// version or name it and never lead with a version below 4 bits while one of 4 or more serves
// (D-1); a colocation plan's month counts its rent as a range, on screen and in the voice (D-2);
// "a year" is a plan's cheapest yearly billing, said which (D-3); a store's dated price is rounded
// and shows its date (D-4); an app plan's card gives seats × price and, when sales-led, how to get a
// quote (D-5); the spoken cost keeps the caveat the screen shows (D-6); simple mode's model size
// carries no unexplained lookup-table note (S-11).
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import catalog from './catalog.json' with { type: 'json' };
import plansFile from './offers/plans.json' with { type: 'json' };
import { applyTurn, initialState } from './engine.js';
import { makeContext, phrases, SLOT } from './domain.js';
import { costText, purchaseText, upfrontText } from './candidate-view.js';
import { routeCost } from './route-gauge.js';

const A = catalog.assumptions;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.error(`not ok - ${name}\n  ${e.stack ?? e}`);
  }
}
const run = (acts) =>
  acts.reduce(
    (state, [slot, value]) => applyTurn(state, [{ type: 'set', slot, value }]).state,
    initialState(),
  ).values;

check(
  'D-1: a setups list shares one version of 4+ bits, names any other, never leads below 4',
  () => {
    // Every model with a version below 4 bits and one of 4 or more, on the two server roles.
    const models = catalog.models.filter(
      (m) =>
        m.artifacts.some((a) => a.bits < A.minDefaultBits) &&
        m.artifacts.some((a) => a.bits >= A.minDefaultBits),
    );
    assert.ok(models.length > 0);
    let lists = 0;
    for (const m of models)
      for (const route of ['own_server', 'own_device']) {
        const c = makeContext(
          run([
            ['route', route],
            ['org', 'company'],
            ['model', m.id],
            ['concurrency', 1],
            ['usage', 'chat'],
          ]),
        );
        const items = SLOT('solutions')
          .options(c)
          .map((o) => o.item ?? o);
        if (!items.length) continue;
        lists++;
        const shared = items[0].sharedBits;
        if (items.some((it) => it.bits >= A.minDefaultBits))
          assert.ok(shared >= A.minDefaultBits, `${m.id} ${route}: shared ${shared}`);
        for (const it of items) {
          // A row shares the list's version or names its own.
          if (it.bits === shared) assert.equal(it.versionVs, null);
          else assert.ok(it.versionVs, `${m.id}: ${it.id} differs unnamed`);
        }
        // A machine's first row (simple mode shows one per title) is never below 4 bits while one of
        // 4 or more serves on that machine.
        const first = new Map();
        for (const it of items) if (!first.has(it.hwId)) first.set(it.hwId, it);
        for (const [hw, it] of first)
          if (items.some((o) => o.hwId === hw && o.bits >= A.minDefaultBits))
            assert.ok(
              it.bits >= A.minDefaultBits,
              `${m.id} ${route}: ${hw} leads at ${it.bits}-bit`,
            );
      }
    assert.ok(lists > 0);
    // The row a different version shows names it on the simple-mode line (the speed).
    const vs = phrases.say('solutions.speed', {
      item: { versionVs: 'weaker', bits: 2, sharedBits: 4, perStreamTps: 100, aggregateTps: 100 },
    });
    assert.match(vs, /^2-bit, weaker answers than 4-bit/);
  },
);

const coloValues = run([
  ['route', 'buy_or_colo'],
  ['org', 'company'],
  ['model', 'q4_35'],
  ['concurrency', 1],
  ['nodesSpare', 0],
  ['system', 'supermicro-sys-422ga-nrt-02-g2'],
]);

check('D-2: a colocation plan counts its rent: the month is a range, on screen and spoken', () => {
  const c = makeContext(coloValues);
  const x = c.candidate;
  assert.ok(x?.monthlyCost?.rent, 'rent range');
  const { low, high } = x.monthlyCost.total;
  assert.ok(low > x.monthlyCost.amount && high > low);
  // The energy part is full power around the clock: an upper bound, "up to" (D6).
  assert.match(c.headline.text, /\$[\d,]+–\$[\d,]+ a month: energy up to .* colocation rent/);
  assert.match(c.headline.spoken, /up front, from \$[\d,]+ a month with rent$/);
  assert.match(purchaseText(x).total, /–/);
  // The plan, the row and the gauge (its long and its phone line) give the same range and the
  // same energy part, labelled the same way. The energy part is an upper bound (D6): "up to",
  // and no "+" on the month.
  const said = (t) => {
    const m =
      /(\$[\d,]+–\$[\d,]+) ?(?:a month|\/month|\/mo): energy up to (\$[\d,]+) \+ colocation rent/.exec(
        t,
      );
    assert.ok(m, t);
    return m.slice(1).join(' | ');
  };
  const plan = said(c.headline.text);
  const r = routeCost(x);
  for (const t of [purchaseText(x).month, r.text]) assert.equal(said(t), plan, t);
  // The phone's line is short and rounded, and shows the month's whole range (D-1): no cents,
  // both ends in one unit ("$222K + $2.3–4.0K+/mo").
  assert.match(r.short, /^\$[\d.]+[KM] \+ \$[\d.]+–[\d.]+[KM]?\+?\/mo$/, r.short);
  assert.doesNotMatch(r.short, /\.\d\d\b/, r.short);
  assert.ok(x.threeYear.high > x.threeYear.low);
});

check('D-4: a store price read on a date is rounded on screen and shows that date', () => {
  const c = makeContext(coloValues);
  const x = c.candidate;
  assert.ok(x.upfront.asOf);
  for (const text of [c.headline.text, purchaseText(x).upfront, routeCost(x).text]) {
    assert.match(text, /as of \d{1,2} [A-Z][a-z]{2} \d{4}/, text);
    assert.doesNotMatch(text, /\$[\d,]+\.\d\d\b/, text);
  }
});

const teamPlan = (plan) =>
  makeContext(
    run([
      ['route', 'assistant_app'],
      ['org', 'team'],
      ['dataClass', 'health'],
      ['seats', 10],
      ['requirements', 'baa'],
      ['hostedPlan', plan],
    ]),
  );

check(
  'D-3: a year is the cheapest yearly billing, said which, never the monthly rate unnamed',
  () => {
    const c = teamPlan('m365-copilot-business');
    const mc = c.candidate.monthlyCost;
    const annual = mc.terms.filter((t) => t.kind === 'annual').sort((a, b) => a.value - b.value)[0];
    assert.ok(annual);
    assert.equal(mc.year.amount, Math.round(annual.amount * 1200) / 100);
    assert.ok(mc.year.amount < mc.amount * 12);
    const year = routeCost(c.candidate).ladder.at(-1);
    assert.match(year.per, /^a year, (billed yearly|at the monthly rate)/);
    // Every paid plan's year says which billing it is.
    for (const p of ['chatgpt-business', 'm365-copilot-business']) {
      const y = teamPlan(p).candidate?.monthlyCost?.year;
      if (y) assert.match(y.label, /billed yearly|at the monthly rate/, p);
    }
  },
);

check('Workspace: the plan card, gauge and Compare agree on a 50-seat quote', () => {
  const hostedPlan = 'workspace-business-starter';
  const plan = plansFile.plans.find((p) => p.id === hostedPlan);
  // Exercise the active offer even after the snapshot ages out.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(plan.priceAudit.checked) });
  try {
    const quote = (have) =>
      makeContext({ route: 'assistant_app', org: 'team', seats: 50, hostedPlan, have });
    const { candidate, shortlistInfo } = quote([]);
    assert.equal(candidate.id, hostedPlan);
    const year = routeCost(candidate).ladder.at(-1);
    assert.equal(year.amount, 3990);
    assert.match(year.per, /billed monthly on a one-year commitment.*first 20 seats/);
    assert.match(shortlistInfo.seatsLine, /50 seats billed monthly on a one-year commitment/);
    assert.ok(shortlistInfo.seatsLine.includes('from $280 a month (20 × $3.50 + 30 × $7)'));
    assert.ok(shortlistInfo.seatsLine.includes('Then $350 a month. First year from $3,990.'));
    const cost = costText(candidate.monthlyCost);
    assert.equal(cost.main, '$350');
    assert.match(cost.billing, /billed monthly.*first 20 seats.*new customers/);
    assert.equal(upfrontText(candidate.upfront).none, true);

    const existing = quote(['workspace-enterprise']);
    assert.equal(routeCost(existing.candidate).ladder.at(-1).amount, 4200);
    assert.ok(existing.shortlistInfo.seatsLine.includes('50 × $7'));
    assert.equal(
      costText(existing.candidate.monthlyCost).billing,
      '$7/seat/month billed monthly on a one-year commitment',
    );
  } finally {
    mock.timers.reset();
  }
});

check('D-5: a team plan card gives seats × price and, sales-led, how to get a quote', () => {
  const m = teamPlan('m365-copilot-business');
  assert.match(m.shortlistInfo.seatsLine, /10 × \$[\d.]+ a seat a month = \$[\d,.]+ a month/);
  const e = teamPlan('chatgpt-enterprise');
  assert.ok(e.candidate.salesLed);
  assert.match(e.shortlistInfo.quoteLine, /quote for 10 seats/);
});

check('D-6: the spoken API cost keeps the caveat the screen shows', () => {
  const c = makeContext({
    route: 'model_api',
    fromCode: true,
    task: 'conversation',
    requestsPerDay: 100,
    inputTokens: 1000,
    outputTokens: 200,
    apiModel: 'google:gemini-4-carbon',
  });
  assert.match(c.headline.text, /not counting reasoning tokens/);
  assert.match(c.headline.spoken, /not counting reasoning tokens/);
});

check('S-11: simple mode names no lookup table; advanced does', () => {
  const item = { lookupParamsB: 20, goodFor: [] };
  for (const k of ['use.small', 'use.mid', 'use.large', 'use.huge']) {
    assert.doesNotMatch(phrases.say(k, { item }, { detail: 2 }), /lookup/, k);
    assert.match(phrases.say(k, { item }, { detail: 3 }), /lookup table/, k);
  }
});

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
