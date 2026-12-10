// Every "ask me for X" / "ask me to X" the app offers resolves (r9 D-4). Each route of the browser
// guards (scripts/ui-lib.mjs ROUTES) is walked to its plan in both modes, every reply narrated;
// where the voice cues something ("Ask me for the tip.", "Ask me for more."), what the listener
// says back is read as that request (nav-words.js navCommand) and has words to say (app.js sayMore:
// chunksOf of the reply's tips, or of its rest). A reply that offers "ask me to compare them" has
// at least two options to compare. No phrase joins an offer onto a sentence with ", and ask"
// (r9 N-1): a cue is a sentence of its own.
// Run: node app/cues.check.mjs
import assert from 'node:assert/strict';
import { phrases } from './domain.js';
import { applyTurn, context, initialState, narrate, parseAction, viewModel } from './engine.js';
import { withMode } from './mode.js';
import { navCommand } from './nav-words.js';
import { chunksOf, spokenLine } from './speech.js';
import { ROUTES } from '../scripts/ui-lib.mjs';
import phrasebook from './phrasebook.json' with { type: 'json' };

let failed = 0;
let cues = 0;
const fail = (where, msg) => {
  failed += 1;
  if (failed <= 20) console.log(`FAIL ${where}\n     ${msg}`);
};

// Each cue the voice can say is answered by what it asks for, in the listener's words: "Ask me
// for the tip." → "the tip" (or "tell me the tip") → sayMore('tip'); "Ask me for more." → "tell
// me more", or right after the cue the bare word ("more", "tip": nav-words.js navCommand's
// `cue`). Without the cue a bare "more" turns the page of a list in front (nav.cue.next_page).
const KINDS = Object.keys(phrasebook)
  .filter((k) => k.startsWith('voice.cue.'))
  .map((k) => k.slice('voice.cue.'.length));
for (const kind of KINDS) {
  const cue = phrases.say(`voice.cue.${kind}`);
  const asked = /^Ask me for (.+?)\.$/.exec(cue)?.[1];
  if (!asked) {
    fail(`voice.cue.${kind}`, `"${cue}" names nothing to ask for`);
    continue;
  }
  const asks = (t, opts) => {
    const nav = navCommand(t, [], opts);
    return nav?.type === 'speech' && nav.say === kind;
  };
  if (!asks(asked) && !asks(`tell me ${asked}`))
    fail(`voice.cue.${kind}`, `neither "${asked}" nor "tell me ${asked}" asks for the ${kind}`);
  if (!asks(kind, { cue: kind }))
    fail(`voice.cue.${kind}`, `right after "${cue}", a bare "${kind}" does not ask for it`);
}
if (navCommand('more')?.type !== 'page')
  fail('more', 'without a cue, a bare "more" no longer turns the page');

// r9 N-1: "Servers to buy start with …, and ask me for more." The phrasebook never joins "ask"
// onto a sentence with ", and"; an alternative ("Tap one, or ask me to compare them.") is fine.
const textsOf = (v, at) =>
  typeof v === 'string'
    ? [[at, v]]
    : v && typeof v === 'object'
      ? Object.entries(v).flatMap(([k, x]) => textsOf(x, `${at}.${k}`))
      : [];
for (const [at, text] of Object.entries(phrasebook).flatMap(([k, v]) => textsOf(v, k)))
  if (/,\s+and\s+ask\b/i.test(text))
    fail(
      at,
      `"${text.slice(0, 90)}" joins "and ask" onto a sentence: make it a sentence of its own`,
    );
{
  const back = navCommand('compare them');
  if (back?.type !== 'compare') fail('compare them', 'not read as a request to compare');
}

/** One reply: what it cues resolves. */
function check(where, prev, out) {
  const { text, voice } = narrate(prev, out.state, out.events, { turn: 1 });
  if (!text) return;
  const line = spokenLine(voice);
  if (voice.cue) {
    cues += 1;
    const left = voice.cue === 'tip' ? voice.tips : voice.more;
    if (!chunksOf(left).length)
      fail(where, `"${line}" cues ${voice.cue}, but asking for it says nothing (${text})`);
  }
  if (/ask me to compare them/i.test(text)) {
    const c = context(out.state);
    const n = (c.shortlist ?? []).length + (c.notConfirmed ?? []).length;
    if (n < 2) fail(where, `offers to compare ${n} option(s): ${text}`);
  }
}

const onScreen = (s) =>
  viewModel(s)
    .sections.flatMap((x) => [...(x.items ?? []), ...(x.more ?? [])])
    .map((i) => i.action)
    .filter((a) => typeof a === 'string' && a.startsWith('set:'));
const offered = (s) => {
  const c = context(s);
  return [...(c.shortlist ?? []), ...(c.notConfirmed ?? []), ...(c.more ?? [])]
    .map((x) => x.action)
    .filter(Boolean);
};

for (const mode of ['simple', 'advanced'])
  for (const [route, steps] of Object.entries(ROUTES)) {
    let s = withMode(initialState(), mode);
    const taken = new Set();
    const act = (a) => {
      taken.add(a);
      const out = applyTurn(s, parseAction(s, a));
      check(`${route} ${mode}: ${a}`, s, out);
      s = out.state;
    };
    for (const step of steps) {
      if (step === 'next' || step.startsWith('tab:')) continue;
      const hit = [...onScreen(s), ...offered(s)].find((a) => a.startsWith(step));
      if (hit) act(hit);
    }
    // On to the plan: each question's first answer not taken yet.
    const seen = new Set();
    for (let n = 0; n < 40 && !viewModel(s).complete; n++) {
      const id = viewModel(s).displayed[0];
      if (seen.has(id)) {
        act('close');
        continue;
      }
      seen.add(id);
      const own = (a) => a.startsWith(`set:${id}:`) && !taken.has(a);
      const next =
        onScreen(s).find(own) ??
        offered(s).find(own) ??
        onScreen(s).find((a) => !taken.has(a) && !/^set:(route|advice|fromCode|forTeam):/.test(a));
      act(next ?? 'close');
    }
    assert.ok(viewModel(s).complete, `${route} ${mode}: the walk reaches a plan`);
  }

assert.ok(cues > 0, 'the walks hear at least one cue');
if (failed) {
  console.log(`\n${failed} offer(s) that do not resolve`);
  process.exit(1);
}
console.log(
  `cues: ${cues} cues offered on ${Object.keys(ROUTES).length} routes × 2 modes, each resolves.`,
);
