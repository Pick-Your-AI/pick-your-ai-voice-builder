// What the voice says. The screen shows the whole reply; listening takes longer than reading, so
// the voice says a short, natural part of it (voiceOf, over the reply's parts from engine.js
// narrate): the next question, at most one key fact with at most one number, and a quick
// acknowledgement when there is room, never more than MAX_SENTENCES, MAX_WORDS and MAX_CHARS
// (capSpoken holds any line to them; the band shows at most MAX_BAND_SENTENCES and
// MAX_BAND_CHARS, bandOf). Codes, flags, file names, links, quotes and parentheticals are never said, numbers are
// said round in the audio only ("about 34 gigabytes"; the band shows the plan's 34.3, D-10), and
// tips and caveats stay on screen, with a short cue the first time ("Ask me for the tip."), never
// sending the listener to the screen.
// The rest waits for "tell me more" (chunksOf), in short pieces. Phrasebook "voice.*" words the
// parts for the ear (template.js voiced).
import { phrases } from './domain.js';
import { NUMBER, namedNumber } from './units.js';

/** The most sentences said in a turn, the question and a cue included. */
export const MAX_SENTENCES = 2;
/** The most words said in a turn (as wordCount counts them), the question included. */
export const MAX_WORDS = 20;
/** The most characters said in a turn (as charCount counts them), the question included. */
export const MAX_CHARS = 120;
/** The most sentences the voice band shows of a reply before "Read more". */
export const MAX_BAND_SENTENCES = 2;
/** The most characters the voice band shows of a reply before "Read more". */
export const MAX_BAND_CHARS = 200;
/**
 * The most items a reply lists: a longer list names that many and how many more are on screen
 * (template.js `replying`; aloud "or something else").
 */
export const MAX_LIST_ITEMS = 3;
/** The most numbers the finished plan's result line says (its speed, its price, a total). */
export const MAX_RESULT_NUMBERS = 3;
/**
 * The most numbers an acknowledgement says: the answer it confirms, a name with its numbers
 * included ("a Ryzen AI Max+ PRO 495 mini PC with 192 GB"), so a pick is never left unconfirmed.
 */
export const MAX_ACK_NUMBERS = 2;

/** The words a listener hears in `text` (as phrases.speakable says it: "llama C P P" is three more). */
export const wordCount = (text) =>
  (phrases.speakable(String(text ?? '')).match(/[\p{L}\p{N}$]\S*/gu) ?? []).length;

/** The characters of `text` as the band shows it or as the voice says it (phrases.speakable), the more. */
export const charCount = (text) =>
  Math.max(String(text ?? '').trim().length, phrases.speakable(String(text ?? '')).trim().length);

/** `text` as sentences: one ends at . ! or ? before the next one's first word ("incl." does not). */
export const sentencesOf = (text) =>
  String(text ?? '')
    .split(
      /(?<!\b(?:[Ii]ncl|[Aa]pprox|[Ee]st|vs|etc|e\.g|i\.e)\.)(?<=[.!?…])\s+(?=[\p{Lu}\p{N}$"“'‘(])/u,
    )
    .map((s) => s.trim())
    .filter(Boolean);

/** How a spoken line breaks the caps (MAX_SENTENCES, MAX_WORDS, MAX_CHARS); empty when it keeps them. */
export function capFaults(line) {
  const faults = [];
  const sentences = sentencesOf(line).length;
  const words = wordCount(line);
  const chars = charCount(line);
  if (sentences > MAX_SENTENCES) faults.push(`${sentences} sentences`);
  if (words > MAX_WORDS) faults.push(`${words} words`);
  if (chars > MAX_CHARS) faults.push(`${chars} characters`);
  return faults;
}
const withinCaps = (line) => capFaults(line).length === 0;

/** `text` cut at a clause, else between words, to what `ok` accepts, ending with `end`; or ''. */
function cutTo(text, ok, end) {
  const t = String(text ?? '')
    .trim()
    .replace(/[.!?…]+$/, '');
  const at = [...t.matchAll(/[,;:—]\s+|\s+/g)].map((m) => m.index).reverse();
  for (const i of at) {
    const s = `${t.slice(0, i).replace(/[,;:—\s]+$/, '')}${end}`;
    if (ok(s)) return s;
  }
  return '';
}

// An acknowledgement or a filler said before what matters ("Okay: …", "Got it, …", "Sure, …").
const ACK =
  /^(?:okay|ok|got it|sure|thanks|thank you|hey there|hi|hello|alright|right|great|noted)\b/i;
/**
 * `line` held to the caps, at the one place every line passes before it is said (app.js speak):
 * a line within them is said as it is; else the question (its last asking sentence) stays, then
 * as many of the other sentences as fit, facts before a cue ("Ask me for more.") and an
 * acknowledgement; a sentence too long even alone is cut at a clause.
 */
export function capSpoken(line) {
  const text = String(line ?? '').trim();
  if (withinCaps(text)) return text;
  const all = sentencesOf(text);
  const q = all.findLastIndex((s) => s.endsWith('?'));
  const cues = new Set(['more', 'tip'].map((k) => phrases.say(`voice.cue.${k}`)));
  const rank = (s) => (cues.has(s) ? 2 : ACK.test(s) ? 1 : 0);
  const rest = all
    .map((s, i) => ({ s, i }))
    .filter(({ i }) => i !== q)
    .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i);
  const kept = new Set(q >= 0 ? [q] : []);
  const said = (keep) => all.filter((_, i) => keep.has(i)).join(' ');
  for (const { i } of rest) {
    const next = new Set([...kept, i]);
    if (withinCaps(said(next))) kept.add(i);
  }
  const out = said(kept);
  if (out && withinCaps(out)) return out;
  const one = q >= 0 ? all[q] : (rest[0]?.s ?? text);
  return cutTo(one, withinCaps, one.endsWith('?') ? '?' : '.') || one;
}

/**
 * What the voice band shows of a reply before "Read more": `lead` (the line the voice says of it)
 * if given, else the reply's first sentences within `budget` characters (a phone's narrower
 * band); at most MAX_BAND_SENTENCES sentences and MAX_BAND_CHARS characters either way, a first
 * sentence longer than that cut with "…".
 */
export function bandOf(text, lead = '', budget = MAX_BAND_CHARS) {
  const most = lead ? MAX_BAND_CHARS : Math.min(budget, MAX_BAND_CHARS);
  let shown = '';
  for (const s of sentencesOf(String(lead || text || '').trim()).slice(0, MAX_BAND_SENTENCES)) {
    const next = shown ? `${shown} ${s}` : s;
    if (shown && next.length > most) break;
    shown = next;
  }
  return shown.length > most ? cutTo(shown, (s) => s.length <= most, '…') : shown;
}

// A tail that stands for the rest of a list ("4 more on screen", "or something else").
const LIST_TAIL =
  /^(?:\d+ more(?: on screen)?|more|others|so on|the like|something else|another(?: on screen)?)$/i;
// Words that make a piece a clause of its own rather than an item of a list.
const CLAUSAL =
  /\b(?:is|are|was|were|be|been|has|have|had|do|does|did|can|could|will|would|should|may|might|must|since|because|which|while|so|if|when|that's|it's)\b/i;
/**
 * `pieces` (split at commas) as a list, the last two joined by and/or, each item at most `words`
 * words; or null. `semi`: split at semicolons (items that hold commas), the last after "; and".
 */
function listOf(pieces, semi = false) {
  const words = semi ? 8 : 6;
  const tail = (semi ? /^()(?:and|or)\s+(.+)$/ : /^(?:(.*)\s+)?(?:and|or)\s+(.+)$/).exec(
    pieces.at(-1),
  );
  if (!tail) return null;
  const items = [...pieces.slice(0, -1), ...(tail[1] ? [tail[1]] : []), tail[2]];
  if (items.length > 2 && CLAUSAL.test(items[0])) items.shift();
  const short = (s) => s.split(/\s+/).length <= words && !CLAUSAL.test(s);
  if (items.length < 2 || !items.slice(1).every(short)) return null;
  return { items, count: items.filter((s) => !LIST_TAIL.test(s.trim())).length };
}
/**
 * The lists in `text` (parentheticals left out): in each clause, items set apart by commas (or
 * by semicolons, when they hold commas) that end with "and" or "or" before the last ("a phone, a
 * Windows laptop, a Mac, or a gaming PC"), each a few words; a piece before them that is a clause
 * ("Which version should it be, for …") is the lead-in. Each as { items, count }, `count` without
 * a tail that stands for the rest ("3 more on screen").
 */
export function listsIn(text) {
  let t = String(text ?? '');
  for (let was = ''; was !== t;) {
    was = t;
    t = t.replace(/\s*[([][^()[\]]*[)\]]/g, '');
  }
  const out = [];
  for (const m of t.matchAll(/[^:—?!]+?(?=[:—?!]|\.(?:\s|$)|$)/g)) {
    const semis = m[0].trim().split(/;\s+/);
    const lists = [
      semis.length > 1 ? listOf(semis, true) : null,
      ...semis.map((p) => listOf(p.split(/,\s+/))),
    ];
    out.push(...lists.filter(Boolean));
  }
  return out;
}

// What is never said: flags and paths (-ctk, --port, /v1), snake_case and key=value, code,
// a path or unit pair (models/qwen), a link, a file name, a version string, brackets and quotes.
const CODE = [
  /(?:^|\s)[-/=~\\]+[\p{L}\p{N}.]/u,
  /[_=`\\|]/,
  /\p{L}\/[\p{L}\p{N}]|\p{N}\/\p{L}/u,
  /https?:|www\.|\b[\w-]+\.(?:com|org|net|io|ai|dev|app|co)\b/i,
  /\b[\w-]+\.(?:gguf|safetensors|jsonl?|ya?ml|toml|py|sh|ps1|bat|exe|bin|md|txt|m?js|ts|cpp|cfg|conf|ini|env|zip|gz)\b/i,
  /\bv?\d+\.\d+\.\d+\b|\bv\d+(?:\.\d+)?\b/,
  /[()[\]{}<>≈÷±√∑≤≥^*+]/,
  /["“”„«»]|(?:^|\s)['‘’]|['‘’](?=[\s.,;:!?]|$)/u,
];
/** The first piece of code the voice would say in `text` (a flag, a file name, a quote …), or null. */
export function codeIn(text) {
  const heard = phrases.speakable(String(text ?? ''));
  for (const re of CODE) {
    const m = re.exec(heard);
    if (m) return m[0].trim();
  }
  return null;
}

// What is never said either, because a listener can't follow it: the file formats and number
// formats of a model's versions (GGUF, NVFP4, safetensors, an MLX or LiteRT version …). The voice
// says "a 4-bit version", "a smaller version"; the screen keeps the names. Engines and apps are
// said by name, as people say them ("Ollama", "LM Studio", "MLX", "llama C P P", "V L L M"),
// never as made-up words ("Vee El El Em").
const JARGON = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'GGUF|G G U F|NVFP4|N V F P 4|MXFP4|FP4|FP8|F P 8|FP16|BF16|F16|INT4|INT8|AWQ|GPTQ|EXL[23]',
    'safetensors|safe tensors|LiteRT(?:-LM)?|K-quants?|I-quants?|imatrix',
    '(?:MLX|M L X) (?:versions?|formats?|files?|models?)|Vee El El Em',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'iu',
);
/**
 * The first format name the voice would say in `text`, or null; a name in `about` (the words of
 * what the listener asked to have explained) is the subject, and is said.
 */
export function jargonIn(text, about = '') {
  const asked = phrases.speakable(String(about)).toLowerCase();
  const re = new RegExp(JARGON.source, 'giu');
  for (const m of phrases.speakable(String(text ?? '')).matchAll(re))
    if (!asked.includes(m[0].toLowerCase())) return m[0];
  return null;
}
/** How many quantities the voice says in `text` ("RTX 5090" is a name; "256K" is a number). */
export const numbersIn = (text) =>
  [...phrases.speakable(String(text ?? '')).matchAll(NUMBER)].filter(
    (m) => !namedNumber(m.input, m.index, m[0]),
  ).length;

/**
 * `text` as the voice says it, sentence by sentence, in screen words with the screen's figures
 * (phrases.speakable turns them into the voice's: units and names in words, numbers round):
 * without parentheticals, and without any sentence that holds code or a quote.
 */
export function spokenSentences(text) {
  let t = String(text ?? '');
  for (let was = ''; was !== t;) {
    was = t;
    t = t.replace(/\s*[([][^()[\]]*[)\]]/g, '');
  }
  return sentencesOf(t).filter((s) => !codeIn(s));
}

const stopless = (s) => s.replace(/[.!?]$/, '');
/** `text` without its sentences that `said` says in full (as the voice says them). */
function unsaid(text, said) {
  const heard = new Set(sentencesOf(said).map(stopless));
  return sentencesOf(text)
    .filter((s) => {
      const spoken = spokenSentences(s);
      return !(spoken.length === 1 && heard.has(stopless(spoken[0])));
    })
    .join(' ');
}

// A verb, so that a cut keeps a sentence ("I'd pick Gemma 4 E4B."), never a fragment ("For 256
// at once."): a common verb or auxiliary, a contraction ("it's", "I'd", "doesn't"), or a sentence
// led by one in -ing ("Comparing a model API and a rented GPU.").
const VERB = new RegExp(
  `\\b(?:${[
    'am|is|are|was|were|be|been|being|has|have|had|do|does|did|can|could|will|would|shall',
    'should|may|might|must|need|needs|needed|get|gets|got|go|goes|went|make|makes|made',
    'fit|fits|run|runs|ran|use|uses|used|keep|keeps|kept|give|gives|gave|take|takes|took',
    'work|works|serve|serves|answer|answers|read|reads|cost|costs|start|starts|pick|picks',
    'picked|suggest|suggests|let|lets|want|wants|hold|holds|spill|spills|add|adds|leave',
    'leaves|stay|stays|say|says|said|mean|means|list|lists|show|shows|come|comes|try|tap',
    'see|look|looks|sound|sounds|handle|handles|write|writes|store|stores|halves|mark|marks',
    're-uses|reuses|depend|depends|include|includes|offer|offers|support|supports|match',
    'matches|save|saves|cover|covers|lose|loses|drop|drops|split|splits|share|shares|pay',
    'pays|send|sends|bill|bills|charge|charges|plan|plans|rent|rents|buy|buys|ask|asks',
    'choose|chooses|chose|put|puts|set|sets|call|calls|change|changes|stop|stops|reach',
    'reaches|generate|generates|hear|heard|tell|told|know|knows|think|thinks|found|find',
    'finds|cut|cuts|limit|limits|allow|allows|noted|changed|chosen|locked',
  ].join('|')})\\b|\\p{L}'(?:s|re|ll|d|ve)\\b|n't\\b|^\\s*\\p{Lu}\\p{L}+ing\\b`,
  'iu',
);
/** Whether `s` is a sentence, not a fragment: it has a verb. */
export const hasVerb = (s) => VERB.test(String(s ?? ''));

// Words that say nothing of their own when a fact repeats an acknowledgement.
const FILLER = /^(?:a|an|the|for|of|at|on|in|to|and|or|with|it|its|that|this|your|my)$/i;
const wordsOf = (s) =>
  phrases
    .speakable(String(s ?? ''))
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
/**
 * Whether `fact` only repeats the value acknowledged in `lead` ("Got it: 256 sessions at once."
 * then "For 256 at once."): each of its words is a filler or a word of the lead's value.
 */
export function repeats(lead, fact) {
  const value = new Set(wordsOf(String(lead ?? '').replace(/^[^:]*:/, '')));
  const own = wordsOf(fact).filter((w) => !FILLER.test(w));
  return Boolean(lead) && own.length > 0 && own.every((w) => value.has(w));
}

/**
 * Whether `question` says `value` again ("from your own code" before "How do you want to use it
 * from your code?"): the value's words, but for "own", run in a row in the question.
 */
export function echoes(question, value) {
  const said = ` ${wordsOf(question).join(' ')} `;
  const own = wordsOf(value).filter((w) => w !== 'own');
  return own.some((w) => !FILLER.test(w)) && said.includes(` ${own.join(' ')} `);
}

// Where a sentence may be cut: after a semicolon or a colon ("I'd pick Gemma 4 E4B: it …"), or
// before a clause that adds a reason, a condition or examples ("…, because …", "…, like …"). A
// list is never cut, and a cut keeps a verb.
const CLAUSE =
  /(?<=[;:])\s+|(?<=,)\s+(?=(?:because|since|so|but|which|while|though|although|as|when|if|unless|then|dropping|giving|keeping|leaving|trading|like)\b)/;
// Else before ", and …" or ", or …" that starts a clause of its own ("…, and vLLM serves many
// people at once"), never inside a list ("NVIDIA, AMD, and Intel"); else at any comma
// ("A token is a piece of text the model reads or writes, on average …").
const JOINED = /(?<=,)\s+(?=(?:and|or)\s)/;
const COMMA = /(?<=,)\s+/;
/** The longest start of `sentence` that `ok` accepts, cut at a clause, or ''. */
function clauseFit(sentence, ok) {
  if (ok(sentence)) return sentence;
  for (const at of [CLAUSE, JOINED, COMMA]) {
    const clauses = sentence.split(at);
    for (let n = clauses.length - 1; n > 0; n--) {
      if (at === JOINED && !hasVerb(clauses[n].replace(/^(?:and|or)\s/, ''))) continue;
      const s = `${clauses
        .slice(0, n)
        .join(' ')
        .replace(/[,;:]$/, '')}.`;
      if (wordCount(s) >= 4 && hasVerb(s) && ok(s)) return s;
    }
  }
  return '';
}

/**
 * The question as said: { question, core, before, whole }, or null when the words ask nothing.
 * Only the asking sentences are said (what leads up to them and a hint after them, "You can say:
 * …", stay on screen; `whole`: nothing was left), a list of more than three options as its first
 * three "or something else" (N-2: never "or another on screen"), and a question that takes several
 * answers (`multi`) with how to finish ("Say done when that's all."); `core`: without that.
 */
function questionWords(text, multi = false) {
  const all = spokenSentences(text);
  const last = all.findLastIndex((s) => s.endsWith('?'));
  if (last < 0) return null;
  let start = last;
  while (start > 0 && all[start - 1].endsWith('?')) start -= 1;
  const finish = multi ? ` ${phrases.say('voice.question.multi')}` : '';
  const fits = (q) => withinCaps(`${q}${finish}`);
  // A question's shorter wordings, longest first: its first three options, its first two, its
  // head alone ("What do you use?").
  const shorter = (s, most = 2) => {
    const m = /^(.*?)(?::|,)\s+((?:[^,?]+,\s+){1,}(?:or\s+)?[^,?]+)\?$/.exec(s);
    if (!m) return [s];
    const options = m[2].split(/,\s+/).map((o) => o.replace(/^or\s+/, ''));
    // Two pieces are a phrase of its own ("2 of the RTX 5090 with vLLM, the 4-bit version"), not options.
    if (options.length < 3) return [s];
    const [first, second, third] = options;
    return [
      ...(options.length > 3 ? [] : [s]),
      ...(options.length > 3 && most >= 3
        ? [phrases.say('voice.question.top3', { head: m[1], first, second, third })]
        : []),
      ...(options.length > 2 && most >= 2
        ? [phrases.say('voice.question.top2', { head: m[1], first, second })]
        : []),
      phrases.say('voice.question.head', { head: m[1] }),
    ];
  };
  const asks = all.slice(start, last + 1);
  // Every asking sentence, a list of more than three options as its first three; when that is
  // over the caps, the last asking sentence alone in its longest wording within them.
  const full = asks.map((s) => (/(?:[^,?]+,\s+){3,}/.test(s) ? shorter(s, 3)[0] : s)).join(' ');
  const core =
    (fits(full) && full) ||
    shorter(asks.at(-1), 3).find(fits) ||
    cutTo(shorter(asks.at(-1)).at(-1), fits, '?') ||
    full;
  return {
    question: `${core}${finish}`,
    // Its shorter wordings within the caps, longest first, to leave room for an acknowledgement.
    shorter: shorter(asks.at(-1))
      .filter((s) => s !== core && s.length < core.length && fits(s))
      .map((s) => `${s}${finish}`),
    core,
    before: all.slice(0, start).join(' '),
    whole: start === 0 && last === all.length - 1,
  };
}

const cueOf = (said) => /^#(\w+)$/.exec(said.trim())?.[1] ?? null;

/**
 * What the voice says of a reply, from its parts [{ role, text, voice }] in order (engine.js
 * narrate): `role` is lead (an acknowledgement), answer (what was asked for), fact (what the turn
 * changed), suggest (a pick when a step opens) or question; `voice()` its words for the ear (a
 * cue "#tip" for a part said only as a cue). Returns { lead, fact, cue, question, more, tips }:
 * the acknowledgement (its own number only: the answer it confirms, "256 thousand tokens"), the
 * one fact (with the question, one number at most), the kind of cue due (spokenLine says each
 * kind once), the question, what was not said ("tell me more") and the tips on screen.
 */
export function voiceOf(parts) {
  const ask = parts.findLast((p) => p.role === 'question');
  const asked = ask ? questionWords(ask.voice(), ask.multi) : null;
  let question = asked?.question ?? '';
  // A "question" that asks nothing (the shortlist in words, the plan) is what the turn answers.
  const others = parts
    .filter((p) => p !== ask || !asked)
    .map((p) => ({ ...p, role: p === ask ? 'answer' : p.role, said: p.voice() }));
  // A tip is cued only when the voice can say some of it ("what was the tip"); one written all in
  // code or quotes stays on screen, uncued (D-4).
  const tips = others.filter((p) => cueOf(p.said) && chunksOf([p.text]).length > 0);
  const spoken = others.filter((p) => !cueOf(p.said));
  let cue = tips.length ? cueOf(tips[0].said) : null;
  // The question said shorter than written (or not at all): it waits for "tell me more" too.
  let shortened = false;
  // Whether the line with acknowledgement `l`, fact `f` and cue `k` keeps to the caps.
  const fits = (l, f, k) => withinCaps(spokenLine({ lead: l, fact: f, cue: k, question }));
  // Parts said in full: the screen's words, all of them (no shorter voice.* words, nothing in
  // brackets or dropped); everything else waits for "tell me more".
  const whole = new Set();
  // A part's first sentence as said, cut to what `ok` accepts, or ''.
  const firstOf = (p, ok) => {
    const [s, ...rest] = spokenSentences(p.said);
    const cut = s ? clauseFit(s, ok) : '';
    if (
      cut &&
      cut === s &&
      !rest.length &&
      p.said === p.text &&
      p.text.trim() === s &&
      !/[([]/.test(p.text)
    )
      whole.add(p);
    return cut;
  };
  const leadPart = spoken.find((p) => p.role === 'lead');
  const ack = leadPart
    ? firstOf(leadPart, (s) => fits(s, '', null) && numbersIn(s) <= MAX_ACK_NUMBERS)
    : '';
  let lead = ack;
  // A fact said beside acknowledgement `l` and cue `k`: one number at most with the question.
  const factFits = (l, k) => (s) =>
    !repeats(l, s) && numbersIn(`${s} ${question}`) <= 1 && fits(l, s, k);
  let fact = '';
  let factPart = null; // the part `fact` says, when it is a fact the turn brought
  const answer = spoken.find((p) => p.role === 'answer');
  // The finished plan's one result line (engine.js resultOf): said whole, with its numbers (speed
  // and price), in place of the cue that there is more; the acknowledgement only when both fit,
  // unless it must be said (`must`: a step the app switched for the answer, S-2), which takes a
  // shorter wording.
  const result = spoken.find((p) => p.role === 'result');
  if (result) {
    // The longest wording (one per line, engine.js resultOf) that leaves room for a cue due; with
    // none short enough, the tip waits for "what was the tip".
    const wordings = result.said.split('\n').map((l) => spokenSentences(l).join(' '));
    fact =
      (leadPart?.must && lead && wordings.find((l) => fits(lead, l, null))) ||
      (wordings.find((l) => fits('', l, null)) ?? wordings[0]);
    if (cue && !fits('', fact, cue)) cue = null;
    if (lead && !fits(lead, fact, cue)) {
      lead = '';
      whole.delete(leadPart);
    }
  } else if (answer) {
    // An answer said in part leaves a cue that there is more, room kept for it. The
    // acknowledgement stays when the answer fits beside it, the cue left out first ("tell me
    // more" works uncued, and the band shows "Read more"); else what was asked for is said alone.
    const kept = cue;
    const said = lead;
    const tryWith = (l, c) => {
      lead = l;
      cue = c;
      fact = firstOf(answer, factFits(l, c));
      return Boolean(fact);
    };
    const allSaid = () => !unsaid(answer.text, `${lead} ${fact}`);
    const cues = [...new Set([kept ?? 'more', kept, null])];
    const anyway = () => (said ? [said, ''] : ['']).some((l) => cues.some((k) => tryWith(l, k)));
    // What was asked for comes before the next question: when no part of it fits beside the
    // question, it is said without it (the question waits for "tell me more", and is on screen).
    let found = anyway();
    if (!found && question) {
      const asking = question;
      question = '';
      found = anyway();
      if (found) shortened = true;
      else question = asking;
    }
    // Nothing of it fits: the acknowledgement, and the cue that there is more.
    if (!found) {
      lead = said;
      fact = '';
      cue = kept ?? 'more';
    } else if (!lead) whole.delete(leadPart);
    // All of it said: no cue that there is more.
    if (fact && allSaid()) cue = kept;
  } else {
    // The turn's first fact that fits: beside the acknowledgement and the cue, else without the
    // cue, else without the acknowledgement (a fact matters more than the "Okay" before it).
    const facts = [
      ...spoken.filter((x) => x.role === 'fact'),
      // What the question says before it asks ("… so it's locked on. Which others …?").
      ...(asked?.before ? [{ role: 'fact', text: ask.text, said: asked.before }] : []),
      ...spoken.filter((x) => x.role === 'suggest'),
    ];
    const cues = [...new Set([cue, null])];
    const ways = (lead ? [lead, ''] : ['']).flatMap((l) => cues.map((k) => [l, k]));
    for (const [l, k] of ways) {
      factPart = facts.find((p) => (fact = firstOf(p, factFits(l, k))));
      if (!fact) continue;
      if (!l && lead) whole.delete(leadPart);
      lead = l;
      cue = k;
      break;
    }
  }
  // Within the caps whatever was picked: the cue goes first, then the acknowledgement, then the
  // fact (the acknowledgement comes back when it fits alone with the question).
  const over = () => !fits(lead, fact, cue);
  if (cue && over()) cue = null;
  if (lead && over()) {
    lead = '';
    whole.delete(leadPart);
  }
  if (fact && over()) {
    fact = '';
    if (factPart) whole.delete(factPart);
    else whole.clear();
    if (ack && fits(ack, '', null)) lead = ack;
  }
  // A pick is acknowledged (N-1) even when only the question fits beside it: with the question
  // worded shorter (fewer options), else as a bare "Okay.", else as "Okay, which …?" (one
  // sentence with the question, when the question takes both sentences); the cue goes first.
  // `ack`: the acknowledgement of a pick; `confirms`: a note that stands for one ("I'll assume 32 GB").
  const picked = spoken.find((p) => p.ack || p.confirms);
  if (!lead && !fact && !result && picked && question) {
    // The acknowledgement alone within the caps, when it did not fit beside the long question.
    const said =
      picked === leadPart
        ? ack || firstOf(leadPart, (s) => withinCaps(s) && numbersIn(s) <= MAX_ACK_NUMBERS)
        : '';
    const bare = phrases.voiced(() => phrases.say('reply.ack.bare'));
    const asking =
      /^(?:Which|What|How|Will|Would|Must|Do|Does|Is|Are|Should|Can|Could|Want|Who|Where|When)\b/;
    const shorter = asked?.shorter ?? [];
    const joined = (q) => [
      bare.replace(/[.!]$/, ','),
      q.replace(/^\p{Lu}/u, (x) => x.toLowerCase()),
    ];
    const ways = [
      ...(said ? shorter.map((q) => [said, q]) : []),
      ...[question, ...shorter].map((q) => [bare, q]),
      ...[question, ...shorter].filter((q) => asking.test(q)).map(joined),
    ];
    const way =
      ways.find(
        ([l, q]) => !l.endsWith(',') && withinCaps(spokenLine({ lead: l, question: q, cue })),
      ) ?? ways.find(([l, q]) => withinCaps(spokenLine({ lead: l, question: q })));
    if (way) {
      if (!withinCaps(spokenLine({ lead: way[0], question: way[1], cue }))) cue = null;
      shortened = way[1].toLowerCase() !== question.toLowerCase();
      [lead, question] = way;
    }
    // Only an acknowledgement said in full is left out of "tell me more".
    if (lead !== said) whole.delete(leadPart);
  }
  const more = [
    ...others.filter((p) => !whole.has(p)),
    ...(asked && (shortened || !(asked.whole && asked.core === ask.text.trim())) ? [ask] : []),
  ]
    .map((p) => unsaid(p.text, `${lead} ${fact}`))
    .filter(Boolean);
  // "Ask me for more" only when "tell me more" has something to say.
  if (cue === 'more' && !chunksOf(more).length) cue = null;
  return {
    lead,
    fact,
    cue,
    question,
    // The question waits for "tell me more" too when it was said shorter than written; a
    // sentence said in full is not said again.
    more,
    tips: tips.map((p) => p.text),
    result: Boolean(result),
  };
}

/**
 * The words the voice says for `voice` (voiceOf): the acknowledgement and fact, a cue whose kind
 * is not in `cued` yet, as a sentence of its own ("Ask me for more."; never joined on with
 * ", and", N-1), and the question.
 */
export function spokenLine(voice, cued = []) {
  if (!voice) return '';
  const said = [voice.lead, voice.fact].filter(Boolean).join(' ');
  const cue = voice.cue && !cued.includes(voice.cue) ? phrases.say(`voice.cue.${voice.cue}`) : '';
  const stopped = cue && said && !/[.!?]$/.test(said) ? `${said}.` : said;
  return [stopped, cue, voice.question].filter(Boolean).join(' ');
}

/** The voice of a reply that is only text (a panel's summary, a notice): as a lead and question. */
export function voiceOfText(text) {
  const sentences = sentencesOf(text);
  const asks = sentences.length > 1 && sentences.at(-1).endsWith('?');
  const said = asks ? sentences.slice(0, -1).join(' ') : text;
  const parts = [{ role: 'answer', text: said, voice: () => said }];
  if (asks) parts.push({ role: 'question', text: sentences.at(-1), voice: () => sentences.at(-1) });
  return voiceOf(said ? parts : parts.slice(1));
}

/** A sentence in pieces within the caps, cut at clauses, else between words. */
function piecesOf(sentence) {
  if (withinCaps(sentence)) return [sentence];
  const out = [];
  let cur = '';
  for (const clause of sentence.split(/(?<=[,;:])\s+/))
    for (const word of withinCaps(clause) ? [clause] : clause.split(/\s+/)) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && !withinCaps(next)) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
  if (cur) out.push(cur);
  return out;
}

/** `texts` as the voice says them in turn ("tell me more"): pieces, each within the caps. */
export function chunksOf(texts) {
  const out = [];
  let cur = '';
  for (const piece of texts.flatMap(spokenSentences).flatMap(piecesOf)) {
    const next = cur ? `${cur} ${piece}` : piece;
    if (cur && !withinCaps(next)) {
      out.push(cur);
      cur = piece;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * What breaks the voice's rules in a reply's spoken words (`voice`, voiceOf, with every cue due):
 * more than MAX_SENTENCES sentences, MAX_WORDS words or MAX_CHARS characters (the question and
 * the cue included), more than one number besides the answer the acknowledgement confirms,
 * code, a format name (one in `about`, what the listener asked to have explained, is said), a fact
 * that is a fragment (no verb: "For 256 at once.") or only repeats the acknowledgement, a cue
 * joined onto a sentence (", and ask me for more"), or a word said twice in a row ("ChatGPT Free,
 * free"). Empty when the words keep them.
 */
export function faultsOf(voice, about = '') {
  const line = spokenLine(voice);
  const faults = capFaults(line);
  const joined = /,\s+and\s+ask\b/i.exec(line);
  if (joined) faults.push(`a joined cue "${joined[0]}"`);
  // Across a space, comma or semicolon; an acknowledgement's colon starts its own clause ("Got
  // it: it must stay …").
  const twice = /(?<![\p{L}\p{N}])(\p{L}{2,})[\s,;]+\1(?![\p{L}\p{N}])/iu.exec(
    phrases.speakable(line),
  );
  if (twice) faults.push(`a word said twice "${twice[0]}"`);
  const numbers = [numbersIn(voice.lead), numbersIn(line.slice(voice.lead.length))];
  if (numbers[0] > MAX_ACK_NUMBERS) faults.push(`${numbers[0]} numbers acknowledged`);
  // A result line says its speed and its price besides what it is.
  if (numbers[1] > (voice.result ? MAX_RESULT_NUMBERS : 1))
    faults.push(`${numbers.join('+')} numbers`);
  const code = codeIn(line);
  if (code) faults.push(`code "${code}"`);
  const jargon = jargonIn(line, about);
  if (jargon) faults.push(`jargon "${jargon}"`);
  if (!voice.result)
    for (const s of sentencesOf(voice.fact)) if (!hasVerb(s)) faults.push(`a fragment "${s}"`);
  if (repeats(voice.lead, voice.fact)) faults.push(`a repeat "${voice.fact}"`);
  return faults;
}
