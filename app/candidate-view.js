// Shared words and sources for candidates of any route (the routes contract's c.shortlist items:
// plans, API quotes, provider endpoints, rentals, local builds): the cost at this use, its key
// facts, the privacy line, and every number's source (URL, checked date, status). Pure helpers for
// the rail, the comparison view and the data sheet; createSourcePop() is the one DOM part: the
// "Show source" popover, a small non-modal dialog with the source link, date and status.
// Unknown stays "unknown" with its reason, never 0; an inferred value says it is inferred.
import { UC_UNVERIFIED, impliedRequirements } from './offers.js';
import { COLOPRICE, UC, WATT_RACK, dayText, freshnessLabel, localDate } from './offers/sources.js';
import { approx, fmtTps, money, moneyOverYears } from './units.js';

/** A time of day where the reader is, with its zone: "20:17 CST" (a marketplace price's sighting). */
const TIME_HERE = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

export const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

export const ROUTE_WORD = {
  assistant_app: 'App plan',
  model_api: 'Model API',
  hosted_weights: 'Provider endpoint',
  rented_gpu: 'Rented GPU',
  own_device: 'Run it yourself',
  own_server: 'Your own server',
  buy_or_colo: 'Buy servers',
  hybrid: 'Split across two ways',
};
export const KIND_WORD = {
  plan: 'App plan',
  api: 'Model API',
  endpoint: 'Provider endpoint',
  rental: 'Rented GPU',
  local: 'Run it yourself',
  system: 'Server to buy',
};

const STATUS_WORD = {
  vendor_states: 'Vendor states (not independently checked)',
  community: 'Community data (models.dev, MIT), not checked against the vendor',
  reference: 'Market reference, not a price',
  range: 'Published range, not a quote',
  user: 'You set this',
  assumed: 'Assumption',
  sourced: 'Sourced',
  inferred: 'Inferred (not stated by the source)',
  unknown: 'Unknown',
  verified: 'Verified',
  estimated: 'Estimate',
  user_supplied: 'You said so',
  derived: 'Worked out here',
  unverified: 'Unverified: seen at the source once, not reproduced since',
};
export const statusWord = (status) => STATUS_WORD[status] ?? (status ? String(status) : 'Unknown');

// A fact's label by its key where the route's own word is ambiguous: a rate and the month's
// amount at that rate are both "input" in the records, and must not read the same.
const KEY_LABEL = {
  inputRate: 'Input price',
  outputRate: 'Output price',
  cachedInputRate: 'Cached input price',
  perGpuHour: 'Price per GPU-hour',
};

/** A label as it starts a line ("context" → "Context"; a month's line "Input this month"). */
export const labelOf = (f) => {
  const own = f?.key && KEY_LABEL[f.key];
  if (own) return own;
  let s = String(f?.label ?? f?.key ?? '');
  // A usage line: an amount for the month, worked out as quantity × rate.
  if (/^line_\d+$/.test(f?.key ?? '') && f.quantity != null) s = `${s} this month`;
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A value that may itself be a fact ({ value, … }) or a plain value. */
const plain = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

/** A number as read: rates keep their significant decimals ($0.0375, never $0.04). */
const num = (n) =>
  Number(n).toLocaleString('en-US', {
    maximumFractionDigits: Math.abs(n) > 0 && Math.abs(n) < 1 ? 4 : 2,
  });
/**
 * Tokens of context as the rest of the page writes them: 128,000 → "128K", 262,144 → "256K"
 * (a round thousand first, else a power-of-two K), otherwise the number.
 */
export const tokensText = (n) =>
  n >= 1000 && n % 1000 === 0
    ? `${n / 1000}K tokens`
    : n >= 1024 && n % 1024 === 0
      ? `${n / 1024}K tokens`
      : `${num(n)} tokens`;
/** A token count in millions when it is large ("60M tokens"). */
const quantityText = (q, unit) =>
  unit === 'tokens' && q >= 1e6
    ? `${Number((q / 1e6).toPrecision(4)).toLocaleString('en-US')}M tokens`
    : `${num(q)}${unit ? ` ${unit}` : ''}`;
/** A USD rate as read: cents always, and its significant decimals below $1 ($0.60, $0.0375). */
const usdRate = (n) =>
  `$${Number(n).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(n) > 0 && Math.abs(n) < 1 ? 4 : 2,
  })}`;
/** A rate with its unit: "$0.0375 per 1M tokens" for a USD rate, else the number and unit. */
const rateText = (rate, unit) => {
  const usd = /^USD per (.+)$/.exec(unit ?? '');
  return usd ? `${usdRate(rate)} per ${usd[1]}` : `${num(rate)}${unit ? ` ${unit}` : ''}`;
};

/**
 * A fact's value in words, or null when it has none (the caller says "unknown"): money for a
 * currency unit, the price line's quantity × rate when it carries them, rates at their full
 * precision and context in K.
 */
export function factValue(f) {
  const raw = plain(f?.value);
  if (raw == null || raw === '' || typeof raw === 'object') return null;
  // The route's own words for a value (a GPU's label rather than its id) win.
  if (f.display != null && f.display !== '') return String(f.display);
  const n = typeof raw === 'number' ? raw : null;
  let v;
  if (n != null && /^[A-Z]{3}$/.test(f.unit ?? '')) v = money(n, f.unit);
  else if (n != null && f.unit === 'tokens') v = tokensText(n);
  else if (n != null && /^USD per /.test(f.unit ?? '')) v = rateText(n, f.unit);
  else if (n != null) v = `${num(n)}${f.unit ? ` ${f.unit}` : ''}`;
  else v = `${raw}${f.unit ? ` ${f.unit}` : ''}`;
  if (f.quantity != null && f.rate != null)
    v += ` (${quantityText(Number(f.quantity), f.quantityUnit)} × ${rateText(f.rate, f.rateUnit)})`;
  return v;
}

/**
 * A provider's rates for the tokens in and out, as its rate facts give them: short ("$0.15 in,
 * $0.60 out per 1M tokens") and whole ("$0.15 per 1M input tokens, $0.60 per 1M output tokens");
 * null unless both are known, in one USD unit.
 */
export function ratesText(input, output) {
  const [a, b] = [plain(input?.value), plain(output?.value)];
  const per = /^USD per (\S+) (.+)$/.exec(input?.unit ?? '');
  if (!per || output?.unit !== input.unit || typeof a !== 'number' || typeof b !== 'number')
    return null;
  const [, n, what] = per;
  // "per 1M tokens" wraps as one: never "tokens" alone on a line of its own.
  return {
    short: `${usdRate(a)} in, ${usdRate(b)} out per\u00a0${n}\u00a0${what}`,
    full: `${usdRate(a)} per ${n} input ${what}, ${usdRate(b)} per ${n} output ${what}`,
  };
}

/**
 * A value as a newcomer reads it: the parenthetical notes and the explanation after a dash go
 * (they stay in the source popover), the first letter capitalised. "yes — chat assistant (listed
 * on the plan page)" → "Yes"; "not published (pricing matrix …)" → "Not published".
 */
export function plainValue(text) {
  if (text == null) return null;
  let s = String(text);
  for (let prev = ''; prev !== s;) {
    prev = s;
    s = s.replace(/\s*\([^()]*\)/g, '');
  }
  s = s.split(/\s+[—–]\s+/)[0].trim();
  // Number formats are written in capitals (FP4, BF16, MXFP4), never "Fp4".
  s = s.replace(/\b(?:mx|nv)?(?:fp|bf|int)\d+\b/gi, (w) => w.toUpperCase());
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : null;
}

/**
 * The "good for" line: whether the option is stated to cover the need the person named, from
 * its `need_<id>` fact; `forNeed` is the need in words ("for help with writing and emails").
 * null when no need was stated or the option has no fact for it.
 */
export function goodFor(cand, need, forNeed) {
  const f = need ? cand.facts?.find((x) => x.key === `need_${need}`) : null;
  if (!f) return null;
  const what = forNeed ?? `for ${String(f.label ?? need).toLowerCase()}`;
  const v = plainValue(factValue(f));
  if (v && /^yes\b/i.test(v)) return { text: `Good ${what}`, fact: f };
  if (v && /^no\b/i.test(v)) return { text: `Not ${what}`, fact: f };
  return { text: `Not confirmed ${what}`, fact: f };
}

/** The line under a candidate's title: its own subtitle, else its vendor when that adds words. */
export const subtitleOf = (cand) =>
  cand.subtitle ?? (cand.vendor && cand.vendor !== cand.title ? cand.vendor : null);

// A cost's basis given as a short code (the route's words are preferred when it has them).
const BASIS_WORD = {
  usage: 'at your requests and tokens',
  hours: 'at your hours a month',
  electricity: 'electricity at your use',
  hardware: 'hardware price',
  annual: 'paid for the year up front',
};
export const basisOf = (b) => (b ? (BASIS_WORD[b] ?? b) : '');

// Unknowns some records name by their input's key: in words, never the raw key.
const UNKNOWN_WORD = {
  requestsPerDay: 'requests per day',
  inputTokens: 'input tokens per request',
  outputTokens: 'output tokens per request',
  inputRate: 'input price',
  outputRate: 'output price',
  cachedInputRate: 'cached input price',
  cacheCharges: 'cache write and storage charges',
  hoursPerMonth: 'hours a month',
  market: 'price for your market',
  share: 'share of the work',
};
export const unknownWord = (u) => UNKNOWN_WORD[u] ?? String(u);

// What a monthly figure is: a published fee (a plan's price, a year paid up front) is shown as
// published; anything worked out from use, hours or power at an average tariff is an estimate.
const FEE_BASIS = new Set(['plan', 'annual']);
/** Whether a cost is an estimate (worked out from assumed use, hours or power), not a fee. */
export const estimated = (mc) =>
  mc?.estimate === true || (mc?.basisCode != null && !FEE_BASIS.has(mc.basisCode));
/**
 * A cost's figure as every screen and the voice show it (D-7): a fee exactly as published, an
 * estimate to two or three significant figures (units.js approx: $1,254.05 → $1,250).
 */
export const costFigure = (mc, amount = mc?.amount) =>
  (estimated(mc) ? approx : money)(amount, mc?.currency ?? 'USD');
/** When a store's price was read, said beside it ("as of 8 Dec 2026"); '' without a date. */
export const asOfText = (x) => (x?.asOf ? `as of ${dayText(x.asOf)}` : '');
/** Whether an upfront figure is rounded: a total over several units, an estimate, or a store's
 * price read on a date (`asOf`, D-4: the store moves it, so its cents are not news). */
const upfrontRounded = (up) => Number(up?.nodes) > 1 || Boolean(up?.estimate || up?.asOf);
/** An amount paid up front: one unit's undated price as listed, else rounded (upfrontRounded). */
export const upfrontFigure = (up) =>
  (upfrontRounded(up) ? approx : money)(up?.amount, up?.currency ?? 'USD');
/**
 * A server's month with its colocation rent (D-2): energy plus the rent's published range, as a
 * range ("$2,340–$3,980"); null for a month without rent.
 */
export const monthRangeFigure = (mc) =>
  mc?.total
    ? `${approx(mc.total.low, mc.currency ?? 'USD')}–${approx(mc.total.high, mc.currency ?? 'USD')}`
    : null;
/**
 * What a month with rent holds, in words, as every screen labels it: its energy and the colocation
 * rent, the rent's published range with it unless `withRange` is false (a row or the gauge, where
 * the month's own range stands beside it): "energy about $998 + colocation rent $1,330–$2,970".
 */
export const rentPartsText = (mc, withRange = true) =>
  `energy ${mc.upper ? 'up to' : 'about'} ${approx(mc.amount, mc.currency ?? 'USD')} + colocation rent${withRange ? ` ${approx(mc.rent.low, 'USD')}–${approx(mc.rent.high, 'USD')}` : ''}`;
const rentSub = (mc) => `Energy${rentPartsText(mc).slice('energy'.length)} (${mc.rent.basis})`;
/** What is left out of a monthly figure on purpose (a hardware purchase paid up front). */
const excludeText = (x) =>
  `${x.label ?? 'hardware purchase'} (${x.amount != null ? `${(x.asOf ? approx : money)(x.amount, x.currency ?? 'USD')} ${x.when ?? 'up front'}${x.asOf ? `, ${asOfText(x)}` : ''}` : x.quote ? 'quote required' : 'price unknown'})`;

/**
 * A price read from models.dev community data, labelled with the day models.dev last updated it
 * ("community price, 15 Jul 2026", D-5), from its rate facts or cost sources; null for a price
 * from the vendor's own sheet.
 */
export function communityPriceText(rows) {
  const row = (rows ?? []).find((s) => s?.status === 'community');
  if (!row) return null;
  const at = /last_updated (\d{4}-\d{2}-\d{2})/.exec(row.note ?? '')?.[1];
  return `community price, ${at ? dayText(at) : 'date not stated'}`;
}

/** The days from `first` to `last`, as short as they read: "8 Dec 2026", "2–8 Dec 2026". */
export function daysText(first, last) {
  const [a, b] = [dayText(first), dayText(last ?? first)];
  if (!a || a === b) return b ?? a;
  if (!b) return a;
  const [d1, ...m1] = a.split(' ');
  const [d2, ...m2] = b.split(' ');
  return m1.join(' ') === m2.join(' ') ? `${d1}–${d2} ${m2.join(' ')}` : `${a} – ${b}`;
}
/**
 * A measured speed (a provider's `tps` fact from the Hugging Face router) with its spread and
 * dates (r9 D-6): short ("84–216 tok/s, measured 2–8 Dec 2026", or "158 tok/s, measured 2 Dec
 * 2026" from one reading), whole, and its parts (`range` "84–216 tok/s", `when` "2–8 Dec 2026");
 * null without a value.
 */
export function measuredSpeedText(f) {
  if (!Number.isFinite(f?.value)) return null;
  const [lo, hi, mid] = [f.low ?? f.value, f.high ?? f.value, f.value].map(Math.round);
  const when = daysText(f.first ?? f.checked, f.checked);
  const on = when ? `, measured ${when}` : ', measured';
  const n = f.readings ?? 1;
  const range = lo === hi ? `${mid} tok/s` : `${lo}–${hi} tok/s`;
  return {
    range,
    when,
    short: `${range}${on}`,
    full:
      lo === hi
        ? `${mid} tokens/s${on}`
        : `${lo} to ${hi} tokens/s over ${n} readings${on} (median ${mid})`,
  };
}
/**
 * A free tier as shown beside the paid price (D-4): "$0 on the free tier (limits not published;
 * trains on prompts)". Its limits are never published as numbers (D5): past regular use
 * (`ft.beyond`, the requests a day) it is not priced at all, only said to be unlikely to cover it.
 */
export const freeTierText = (ft) =>
  ft.beyond
    ? `free tier: limits not published, unlikely to cover ${ft.beyond.toLocaleString('en-US')} requests a day${ft.trainsOnPrompts ? ' (trains on prompts)' : ''}`
    : `$0 on the free tier (limits not published${ft.trainsOnPrompts ? '; trains on prompts' : ''})`;
/** The words an energy month at full power around the clock carries (D6): an upper bound. */
export const UPPER_ENERGY = 'energy at full power around the clock, an upper bound';
/**
 * A cost (costText) as one figure: the month, or with a free tier "$0 on the free tier (trains on
 * prompts) or $2.40/month paid", the free way first.
 */
export const costFigureText = (cost) =>
  cost.free
    ? `${cost.free} or ${cost.main}${cost.period ?? ''} paid`
    : `${cost.main}${cost.period ?? ''}`;
/**
 * The cost at this use as words: `main` (the figure or "unknown"), `period`, `sub` (the basis or
 * the reason), `partial` (a known subtotal with named unknowns), `amount` and `currency` for
 * comparisons, `complete` when a difference may be worded against another complete cost,
 * `community` when its rates are models.dev community data (communityPriceText), `free` when the
 * vendor also has a free tier for it that may cover this use (mc.freeTier, freeTierText), else
 * `freeNote` when it is unlikely to. `upper`: the month is energy at full power around the clock
 * (mc.upper), an upper bound: "up to", never "+" (D6).
 * `mc.excludes` (a purchase paid up front) is always named as not included.
 */
export function costText(mc, market = null) {
  if (market?.unknown)
    return {
      main: 'unknown',
      sub: 'Price for your market unknown',
      unknown: true,
      complete: false,
    };
  if (!mc) return { main: 'unknown', sub: 'No cost found for this use', unknown: true };
  const unknowns = [...new Set((mc.unknowns ?? []).filter(Boolean).map(unknownWord))];
  const excludes = (mc.excludes ?? []).map(excludeText);
  const left = [...excludes, ...unknowns];
  if (mc.amount == null)
    return {
      main: 'unknown',
      sub: unknowns.length
        ? `Unknown: ${unknowns.join(', ')}${excludes.length ? `; also not included: ${excludes.join(', ')}` : ''}`
        : excludes.length
          ? `Not included: ${excludes.join(', ')}`
          : basisOf(mc.basis) || 'No published price',
      basis: basisOf(mc.basis),
      unknown: true,
      complete: false,
    };
  // Usage under a cent still costs something, shown as itself ($0.0057): only a plan fee is $0.
  // A month with colocation rent is a range, energy plus the rent's published range (D-2).
  const range = monthRangeFigure(mc);
  const figure = range ?? costFigure(mc);
  // An intro price: its last day and the regular month after it, always beside the figure.
  const then =
    mc.promo && mc.regular?.amount != null
      ? `intro price until ${dayText(mc.promo.until)}, then ${costFigure(mc, mc.regular.amount)}${mc.partial || unknowns.length ? '+' : ''}/month`
      : null;
  const community = communityPriceText(mc.sources);
  const free = mc.freeTier && !mc.freeTier.beyond ? freeTierText(mc.freeTier) : null;
  const freeNote = mc.freeTier?.beyond ? freeTierText(mc.freeTier) : null;
  const offer = planOfferText(mc);
  const upper = mc.upper === true;
  const lead = [upper ? `Upper bound: ${UPPER_ENERGY}` : null, freeNote].filter(Boolean);
  if (mc.partial || unknowns.length)
    return {
      main: upper ? (range ?? `up to ${figure}`) : `${figure}+`,
      period: '/month',
      sub: `${lead.length ? `${lead.join('; ')}. ` : ''}${range ? `${rentSub(mc)}; not` : 'Known so far; not'} included: ${left.length ? left.join(', ') : 'some costs'}`,
      basis: basisOf(mc.basis),
      billing: billingText(mc),
      partial: !upper,
      ...(upper ? { upper: true } : {}),
      amount: range ? mc.total.low : mc.amount,
      ...(range ? { high: mc.total.high } : {}),
      currency: mc.currency,
      complete: false,
      ...(offer ? { offer } : {}),
      ...(then ? { then } : {}),
      ...(community ? { community } : {}),
      ...(free ? { free } : {}),
      ...(freeNote ? { freeNote } : {}),
    };
  return {
    main: upper && !range ? `up to ${figure}` : figure,
    period: '/month',
    sub: `${lead.length ? `${lead.join('; ')}. ` : ''}${excludes.length ? `Not included: ${excludes.join(', ')}` : basisOf(mc.basis)}`,
    basis: basisOf(mc.basis),
    billing: billingText(mc),
    amount: mc.amount,
    currency: mc.currency,
    // A monthly figure that leaves a purchase out is complete as a month, never as a total.
    complete: true,
    ...(upper ? { upper: true } : {}),
    ...(offer ? { offer } : {}),
    ...(then ? { then } : {}),
    ...(community ? { community } : {}),
    ...(free ? { free } : {}),
    ...(freeNote ? { freeNote } : {}),
  };
}

// What a hardware price buys, so two prices are compared only when they buy the same thing.
const COVERS_WORD = {
  gpu: 'graphics card only; the rest of the computer is extra',
  system: 'the whole computer',
};
/**
 * What a price covers: `up.scope` ('gpu' | 'system' | 'nodes'), else read from its basis words
 * ("graphics card only"). null when it does not say.
 */
export function priceScope(up) {
  if (!up) return null;
  if (up.scope) return up.scope;
  if (up.basisCode === 'hardware' && up.nodes != null) return 'nodes';
  const b = `${up.basis ?? ''}`;
  if (/graphics card only|card only/i.test(b)) return 'gpu';
  if (/online store|marketplace|laptop|computer|mini|studio|macbook/i.test(b)) return 'system';
  return null;
}
/** Whether two prices buy the same kind of thing (a difference may then be worded). */
export const comparablePrice = (a, b) => {
  const x = priceScope(a);
  return x != null && x === priceScope(b);
};

/** Upfront cash: none, a figure, or unknown with its basis; `covers` says what it buys. */
export function upfrontText(up) {
  if (up == null) return { main: 'none', sub: 'Nothing to buy up front', none: true };
  const scope = priceScope(up);
  const covers =
    scope === 'nodes'
      ? `${up.nodes} ${up.nodes === 1 ? 'server' : 'servers'}, as listed`
      : (COVERS_WORD[scope] ?? null);
  if (up.amount == null)
    return {
      main: 'unknown',
      sub: up.quote ? 'Quote required' : basisOf(up.basis) || 'No published price',
      unknown: true,
      covers,
      scope,
    };
  const asOf = asOfText(up);
  return {
    main: upfrontFigure(up),
    sub: [
      basisOf(up.basis),
      covers && !basisOf(up.basis).includes(covers) ? covers : null,
      asOf || null,
    ]
      .filter(Boolean)
      .join('; '),
    amount: up.amount,
    currency: up.currency,
    complete: true,
    // A rounded figure is said as one ("about $222,000"), with the date a store price was read.
    about: upfrontRounded(up),
    asOf,
    covers,
    scope,
  };
}

/**
 * A server to buy, as a shortlist row says it: the price up front (rounded, with the date the
 * store's price was read, D-4), the cash over the years the purchase is read over (the price plus
 * the month's known cost, colocation rent as its published range; "+" while part of the month is
 * not known), and the month (`month`: energy and colocation rent, a range, its energy part named
 * as every screen names it, D-2; null without rent). null for anything that is not a purchase.
 */
export function purchaseText(cand) {
  if (cand?.kind !== 'system' || !cand.upfront) return null;
  const up = upfrontText(cand.upfront);
  const t = cand.threeYear;
  const mc = cand.monthlyCost;
  const plus = t?.partial ? '+' : '';
  const range = monthRangeFigure(mc);
  return {
    upfront: up.unknown
      ? `up front: ${up.sub.toLowerCase()}`
      : `${up.about ? 'about ' : ''}${up.main} up front${up.asOf ? ` (${up.asOf})` : ''}`,
    total:
      t?.low != null && t?.high != null && t.high !== t.low
        ? `${moneyOverYears(t.low, t.currency)}–${moneyOverYears(t.high, t.currency)}${plus} over ${t.years} years`
        : t?.amount != null
          ? `${moneyOverYears(t.amount, t.currency)}${plus} over ${t.years} years`
          : null,
    month: range
      ? `${range}${!mc.upper && (mc.partial || mc.unknowns?.length) ? '+' : ''}/month: ${rentPartsText(mc, false)}`
      : null,
  };
}

/** A link's host ("chatgpt.com"), without "www."; null for a bad URL. */
export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

// Brands whose site is not named after the company (claude.com is Anthropic's).
const BRAND_HOSTS = {
  anthropic: ['claude.com', 'claude.ai'],
  openai: ['chatgpt.com'],
  xai: ['grok.com', 'x.ai'],
  azure: ['microsoft.com'],
  moonshot: ['kimi.ai', 'kimi.com'],
  oci: ['oracle.com'],
  watsonx: ['ibm.com'],
};
// Name words that say what a company sells, not who it is ("Fireworks AI (serverless)"), and
// host labels that say what a page is ("docs", "console").
const GENERIC_WORD = new Set(
  'ai cloud compute inference model models apis api serverless the labs tier developer pay per token gpu gpus generative'.split(
    ' ',
  ),
);
const GENERIC_LABEL = new Set('www docs console platform app api dev help support'.split(' '));

/**
 * Whether a host is the company's own: a word of its name in the host ("ai.google.dev" for
 * Google, "docs.coreweave.com" for CoreWeave), a host label in its name ("console.groq.com" for
 * GroqCloud), or a brand site of it (BRAND_HOSTS).
 */
export function hostIsVendors(host, vendor) {
  if (!host || !vendor) return false;
  const flat = host.toLowerCase().replace(/[^a-z0-9.]/g, '');
  const joined = flat.replace(/\./g, '');
  const words = String(vendor)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !GENERIC_WORD.has(w));
  const whole = String(vendor)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const labels = flat
    .split('.')
    .slice(0, -1)
    .filter((l) => l.length >= 3 && !GENERIC_LABEL.has(l));
  const brands = [whole, ...words].flatMap((w) => BRAND_HOSTS[w] ?? []);
  return (
    words.some((w) => joined.includes(w)) ||
    labels.some((l) => whole.includes(l)) ||
    (whole.length >= 3 && joined.includes(whole)) ||
    brands.some((b) => flat === b || flat.endsWith(`.${b}`))
  );
}

/**
 * What a candidate's start link opens, as its accessible name says after "Open <host>" (D-8):
 * "the official site of X" only when the host is X's own; the Hugging Face router page that
 * reaches a provider; else the page on that host for X (a marketplace listing, a reseller).
 */
export function startLinkName(cand) {
  const who = cand?.vendor ?? cand?.title ?? '';
  const host = hostOf(cand?.start?.url);
  // "Crusoe · 8 × L40S" already names its company: said once, as the subject.
  const named = cand?.title?.startsWith(who) ? cand.title : who;
  const forWhat = cand?.title && !cand.title.startsWith(who) ? `, for ${cand.title}` : '';
  if (cand?.start?.via === 'hf-router')
    return `the Hugging Face router page for ${named}${forWhat}`;
  if (hostIsVendors(host, who)) return `the official site of ${who}${forWhat}`;
  return `a page on ${host} for ${named}${forWhat}`;
}

// Privacy enums as words ("user_choice" → "your choice in settings").
const PRIVACY_WORD = {
  on: 'on by default',
  off: 'off by default',
  user_choice: 'your choice in settings',
  none: 'none',
  unknown: 'not published',
  kept: 'kept by the provider',
  local: 'on your machine',
};
/** A privacy field as words: a plain value, or a fact object's value ("inferred" said so). */
function fieldText(v) {
  const x = plain(v);
  if (x == null || x === '' || typeof x === 'object') return null;
  const w = PRIVACY_WORD[x] ?? String(x).replace(/_/g, ' ');
  return v?.status === 'inferred' ? `${w} (inferred)` : w;
}
/** Training and retention as short lines ("Training: off", "Kept: 30 days"); absent ones left out. */
export function privacyLines(p) {
  return [
    fieldText(p?.trainingDefault) && `Training: ${fieldText(p.trainingDefault)}`,
    fieldText(p?.retention) && `Kept: ${fieldText(p.retention)}`,
  ].filter(Boolean);
}

/**
 * The privacy line: the summary, else composed from who receives the data and the sourced
 * training and retention fields; "unknown" when there is nothing (never a reassurance).
 */
export function privacyText(p, cand = null) {
  if (p?.summary) return p.summary;
  // A server you buy runs where you put it: the seller never receives your data.
  if (cand?.kind === 'system') return 'Stays on the servers you run (the seller gets no data)';
  const to = cand?.vendor && cand.kind !== 'local' ? `Goes to ${cand.vendor}` : null;
  const lines = privacyLines(p).map((l) => l.charAt(0).toLowerCase() + l.slice(1));
  if (!lines.length)
    return to ? `${to}; what happens to it: unknown` : 'Where your data goes: unknown';
  return [to, ...lines]
    .filter(Boolean)
    .join('; ')
    .replace(/^./, (ch) => ch.toUpperCase());
}

/**
 * The card's key facts: the first `n`, in the order the route gives them. A purchase (a server or
 * a computer to buy) leads with what it costs up front, so the price is never below the fold.
 */
export function keyFacts(cand, n = 3) {
  const facts = cand.facts ?? [];
  const up = cand.upfront;
  if (
    !up ||
    (cand.kind !== 'system' && cand.kind !== 'local') ||
    facts.some((f) => f.key === 'upfront')
  )
    return facts.slice(0, n);
  const src = up.sources?.[0] ?? null;
  const lead = {
    key: 'upfront',
    label: 'paid up front',
    value: up.amount ?? null,
    unit: up.amount != null ? (up.currency ?? 'USD') : null,
    source: src?.url ?? null,
    checked: src?.checked ?? null,
    status: up.amount == null ? 'unknown' : (src?.status ?? 'sourced'),
    note: [
      up.quote ? 'quote required' : null,
      cand.nodes != null && up.amount != null && cand.kind === 'system'
        ? `${cand.nodes} × the price per node; not in the monthly cost`
        : 'not in the monthly cost',
    ]
      .filter(Boolean)
      .join('; '),
  };
  return [lead, ...facts.filter((f) => f.key !== 'price' || cand.kind !== 'system')].slice(0, n);
}

/** A fact's sources as a list (one fact cites one URL; a cost may cite several rows). */
export const factSources = (f) =>
  f?.source
    ? [
        {
          label: f.label,
          url: f.source,
          checked: f.checked,
          status: f.status,
          note: f.note,
          ...(f.history ? { history: f.history } : {}),
        },
      ]
    : [];
export const costSources = (x) => (x?.sources ?? []).filter((s) => s?.url);
/**
 * A plan's billing terms in words, the one its figure is billed on first, each per seat where the
 * plan bills per seat: "$25.20/seat/month billed monthly; $18/seat/month billed annually,
 * first-year promo until 31 Dec 2026, list $21". A promotion is said on its term (D-6). '' when
 * the data states no terms (free plans, other markets).
 */
export const termText = (t, currency) => {
  const base = `${t.promo?.upTo ? 'from ' : ''}${money(t.value, currency)}/${t.perSeat ? 'seat/' : ''}month ${t.label}${t.promoText ? `, ${t.promoText}` : ''}`;
  const cp = t.conditionalPromo;
  if (!cp) return base;
  const per = `${cp.upTo ? 'from ' : ''}${money(cp.value, currency)}/${t.perSeat ? 'seat/' : ''}month`;
  return `${base}; new ${cp.product} customers: ${per}${cp.promoText ? ` (${cp.promoText})` : ''}`;
};
export const billingText = (mc) =>
  (mc?.terms ?? []).map((t) => termText(t, mc.currency)).join('; ');

/**
 * A plan's promotional totals derived from its calculated billing term (`t.promo`, or
 * `t.conditionalPromo` while new-customer eligibility is unknown): regular monthly price label,
 * introductory monthly total (with the capped seat split when applicable) and first-year estimate.
 * null when no active or conditional promotion exists on the plan's terms.
 */
export function planOfferText(mc) {
  const term = (mc?.terms ?? []).find((t) => t.promo || t.conditionalPromo);
  if (!term) return null;
  const p = term.promo ?? term.conditionalPromo;
  const conditional = !term.promo;
  const currency = mc.currency ?? 'USD';
  const from = p.upTo ? 'from ' : '';
  const introAmount = conditional ? p.amount : term.amount;
  const yearAmount = conditional ? p.yearAmount : term.yearAmount;
  const introValue = conditional ? p.value : term.value;
  const listValue = conditional ? p.list : term.list;
  const units = term.units ?? 1;
  const rest = units - p.discounted;
  const split =
    units > 1
      ? ` (${p.discounted} × ${money(introValue, currency)}${rest ? ` + ${rest} × ${money(listValue, currency)}` : ''})`
      : '';
  const forTerm = p.term ? ` for the ${p.term}` : '';
  const billed = term.kind !== mc.billedAs && term.label ? ` ${term.label}` : '';
  const intro = `${from}${money(introAmount, currency)}/month`;
  const firstYear = p.months != null ? `${from}${money(yearAmount, currency)}` : null;
  const listYear = mc.amount != null ? `${money(mc.amount * 12, currency)}/year at list` : null;
  const introClause = `introductory total ${intro}${billed}${forTerm}${split}${firstYear ? `; first-year estimate ${firstYear}` : ''}`;
  return {
    conditional,
    regularLabel: 'regular monthly price',
    introAmount,
    yearAmount,
    intro,
    firstYear,
    detail: conditional
      ? `${listYear ? `${listYear}; ` : ''}new ${p.product} customers: ${introClause}`
      : introClause.charAt(0).toUpperCase() + introClause.slice(1),
  };
}
/** The privacy record's source, and each of its fields' own sources when they are facts. */
export function privacySources(p) {
  if (!p) return [];
  const out = [];
  const add = (s) => s.url && !out.some((o) => o.url === s.url) && out.push(s);
  if (p.source)
    add({
      label: 'Privacy terms',
      url: p.source,
      checked: p.checked,
      status: /inferred/i.test(`${p.summary ?? ''}`) ? 'inferred' : 'sourced',
    });
  for (const [field, label] of [
    ['trainingDefault', 'Training default'],
    ['retention', 'Retention'],
    ['optOut', 'Opt-out'],
  ]) {
    const f = p[field];
    if (f && typeof f === 'object' && f.source)
      add({ label, url: f.source, checked: f.checked, status: f.status, note: f.note });
  }
  return out;
}

const HOST_SHORT = { community: 'marketplace host', datacenter: "cloud's own data center" };
const HOST_FULL = {
  community:
    'a marketplace host (community cloud): a third party lists its machine on the cloud; hardware and reliability vary by host',
  datacenter: "the cloud's own data center",
};
/**
 * A rental's Host line (marketplace offers: who runs the machine, its stock and how old the price
 * is) or Price line (a cloud's list price: how old its check is), from cand.offer (providers.js).
 * A marketplace price seen more than a few days ago may be gone; an offer whose price was already
 * old at the last price refresh (`stale`) is listed after the fresher ones and says so.
 */
export function rentalHostText(cand) {
  const o = cand?.offer;
  if (!o) return null;
  // One local date format everywhere (DE-7); a marketplace price also says the time it was seen.
  const day = dayText(o.checkedAt);
  const at =
    day && o.marketplace && /T/.test(String(o.checkedAt))
      ? `${day}, ${TIME_HERE.format(Date.parse(o.checkedAt))}`
      : day;
  const stock =
    o.stock == null
      ? 'stock unknown'
      : o.stock === 'not published'
        ? 'stock not published'
        : `${o.stock} stock`;
  // A marketplace price moves by the hour: seen once, unverified (offers.js UC_UNVERIFIED). Its
  // date as a date, never "today": the page may be read days after the price was fetched.
  const age =
    (day == null ? 'price date unknown' : `price ${o.marketplace ? 'seen' : 'checked'} ${day}`) +
    (o.marketplace ? ', unverified' : '') +
    (o.mayBeGone ? ', may be gone' : '');
  const staleWords = o.stale
    ? '; it was already old at the last price refresh, so it is listed after fresher offers'
    : '';
  const sources = o.source
    ? [
        {
          label: o.marketplace ? 'offer' : 'price',
          url: o.source,
          checked: localDate(o.checkedAt),
          status: o.marketplace ? 'unverified' : 'sourced',
          ...(o.marketplace ? { note: UC_UNVERIFIED } : {}),
        },
      ]
    : [];
  // What may not hold (low stock, a price that may be gone or was already old): the line's
  // warning, said first (`warn`); `rest` is the line without those words.
  const warn =
    [
      o.marketplace && o.stock === 'low' && 'low stock',
      o.mayBeGone && 'may be gone',
      o.stale && 'price already old at the last refresh',
    ]
      .filter(Boolean)
      .join(' · ') || null;
  const later = o.stale ? '; listed after fresher offers' : '';
  if (!o.marketplace)
    return {
      label: 'Price',
      short: ['list price', age].join(' · '),
      full: `the cloud's published list price, checked ${day ?? 'on an unknown date'}${staleWords}`,
      warn,
      rest: `the cloud's published list price, checked ${day ?? 'on an unknown date'}${later}`,
      stale: o.stale,
      sources,
    };
  const kind = HOST_FULL[o.cloudType] ?? 'host kind unknown';
  const seen = `price seen ${at ?? 'on an unknown date'}, unverified`;
  return {
    label: 'Host',
    short: [HOST_SHORT[o.cloudType] ?? 'host unknown', stock, age].join(' · '),
    full:
      `${kind}; ${stock}; ${seen}` +
      (o.mayBeGone ? ', more than a few days ago, so the offer may no longer be listed' : '') +
      staleWords,
    warn,
    rest:
      `${kind}; ${o.stock === 'low' ? '' : `${stock}; `}${seen}` +
      (o.mayBeGone ? ', more than a few days ago' : '') +
      later,
    stale: o.stale,
    sources,
  };
}

/** The slot a candidate's action sets ("set:hostedPlan:x" → "hostedPlan"). */
export const actionSlot = (action) => /^set:([^:]+):/.exec(action ?? '')?.[1] ?? null;

/** Every source a candidate cites, de-duplicated by URL (the data sheet's footer). */
export function allSources(cand) {
  const out = [];
  const add = (s) => s?.url && !out.some((o) => o.url === s.url) && out.push(s);
  costSources(cand.monthlyCost).forEach(add);
  costSources(cand.upfront).forEach(add);
  for (const f of cand.facts ?? []) factSources(f).forEach(add);
  privacySources(cand.privacy).forEach(add);
  if (cand.hourly?.source)
    add({
      label: 'Hourly rate',
      url: cand.hourly.source,
      checked: cand.hourly.checked,
      status: 'sourced',
    });
  if (cand.license?.source)
    add({
      label: 'Seat price',
      url: cand.license.source,
      checked: cand.license.checked ?? null,
      status: 'sourced',
    });
  for (const f of cand.admin ?? []) factSources(f).forEach(add);
  return out;
}

// Machine-readable sources read as their publisher's name, not a raw API path.
const SOURCE_NAME = [
  [UC.api, `${UC.name} GPU price data (API)`],
  [UC.providersApi, `${UC.name} cloud list (API)`],
  [WATT_RACK.data, `${WATT_RACK.name} colocation price data`],
  [COLOPRICE.data, `${COLOPRICE.name} colocation index data`],
];
export const hostPath = (url) => {
  const named = SOURCE_NAME.find(([prefix]) => prefix && String(url).startsWith(prefix));
  if (named) return named[1];
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/\/$/, '');
    return `${u.hostname.replace(/^www\./, '')}${path.length > 32 ? `${path.slice(0, 31)}…` : path}`;
  } catch {
    return String(url);
  }
};

/**
 * "Show source" button for a number or policy line; the caller keeps the entry under `key`.
 * With no source the popover still opens and says the source is unknown (or how it is derived).
 * `kind` 'more': a row of words cut short, whose popover holds the whole words and makes no
 * claim about a source (an ellipsis, "Show all").
 */
export function sourceButton(key, label, kind = 'source') {
  const more = kind === 'more';
  return (
    `<button type="button" class="src-b" data-src="${esc(key)}" aria-haspopup="dialog" aria-expanded="false" aria-label="${esc(`${more ? 'Show all' : 'Show source'}: ${label}`)}" data-tip="${more ? 'Show all' : 'Show source'}">` +
    (more
      ? `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path style="stroke-width:2.4" d="M3.5 8h.01M8 8h.01M12.5 8h.01"/></svg>`
      : `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.5 9.5l3-3M7 4.6l1.2-1.2a2.6 2.6 0 013.7 3.7L10.7 8.3M9 11.4l-1.2 1.2a2.6 2.6 0 01-3.7-3.7L5.3 7.7"/></svg>`) +
    `</button>`
  );
}

// The price fields a history entry names, for a source row that covers several prices.
const HISTORY_FIELD = { input: 'input', cachedInput: 'cached input', output: 'output' };
/**
 * LiteLLM's earlier prices for a source row ([{ field, text, url }], offers.priceHistory) as one
 * line of text, each with a link to the LiteLLM commit where today's price landed. The price is
 * named unless the row's label already names it ('Input', 'Cached input', 'Output').
 */
function historyLine(history, label) {
  if (!history?.length) return '';
  const named = history.length === 1 && /input|output/i.test(label ?? '');
  const parts = history.map(
    (h) =>
      (named ? '' : `${esc(HISTORY_FIELD[h.field] ?? h.field)} `) +
      esc(h.text) +
      (h.url
        ? ` <a href="${esc(h.url)}" target="_blank" rel="noopener noreferrer">change<span class="src-sr"> in LiteLLM (opens in a new tab)</span></a>`
        : ''),
  );
  return `<p class="src-note src-hist"><b>Price history:</b> ${parts.join('; ')}</p>`;
}

/**
 * A popover's sources as rows, one per page cited (S-2): sources citing the same URL share one
 * row ({ url, items, parts }) in their first one's place; `parts` splits its items by the day
 * checked, the status and the day a price is from ([{ checked, status, priceDate, items }]), one
 * when they agree. A source without a URL keeps a row of its own.
 */
export function sourceRows(sources) {
  const rows = [];
  const byUrl = new Map();
  for (const s of sources) {
    let row = s.url && byUrl.get(s.url);
    if (!row) {
      row = { url: s.url, items: [], parts: [] };
      rows.push(row);
      if (s.url) byUrl.set(s.url, row);
    }
    row.items.push(s);
    const priceDate = s.priceDate ?? null;
    const part = row.parts.find(
      (p) => p.checked === s.checked && p.status === s.status && p.priceDate === priceDate,
    );
    if (part) part.items.push(s);
    else row.parts.push({ checked: s.checked, status: s.status, priceDate, items: [s] });
  }
  return rows;
}

/**
 * The figures one row backs, as one line: a lead every label shares is said once
 * ("colocation: Psychz Networks: Full cabinet (42U); Half cabinet (20U)").
 */
export function rowLabel(items) {
  const labels = [...new Set(items.map((s) => s.label).filter(Boolean))];
  if (labels.length < 2) return labels[0] ?? '';
  const parts = labels.map((l) => l.split(': '));
  let lead = 0;
  while (parts.every((p) => p.length > lead + 1 && p[lead] === parts[0][lead])) lead += 1;
  const rest = parts.map((p) => p.slice(lead).join(': ')).join('; ');
  return lead ? `${parts[0].slice(0, lead).join(': ')}: ${rest}` : rest;
}

/**
 * The source popover: one per page. `open(button, entry)` shows `entry` ({ title, value, sources:
 * [{ label, url, checked, status, note }] }) beside the button and moves focus into it; Escape,
 * the close button or a click outside closes it and returns focus to the button.
 */
export function createSourcePop(doc = document) {
  const pop = doc.createElement('div');
  pop.className = 'src-pop';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-modal', 'false');
  pop.hidden = true;
  const titleId = `src-pop-${Math.random().toString(36).slice(2, 8)}`;
  pop.setAttribute('aria-labelledby', titleId);
  doc.body.append(pop);
  let owner = null;

  function place() {
    if (!owner?.isConnected) return;
    const r = owner.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const vw = doc.documentElement.clientWidth;
    const vh = doc.documentElement.clientHeight;
    let left = r.left + r.width / 2 - pw / 2;
    left = Math.max(8, Math.min(vw - pw - 8, left));
    let top = r.bottom + 8;
    if (top + ph > vh - 8) top = Math.max(8, r.top - ph - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function close({ focus = true } = {}) {
    if (pop.hidden) return;
    pop.hidden = true;
    const b = owner;
    owner = null;
    b?.setAttribute('aria-expanded', 'false');
    if (focus && b?.isConnected) b.focus({ preventScroll: true });
  }

  function open(button, entry) {
    if (owner === button && !pop.hidden) return close();
    owner?.setAttribute('aria-expanded', 'false');
    owner = button;
    const list = entry.sources?.length
      ? sourceRows(entry.sources)
          .map(({ url, items, parts }) => {
            const label = (of) => {
              const words = entry.sources.length > 1 ? rowLabel(of) : '';
              return words ? `<p class="src-l">${esc(words)}</p>` : '';
            };
            // A price's own date (a maker's launch) is said apart from the day it was checked (D7).
            const checks = (p) =>
              `<dl class="src-dl">` +
              (p.priceDate ? `<dt>Price dated</dt><dd>${esc(dayText(p.priceDate))}</dd>` : '') +
              `<dt>Checked</dt><dd>${esc(dayText(p.checked) ?? 'unknown')}</dd>` +
              `<dt>Status</dt><dd data-status="${esc(p.status ?? 'unknown')}">${esc(statusWord(p.status))}</dd></dl>`;
            const link = `<a class="src-a" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(hostPath(url))}<span class="src-sr"> (opens in a new tab)</span></a>`;
            const notes = [...new Set(items.map((s) => s.note).filter(Boolean))];
            const history = new Set(
              items.map((s) => historyLine(s.history, items.length > 1 ? null : s.label)),
            );
            // One check for the page: what it backs, the link, the check. Checked apart (another
            // day, another status): the link, then each check under what it backs.
            return (
              `<li class="src-row">` +
              (parts.length === 1
                ? label(items) + link + checks(parts[0])
                : link + parts.map((p) => label(p.items) + checks(p)).join('')) +
              notes.map((n) => `<p class="src-note">${esc(n)}</p>`).join('') +
              [...history].join('') +
              `</li>`
            );
          })
          .join('')
      : entry.derived
        ? `<li class="src-row"><p class="src-note"><b>Worked out here, not quoted:</b> ${esc(entry.derived)}</p></li>`
        : entry.words
          ? ''
          : `<li class="src-row"><p class="src-note">Source unknown: no source URL and check date for this figure, so treat it as unknown.</p></li>`;
    pop.innerHTML =
      `<div class="src-head"><p class="src-t" id="${titleId}">${esc(entry.title)}</p>` +
      `<button type="button" class="src-x" aria-label="Close source">×</button></div>` +
      (entry.value ? `<p class="src-v">${esc(entry.value)}</p>` : '') +
      (list ? `<ul class="src-list" role="list">${list}</ul>` : '') +
      (entry.derived && entry.sources?.length
        ? `<p class="src-note"><b>Worked out here:</b> ${esc(entry.derived)}</p>`
        : '');
    pop.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    fit();
    place();
    (pop.querySelector('a') ?? pop.querySelector('.src-x')).focus({ preventScroll: true });
  }

  // The popover never scrolls as it opens (S-2): the rows that don't fit wait behind "Show n more
  // sources", the last ones first. Shown on request, they may scroll it.
  function fit() {
    const rows = [...pop.querySelectorAll('.src-list > .src-row')];
    if (rows.length < 2 || pop.scrollHeight <= pop.clientHeight) return;
    const more = doc.createElement('button');
    more.type = 'button';
    more.className = 'src-more';
    pop.querySelector('.src-list').after(more);
    let shown = rows.length;
    do {
      rows[--shown].hidden = true;
      const n = rows.length - shown;
      more.textContent = `Show ${n} more source${n === 1 ? '' : 's'}`;
    } while (shown > 1 && pop.scrollHeight > pop.clientHeight);
  }

  pop.addEventListener('click', (e) => {
    if (e.target.closest('.src-x')) return close();
    const more = e.target.closest('.src-more');
    if (!more) return;
    const first = pop.querySelector('.src-list > .src-row[hidden]');
    for (const row of pop.querySelectorAll('.src-list > .src-row[hidden]')) row.hidden = false;
    first?.querySelector('a')?.focus();
    more.remove();
    place();
  });
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  doc.addEventListener(
    'pointerdown',
    (e) => {
      if (!pop.hidden && !pop.contains(e.target) && !owner?.contains(e.target))
        close({ focus: false });
    },
    true,
  );
  pop.addEventListener('focusout', (e) => {
    if (
      !pop.hidden &&
      e.relatedTarget &&
      !pop.contains(e.relatedTarget) &&
      e.relatedTarget !== owner
    )
      close({ focus: false });
  });
  addEventListener('resize', place, { passive: true });
  doc.addEventListener('scroll', place, { capture: true, passive: true });

  return { open, close, isOpenFor: (b) => owner === b && !pop.hidden };
}

let shared = null;
/** The page's one source popover (created on first use). */
export const sourcePop = () => (shared ??= createSourcePop());

// ---------- teams, regulated data, on-prem and hybrid (phase 3) ----------
// Requirements are worded as what a buyer must have; outcomes as what the vendor states, never as
// a verdict ("compliant", "approved", "safe" are not words this tool uses).

/**
 * The requirements that apply: the ones stated, plus those the data class implies (offers.js:
 * health data needs a signed BAA even when nobody named it).
 */
export const wantedRequirements = (routes) => [
  ...new Set([...(routes?.requirements ?? []), ...impliedRequirements(routes?.dataClass)]),
];
/** A requirement key in words. */
export const REQ_WORD = {
  sso: 'Single sign-on (SSO)',
  scim: 'Automatic user provisioning (SCIM)',
  audit_logs: 'Audit logs',
  retention_controls: 'Retention controls',
  residency_us: 'Data stored in the US',
  residency_eu: 'Data stored in the EU',
  baa: 'Signed health-data agreement (BAA)',
  no_training: 'Not used to train models',
  dpa: 'Data processing agreement (DPA)',
  fedramp_moderate: 'FedRAMP Moderate',
};
export const reqWord = (req) => REQ_WORD[req] ?? String(req ?? '').replace(/_/g, ' ');

/** The admin/compliance fact that is the evidence for a requirement. */
const REQ_FACT = {
  residency_us: 'residency',
  residency_eu: 'residency',
  fedramp_moderate: 'fedramp',
};

/** An outcome: its shape (never colour alone), its words and its tone. */
export const OUTCOME = {
  yes: { icon: '✓', word: 'Vendor states it', tone: 'ok' },
  no: { icon: '✗', word: 'Not offered', tone: 'bad' },
  not_confirmed: { icon: '?', word: 'Not confirmed', tone: 'unknown' },
  // Offered by the vendor; the evidence is the agreement once your organisation signs it.
  to_sign: { icon: '✎', word: 'Offered; your organisation signs it', tone: 'unknown' },
};

/** A `meets` entry ('yes' | 'no' | 'not_confirmed', or { outcome, note, fact }) as one shape. */
export function outcomeOf(entry) {
  const outcome = typeof entry === 'string' ? entry : (entry?.outcome ?? null);
  const obj = entry && typeof entry === 'object' ? entry : null;
  return {
    outcome: OUTCOME[outcome] ? outcome : 'not_confirmed',
    note: obj?.note ?? null,
    factKey: obj?.fact ?? null,
  };
}

/**
 * A candidate's requirement checklist: one row per stated requirement (every requirement the
 * plan has an answer for when none was stated), each with its outcome, its note and the fact
 * behind it. The plan's own rows (offers.js teamPlansFor `requirements`) win: they also carry the
 * requirements a data class implies (health data → a BAA). A requirement the plan has no answer
 * for is "not confirmed", never met.
 */
export function requirementRows(cand, requirements = []) {
  const meets = cand?.meets ?? null;
  const own = Array.isArray(cand?.requirements) ? cand.requirements : null;
  if (!meets && !own) return [];
  const keys = [
    ...new Set([
      ...(requirements?.length ? requirements : Object.keys(meets ?? {})),
      ...(own ?? []).filter((r) => r.implied || !requirements?.length).map((r) => r.key),
    ]),
  ];
  return keys.map((req) => {
    const row = own?.find((r) => r.key === req) ?? null;
    const o = row
      ? { outcome: OUTCOME[row.outcome] ? row.outcome : 'not_confirmed', note: row.note ?? null }
      : outcomeOf(meets?.[req]);
    const key = o.factKey ?? REQ_FACT[req] ?? req;
    const fact =
      (row?.source ? row : null) ??
      (cand.admin ?? []).find((f) => f.key === key || f.key === req) ??
      null;
    return {
      req,
      label: `${reqWord(req)}${row?.implied ? ' (needed for this data)' : ''}`,
      ...o,
      ...OUTCOME[o.outcome],
      fact,
      implied: Boolean(row?.implied),
    };
  });
}

/** A requirement row as an evidence item: met (the vendor's statement) or missing (and why). */
function evidenceItem(r, kind) {
  if (kind === 'met') return { ...(r.fact ?? {}), req: r.req, label: reqWord(r.req), note: r.note };
  return {
    req: r.req,
    label: reqWord(r.req),
    outcome: r.outcome === 'yes' ? 'not_confirmed' : r.outcome,
    why:
      r.note ??
      (r.outcome === 'no'
        ? 'The vendor states it is not offered on this plan.'
        : 'No published statement found.'),
    source: r.fact?.source ?? null,
    checked: r.fact?.checked ?? null,
  };
}

/** The engine's reason codes for missing evidence, in words. */
const WHY_WORD = {
  not_offered: 'The vendor states it is not offered for this option.',
  not_confirmed: 'No published statement confirms it for this option.',
  signature: 'Offered, but only with an agreement your organisation signs.',
  no_record: 'No vendor record for this option.',
  own_controls: 'Depends on how your organisation configures and runs it.',
  no_candidate: 'No option chosen yet.',
};

/** Evidence lists may name requirements by key (offers.js); each becomes a full item. */
function evidenceItems(list, cand, kind) {
  return (list ?? []).map((x) => {
    if (typeof x !== 'string')
      return WHY_WORD[x.why]
        ? {
            ...x,
            outcome:
              x.why === 'signature'
                ? 'to_sign'
                : (x.outcome ?? (x.why === 'not_offered' ? 'no' : 'not_confirmed')),
            why: WHY_WORD[x.why],
          }
        : x;
    const r = requirementRows(cand, [x]).find((row) => row.req === x);
    return evidenceItem(r ?? { req: x, outcome: 'not_confirmed', note: null, fact: null }, kind);
  });
}

/**
 * The evidence for a candidate at the stated data class: its own, else the context's when it is
 * the active candidate, else worked out from its requirement rows (met = vendor states it; missing
 * = not offered or not confirmed). An agreement the vendor offers but your organisation has not
 * signed (a DPA, a BAA) is met as a statement and listed under `toSign`, never also as missing.
 * Checklist questions belong to the data class, not the option.
 */
export function evidenceFor(cand, routes) {
  const checklist = routes?.evidence?.checklist ?? [];
  const active = routes?.candidate ?? routes?.shortlist?.[0] ?? null;
  const own =
    cand?.evidence ??
    (routes?.evidence && (!cand || active?.key === cand.key) ? routes.evidence : null);
  if (own) {
    const met = evidenceItems(own.met, cand, 'met');
    const all = evidenceItems(own.missing, cand, 'missing');
    const toSign = all.filter((x) => x.outcome === 'to_sign');
    const signs = new Set(toSign.map((x) => x.req));
    return {
      met: met.map((x) =>
        signs.has(x.req)
          ? {
              ...x,
              toSign: true,
              note: x.note ?? 'offered; it counts once your organisation signs it',
            }
          : x,
      ),
      missing: all.filter((x) => x.outcome !== 'to_sign'),
      toSign,
      checklist: Array.isArray(own.checklist) ? own.checklist : checklist,
    };
  }
  if (!cand?.meets && !cand?.requirements) return null;
  const rows = requirementRows(cand, wantedRequirements(routes));
  return {
    met: rows.filter((r) => r.outcome === 'yes').map((r) => evidenceItem(r, 'met')),
    missing: rows.filter((r) => r.outcome !== 'yes').map((r) => evidenceItem(r, 'missing')),
    toSign: [],
    checklist,
  };
}

/** A data class in words ("health" → "health records"). */
export const DATA_CLASS_WORD = {
  health: 'health records',
  legal: 'privileged legal files',
  public_sector: 'government data',
  eu_personal: 'EU personal data',
  student: 'student records',
  none: 'no restricted data',
  restricted: 'restricted documents',
  public: 'public text',
};
export const dataClassWord = (dc) =>
  dc ? (DATA_CLASS_WORD[dc] ?? String(dc).replace(/_/g, ' ')) : 'data not stated';
/** Whether a data class is a restricted one (the "don't share records here" line applies). */
export const restrictedClass = (dc) => Boolean(dc) && dc !== 'none' && dc !== 'public';
export const NO_RECORDS =
  'Don’t paste or upload real records here: only the kind of data is needed, never the data itself.';

const n0 = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 0 });
const n1 = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 1 });
const n2 = (x) => Number(x).toLocaleString('en-US', { maximumFractionDigits: 2 });
const amountOf = (v) => (v && typeof v === 'object' ? (v.amount ?? v.value ?? null) : v);

/**
 * License cost in words: seats × price per seat = a month. Seats are accounts, not people using
 * it at the same moment. A plan billed per subscription shows its own price per subscription; a
 * free plan reads $0 as its stated price; an unknown price stays unknown (never "= $0").
 */
export function licenseText(l, currency = 'USD') {
  if (!l) return null;
  const seats = l.seats ?? null;
  const monthly = amountOf(l.monthly);
  const units = l.billedSeats ?? seats ?? 1;
  // No per-seat price: a flat subscription's price per account, worked out from its total.
  const flat = amountOf(l.perSeat) == null && monthly != null && units > 0;
  const per = flat ? monthly / units : amountOf(l.perSeat);
  const cur = l.currency ?? l.perSeat?.currency ?? l.monthly?.currency ?? currency;
  const seatWord =
    seats == null ? 'seats not stated' : `${n0(seats)} ${Number(seats) === 1 ? 'seat' : 'seats'}`;
  const perWord =
    per == null
      ? 'price per seat unknown'
      : per === 0
        ? '$0 (free plan)'
        : `${money(per, cur)} ${flat ? 'a subscription' : 'a seat'}`;
  const unknowns = (l.unknowns ?? []).filter(Boolean).map(unknownWord);
  return {
    main: monthly == null ? 'unknown' : `${money(monthly, cur)}${l.partial ? '+' : ''}`,
    period: monthly == null ? '' : '/month',
    formula: `${seatWord} × ${perWord}`,
    sub:
      monthly == null
        ? unknowns.length
          ? `Unknown: ${unknowns.join(', ')}`
          : 'Seat price not published for your market'
        : l.partial
          ? `Known so far; not included: ${unknowns.join(', ') || 'some costs'}`
          : '',
    unknown: monthly == null,
    partial: Boolean(l.partial) && monthly != null,
    complete: monthly != null && !l.partial,
    amount: monthly,
    currency: cur,
    sources: l.source
      ? [
          {
            label: 'Seat price',
            url: l.source,
            checked: l.checked ?? null,
            status: l.status ?? 'sourced',
          },
        ]
      : [],
  };
}

/** A cost per million output tokens in words (offers.js costPerMtok): figure, range, basis. */
export function perMtokText(p) {
  if (!p) return { main: 'unknown', sub: 'Not worked out', unknown: true };
  if (!p.applies) return { main: 'n/a', sub: p.reason ?? 'Not priced per token', na: true };
  const unknowns = (p.unknowns ?? []).map(unknownWord);
  const fig = (v) =>
    v == null ? null : money(v < 0.1 ? v : Math.round(v * 100) / 100, p.currency);
  if (p.amount == null)
    return {
      main: p.listOutput != null ? `${fig(p.listOutput)} list` : 'unknown',
      period: p.listOutput != null ? ' per 1M output tokens' : '',
      sub: unknowns.length ? `Unknown: ${unknowns.join(', ')}` : (p.basis ?? ''),
      unknown: p.listOutput == null,
      list: p.listOutput != null,
    };
  const range =
    p.low != null && p.high != null && p.high !== p.low ? `${fig(p.low)}–${fig(p.high)}` : null;
  return {
    main: `${range ?? fig(p.amount)}${p.partial ? '+' : ''}`,
    period: ' per 1M output tokens',
    sub: [
      p.basis,
      p.listOutput != null ? `list output price ${fig(p.listOutput)}` : null,
      p.utilisation != null ? `${n0(p.utilisation * 100)}% of capacity in use` : null,
      p.overCapacity ? 'your requests need more than this capacity' : null,
      p.partial ? `not included: ${unknowns.join(', ')}` : null,
    ]
      .filter(Boolean)
      .join('; '),
    amount: p.amount,
    partial: Boolean(p.partial),
    estimate: (p.inputs ?? []).some((i) => i.status === 'estimated' || i.status === 'assumed'),
  };
}

/** One period of cash over time (offers.js ownershipCost): own, rent and API in words. */
export function tcoText(row) {
  if (!row) return null;
  const one = (x) => {
    if (!x) return { main: 'n/a', na: true };
    const range = x.low != null && x.high != null && x.high !== x.low;
    const unknowns = (x.unknowns ?? []).map(unknownWord);
    if (x.amount == null)
      return {
        main: 'unknown',
        sub: unknowns.length ? `Unknown: ${unknowns.join(', ')}` : '',
        unknown: true,
      };
    return {
      main: `${range ? `${moneyOverYears(x.low, 'USD')}–${moneyOverYears(x.high, 'USD')}` : moneyOverYears(x.amount, 'USD')}${x.partial ? '+' : ''}`,
      sub: [x.note, x.partial ? `not included: ${unknowns.join(', ')}` : '']
        .filter(Boolean)
        .join('; '),
      amount: x.amount,
      partial: Boolean(x.partial),
    };
  };
  return {
    years: row.years,
    label: `${row.years} ${row.years === 1 ? 'year' : 'years'}`,
    own: one(row.own),
    rent: one(row.rent),
    api: one(row.api),
  };
}

/** Seat rules in words ("2 to 150 seats"), or null. */
export function seatRuleText(r) {
  if (!r || (r.min == null && r.max == null)) return null;
  if (r.min != null && r.max != null) return `${n0(r.min)} to ${n0(r.max)} seats`;
  return r.min != null ? `At least ${n0(r.min)} seats` : `Up to ${n0(r.max)} seats`;
}

/** Why a load case does not fit, in words (capacity.js reason codes). */
const LIMIT_WORD = {
  too_slow: 'too slow per person at the peak',
  too_big: 'the model does not fit on a node',
  concurrency: 'too many at once for the memory',
  context_too_long: 'the context is too long',
};
/**
 * One load case in words: nodes, streams at once against the peak, the wait for a first token and
 * the speed, and whether the peak fits (null = unknown). Figures come from load.js: estimates.
 */
export function loadCaseText(x) {
  if (!x)
    return { main: 'unknown', verdict: '? not worked out', sub: '', fits: null, tone: 'unknown' };
  const nodes =
    x.nodes != null
      ? `${n0(x.nodes)} ${Number(x.nodes) === 1 ? 'node' : 'nodes'}`
      : 'nodes unknown';
  const cap =
    x.capacityStreams != null ? `${n0(x.capacityStreams)} at once` : 'streams at once unknown';
  const peak = x.peakStreams != null ? ` (peak ${n0(x.peakStreams)})` : '';
  const fits = x.fits ?? null;
  return {
    main: `${nodes}: ${cap}${peak}`,
    verdict:
      fits === true
        ? '✓ peak fits (est.)'
        : fits === false
          ? '✗ peak does not fit (est.)'
          : '? fit unknown',
    tone: fits === true ? 'ok' : fits === false ? 'bad' : 'unknown',
    sub: [
      x.ttftMs != null
        ? `first token ~${x.ttftMs >= 1000 ? `${n1(x.ttftMs / 1000)} s` : `${n0(x.ttftMs)} ms`}`
        : null,
      x.tps != null ? `~${fmtTps(x.tps)} tok/s each` : null,
      x.note ?? LIMIT_WORD[x.limit] ?? null,
    ]
      .filter(Boolean)
      .join(' · '),
    fits,
  };
}

export const TARIFF_WORD = {
  residential: 'home (residential) rate',
  commercial: 'business (commercial) rate',
  industrial: 'industrial rate',
};

/**
 * The facility cost in words (offers.js facilityCost): IT power × PUE × the tariff's price ×
 * hours, the monthly figure as a known subtotal with its unknowns, and the colocation market
 * reference, which is a reference and never a price.
 */
export function facilityText(f) {
  if (!f) return null;
  const m = f.monthly ?? {};
  const cur = m.currency ?? 'USD';
  const line = (k) => (f.lines ?? []).find((l) => l.key === k) ?? null;
  const assumption = (k) => (f.assumptions ?? []).find((a) => a.key === k) ?? null;
  const rate = line('it')?.rate ?? line('overhead')?.rate ?? null;
  const pue = amountOf(assumption('pue')?.value) ?? f.pue ?? null;
  const hours = amountOf(assumption('hours')?.value) ?? f.hoursPerMonth ?? 730;
  const tariffKey = amountOf(assumption('tariff')?.value) ?? f.tariff ?? null;
  const tariff = TARIFF_WORD[tariffKey] ?? (tariffKey ? `${tariffKey} rate` : 'tariff not chosen');
  // Each choice says where it came from: stated, or the default for a company or a home.
  const tariffWhy =
    f.tariffBasis === 'stated'
      ? 'you chose it'
      : f.tariffBasis === 'home'
        ? 'default for a home'
        : f.tariffBasis === 'company'
          ? 'default for a company'
          : null;
  const where = !f.state
    ? 'place not stated'
    : f.state === 'US'
      ? `US average${f.stateAssumed ? ' (state not stated)' : ''}`
      : f.state;
  const unknowns = (m.unknowns ?? []).filter(Boolean);
  const ref = line('colo') ?? f.coloReference ?? null;
  const refRate = ref ? (ref.rate ?? amountOf(ref.value) ?? null) : null;
  const src = (x) =>
    x?.source
      ? [
          {
            label: x.label,
            url: x.source,
            checked: x.checked ?? null,
            status: x.status ?? 'sourced',
            note: x.note,
          },
        ]
      : [];
  const all = [...(f.lines ?? []), ...(f.assumptions ?? [])]
    .filter((x) => x.key !== 'colo')
    .flatMap(src);
  // A price per kWh reads in cents (13.5¢), where dollars would round it away.
  const perKwh =
    rate == null
      ? null
      : cur === 'USD'
        ? `${Number((Number(rate) * 100).toFixed(2))}¢/kWh`
        : `${money(rate, cur)}/kWh`;
  // Colocation: the published per-kW range that fits the load (retail rate cards, or the
  // wholesale benchmark from 250 kW), × kW when the load is known, then where it came from
  // ("snapshot · date" or "live · …"), then the CBRE market reference. Never a quote.
  const fit =
    ref?.tier === 'wholesale' ? ref.wholesale : ref?.tier === 'retail' ? ref.retail : null;
  const shown = ref?.tier ? fit : (ref?.retail ?? ref?.wholesale ?? null);
  const perKw = (r, fmt = money) =>
    r.low === r.high ? `${fmt(r.low, 'USD')}` : `${fmt(r.low, 'USD')}–${fmt(r.high, 'USD')}`;
  const amountRange = ref?.amountRange;
  const rangeText = shown
    ? `Published ${shown === ref.wholesale ? 'wholesale benchmark' : 'retail rate cards'} ${perKw(shown)} per kW-month` +
      (amountRange && f.itKw != null
        ? ` (≈ ${perKw(amountRange, approx)}/month at ${n2(f.itKw)} kW)`
        : '') +
      ', not a quote'
    : ref?.tier
      ? `No published ${ref.tier} rate here`
      : null;
  const freshness =
    ref?.freshness ?? (ref?.snapshot ? freshnessLabel({ checkedAt: ref.snapshot }) : null);
  // The reference's scale (CBRE: wholesale, 250–500 kW) goes with it wherever it is shown.
  const refScope = ref?.reference?.scope ?? ref?.scope ?? null;
  // Left out where the load is below the reference's scale (offers.js coloLine): no rate.
  const refWords =
    refRate != null
      ? `Market reference ${money(refRate, cur)} per kW-month (${refScope ? `${refScope}, ` : ''}not a quote)`
      : null;
  const reference = ref?.reference ?? (ref?.source ? ref : null);
  const coloSources = [
    ...(ref?.sources ?? []),
    ...(shown?.sources ?? []).map((s) => ({
      label: s.label,
      url: s.url,
      checked: s.checked ?? null,
      status: 'sourced',
    })),
    ...(reference?.source
      ? [
          {
            label: reference.citation ? `${reference.citation}: market reference` : reference.label,
            url: reference.source,
            checked: reference.checked ?? null,
            status: 'reference',
            note: reference.note,
          },
        ]
      : []),
  ].filter((s) => s.url);
  return {
    // Energy at an average tariff and PUE is an estimate: two or three figures (D-7).
    main: m.amount == null ? 'unknown' : `${approx(m.amount, cur)}${m.partial ? '+' : ''}`,
    period: m.amount == null ? '' : '/month',
    unknown: m.amount == null,
    // "Known so far" needs an amount: an unknown total is `unknown`, never partial.
    partial: m.amount != null && Boolean(m.partial || unknowns.length),
    sub: unknowns.length ? `Not included: ${unknowns.join(', ')}` : '',
    power: f.itKw != null ? `${n2(f.itKw)} kW` : 'unknown',
    pue: pue != null ? String(pue) : 'unknown',
    // Where the PUE comes from, as one sentence (the plan's facility row, the figure's popover).
    pueWhy:
      pue == null
        ? 'PUE unknown.'
        : assumption('pue')?.status === 'user' || f.pueAssumed === false
          ? `PUE ${pue}: your value.`
          : Number(pue) === 1
            ? 'PUE 1: on your own site no data-centre cooling is counted; you can change it.'
            : `PUE ${pue} is the data-centre industry average, an assumption you can change.`,
    pueUser: assumption('pue')?.status === 'user' || f.pueAssumed === false,
    tariff: `${tariff}${tariffWhy ? ` (${tariffWhy})` : ''}, ${where}`,
    rate: perKwh ?? 'unknown',
    hours: `${n0(hours)} h`,
    formula: `${f.itKw != null ? `${n2(f.itKw)} kW` : '? kW'} × PUE ${pue ?? '?'} × ${perKwh ?? '? per kWh'} × ${n0(hours)} h`,
    colo: f.colo ? 'Colocation: quote required' : 'On your own site',
    coloRate: refRate != null ? `${money(refRate, cur)} per kW-month` : null,
    coloScope: refRate != null ? refScope : null,
    // The published range at this load, for where the reference does not apply (the figure).
    coloMonthly: amountRange && f.itKw != null ? `${perKw(amountRange, approx)} a month` : null,
    coloTier: shown
      ? shown === ref.wholesale
        ? 'wholesale benchmark'
        : 'retail rate cards'
      : null,
    coloRef: ref ? [rangeText, rangeText && freshness, refWords].filter(Boolean).join(' · ') : null,
    sources: all.filter((s, i) => all.findIndex((o) => o.url === s.url) === i),
    pueSources: src(assumption('pue')),
    rateSources: src(assumption('price') ?? line('it')),
    refSources: coloSources.filter(
      (s, i) => coloSources.findIndex((o) => o.url === s.url && o.label === s.label) === i,
    ),
  };
}

/** A leg's share as a percentage (0.3 or 30 → "30%"). */
export const shareText = (share) => {
  if (share == null || !Number.isFinite(Number(share))) return 'Share not set yet';
  const s = Number(share);
  return `${n0(s <= 1 ? s * 100 : s)}%`;
};
/** The source of an evidence item (a fact, or a missing item that cites where it looked). */
export const evidenceSources = (x) =>
  x?.source
    ? [
        {
          label: x.label ?? reqWord(x.req),
          url: x.source,
          checked: x.checked ?? null,
          status: x.status ?? 'sourced',
          note: x.note ?? x.why,
        },
      ]
    : [];

/** The routes whose shortlist can be drawn as cost against the task score (pareto.js). */
export const OFFER_CHART_ROUTES = new Set(['model_api', 'hosted_weights', 'rented_gpu']);
/** A route view's offers: its shortlist, every other eligible one (Show all), then those listed
 * apart as not confirmed. */
export const offersOf = (r) => [
  ...(r?.shortlist ?? []),
  ...(r?.more ?? []),
  ...(r?.notConfirmed ?? []),
];
/** Whether a route's shortlist can be drawn: one of those routes, with two offers or more. */
export const offerChartable = (r) => OFFER_CHART_ROUTES.has(r?.route) && offersOf(r).length >= 2;
