// What the voice says. The screen shows the whole reply; listening takes longer than reading, so
// the voice says a short, natural part of it (voiceOf, over the reply's parts from engine.js
// narrate): a quick acknowledgement, at most one key fact with at most one number, then the next
// question. Codes, flags, file names, links, quotes and parentheticals are never said, numbers are
// said round in the audio only ("about 34 gigabytes"; the band shows the plan's 34.3, D-10), and
// tips and caveats stay on screen, with a short cue the first time ("Ask me for the tip."), never
// sending the listener to the screen.
// The rest waits for "tell me more" (chunksOf), in short pieces. Phrasebook "voice.*" words the
// parts for the ear (template.js voiced).
import { phrases } from './domain.js';
import { NUMBER, namedNumber } from './units.js';

/** The most words said before the question. */
export const MAX_WORDS = 25;
/** The most words said in all, the question included. */
export const MAX_LINE_WORDS = 30;
/** The most sentences said, the question included. */
export const MAX_SENTENCES = 3;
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

/** `text` as sentences: one ends at . ! or ? before the next one's first word ("incl." does not). */
export const sentencesOf = (text) =>
  String(text ?? '')
    .split(
      /(?<!\b(?:[Ii]ncl|[Aa]pprox|[Ee]st|vs|etc|e\.g|i\.e)\.)(?<=[.!?])\s+(?=[\p{Lu}\p{N}$"“'‘(])/u,
    )
    .map((s) => s.trim())
    .filter(Boolean);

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
/** The longest start of `sentence` that `ok` accepts, cut at a clause, or ''. */
function clauseFit(sentence, ok) {
  if (ok(sentence)) return sentence;
  const clauses = sentence.split(CLAUSE);
  for (let n = clauses.length - 1; n > 0; n--) {
    const s = `${clauses
      .slice(0, n)
      .join(' ')
      .replace(/[,;:]$/, '')}.`;
    if (wordCount(s) >= 4 && hasVerb(s) && ok(s)) return s;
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
  const core = all
    .slice(start, last + 1)
    .map((s) => {
      const m = /^(.*?)(?::|,)\s+((?:[^,?]+,\s+){3,}(?:or\s+)?[^,?]+)\?$/.exec(s);
      if (!m) return s;
      const [first, second, third] = m[2].split(/,\s+/);
      return phrases.say('voice.question.top3', { head: m[1], first, second, third });
    })
    .join(' ');
  return {
    question: multi ? `${core} ${phrases.say('voice.question.multi')}` : core,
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
  const question = asked?.question ?? '';
  // A "question" that asks nothing (the shortlist in words, the plan) is what the turn answers.
  const others = parts
    .filter((p) => p !== ask || !asked)
    .map((p) => ({ ...p, role: p === ask ? 'answer' : p.role, said: p.voice() }));
  // A tip is cued only when the voice can say some of it ("what was the tip"); one written all in
  // code or quotes stays on screen, uncued (D-4).
  const tips = others.filter((p) => cueOf(p.said) && chunksOf([p.text]).length > 0);
  const spoken = others.filter((p) => !cueOf(p.said));
  let cue = tips.length ? cueOf(tips[0].said) : null;
  // The words before the question: MAX_WORDS, and fewer after a long question (MAX_LINE_WORDS in
  // all), with room kept for a cue.
  const words = () =>
    Math.min(MAX_WORDS, MAX_LINE_WORDS - wordCount(question)) - (cue ? cueWords(cue) : 0);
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
  let lead = leadPart
    ? firstOf(leadPart, (s) => wordCount(s) <= words() && numbersIn(s) <= MAX_ACK_NUMBERS)
    : '';
  const fits = (s) =>
    !repeats(lead, s) && wordCount(`${lead} ${s}`) <= words() && numbersIn(`${s} ${question}`) <= 1;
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
    const fitsAlone = (l) => wordCount(l) <= words();
    fact =
      (leadPart?.must && lead && wordings.find((l) => fitsAlone(`${lead} ${l}`))) ||
      (wordings.find(fitsAlone) ?? wordings[0]);
    if (cue && wordCount(fact) > words()) cue = null;
    if (lead && wordCount(`${lead} ${fact}`) > words()) {
      lead = '';
      whole.delete(leadPart);
    }
  } else if (answer) {
    // An answer said in part leaves a cue that there is more, room kept for it. The
    // acknowledgement stays when the answer fits beside it, the cue left out if need be ("tell me
    // more" works uncued); else what was asked for comes before the acknowledgement.
    const kept = cue;
    const said = lead;
    const tryWith = (l, c) => {
      lead = l;
      cue = c;
      fact = firstOf(answer, fits);
      return Boolean(fact);
    };
    const allSaid = () => !unsaid(answer.text, `${lead} ${fact}`);
    const found =
      tryWith(said, kept ?? 'more') ||
      (said && tryWith(said, kept)) ||
      tryWith('', kept ?? 'more') ||
      tryWith('', kept);
    // Nothing of it fits: the acknowledgement, and the cue that there is more.
    if (!found) {
      lead = said;
      fact = '';
      cue = kept ?? 'more';
    } else if (!lead) whole.delete(leadPart);
    // All of it said: no cue that there is more.
    if (fact && allSaid()) cue = kept;
  } else
    for (const p of [
      ...spoken.filter((x) => x.role === 'fact'),
      // What the question says before it asks ("… so it's locked on. Which others …?").
      ...(asked?.before ? [{ role: 'fact', text: ask.text, said: asked.before }] : []),
      ...spoken.filter((x) => x.role === 'suggest'),
    ]) {
      fact = firstOf(p, fits);
      if (fact) {
        factPart = p;
        break;
      }
    }
  // At most MAX_SENTENCES are said, the cue apart (a fixed few words): a pick is always
  // acknowledged (N-1), so a fact the turn only brought waits for "tell me more" first; what was
  // asked for (an answer, the plan's result) goes before its acknowledgement.
  const over = () => sentencesOf(spokenLine({ lead, fact, question })).length > MAX_SENTENCES;
  if (fact && factPart && over()) {
    fact = '';
    whole.delete(factPart);
  }
  if (lead && over()) {
    lead = '';
    whole.delete(leadPart);
  }
  if (fact && over()) {
    fact = '';
    whole.clear();
  }
  const more = [
    ...others.filter((p) => !whole.has(p)),
    ...(asked && !(asked.whole && asked.core === ask.text.trim()) ? [ask] : []),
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
/** The words a cue of `kind` takes ("Ask me for more."). */
const cueWords = (kind) => wordCount(phrases.say(`voice.cue.${kind}`));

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

/** A sentence in pieces of at most MAX_WORDS words, cut at clauses, else between words. */
function piecesOf(sentence) {
  if (wordCount(sentence) <= MAX_WORDS) return [sentence];
  const out = [];
  let cur = '';
  for (const clause of sentence.split(/(?<=[,;:])\s+/))
    for (const word of wordCount(clause) > MAX_WORDS ? clause.split(/\s+/) : [clause]) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && wordCount(next) > MAX_WORDS) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
  if (cur) out.push(cur);
  return out;
}

/** `texts` as the voice says them in turn ("tell me more"): pieces of at most MAX_WORDS words. */
export function chunksOf(texts) {
  const out = [];
  let cur = '';
  for (const piece of texts.flatMap(spokenSentences).flatMap(piecesOf)) {
    const next = cur ? `${cur} ${piece}` : piece;
    if (cur && wordCount(next) > MAX_WORDS) {
      out.push(cur);
      cur = piece;
    } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * What breaks the voice's rules in a reply's spoken words (`voice`, voiceOf, with every cue due):
 * more than MAX_WORDS words before the question or MAX_LINE_WORDS in all, more than MAX_SENTENCES
 * sentences (the cue apart), more than one number besides the answer the acknowledgement confirms,
 * code, a format name (one in `about`, what the listener asked to have explained, is said), a fact
 * that is a fragment (no verb: "For 256 at once.") or only repeats the acknowledgement, a cue
 * joined onto a sentence (", and ask me for more"), or a word said twice in a row ("ChatGPT Free,
 * free"). Empty when the words keep them.
 */
export function faultsOf(voice, about = '') {
  const line = spokenLine(voice);
  const before = line.slice(0, line.length - voice.question.length);
  const faults = [];
  if (wordCount(before) > MAX_WORDS) faults.push(`${wordCount(before)} words`);
  if (wordCount(line) > MAX_LINE_WORDS) faults.push(`${wordCount(line)} words in all`);
  const sentences = sentencesOf(spokenLine({ ...voice, cue: null })).length;
  if (sentences > MAX_SENTENCES) faults.push(`${sentences} sentences`);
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
