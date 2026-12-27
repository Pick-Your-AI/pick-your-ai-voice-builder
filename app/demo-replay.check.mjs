// The recorded demo (session b7c629db, in the order it was spoken; app/demo-session.json, the
// personal chatter reworded) replayed on the page's own reader (nav-words.js), and the phrase
// classes it showed misread:
// - every utterance gets a reply, or is noise by the documented rule (nav-words.js onTopic: no
//   word of the page's subject, of a step or of an option on screen). Speech on topic that nothing
//   reads gets retryReply: the question in front again, with options to tap. Never silence.
// - after the demo, voice alone still finishes the plan with its data sheet (the PDF).
// - the devices people own ("I just have a mobile phone"), "the smallest one", "CPU only" and
//   "what model?" are read as such, and Jev's yes to "more" or "less detail" counts only when the
//   words speak of the detail level (engine.js speaksOfDetail).
// VOICE_RECORDED_TURNS=<export.json> (an array of turn rows with input_text) adds every input of a
// recorded-turns export to the noise-or-reply rule.
// Run: node app/demo-replay.check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SLOT } from './domain.js';
import {
  applyTurn,
  context,
  initialState,
  jevRequest,
  narrate,
  parseAction,
  resolveAnswers,
  viewModel,
} from './engine.js';
import {
  localActions,
  onTopic,
  readLocally,
  retryReply,
  sayExample,
  screenChoices,
  stepsOf,
} from './nav-words.js';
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

const turn = (s, actions) => {
  const own = applyTurn(s, actions);
  return withDefaults(s, actions, own, 'simple') ?? own;
};
const tap = (s, action) => turn(s, parseAction(s, action)).state;
const run = (actions, s = initialState()) => actions.reduce(tap, s);
/** What the page does with words said on `s`: { kind: 'read'|'retry'|'noise', s, reply }. */
function hear(s, text, lastReply = '') {
  const vm = viewModel(s);
  const local = readLocally(text, {
    steps: stepsOf(vm),
    choices: screenChoices(s, vm),
    lastReply,
    pending: s.pending,
    state: s,
  });
  const actions = local && localActions(local, s, vm);
  if (actions?.length) {
    const t = turn(s, actions);
    return { kind: 'read', local, s: t.state, reply: narrate(s, t.state, t.events).text };
  }
  if (!onTopic(text, s, vm)) return { kind: 'noise', s };
  const again = retryReply(text, s, vm);
  return { kind: 'retry', s, reply: again.text, choices: again.choices };
}
const atPlan = (s) => {
  const vm = viewModel(s);
  const c = context(s);
  return (
    !vm.displayed.length &&
    (vm.sections.some((x) => x.type === 'datasheet') || Boolean(c.candidate) || c.legsReady)
  );
};
/** Voice alone from `s` to the plan: the page's example for each question, else an option. */
function finishByVoice(s) {
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    if (atPlan(s)) return s;
    seen.add(JSON.stringify(s.values));
    const vm = viewModel(s);
    const texts = [
      sayExample(s, vm, { skip: [...DEFAULTED.keys()] })?.text,
      ...screenChoices(s, vm)
        .filter((c) => c.front)
        .map((c) => c.label),
      ...(SLOT(vm.displayed[0])?.multi ? ['done'] : []),
    ].filter(Boolean);
    const next = texts
      .map((t) => hear(s, t))
      .find((h) => h.kind === 'read' && !seen.has(JSON.stringify(h.s.values)));
    if (!next) return null;
    s = next.s;
  }
  return atPlan(s) ? s : null;
}

const DEMO = JSON.parse(readFileSync(new URL('./demo-session.json', import.meta.url), 'utf8'));
const NOISE = [
  'Who ate my, uh, lunch? Who ate my lunch? I have no food.',
  'Understand what we are trying to do. Yeah.',
  'Very good at. Um, so I appreciate it. Like, really',
  "Uh, what we're trying to do is, uh, if I'm going to give you an elevator speech, it's like a map except specifically for, uh-",
  "'Cause I have, I have another 18 reports that I'm working on, so I just won't quit this one, um, and then we'll see.",
  'Yo',
  'You.',
  'Sorry.',
];

check('the recorded demo: every utterance read, asked again, or noise; then on to the plan', () => {
  let s = initialState();
  let last = '';
  const silent = [];
  for (const t of DEMO) {
    if (t.mode === 'click') {
      s = tap(s, t.text);
      continue;
    }
    const h = hear(s, t.text, last);
    if (h.kind === 'noise') {
      if (!NOISE.includes(t.text) && t.text !== 'Yep.') silent.push(t.text);
      continue;
    }
    assert.ok(h.reply?.trim(), `"${t.text}": an empty reply`);
    if (h.kind === 'retry') assert.ok(h.choices.length, `"${t.text}": nothing to tap`);
    last = h.reply;
    s = h.s;
  }
  assert.deepEqual(silent, [], 'on-topic speech met with silence');
  assert.ok(finishByVoice(s), `no way to the plan by voice from ${JSON.stringify(s.values)}`);
});

check('noise by the rule is only speech with no word of the subject', () => {
  const s = initialState();
  const vm = viewModel(s);
  for (const text of NOISE) assert.equal(onTopic(text, s, vm), false, text);
  for (const text of [
    'Nobody knows what hardware to buy. Nobody does with graphics cards.',
    'I want to run something that runs on my system.',
    'What model can I run, like, for everyday tasks?',
  ])
    assert.equal(onTopic(text, s, vm), true, text);
});

check('VOICE_RECORDED_TURNS: every recorded input is read, asked again or noise', () => {
  const file = process.env.VOICE_RECORDED_TURNS;
  if (!file) return;
  const s = initialState();
  for (const row of JSON.parse(readFileSync(file, 'utf8'))) {
    const text = row.input_text;
    if (row.input_mode !== 'speech' || !text) continue;
    const h = hear(s, text);
    if (h.kind !== 'noise') assert.ok(h.reply?.trim(), text);
  }
});

// ---------- phrase classes ----------
const ON_HW = ['set:family:llama', 'set:model:scout'];
check('a device people own is read on the machine step, a phone asks which phone', () => {
  const at = run(ON_HW);
  for (const text of [
    'I just have a mobile phone.',
    'I have a mobile phone.',
    "I've got an Android phone",
    'all I have is an iPhone',
    'I only have a tablet',
  ]) {
    const h = hear(at, text);
    assert.equal(h.kind, 'read', text);
    assert.equal(h.s.values.device, 'phone', text);
    assert.equal(viewModel(h.s).displayed[0], 'device', `${text}: which phone`);
    assert.ok(finishByVoice(h.s), `${text}: no way to the plan`);
  }
  assert.equal(hear(at, 'I have a laptop.').s.values.hw, 'winlaptop16');
  // On the first screen too: the phone is the device, asked which phone.
  assert.equal(hear(initialState(), 'I only have a phone').s.values.device, 'phone');
});

check('a model too big for the machine: every way on reaches the plan', () => {
  const big = run([...ON_HW, 'set:hw:winlaptop16']);
  assert.equal(viewModel(big).displayed[0], 'wayOut');
  for (const text of ['a smaller model', 'rent a GPU', 'in the cloud', 'another computer']) {
    const h = hear(big, text);
    assert.equal(h.kind, 'read', text);
    assert.ok(finishByVoice(h.s), `${text}: no way to the plan`);
  }
  assert.equal(viewModel(hear(big, 'another computer').s).displayed[0], 'hw');
  // A phone that runs nothing of the model: the ways on, never a step that refuses every answer.
  const phone = run([...ON_HW, 'set:device:phone', 'set:hw:iphone17pro']);
  assert.equal(viewModel(phone).displayed[0], 'wayOut');
  assert.ok(
    viewModel(phone).sections.some((x) => (x.items ?? []).some((i) => /wayOut:app/.test(i.action))),
  );
});

check('"the smallest one" picks the model with the fewest parameters', () => {
  const at = run(['set:family:gemma']);
  const h = hear(at, 'The smallest one.');
  const sizes = Object.fromEntries(
    screenChoices(at, viewModel(at))
      .filter((c) => c.front && c.drawn && c.item)
      .map((c) => [c.action.split(':')[2], c.item.paramsB]),
  );
  const least = Object.entries(sizes).sort((a, b) => a[1] - b[1])[0][0];
  assert.equal(h.s.values.model, least);
});

check('"CPU only" is a computer without a graphics card, never "simpler"', () => {
  const at = run(['set:advice:true']);
  for (const text of ['I want the CPU model only.', 'CPU only', 'no graphics card']) {
    const h = hear(at, text);
    assert.equal(h.kind, 'read', text);
    assert.equal(h.s.values.hw, 'winlaptop16', text);
    assert.doesNotMatch(h.reply, /simpler|more detail/i, text);
  }
});

check('"what model?" brings the model choice in front, never "more detail"', () => {
  const at = run(['set:advice:true', 'set:route:own_device']);
  for (const text of ['Well, what model?', 'which model should I use', 'so what kind of model']) {
    const h = hear(at, text);
    assert.equal(h.local?.type, 'revisit', text);
    assert.equal(viewModel(h.s).displayed[0], 'family', text);
    assert.ok(
      viewModel(h.s).sections.some((x) => x.items?.length),
      `${text}: options shown`,
    );
  }
});

check("Jev's yes to a detail level counts only for words about the detail level", () => {
  const s = run(['set:advice:true', 'set:route:own_device']);
  const vm = viewModel(s);
  const yes = { type: 'noul', noul: 0.99 };
  const read = (text, intent) =>
    resolveAnswers(
      s,
      {
        intent_addressed: yes,
        [intent]: yes,
        intent_act: { type: 'choice', choice: 'ask', probabilities: { ask: 0.9 } },
      },
      jevRequest(s, text, vm),
      false,
    ).actions.filter((a) => a.type === 'detail');
  assert.deepEqual(read('I want the CPU model only.', 'intent_less_detail'), []);
  assert.deepEqual(read('Well, what model?', 'intent_more_detail'), []);
  assert.deepEqual(read('More detail, please.', 'intent_more_detail'), [
    { type: 'detail', delta: 1 },
  ]);
  assert.deepEqual(read('Keep it simpler.', 'intent_less_detail'), [{ type: 'detail', delta: -1 }]);
});

if (failed) process.exitCode = 1;
