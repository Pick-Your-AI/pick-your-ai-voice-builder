// Phrase templates (phrasebook.json). Every user-facing sentence and label comes from data.
//
// Template syntax
//   {path}            value from the scope (dot path: {model.spoken}, {item.gb})
//   {path|f|g:arg}    formatters, applied left to right (see FORMATS)
//   {@key}            another phrase, rendered with the same scope (phrases combine)
// A phrase is a string or a list of variants; a variant is a string or
// { text, minDetail?, maxDetail? } (detail 1 = plain words … 5 = expert).
// A variant is picked by the phrase's key, the question the turn answers and the turn's number
// (`at`): the same turn always says the same words, whatever else was said or worked out before
// it, and a phrase moves to its next variant from one turn to the next.
// Spoken words (`voiced`): a phrase "voice.<key>" is what the voice says for "<key>" (shorter,
// no codes or caveats); "" says nothing, and "#<kind>" says nothing but leaves a cue of that kind
// (speech.js: "There's a tip on screen."). A phrase with no voice variant is said as written.
// In a reply (`replying`), a list of more than the given number of items names that many and how
// many more there are (word.more.<conj>: "and 4 more on screen"; aloud "or something else").
import { fmtGb, fmtTps, roundForEar, usd } from './units.js';

const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

// One formatter per month style: toLocaleString with options builds a new one on every call.
const DATES = new Map();
const date = (iso, month) => {
  let f = DATES.get(month);
  if (!f)
    DATES.set(
      month,
      (f = new Intl.DateTimeFormat('en', { month, year: 'numeric', timeZone: 'UTC' })),
    );
  const d = new Date(`${iso}T00:00:00Z`);
  // As toLocaleString words a date it cannot read (format() would throw).
  return Number.isNaN(d.getTime()) ? 'Invalid Date' : f.format(d);
};
// Number#toLocaleString('en') builds a new formatter on every call; one does the same work.
const EN = new Intl.NumberFormat('en');

export function get(scope, path) {
  let v = scope;
  for (const k of path.split('.')) {
    if (v == null) return undefined;
    v = v[k];
  }
  return v;
}

/**
 * `names`: [shown name, spoken form] pairs (a model's "Qwen4 35B-A3B" said as "Qwen 4 35B"):
 * screens show the name, and speakable() gives the voice the spoken form.
 */
export function createPhrasebook(book, { names = [] } = {}) {
  /** The turn the words are for: the question it answers and its number. */
  let moment = { question: '', turn: 0 };
  /** Whether words are being worked out for the voice (`voiced`). */
  let speaking = false;
  /** The most items a list names while a reply is worked out (`replying`). */
  let listMost = Infinity;

  const FORMATS = {
    // One formatter per quantity (units.js, DE-9): the words say what the screens show.
    gb: (v) => fmtGb(Number(v)), // 23.8, 159.5, 4,892
    // $0.35, $4.80, $12, $84.22, $8,499: cents only when there are cents; under ten cents two
    // significant digits ($0.0057, $0.011), so a positive amount is never $0.00
    usd: (v) => usd(Number(v)),
    int: (v) => EN.format(Math.round(v)),
    // A speed as the gauge and the rail show it: 246, 54.7, 5.3
    tps: (v) => fmtTps(Number(v)),
    // {nodes|plural:node} → "1 node", "3 nodes" (a count with its noun, never "1 nodes")
    plural: (v, word) => {
      const n = Math.round(v);
      return `${EN.format(n)} ${n === 1 ? word : `${word}s`}`;
    },
    // {ms|units:millisecond} → "1 millisecond", "0.7 seconds", "1.5 seconds" (the number as given)
    units: (v, word) => `${EN.format(v)} ${Number(v) === 1 ? word : `${word}s`}`,
    // {amount|about} → "about $13.50"; a bound ("under $0.01") is already exact, so no "about"
    about: (v) => (/^under /.test(String(v)) ? String(v) : `about ${v}`),
    pct: (v) => `${Math.round(v * 100)}%`,
    // 0.95 → "95th", 0.5 → "50th", 0.99 → "99th" (an ordinal percentile)
    pctile: (v) => {
      const n = Math.round(v * 100);
      const suffix =
        n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
      return `${n}${suffix}`;
    },
    month: (v) => date(v, 'long'),
    shortMonth: (v) => date(v, 'short'),
    lower: (v) => String(v).toLowerCase(),
    upper: (v) => String(v).toUpperCase(),
    // {item.privacyText|sentence}: a value that starts a sentence, its first letter capitalised
    sentence: (v) => {
      const s = String(v ?? '');
      return s.charAt(0).toUpperCase() + s.slice(1);
    },
    // {optionsSpoken|upto:3} keeps the first three entries (long lists are read as examples)
    upto: (v, n) => (v ?? []).slice(0, Number(n)),
    list: (v, conj = 'and') => andList(capped(v, conj), conj),
    count: (v) => (Array.isArray(v) ? v.length : 0),
    // {options|where:tag} keeps entries whose item has a truthy "tag"
    where: (v, path) => (v ?? []).filter((el) => get(el.item ?? el, path)),
    // {options|map:recipe.tagged} renders a phrase per entry (entry as "item", itself as "option")
    map: (v, key, scope, detail) =>
      (v ?? []).map((el) => say(key, { ...scope, item: el.item ?? el, option: el }, { detail })),
    // {hwPrice|as:price.row} renders a phrase with the value as its "item"
    as: (v, key, scope, detail) => say(key, { ...scope, item: v }, { detail }),
    // {fit|phrase:status.fit} renders the phrase "status.fit.<value>"
    phrase: (v, prefix, scope, detail) => say(`${prefix}.${v}`, scope, { detail }),
  };

  /** `items` as a reply lists them: past `listMost`, the first ones and how many more. */
  function capped(items, conj) {
    const xs = (items ?? []).filter(Boolean);
    if (xs.length <= listMost) return xs;
    return [...xs.slice(0, listMost), say(`word.more.${conj}`, { count: xs.length - listMost })];
  }

  // Items that hold a comma themselves ("Supermicro 2U, 2× RTX PRO 6000") are set apart by
  // semicolons.
  function andList(items, conj = 'and') {
    const xs = (items ?? []).filter(Boolean);
    if (xs.length <= 1) return xs.join('');
    const sep = xs.some((x) => String(x).includes(',')) ? '; ' : ', ';
    return `${xs.slice(0, -1).join(sep)}${sep === '; ' ? ';' : ''} ${say(`word.${conj}`, {})} ${xs.at(-1)}`;
  }

  function render(template, scope, { detail = 2 } = {}) {
    if (template == null) return '';
    return String(template)
      .replace(/\{([^{}]+)\}/g, (_, expr) => {
        const [head, ...fmts] = expr.split('|');
        let v = head.startsWith('@')
          ? say(head.slice(1), scope, { detail })
          : get(scope, head.trim());
        for (const f of fmts) {
          if (v == null || v === '') return '';
          const [name, arg] = f.split(':');
          const fn = FORMATS[name];
          if (!fn) throw new Error(`Unknown format ${name} in "${template}"`);
          v = fn(v, arg, scope, detail);
        }
        return v == null ? '' : String(v);
      })
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function variants(key, detail) {
    const entry = book[key];
    if (entry == null) throw new Error(`Missing phrase "${key}"`);
    const all = (Array.isArray(entry) ? entry : [entry]).map((v) =>
      typeof v === 'string' ? { text: v } : v,
    );
    const fit = all.filter((v) => (v.minDetail ?? 1) <= detail && detail <= (v.maxDetail ?? 5));
    return fit.length ? fit : all;
  }

  function say(key, scope = {}, { detail = 2 } = {}) {
    const spoken = speaking && `voice.${key}` in book ? `voice.${key}` : key;
    const vs = variants(spoken, detail);
    const i = vs.length > 1 ? (hash(`${spoken}:${moment.question}`) + moment.turn) % vs.length : 0;
    return render(vs[i].text, scope, { detail });
  }

  const nameRules = names
    .filter(([shown, said]) => shown && said && shown !== said)
    .sort((a, b) => b[0].length - a[0].length)
    .map(([shown, said]) => [
      new RegExp(
        `(?<![\\w.-])${shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-]|\\.\\w)`,
        'g',
      ),
      said,
    ]);
  const speech = [
    ...nameRules,
    ...(book['speech.replace'] ?? []).map(([p, r]) => [new RegExp(p, 'g'), r]),
  ];

  return {
    say,
    render,
    list: andList,
    has: (key) => key in book,
    /**
     * Screen text made speakable (units in words, names spelled out, numbers round: "about
     * $2,000" for $1,999); what the voice says. The screen keeps the exact figures (D-10).
     */
    speakable(text) {
      let out = text;
      for (const [pattern, replacement] of speech) out = out.replace(pattern, replacement);
      return roundForEar(out);
    },
    /** The turn the words are for from now on: { question, turn }. */
    at(next) {
      moment = next;
    },
    /** `fn`'s result, worked out with the words of the turn `at`; the current turn is kept. */
    within(at, fn) {
      const kept = moment;
      moment = at;
      try {
        return fn();
      } finally {
        moment = kept;
      }
    },
    /** `fn`'s result as a reply's words: a list names at most `most` items (`capped`). */
    replying(most, fn) {
      const kept = listMost;
      listMost = most;
      try {
        return fn();
      } finally {
        listMost = kept;
      }
    },
    /** `fn`'s result in spoken words: every phrase with a "voice.<key>" variant says that. */
    voiced(fn) {
      const kept = speaking;
      speaking = true;
      try {
        return fn();
      } finally {
        speaking = kept;
      }
    },
  };
}
