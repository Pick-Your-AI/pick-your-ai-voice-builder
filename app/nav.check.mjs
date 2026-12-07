// Going back to an earlier step: the words that reopen a step, turn a page or switch the mode
// (nav-words.js, read without Jev), and the engine flow the step bar uses (focus, set, close).
// Run: node app/nav.check.mjs
import assert from 'node:assert/strict';
import { navCommand, previousStep } from './nav-words.js';
import { applyTurn, initialState, parseAction, viewModel } from './engine.js';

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

const steps = ['family', 'model', 'hw', 'recipe', 'engine'];
check('short phrases reopen a step', () => {
  assert.deepEqual(navCommand('Change the machine.', steps), { type: 'revisit', slot: 'hw' });
  assert.deepEqual(navCommand('go back to the model', steps), { type: 'revisit', slot: 'model' });
  assert.deepEqual(navCommand('back to the model family', steps), {
    type: 'revisit',
    slot: 'family',
  });
  assert.deepEqual(navCommand('a different engine please', steps), {
    type: 'revisit',
    slot: 'engine',
  });
  assert.deepEqual(navCommand('Back', steps), { type: 'back' });
});
check('pages and the mode', () => {
  assert.deepEqual(navCommand('more', steps), { type: 'page', delta: 1 });
  assert.deepEqual(navCommand('Next.', steps), { type: 'page', delta: 1 });
  assert.deepEqual(navCommand('previous', steps), { type: 'page', delta: -1 });
  assert.deepEqual(navCommand('advanced', steps), { type: 'mode', mode: 'advanced' });
  assert.deepEqual(navCommand('simpler', steps), { type: 'mode', mode: 'simple' });
});
check('a sentence with a choice in it is left to Jev', () => {
  assert.equal(navCommand('change the machine to a 5090', steps), null);
  assert.equal(navCommand('I want the Qwen model', steps), null);
  // A step not decided yet is not reopened by name.
  assert.equal(navCommand('change the engine', ['family', 'model']), null);
});
check('"back" reopens the step before the one in front', () => {
  assert.equal(previousStep(steps, 'engine'), 'recipe');
  assert.equal(previousStep(steps, 'ctx'), 'engine');
  assert.equal(previousStep(steps, 'family'), null);
  assert.equal(previousStep([], 'family'), null);
});

const turn = (state, ...actions) =>
  applyTurn(
    state,
    actions.flatMap((a) => parseAction(state, a)),
  );
const build = [
  'set:family:qwen',
  'set:model:qflash',
  'set:hw:m5max',
  'set:recipe:UD-Q2_K_XL',
].reduce((s, a) => turn(s, a).state, initialState());
check('step 4 back to the model, another model, the machine kept', () => {
  const reopened = turn(build, 'focus:model').state;
  assert.equal(viewModel(reopened).displayed[0], 'model', 'the model question is in front');
  const { state, events } = turn(reopened, 'set:model:q27');
  assert.equal(state.values.model, 'q27');
  assert.equal(state.values.hw, 'm5max', 'the machine still fits and is kept');
  assert.equal(state.focus, null, 'back to where you were');
  // A pick the change made invalid is dropped with an event the step bar marks.
  const dropped = events.filter((e) => e.type === 'dropped').map((e) => e.slot);
  assert.ok(dropped.includes('recipe'), `dropped: ${dropped}`);
});
check('Keep returns without a change', () => {
  const reopened = turn(build, 'focus:hw').state;
  const kept = turn(reopened, 'close').state;
  assert.deepEqual(kept.values, build.values);
  assert.equal(kept.focus, null);
});

if (failed) process.exit(1);
