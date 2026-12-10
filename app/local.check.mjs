// What the page reads without Jev (nav-words.js readLocally): every option label on screen along
// the routes, its near spellings and typos, every model by its full name on any question, the
// history words, the terms of "Explain a term", and sentences that must still go to Jev (read in
// part, readInPart, only when Jev cannot be reached). The corpus is the labels the rail draws
// (viewModel sections) and the options of the questions on screen.
// Run: node app/local.check.mjs
import assert from 'node:assert/strict';
import { applyTurn, context, initialState, optionsOf, parseAction, viewModel } from './engine.js';
import { SLOT } from './domain.js';
import { ENTRIES } from './knowledge.js';
import {
  explainRequest,
  localActions,
  matchChoice,
  partialChoice,
  readInPart,
  readLocally,
  sayExample,
  screenChoices,
  stepsOf,
} from './nav-words.js';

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

const go = (state, action) => applyTurn(state, parseAction(state, action)).state;
const start = initialState();

/** Screens along each route: answer every question with its first offered option. */
function walk(first) {
  const screens = [];
  let s = first.reduce(go, start);
  for (let i = 0; i < 16; i++) {
    const vm = viewModel(s);
    screens.push({ state: s, vm, choices: screenChoices(s, vm) });
    const next = screens
      .at(-1)
      .choices.find((c) => c.action.startsWith('set:') && !/^set:(advice|family):/.test(c.action));
    if (!next || vm.complete) break;
    s = go(s, next.action);
  }
  return screens;
}
const ROUTES = [
  [],
  ['set:family:qwen'],
  ['set:family:llama'],
  ['set:route:assistant_app'],
  ['set:fromCode:true'],
  ['set:fromCode:true', 'set:route:model_api'],
  ['set:fromCode:true', 'set:route:hosted_weights'],
  ['set:fromCode:true', 'set:route:rented_gpu'],
  ['set:forTeam:true'],
  ['set:advice:true'],
];
const screens = ROUTES.flatMap(walk);
// A person's spelling: lower case, symbols gone ("Desktop · RTX 4090" is "desktop rtx 4090").
const words = (s) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9.,]+/g, ' ')
    .trim();

check(`the corpus has the labels of ${screens.length} screens`, () => {
  const labels = new Set(screens.flatMap((x) => x.choices.flatMap((c) => c.names)));
  assert.ok(screens.length >= 40, `${screens.length} screens`);
  assert.ok(labels.size >= 300, `${labels.size} labels`);
});

/** On a screen: the names that name one option only (shared names are ambiguous by design). */
function ownNames(choices) {
  const owners = new Map();
  for (const c of choices)
    for (const n of c.names) {
      const k = words(n);
      owners.set(k, new Set([...(owners.get(k) ?? []), c.action]));
    }
  return choices.flatMap((c) =>
    c.names.filter((n) => owners.get(words(n)).size === 1).map((n) => ({ c, n })),
  );
}

check('every label on screen picks its option, as written and as typed', () => {
  const misses = [];
  for (const { choices } of screens)
    for (const { c, n } of ownNames(choices))
      for (const said of [n, n.toLowerCase(), words(n), `${n} please`, `pick ${n}`]) {
        const m = matchChoice(said, choices);
        if (m?.pick?.action !== c.action)
          misses.push(`"${said}" → ${m?.pick?.action ?? JSON.stringify(m)} (want ${c.action})`);
      }
  assert.deepEqual(misses.slice(0, 8), []);
});

check('a typo picks the same option or nothing, never another one', () => {
  const wrong = [];
  let picked = 0;
  for (const { choices } of screens)
    for (const { c, n } of ownNames(choices)) {
      // Swap two letters inside the longest word without digits ("Qwen modles").
      const w = n.split(/\s+/).filter((x) => /^[a-z]{5,}$/i.test(x));
      if (!w.length) continue;
      const long = w.sort((a, b) => b.length - a.length)[0];
      const typo = n.replace(long, `${long.slice(0, 2)}${long[3]}${long[2]}${long.slice(4)}`);
      const m = matchChoice(typo, choices);
      if (m?.pick && m.pick.action !== c.action) wrong.push(`"${typo}" → ${m.pick.action}`);
      if (m?.pick?.action === c.action) picked += 1;
    }
  assert.deepEqual(wrong.slice(0, 8), []);
  assert.ok(picked > 100, `${picked} typos read`);
});

check('the review’s phrasings on the first screen', () => {
  const s = screens[0];
  const read = (t) => readLocally(t, { choices: s.choices });
  assert.deepEqual(read('Qwen models'), {
    type: 'pick',
    action: 'set:family:qwen',
    label: 'Qwen models',
  });
  assert.equal(read('qwen')?.action, 'set:family:qwen');
  assert.equal(read('Use an app')?.action, 'set:route:assistant_app');
  assert.deepEqual(read('undo'), { type: 'undo' });
  assert.deepEqual(read('Redo.'), { type: 'redo' });
  assert.deepEqual(read('Start over'), { type: 'reset' });
  assert.deepEqual(read('go back'), { type: 'back' });
  assert.deepEqual(read('what is GGUF'), { type: 'explain', term: 'gguf' });
  assert.deepEqual(read('What is a KV cache?'), { type: 'explain', term: 'kv_cache' });
});

check('a word several options share is ambiguous, not a guess', () => {
  const first = screens[0].choices;
  assert.equal(matchChoice('models', first).ambiguous.length, 16);
  const qwen = walk(['set:family:qwen'])[0];
  assert.ok(matchChoice('qwen3', qwen.choices).ambiguous.length >= 2);
  assert.equal(readLocally('qwen3', { choices: qwen.choices }), null);
});

check('sentences that say more go to Jev', () => {
  for (const { state, choices } of screens.slice(0, 12))
    for (const t of [
      'make it faster',
      'Qwen on my gaming PC',
      'something cheaper please',
      'which one is best for coding',
      'change the machine to a 5090',
      'how much will this cost me per month',
      'I have a gaming PC with an RTX 4090 and 32 GB',
      'rent a GPU for Gemma 4 31B',
    ])
      assert.equal(readLocally(t, { choices, state }), null, t);
});

check('without Jev, a sentence that names one option is read in part', () => {
  const part = partialChoice('Qwen on my gaming PC', screens[0].choices);
  assert.equal(part.pick.action, 'set:family:qwen');
  assert.equal(part.rest, 'on my gaming pc');
  assert.equal(partialChoice('make it faster', screens[0].choices), null);
});

check('without Jev, a sentence is read for every name in it, on any question', () => {
  const read = ({ state, vm }, text) => {
    const part = readInPart(text, state, vm);
    return part && { labels: part.labels, values: applyTurn(state, part.actions).state.values };
  };
  // The route by its name and the model by its full name, on the first screen.
  const rent = read(screens[0], 'rent a GPU for Gemma 4 31B');
  assert.equal(rent?.values.route, 'rented_gpu');
  assert.equal(rent?.values.model, 'gemma31');
  assert.equal(rent?.values.family, 'gemma');
  assert.deepEqual(rent?.labels, ['Rent a GPU', 'Gemma 4 31B']);
  // "At home" and an option on screen ("Qwen models").
  const home = read(screens[0], 'Qwen on my gaming PC');
  assert.equal(home?.values.route, 'own_device');
  assert.equal(home?.values.family, 'qwen');
  // A model named on a later question changes the model.
  const later = screens.find((x) => x.state.values.model && x.vm.displayed[0] === 'hw');
  assert.ok(later, 'a screen asking for the machine');
  assert.equal(read(later, 'switch to Gemma 4 31B please')?.values.model, 'gemma31');
  // Memory said inside the sentence, in any of its words, goes with the machine (S-4).
  for (const text of [
    'I have a 5090 with 64 gigs of RAM',
    'a 5090 and 64 GB of memory, to chat with it',
    'my RTX 5090 desktop, 64 gig RAM',
  ]) {
    const v = read(later, text)?.values;
    assert.equal(v?.hw, 'desktop5090', text);
    assert.equal(Number(v?.ram), 64, text);
  }
  assert.equal(read(screens[0], 'make it faster'), null);
});

check('a model named in full is read on any question (S-4)', () => {
  const first = screens[0];
  const models = optionsOf(SLOT('model'), context(go(start, 'set:family:qwen'))).filter(
    (o) => !o.disabled,
  );
  assert.ok(models.length >= 30, `${models.length} models`);
  const misses = [];
  for (const o of models)
    for (const name of new Set([o.label, o.item?.spoken].filter(Boolean))) {
      const v = said(first, name).values;
      if (v?.model !== o.value) misses.push(`"${name}" → ${JSON.stringify(v)} (want ${o.value})`);
    }
  assert.deepEqual(misses.slice(0, 8), []);
  // The app's own spoken name, typed: the family and the model, as the taps would.
  assert.deepEqual(said(first, 'Qwen 3.6 35B').values, { family: 'qwen', model: 'q36' });
  assert.deepEqual(said(first, 'qwen 3.6 35b please').values, { family: 'qwen', model: 'q36' });
  // On a later question, another family's model: the family follows.
  const later = screens.find((x) => x.state.values.model && x.vm.displayed[0] === 'hw');
  const v = said(later, 'Gemma 4 31B').values;
  assert.equal(v?.model, 'gemma31');
  assert.equal(v?.family, 'gemma');
  // A part of a name stays ambiguous or goes to Jev, never a guess.
  assert.equal(said(first, 'Qwen 3.6').local, null);
});

check('every term in "Explain a term" is read with "what is", or by its own question', () => {
  // Each concept by one of its names that no other concept has (its title, else an alias); a
  // concept named only by questions ("why this one") by its first question, word for word.
  const QUESTION = /^(what|why|how|is|which|does|do|can)\b/i;
  const count = new Map();
  for (const e of ENTRIES)
    for (const n of new Set([e.title, ...e.aliases].map(words)))
      count.set(n, (count.get(n) ?? 0) + 1);
  const misses = ENTRIES.filter((e) => {
    const all = [e.title, ...e.aliases];
    const name = all.find((n) => count.get(words(n)) === 1 && !QUESTION.test(n));
    if (!name) return explainRequest(e.aliases.find((n) => QUESTION.test(n)) ?? '') !== e.id;
    return (
      explainRequest(`what is ${name}`) !== e.id ||
      explainRequest(`What does ${name} mean?`) !== e.id
    );
  }).map((e) => e.id);
  assert.deepEqual(misses, []);
  assert.equal(explainRequest('GGUF?'), 'gguf');
  assert.equal(explainRequest('GGUF'), null, 'a bare term is not a question');
});

check('a local reading becomes the engine actions the tap would', () => {
  const s = screens[0];
  const pick = readLocally('Qwen models', { choices: s.choices });
  assert.deepEqual(localActions(pick, s.state, s.vm), parseAction(s.state, 'set:family:qwen'));
  assert.deepEqual(localActions({ type: 'explain', term: 'gguf' }, s.state, s.vm), [
    { type: 'explain', term: 'gguf' },
  ]);
  assert.equal(localActions({ type: 'undo' }, s.state, s.vm), null);
  assert.equal(localActions({ type: 'back' }, s.state, s.vm), null, 'nothing before the start');
});

/** A screen's local reading of `text` and what it does: the engine values after it, or the kind. */
function said(screen, text) {
  const { state, vm, choices } = screen;
  const local = readLocally(text, { steps: stepsOf(vm), choices, state });
  const actions = local && localActions(local, state, vm);
  return { local, values: actions ? applyTurn(state, actions).state.values : null };
}

check('the page’s own examples are read here (hints, the placeholder, Explain)', () => {
  const first = screens[0];
  // hint.family and ask.family: "I want to run {example} at home", for every family.
  for (const o of optionsOf(SLOT('family'), context(start))) {
    assert.equal(said(first, `I want to run ${o.item.example} at home.`).values?.family, o.value);
    assert.equal(said(first, o.item.example).values?.family, o.value);
  }
  // ask.family, hint.needs: "help me write emails", on the first screen and on the needs step.
  const v = said(first, 'help me write emails').values;
  assert.equal(v?.needs, 'writing');
  assert.equal(v?.advice, true, 'through "Not sure? Help me choose"');
  const needs = walk(['set:advice:true'])[0];
  assert.equal(said(needs, 'Help me write emails.').values?.needs, 'writing');
  // scope.chat: "show me apps".
  assert.equal(said(first, 'show me apps').values?.route, 'assistant_app');
  // explain.index: "why is this slower at 256K?".
  assert.deepEqual(said(first, 'why is this slower at 256K?').local, {
    type: 'explain',
    term: 'long_context_speed',
  });
  // social.frustration and reply.voice.off.
  assert.deepEqual(said(first, "That's wrong.").local, { type: 'flag' });
  assert.deepEqual(said(first, 'go on').local, { type: 'voice', on: true });
});

check('a machine said with its memory and its use sets all three (tour: figure)', () => {
  const s = ['set:family:qwen', 'set:model:q4_35'].reduce(go, start);
  const vm = viewModel(s);
  assert.equal(vm.displayed[0], 'hw');
  const screen = { state: s, vm, choices: screenChoices(s, vm) };
  const set = (text) => {
    const { hw, ram, usage } = said(screen, text).values ?? {};
    return { hw, ram, usage };
  };
  assert.deepEqual(set('An RTX 4090 with 64 gigabytes of memory, to chat with it in an app.'), {
    hw: 'desktop4090',
    ram: 64,
    usage: 'chat',
  });
  for (const text of ['an rtx 4090 with 64 GB, from my code', 'RTX 4090 with 64 gigs with an API'])
    assert.deepEqual(set(text), { hw: 'desktop4090', ram: 64, usage: 'api' }, text);
  // Without the memory the usage step is not asked yet, and a use alone picks no machine: Jev.
  assert.equal(said(screen, 'RTX 4090 with an API').local, null);
  assert.equal(said(screens[0], 'Qwen models to chat with it in an app').local, null);
});

check('note.bundle: "the fastest one" picks the fastest suggested build', () => {
  let s = ['set:advice:true', 'set:needs:coding'].reduce(go, start);
  for (let i = 0; i < 8 && viewModel(s).displayed[0] !== 'bundle'; i++) {
    const now = viewModel(s).displayed[0];
    const opts = optionsOf(SLOT(now), context(s)).filter((o) => !o.disabled);
    s = go(s, `set:${now}:${(opts.find((o) => /gaming/i.test(o.label)) ?? opts[0]).value}`);
  }
  const vm = viewModel(s);
  assert.equal(vm.displayed[0], 'bundle');
  const screen = { state: s, vm, choices: screenChoices(s, vm) };
  assert.equal(said(screen, 'the fastest one').local?.action, 'set:bundle:speed');
});

check('the typing field’s example on every screen is read back to what it names', () => {
  const skip = ['recipe', 'engine', 'ctx', 'usage'];
  let shown = 0;
  let narrowed = 0;
  for (const screen of screens) {
    const say = sayExample(screen.state, screen.vm, { skip });
    if (!say) continue;
    const { text, action } = say;
    shown += 1;
    assert.ok(text.length <= 24, text);
    const { local } = said(screen, text);
    const now = screen.vm.displayed[0];
    if (now) assert.equal(local?.action, action, `${now}: "${text}"`);
    else assert.equal(local?.type, 'revisit', text);
    if (!now) continue;
    // The rest of the question's options on screen, the one it named off it (another price band
    // or page): the example names one of those, or none.
    const rest = new Set(
      screen.choices
        .map((ch) => ch.action)
        .filter((a) => a?.startsWith(`set:${now}:`) && a !== action),
    );
    if (!rest.size) continue;
    narrowed += 1;
    const other = sayExample(screen.state, screen.vm, { skip, shown: rest });
    if (other) assert.ok(rest.has(other.action), `${now}: "${other.text}" is not on screen`);
  }
  assert.ok(shown >= screens.length * 0.8, `${shown} of ${screens.length} screens`);
  assert.ok(narrowed > 0, 'no screen with options to narrow');
});

check('one name under two questions: the question in front answers it', () => {
  let s = [
    'set:forTeam:true',
    'set:org:team',
    'set:route:assistant_app',
    'set:seats:1',
    'set:dataClass:health',
  ].reduce(go, start);
  const vm = viewModel(s);
  const screen = { state: s, vm, choices: screenChoices(s, vm) };
  assert.equal(said(screen, 'Single sign-on').local?.action, 'set:requirements:sso');
  s = go(s, 'set:requirements:sso');
  const vm2 = viewModel(s);
  const next = { state: s, vm: vm2, choices: screenChoices(s, vm2) };
  assert.equal(said(next, 'audit logs').values?.requirements?.includes?.('audit_logs'), true);
});

if (failed) process.exit(1);
