// The gauge with several models on one machine (engine.js planContext, app.js gaugeOf): while the
// version or the engine of the model in view is open, the gauge shows the figures of the build the
// plan will have, for every model on the machine, and the models out of view keep their answers.
// The states are the ones the real flow makes (applyTurn: "add" a model, "dep:d0" back to the
// first), each also lensed (the form applyTurn works on inside a turn: engine.js lens).
// Run: node app/plan-context.check.mjs
import assert from 'node:assert/strict';
import { embed, keyFor, project } from './group.js';
import {
  applyTurn,
  context,
  frontier,
  initialState,
  memberOf,
  optionsOf,
  parseAction,
  planContext,
} from './engine.js';
import { withMode } from './mode.js';
import { buildFiguresOf, capacityBaseOf } from './providers.js';
import { withDefaults } from './turns.js';

// Browser-free stub: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { mixGauge } = await import('./gauge.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

/** The state after `actions` from `s` in Advanced, where the version and the engine are asked. */
function play(actions, s = withMode(initialState(), 'advanced')) {
  for (const a of actions) {
    const acts = parseAction(s, a);
    const turn = applyTurn(s, acts);
    s = (withDefaults(s, acts, turn, 'advanced') ?? turn).state;
  }
  return s;
}
const OPEN = ['recipe', 'engine', 'ctx'];
/** The open version, engine or context step of the model in view, else null. */
const openStep = (s) => {
  const open = frontier(context(s))[0];
  return open && OPEN.includes(open.id) ? open : null;
};
/** That step answered with its suggestion, as simple mode answers it (turns.js DEFAULTED). */
function pickOne(s) {
  const open = openStep(s);
  const o = optionsOf(open, context(s)).filter((x) => !x.disabled);
  return play([`set:${open.id}:${(o.find((x) => x.recommended) ?? o[0]).value}`], s);
}
/** The plan simple mode makes for the model in view: each open step answered. */
function settle(s) {
  for (let i = 0; i < OPEN.length && openStep(s); i++) s = pickOne(s);
  return s;
}
/** What app.js gaugeOf draws from a context: the mix's figures, else the one build's. */
function gauge(c) {
  const base = capacityBaseOf(c.values);
  const mix = base ? mixGauge(c) : null;
  const f = mix ? mix.result : base ? buildFiguresOf(c) : null;
  assert.ok(f, 'the gauge has figures');
  return {
    recipe: c.values.recipe,
    engine: c.values.engine,
    mix: Boolean(mix),
    mixFit: c.mixFit ?? null,
    fits: f.fits ?? null,
    reason: f.reason ?? null,
    tps: f.perStreamTps == null ? null : Math.round(f.perStreamTps * 10) / 10,
    spillGb: Math.round((f.memory?.offloadedGb ?? 0) * 10) / 10,
    members: c.members.map((m) => [m.key, m.chosen?.key ?? null, m.engine?.id ?? null, m.ready]),
  };
}
/** The state as applyTurn holds it inside a turn: full answers in `full`, the member's in `values`. */
const lensed = (s) => ({ ...s, full: s.values, values: project(s.values, memberOf(s)) });

/** The gauge on `s` (a version or engine step open) is the plan's; nothing else is rewritten. */
function assertPlan(s, label) {
  const k = memberOf(s);
  const want = gauge(context(settle(s)));
  for (const [form, state] of [
    ['as handed out', s],
    ['lensed', lensed(s)],
  ]) {
    const plan = planContext(state);
    assert.deepEqual(gauge(plan), want, `${label} (${form}): gauge = plan`);
    assert.notEqual(plan.mixFit, 'invalid', `${label} (${form})`);
    // Only the version and engine of the model in view are added; every answer is kept.
    for (const key of Object.keys(plan.groupValues).filter((x) => !(x in s.values)))
      assert.ok([keyFor('recipe', k), keyFor('engine', k)].includes(key), `${label}: ${key}`);
    for (const [key, v] of Object.entries(s.values))
      assert.deepEqual(plan.groupValues[key], v, `${label} (${form}): ${key} kept`);
  }
  // Writing a member's own answers back changes nothing, so a second embed never nests (group.js).
  assert.deepEqual(embed(s.values, k, project(s.values, k)), s.values, `${label}: embed`);
  return want;
}

// Each machine, its first model and the second one added to it.
const MACHINES = [
  {
    name: 'M5 Max',
    first: ['set:family:qwen', 'set:model:qnext', 'set:route:own_device', 'set:hw:studiom5max'],
    second: 'q9',
  },
  {
    name: 'RTX 5090, 64 GB',
    first: [
      'set:family:qwen',
      'set:model:q36',
      'set:route:own_device',
      'set:hw:desktop5090',
      'set:ram:64',
    ],
    second: 'gemma26',
  },
];

for (const m of MACHINES)
  check(`${m.name}: every model's gauge is its plan's while its version or engine is open`, () => {
    const add = ['add', `set:model:${m.second}`, 'set:usage:chat'];
    const one = play([...m.first, 'set:usage:chat']);
    let seen = 0;
    /** Every state from `s` to its plan: the version open, then the engine. */
    const walk = (s, label, k) => {
      assert.equal(memberOf(s), k, label);
      assert.equal(openStep(s)?.id, 'recipe', `${label}: the version open`);
      for (let open = openStep(s); open && open.id !== 'ctx'; open = openStep(s)) {
        const g = assertPlan(s, `${label}, ${open.id} open`);
        // A mix the machine runs as is (all resident, or swapping models in), never 'invalid'.
        if (g.mix) assert.ok(['yes', 'swap'].includes(g.mixFit), `${label}: ${g.mixFit}`);
        console.log(
          `     ${label}, ${open.id} open: ${g.recipe} on ${g.engine}, ${g.tps} tok/s, mix ${g.mixFit}`,
        );
        seen++;
        s = pickOne(s);
      }
    };
    // Model 2 in view with its steps open, model 1 settled: the review's case.
    walk(play(add, settle(one)), `${m.name}, model 2 open`, 1);
    // Model 1 back in view with its steps open, model 2 settled.
    walk(play(['dep:d0'], settle(play(add, one))), `${m.name}, model 1 open`, 0);
    // Both open, each in view.
    walk(play(add, one), `${m.name}, both open, model 2 in view`, 1);
    walk(play(['dep:d0'], play(add, one)), `${m.name}, both open, model 1 in view`, 0);
    assert.ok(seen >= 6, `${m.name}: ${seen} states`);
    console.log(`     ${m.name}: ${seen} states`);
  });

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}
if (failed) process.exit(1);
console.log('\nall plan-context checks passed');
