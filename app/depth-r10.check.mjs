// Guards for round 10's findings that the engine decides (the browser's side: scripts/ui-walk.mjs
// onetap for S-1, scripts/flow-check.mjs for S-4's band):
// - N-1: the cloud in small beside the count thins as the answers narrow and never vanishes; it is
//   no taller than the count's line and hidden from screen readers.
// - N-3: an answer whose words alone are a fragment is acknowledged as a sentence ("Okay, you'd
//   like a recommendation."), and an answer the next question says again is not acknowledged
//   before it ("from your own code" before "How do you want to use it from your code?").
// - S-2: "Phone" on Help me choose keeps its chip, which asks the device again.
// - S-4: the options nearest to words the page cannot read, for the band; "Qwen 4" names Qwen4
//   35B-A3B from the first screen, alone or in a sentence.
// - S-6: "the big OpenAI model" says gpt-oss is OpenAI's open-weight model, not ChatGPT, and offers
//   "Use ChatGPT instead", whose tap goes to ChatGPT; not once a way to use it is chosen.
// - D-3: simple mode's 2-bit version on an RTX 5090 with 16 GB states the quality trade-off with
//   the 4-bit one's size and speed, and its chip switches to the 4-bit version.
// Run: node app/depth-r10.check.mjs
import assert from 'node:assert/strict';
import { fitCloud } from './cloud-census.js';
import { applyTurn, initialState, narrate, parseAction, viewModel, context } from './engine.js';
import { withMode } from './mode.js';
import {
  localActions,
  nearestChoices,
  readInPart,
  readLocally,
  screenChoices,
  stepsOf,
} from './nav-words.js';
import { spokenLine } from './speech.js';
import { withDefaults } from './turns.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

/** The state after `actions` from the start, and the last turn's reply. */
function play(actions, mode = 'advanced') {
  let s = withMode(initialState(), mode);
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
/** Words typed on the first screen, read here as the app reads them without Jev. */
function typed(text) {
  const s = initialState();
  const vm = viewModel(s);
  const local = readLocally(text, { steps: stepsOf(vm), choices: screenChoices(s, vm), state: s });
  const actions = local ? localActions(local, s, vm) : readInPart(text, s, vm)?.actions;
  assert.ok(actions?.length, `"${text}" is read`);
  const out = applyTurn(s, actions);
  return { s: out.state, reply: narrate(s, out.state, out.events) };
}
const lit = (svg) => Number(/data-lit="(\d+)"/.exec(svg)[1]);

check('N-1: the cloud in small thins as the answers narrow, and never vanishes', () => {
  const steps = [
    {},
    { family: 'qwen' },
    { family: 'qwen', model: 'q4_35' },
    { route: 'own_device', family: 'qwen', model: 'q4_35', hw: 'desktop5090' },
  ];
  const svgs = steps.map((v) => fitCloud(v));
  const n = svgs.map(lit);
  for (let i = 1; i < n.length; i++) assert.ok(n[i] <= n[i - 1], `lit dots ${n}`);
  assert.ok(n[0] > n.at(-1), `lit dots ${n}`);
  assert.ok(n.at(-1) >= 1, 'a narrowed cloud keeps a lit dot');
  for (const svg of svgs) {
    assert.match(svg, /aria-hidden="true"/);
    assert.ok(Number(/height="(\d+)"/.exec(svg)[1]) <= 12, 'no taller than the line');
  }
});

check('N-3: a fragment is acknowledged as a sentence', () => {
  for (const [a, said] of [
    ['set:advice:true', /^(?:Okay|Got it), you'd like a recommendation\./],
    ['set:route:assistant_app', /^(?:Okay|Got it), you'll use an app\./],
    ['set:forTeam:true', /^(?:Okay|Got it), it's for a team\./],
  ]) {
    const { reply } = play([a]);
    assert.match(reply.text, said, a);
    assert.match(spokenLine(reply.voice), said, a);
  }
});

check('N-3: an answer the question says again is not acknowledged before it', () => {
  const { reply } = play(['set:fromCode:true']);
  assert.match(reply.text, /^(?:Okay|Got it)\. How do you want to use it from your code\?/);
  assert.doesNotMatch(spokenLine(reply.voice), /from your own code/);
  // The Qwen models, then "These are the Qwen models, newest first.": said once.
  const family = play(['set:family:qwen']).reply.text;
  assert.equal(family.match(/Qwen models/g)?.length, 1, family);
});

check('S-2: "Phone" on Help me choose keeps a chip that asks the device again', () => {
  const { s } = play(['set:advice:true', 'set:needs:writing', 'set:device:phone'], 'simple');
  const chip = viewModel(s).left.find((p) => p.key === 'device');
  assert.equal(chip?.chip ?? chip?.label, 'Phone');
  const back = applyTurn(s, parseAction(s, 'focus:device')).state;
  assert.equal(viewModel(back).displayed[0], 'device');
});

check('S-4: "Qwen 4" names Qwen4 35B-A3B from the first screen', () => {
  for (const text of ['Qwen 4', 'The new Qwen 4, on my own computer.'])
    assert.equal(typed(text).s.values.model, 'q4_35', text);
});

check('S-4: words the page cannot read get the nearest options on screen to tap', () => {
  const s = initialState();
  const choices = screenChoices(s, viewModel(s));
  const near = (t) => nearestChoices(t, choices).map((c) => c.action);
  assert.ok(near('asdfgh qwerty').length >= 1, 'something to tap for nonsense');
  assert.ok(
    near('An RTX PRO 6000 workstation with 64 gigabytes of memory, to chat with it in an app.')
      .length >= 1,
  );
  assert.ok(near('I need something for my team with health data').includes('set:forTeam:true'));
  // "for" says nothing of its own: "cheapest API for coding" is not "For a team".
  assert.ok(!near('cheapest API for coding').includes('set:forTeam:true'));
  for (const t of ['asdfgh qwerty', 'cheapest API for coding'])
    assert.ok(near(t).length <= 3, `at most three for "${t}"`);
});

check("S-6: gpt-oss is said to be OpenAI's open-weight model, with ChatGPT a tap away", () => {
  const { s, reply } = typed('the big OpenAI model');
  assert.equal(s.values.model, 'gptoss120');
  assert.match(reply.text, /OpenAI's open-weight model[^.]*isn't ChatGPT\./);
  assert.match(spokenLine(reply.voice), /isn't ChatGPT/);
  assert.deepEqual(reply.choices, [
    { action: 'set:products:chatgpt', label: 'Use ChatGPT instead' },
  ]);
  const after = applyTurn(s, parseAction(s, reply.choices[0].action)).state;
  assert.equal(after.values.route, 'assistant_app');
  assert.equal(after.values.products, 'chatgpt');
  // Chosen to run on one's own computer first: no such line.
  const own = play(['set:route:own_device', 'set:family:openai', 'set:model:gptoss120']).reply;
  assert.doesNotMatch(own.text, /isn't ChatGPT/);
  assert.deepEqual(own.choices, []);
});

check('D-3: a 2-bit version states the trade-off, and one tap takes the 4-bit one', () => {
  const { s } = play(
    ['set:family:qwen', 'set:model:q4_35', 'set:hw:desktop5090', 'set:ram:16', 'set:usage:chat'],
    'simple',
  );
  const c = context(s);
  assert.equal(c.chosen?.bits, 2, 'simple mode suggests the 2-bit version here');
  const vm = viewModel(s);
  const words = JSON.stringify(vm.sections);
  assert.match(
    words,
    /◐ Quality: at 2 bits, answers are noticeably weaker than a 4-bit version's; the 4-bit GGUF \([\d.]+ GB\) runs at ~[\d.]+ tok\/s here/,
  );
  const chips = [];
  const walk = (x) => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      if (x.action && x.label === 'Use the 4-bit version instead') chips.push(x.action);
      Object.values(x).forEach(walk);
    }
  };
  walk(vm.sections);
  assert.equal(chips.length, 1, 'one switch to 4-bit');
  const after = applyTurn(s, parseAction(s, chips[0])).state;
  assert.equal(context(after).chosen?.bits, 4);
  assert.doesNotMatch(JSON.stringify(viewModel(after).sections), /◐ Quality: at \d bits/);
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
console.log('\nall round-10 depth checks passed');
