// One formatter per quantity (DE-9): a size in GB, a speed in tokens a second and an amount of
// money read the same on every screen (plan, gauge, Formula, What if, Compare, data sheet,
// figure), so one build never shows 29.4 GB in one place and 29 GB in another.

const EN = new Intl.NumberFormat('en');

/** Gigabytes: one decimal under 100 ("29.4", "27.7", "8"), whole above ("128", "1,536"). */
export function fmtGb(v) {
  if (v == null || !Number.isFinite(v)) return '?';
  return EN.format(v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
}

/**
 * Tokens a second: one decimal under 100, as a measurement is published ("54.7", "4.3"), whole to
 * 9,999 ("175", "1,250"), then K and M.
 */
export function fmtTps(v) {
  if (v == null || !Number.isFinite(v)) return '?';
  if (v < 100) return EN.format(Math.round(v * 10) / 10);
  if (v < 1e4) return EN.format(Math.round(v));
  if (v < 1e6) return `${EN.format(Math.round(v / 1000))}K`;
  return `${EN.format(Math.round(v / 1e5) / 10)}M`;
}

// Formatters made once per currency and kind (Number#toLocaleString builds one on every call).
const FORMATS = new Map();
function formatOf(currency, kind) {
  const key = `${currency ?? ''}|${kind}`;
  let f = FORMATS.get(key);
  if (!f) {
    const digits =
      kind === 'small'
        ? { minimumSignificantDigits: 1, maximumSignificantDigits: 2 }
        : {
            minimumFractionDigits: kind === 'cents' ? 2 : 0,
            maximumFractionDigits: kind === 'cents' ? 2 : 0,
          };
    f = new Intl.NumberFormat(
      'en-US',
      currency ? { style: 'currency', currency, ...digits } : digits,
    );
    FORMATS.set(key, f);
  }
  return f;
}
/**
 * Money in its own currency (no conversion): cents only when there are cents, at any size, so a
 * total reads the same on the card, the plan and the reply ($1,249.50, never $1,250). A positive
 * amount under ten cents keeps two significant digits ($0.0057, $0.096), so small amounts that
 * differ never read the same, and none reads $0. No currency: the bare number. Null when unknown.
 */
export function money(amount, currency) {
  if (amount == null || !Number.isFinite(Number(amount))) return null;
  const n = Number(amount);
  const kind =
    n !== 0 && Math.abs(n) < 0.1 ? 'small' : Math.round(n * 100) % 100 !== 0 ? 'cents' : 'whole';
  try {
    return formatOf(currency, kind).format(n);
  } catch {
    // Not an ISO currency code: the number and the code as written.
    return `${kind === 'small' ? n.toPrecision(2) : n.toFixed(kind === 'cents' ? 2 : 0)} ${currency}`;
  }
}

/**
 * Cash estimated over years (a purchase plus months of running cost): three significant figures,
 * never cents, since the months behind it are estimates ($274,000, $64,800, $1,250). As money().
 */
export function moneyOverYears(amount, currency) {
  if (amount == null || !Number.isFinite(Number(amount))) return null;
  const n = Number(amount);
  const step = Math.abs(n) >= 1000 ? 10 ** (Math.floor(Math.log10(Math.abs(n))) - 2) : 1;
  return money(Math.round(n / step) * step, currency);
}

/**
 * An estimate in money (a month at your use, energy at an average tariff, a total over many
 * units): two or three significant figures, since the inputs behind it are averages. $10 and up
 * in whole dollars, three figures at most ($1,254.05 → $1,250, $438,239.70 → $438,000, $49.04 →
 * $49); under $10, two figures ($8.10, $0.16, $0.011). As money() otherwise.
 */
export function approx(amount, currency) {
  if (amount == null || !Number.isFinite(Number(amount))) return null;
  const n = Number(amount);
  if (n === 0) return money(0, currency);
  const a = Math.abs(n);
  const figures = a >= 100 ? 3 : 2;
  const step = 10 ** (Math.floor(Math.log10(a)) - figures + 1);
  const r = Math.round(n / step) * step;
  // Float noise off (0.16000000000000003): to the step's own decimals.
  return money(step < 1 ? Number(r.toFixed(Math.ceil(-Math.log10(step)))) : r, currency);
}

/** Days in an average month: every monthly figure is a day × this, and a day is a month ÷ it. */
export const DAYS_PER_MONTH = 365 / 12;

/** US dollars, as money(): "$84.22", "$1,999", "$0.096". */
export const usd = (v) => money(v, 'USD');

// ---------------------------------------------------------------- numbers as the voice says them
// Only the audio rounds (D-10): the screen, the voice band included, keeps each figure as the plan
// shows it ($1,999, 4,892), and the voice says it round ("about $2,000", "about 4,900"); a score
// on a benchmark to the nearest 10 (1539 → "about 1,540").

/** A number in text: "$1,999", "34.3", "95%". */
export const NUMBER = /\$?\d[\d,]*(?:\.\d+)?%?/g;

/**
 * Whether the number at `at` in `text` is part of a name, not a quantity: "M4", "35B", "8-bit",
 * "RTX 5090", "Qwen 3.5" (after a capitalised word inside a sentence, a colon's words included:
 * "That's it: Qwen 3.8 …"), a product line in capitals anywhere, a sentence's first word included
 * ("RTX 5090: 34.3 GB", "RX 9060 XT"), or a year.
 */
export function namedNumber(text, at, token) {
  const before = text.slice(0, at);
  const after = text.slice(at + token.length);
  if (/\p{L}$/u.test(before) || /^-?\p{L}/u.test(after) || /^(?:19|20)\d\d$/.test(token))
    return true;
  const prev = /(\S+)\s+$/.exec(before);
  if (!prev || !/^\p{Lu}/u.test(prev[1]) || /[,.;:!?]$/.test(prev[1])) return false;
  if (/^\p{Lu}{2,}$/u.test(prev[1])) return true;
  const start = before.slice(0, prev.index).trim();
  return Boolean(start) && !/[.!?]$/.test(start);
}

/** Two significant digits: 4,892 → 4,900; 1,536 → 1,500. */
const twoFigures = (n) => {
  const p = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.round(n / p) * p;
};
const valueOf = (token) => Number(token.replace(/[$,%]/g, ''));
/** A number as said: 34.3 → 34, 4,892 → 4,900, $84.22 → $84, 4.35 → 4.4; $4.80 and 95% kept. */
function saidRound(token) {
  const money = token.startsWith('$');
  const n = valueOf(token);
  if (token.endsWith('%') || !Number.isFinite(n) || (money && n < 10)) return token;
  const v = n >= 1000 ? twoFigures(n) : n >= 10 ? Math.round(n) : Math.round(n * 10) / 10;
  return `${money ? '$' : ''}${EN.format(v)}`;
}
// Words before a number that already say it is not exact, or join it to the one before (a range).
const INEXACT_BEFORE = /(?:\b(?:about|around|roughly|nearly|under|over|up to)|~|[–-])\s*$/i;
// A score on a named benchmark ("1539 on LMArena"): every flagship sits near the same few
// hundreds, so it is said to the nearest 10 ("about 1,540"), never to two figures (r9 D-9).
const SCORE_AFTER = /^\s+on\s+\p{Lu}/u;

/**
 * `text` with its quantities said round, names kept ("RTX 5090"): a figure rounding changes is
 * said with "about" ($1,999 → "about $2,000") unless the words before already say so. A score
 * on a benchmark of 100 or more is said to the nearest 10.
 */
export function roundForEar(text) {
  const s = String(text ?? '');
  return s.replace(NUMBER, (token, at) => {
    if (namedNumber(s, at, token)) return token;
    const n = valueOf(token);
    const score =
      !token.startsWith('$') && n >= 100 && SCORE_AFTER.test(s.slice(at + token.length));
    const said = score ? EN.format(Math.round(n / 10) * 10) : saidRound(token);
    if (valueOf(said) === valueOf(token) || INEXACT_BEFORE.test(s.slice(0, at))) return said;
    return `about ${said}`;
  });
}
