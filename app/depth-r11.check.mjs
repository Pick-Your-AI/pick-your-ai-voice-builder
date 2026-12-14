// Guards for round 11's findings that the engine and the data decide (the browser's side:
// scripts/consistency.mjs own-early builds for D4, scripts/flow-check.mjs for S1 and S2):
// - D3: health data's BAA, locked on among the must-haves, is chosen when Done is pressed with
//   nothing else picked (by tap, by the Next link past it, or typed "done"): never skipped, named
//   in the reply; a hybrid locks it too, and its public-text leg's options never need it.
// - D4: the gauge (engine.js planContext) shows the version and the engine the plan will have
//   while their steps are open.
// - D5: a free tier publishes no limits: past regular use it is never priced at $0, on screen or
//   in speech, and is said unlikely to cover the use.
// - D6: the energy formula says it is an upper bound (full power every hour).
// - D7: a maker's price is dated apart from the day its record was checked.
// - S1: a step chip or a figure part ("What it is for") reopens its question with its options; a
//   chip of a step with no question of its own is words only.
// Run: node app/depth-r11.check.mjs
import assert from 'node:assert/strict';
import { sourceRows, costText } from './candidate-view.js';
import { SLOTS } from './domain.js';
import {
  applyTurn,
  context,
  frontier,
  initialState,
  narrate,
  optionsOf,
  parseAction,
  planContext,
  viewModel,
} from './engine.js';
import { withMode } from './mode.js';
import { localActions, readLocally, screenChoices, stepsOf } from './nav-words.js';
import { economicsFor } from './offers.js';
import { buildFiguresOf } from './providers.js';
import { spokenLine } from './speech.js';
import { withDefaults } from './turns.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

/** The state after `actions` from `s` (else the start), and the last turn's reply. */
function play(actions, mode = 'simple', s = withMode(initialState(), mode)) {
  let reply = null;
  for (const a of actions) {
    const acts = parseAction(s, a);
    const turn = applyTurn(s, acts);
    const out = withDefaults(s, acts, turn, mode) ?? turn;
    reply = narrate(s, out.state, out.events);
    s = out.state;
  }
  return { s, reply };
}
/** Words typed on the screen `s` shows, read as the app reads them without Jev. */
function typed(s, text) {
  const vm = viewModel(s);
  const local = readLocally(text, { steps: stepsOf(vm), choices: screenChoices(s, vm), state: s });
  assert.ok(local, `"${text}" is read`);
  const turn = applyTurn(s, localActions(local, s, vm));
  return { s: turn.state, reply: narrate(s, turn.state, turn.events) };
}

const TEAM_HEALTH = [
  'set:forTeam:true',
  'set:org:company',
  'set:route:assistant_app',
  'set:dataClass:health',
  'set:seats:10',
];
const HYBRID = [
  'set:forTeam:true',
  'set:org:company',
  'set:route:hybrid',
  'set:legs:own_server.restricted.50+model_api.public.50',
];
const BAA = /health-data agreement \(BAA\)/;

/** The must-haves answered with the locked BAA: chosen, named, never skipped. */
function assertBaaChosen({ s, reply }, how) {
  assert.equal(s.values.requirements, 'baa', how);
  assert.ok(!(s.skipped ?? []).some((k) => k.startsWith('requirements')), `${how}: skipped`);
  assert.match(reply.text, BAA, `${how}: ${reply.text}`);
  assert.doesNotMatch(reply.text, /skipping/i, how);
  // Said, or (an acknowledgement goes first when the voice's caps leave room for one more
  // sentence only) kept for "tell me more".
  assert.match(
    `${spokenLine(reply.voice)} ${reply.voice.more.join(' ')}`,
    /BAA|health-data agreement/,
    how,
  );
  const chip = viewModel(s).left.find((p) => p.key === 'requirements');
  assert.match(chip?.label ?? '', BAA, `${how}: the step's chip`);
  assert.ok(!viewModel(s).skipped?.includes?.('requirements'), `${how}: the step bar`);
}

check('D3: Done on the must-haves with health data chooses the locked BAA', () => {
  const at = play(TEAM_HEALTH);
  assert.equal(frontier(context(at.s))[0]?.id, 'requirements');
  assert.ok(context(at.s).requirementChips.find((x) => x.key === 'baa')?.locked);
  assertBaaChosen(play(['close'], 'simple', at.s), 'Done');
  assertBaaChosen(typed(at.s, 'done'), 'typed "done"');
  // The Next link past it to a later step: the must-haves are answered, not skipped.
  const later = frontier(context(at.s))[1]?.id;
  if (later) assertBaaChosen(play([`skip:${later}`], 'simple', at.s), 'the Next link');
  // Without health data, Done still skips the step (S-3).
  const none = play([
    ...TEAM_HEALTH.map((a) => (a.includes('dataClass') ? 'set:dataClass:none' : a)),
    'close',
  ]);
  assert.equal(none.s.values.requirements, undefined);
  assert.ok(
    none.s.skipped?.some((k) => k.startsWith('requirements')),
    none.reply.text,
  );
});

check('D3: a hybrid locks the BAA too; its public-text leg never needs it', () => {
  const health = play([...HYBRID, 'set:dataClass:health']);
  assert.equal(context(health.s).baaRequired, true);
  assert.ok(context(health.s).requirementChips.find((x) => x.key === 'baa')?.locked);
  assert.ok(!context(health.s).niceChips.some((x) => x.key === 'baa'), 'never a nice-to-have');
  const done = play(['close'], 'simple', health.s);
  assertBaaChosen(done, 'hybrid Done');
  // The public-text leg's shortlist is the one without health data: the BAA binds the restricted
  // leg only.
  const plain = play([...HYBRID, 'set:dataClass:none', 'set:requirements:none']);
  const keys = (s) => context(s).shortlist.map((x) => x.key);
  assert.equal(context(done.s).legPick, 'model_api');
  assert.ok(keys(done.s).length > 0);
  assert.deepEqual(keys(done.s), keys(plain.s));
});

const OWN = (hw, ram) => [
  'set:family:qwen',
  'set:model:q36',
  'set:route:own_device',
  `set:hw:${hw}`,
  ...(ram ? [`set:ram:${ram}`] : []),
];
/** A build's figures as the gauge reads them: version, engine, speed, spill. */
const figures = (c) => {
  const f = buildFiguresOf(c);
  return {
    recipe: c.values.recipe,
    engine: c.values.engine,
    tps: Math.round(f.perStreamTps * 10) / 10,
    spillGb: Math.round((f.memory?.offloadedGb ?? 0) * 10) / 10,
    weightsGb: f.memory?.weightsGb,
  };
};
/** The plan simple mode makes from `s`: each open version, engine or context step's suggestion. */
function planOf(s) {
  for (let i = 0; i < 6; i++) {
    const c = context(s);
    const open = frontier(c)[0];
    if (!open || !['recipe', 'engine', 'ctx'].includes(open.id)) break;
    const o = optionsOf(open, c).filter((x) => !x.disabled);
    s = play([`set:${open.id}:${(o.find((x) => x.recommended) ?? o[0]).value}`], 'advanced', s).s;
  }
  return context(s);
}

check('D4: the gauge shows the version and engine the plan will have', () => {
  for (const [hw, ram] of [
    ['rx9060xt', 32],
    ['rx9070xt', 64],
    ['desktop5090', 64],
    ['studiom5max', null],
  ])
    for (const usage of ['chat', 'api']) {
      // Advanced, on the version step: nothing picked yet.
      const { s } = play([...OWN(hw, ram), `set:usage:${usage}`], 'advanced');
      assert.equal(frontier(context(s))[0]?.id, 'recipe', `${hw} ${usage}`);
      assert.equal(context(s).values.recipe, undefined);
      assert.deepEqual(figures(planContext(s)), figures(planOf(s)), `${hw} ${usage}`);
    }
  // The review's build: Qwen3.6 on an RX 9060 XT with 32 GB, before "How will you use it?" too.
  const { s } = play(OWN('rx9060xt', 32), 'simple');
  const early = figures(planContext(s));
  assert.deepEqual(early, figures(planOf(play(['set:usage:chat'], 'simple', s).s)));
  assert.equal(early.recipe, 'UD-Q4_K_M');
  assert.ok(Math.abs(early.tps - 11.8) < 0.2 && Math.abs(early.spillGb - 7.9) < 0.2, early);
});

const API_HEAVY = (use) => [
  'set:fromCode:true',
  'set:route:model_api',
  'set:task:coding',
  `set:use:${use}`,
];
check('D5: a free tier without published limits is never $0 for heavy use', () => {
  const heavy = play(API_HEAVY('heavy'));
  const c = context(heavy.s);
  assert.equal(c.scenario.requestsPerDay, 10000);
  const free = [...c.shortlist, ...(c.more ?? [])].filter((x) => x.monthlyCost?.freeTier);
  assert.ok(free.length >= 1, 'a model with a free tier is on the list');
  for (const x of free) {
    const t = costText(x.monthlyCost);
    assert.ok(t.free == null, `${x.title}: priced on the free tier: ${t.free}`);
    assert.doesNotMatch(`${t.main} ${t.sub}`, /\$0\b/, x.title);
    assert.match(t.sub, /limits not published, unlikely to cover 10,000 requests a day/, x.title);
  }
  for (const words of [heavy.reply.text, spokenLine(heavy.reply.voice)]) {
    assert.doesNotMatch(words, /\$0 on the free tier|nothing on the free tier|0 dollars/i, words);
    if (free.some((x) => words.includes(x.title)))
      assert.match(words, /limits not published, unlikely to cover/, words);
  }
  // Regular use: the free tier is offered, its limits said to be unpublished.
  const regular = play(API_HEAVY('regular'));
  const r = [...context(regular.s).shortlist, ...(context(regular.s).more ?? [])].find(
    (x) => x.monthlyCost?.freeTier,
  );
  assert.match(costText(r.monthlyCost).free, /^\$0 on the free tier \(limits not published/);
});

check('D6: the energy formula says it is an upper bound', () => {
  const scenario = { requestsPerDay: 1000, inputTokens: 2000, outputTokens: 500 };
  const sys = {
    kind: 'system',
    route: 'buy_or_colo',
    upfront: { amount: 41700, currency: 'USD', sources: [] },
    load: { peakStreams: 64, atTarget: { tps: 20, peakStreams: 64, capacityStreams: 72 } },
    facility: {
      itKw: 1.2,
      pue: 1.5,
      lines: [{ key: 'it', rate: 0.13 }],
      monthly: { unknowns: [] },
    },
    monthlyCost: { unknowns: [] },
  };
  const local = {
    kind: 'local',
    route: 'own_device',
    upfront: { amount: 1999, sources: [] },
    powerKw: 0.6,
    throughput: { tokensPerSecond: 40, streams: 1 },
    monthlyCost: { unknowns: [] },
  };
  for (const cand of [sys, local]) {
    const note = economicsFor(cand, { scenario, hoursPerMonth: 730 }).perMtok.inputs.find(
      (i) => i.key === 'energyMonthly',
    )?.note;
    assert.match(note ?? '', /kW .*× 730 h, at full power every hour: an upper bound/, cand.kind);
  }
});

check('D7: a maker price is dated apart from the day it was checked', () => {
  const { s } = play([...OWN('rx9060xt', 32), 'set:usage:chat']);
  const vm = viewModel(s);
  assert.ok(vm.complete);
  const rows = (vm.sections ?? [])
    .flatMap((x) => x.lines ?? [])
    .flatMap((l) => l[3]?.sources ?? [])
    .filter((r) => /amd-introduces/.test(r.url));
  assert.ok(rows.length >= 1, 'the price row cites the launch page');
  for (const r of rows) {
    assert.equal(r.priceDate, '2025-05-20', 'the launch day, as the price date');
    assert.equal(r.checked, '2026-12-03', 'the record check, as checked');
  }
  // The popover keeps them apart, one check per day the price is from.
  const parts = sourceRows([...rows, { ...rows[0], label: 'another', priceDate: null }])[0].parts;
  assert.deepEqual(
    parts.map((p) => [p.priceDate, p.checked]),
    [
      ['2025-05-20', '2026-12-03'],
      [null, '2026-12-03'],
    ],
  );
});

/** Whether the screen `vm` asks step `id`: its question in front, with options that answer it. */
const asks = (vm, id) =>
  vm.displayed[0] === id &&
  vm.sections.some((x) => (x.type === 'heading' || x.type === 'text') && x.text) &&
  vm.sections.some((x) => x.items?.some((i) => String(i.action).startsWith(`set:${id}:`)));
/** A build finished from `s` by the first option of each question in front. */
function finish(s) {
  for (let n = 0; n < 40; n++) {
    const vm = viewModel(s);
    if (vm.complete) return s;
    const front = vm.displayed[0];
    const pick = vm.sections
      .filter((x) => String(x.key).startsWith(`${front}-`))
      .flatMap((x) => x.items ?? [])
      .find((i) => String(i.action).startsWith('set:') && !i.disabled);
    if (!pick) return null;
    s = play([pick.action], 'simple', s).s;
  }
  return null;
}

check('S1: every step chip reopens its question with its options, or is no control', () => {
  // The review's build: "What it is for" (a figure part on phones) asks its question.
  const own = play([...OWN('rx9060xt', 32), 'set:usage:chat']).s;
  const purpose = viewModel(play(['focus:purpose'], 'simple', own).s);
  assert.ok(asks(purpose, 'purpose'), JSON.stringify(purpose.sections.map((x) => x.key)));
  assert.equal(purpose.sections[0].text, 'What will you mainly use it for?');
  // Every finished build the first screen's choices lead to, with every step only speech asks
  // answered on top: each chip in the step bar either brings its question back, or is words only
  // (a step with no question of its own: "Help me choose").
  const start = viewModel(initialState());
  const entries = start.sections
    .flatMap((x) => x.items ?? [])
    .map((i) => i.action)
    .filter((a) => String(a).startsWith('set:'));
  const builds = [own, ...entries.map((a) => finish(play([a]).s)).filter(Boolean)];
  assert.ok(builds.length >= 6, `${builds.length} builds`);
  const seen = new Set();
  for (const build of builds) {
    let s = build;
    for (const slot of SLOTS.filter((x) => x.kind === 'choice')) {
      const c = context(s);
      if (!slot.relevant(c) || s.values[slot.id] != null) continue;
      const first = optionsOf(slot, c).find((o) => !o.disabled);
      if (first) s = play([`set:${slot.id}:${first.value}`], 'simple', s).s;
    }
    for (const chip of viewModel(s).left) {
      seen.add(chip.key);
      const slot = SLOTS.find((x) => x.id === chip.key);
      if (chip.fixed) {
        assert.ok(!slot.reopens, `${chip.key}: words only, yet it has a question`);
        continue;
      }
      const vm = viewModel(play([`focus:${chip.key}`], 'simple', s).s);
      assert.ok(asks(vm, chip.key), `the chip "${chip.label}" (${chip.key}) opens no question`);
    }
  }
  for (const id of ['purpose', 'advice']) assert.ok(seen.has(id), `no build has a ${id} chip`);
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}
if (failed) process.exit(1);
console.log('\nall round-11 depth checks passed');
