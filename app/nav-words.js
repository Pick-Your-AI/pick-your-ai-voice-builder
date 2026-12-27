// Short utterances read on this page, without the online reader (Jev): navigation ("change the
// machine", "back", "more", "advanced"), the history ("undo", "redo", "start over"), a term to
// explain ("what is GGUF"), the name of an option on screen ("Qwen models", "rtx 4090", one
// typo allowed) and the page's own examples of what to say ("I want to run the new Qwen model at
// home", "help me write emails", "why is this slower at 256K?"). Only a whole short utterance
// counts, so a sentence that also says something else ("Qwen on my gaming PC", "change the
// machine to a 5090") still goes to Jev; a model named in full ("Qwen 3.6 35B") is read on any
// question, and `readInPart` reads a sentence's routes, model and option only when
// Jev cannot be reached. A comparison of the options in front ("compare them") and a yes or no
// to what the last reply offered ("Want to rent a GPU for an open model instead?", phrasebook
// `offer.*`; "Did you mean a chat app?") are read here too, so every invitation the page makes
// works without Jev. The words are data (phrasebook.json `nav.*`, `offer.*`, `step.words.*`,
// `step.name.*`; knowledge.json for the terms; catalog.json `example` for the model families).
import book from './phrasebook.json' with { type: 'json' };
import { BUDGET, SLOT, SLOTS, phrases } from './domain.js';
import {
  accepts,
  applyTurn,
  context,
  frontier,
  optionsOf,
  parseAction,
  questionOf,
  viewModel,
} from './engine.js';
import { ENTRIES } from './knowledge.js';

/** A phrasebook list ("a|b|c") as lower-case alternatives. */
const words = (key) =>
  phrases.has(key)
    ? phrases
        .say(key)
        .toLowerCase()
        .split('|')
        .map((w) => w.trim())
        .filter(Boolean)
    : [];

/**
 * Lower case without accents; punctuation gone except a decimal point ("3.5") and a thousands
 * comma ("1,000" is 1000); "what's" is "what is".
 */
const plain = (text) =>
  String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\bwhat's\b/g, 'what is')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\.(?=\d)/g, '$1\u2024')
    .replace(/[^a-z0-9'\u2024 ]+/g, ' ')
    .replace(/\u2024/g, '.')
    .replace(/\s+/g, ' ')
    .trim();

/** `text` without the listed phrases (`keys`: phrasebook lists), longest first, as whole words. */
function strip(text, keys) {
  const fillers = keys.flatMap(words).sort((a, b) => b.length - a.length);
  let t = ` ${text} `;
  for (let before = ''; before !== t;) {
    before = t;
    for (const f of fillers) t = t.replaceAll(` ${f} `, ' ');
  }
  return t.trim();
}

/**
 * Lower case, punctuation gone, filler words ("please", "the", "can you") dropped. Kept per text:
 * every reading compares the words said with the same option names and phrasebook lists again.
 */
const BARE = new Map();
const bare = (text) => {
  let t = BARE.get(text);
  if (t === undefined) {
    if (BARE.size >= 20_000) BARE.clear();
    t = strip(plain(text), ['nav.filler']);
    BARE.set(text, t);
  }
  return t;
};
/** Words that finish a step of several answers: "done", "that's all", "next" (nav.cue.done). */
const isDone = (text) => {
  const t = bare(text);
  return Boolean(t) && words('nav.cue.done').some((w) => bare(w) === t);
};
/** The names a step answers to: its words and its short name. */
const namesOf = (slot) => [...words(`step.words.${slot}`), ...words(`step.name.${slot}`)];

/**
 * The page's own examples of what to say for an option (phrasebook `nav.say.<slot>.<value>`:
 * "help me write emails" is the writing need), as the option's step, value and phrasings. The
 * value is the option's value or its label ("nav.say.kv.8-bit": the 8-bit cache, which each
 * engine names its own way: q8_0, kv8, fp8).
 */
let SAYS = null;
const says = () =>
  (SAYS ??= Object.keys(book)
    .filter((k) => k.startsWith('nav.say.'))
    .map((k) => {
      const [slot, ...value] = k.slice('nav.say.'.length).split('.');
      return { slot, value: value.join('.'), names: words(k) };
    }));
/** An example's action in context `c`: its option by value, else the one its value labels. */
function sayAction({ slot, value }, c) {
  const step = SLOT(slot);
  const options = step?.kind === 'choice' ? optionsOf(step, c) : [];
  const label = plain(value);
  const o = options.some((x) => String(x.value) === value)
    ? null
    : options.find((x) => plain(String(x.label ?? '')) === label);
  return `set:${slot}:${o ? o.value : value}`;
}

/**
 * What was said without a pick's own words ("I want to run …", "… at home") or the words that
 * say a thing is owned ("I just have …", "all I have is …": nav.cue.own), so a device people own
 * is read by its name ("I just have a mobile phone": the phone).
 */
const unframed = (text) => strip(plain(text), ['nav.cue.pick', 'nav.cue.pick_end', 'nav.cue.own']);
/**
 * What a short utterance asks of the navigation, or null when it is not one (Jev reads it).
 * `steps`: the step bar's slots in order (the decisions so far, then the question on screen); a
 * step name that fits several ("model": the family and the model) means the latest of them.
 * `cue`: what the last line the voice said offered ("Ask me for more." → 'more'): the bare word
 * answers it ("more" is then "tell me more", not the next page of options).
 * @returns {{type:'revisit', slot:string} | {type:'back'} | {type:'page', delta:number} |
 *   {type:'mode', mode:'simple'|'advanced'} | {type:'undo'|'redo'|'reset'|'flag'|'run'} |
 *   {type:'voice', on:true} | {type:'speech', say:'more'|'tip'|'again'} | {type:'compare'} |
 *   null}
 */
export function navCommand(text, steps = [], { cue = null } = {}) {
  const t = bare(text);
  if (!t) return null;
  const is = (key) => words(key).includes(t);
  if (is('nav.cue.advanced')) return { type: 'mode', mode: 'advanced' };
  if (is('nav.cue.simple')) return { type: 'mode', mode: 'simple' };
  if (is('nav.cue.back')) return { type: 'back' };
  if (cue && t === cue) return { type: 'speech', say: cue };
  if (is('nav.cue.next_page')) return { type: 'page', delta: 1 };
  if (is('nav.cue.prev_page')) return { type: 'page', delta: -1 };
  if (is('nav.cue.undo')) return { type: 'undo' };
  if (is('nav.cue.redo')) return { type: 'redo' };
  if (is('nav.cue.reset')) return { type: 'reset' };
  // "That's wrong" (social.frustration): undone, or a correction with ?debug (app.js commit).
  if (is('nav.cue.flag')) return { type: 'flag' };
  // "Go on" (reply.voice.off): the voice talks again.
  if (is('nav.cue.resume')) return { type: 'voice', on: true };
  // "Tell me more", "why", "what was the tip", "say that again": the voice goes on from the last
  // reply (app.js sayMore). Compared without filler words ("say that again" is "say that").
  const said = (key) => words(key).some((w) => bare(w) === t);
  if (said('nav.cue.more')) return { type: 'speech', say: 'more' };
  if (said('nav.cue.tip')) return { type: 'speech', say: 'tip' };
  if (said('nav.cue.again')) return { type: 'speech', say: 'again' };
  // "How do I start it?": the steps to run this setup (app.js: Run it).
  if (said('nav.cue.run')) return { type: 'run' };
  // "Compare them" (a shortlist's "ask me to compare them"): the options in front side by side.
  if (said('nav.cue.compare')) return { type: 'compare' };
  const cues = words('nav.cue.revisit').sort((a, b) => b.length - a.length);
  for (const cue of cues) {
    if (!t.startsWith(`${cue} `)) continue;
    const rest = t.slice(cue.length + 1).trim();
    const slot = steps.findLast((s) => namesOf(s).includes(rest));
    if (slot) return { type: 'revisit', slot };
  }
  return null;
}

/**
 * The step "back" reopens: the decision before the one reopened (`now` among `decided`), else
 * the latest decision; null when nothing is decided yet.
 */
export function previousStep(decided, now) {
  const i = decided.indexOf(now);
  if (i > 0) return decided[i - 1];
  if (i === 0) return null;
  return decided.at(-1) ?? null;
}

// ---------- names: options and terms ----------

/** A name's words, fillers and the "×" of "1 × A100" dropped. */
const tokensOf = (text) =>
  bare(text)
    .split(' ')
    .filter((w) => w && w !== 'x');

/** Edit distance with swapped neighbours as one edit (optimal string alignment). */
function distance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/**
 * Whether two words are the same word: equal, or one typo apart (two in a long word). Words with
 * digits must be equal ("4090" is never "4080"), and short words too ("pc", "app").
 */
function sameWord(a, b) {
  if (a === b) return true;
  if (/\d/.test(a) || /\d/.test(b) || Math.min(a.length, b.length) < 4) return false;
  return distance(a, b) <= (Math.min(a.length, b.length) >= 8 ? 2 : 1);
}

/** Every word said is a word of the name, exactly (a part is never a typo guess: "model"). */
const among = (said, name) => said.every((w) => name.includes(w));

/**
 * How well the words said name a name: 3 the same, 2 one typo apart, 1 a part of it, 0 not.
 * `part`: false for a spoken form ("the 2.4 trillion parameter model"), which counts whole only.
 */
function fit(said, name, part = true) {
  if (!said.length || !name.length) return 0;
  if (said.length === name.length && said.every((w, i) => w === name[i])) return 3;
  if (said.length === name.length && said.every((w, i) => sameWord(w, name[i]))) return 2;
  // A part ("qwen" for "Qwen models", "4090" for "Desktop · RTX 4090"): its words must say
  // something (a short word alone, such as "pc" or "an", is not a name). Parts all score the same,
  // so a part of several names ("qwen3": Qwen3 4B, Qwen3-Next…) is ambiguous, never a guess.
  if (part && said.length < name.length && said.some((w) => w.length >= 3 || /\d/.test(w)))
    return among(said, name) ? 1 : 0;
  return 0;
}

/**
 * The option a short utterance names among `choices` ({ action, label, names, spoken }), read
 * without Jev: { pick: choice } when one option fits best, { ambiguous: [labels] } when several
 * fit equally, else null. A pick verb ("pick", "go with") and fillers may surround the name.
 */
export function matchChoice(text, choices) {
  const said = tokensOf(unframed(text));
  if (!said.length) return null;
  let best = 0;
  let found = [];
  for (const c of choices) {
    const score = Math.max(
      0,
      ...c.names.map((n) => fit(said, tokensOf(n))),
      ...(c.spoken ?? []).map((n) => fit(said, tokensOf(n), false)),
    );
    if (score <= 0) continue;
    if (score > best) {
      best = score;
      found = [c];
    } else if (score === best) found.push(c);
  }
  // One name under two questions ("Single sign-on" as a must and as a nice-to-have): the
  // question in front answers it.
  const front = found.filter((c) => c.front);
  if (found.length > 1 && front.length === 1) found = front;
  if (!found.length) return null;
  return found.length === 1 ? { pick: found[0] } : { ambiguous: found.map((c) => c.label) };
}

/**
 * A sentence that names one option among other words ("Qwen on my gaming PC"), read only when Jev
 * cannot be reached: the option whose own words (those no other option on screen has) all occur
 * in the sentence, and the rest of the sentence; null unless exactly one option fits.
 */
export function partialChoice(text, choices) {
  const said = tokensOf(unframed(text));
  if (said.length < 2) return null;
  const named = choices.map((c) => [...new Set(c.names.flatMap(tokensOf))]);
  const df = new Map();
  for (const ws of named) for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
  const hits = [];
  choices.forEach((c, i) => {
    const own = named[i].filter((w) => df.get(w) === 1 && (w.length >= 3 || /\d/.test(w)));
    if (own.length && among(own, said)) hits.push({ choice: c, own });
  });
  if (hits.length !== 1) return null;
  const { choice, own } = hits[0];
  const rest = plain(text)
    .split(' ')
    .filter((w) => w && !own.includes(w))
    .join(' ');
  return { pick: choice, rest };
}

// ---------- names said off screen: models and routes ----------

/**
 * Every model as a choice by its full names (its label and spoken form), for a model named while
 * its question is not on screen ("Qwen 3.6 35B" on the first screen): `via` is its family's
 * action when another family (or none) is chosen, as a tap goes (the family, then the model).
 * The newest generation of a family, when one model has it ("Qwen4", said "Qwen 4"), names that
 * model too (r10 S-4); an older one ("Qwen 3.6") stays a part of a name, never a guess.
 * Empty where no model is chosen (an app's route). Listed once per state.
 */
const MODELS = new WeakMap();
function modelChoices(state) {
  if (MODELS.has(state)) return MODELS.get(state);
  const family = SLOT('family');
  const model = SLOT('model');
  const c = context(state);
  let list = [];
  if (family && model && (family.relevant(c) || model.relevant(c))) {
    const families = optionsOf(family, c)
      .filter((o) => !o.disabled)
      .map((o) => String(o.value));
    // The model question lists every model whichever family opens it.
    const open =
      model.relevant(c) || !families.length
        ? c
        : context(applyTurn(state, parseAction(state, `set:${family.id}:${families[0]}`)).state);
    const options = optionsOf(model, open).filter((o) => !o.disabled);
    const generation = (o) => String(o.item?.l1 ?? '');
    const count = new Map();
    const newest = new Map();
    for (const o of options) {
      count.set(generation(o), (count.get(generation(o)) ?? 0) + 1);
      const f = o.item?.family;
      if (String(o.item?.created ?? '') > String(newest.get(f)?.item?.created ?? ''))
        newest.set(f, o);
    }
    list = options.map((o) => {
      const own = String(o.item?.family ?? '');
      const gen =
        count.get(generation(o)) === 1 && newest.get(o.item?.family) === o ? generation(o) : '';
      return {
        action: `set:${model.id}:${o.value}`,
        label: o.label,
        names: [o.label],
        spoken: [o.spoken, o.item?.spoken, gen, gen.replace(/(?<=\p{L})(?=\d)/u, ' ')].filter(
          (n) => typeof n === 'string' && n.trim(),
        ),
        via:
          families.includes(own) && String(state.values[family.id] ?? '') !== own
            ? `set:${family.id}:${own}`
            : null,
      };
    });
  }
  MODELS.set(state, list);
  return list;
}

/** The one choice whose name a short utterance says in full (one typo allowed), or null. */
function namedInFull(text, choices) {
  const said = tokensOf(unframed(text));
  let best = 1;
  let found = [];
  for (const c of choices) {
    const score = Math.max(
      0,
      ...[...c.names, ...c.spoken].map((n) => fit(said, tokensOf(n), false)),
    );
    if (score > best) {
      best = score;
      found = [c];
    } else if (score === best) found.push(c);
  }
  return found.length === 1 ? found[0] : null;
}

/** Where the words of `name` occur together in `said`, or -1. */
const runIn = (said, name) => said.findIndex((_, i) => name.every((w, k) => said[i + k] === w));

/**
 * The choice among `choices` whose name occurs whole in the words `said` (a name of two words or
 * more: "rent a GPU", "Gemma 4 31B"), the longest such name winning: { choice, name } or null when
 * none, or two choices tie.
 */
function namedWithin(said, choices) {
  let found = [];
  let best = 2;
  for (const choice of choices)
    for (const name of [...choice.names, ...choice.spoken].map(tokensOf)) {
      if (name.length < best || runIn(said, name) < 0) continue;
      if (name.length > best) found = [];
      best = name.length;
      if (!found.some((f) => f.choice === choice)) found.push({ choice, name });
    }
  return found.length === 1 ? found[0] : null;
}

/** The engine actions of a model choice in `state` (its family first, as a tap goes). */
function modelActions(choice, state) {
  if (!choice.via) return parseAction(state, choice.action);
  const first = parseAction(state, choice.via);
  return [...first, ...parseAction(applyTurn(state, first).state, choice.action)];
}

/**
 * A sentence read in part, only when Jev cannot be reached: the names this page knows in it, on
 * whatever question is in front ("rent a GPU for Gemma 4 31B" on the first screen: the rented GPU
 * and the model): a route by its name (two words or more), "at home" for your own computer, and a
 * model by its full name; else the one option on screen it names (partialChoice). Returns
 * { actions, labels, rest }, the engine actions, what was taken and the words left, or null.
 */
export function readInPart(text, state, vm) {
  const said = tokensOf(text);
  const actions = [];
  const labels = [];
  const used = new Set();
  let s = state;
  // Each name's actions in turn, on the state the ones before left; one that does not apply here
  // is left out.
  const take = (make, label, name = []) => {
    let list = null;
    try {
      list = make();
    } catch {
      return;
    }
    if (!list?.length) return;
    actions.push(...list);
    s = applyTurn(s, list).state;
    labels.push(label);
    for (const w of name) used.add(w);
  };
  const route = SLOT('route');
  if (route) {
    const routes = optionsOf(route, context(state))
      .filter((o) => !o.disabled)
      .map((o) => ({
        value: String(o.value),
        label: o.label,
        names: [o.label, o.spoken, ...words(`nav.say.${route.id}.${o.value}`)].filter(Boolean),
        spoken: [],
      }));
    const named = namedWithin(said, routes);
    const home = !named && homeOf(text) ? routes.find((r) => r.value === HOME_ROUTE) : null;
    const r = named?.choice ?? home;
    // Set directly, as "at home" is with a pick (alsoSaid): the route is what was said.
    if (r && String(state.values[route.id] ?? '') !== r.value)
      take(() => parseAction(state, `set:${route.id}:${r.value}`), r.label, named?.name);
  }
  const model = namedWithin(said, modelChoices(s));
  if (model) take(() => modelActions(model.choice, s), model.choice.label, model.name);
  else {
    // Else the one option on screen the sentence names ("Qwen on my gaming PC": Qwen models).
    const now = s === state ? vm : viewModel(s);
    const part = partialChoice(text, screenChoices(s, now));
    const left = new Set(part?.rest.split(' '));
    if (part)
      take(
        () => localActions({ type: 'pick', action: part.pick.action }, s, now),
        part.pick.label,
        said.filter((w) => !left.has(w)),
      );
  }
  // Memory said anywhere in the sentence ("a 5090 with 64 gigs of RAM, to chat"): the RAM step,
  // once what was taken asks it (S-4), as a machine said with its memory is (memoryOf).
  const mem = ramIn(text);
  const ram = SLOT('ram');
  if (mem && ram) {
    const c = context(s);
    const opt = ram.relevant(c)
      ? optionsOf(ram, c).find((o) => Number(o.value) === mem.gb && !o.disabled)
      : null;
    if (opt && String(s.values[ram.id] ?? '') !== String(opt.value))
      take(() => parseAction(s, `set:${ram.id}:${opt.value}`), opt.label, mem.words);
  }
  if (!actions.length) return null;
  return { actions, labels, rest: said.filter((w) => !used.has(w)).join(' ') };
}

/**
 * An amount of memory said inside a sentence: "64 gigs of RAM", "64 GB memory", or "with 64 gigs"
 * (nav.cue.with, nav.cue.gigabytes, nav.cue.memory): { gb, words }, its gigabytes and the words
 * that said it; null without one.
 */
function ramIn(text) {
  const any = (key) => words(key).join('|');
  const m = new RegExp(
    `(?:^|\\s)(?:(${any('nav.cue.with')})\\s+)?(\\d+)\\s*(?:${any('nav.cue.gigabytes')})(?:\\s+(?:of\\s+)?(${any('nav.cue.memory')}))?(?=\\s|$)`,
  ).exec(plain(text));
  if (!m || !(m[1] || m[3])) return null;
  return { gb: Number(m[2]), words: tokensOf(m[0]) };
}

let TERMS = null;
let termsOf = null; // the ENTRIES TERMS was made from (none until knowledge.json is in)
const QUESTION = /^(what|why|how|is|which|does|do|can)\b/i;
/** Each concept's names (its title and aliases) and its own questions as words, built once. */
function terms() {
  if (termsOf !== ENTRIES) {
    termsOf = ENTRIES;
    TERMS = ENTRIES.map((e) => ({
      id: e.id,
      names: [e.title, ...e.aliases].map(tokensOf).filter((n) => n.length),
      questions: e.aliases.filter((a) => QUESTION.test(a)).map(tokensOf),
    }));
  }
  return TERMS;
}

/** The concept these words name exactly (a title before an alias), or one typo apart; else null. */
function termOf(said) {
  if (!said.length) return null;
  const all = terms();
  return (
    (
      all.find((t) => fit(said, t.names[0]) === 3) ??
      all.find((t) => t.names.some((n) => fit(said, n) === 3)) ??
      all.find((t) => t.names.some((n) => fit(said, n) === 2))
    )?.id ?? null
  );
}

/** A term asked about: { term, cued } (cued: "what is GGUF"; not: a bare "GGUF?"), or null. */
function askedTerm(text) {
  const t = plain(text);
  if (!t) return null;
  // A concept's own question, word for word ("what does suggested mean", "why this one").
  const said = tokensOf(t);
  const own = terms().find((x) => x.questions.some((n) => fit(said, n, false) >= 2));
  if (own) return { term: own.id, cued: true };
  const cues = words('nav.cue.explain').map(plain);
  const ends = words('nav.cue.explain_end').map(plain);
  for (const cue of cues.sort((a, b) => b.length - a.length)) {
    if (!t.startsWith(`${cue} `)) continue;
    let rest = ` ${t.slice(cue.length + 1)} `;
    for (const end of ends.sort((a, b) => b.length - a.length))
      if (rest.endsWith(` ${end} `)) {
        rest = rest.slice(0, -(end.length + 1));
        break;
      }
    const term = termOf(tokensOf(rest));
    if (term) return { term, cued: true };
  }
  const term = /\?\s*$/.test(String(text)) ? termOf(tokensOf(t)) : null;
  return term ? { term, cued: false } : null;
}

/**
 * A request to explain a term ("what is GGUF", "what does KV cache mean", "explain context"):
 * the concept's id (knowledge.json), or null. A bare term counts only as a question ("GGUF?").
 */
export const explainRequest = (text) => askedTerm(text)?.term ?? null;

/** Actions a name on screen may run when said: a pick, a term, closing a step, a comparison. */
const SAYABLE = /^(?:(?:set|explain|compare|cmpc):|close$)/;

/**
 * The options on screen as { action, label, names, spoken, front }: every option of the questions
 * on screen with its label (and its spoken form, which counts only whole), including those folded
 * behind "Show all", and every item the rail draws with an action (its label, short label, card
 * title). A card's first line alone names it only when nothing else does ("A model API"); a model
 * card's first line is its family ("Qwen3.8"). `front`: an answer to the question in front.
 */
export function screenChoices(state, vm) {
  const byAction = new Map();
  const add = (action, names, spoken = [], item = null) => {
    if (typeof action !== 'string' || !SAYABLE.test(action)) return;
    const at = byAction.get(action) ?? { names: [], spoken: [], item: null };
    const put = (list, n) => typeof n === 'string' && n.trim() && !list.includes(n) && list.push(n);
    for (const n of names) put(at.names, n);
    for (const n of spoken) if (!at.names.includes(n)) put(at.spoken, n);
    at.item ??= item;
    if (at.names.length) byAction.set(action, at);
  };
  const c = context(state);
  for (const id of vm.displayed) {
    const slot = SLOT(id);
    // A step of several answers (the must-haves) is read as the rail draws it: each tap's action
    // keeps the answers already given ("set:requirements:sso,scim"), found by the walk below.
    if (slot?.kind !== 'choice' || slot.multi) continue;
    // A model's spoken form ("Qwen 4 35B", catalog `spoken`) names it too, and a family its
    // example ("the new Qwen model", catalog `example`); screens show its name.
    for (const o of optionsOf(slot, c))
      if (!o.disabled)
        add(
          `set:${id}:${o.value}`,
          [o.label],
          [o.spoken, o.item?.spoken, o.item?.example],
          o.item ?? null,
        );
  }
  const walk = (x) => {
    if (Array.isArray(x)) for (const y of x) walk(y);
    else if (x && typeof x === 'object') {
      if (x.action && !x.disabled) {
        // An option already named by its step: the card's lines add nothing (a model card's first
        // line is its family, "Qwen3.8"; a route card's second line describes it).
        const named = byAction.has(x.action);
        const card = named ? [] : [x.l1, x.l2 && `${x.l1} ${x.l2}`];
        add(x.action, [x.label, x.short, x.title, ...card]);
        if (byAction.has(x.action)) byAction.get(x.action).drawn = true;
      }
      for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v);
    }
  };
  walk(vm.sections);
  // The page's own examples name the option they stand for (nav.say.*).
  for (const s of says()) {
    const action = sayAction(s, c);
    if (byAction.has(action)) add(action, [], s.names);
  }
  const now = vm.displayed[0];
  return [...byAction].map(([action, { names, spoken, item, drawn = false }]) => ({
    action,
    label: names[0],
    names,
    spoken,
    item,
    // Drawn in the rail (not only behind "Show all"): the Qwen models once Qwen is picked.
    drawn,
    front: Boolean(now) && action.startsWith(`set:${now}:`),
  }));
}

// Words too common to make an option near ("for" of "For a team", "with", "want").
const NEAR_STOP =
  /^(?:for|the|and|with|you|your|our|its|any|all|but|not|can|has|have|want|need|like|some|something)$/;

/**
 * The options on screen nearest to words this page could not read, for the band to offer as taps
 * (r10 S-4): those sharing a word with them (one typo allowed; a word most options share, such as
 * "models", says nothing), the most shared first, else the question in front's first options. At
 * most `max`, as { action, label }.
 */
export function nearestChoices(text, choices, max = 3) {
  const picks = choices.filter((c) => c.action.startsWith('set:'));
  const named = picks.map((c) => [...new Set([...c.names, ...c.spoken].flatMap(tokensOf))]);
  const df = new Map();
  for (const ws of named) for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
  const said = tokensOf(unframed(text)).filter(
    (w) => (w.length >= 3 && !NEAR_STOP.test(w)) || /\d/.test(w),
  );
  const near = picks
    .map((c, i) => ({
      c,
      i,
      n: said.filter((w) => named[i].some((x) => df.get(x) * 3 <= picks.length && sameWord(w, x)))
        .length,
    }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.c);
  return (near.length ? near : picks.filter((c) => c.front))
    .slice(0, max)
    .map(({ action, label }) => ({ action, label }));
}

// ---------- speech that is not read: noise, or asked again ----------

// Words too common to say what a sentence is about ("what" of a step's "what I use").
const TOPIC_STOP =
  /^(?:what|which|who|whom|whose|where|when|why|how|this|that|these|those|they|them|then|than|use|used|using|kind|type|one|ones|way|ways|much|many|more|less|did|does|done|just|only|from|into|about|there|here|will|would|should|could|it's|i'm|you're|we're|yes|yeah|yep|another|other|others|different|same|some|something|anything|nothing|get|got|have|has|had|having|need|needs|help|nice|normal|regular|number|once|out|pick|show|spare|state|units|window|without|write|kept|repeated|fits|size|count|file|input|length|link|bigger|free)$/;
let TOPIC = null;
/** The page's subject in words: nav.topic, every step's names and every option example. */
function topicWords() {
  if (TOPIC) return TOPIC;
  const out = new Set(words('nav.topic'));
  const keys = Object.keys(book).filter(
    (k) => k.startsWith('step.words.') || k.startsWith('step.name.') || k.startsWith('nav.say.'),
  );
  for (const k of keys) for (const w of words(k).flatMap(tokensOf)) out.add(w);
  return (TOPIC = new Set([...out].filter((w) => !TOPIC_STOP.test(w) && !NEAR_STOP.test(w))));
}

/**
 * Whether speech is on topic (the rule for what may go unanswered): it has a word of the page's
 * subject (nav.topic: AI, models, computers, phones, apps, prices …), of a step's name, of the
 * page's examples, or of an option on screen (three letters or more, or with a digit). Speech
 * with none is noise (side talk, filler, a remark to someone in the room) and may get no reply;
 * speech on topic always gets one: what it decides, else retryReply.
 */
export function onTopic(text, state, vm) {
  const said = tokensOf(text).filter(
    (w) => (w.length >= 3 || /\d/.test(w)) && !TOPIC_STOP.test(w) && !NEAR_STOP.test(w),
  );
  if (!said.length) return false;
  const topic = topicWords();
  if (said.some((w) => topic.has(w))) return true;
  const shown = new Set(
    screenChoices(state, vm).flatMap((c) => [...c.names, ...c.spoken].flatMap(tokensOf)),
  );
  return said.some((w) => (/\d/.test(w) ? shown.has(w) : [...shown].some((x) => sameWord(w, x))));
}

/**
 * The reply to speech on topic that nothing read: brief, the question in front again and up to
 * three of its options to tap, nearest the words first (nearestChoices). { text, choices }.
 */
export function retryReply(text, state, vm) {
  const slot = vm.displayed[0] ?? frontier(context(state))[0]?.id ?? null;
  const ask = slot ? questionOf(state, slot).text : '';
  return {
    text: [phrases.say('reply.miss'), ask].filter(Boolean).join(' '),
    choices: nearestChoices(text, screenChoices(state, vm)),
  };
}

// Words that rank the options a name fits ("the newest one", "the big OpenAI model", "the
// smallest one"): the newest release, the most or the fewest parameters (catalog `created`,
// `paramsB`).
const RANKS = {
  newest: (item) => Date.parse(item?.created ?? '') || 0,
  largest: (item) => item?.paramsB ?? 0,
  smallest: (item) => (item?.paramsB ? 1 / item.paramsB : 0),
};
/** The rank a short utterance asks for ("the newest one": 'newest'), or null. */
function rankOf(text) {
  const t = ` ${plain(text)} `;
  return (
    Object.keys(RANKS).find((r) => words(`nav.cue.${r}`).some((w) => t.includes(` ${w} `))) ?? null
  );
}
/** The first of `list` (choices with their items) by `rank`, among those drawn if any, or null. */
const topOf = (list, rank) => {
  const ranked = list.filter((c) => RANKS[rank](c.item) > 0);
  const pool = ranked.some((c) => c.drawn) ? ranked.filter((c) => c.drawn) : ranked;
  return pool.sort((a, b) => RANKS[rank](b.item) - RANKS[rank](a.item))[0] ?? null;
};

/** Whether a short utterance says where it runs: at home, on my computer (nav.cue.home). */
const homeOf = (text) => words('nav.cue.home').some((w) => ` ${plain(text)} `.includes(` ${w} `));

/**
 * A machine said with its memory ("an RTX 4090 with 64 gigabytes of memory"): { rest, gb }, the
 * machine's words and the gigabytes; null without such an ending.
 */
function memoryOf(text) {
  const any = (key) => words(key).join('|');
  const m = new RegExp(
    `^(.*\\S)\\s+(?:${any('nav.cue.with')})\\s+(\\d+)\\s*(?:${any('nav.cue.gigabytes')})(?:\\s+(?:of\\s+)?(?:${any('nav.cue.memory')}))?$`,
  ).exec(plain(text));
  return m ? { rest: m[1], gb: Number(m[2]) } : null;
}

const USAGE_CUE = 'nav.cue.usage.';
/**
 * How a machine is used, said at the end of its sentence ("…, to chat with it in an app": the chat
 * app; "… from my code", "… with an API": the API; phrasebook `nav.cue.usage.<value>`): { rest,
 * usage }, the words before it and the usage step's value; null without such an ending.
 */
function usageOf(text) {
  const t = plain(text);
  let found = null;
  for (const key of Object.keys(book).filter((k) => k.startsWith(USAGE_CUE)))
    for (const w of words(key))
      if (t.endsWith(` ${w}`) && (!found || w.length > found.length))
        found = {
          rest: t.slice(0, -(w.length + 1)).trim(),
          usage: key.slice(USAGE_CUE.length),
          length: w.length,
        };
  return found?.rest ? { rest: found.rest, usage: found.usage } : null;
}

/**
 * A question for a step by its name ("Well, what model?", "which computer should I get?"): the
 * step to bring in front, as "change the model" does, or null. The step named must apply now; a
 * step that does not apply yet is asked through the one it belongs to (the model through its
 * family, before any family is chosen).
 */
function whichStep(text, state) {
  const t = ` ${strip(bare(text), ['nav.cue.lead'])} `;
  const cues = words('nav.cue.which').sort((a, b) => b.length - a.length);
  const ends = words('nav.cue.which_end').sort((a, b) => b.length - a.length);
  const cue = cues.find((w) => t.startsWith(` ${w} `));
  if (!cue) return null;
  let rest = t.slice(cue.length + 2).trim();
  for (const end of ends)
    if (rest.endsWith(` ${end}`)) {
      rest = rest.slice(0, -(end.length + 1)).trim();
      break;
    }
  if (!rest) return null;
  const c = context(state);
  const named = SLOTS.filter((s) => namesOf(s.id).includes(rest));
  const open = (s) => s.relevant(c) && optionsOf(s, c).length > 0;
  const slot =
    named.find(open) ??
    named.map((s) => s.belongsTo && SLOT(s.belongsTo.slot)).find((s) => s && open(s));
  return slot ? { type: 'revisit', slot: slot.id } : null;
}

/** The page's own example (nav.say.*) said word for word: { slot, action } or null. */
function sayOf(text) {
  const said = tokensOf(unframed(text));
  if (!said.length) return null;
  return says().find((s) => s.names.some((n) => fit(said, tokensOf(n), false) >= 2)) ?? null;
}

/** A bare yes (true) or no (false) (nav.cue.yes, nav.cue.no), else null. */
function answerOf(text) {
  const t = bare(text);
  if (!t) return null;
  if (words('nav.cue.yes').some((w) => bare(w) === t)) return true;
  if (words('nav.cue.no').some((w) => bare(w) === t)) return false;
  return null;
}

/**
 * The offers a reply can make (phrasebook `offer.<verb>.<slot>[.<value>][.<variant>]`, said
 * word for word): what a yes does. `set.route.rented_gpu`: that answer; `focus.model`: that
 * question again; `first`: the first option of the question in front (the one the reply named).
 */
let OFFERS = null;
export const offers = () =>
  (OFFERS ??= Object.keys(book)
    .filter((k) => k.startsWith('offer.'))
    .map((key) => {
      const [verb, slot, value] = key.split('.').slice(1);
      const action =
        verb === 'set' ? `set:${slot}:${value}` : verb === 'focus' ? `focus:${slot}` : verb;
      return { key, said: plain(phrases.say(key)), action };
    }));

/**
 * The offer `reply` makes (an offer.* phrase in it) as { action, label }, with `first` the first
 * option in front among `choices` (screenChoices); null when it makes none.
 */
export function offerIn(reply, choices = []) {
  const t = ` ${plain(reply)} `;
  const offer = offers().find((o) => t.includes(` ${o.said} `));
  if (!offer) return null;
  if (offer.action !== 'first') return { action: offer.action, label: phrases.say(offer.key) };
  const first = choices.find((c) => c.front);
  return first ? { action: first.action, label: first.label } : null;
}

/** A "Did you mean …?" of one option (state.pending) as the offer its yes takes, or null. */
const pendingOffer = (pending) =>
  pending?.values?.length === 1
    ? {
        action: `set:${pending.slot}:${pending.values[0]}`,
        label: String(pending.values[0]),
        ...(pending.heard ? { learn: pending.heard } : {}),
      }
    : null;

/**
 * Everything this page reads from a short utterance without Jev, or null (Jev reads it): a
 * navigation or history command (navCommand), a term to explain, one option on screen, a model
 * named in full on any question (with `state`: "Qwen 3.6 35B" on the first screen picks its family,
 * then, `then`, the model), or one of the page's own examples whose step is not on screen ("help
 * me write emails" on the first screen). A pick may carry what else the words say, for
 * localActions: `rank`, the option of the step it opens ("the new Qwen model": the newest Qwen
 * model); `home`, run on your own computer
 * ("… at home"); `gb`, the memory of the machine picked ("… with 64 gigabytes"); `usage`, how the
 * machine picked is used ("…, to chat with it in an app"). A yes or no answers what `lastReply`
 * (the last reply's words, on screen and said) offered (offerIn), else a "Did you mean …?" of
 * one option (`pending`, the state's): { type: 'offer', action } or { type: 'decline' }. `cue`:
 * what the last line said offered (navCommand).
 * @returns {ReturnType<typeof navCommand> | {type:'explain', term:string} |
 *   {type:'pick', action:string, label:string, then?:string, rank?:string, home?:boolean,
 *   gb?:number, usage?:string} | {type:'say', slot:string, value:string} |
 *   {type:'offer', action:string, label:string, learn?:string} | {type:'decline'} | null}
 */
export function readLocally(
  text,
  { steps = [], choices = [], lastReply = '', pending = null, state = null, cue = null } = {},
) {
  // "Done", "that's all", "next" on a step that takes several answers, while it is the question on
  // screen (picks made, the next step is already the frontier): its Next, as the voice says to
  // finish (speech.js; with none taken the step is skipped, engine.js close), never a miss (S-3).
  if (state && isDone(text)) {
    const now = state.focus ?? viewModel(state).displayed[0] ?? frontier(context(state))[0]?.id;
    if (SLOT(now)?.multi) return { type: 'pick', action: 'close', label: phrases.say('ui.close') };
  }
  const nav = navCommand(text, steps, { cue });
  if (nav) return nav;
  // "What is GGUF" explains; a bare "GGUF?" explains unless an option on screen has that name.
  const asked = askedTerm(text);
  if (asked?.cued) return { type: 'explain', term: asked.term };
  // "Well, what model?": that step's question, never a change of the detail level.
  const which = state ? whichStep(text, state) : null;
  if (which) return which;
  const memory = memoryOf(text);
  const rank = rankOf(text);
  const extra = { ...(rank && { rank }), ...(homeOf(text) && { home: true }) };
  const m = matchChoice(memory?.rest ?? text, choices);
  if (m?.pick)
    return {
      type: 'pick',
      action: m.pick.action,
      label: m.pick.label,
      ...extra,
      ...(memory && { gb: memory.gb }),
    };
  // A model named in full while its question is not on screen: read on any question.
  const model = !m && state ? namedInFull(memory?.rest ?? text, modelChoices(state)) : null;
  if (model)
    return {
      type: 'pick',
      action: model.via ?? model.action,
      ...(model.via && { then: model.action }),
      label: model.label,
      ...extra,
      ...(memory && { gb: memory.gb }),
    };
  // "Yes" or "no" to the offer the last reply made: an option named "yes" or "no" was read above.
  const yes = answerOf(text);
  if (yes != null) {
    const offer = offerIn(lastReply, choices) ?? pendingOffer(pending);
    if (offer) return yes ? { type: 'offer', ...offer } : { type: 'decline' };
  }
  // A machine with its memory and how it is used ("an RTX 4090 with 64 GB, from my code"): the
  // usage step follows the memory, so without one the sentence goes to Jev. Read only when the
  // whole sentence names no option ("API from my code" is the usage step's own option).
  const used = usageOf(text);
  const mem = used && memoryOf(used.rest);
  const u = mem && matchChoice(mem.rest, choices);
  if (u?.pick?.action.startsWith(`set:${MACHINE}:`))
    return {
      type: 'pick',
      action: u.pick.action,
      label: u.pick.label,
      ...extra,
      gb: mem.gb,
      usage: used.usage,
    };
  if (asked) return { type: 'explain', term: asked.term };
  const say = !m && sayOf(text);
  if (say) return { type: 'say', slot: say.slot, value: say.value };
  // "The newest one", "the new Qwen 4": the first by that rank of the options the other words
  // name (all of the question's own options when they name none).
  if (rank) {
    const said = tokensOf(
      strip(unframed(text), [`nav.cue.${rank}`, 'nav.cue.one', 'nav.cue.home']),
    );
    const named = choices.filter((c) =>
      said.length
        ? [...c.names, ...c.spoken].some((n) => among(said, tokensOf(n)))
        : c.front && c.item,
    );
    const top = topOf(named, rank);
    if (top) return { type: 'pick', action: top.action, label: top.label, ...extra };
  }
  return null;
}

/** The step bar's slots in order: the decisions so far, then the question on screen. */
export const stepsOf = (vm) => {
  const ids = vm.left.map((p) => p.key);
  const now = vm.displayed[0];
  return now && !ids.includes(now) ? [...ids, now] : ids;
};

/** The items the rail draws with an action (vm.sections), in screen order. */
function shownItems(vm) {
  const out = [];
  const walk = (x) => {
    if (Array.isArray(x)) for (const y of x) walk(y);
    else if (x && typeof x === 'object') {
      if (typeof x.action === 'string' && !x.disabled) out.push(x);
      for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v);
    }
  };
  walk(vm.sections);
  return out;
}

/**
 * One short thing to say on the screen in front that this page reads itself (readLocally), for
 * the typing field's placeholder: an option of the question asked as the rail shows it, never
 * one already picked (the suggested one, else the second, then the rest of the first few) by its example ("the big
 * OpenAI model") or a name; with no question (the plan), going back to the latest step picked
 * ("change the ram"), skipping the steps in `skip` (those simple mode decides itself). `fits`: the
 * field's own test that the words show whole in it (a phone's field is narrow). `shown`: the
 * options on screen (the rail's shownActions), when known: a list's other price band or kind
 * tab and its other pages are not offered. { text, action } (action: the option it names, null
 * for a step to go back to), or null when nothing short reads back to it.
 */
export function sayExample(
  state,
  vm,
  { skip = [], max = 24, fits = () => true, shown = null } = {},
) {
  const steps = stepsOf(vm);
  const choices = screenChoices(state, vm);
  const reads = (text) =>
    text && text.length <= max && fits(text) && readLocally(text, { steps, choices });
  const now = vm.displayed[0];
  if (now) {
    const slot = SLOT(now);
    if (slot?.kind !== 'choice') return null;
    const c = context(state);
    const example = new Map(
      optionsOf(slot, c).map((o) => [`set:${now}:${o.value}`, o.item?.example]),
    );
    // Picked options (highlighted: a must-have already on, the answer being changed) are not
    // suggested again, nor options off screen (when the screen shows any of the question's), nor
    // one this screen would refuse (engine.js accepts, S-2).
    const seen = [...(shown ?? [])].some((a) => a.startsWith(`set:${now}:`)) ? shown : null;
    const of = (list) =>
      list.filter(
        (x) =>
          String(x.action ?? '').startsWith(`set:${now}:`) &&
          !x.hl &&
          (!seen || seen.has(x.action)) &&
          accepts(state, x.action),
      );
    // A shortlist's cards are drawn from the context (rail.js), not the view model's sections.
    const drawn = of(shownItems(vm));
    const listed = drawn.length ? drawn : of(c.shortlist ?? []);
    const order = new Set([
      listed.find((x) => /suggest/i.test(x.tag ?? '')),
      listed[1],
      ...listed.slice(0, 6),
    ]);
    for (const x of order) {
      if (!x) continue;
      // Its example, then each part of a name ("RTX 5090" of "Desktop · RTX 5090"), then names.
      const names = choices.find((ch) => ch.action === x.action)?.names ?? [];
      const parts = names.flatMap((n) => (n.includes(' · ') ? n.split(' · ') : []));
      for (const name of [example.get(x.action), ...parts, ...names])
        if (reads(name)?.action === x.action) return { text: name, action: x.action };
    }
    return null;
  }
  // Going back to a step, by the step bar's name for it ("change the RAM", "change the use").
  for (const { key } of [...vm.left].reverse()) {
    if (skip.includes(key) || !phrases.has(`step.name.${key}`)) continue;
    const shown = phrases
      .say(`step.name.${key}`)
      .replace(/^\p{Lu}(?=\p{Ll})/u, (x) => x.toLowerCase());
    const name = phrases.say('nav.example.revisit', { name: shown });
    const read = reads(name);
    if (read?.type === 'revisit' && read.slot === key) return { text: name, action: null };
  }
  return null;
}

// The route "at home" and "on my computer" name (nav.cue.home).
const HOME_ROUTE = 'own_device';
// The step whose pick a memory or a usage may follow (memoryOf, usageOf).
const MACHINE = 'hw';
/**
 * What else a pick's words decide (readLocally): the route "at home" names while none is chosen,
 * the newest or largest option of the step the pick opens, the memory of the machine picked and
 * how it is used.
 */
function alsoSaid({ rank, home, gb, usage }, state, actions) {
  const out = [];
  const route = SLOT('route');
  if (
    home &&
    route &&
    state.values.route == null &&
    !actions.some((a) => a.slot === route.id) &&
    optionsOf(route, context(state)).some((o) => o.value === HOME_ROUTE && !o.disabled)
  )
    out.push({ type: 'set', slot: route.id, value: HOME_ROUTE });
  if (!rank && gb == null && usage == null) return out;
  const after = applyTurn(state, [...actions, ...out]).state;
  if (rank) {
    const front = screenChoices(after, viewModel(after)).filter((c) => c.front && c.item);
    const top = topOf(front, rank);
    if (top) out.push(...parseAction(after, top.action));
  }
  const ram = SLOT('ram');
  const c = context(after);
  if (
    gb != null &&
    ram?.relevant(c) &&
    optionsOf(ram, c).some((o) => Number(o.value) === gb && !o.disabled)
  )
    out.push(...parseAction(after, `set:${ram.id}:${gb}`));
  const use = SLOT('usage');
  if (usage != null && use) {
    // Asked once the memory is set: the usage step applies to a machine with its memory.
    const set = applyTurn(state, [...actions, ...out]).state;
    const cs = context(set);
    if (use.relevant(cs) && optionsOf(use, cs).some((o) => o.value === usage && !o.disabled))
      out.push(...parseAction(set, `set:${use.id}:${usage}`));
  }
  return out;
}

/**
 * The engine actions of a local reading (readLocally) in `state` with view `vm`, as the page and
 * the replay eval apply them; null for what only the page's own controls do (Undo, Redo, a page
 * of options, the mode, Run it, a no to an offer) or a "back" with nothing before it, and for a
 * comparison with fewer than two options in front.
 */
export function localActions(local, state, vm) {
  if (local.type === 'pick') {
    if (/^(compare|cmpc):/.test(local.action)) return null;
    const first = parseAction(state, local.action);
    const actions = local.then
      ? [...first, ...parseAction(applyTurn(state, first).state, local.then)]
      : first;
    return [...actions, ...alsoSaid(local, state, actions)];
  }
  if (local.type === 'say') return sayActions(local, state, vm);
  if (local.type === 'explain') return [{ type: 'explain', term: local.term }];
  if (local.type === 'reset') return parseAction(state, 'reset');
  if (local.type === 'flag' || local.type === 'voice') return [{ ...local }];
  // A yes to an offer: what it offered (a confirmed mishearing goes to the dictionary form).
  if (local.type === 'offer')
    return parseAction(state, local.action).map((a) =>
      local.learn && a.type === 'set' ? { ...a, learn: local.learn } : a,
    );
  if (local.type === 'compare') return compareActions(state, vm);
  if (local.type === 'back' || local.type === 'revisit') {
    const slot =
      local.type === 'back'
        ? previousStep(
            vm.left.map((p) => p.key),
            vm.displayed[0],
          )
        : local.slot;
    return slot ? parseAction(state, `focus:${slot}`) : null;
  }
  return null;
}

/**
 * "Compare them": the options of the question in front side by side, as the reader's comparison
 * of that step does (engine `compare`): a shortlist's first cards, else its first options drawn.
 */
function compareActions(state, vm) {
  const now = vm.displayed[0];
  if (!now) return null;
  const own = (a) => typeof a === 'string' && a.startsWith(`set:${now}:`);
  const listed = (context(state).shortlist ?? []).map((x) => x.action).filter(own);
  const drawn = screenChoices(state, vm)
    .filter((c) => c.front && c.drawn)
    .map((c) => c.action);
  const picks = (listed.length ? listed : drawn).slice(0, BUDGET.maxCompared);
  if (picks.length < 2) return null;
  return [{ type: 'compare', slot: now, values: picks.map((a) => a.slice(`set:${now}:`.length)) }];
}

/**
 * An example said for a step that is not on screen: its answer where the step applies now (a
 * route said again), else through the entry on screen that opens the step ("Not sure? Help me
 * choose" opens what you want help with), the first in screen order, else the answer itself when
 * it makes its step apply ("show me apps" while the advice asks for the device: the app route);
 * null when none does (the fastest build before there is a machine).
 */
function sayActions(said, state, vm) {
  const { slot } = said;
  const c = context(state);
  if (SLOT(slot)?.relevant(c)) return parseAction(state, sayAction(said, c));
  const own = new Set(vm.displayed);
  for (const { action: entry } of screenChoices(state, vm)) {
    if (!entry.startsWith('set:') || own.has(entry.split(':')[1])) continue;
    const first = parseAction(state, entry);
    const opened = applyTurn(state, first).state;
    if (frontier(context(opened))[0]?.id === slot)
      return [...first, ...parseAction(opened, sayAction(said, context(opened)))];
  }
  const direct = parseAction(state, sayAction(said, c));
  return SLOT(slot)?.relevant(context(applyTurn(state, direct).state)) ? direct : null;
}
