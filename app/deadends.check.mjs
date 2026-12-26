// No dead ends (engine.js, nav-words.js, schema.json): from every state the conversation reaches,
// the plan with its data sheet (the PDF: datasheet.js, the rail's Data sheet button) can still be
// reached, by taps and by voice, and every state offers an action that moves forward.
// - A breadth-first walk from the first screen over every action the screen offers (each option of
//   the steps on screen, the shortlist's cards, Done on a step of several answers, the chips that
//   lead elsewhere) and every spoken command the page reads itself (SPOKEN: the device you own,
//   "CPU only", "the smallest one", "what model?", the ways on, "back", "start over"). States are
//   told apart by what they decided and what the screen asks; per step at most FANOUT options,
//   chosen to cover each kind of option (a phone, a laptop, a server; each model family; each way
//   on), and screens of a kind not seen yet first, so the walk is deterministic and goes deep.
// - From each state reached, the plan must be reachable over the walk's forward moves (going back
//   and starting over do not count), by taps, and by voice alone (an option's name read back to
//   it by nav-words.js readLocally, or a spoken command); no state asks a question with nothing on
//   screen to answer it.
// Run: node app/deadends.check.mjs   (DEADENDS_NODES=n walks n states instead of NODES)
import assert from 'node:assert/strict';
import { SLOT } from './domain.js';
import { applyTurn, context, initialState, parseAction, viewModel } from './engine.js';
import { localActions, readLocally, screenChoices, stepsOf } from './nav-words.js';
import { withDefaults } from './turns.js';

const NODES = Number(process.env.DEADENDS_NODES ?? 900); // states walked
const FANOUT = 6; // options per step tried from each state
// The spoken commands the page reads itself (phrasebook nav.cue.*, nav.say.*), tried everywhere.
const SPOKEN = [
  'I only have a phone',
  'I have a laptop',
  'CPU only',
  'the smallest one',
  'what model?',
  'a smaller model',
  'rent a GPU',
  'another computer',
  'back',
  'start over',
];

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

const keyOf = (s) => JSON.stringify([s.values, s.focus ?? null, s.skipped ?? [], s.full ?? null]);
const VMS = new Map();
const vmOf = (s) => {
  const k = keyOf(s);
  if (!VMS.has(k)) VMS.set(k, viewModel(s));
  return VMS.get(k);
};
/** A turn as the page commits it in simple mode: the engine's turn with its defaults. */
const turn = (s, actions) => {
  const own = applyTurn(s, actions);
  return (withDefaults(s, actions, own, 'simple') ?? own).state;
};
const tap = (s, action) => turn(s, parseAction(s, action));
/** Words said on screen `s`, read by the page alone: the state after, or null if not read. */
function say(s, text) {
  const vm = vmOf(s);
  const local = readLocally(text, {
    steps: stepsOf(vm),
    choices: screenChoices(s, vm),
    pending: s.pending,
    state: s,
  });
  const actions = local && localActions(local, s, vm);
  return actions?.length ? turn(s, actions) : null;
}

/** The plan: no question left, and a data sheet to print (the build's, or the chosen offer's). */
function atPlan(s) {
  const vm = vmOf(s);
  if (vm.displayed.length) return false;
  const c = context(s);
  return (
    vm.sections.some((x) => x.type === 'datasheet') || Boolean(c.candidate) || c.legsReady === true
  );
}

/** Every action the screen offers (its sections, the shortlist), as the rail draws them. */
function offered(s) {
  const vm = vmOf(s);
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) for (const y of x) walk(y);
    else if (x && typeof x === 'object') {
      if (typeof x.action === 'string' && !x.disabled) out.push(x.action);
      for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v);
    }
  };
  walk(vm.sections);
  for (const x of context(s).shortlist ?? []) out.push(x.action);
  if (SLOT(vm.displayed[0])?.multi) out.push('close');
  return [...new Set(out)].filter(
    (a) => typeof a === 'string' && /^(?:set|focus|close|skip|clear)\b/.test(a),
  );
}

/** At most FANOUT options per step, one of each kind first (catalog class, word or family). */
function sample(s, actions) {
  const items = new Map(screenChoices(s, vmOf(s)).map((c) => [c.action, c.item]));
  const bySlot = new Map();
  for (const a of actions) {
    const slot = a.startsWith('set:') ? a.split(':')[1] : a;
    if (!bySlot.has(slot)) bySlot.set(slot, []);
    bySlot.get(slot).push(a);
  }
  const out = [];
  for (const list of bySlot.values()) {
    const kinds = new Set();
    const first = list.filter((a) => {
      const it = items.get(a);
      const kind = it ? (it.class ?? it.word ?? it.family ?? a) : a;
      if (kinds.has(kind)) return false;
      kinds.add(kind);
      return true;
    });
    out.push(...[...new Set([...first, ...list])].slice(0, FANOUT));
  }
  return out;
}

// ---------- the walk ----------
// States are told apart by what is decided and what the screen asks (the steps answered, the
// questions on screen, the route, whether the model fits, the kind of machine, the device): two
// states alike in these have the same ways on.
const screenKey = (s) => {
  const c = context(s);
  const vm = vmOf(s);
  const answered = Object.keys(s.values)
    .filter((k) => s.values[k] != null && s.values[k] !== false)
    .sort();
  return JSON.stringify([
    answered,
    vm.displayed,
    c.route ?? null,
    c.fit ?? null,
    c.runsNowhere ?? null,
    c.hw?.class ?? c.hw?.word ?? null,
    s.values.device ?? null,
    s.focus ?? null,
    s.skipped ?? [],
  ]);
};
const start = initialState();
const nodes = new Map(); // screenKey → { s, path, plan, edges: [{ to, voice }] }
// A screen of a kind not walked yet (its questions, route, fit, machine and device) is walked
// first, so the walk goes deep into every route rather than wide on the first screens.
const kindOf = (s) => {
  const c = context(s);
  return JSON.stringify([
    vmOf(s).displayed,
    c.route ?? null,
    c.fit ?? null,
    c.hw?.class ?? null,
    s.values.device ?? null,
  ]);
};
const fresh = [[start, []]];
const queue = [];
const kinds = new Set([kindOf(start)]);
const queued = new Set([screenKey(start)]);
while ((fresh.length || queue.length) && nodes.size < NODES) {
  const [s, path] = fresh.length ? fresh.shift() : queue.shift();
  const key = screenKey(s);
  const node = { s, path, plan: atPlan(s), edges: [] };
  nodes.set(key, node);
  if (node.plan) continue;
  const vm = vmOf(s);
  const choices = screenChoices(s, vm);
  const steps = stepsOf(vm);
  const moves = sample(s, offered(s)).map((a) => [a, () => tap(s, a)]);
  for (const text of SPOKEN) moves.push([`"${text}"`, () => say(s, text)]);
  for (const [label, next] of moves) {
    const n = next();
    if (!n) continue;
    const to = screenKey(n);
    if (to === key) continue;
    // Said, an option's name is read back to it (or a command, by its own words).
    const name = choices.find((c) => c.action === label)?.label;
    const voice =
      label.startsWith('"') ||
      label === 'close' ||
      Boolean(name && readLocally(name, { steps, choices, state: s })?.action === label);
    // Going back or starting over is always there; it is no way forward.
    const back = label === '"back"' || label === '"start over"' || label.startsWith('clear:');
    node.edges.push({ to, voice, back });
    if (!queued.has(to)) {
      queued.add(to);
      const kind = kindOf(n);
      (kinds.has(kind) ? queue : fresh).push([n, [...path, label]]);
      kinds.add(kind);
    }
  }
}
/** The states from which the plan is reached (edges to states not walked count as reaching it). */
function reaching(voiceOnly) {
  const ok = new Set(
    [...nodes]
      .filter(([, n]) => n.plan || n.edges.some((e) => !e.back && !nodes.has(e.to)))
      .map(([k]) => k),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const [k, n] of nodes)
      if (!ok.has(k) && n.edges.some((e) => !e.back && (!voiceOnly || e.voice) && ok.has(e.to))) {
        ok.add(k);
        grew = true;
      }
  }
  return ok;
}
const where = (n) =>
  `${n.path.join(' → ') || '(start)'} [asks ${vmOf(n.s).displayed.join(',') || 'nothing'}]`;

check(`the walk reaches ${NODES} states, plans among them`, () => {
  assert.equal(nodes.size, NODES, `only ${nodes.size} states`);
  assert.ok(
    [...nodes.values()].some((n) => n.plan),
    'no plan reached',
  );
});

check('every state reached offers a way forward, and taps reach the plan', () => {
  const ok = reaching(false);
  const dead = [...nodes].filter(([k]) => !ok.has(k)).map(([, n]) => where(n));
  assert.deepEqual(dead.slice(0, 5), [], `${dead.length} dead ends`);
});

check('from every state reached, voice alone reaches the plan', () => {
  const ok = reaching(true);
  const dead = [...nodes].filter(([k]) => !ok.has(k)).map(([, n]) => where(n));
  assert.deepEqual(dead.slice(0, 5), [], `${dead.length} dead ends by voice`);
});

check('a question in front always shows options to tap', () => {
  const empty = [...nodes.values()]
    .filter((n) => !n.plan && !vmOf(n.s).displayed.length)
    .map(where);
  assert.deepEqual(empty.slice(0, 5), [], `${empty.length} screens with nothing to tap`);
});

if (failed) process.exitCode = 1;
