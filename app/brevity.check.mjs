// How long the voice agent's messages are (speech.js caps), over every reply the engine gives on
// the walk of the screens that app/spoken.check.mjs takes (both modes, every tap on screen, every
// route, every concept explained, the recorded sessions in app/sessions when present), plus, at
// one state of each step: what Jev may answer in hosted mode (small talk, goals, more or less
// detail, off-topic turns, lists, suggestions, a clarifying question, a fact, something the demo
// doesn't have), the step's own question, undo, and the words visitors said in a recorded demo
// read by the page alone (nav-words.js): app/demo-inputs.json (the demo's words, personal chatter
// reworded; recordings are never committed), and every input_text of a recorded-turns export
// (a JSON array of turn rows) named by VOICE_RECORDED_TURNS when set. And the app's own lines
// (trouble, decline, corrections, "tell me more"). Each:
// - spoken line (what voiceOf picks; app.js speak holds any line to the same caps) at most
//   MAX_SENTENCES sentences, MAX_WORDS words and MAX_CHARS characters; so is each "tell me more";
// - band caption (bandOf) at most MAX_BAND_SENTENCES sentences and MAX_BAND_CHARS characters;
// - no list in the written reply of more than MAX_LIST_ITEMS items (listsIn).
// Run: node app/brevity.check.mjs [--top]   (--top prints the 10 longest lines and captions)
import { readFileSync, readdirSync } from 'node:fs';
import { CONVERSATION, SLOT, SLOTS, phrases } from './domain.js';
import {
  applyTurn,
  context,
  frontier,
  historyReply,
  initialState,
  jevRequest,
  narrate,
  parseAction,
  questionOf,
  viewModel,
} from './engine.js';
import { ENTRIES } from './knowledge.js';
import { withMode } from './mode.js';
import { localActions, readInPart, readLocally, screenChoices, stepsOf } from './nav-words.js';
import {
  MAX_BAND_CHARS,
  MAX_BAND_SENTENCES,
  MAX_LIST_ITEMS,
  bandOf,
  capFaults,
  capSpoken,
  chunksOf,
  listsIn,
  sentencesOf,
  spokenLine,
  voiceOfText,
} from './speech.js';

const top = process.argv.includes('--top');
const failures = [];
const seen = new Set();
const lines = [];
const bands = [];
let replies = 0;

/** A reply's text and voice (voiceOf) kept to the caps; `label` says where it came from. */
function check(label, text, voice) {
  const key = `${text}\n${spokenLine(voice)}`;
  if (!text || seen.has(key)) return;
  seen.add(key);
  replies += 1;
  const line = spokenLine(voice);
  const band = bandOf(text, capSpoken(line));
  lines.push(line);
  bands.push(band);
  const faults = [
    ...capFaults(line).map((f) => `spoken: ${f}`),
    ...chunksOf(voice.more).flatMap((c) => capFaults(c).map((f) => `"tell me more": ${f}`)),
  ];
  const sentences = sentencesOf(band).length;
  if (sentences > MAX_BAND_SENTENCES) faults.push(`band: ${sentences} sentences`);
  if (band.length > MAX_BAND_CHARS) faults.push(`band: ${band.length} characters`);
  for (const l of listsIn(text))
    if (l.count > MAX_LIST_ITEMS) faults.push(`a list of ${l.count}: ${l.items.join(' | ')}`);
  if (faults.length)
    failures.push(`${label}\n     ${line}\n     ${text}\n     ${faults.join('; ')}`);
  for (const f of faults) kinds.set(f, (kinds.get(f) ?? 0) + 1);
}
const kinds = new Map(); // each fault and how many replies have it
const said = (label, prev, out, turn) => {
  const { text, voice } = narrate(prev, out.state, out.events, { turn });
  check(label, text, voice);
};

// ---- the walk (as app/spoken.check.mjs takes it) ----
const states = [];
const tap = (s, action, turn) => {
  try {
    const out = applyTurn(s, parseAction(s, action));
    said(action, s, out, turn);
    states.push([s, out.state]);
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
      .filter((a) => typeof a === 'string'),
  ),
];
const sets = (s) => onScreen(s).filter((a) => a.startsWith('set:') || a === 'close');
const branched = new Set();
function walk(s, d, mode) {
  for (; s && d < 30; d++) {
    for (const a of onScreen(s)) tap(s, a, d);
    const routes = sets(s).filter((a) => a.startsWith('set:route:'));
    if (routes.length > 1 && !branched.has(mode)) {
      branched.add(mode);
      for (const r of routes.slice(1)) walk(tap(s, r, d), d + 1, mode);
    }
    const next = sets(s)[0];
    s = next && tap(s, next, d);
  }
}
for (const mode of ['simple', 'advanced']) {
  const start = withMode(initialState(), mode);
  states.push([start, start]);
  for (const a1 of sets(start)) {
    const s1 = tap(start, a1, 1);
    for (const a2 of s1 ? sets(s1).slice(0, 6) : []) walk(tap(s1, a2, 2), 3, mode);
  }
  for (const e of ENTRIES) tap(start, `explain:${e.id}`, 1);
}
const sessions = new URL('./sessions/', import.meta.url);
let files = [];
try {
  files = readdirSync(sessions).filter((f) => f.endsWith('.jsonl'));
} catch {
  // No recordings on this machine (they are never committed).
}
for (const f of files)
  for (const row of readFileSync(new URL(f, sessions), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(row);
    if (t.type !== 'turn' || !t.before || !t.actions) continue;
    try {
      said(`${f}#${t.turn}`, t.before, applyTurn(t.before, t.actions), t.turn);
    } catch {
      // A recording older than the engine's current steps.
    }
  }

// ---- one state per step and mode: Jev's answers, the question, undo, the recorded words ----
const stepOf = (s) => frontier(context(s))[0]?.id ?? 'done';
const byStep = new Map();
for (const [prev, s] of states) {
  const key = `${s.mode ?? ''}:${stepOf(s)}`;
  if (!byStep.has(key)) byStep.set(key, [prev, s]);
}
const recorded = process.env.VOICE_RECORDED_TURNS
  ? JSON.parse(readFileSync(process.env.VOICE_RECORDED_TURNS, 'utf8'))
      .filter((r) => r.input_mode !== 'click' && r.input_text)
      .map((r) => r.input_text)
  : [];
const inputs = [
  ...new Set([
    ...JSON.parse(readFileSync(new URL('./demo-inputs.json', import.meta.url), 'utf8')),
    ...recorded,
  ]),
];
const jevActions = (s) => {
  const step = stepOf(s);
  const slot = SLOT(step);
  const values = slot?.kind === 'choice' ? slot.options(context(s)).map((o) => o.value) : [];
  const facts = Object.values(jevRequest(s, 'how fast is it', viewModel(s)).facts ?? {});
  return [
    ...CONVERSATION.social.map((x) => [{ type: 'social', kind: x.id }]),
    ...CONVERSATION.goals.map((x) => [{ type: 'goal', kind: x.id }]),
    ...CONVERSATION.guards.map((x) => [{ type: 'guard', id: x.id }]),
    [{ type: 'detail', delta: 1 }],
    [{ type: 'detail', delta: -1 }],
    [{ type: 'list' }],
    [{ type: 'explain' }],
    ...SLOTS.filter((x) => x.unsupported).map((x) => [{ type: 'unsupported', slot: x.id }]),
    ...(slot ? [[{ type: 'list', slot: step }], [{ type: 'suggest', slot: step }]] : []),
    ...(values.length >= 2 ? [[{ type: 'clarify', slot: step, values: values.slice(0, 2) }]] : []),
    ...facts.slice(0, 3).map((f) => [{ type: 'fact', ...f }]),
  ];
};
for (const [key, [prev, s]] of byStep) {
  for (const actions of jevActions(s))
    try {
      said(`${key} jev ${JSON.stringify(actions)}`, s, applyTurn(s, actions), 4);
    } catch {
      // An answer that does not apply on this step.
    }
  // Off-topic turns, one after another: a friendly reply, then steering back to the question.
  let t = s;
  for (let i = 0; i <= CONVERSATION.leeway + 1; i++) {
    const out = applyTurn(t, [{ type: 'offtopic' }]);
    said(`${key} off topic #${i + 1}`, t, out, 5 + i);
    t = out.state;
  }
  if (stepOf(s) !== 'done') {
    const asked = questionOf(s, stepOf(s));
    check(`${key} its question`, asked.text, asked.voice);
    // "No" to what was offered: the question again (app.js local.declined).
    const declined = `${phrases.say('local.declined')} ${asked.text}`;
    check(`${key} declined`, declined, voiceOfText(declined));
  }
  if (prev !== s) {
    const undone = historyReply(s, prev);
    check(`${key} undo`, undone.text, undone.voice);
  }
  const vm = viewModel(s);
  for (const text of inputs)
    try {
      const local = readLocally(text, {
        steps: stepsOf(vm),
        choices: screenChoices(s, vm),
        state: s,
      });
      const actions = local
        ? localActions(local, s, vm)
        : (readInPart(text, s, vm)?.actions ?? null);
      if (actions?.length) said(`${key} heard "${text}"`, s, applyTurn(s, actions), 6);
    } catch {
      // Words that do not apply on this step.
    }
}

// ---- the app's own lines (app.js reply, readWithoutJev, sayMore) ----
const own = {
  'local.nothing_to_undo': {},
  'local.nothing_to_redo': {},
  'local.run_later': {},
  'local.wait': {},
  'reply.flag': {},
  'reply.nothing_to_correct': {},
  'reply.correction_saved': {},
  'reply.correction_unsaved': {},
  'voice.more.end': {},
  'voice.more.no_tip': {},
  'trouble.understand': {},
  'trouble.understand_near': {},
  'trouble.understand_partial': { label: 'Gemma 4 E4B', rest: 'and something about my budget' },
  'trouble.understand_ambiguous': {
    labels: ['Gemma 4 E2B', 'Gemma 4 E4B', 'Qwen 3.5 4B'].slice(0, MAX_LIST_ITEMS),
  },
  'trouble.mic': {},
  'trouble.dictionary': {},
};
for (const [key, scope] of Object.entries(own)) {
  const text = phrases.say(key, scope);
  check(key, text, voiceOfText(text));
  // Said as it stands (app.js readWithoutJev, sayMore): within the caps once capSpoken holds it.
  const heard = capSpoken(text);
  const faults = capFaults(heard);
  if (faults.length) failures.push(`${key} as said\n     ${heard}\n     ${faults.join('; ')}`);
}

if (top) {
  const longest = (xs) =>
    [...new Set(xs)]
      .sort((a, b) => b.length - a.length)
      .slice(0, 10)
      .map((x, i) => `  ${String(i + 1).padStart(2)}. ${x.length} chars: ${x}`)
      .join('\n');
  console.log(`The 10 longest spoken lines:\n${longest(lines)}`);
  console.log(`The 10 longest band captions:\n${longest(bands)}`);
}
for (const f of failures.slice(0, 25)) console.log(`FAIL ${f}`);
for (const [f, n] of [...kinds].sort((a, b) => b[1] - a[1]))
  console.log(`     ${String(n).padStart(4)} × ${f}`);
console.log(
  `${failures.length ? 'FAIL' : 'ok  '} ${replies} replies, ${failures.length} over the caps`,
);
if (failures.length) process.exitCode = 1;
