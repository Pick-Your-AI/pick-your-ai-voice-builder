// A machine change keeps the build's engine where it still runs, or says why it changed (r9 D-11).
// Simple mode re-picks the version for the new machine (engine.js repickForMachine); the engine the
// build had comes back when it runs the new version there, and when it doesn't, the reply names
// the switch and its reason ("For an Intel Arc B580 desktop, I switched vLLM to llama.cpp. vLLM
// doesn't run this version on the Arc B580."), never the engine again as a plain "Noted".
// Run: node app/keep-engine.check.mjs
import assert from 'node:assert/strict';
import catalog from './catalog.json' with { type: 'json' };
import { applyTurn, initialState, narrate, parseAction } from './engine.js';
import { withDefaults } from './turns.js';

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
const build = (usage) => [
  'set:family:qwen',
  'set:model:q36',
  'set:hw:desktop5090',
  'set:ram:64',
  `set:usage:${usage}`,
];

check('an RTX 5090 → 4090 change keeps LM Studio, and says no switch', () => {
  const s = run(build('chat'));
  assert.equal(s.values.engine, 'lmstudio');
  const turn = tap(s, 'set:hw:desktop4090');
  assert.equal(turn.state.values.engine, 'lmstudio');
  const { text } = narrate(s, turn.state, turn.events);
  assert.doesNotMatch(text, /switched/, text);
});

check('an engine that no longer runs is switched with its reason, said once', () => {
  const s = run(build('api'));
  assert.equal(s.values.engine, 'vllm');
  const turn = tap(s, 'set:hw:arcb580');
  assert.equal(turn.state.values.engine, 'llamacpp');
  const { text } = narrate(s, turn.state, turn.events);
  assert.match(
    text,
    /^For an Intel Arc B580 desktop, I switched vLLM to llama\.cpp\. vLLM doesn't run this version on the Arc B580\./,
    text,
  );
  assert.equal(text.match(/Noted:[^.]*llama\.cpp/), null, `llama.cpp acknowledged again: ${text}`);
});

check('on every own machine: the engine stays, or the reply says why it changed', () => {
  const machines = catalog.hardware.filter((h) => h.id !== 'desktop5090').map((h) => h.id);
  let kept = 0;
  let switched = 0;
  for (const usage of ['chat', 'api']) {
    const s = run(build(usage));
    for (const hw of machines) {
      const turn = tap(s, `set:hw:${hw}`);
      const now = turn.state.values.engine;
      if (now == null || now === s.values.engine) {
        kept += now != null;
        continue;
      }
      const repick = turn.events.find((e) => e.type === 'repick' && e.slot === 'engine');
      const { text } = narrate(s, turn.state, turn.events);
      // An engine that is the only one left says so itself ("Only llama.cpp works here, so I
      // picked it."): that is its reason.
      if (!repick && /That leaves .+?: it's the only option|Only .+? works here/.test(text))
        continue;
      assert.ok(
        repick?.why,
        `${usage} → ${hw}: ${s.values.engine} → ${now} with no reason\n${text}`,
      );
      assert.ok(text.includes(repick.why), `${usage} → ${hw}: the reason is said\n${text}`);
      switched++;
    }
  }
  assert.ok(kept > 5 && switched > 0, `kept ${kept}, switched ${switched}`);
});

if (failed) process.exit(1);
console.log('\nall engine-keeping checks passed');
