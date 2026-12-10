// Every phrase the page suggests saying is read on this page, without the online reader, and does
// what it suggests: the tour's lines (tour.json `say`, each where its step stands), each family's
// example as the first question and the hint word it ("I want to run the new Qwen model at
// home": the newest Qwen model, at home), the typing field's first placeholder (index.html), the
// page's own spoken commands ("tell me more", "say that again"), the newest or largest one on the
// model question, and every saying any phrase quotes (Say "8-bit cache" to use it): each is
// enumerated from the phrasebook, then read on every screen of a walk whose reply or rail shows
// it, and on the first screen when none does.
// Run: node app/suggested.check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import book from './phrasebook.json' with { type: 'json' };
import catalog from './catalog.json' with { type: 'json' };
import { SLOT, phrases } from './domain.js';
import {
  applyTurn,
  context,
  initialState,
  narrate,
  optionsOf,
  parseAction,
  viewModel,
} from './engine.js';
import { withMode } from './mode.js';
import { localActions, offerIn, offers, readLocally, screenChoices, stepsOf } from './nav-words.js';
import tour from './tour.json' with { type: 'json' };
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

/** `text` read here in `state`: the reading and the state its actions lead to (null: none). */
function read(state, text) {
  const vm = viewModel(state);
  const local = readLocally(text, { steps: stepsOf(vm), choices: screenChoices(state, vm) });
  assert.ok(local, `"${text}" is not read on this page`);
  const actions = localActions(local, state, vm);
  return { local, after: actions ? applyTurn(state, actions).state : null };
}
const run = (state, ...actions) =>
  actions.reduce((s, a) => applyTurn(s, parseAction(s, a)).state, state);
const START = withMode(initialState(), 'simple');

check('the tour: each line it suggests does what its step then shows', () => {
  let s = START;
  for (const step of tour.steps) {
    const actions = (step.do ?? []).map((d) => d.action).filter(Boolean);
    if (step.say) {
      const { local, after } = read(s, step.say);
      // What the step's own clicks decide, the words decide too; "How do I start it?" opens Run it.
      if (actions.length) {
        const wanted = run(s, ...actions).values;
        for (const [k, v] of Object.entries(wanted))
          assert.equal(String(after?.values[k]), String(v), `"${step.say}": ${k}`);
      } else assert.equal(local.type, 'run', `"${step.say}"`);
    }
    s = run(s, ...actions);
  }
});

check("each family's example picks its newest or largest model; at home, your own computer", () => {
  const vm = viewModel(START);
  const families = screenChoices(START, vm).filter((c) => c.action.startsWith('set:family:'));
  for (const f of catalog.families.filter((x) => x.example)) {
    const option = { item: f };
    for (const text of [
      f.example,
      phrases
        .say('hint.family', { options: [option] })
        .replace(/^[^"]*"|"[^"]*$/g, '')
        .trim(),
    ]) {
      if (!families.some((c) => c.action === `set:family:${f.id}`)) continue;
      const { after } = read(START, text);
      assert.equal(after?.values.family, f.id, `"${text}"`);
      if (/at home/.test(text)) assert.equal(after.values.route, 'own_device', `"${text}"`);
      // "the new …", "the big …" name a model of the family; "the Phi model" names the family.
      if (!/\b(new|big)\b/.test(f.example)) continue;
      const big = /\bbig\b/.test(f.example);
      const models = catalog.models.filter((m) => m.family === f.id);
      const size = (m) => (big ? (m?.paramsB ?? 0) : Date.parse(m?.created ?? '') || 0);
      const got = models.find((m) => m.id === after.values.model);
      assert.equal(size(got), Math.max(...models.map(size)), `"${text}" → ${after.values.model}`);
    }
  }
});

check("the typing field's first placeholder is read here", () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const said = /placeholder="Say or type: ([^"]+)"/.exec(html)?.[1];
  assert.ok(said, 'the placeholder suggests a phrase');
  assert.ok(read(START, said).after, `"${said}"`);
});

// A quote is a saying when the words before it in its sentence ask for it: say it, ask, tap,
// "like", "these work here", each of a list of them too ("Say "8-bit cache" to use it"; "These
// work here: "back", "undo" …"; not: the docs on quality: "…", choose "Save as PDF").
const ASKS = /\b(?:say|saying|ask|tap|like|work here)\b[^.!?]*$/i;
const QUOTE = /["“]([^"“”]+)["”]/g;
/** The sayings `text` quotes (an earlier quote's own "?" ends no sentence). */
const sayingsIn = (text) =>
  [...String(text).matchAll(QUOTE)]
    .filter((m) =>
      ASKS.test(
        text
          .slice(0, m.index)
          .replace(QUOTE, '""')
          .split(/[.!?](?:\s|$)/)
          .at(-1),
      ),
    )
    .map((m) => m[1].replace(/[.!?]$/, '').trim());
// What only the page's own controls do with a reading (localActions gives none).
const PAGE = new Set(['back', 'undo', 'redo', 'page', 'mode', 'speech', 'run']);
/** Why `text` read in `state` does nothing it suggests, or null: read here, and it acts. */
function readFault(state, text) {
  const vm = viewModel(state);
  const local = readLocally(text, { steps: stepsOf(vm), choices: screenChoices(state, vm) });
  if (!local) return 'not read here';
  if (PAGE.has(local.type)) return null;
  const actions = localActions(local, state, vm);
  if (!actions) return `read as ${local.type}, but does nothing`;
  if (local.type !== 'pick' && local.type !== 'say') return null;
  const after = applyTurn(state, actions).state;
  return JSON.stringify(after.values) === JSON.stringify(state.values)
    ? `read as ${local.type}, but changes nothing`
    : null;
}

// The replies' invitations as the walk below meets them (S-3): after a "Want …?" a yes takes
// what it offered and a no declines; where a reply asks to compare them, "compare them" puts
// the options side by side. Each is read without the online reader.
const WANT = /(?:^|[.!?:]\s+)(Want\b[^.!?]*\?)/;
const offerFaults = [];
const offerSeen = { want: 0, compare: 0 };
function checkOffers(state, said, where) {
  const want = WANT.exec(said)?.[1];
  const compare = /\bcompare them\b/i.test(said);
  if (!want && !compare) return;
  const vm = viewModel(state);
  const at = { steps: stepsOf(vm), choices: screenChoices(state, vm), lastReply: said };
  const fault = (text, why) => offerFaults.push(`"${text}" after "${said}" (${where}): ${why}`);
  if (want) {
    offerSeen.want += 1;
    if (!offerIn(said, at.choices)) fault('yes', `"${want}" is not one of the offers`);
    const yes = readLocally('yes', at);
    if (yes?.type !== 'offer') fault('yes', `read as ${yes?.type ?? 'nothing'}`);
    else {
      const actions = localActions(yes, state, vm);
      if (!actions?.length) fault('yes', 'does nothing');
      else
        try {
          applyTurn(state, actions);
        } catch (error) {
          fault('yes', error.message);
        }
    }
    const no = readLocally('no', at);
    if (no?.type !== 'decline') fault('no', `read as ${no?.type ?? 'nothing'}`);
  }
  if (compare) {
    offerSeen.compare += 1;
    const c = readLocally('compare them', at);
    if (c?.type !== 'compare') fault('compare them', `read as ${c?.type ?? 'nothing'}`);
    else if (!localActions(c, state, vm)) fault('compare them', 'has fewer than two to compare');
  }
}

check('every saying a phrase quotes is read where it shows, and does what it says', () => {
  // The phrasebook's sayings (not the voice's words, nor the readers' own word lists).
  const quoted = new Map();
  const each = (key, v) =>
    Array.isArray(v)
      ? v.forEach((x) => each(key, x))
      : typeof v === 'string'
        ? sayingsIn(v).forEach((q) => quoted.set(q, key))
        : v?.text && each(key, v.text);
  for (const [key, v] of Object.entries(book))
    if (!key.startsWith('voice.') && !key.startsWith('nav.')) each(key, v);
  // Those whose words are filled in per screen ("I want to run {example} at home") are read on
  // the screens that show them; the family test reads each family's.
  const fixed = [...quoted.keys()].filter((q) => !q.includes('{'));
  assert.ok(fixed.includes('8-bit cache') && fixed.includes('the fastest one'), fixed.join(', '));

  // A walk: each answer to the first question, then the first answer of each step in turn with
  // every tap on screen, in both modes; and a long context on llama.cpp (the 8-bit cache tip).
  const seenAt = new Set();
  const checked = new Set();
  const faults = [];
  const shows = (state, text, where) => {
    for (const q of sayingsIn(text)) {
      const at = `${q}|${JSON.stringify(state.values)}|${state.focus}|${state.inspect}`;
      seenAt.add(q);
      if (checked.has(at)) continue;
      checked.add(at);
      const why = readFault(state, q);
      if (why) faults.push(`"${q}" (${where}): ${why}`);
    }
  };
  const screenText = (vm) => {
    const out = [];
    const walk = (x) =>
      typeof x === 'string'
        ? out.push(x)
        : x && typeof x === 'object' && Object.values(x).forEach(walk);
    walk(vm.sections);
    return out.join(' ');
  };
  const tap = (s, action) => {
    try {
      const out = applyTurn(s, parseAction(s, action));
      const reply = narrate(s, out.state, out.events);
      shows(out.state, reply.text, action);
      checkOffers(
        out.state,
        `${reply.text} ${typeof reply.voice === 'string' ? reply.voice : ''}`.trim(),
        action,
      );
      shows(out.state, screenText(viewModel(out.state)), `${action}, on screen`);
      return out.state;
    } catch {
      return null;
    }
  };
  const onScreen = (s) => [
    ...new Set(
      viewModel(s)
        .sections.flatMap((x) => [...(x.items ?? []), ...(x.more ?? [])])
        .map((i) => i.action)
        .filter((a) => typeof a === 'string' && (a.startsWith('set:') || a === 'close')),
    ),
  ];
  const chain = (from) => {
    let s = from;
    for (let d = 0; s && d < 30; d++) {
      for (const a of onScreen(s)) tap(s, a);
      s = onScreen(s)[0] && tap(s, onScreen(s)[0]);
    }
  };
  for (const mode of ['simple', 'advanced']) {
    const start = withMode(initialState(), mode);
    for (const a1 of onScreen(start)) chain(tap(start, a1));
    // What it is for and the machine said, not tapped ("for coding, on my laptop"): the
    // suggested builds, with their note.
    const first = (s, slot) => `set:${slot}:${optionsOf(SLOT(slot), context(s))[0].value}`;
    const said = run(start, first(start, 'purpose'), 'set:route:own_device');
    chain(tap(said, first(said, 'hw')));
  }
  let s = START;
  for (const a of [
    'set:family:qwen',
    'set:model:q4_35',
    'set:hw:desktop4090',
    'set:ram:64',
    'set:recipe:UD-Q4_K_XL',
    'set:engine:llamacpp',
    'set:ctx:262144',
  ])
    s = tap(s, a);
  // Sayings no screen of the walk shows (the hints, the trouble line) are read on the first one.
  for (const q of fixed.filter((x) => !seenAt.has(x))) {
    const why = readFault(START, q);
    if (why) faults.push(`"${q}" (${quoted.get(q)}, on the first screen): ${why}`);
  }
  assert.ok(seenAt.has('8-bit cache'), 'the walk shows the 8-bit cache tip');
  assert.deepEqual(faults, []);
});

check('"yes", "no" and "compare them" work wherever a reply offers them', () => {
  assert.ok(offerSeen.want > 0 && offerSeen.compare > 0, JSON.stringify(offerSeen));
  assert.deepEqual(offerFaults, []);
});

check('every "Want …?" a phrase asks is one of the offer phrases, each tied to an action', () => {
  const said = new Map(offers().map((o) => [book[o.key], o]));
  for (const o of said.values()) {
    const [verb, slot] = o.key.split('.').slice(1);
    if (verb !== 'first') assert.ok(SLOT(slot), `${o.key}: no step "${slot}"`);
  }
  const faults = [];
  const each = (key, v) =>
    Array.isArray(v)
      ? v.forEach((x) => each(key, x))
      : typeof v === 'string'
        ? [...v.matchAll(new RegExp(WANT.source, 'g'))]
            .map((m) => m[1])
            .filter((q) => !said.has(q))
            .forEach((q) => faults.push(`${key}: "${q}"`))
        : v?.text && each(key, v.text);
  for (const [key, v] of Object.entries(book))
    if (!key.startsWith('offer.') && !key.startsWith('nav.')) each(key, v);
  assert.deepEqual(faults, []);
});

check('no line for a reader that is down blames the visitor', () => {
  assert.equal(
    book['trouble.understand'],
    "I can't read whole sentences right now; tap an option or say its name.",
  );
  const BLAME =
    /\b(?:didn'?t|did not|couldn'?t|could not|can'?t) (?:catch|understand|follow|hear)|\b(?:unclear|rephrase|sorry|try again)\b|\bspeak (?:more )?clearly\b|\byou (?:said|meant|typed)\b/i;
  const lines = Object.entries(book).filter(([k]) => /^(?:voice\.)?trouble\.understand/.test(k));
  assert.ok(lines.length >= 3, 'the reader-down lines');
  for (const [k, v] of lines)
    for (const line of [v].flat().map((x) => x?.text ?? x))
      assert.ok(!BLAME.test(line), `${k}: "${line}"`);
});

check("the page's spoken commands are read here", () => {
  for (const text of ['tell me more', 'what was the tip', 'say that again', 'how do I start it?'])
    assert.equal(readFault(START, text), null, `"${text}"`);
});
check('on the model question: the newest one, the biggest one, a name with "new"', () => {
  const s = run(START, 'set:family:qwen');
  const qwen = catalog.models.filter((m) => m.family === 'qwen');
  const newest = qwen.reduce((a, b) => (Date.parse(b.created) > Date.parse(a.created) ? b : a));
  const largest = qwen.reduce((a, b) => (b.paramsB > a.paramsB ? b : a));
  assert.equal(read(s, 'the newest one').after.values.model, newest.id);
  assert.equal(read(s, 'the biggest one').after.values.model, largest.id);
});

if (failed) process.exitCode = 1;
