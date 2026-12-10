// A plan's money, said honestly everywhere it is shown (review r6 D-1, D-3, D-5):
// - every figure worked out over time uses one day count (a month is 365/12 days, a year 12 months);
// - a plan's headline cost names every priced part (what is bought up front and the month), and a
//   month that is energy alone is called energy, never "the cost";
// - a plan row that states a figure says where it comes from: its pages, or how it is worked out
//   here from them, never "source unknown" while its inputs have sources.
// Walks each route to its plan through the engine, as a visitor clicking the first option would.
// Run: node app/plan-costs.check.mjs
import assert from 'node:assert/strict';
import { apiModels, apiQuote, breakEven, economicsFor, outputTokensPerMonth } from './offers.js';
import { routeCost } from './route-gauge.js';
import { DAYS_PER_MONTH, NUMBER, approx, namedNumber } from './units.js';
import { upfrontFigure } from './candidate-view.js';
import { applyTurn, context, initialState, narrate, parseAction, viewModel } from './engine.js';
import { phrases } from './domain.js';
import { spokenLine } from './speech.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

// Each route's answers up to its plan; any step left is answered with its first option.
const ROUTES = {
  own: ['set:family:qwen', 'set:model:q36', 'set:hw:desktop5090', 'set:ram:64'],
  app: ['set:route:assistant_app', 'set:needs:writing', 'set:use:regular', 'set:hostedPlan:'],
  api: ['set:fromCode:true', 'set:route:model_api', 'set:task:conversation', 'set:use:regular'],
  hosted: [
    'set:fromCode:true',
    'set:route:hosted_weights',
    'set:task:conversation',
    'set:use:regular',
    'set:family:qwen',
    'set:model:q36',
  ],
  rent: [
    'set:fromCode:true',
    'set:route:rented_gpu',
    'set:hoursPerMonth:100',
    'set:family:qwen',
    'set:model:q36',
  ],
  server: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:own_server',
    'set:family:qwen',
    'set:model:q36',
    'set:concurrency:16',
    'set:usage:chat',
    'set:solutions:',
  ],
  colo: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:buy_or_colo',
    'set:family:qwen',
    'set:model:q36',
    'set:concurrency:256',
    'set:nodesSpare:1',
    'set:system:',
  ],
  hybrid: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:hybrid',
    'set:legs:own_server.restricted.50+model_api.public.50',
  ],
};

/** The route walked to its plan: the context, the view and the last reply. */
function walk(steps) {
  let state = initialState();
  let reply = null;
  const taken = new Set();
  const act = (a) => {
    taken.add(a);
    const prev = state;
    const out = applyTurn(state, parseAction(state, a));
    state = out.state;
    reply = narrate(prev, state, out.events, { turn: taken.size });
  };
  const onScreen = () =>
    viewModel(state)
      .sections.flatMap((s) => [...(s.items ?? []), ...(s.more ?? [])])
      .map((i) => i.action)
      .filter((a) => a?.startsWith('set:'));
  const offered = () => {
    const c = context(state);
    return [...(c.shortlist ?? []), ...(c.notConfirmed ?? []), ...(c.more ?? [])]
      .map((x) => x.action)
      .filter(Boolean);
  };
  for (const s of steps) {
    const hit = [...onScreen(), ...offered()].find((a) => a.startsWith(s));
    if (hit) act(hit);
  }
  const seen = new Set();
  for (let n = 0; n < 40 && !viewModel(state).complete; n++) {
    const id = viewModel(state).displayed[0];
    if (seen.has(id)) {
      act('close');
      continue;
    }
    seen.add(id);
    // The step on screen first (its own options, then its shortlist), else any open option.
    const own = (a) => a.startsWith(`set:${id}:`) && !taken.has(a);
    const next =
      onScreen().find(own) ??
      offered().find(own) ??
      onScreen().find((a) => !taken.has(a) && !/^set:(route|advice|fromCode|forTeam):/.test(a)) ??
      offered().find((a) => !taken.has(a));
    act(next ?? 'close');
  }
  const vm = viewModel(state);
  assert.ok(vm.complete, `the walk reaches a plan (${steps.join(' ')})`);
  return { c: context(state), vm, reply };
}
const walked = Object.fromEntries(Object.entries(ROUTES).map(([k, s]) => [k, walk(s)]));
/** A plan's summary rows: [cls, text, size, sources?]. */
const rowsOf = (vm) =>
  vm.sections.filter((s) => s.type === 'summary').flatMap((s) => s.lines.slice(1));

// ---------------------------------------------------------------- one day count
check('derived money: a month is the day × 365/12 and a year 12 months, on every route', () => {
  const shape = { requestsPerDay: 1000, inputTokens: 2000, outputTokens: 500 };
  for (const m of apiModels().slice(0, 12)) {
    const month = apiQuote({ modelId: m.id, ...shape })?.monthly.amount;
    const day = apiQuote({ modelId: m.id, ...shape, days: 1 })?.monthly.amount;
    if (month == null || day == null) continue;
    assert.ok(near(month, day * DAYS_PER_MONTH), `${m.id}: ${month} ≠ ${day} × 365/12`);
  }
  assert.ok(
    near(
      outputTokensPerMonth({ requestsPerDay: 1000, outputTokens: 500 }),
      500_000 * DAYS_PER_MONTH,
    ),
  );
  const b = breakEven({ fixedMonthly: 1500, apiPerRequest: 0.001, capacityRequestsPerDay: 1e5 });
  assert.ok(near(b.requestsPerDay * DAYS_PER_MONTH * 0.001, 1500));
  for (const p of b.series) assert.ok(near(p.api, p.requestsPerDay * DAYS_PER_MONTH * 0.001));
  // The gauge's day, month and year, and the economics' year, on each priced route.
  for (const route of ['api', 'hosted', 'rent']) {
    const x = walked[route].c.candidate;
    const g = routeCost(x);
    assert.equal(g.per, 'month', route);
    const [day, month, year] = g.ladder;
    assert.ok(near(day.amount * DAYS_PER_MONTH, month.amount), `${route}: day × 365/12`);
    assert.ok(near(year.amount, month.amount * 12), `${route}: year = 12 months`);
    assert.ok(day.text.startsWith(approx(month.amount / DAYS_PER_MONTH, 'USD')), day.text);
  }
  // Cash over the years against an API at the same use: a year is 365 days of its requests.
  const api = walked.api.c.candidate;
  const scenario = walked.api.c.scenario;
  const e = economicsFor(walked.colo.c.candidate, { scenario, reference: api });
  const perRequest = e.reference.perRequest?.amount ?? e.reference.perRequest;
  assert.ok(Number.isFinite(perRequest), 'the reference has a cost per request');
  assert.ok(near(e.tco.years[0].api.amount, perRequest * scenario.requestsPerDay * 365));
});

// ---------------------------------------------------------------- the headline
check(
  'headline cost: every priced part, the same on the plan, in the reply and in the voice',
  () => {
    for (const [route, { c, vm, reply }] of Object.entries(walked)) {
      const h = c.headline;
      assert.ok(h?.text && h.short, `${route}: a headline`);
      const x = c.candidate;
      const up =
        route === 'hybrid'
          ? c.hybridTotal?.upfront?.amount
          : x?.kind === 'system'
            ? x.upfront?.amount
            : x
              ? null
              : c.hwPrice?.priceUsd;
      // A server's month with colocation rent is a range: the headline's month is its low end.
      const month =
        route === 'hybrid'
          ? c.hybridTotal?.amount
          : x
            ? (x.monthlyCost?.total?.low ?? x.monthlyCost?.amount)
            : c.facility?.monthly?.amount;
      // Every priced part is in it: the purchase and the month, with their figures.
      if (up != null) {
        assert.equal(h.upfront, up, `${route}: up front`);
        assert.match(h.text, /up front/, `${route}: ${h.text}`);
        const fig =
          x?.kind === 'system' ? upfrontFigure(x.upfront) : `$${up.toLocaleString('en-US')}`;
        assert.ok(h.text.includes(fig), `${route}: "${fig}" in "${h.text}"`);
      }
      if (month != null) {
        assert.equal(h.monthly, month, `${route}: the month`);
        // A free plan (D-2 ranks one first where its sourced limits cover the use) reads "no fee"
        // (never "ChatGPT Free, free", N-1).
        assert.match(h.text, month === 0 ? /^no fee\b/i : /a month/, `${route}: ${h.text}`);
      }
      if (up != null && month != null) {
        assert.match(
          h.spoken ?? '',
          /up front(?: for [^,]+)?(?:,| and) .+ a month.*?(?:; the rest of the computer isn't priced)?$/,
        );
        // D-2: a price for graphics cards alone says so, and leaves the rest of the computer
        // as unknown, on screen and in the voice.
        if (/for the graphics cards?\b/.test(h.text)) {
          assert.match(h.text, /\+ unknown for the rest of the computer/, `${route}: ${h.text}`);
          assert.match(
            h.spoken,
            /for the graphics cards?\b.*; the rest of the computer isn't priced$/,
          );
        }
        // The voice's plan line says both parts too, never the month alone.
        const heard = [reply.voice?.fact, ...(reply.voice?.more ?? [])].join(' ');
        if (/\$\d/.test(heard)) assert.match(heard, /up front/, `${route}: "${heard}"`);
      }
      if (h.spoken) {
        assert.doesNotMatch(h.spoken, /[()[\]]/, `${route}: no brackets in "${h.spoken}"`);
        assert.ok((h.spoken.match(/\$[\d,.]+/g) ?? []).length <= 2, `${route}: two figures`);
      }
      // The plan's Cost row and the reply say the headline.
      const rows = rowsOf(vm).map((l) => l[1]);
      const costRow = rows.find((t) => /^(Cost|Known so far|Together):? /.test(t));
      if (x?.kind === 'system' || route === 'server' || route === 'hybrid')
        assert.ok(
          costRow?.includes(h.text.replace(/^(Known so far|Together):? /, '')),
          `${route}: ${costRow}`,
        );
      if (x && route !== 'hybrid')
        assert.ok(reply.text.includes(h.text) || reply.text.includes(x.cost), `${route}: reply`);
    }
  },
);

check('energy is named energy, never "cost"', () => {
  for (const [route, { c, vm, reply }] of Object.entries(walked)) {
    const energyOnly =
      c.candidate?.kind === 'system' || (!c.candidate && c.facility?.monthly?.amount != null);
    if (!energyOnly) continue;
    const h = c.headline;
    // A month with colocation rent names both: its energy part, and the rent (D-2).
    const rent = Boolean(c.candidate?.monthlyCost?.total);
    assert.ok(
      h.energy != null && h.energy === (rent ? c.candidate.monthlyCost.amount : h.monthly),
      `${route}: the month is energy`,
    );
    assert.match(
      h.text,
      // The energy part is an upper bound (D6): "up to".
      rent ? /a month: energy up to .+ colocation rent/ : /a month for energy/,
      `${route}: ${h.text}`,
    );
    assert.match(
      h.spoken,
      rent
        ? /up front, from \$[\d,]+ a month with rent(?:; the rest of the computer isn't priced)?$/
        : /a month for energy(?:; the rest of the computer isn't priced)?$/,
      `${route}: ${h.spoken}`,
    );
    assert.match(h.short, rent ? /\/mo with rent$/ : /\/mo energy$/, `${route}: ${h.short}`);
    // No row or reply gives the energy month as a cost on its own.
    const said = [...rowsOf(vm).map((l) => l[1]), reply.text, ...(reply.voice?.more ?? [])];
    for (const t of said)
      assert.doesNotMatch(
        t,
        /\b(?:Cost|cost|Energy):? (?:about )?\$[\d,.]+\+? a month(?! for energy)/,
        `${route}: "${t}"`,
      );
    if (c.candidate)
      assert.match(
        routeCost(c.candidate).text,
        rent ? /: energy up to \$[\d,]+ \+ colocation rent$/ : /energy$/,
      );
  }
});

// ---------------------------------------------------------------- sources
check('a plan row with a figure names its sources or how it is worked out (no "unknown")', () => {
  const FIGURE = /\$\d|\d tok\/s|\d kW\b/;
  for (const [route, { c, vm }] of Object.entries(walked)) {
    for (const [, text, , src] of rowsOf(vm)) {
      if (!FIGURE.test(text)) continue;
      assert.ok(src, `${route}: "${text.slice(0, 60)}" carries its sources`);
      assert.ok(src.sources.length || src.derived, `${route}: "${text.slice(0, 60)}" is sourced`);
      for (const s of src.sources) assert.ok(/^https?:\/\//.test(s.url), `${route}: ${s.url}`);
    }
    // An input with a source passes it on: the cost's own pages, the machine's price page.
    const cost = rowsOf(vm).find((l) => /^(Cost|Known so far|Together)/.test(l[1]))?.[3];
    const own = [
      ...(c.candidate?.monthlyCost?.sources ?? []),
      ...(c.candidate?.upfront?.sources ?? []),
    ].filter((s) => s?.url);
    for (const s of own)
      assert.ok(
        cost?.sources.some((r) => r.url === s.url),
        `${route}: the cost row names ${s.url}`,
      );
    const price = rowsOf(vm).find((l) => /^Price:/.test(l[1]));
    if (price && c.hwPrice?.price?.source)
      assert.ok(
        price[3]?.sources.some((r) => r.url === c.hwPrice.price.source),
        `${route}: price`,
      );
  }
});

check("the voice band shows the plan's own figures; only the audio rounds", () => {
  let checked = 0;
  for (const [route, { vm, reply, c }] of Object.entries(walked)) {
    if (!reply.voice?.result) continue;
    const band = spokenLine(reply.voice);
    // The plan as shown: every word of its view (rows, figures), its headline and the option's
    // own record the rail draws it from (the quality line's score).
    const plan = JSON.stringify([vm, c.headline?.text ?? '', c.candidate ?? c.chosen ?? null]);
    // Every quantity the band writes after the option's name ("Gemini 4 Carbon:"), names such as
    // "RTX 5090" aside, is a figure on the plan.
    const said = band.slice(band.indexOf(': ') + 2);
    for (const m of said.matchAll(NUMBER)) {
      if (namedNumber(said, m.index, m[0])) continue;
      checked++;
      assert.ok(
        new RegExp(`(?<![\\d.,])${m[0].replace(/[$.]/g, '\\$&')}(?![\\d]|[.,]\\d)`).test(plan),
        `${route}: "${m[0]}" in "${band}" is not on the plan`,
      );
    }
    // The audio says the same line with its figures round: thousands to two significant digits,
    // a score on a benchmark ("1,540 on LMArena") to the nearest 10 (r9 D-9).
    for (const m of phrases.speakable(band).matchAll(NUMBER)) {
      if (namedNumber(m.input, m.index, m[0]) || !/\d,\d{3}/.test(m[0])) continue;
      const digits = m[0].replace(/[$,]/g, '');
      const score = /^\s+on\s+\p{Lu}/u.test(m.input.slice(m.index + m[0].length));
      assert.ok(
        score ? digits.endsWith('0') : digits.replace(/0+$/, '').length <= 2,
        `${route}: ${m[0]} said round`,
      );
    }
  }
  assert.ok(checked >= 8, `${checked} figures checked`);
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
