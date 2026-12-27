// What the voice says (speech.js) over every reply the engine gives on a walk of the screens: each
// option of the first two questions, then each step in turn with every tap on screen, every
// concept explained, and the recorded sessions (app/sessions, when present) replayed locally.
// Each spoken line keeps to the rules (faultsOf: at most MAX_SENTENCES sentences, MAX_WORDS words
// and MAX_CHARS characters in all, one number besides the answer confirmed, no code, no format name
// unless the listener asked about it, and no fact that is a fragment without a verb or only
// repeats the acknowledged value); an answer is never said as only
// "There's more on screen." (a sentence of it, or its spoken wording, is said); nothing written
// is lost: each sentence of the written reply is said, or waits for "tell me more"; and no
// written question asks from an empty list ("Which version would you like:?").
// Run: node app/spoken.check.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { SLOT, phrases } from './domain.js';
import {
  applyTurn,
  context,
  frontier,
  initialState,
  narrate,
  parseAction,
  viewModel,
} from './engine.js';
import { ENTRIES, entryOf } from './knowledge.js';
import { withMode } from './mode.js';
import {
  capFaults,
  chunksOf,
  faultsOf,
  jargonIn,
  numbersIn,
  sentencesOf,
  spokenLine,
  spokenSentences,
} from './speech.js';

// A question whose list came out empty: a colon or comma (and a lone "for", "or") before the "?".
const EMPTY_LIST = /[:,;]\s*(?:\b(?:for|like|between|among|or|and)\b\s*)?\?/;
const stopless = (s) => s.replace(/[.!?]$/, '');

let failed = 0;
let turns = 0;
const seen = new Set();
// What a tap asks to have explained (its title and the names it goes by): those names are said.
const aboutOf = (action) => {
  const e = action.startsWith('explain:') ? entryOf(action.slice('explain:'.length)) : null;
  return e ? [e.title, ...(e.aliases ?? [])].join(' ') : '';
};
function said(label, prev, events, next, turn) {
  const { text, voice } = narrate(prev, next, events, { turn });
  if (!text || seen.has(text)) return;
  seen.add(text);
  turns += 1;
  const line = spokenLine(voice);
  try {
    assert.deepEqual(faultsOf(voice, aboutOf(label)), [], line);
    assert.ok(!(voice.cue === 'more' && !voice.fact), `an answer said as only the cue: ${line}`);
    // N-1: a pick is always answered by more than the next question ("How much will it be
    // used?" after "Conversation"): its acknowledgement, or, when the caps leave room for one
    // only, the fact it brought (the "Okay" goes first) or the plan's result line.
    if (label.startsWith('set:') && events.some((e) => e.type === 'set'))
      assert.ok(voice.lead || voice.fact || voice.result, `a pick not acknowledged: ${line}`);
    assert.doesNotMatch(text, EMPTY_LIST, 'a question with an empty list');
    // N-2: the voice never sends the listener to the screen; a list it cuts says at most three
    // options, then "or something else"; a step that takes several answers says how to finish.
    assert.doesNotMatch(line, /on screen/i, `sent to the screen: ${line}`);
    const cut = /:\s+([^:?]*), or something else\?/.exec(voice.question);
    if (cut) assert.ok(cut[1].split(/,\s+/).length <= 3, `more than three said: ${line}`);
    const ask = viewModel(next).displayed[0];
    if (voice.question && SLOT(ask)?.multi && frontier(context(next))[0]?.id === ask)
      assert.match(voice.question, /Say done when that's all\.$/, line);
    const heard = `${line} ${voice.more.join(' ')}`;
    // A sentence the cue joins ("…, and ask me for the tip.") is said without its stop; one
    // said in full is said as the voice says it (numbers round), and not kept again.
    // A part that starts in lower case ("gpt-oss 20b should work …") is a sentence of its own.
    for (const s of sentencesOf(text).flatMap((x) => x.split(/(?<=\.)\s+(?=\p{Ll})/u)))
      assert.ok(
        heard.includes(stopless(s)) ||
          (spokenSentences(s).length === 1 && line.includes(stopless(spokenSentences(s)[0]))),
        `not said, nor kept: ${s}`,
      );
    for (const piece of chunksOf(voice.more)) assert.deepEqual(capFaults(piece), [], piece);
  } catch (error) {
    failed += 1;
    if (failed <= 20) console.log(`FAIL ${label}\n     ${text}\n     ${error.message}`);
  }
}

const tap = (s, action, turn) => {
  try {
    const out = applyTurn(s, parseAction(s, action));
    said(action, s, out.events, out.state, turn);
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

// Each step in turn from `s`, every tap on screen at each; the first time a walk reaches the route
// step (in a mode), each route is walked on from there too, so every route's questions are heard
// (the own-server setups "Want the most speed per dollar: …?", the shortlists, the splits).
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
  for (const a1 of sets(start)) {
    const s1 = tap(start, a1, 1);
    for (const a2 of s1 ? sets(s1).slice(0, 6) : []) walk(tap(s1, a2, 2), 3, mode);
  }
  for (const e of ENTRIES) tap(start, `explain:${e.id}`, 1);
}

const dir = new URL('./sessions/', import.meta.url);
let files = [];
try {
  files = readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
} catch {
  // No recordings on this machine (they are never committed).
}
for (const f of files)
  for (const line of readFileSync(new URL(f, dir), 'utf8').split('\n').filter(Boolean)) {
    const t = JSON.parse(line);
    if (t.type !== 'turn' || !t.before || !t.actions) continue;
    try {
      const out = applyTurn(t.before, t.actions);
      said(`${f}#${t.turn}`, t.before, out.events, out.state, t.turn);
    } catch {
      // A recording older than the engine's current steps.
    }
  }

// The owner's example: 256K of context with the 8-bit cache tip. The screen keeps the tip and its
// setting; the voice says one fact and the question within the caps (a cue when there is room),
// never the flags or the quote, and the tip waits for "what was the tip".
{
  let s = initialState();
  for (const a of [
    'set:family:qwen',
    'set:model:q4_35',
    'set:hw:desktop4090',
    'set:ram:64',
    'set:recipe:UD-Q4_K_XL',
    'set:engine:llamacpp',
  ])
    s = applyTurn(s, parseAction(s, a)).state;
  const out = applyTurn(s, parseAction(s, 'set:ctx:262144'));
  const { text, voice } = narrate(s, out.state, out.events);
  const line = spokenLine(voice);
  try {
    if (/-ctk/.test(text)) {
      assert.ok(
        voice.tips.some((t) => t.includes('-ctk')),
        'the tip waits for "what was the tip"',
      );
    }
    assert.doesNotMatch(line, /-ctk|q8_0|“|"/, line);
    assert.deepEqual(capFaults(line), [], line);
    console.log(`ok   the owner's example: ${line}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL the owner's example\n     ${text}\n     ${error.message}`);
  }
}

// The colo step: "Got it: 256 sessions at once." is never followed by the fragment "For 256 at
// once." (the head of "For 256 at once: the 1-node setup serves …").
{
  let s = initialState();
  for (const a of [
    'set:forTeam:true',
    'set:org:company',
    'set:route:buy_or_colo',
    'set:family:qwen',
    'set:model:q36',
  ])
    s = applyTurn(s, parseAction(s, a)).state;
  const out = applyTurn(s, parseAction(s, 'set:concurrency:256'));
  const { voice } = narrate(s, out.state, out.events);
  const line = spokenLine(voice);
  try {
    assert.deepEqual(faultsOf(voice), [], line);
    assert.doesNotMatch(line, /For 256 at once\./, line);
    console.log(`ok   the colo step: ${line}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL the colo step\n     ${error.message}`);
  }
}

// The own-server setups (N-1): the question names the setup in words a listener follows, "2 of
// the RTX 5090 with V L L M, the 4-bit version", never a format ("GGUF") or "Vee El El Em", and
// the whole line, the question included, keeps to the caps (capFaults).
for (const usage of ['api', 'chat']) {
  let s = initialState();
  for (const a of [
    'set:forTeam:true',
    'set:org:company',
    'set:route:own_server',
    'set:family:qwen',
    'set:model:q36',
    'set:concurrency:16',
  ])
    s = applyTurn(s, parseAction(s, a)).state;
  const out = applyTurn(s, parseAction(s, `set:usage:${usage}`));
  const { voice } = narrate(s, out.state, out.events);
  const heard = phrases.speakable(spokenLine(voice));
  try {
    assert.deepEqual(faultsOf(voice), [], heard);
    assert.match(
      heard,
      /speed per dollar: .* (?:V L L M|llama C P P), the \d+-bit version\?$/,
      heard,
    );
    assert.deepEqual(capFaults(spokenLine(voice)), [], heard);
    console.log(`ok   the own-server setups (${usage}): ${heard}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL the own-server setups (${usage})\n     ${error.message}`);
  }
}

// Format names are never said; engines are, as people say them; what was asked about is said.
try {
  assert.equal(jargonIn('Got it: the 4-bit GGUF version.'), null);
  assert.equal(jargonIn('Got it: the 4-bit MLX version.'), null);
  assert.equal(jargonIn('Get the GGUF files first.'), 'GGUF');
  assert.equal(jargonIn('It runs NVFP4 weights.'), 'NVFP4');
  assert.equal(jargonIn('An MLX version runs only on Macs.'), 'MLX version');
  assert.equal(jargonIn('GGUF is a single-file format.', 'GGUF gguf file'), null);
  assert.equal(jargonIn('Run it with vLLM or llama.cpp in LM Studio.'), null);
  assert.equal(phrases.speakable('vLLM'), 'V L L M');
  console.log('ok   format names are never said, engines are');
} catch (error) {
  failed += 1;
  console.log(`FAIL format names\n     ${error.message}`);
}

// A GPU's or a CPU's model number is a name: never said round nor counted as a figure, wherever
// it stands in a sentence ("RTX 5090: 34.3 GB" was said "RTX about 5,100").
try {
  for (const name of ['RTX 5090', 'RX 9060 XT', 'M5 Max', 'B580'])
    for (const [line, figures] of [
      [`${name}: 34.3 GB`, 1],
      [`${name}.`, 0],
      [`Got it: ${name}, 1,999 dollars.`, 1],
      [`Okay, ${name} at 11.8 tok/s.`, 1],
      [`Two ${name} cards.`, 0],
      [`It runs on the ${name}.`, 0],
    ]) {
      const heard = phrases.speakable(line);
      assert.ok(heard.includes(name), `"${line}" is said "${heard}"`);
      assert.equal(numbersIn(line), figures, `"${line}": figures counted`);
    }
  assert.equal(phrases.speakable('RTX 5090: 34.3 GB'), 'RTX 5090: about 34 gigabytes');
  console.log('ok   GPU and CPU model numbers are names: never rounded nor counted');
} catch (error) {
  failed += 1;
  console.log(`FAIL model numbers\n     ${error.message}`);
}

console.log(`${failed ? 'FAIL' : 'ok  '} ${turns} replies, ${failed} breaking the voice's rules`);
if (failed) process.exitCode = 1;
