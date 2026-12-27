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
import { applyTurn, initialState, narrate, parseAction, viewModel } from './engine.js';
import { makeContext, phrases, SLOT } from './domain.js';
import { costText, purchaseText, upfrontText } from './candidate-view.js';
import { routeCost } from './route-gauge.js';
import { faultsOf } from './speech.js';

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

check('Workspace: click flow asks subscription status and card, gauge and Compare agree', () => {
  const hostedPlan = 'workspace-business-starter';
  const plan = plansFile.plans.find((p) => p.id === hostedPlan);
  // Exercise the active offer even after the snapshot ages out.
  mock.timers.enable({ apis: ['Date'], now: Date.parse(plan.priceAudit.checked) });
  try {
    let turn = 0;
    const tap = (s, action, checkVoice = false) => {
      turn += 1;
      const out = applyTurn(s, parseAction(s, action));
      if (checkVoice) {
        for (const t of [turn, turn + 1]) {
          const { voice } = narrate(s, out.state, out.events, { turn: t });
          assert.deepEqual(faultsOf(voice), [], `${action} (turn ${t}): voice rules`);
        }
      }
      return out.state;
    };
    // Click flow reaches the team shortlist, then picks Google Workspace Business Starter for 50 seats.
    let s = initialState();
    for (const a of [
      'set:forTeam:true',
      'set:org:team',
      'set:route:assistant_app',
      'set:seats:50',
      'set:dataClass:none',
      'set:requirements:none',
      'close',
    ])
      s = tap(s, a);
    assert.equal(viewModel(s).displayed[0], 'hostedPlan');
    s = tap(s, `set:hostedPlan:${hostedPlan}`, true);
    // The click flow asks whether the team already has Workspace (no tier name needed).
    const askedVm = viewModel(s);
    assert.equal(askedVm.displayed[0], 'workspaceCustomer');
    assert.equal(askedVm.complete, false);
    const actions = askedVm.sections.flatMap((sec) => (sec.items ?? []).map((i) => i.action));
    assert.ok(actions.includes('set:workspaceCustomer:existing'));
    assert.ok(actions.includes('set:workspaceCustomer:new'));
    assert.ok(actions.includes('set:workspaceCustomer:unknown'));

    // Before answering (unknown), list pricing ($4,200) shows with a conditional offer.
    const unknown = makeContext(s.values);
    assert.equal(routeCost(unknown.candidate).ladder.at(-1).amount, 4200);
    assert.ok(
      unknown.shortlistInfo.seatsLine.includes(
        '50 × $7 a seat a month = $350 a month, $4,200 a year',
      ),
    );
    assert.ok(
      unknown.shortlistInfo.seatsLine.includes(
        'New Google Workspace customers: from $280 a month (20 × $3.50 + 30 × $7)',
      ),
    );
    assert.ok(unknown.shortlistInfo.seatsLine.includes('first year from $3,990'));
    const unknownCost = costText(unknown.candidate.monthlyCost);
    assert.equal(unknownCost.main, '$350');
    assert.equal(unknownCost.offer.conditional, true);
    assert.equal(unknownCost.offer.intro, 'from $280/month');
    assert.equal(unknownCost.offer.firstYear, 'from $3,990');
    assert.equal(upfrontText(unknown.candidate.upfront).none, true);

    // Answering "existing" (no tier name) completes with $4,200 list pricing and no promo.
    const existingState = tap(s, 'set:workspaceCustomer:existing', true);
    assert.equal(viewModel(existingState).complete, true);
    const existing = makeContext(existingState.values);
    assert.equal(routeCost(existing.candidate).ladder.at(-1).amount, 4200);
    assert.ok(existing.shortlistInfo.seatsLine.includes('50 × $7'));
    assert.doesNotMatch(existing.shortlistInfo.seatsLine, /\$280|\$3,990/);
    assert.equal(costText(existing.candidate.monthlyCost).offer, undefined);
    assert.equal(
      costText(existing.candidate.monthlyCost).billing,
      '$7/seat/month billed monthly on a one-year commitment',
    );

    // Answering "new" applies the capped 20-seat 3-month offer across plan card, gauge and Compare.
    const newState = tap(s, 'set:workspaceCustomer:new', true);
    assert.equal(viewModel(newState).complete, true);
    const confirmed = makeContext(newState.values);
    assert.equal(confirmed.candidate.id, hostedPlan);
    const year = routeCost(confirmed.candidate).ladder.at(-1);
    assert.equal(year.amount, 3990);
    assert.match(year.per, /billed monthly on a one-year commitment.*first 20 seats/);
    assert.match(
      confirmed.shortlistInfo.seatsLine,
      /50 seats billed monthly on a one-year commitment/,
    );
    assert.ok(
      confirmed.shortlistInfo.seatsLine.includes('from $280 a month (20 × $3.50 + 30 × $7)'),
    );
    assert.ok(
      confirmed.shortlistInfo.seatsLine.includes('Then $350 a month. First year from $3,990.'),
    );
    const cost = costText(confirmed.candidate.monthlyCost);
    assert.equal(cost.main, '$350');
    assert.equal(cost.offer.conditional, false);
    assert.equal(cost.offer.regularLabel, 'regular monthly price');
    assert.equal(cost.offer.intro, 'from $280/month');
    assert.equal(cost.offer.firstYear, 'from $3,990');
    assert.match(cost.billing, /billed monthly.*first 20 seats.*new customers/);
    assert.equal(upfrontText(confirmed.candidate.upfront).none, true);

    // Answering "not sure" completes with list pricing and the conditional offer.
    const unsureState = tap(s, 'set:workspaceCustomer:unknown', true);
    assert.equal(viewModel(unsureState).complete, true);
    const unsure = makeContext(unsureState.values);
    assert.equal(routeCost(unsure.candidate).ladder.at(-1).amount, 4200);
    assert.equal(costText(unsure.candidate.monthlyCost).offer.conditional, true);

    // Already listing a Workspace tier in `have` skips the subscription question and uses list.
    const held = makeContext({
      route: 'assistant_app',
      org: 'team',
      seats: 50,
      hostedPlan,
      have: ['workspace-enterprise'],
    });
    assert.equal(held.workspaceCustomerAsk, false);
    assert.equal(routeCost(held.candidate).ladder.at(-1).amount, 4200);
    assert.equal(costText(held.candidate.monthlyCost).offer, undefined);
  } finally {
    mock.timers.reset();
  }
});

check(
  'Workspace: quote caches expire at the UTC cutoff with the same inputs in one session',
  () => {
    const hostedPlan = 'workspace-business-starter';
    const promo = plansFile.plans
      .find((p) => p.id === hostedPlan)
      .billing.find((b) => b.kind === 'promo');
    // 1 second before day 15 (2027-01-08T23:59:59Z for a 2026-12-25 check).
    const beforeCutoff = Date.parse(promo.checked) + 15 * 86_400_000 - 1000;
    mock.timers.enable({ apis: ['Date'], now: beforeCutoff });
    try {
      const newInputs = {
        route: 'assistant_app',
        org: 'team',
        seats: 50,
        hostedPlan,
        workspaceCustomer: 'new',
      };
      const unknownInputs = { route: 'assistant_app', org: 'team', seats: 50, hostedPlan };

      // Populate both CONTEXTS and ROUTE_CACHE before the UTC cutoff.
      const day14New = makeContext(newInputs);
      const day14Unknown = makeContext(unknownInputs);
      assert.equal(routeCost(day14New.candidate).ladder.at(-1).amount, 3990);
      assert.equal(costText(day14New.candidate.monthlyCost).offer.firstYear, 'from $3,990');
      assert.equal(routeCost(day14Unknown.candidate).ladder.at(-1).amount, 4200);
      assert.equal(costText(day14Unknown.candidate.monthlyCost).offer.conditional, true);

      // Roll over to 00:00:00Z on day 15 in the same session with the exact same inputs.
      mock.timers.tick(1000);
      const day15New = makeContext(newInputs);
      const day15Unknown = makeContext(unknownInputs);
      assert.notEqual(day15New, day14New);
      assert.equal(routeCost(day15New.candidate).ladder.at(-1).amount, 4200);
      assert.equal(costText(day15New.candidate.monthlyCost).offer, undefined);
      assert.doesNotMatch(day15New.shortlistInfo.seatsLine, /\$280|\$3,990/);
      assert.equal(day15New.workspaceCustomerAsk, false);

      assert.notEqual(day15Unknown, day14Unknown);
      assert.equal(routeCost(day15Unknown.candidate).ladder.at(-1).amount, 4200);
      assert.equal(costText(day15Unknown.candidate.monthlyCost).offer, undefined);
      assert.equal(day15Unknown.workspaceCustomerAsk, false);
    } finally {
      mock.timers.reset();
    }
  },
);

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
