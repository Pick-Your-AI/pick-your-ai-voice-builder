// The speedometer on the routes that size no machine here: an app plan, an API model, a hosted
// endpoint and a rented GPU. It reads the option in view (the chosen one, else the first on the
// shortlist) from its own facts (providers.js), never a guess:
// - a hosted endpoint: its `tps` fact, the Hugging Face router's measurement (offers.js
//   `measured.tps`), labelled with who measured it;
// - a rented GPU: the estimate for the rented card (providers.js rentalSpeedOf, `throughput`),
//   labelled est. with what it is estimated from;
// - an app plan or an API model: no throughput is published, so the speed is unknown and says so.
// Beside it, the cost: per month where the use prices one, else the list output rate per 1M
// tokens, each with its source. Pure: app.js draws it (gauge.js), route-gauge.check.mjs traces it.
import {
  costFigureText,
  costSources,
  costText,
  estimated,
  rentPartsText,
  upfrontText,
} from './candidate-view.js';
import { DAYS_PER_MONTH, approx, money } from './units.js';

/** Routes whose option carries its own speed and cost: the speedometer shows it. */
export const GAUGE_ROUTES = new Set([
  'assistant_app',
  'model_api',
  'hosted_weights',
  'rented_gpu',
  'buy_or_colo',
]);

/** A source's site, short enough for one line beside a figure ("unitedcompute.ai"). */
export function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

const sourceOf = (url, checked, label) => (url ? { url, site: siteOf(url), checked, label } : null);

/**
 * A month's figure over a day, the month and a year (gauge.js routeCardHtml): one day count,
 * a day = the month ÷ 365/12 (units.js DAYS_PER_MONTH). A year is the plan's own yearly figure
 * where it has one (offers.js `mc.year`: its cheapest annual billing, or twelve months at the
 * monthly rate), said which (D-3); else 12 months. A published fee keeps its month and year as
 * published; anything worked out is rounded (approx).
 */
function ladderOf(mc, plus) {
  const fee = !estimated(mc);
  const step = (amount, per, exact) => ({
    amount,
    per,
    // Energy at full power around the clock is an upper bound (D6): "up to", never "+".
    text: `${mc.upper ? 'up to ' : ''}${(exact ? money : approx)(amount, mc.currency ?? 'USD')}${plus}`,
  });
  return [
    step(mc.amount / DAYS_PER_MONTH, 'a day', false),
    step(mc.amount, 'a month', fee),
    mc.year
      ? step(mc.year.amount, `a year, ${mc.year.label}`, fee)
      : step(mc.amount * 12, 'a year', fee),
  ];
}

/**
 * Money as one short figure for the phone's readout line: from $1,000 three significant figures
 * at most, two under $10,000 ("$444K", "$4.7K"); under that as money() ("$548", "$76.94").
 */
function brief(amount, currency = 'USD', est = false) {
  // An estimate keeps no cents it cannot know ("$999.97" is about $1,000, D-1).
  if (Math.abs(amount) < 1000) return est ? approx(amount, currency) : money(amount, currency);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumSignificantDigits: Math.abs(amount) >= 1e4 ? 3 : 2,
    }).format(amount);
  } catch {
    return money(amount, currency);
  }
}

/**
 * A range as short as a pill allows, both ends rounded to the same unit: "$1.0–1.7K", "$450–720"
 * (D-1: the pill shows the range the plan says, never a precise low end).
 */
function briefRange(low, high, currency = 'USD') {
  const [unit, suffix] = high >= 1e6 ? [1e6, 'M'] : high >= 1e3 ? [1e3, 'K'] : [1, ''];
  const digits = unit > 1 && high / unit < 10 ? 1 : 0;
  const end = (v) =>
    unit === 1 ? approx(v, currency).replace(/^\D+/, '') : (v / unit).toFixed(digits);
  const sign = money(0, currency).replace(/[\d.,\s]/g, '');
  return `${sign}${end(low)}–${end(high)}${suffix}`;
}

/**
 * What the option costs, as the gauge says it: `text` ("$76.94+/month", "$0.15 per 1M output
 * tokens", "about $222,000 up front (as of 8 Dec 2026) + $2,330–$3,970+/month: energy about $998
 * + colocation rent", "cost unknown"), `per` ('month' | '1M output tokens' | null), the figure,
 * why it is partial or unknown (`note`), its `source` and the `ladder` over a day, a month and a
 * year. A server to buy leads with its price up front, rounded and dated (D-4), and its month is
 * named as energy, or as energy and colocation rent, a range with its energy part (D-1, D-2).
 */
export function routeCost(x) {
  const mc = x.monthlyCost ?? null;
  const said = costText(mc);
  const up = x.kind === 'system' && x.upfront?.amount != null ? x.upfront : null;
  if (mc?.amount != null) {
    const s = costSources(mc)[0] ?? null;
    const plus = said.partial ? '+' : '';
    const energy =
      x.kind !== 'system' ? '' : mc.total ? `: ${rentPartsText(mc, false)}` : ' energy';
    const upText = up ? upfrontText(up) : null;
    const lead = upText
      ? `${upText.about ? 'about ' : ''}${upText.main} up front${upText.asOf ? ` (${upText.asOf})` : ''} + `
      : '';
    return {
      per: 'month',
      amount: mc.amount,
      currency: mc.currency,
      partial: Boolean(said.partial),
      upfront: up ? up.amount : null,
      text: `${lead}${costFigureText(said)}${energy}`,
      // Phones: one short figure ("$444K + $4.7K+/mo", r9 V-10), rounded; a month with a range
      // shows the range ("$73.1K + $1.0–1.7K/mo", D-1).
      short: `${said.free ? '$0 free tier or ' : ''}${up ? `${brief(up.amount, up.currency ?? mc.currency)} + ` : ''}${mc.upper && !mc.total ? 'up to ' : ''}${mc.total ? briefRange(mc.total.low, mc.total.high, mc.currency) : brief(mc.amount, mc.currency, estimated(mc))}${said.partial ? '+' : ''}/mo${x.kind === 'system' && !mc.total ? ' energy' : ''}`,
      note: said.sub ?? '',
      source: s && sourceOf(s.url, s.checked ?? null, s.label ?? 'price'),
      ladder: up ? [] : ladderOf(mc, plus),
    };
  }
  // No monthly figure until the use is stated: the list output rate per 1M tokens.
  const out = x.facts?.find((f) => f.key === 'outputRate' && /per 1M/.test(f.unit ?? ''));
  if (out?.value != null) {
    const currency = /^([A-Z]{3}) /.exec(out.unit)?.[1] ?? 'USD';
    return {
      per: '1M output tokens',
      amount: out.value,
      currency,
      partial: false,
      text: `${money(out.value, currency)} per 1M output tokens`,
      short: `${money(out.value, currency)}/1M out`,
      note: said.sub ?? '',
      source: sourceOf(out.source ?? costSources(mc)[0]?.url, out.checked ?? null, 'rates'),
      ladder: [
        {
          amount: out.value / 1000,
          per: 'per 1,000 tokens out',
          text: money(out.value / 1000, currency),
        },
        { amount: out.value, per: 'per 1M tokens out', text: money(out.value, currency) },
      ],
    };
  }
  // No figure: say so, with the vendor's own words ("Contact Sales") and the page that says it.
  return {
    per: null,
    amount: null,
    currency: null,
    partial: false,
    text: out?.note ? `cost unknown (${out.note})` : 'cost unknown',
    short: 'cost unknown',
    note: out?.note ?? said.sub ?? '',
    source: out?.source
      ? sourceOf(out.source, out.checked ?? null, 'price')
      : costSources(mc)[0]
        ? sourceOf(costSources(mc)[0].url, costSources(mc)[0].checked ?? null, 'price')
        : null,
  };
}

/**
 * The option's limits as its own sources state them: an app plan's stated caps (else the words its
 * plan page uses), else the context window of an API or endpoint. null when nothing is stated.
 */
export function routeLimits(x) {
  const lim = x.limits?.caps?.value != null ? x.limits.caps : x.limits?.said;
  if (lim?.value != null)
    return { text: String(lim.value), source: sourceOf(lim.source, lim.checked ?? null, 'limits') };
  const ctx = x.facts?.find((f) => f.key === 'context' && Number.isFinite(f.value));
  if (ctx)
    return {
      text: `${ctx.value.toLocaleString('en-US')} tokens of context`,
      source: sourceOf(ctx.source, ctx.checked ?? null, 'context'),
    };
  return null;
}

/**
 * Where the words are kept, as the option's own facts state it: a region, else data residency
 * the plan's evidence names. null when it is not stated (the figure's sign says the same).
 */
export function routeWhere(x) {
  const region = x.facts?.find((f) => f.key === 'region' && f.value != null);
  if (region)
    return {
      text: String(region.value),
      source: sourceOf(region.source, region.checked ?? null, 'region'),
    };
  const res = (x.evidence?.met ?? []).find((m) => /^residency_/.test(m.req ?? ''));
  if (res)
    return { text: `${res.req === 'residency_eu' ? 'EU' : 'US'} residency offered`, source: null };
  return null;
}

/**
 * The gauge for a route context (engine.js context()): the fields of a capacityOf() result the
 * speedometer reads (`fits`, `perStreamTps`, `aggregateTps`) plus `kind: 'route'`, the option it
 * is about, where its speed comes from (`speedSource.status`: 'measured' | 'estimated' |
 * 'unpublished') and its `cost`. null off these routes or before there is an option.
 */
export function routeGauge(c) {
  const route = c?.values?.route ?? null;
  if (!GAUGE_ROUTES.has(route)) return null;
  const x = c.candidate ?? c.shortlist?.[0] ?? null;
  if (!x) return null;
  // Servers to buy: the build at the target sessions on the nodes it takes (providers.js
  // systemCandidate `figures`, from figuresOf); a server sized from memory alone has no speed.
  const sys = x.kind === 'system' ? (x.figures ?? null) : null;
  const tps = sys
    ? { value: sys.perStreamTps, status: 'estimated', source: null, checked: null }
    : (x.facts?.find((f) => f.key === 'tps' && Number.isFinite(f.value)) ?? null);
  const thr = sys
    ? { perStreamTps: sys.perStreamTps, tokensPerSecond: sys.aggregateTps, streams: sys.sessions }
    : (x.throughput ?? null);
  const status = !tps ? 'unpublished' : tps.status === 'estimated' ? 'estimated' : 'measured';
  // A rental's estimate unrounded (the fact rounds it for the card); a measurement as published.
  const perStreamTps = !tps
    ? null
    : status === 'estimated'
      ? (thr?.perStreamTps ?? tps.value)
      : tps.value;
  const many = status === 'estimated' && thr?.streams > 1 && Number.isFinite(thr.tokensPerSecond);
  return {
    kind: 'route',
    route,
    id: x.id,
    optionKind: x.kind,
    chosen: Boolean(c.candidate),
    // Before a choice the gauge is about the first on the shortlist, and says so.
    label: `${c.candidate ? '' : 'First on the list: '}${[x.title, x.kind === 'endpoint' ? x.name : null].filter(Boolean).join(' · ')}`,
    vendor: x.vendor ?? x.title,
    fits: sys ? sys.fits : true,
    perStreamTps,
    aggregateTps: many ? thr.tokensPerSecond : null,
    concurrency: many ? thr.streams : null,
    speed: null,
    memory: null,
    speedSource: {
      status,
      ...(tps
        ? {
            ...sourceOf(tps.source ?? null, tps.checked ?? null, 'speed'),
            note: tps.note ?? null,
            confidence: tps.confidence ?? null,
          }
        : {}),
    },
    cost: routeCost(x),
    limits: routeLimits(x),
    where: routeWhere(x),
  };
}
