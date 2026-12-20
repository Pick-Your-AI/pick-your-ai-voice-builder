// The conversation's flow (engine.js, nav-words.js, turns.js), offline:
// - S-2: what the page suggests saying (sayExample, the typing field's placeholder) is taken on
//   its screen, on a walk of every screen simple mode reaches; and a change refused only for a
//   step simple mode filled in itself switches that step and says so (gpt-oss 120b on a MacBook
//   Pro, from code, then "Chat app": MLX → LM Studio).
// - S-3: the rail's Next link past the question asked skips the steps before it: they leave the
//   questions (the voice asks the shown one), the step bar marks them skipped, and only their chip
//   brings them back; "done" on a step that takes several answers, with none taken, skips it too.
// Run: node app/flow.check.mjs
import assert from 'node:assert/strict';
import {
  applyTurn,
  frontier,
  context,
  initialState,
  narrate,
  parseAction,
  viewModel,
} from './engine.js';
import { readLocally, sayExample, screenChoices, stepsOf } from './nav-words.js';
import { DEFAULTED, withDefaults } from './turns.js';

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
/** A tap as the page commits it in simple mode: the engine's turn with its defaults. */
const tap = (s, action) => {
  const actions = parseAction(s, action);
  const own = applyTurn(s, actions);
  return withDefaults(s, actions, own, 'simple') ?? own;
};
const run = (actions) => actions.reduce((s, a) => tap(s, a).state, initialState());
const refused = (events) => events.find((e) => e.refused);

check('every suggested example is taken on its screen (simple mode walk)', () => {
  const seen = new Set();
  const queue = [[initialState(), 0]];
  let screens = 0;
  while (queue.length && screens < 400) {
    const [s, depth] = queue.shift();
    const vm = viewModel(s);
    const key = JSON.stringify([s.values, s.focus, s.skipped]);
    if (seen.has(key)) continue;
    seen.add(key);
    screens += 1;
    const say = sayExample(s, vm, { skip: [...DEFAULTED.keys()] });
    if (say?.action) {
      const read = readLocally(say.text, {
        steps: stepsOf(vm),
        choices: screenChoices(s, vm),
        state: s,
      });
      assert.equal(read?.action, say.action, `"${say.text}" reads back to its option`);
      const turn = tap(s, say.action);
      assert.ok(!refused(turn.events), `"${say.text}" is refused: ${refused(turn.events)?.text}`);
    }
    if (depth >= 6) continue;
    const actions = vm.sections
      .flatMap((x) => [...(x.items ?? []), ...(x.more ?? [])])
      .map((i) => i.action)
      .filter((a) => typeof a === 'string' && a.startsWith('set:'));
    for (const a of actions.slice(0, 4)) queue.push([tap(s, a).state, depth + 1]);
  }
  assert.ok(screens > 50, `walked ${screens} screens`);
});

check('a change blocked only by a suggestion switches it, and says so (S-2)', () => {
  let s = run(['set:family:openai', 'set:model:gptoss120', 'set:hw:m5max', 'set:usage:api']);
  assert.equal(s.values.engine, 'mlx');
  s = tap(s, 'focus:usage').state;
  const say = sayExample(s, viewModel(s), { skip: [...DEFAULTED.keys()] });
  if (say?.action) assert.ok(!refused(tap(s, say.action).events), `"${say.text}" is refused`);
  const turn = tap(s, 'set:usage:chat');
  assert.ok(!refused(turn.events), 'refused');
  assert.equal(turn.state.values.usage, 'chat');
  assert.notEqual(turn.state.values.engine, 'mlx');
  const { text } = narrate(s, turn.state, turn.events);
  assert.match(text, /^For a chat app, I switched MLX to LM Studio\./, text);
  // A choice of the visitor's own is kept: then the change is refused, as before.
  let own = run(['set:family:openai', 'set:model:gptoss120', 'set:hw:m5max', 'set:usage:api']);
  own = tap(own, 'set:engine:mlx').state;
  own = tap(own, 'focus:usage').state;
  assert.ok(refused(tap(own, 'set:usage:chat').events), 'the visitor chose MLX: kept');
});

const TWO_MODELS = [
  'set:family:qwen',
  'set:model:q36',
  'set:hw:desktop5090',
  'set:ram:64',
  'set:usage:chat',
  'add',
  'set:family:gemma',
  'set:model:gemma26',
];
check('removing a model cannot turn a chosen version into a suggestion', () => {
  // Qwen was given the same version the visitor picked for Gemma.
  const both = run([...TWO_MODELS, 'set:usage:chat', 'set:recipe:UD-Q4_K_M']);
  assert.equal(both.suggested.recipe, both.values['recipe@1']);
  const gemma = tap(both, 'drop:d0').state;
  const changed = tap(gemma, 'set:hw:m5max').state;
  assert.equal(changed.values.recipe, 'UD-Q4_K_M');
  assert.deepEqual(context(gemma).talk.suggested, context(both).talk.suggested);
});

check('a skipped question stays with its model when another is removed', () => {
  const both = run([...TWO_MODELS, 'skip:recipe']);
  assert.deepEqual(viewModel(both).skipped, ['usage']);
  const gemma = tap(both, 'drop:d0').state;
  assert.deepEqual(viewModel(gemma).skipped, ['usage']);
  assert.equal(frontier(context(gemma))[0].id, 'recipe');
  const undone = tap(gemma, 'undo').state;
  assert.deepEqual(undone.skipped, both.skipped);
  assert.deepEqual(undone.suggested, both.suggested);
});

const TEAM = ['set:forTeam:true', 'set:org:team', 'set:route:assistant_app', 'set:seats:1'];
check('Next past the question skips the steps before it (S-3)', () => {
  const s = run(TEAM);
  assert.equal(frontier(context(s))[0].id, 'dataClass');
  const turn = tap(s, 'skip:hostedPlan');
  const vm = viewModel(turn.state);
  assert.deepEqual(vm.skipped, ['dataClass', 'requirements']);
  assert.equal(frontier(context(turn.state))[0].id, 'hostedPlan');
  // A plan chosen: the skipped questions are not asked again.
  const plan = vm.sections
    .flatMap((x) => x.items ?? [])
    .concat(context(turn.state).shortlist ?? [])
    .find((i) => String(i.action).startsWith('set:hostedPlan:'));
  const picked = tap(turn.state, plan.action);
  const { text } = narrate(turn.state, picked.state, picked.events);
  assert.doesNotMatch(text, /kind of data|must it have/i, text);
  assert.deepEqual(viewModel(picked.state).skipped, ['dataClass', 'requirements']);
  // Its chip brings one back, as the question in front.
  const back = tap(picked.state, 'focus:dataClass').state;
  assert.equal(viewModel(back).displayed[0], 'dataClass');
  assert.deepEqual(viewModel(back).skipped, ['requirements']);
});

check('"done" with no must-have taken skips the must-haves (S-3, N-2)', () => {
  const s = run([...TEAM, 'set:dataClass:legal']);
  const vm = viewModel(s);
  assert.equal(vm.displayed[0], 'requirements');
  const read = readLocally('done', { steps: stepsOf(vm), choices: screenChoices(s, vm), state: s });
  assert.equal(read?.action, 'close');
  const after = tap(s, 'close').state;
  assert.deepEqual(viewModel(after).skipped, ['requirements']);
  assert.equal(frontier(context(after))[0].id, 'hostedPlan');
});

check(
  '"done", "that\'s all" and "next" after must-haves acknowledge them, never a miss (S-3)',
  () => {
    const s = run([...TEAM, 'set:dataClass:legal', 'set:requirements:sso']);
    const vm = viewModel(s);
    assert.equal(vm.displayed[0], 'requirements');
    for (const word of ['done', "that's all", 'next']) {
      const read = readLocally(word, {
        steps: stepsOf(vm),
        choices: screenChoices(s, vm),
        state: s,
      });
      assert.equal(read?.action, 'close', word);
      const after = tap(s, 'close');
      const { text } = narrate(s, after.state, after.events);
      assert.match(text, /^Done: single sign-on\b/, `${word}: ${text}`);
      assert.doesNotMatch(text, /missed that/i, `${word}: ${text}`);
    }
  },
);

if (failed) process.exitCode = 1;
