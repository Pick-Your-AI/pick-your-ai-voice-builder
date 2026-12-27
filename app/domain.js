// Runtime for schema.json: turns the declarative slots into the objects the generic engine uses.
// Nothing here knows about models or hardware; that lives in catalog.json (facts), schema.json
// (decisions, conditions, layout) and phrasebook.json (words). providers.js computes the numbers.
import phrasebook from './phrasebook.json' with { type: 'json' };
import rawSchema from './schema.json' with { type: 'json' };
import { holds } from './expressions.js';
import { splitKey } from './group.js';
import {
  COLLECTIONS,
  SPOKEN_NAMES,
  LEG_CLASSES,
  LEG_ROUTES,
  LEG_SCALED,
  activeRoutes,
  deriveContext,
  legsOf,
  legShareOf,
  legsValue,
} from './providers.js';
import { CATEGORIES, ENTRIES, buildFacts, entryOf } from './knowledge.js';
import { onLateData } from './late-data.js';
import { routeCost, siteOf } from './route-gauge.js';
import {
  asOfText,
  costFigure,
  estimated,
  hostOf,
  monthRangeFigure,
  measuredSpeedText,
  privacySources,
  freeTierText,
  upfrontFigure,
} from './candidate-view.js';
import { createPhrasebook, get } from './template.js';
import { quoteDay } from './offers.js';
import { dayText } from './offers/sources.js';
// Money as published, one formatter everywhere (DE-9): cents kept, whole dollars without them;
// an estimate to two or three significant figures (approx, D-7).
import { approx, fmtTps, usd as money } from './units.js';

// Named conditions: "@needsPath" wherever a condition goes stands for schema.conditions.needsPath.
const NAMED = rawSchema.conditions ?? {};
function expandNamed(node) {
  if (typeof node === 'string') {
    const name = node.startsWith('@') ? node.slice(1) : null;
    return name && name !== 'about' && name in NAMED ? expandNamed(NAMED[name]) : node;
  }
  if (Array.isArray(node)) return node.map(expandNamed);
  if (node && typeof node === 'object')
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, expandNamed(v)]));
  return node;
}
const schema = expandNamed(rawSchema);

export const phrases = createPhrasebook(phrasebook, { names: SPOKEN_NAMES });
export const PROMPTS = schema.prompts;
export const CONVERSATION = schema.conversation;
export const BUDGET = schema.budget;

// A context depends on its inputs and the current UTC day (dated offers expire at 00:00 UTC), and
// a turn asks for the same one many times over (the engine's checks, the rail, the reply, the
// gauges): each is made once, from a copy of the values, and shared, so frozen. The most recently
// used ones are kept (the app's speculation makes many that may never be used; the screen's own
// stay).
const CONTEXTS = new Map();
const CONTEXTS_MAX = 64;
let contextsDay = null;
// Made before the late data was in (late-data.js): made again.
onLateData(() => {
  CONTEXTS.clear();
  contextsDay = null;
});
// The detail level a step chip's words are said at, in every mode (pill().chip).
const CHIP_DETAIL = 2;

/**
 * Context for the decided values (all members of the repeatable group, group.js): `focus` is the
 * member the conversation is about, `view` the member whose answers are the plain fields.
 * Answers to steps of another route are parked: kept in the values (a switch back restores them),
 * but nothing is derived from them while another route is active.
 */
export const makeContext = (values, detail = 2, focus = 0, view = focus, talk = {}) => {
  const day = quoteDay();
  if (contextsDay !== day) {
    CONTEXTS.clear();
    contextsDay = day;
  }
  const key = JSON.stringify([values, detail, focus, view, talk]);
  let c = CONTEXTS.get(key);
  if (c) {
    CONTEXTS.delete(key);
    CONTEXTS.set(key, c);
  } else {
    if (CONTEXTS.size >= CONTEXTS_MAX) CONTEXTS.delete(CONTEXTS.keys().next().value);
    const own = structuredClone(values);
    c = Object.freeze(withWords(deriveContext(unparked(own), detail, focus, view, talk, wordTops)));
    CONTEXTS.set(key, c);
  }
  return c;
};

// Steps that only apply on some routes (`routes` in schema.json); a route not chosen yet keeps
// every step, so a conversation without a route behaves as before routes existed. A hybrid keeps
// the steps of its own and of every leg's route (activeRoutes).
const ROUTED = new Map(rawSchema.slots.filter((s) => s.routes).map((s) => [s.id, s.routes]));
export const inRouteOf = (id, routes) =>
  !routes.length || !ROUTED.has(id) || ROUTED.get(id).some((r) => routes.includes(r));
/** The routes a step applies on (schema `routes`), or null for a step of every route. */
export const routedOf = (id) => ROUTED.get(id) ?? null;
export { activeRoutes };

function unparked(values) {
  const routes = activeRoutes(values);
  if (!routes.length) return values;
  const out = {};
  for (const [key, v] of Object.entries(values))
    if (inRouteOf(splitKey(key).id, routes)) out[key] = v;
  return out;
}

// ---------- words for route candidates (providers.js computes numbers, never words) ----------
const TRAINING = (v) => {
  const s = String(v ?? '').toLowerCase();
  if (/^(off|no)\b/.test(s)) return 'off';
  if (/^(on|yes)\b/.test(s)) return 'on';
  if (/^user/.test(s)) return 'user_choice';
  return 'unknown';
};

// Cost inputs the speaker can state (their own use); anything else is a fact nobody here knows.
const ASKABLE_COST = new Set(['requestsPerDay', 'inputTokens', 'outputTokens']);

function costWords(cost, scope) {
  const unknowns = (cost?.unknowns ?? []).map((u) =>
    phrases.has(`unknown.${u}`) ? phrases.say(`unknown.${u}`, {}) : u,
  );
  if (cost?.amount == null) {
    if ((cost?.unknowns ?? []).includes('market')) return phrases.say('cost.unknown_market', {});
    if (!unknowns.length) return phrases.say('cost.unknown', {});
    // "until I know" only for what the speaker can tell; an unpublished price is not (QA 68).
    const askable = cost.unknowns.every((u) => ASKABLE_COST.has(u));
    return phrases.say(askable ? 'cost.unknown_why' : 'cost.unknown_because', { unknowns });
  }
  // A usage bill that rounds to zero cents is small, not free; only a plan fee of 0 is free.
  if (cost.amount === 0)
    return phrases.say(cost.basisCode === 'plan' ? 'cost.free' : 'cost.under_cent', {});
  const key =
    cost.partial || unknowns.length
      ? 'cost.partial'
      : scope.seats > 1
        ? 'cost.seats'
        : estimated(cost)
          ? 'cost.about'
          : 'cost.month';
  // A free tier for it (an API model's, D-4) comes first: "$0 on the free tier (limits not
  // published; trains on prompts) or about $2.40 a month paid". Past regular use it is not priced
  // at $0 (D5): the paid month, then that the free tier's unpublished limits unlikely cover it.
  const ft = cost.freeTier ?? null;
  const free = ft && !ft.beyond ? freeTierText(ft) : null;
  const words = phrases.say(free ? `${key}_paid` : key, {
    ...scope,
    amount: costFigure(cost),
    unknowns,
  });
  // An intro price is never said without its end and the regular month after it.
  const said =
    cost.promo && cost.regular?.amount != null
      ? `${words}${phrases.say(cost.partial || unknowns.length ? 'cost.intro_then_about' : 'cost.intro_then', { until: dayText(cost.promo.until), regular: costFigure(cost, cost.regular.amount) })}`
      : words;
  if (ft?.beyond) return `${said}; ${freeTierText(ft)}`;
  return free ? phrases.say('cost.free_tier_or', { free, paid: said }) : said;
}

function privacyWords(x) {
  // A marketplace rental says whose machine it runs on (a third-party host or the cloud's own).
  if (
    x.kind === 'rental' &&
    x.offer?.cloudType &&
    phrases.has(`privacy.rental.${x.offer.cloudType}`)
  )
    return phrases.say(`privacy.rental.${x.offer.cloudType}`, {});
  if (['rental', 'local', 'system'].includes(x.kind))
    return phrases.say(`privacy.${x.route === 'own_server' ? 'server' : x.kind}`, {});
  if (!x.privacy) return phrases.say('privacy.unknown', {});
  const words = phrases.say(`privacy.${x.kind}.${TRAINING(x.privacy.trainingDefault)}`, {});
  // The answer's scope where the vendor gives one ("paid tier; free-tier requests …").
  return x.privacy.note ? `${words} (${x.privacy.note})` : words;
}

/** Money paid once (a purchase): the total for its nodes, or why it is unknown (a quote). */
function upfrontWords(x) {
  const u = x.upfront;
  if (!u || x.kind !== 'system') return null;
  if (u.amount != null)
    return phrases.say('upfront.nodes', { amount: upfrontFigure(u), nodes: x.nodes });
  if (!u.quote && u.unknowns?.includes('nodes') && !u.unknowns.includes('price'))
    return phrases.say('upfront.size_unknown', {});
  return phrases.say(u.quote ? 'upfront.quote' : 'upfront.unknown', {});
}

/**
 * A candidate's words. Cost, privacy and reason are rendered once (single-variant phrases, so no
 * seeded choice is used up); the load and the unresolved requirements follow the scenario.
 */
function worded(x, c) {
  if (!x) return x;
  x.loadText = x.load ? loadWords(x.load) : null;
  x.unresolvedText = x.unresolved?.length ? reqList(x.unresolved) : null;
  if (x.cost !== undefined) return x;
  x.cost = costWords(x.monthlyCost, { seats: x.perSeat ? c.scenario?.seats : null });
  // A record's own policy summary (an endpoint's terms) is kept as written.
  x.privacyText = x.privacy?.summary ?? privacyWords(x);
  if (x.privacy && !x.privacy.summary) x.privacy.summary = x.privacyText;
  x.subtitle = x.vendor && !x.title.startsWith(x.vendor) ? x.vendor : null;
  x.why = x.reasonText ?? phrases.say(`why.route.${x.reason}`, {});
  x.spoken = x.spokenTitle ?? x.title;
  // An API shortlist pick (providers.js apiRanked): "best coding score", "best value", "cheapest".
  x.pickText = x.pick
    ? phrases.list(
        x.pick
          .split('+')
          .map((id) => phrases.say(`pick.${id}`, { task: c.task?.label.toLowerCase() ?? '' })),
      )
    : null;
  x.named = x.pickText
    ? phrases.say('shortlist.named', { title: x.spoken, pick: x.pickText })
    : x.spoken;
  x.upfrontText = upfrontWords(x);
  x.costBasis = basisWords(routeCost(x).source);
  x.speedLine = speedWords(x);
  return x;
}

/** Where a plan's cost comes from, after its figure: " (price: chatgpt.com, 2026-12-02)". */
function basisWords(s) {
  if (!s?.site) return '';
  return ` ${phrases.say(s.checked ? 'summary.route.basis' : 'summary.route.basis_undated', { ...s, checked: dayText(s.checked) })}`;
}

/** A plan's speed, as its gauge reads it (route-gauge.js); null where no gauge reads one. */
function speedWords(x) {
  // Servers to buy: each session's speed with the target sessions at once, and all together
  // (providers.js systemCandidate `figures`, figuresOf); none before a speed is estimated.
  if (x.kind === 'system')
    return x.figures
      ? phrases.say(`summary.route.speed.${x.figures.sessions > 1 ? 'nodes_many' : 'nodes_one'}`, {
          tps: fmtTps(x.figures.perStreamTps),
          total: fmtTps(x.figures.aggregateTps ?? x.figures.perStreamTps),
          sessions: x.figures.sessions,
        })
      : null;
  if (!['plan', 'api', 'endpoint', 'rental'].includes(x.kind)) return null;
  const tps = x.facts?.find((f) => f.key === 'tps' && Number.isFinite(f.value));
  if (!tps)
    return phrases.say(
      `summary.route.speed.${x.kind === 'endpoint' ? 'unmeasured' : 'unpublished'}`,
      {},
    );
  // A provider's speed as the router measured it: its readings' range and days (D-6).
  const measured = x.kind === 'endpoint' && tps.status !== 'estimated' && measuredSpeedText(tps);
  if (measured)
    return phrases.say('summary.route.speed.measured_range', {
      range: measured.range,
      when: measured.when ?? '',
      site: siteOf(tps.source ?? '') ?? '',
    });
  return phrases.say(`summary.route.speed.${tps.status === 'estimated' ? 'est' : 'measured'}`, {
    tps: fmtTps(x.throughput?.perStreamTps ?? tps.value),
    site: siteOf(tps.source ?? '') ?? '',
  });
}

const reqList = (keys) => phrases.list(keys.map((k) => phrases.say(`req.label.${k}`, {})));

/**
 * The load row in words: a service someone else runs (its capacity is theirs), or nodes at
 * target beside one node down, each an estimate (or memory only), never a guarantee.
 */
function loadWords(load) {
  if (load.vendorRun) return phrases.say('load.vendor', { peak: load.peakStreams });
  const side = (r) =>
    phrases.say(
      `load.side.${
        r.nodes === 0
          ? 'none'
          : r.capacityStreams == null
            ? 'unknown_all'
            : r.fits === true
              ? 'fits'
              : r.fits === false
                ? 'short'
                : 'unknown'
      }`,
      { nodes: r.nodes, streams: r.capacityStreams?.toLocaleString('en'), peak: r.peakStreams },
    );
  return phrases.say(`load.${load.basis}`, {
    peak: load.peakStreams,
    target: side(load.atTarget),
    down: side(load.withNodeDown),
  });
}

/**
 * The facility bill in words: power × PUE at the tariff (no data-centre PUE on your own site),
 * and colocation as a market reference at its scale, else the published range at this size.
 */
function facilityWords(f) {
  if (!f) return '';
  const range = f.colo ? f.lines?.find((l) => l.key === 'colo')?.amountRange : null;
  const parts = [
    f.monthly.amount != null
      ? phrases.say(!f.colo && f.pue === 1 ? 'facility.energy_site' : 'facility.energy', {
          amount: approx(f.monthly.amount, 'USD'),
          kw: f.itKw,
          pue: f.pue,
          tariff: phrases.say(`tariff.spoken.${f.tariff}`, {}),
          state: f.state,
        })
      : phrases.say('facility.energy_unknown', {}),
    f.coloReference
      ? phrases.say('facility.colo', {
          rate: f.coloReference.value,
          unit: f.coloReference.unit,
          scope: f.coloReference.scope,
        })
      : range
        ? phrases.say('facility.colo_range', {
            low: approx(range.low, 'USD'),
            high: approx(range.high, 'USD'),
          })
        : f.colo
          ? phrases.say('facility.colo_quote', {})
          : '',
  ];
  return parts.filter(Boolean).join(' ');
}

const say1 = (key, scope = {}) => phrases.say(key, scope);

/** The route tops (the best candidate per route) in words, once deriveContext makes them. */
function wordTops(tops, c) {
  for (const x of Object.values(tops)) worded(x, c);
}

/** Sentences about the shortlist as a whole, for the questions and the screen (schema.json). */
function withWords(c) {
  for (const x of c.shortlist ?? []) worded(x, c);
  for (const x of c.notConfirmed ?? []) worded(x, c);
  for (const x of c.more ?? []) worded(x, c);
  for (const x of c.havePlans ?? []) worded(x, c);
  for (const leg of c.legs ?? []) worded(leg.candidate, c);
  worded(c.candidate, c);
  const list = c.shortlist ?? [];
  const have = c.havePlans ?? [];
  const boundary = c.values?.dataBoundary;
  // Where the words go matters when the speaker said so, or the task is private notes.
  const privacyMatters =
    ['no_training', 'device_preferred'].includes(boundary) || c.values?.needs === 'private';
  const trains = list
    .filter((x) => TRAINING(x.privacy?.trainingDefault) === 'on')
    .map((x) => x.title);
  const unconfirmed = list
    .filter((x) => !['on', 'off'].includes(TRAINING(x.privacy?.trainingDefault)))
    .map((x) => x.title);
  const privacyLine =
    privacyMatters && list.length && c.route === 'assistant_app'
      ? [
          trains.length ? say1('shortlist.privacy.trains', { titles: trains }) : '',
          unconfirmed.length ? say1('shortlist.privacy.unconfirmed', { titles: unconfirmed }) : '',
          !trains.length && !unconfirmed.length ? say1('shortlist.privacy.none') : '',
          boundary === 'device_preferred' ? say1('shortlist.privacy.local_offer') : '',
        ]
          .filter(Boolean)
          .join(' ')
      : '';
  const checked = list.map((x) => x.monthlyCost?.sources?.[0]?.checked).find(Boolean) ?? null;
  const haveTotal =
    have.length && have.every((x) => x.monthlyCost?.amount != null)
      ? have.reduce((a, x) => a + x.monthlyCost.amount, 0)
      : null;
  // Unknowns every option shares (a rental's storage and egress) are said once, after the list;
  // each option then reads its known amount only ("about $1,460.50 a month").
  const unknownsOf = (x) => [...(x.monthlyCost?.unknowns ?? [])].sort().join('|');
  const shared =
    list.length > 1 &&
    list.every((x) => x.monthlyCost?.amount != null && x.monthlyCost.unknowns?.length) &&
    list.every((x) => unknownsOf(x) === unknownsOf(list[0]))
      ? list[0].monthlyCost.unknowns
      : null;
  for (const x of list)
    x.costShort =
      shared && !x.monthlyCost.promo
        ? phrases.say('cost.about', { amount: costFigure(x.monthlyCost) })
        : x.cost;
  const need = list[0]?.facts?.find((f) => f.key === 'need');
  c.shortlistInfo = {
    count: list.length,
    titles: list.map((x) => x.title),
    allFree: list.length > 0 && list.every((x) => x.monthlyCost?.amount === 0),
    anyHave: list.some((x) => x.have),
    forNeed: c.need ? say1('shortlist.for', { need: c.need }) : '',
    privacyLine,
    marketLine: c.market?.unknown
      ? say1('shortlist.market.unknown')
      : checked
        ? say1('shortlist.market.us', { checked: dayText(checked) })
        : '',
    haveLine: have.length
      ? say1(haveTotal != null ? 'shortlist.have' : 'shortlist.have_unknown', {
          titles: have.map((x) => x.title),
          total: haveTotal != null ? money(haveTotal) : null,
        })
      : '',
    needGb: need?.value ?? null,
    // A rental's version and the GPU memory it leaves free on the tightest one listed (QA 31).
    needBits: need?.bits ?? null,
    minFreeGb: need
      ? Math.min(...list.map((x) => x.facts?.find((f) => f.key === 'need')?.freeGb ?? Infinity))
      : null,
    hours: c.scenario?.hoursPerMonth ?? null,
    checked,
    sharedUnknownsLine: shared
      ? say1('shortlist.shared_unknowns', {
          unknowns: shared.map((u) =>
            phrases.has(`unknown.${u}`) ? phrases.say(`unknown.${u}`, {}) : u,
          ),
        })
      : '',
    // How the shortlist is ordered, in words (rail's note above the list).
    orderNote: orderNote(c, list),
    moreLine: moreWords(c, list),
    // Options priced only from models.dev community data: listed last, as their own group (D-4).
    communityMore: (c.more ?? []).filter(isCommunity).length,
    // Free plans that fall behind paid ones at the use stated: why none is first (rail's note).
    // Only free plans whose limits are unknown or likely past fall behind; one whose published
    // limit covers the use ranks with the plans that fit (providers.js planFit, D-2).
    freeLine:
      c.route === 'assistant_app' &&
      list[0]?.fit?.band &&
      list[0].fit.band !== 'light' &&
      !list.some((x) => x.free) &&
      c.more?.some((x) => x.free && x.fit?.limit !== 'within')
        ? say1('shortlist.free_after', { n: list[0].fit.messagesPerDay })
        : '',
    ...phase3Words(c),
    ...planCardWords(c),
  };
  const head = costHeadline(c);
  // The headline speed (providers.js) and the headline cost, side by side on one object.
  if (head) c.headline = { ...(c.headline ?? {}), ...head };
  return c;
}

/**
 * A chosen app plan's own card lines (D-5): `seatsLine`, the seats it bills × the price a seat on
 * each billing the vendor publishes, with the month and the year; `quoteLine`, how to get a price
 * the vendor gives only on request (its sales team, from the page the start link opens). Empty
 * for anything that is not a plan.
 */
function planCardWords(c) {
  const x = c.candidate;
  if (x?.kind !== 'plan' || x.free) return { seatsLine: '', quoteLine: '' };
  const seats = Number(c.scenario?.seats) || null;
  const mc = x.monthlyCost ?? {};
  const per = x.perSeat ? 'seat' : 'subscription';
  // Each term leads with what it bills ("10 seats billed monthly, …"): the row's short value is
  // its first clause, so the seat count shows on the plan, not the billing alone (D-2).
  const term = (t) => {
    // A month can mix two rates. Dividing the total by the promo rate invents extra seats.
    const units = t.units;
    const words = {
      count: `${units.toLocaleString('en-US')} ${units === 1 ? per : `${per}s`}`,
      label: t.label,
      units,
      per,
      price: `${t.promo?.upTo ? 'from ' : ''}${money(t.value)}`,
      month: money(t.amount),
      // The first year on this term (offers.js yearAmount): a promotion's months at its price,
      // the rest at list (D1).
      year: money(t.yearAmount ?? Math.round(t.amount * 1200) / 100),
      promo: t.promoText ? `, ${t.promoText}` : '',
    };
    const months = t.promo?.months;
    if (months != null && months < 12) {
      const rest = units - t.promo.discounted;
      return say1('plan.card.term_promo', {
        ...words,
        from: t.promo.upTo ? 'from ' : '',
        split: `${t.promo.discounted} × ${money(t.value)}${rest ? ` + ${rest} × ${money(t.list)}` : ''}`,
        regular: money(units * t.list),
      });
    }
    const base = say1('plan.card.term', words);
    const cp = t.conditionalPromo;
    if (!cp || cp.months == null || cp.months >= 12) return base;
    const rest = units - cp.discounted;
    return say1('plan.card.term_conditional_promo', {
      base,
      product: cp.product,
      from: cp.upTo ? 'from ' : '',
      month: money(cp.amount),
      split: `${cp.discounted} × ${money(cp.value)}${rest ? ` + ${rest} × ${money(cp.list)}` : ''}`,
      promo: cp.promoText ? `, ${cp.promoText}` : '',
      year: money(cp.yearAmount),
    });
  };
  const terms = mc.terms ?? [];
  const seatsLine = terms.length
    ? say1('plan.card.seats', { terms: terms.map(term).join('; ') })
    : mc.amount == null && seats
      ? say1('plan.card.seats_unpriced', { seats })
      : '';
  const host = hostOf(x.start?.url);
  const quoteLine =
    x.salesLed && mc.amount == null && host
      ? say1(seats ? 'plan.card.quote_seats' : 'plan.card.quote', {
          vendor: x.vendor ?? x.title,
          seats,
          host,
        })
      : '';
  return { seatsLine, quoteLine };
}

/** An option priced only from models.dev community data (offers/models-dev.js), not a vendor page. */
const isCommunity = (x) => x?.origin === 'models.dev';

/**
 * The options under More, counted: those priced from vendor pages, then those priced only from
 * community data, named apart (D-4: they are not among the API models the cloud counts).
 */
function moreWords(c, list) {
  const more = c.more ?? [];
  if (!more.length) return '';
  const community = more.filter(isCommunity).length;
  const vendor = more.length - community;
  return [
    vendor
      ? say1(
          list[0]?.kind === 'endpoint'
            ? 'shortlist.more_line_providers'
            : c.route === 'assistant_app'
              ? 'shortlist.more_line_plans'
              : 'shortlist.more_line',
          { n: vendor },
        )
      : '',
    community
      ? say1(
          list[0]?.kind === 'endpoint'
            ? 'shortlist.more_community_providers'
            : 'shortlist.more_community',
          {
            n: community,
          },
        )
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** An estimate rounded (approx), a published fee as published (D-7). */
const figureOf = (amount, estimate) => (estimate ? approx(amount, 'USD') : money(amount));
/** What a price up front leaves unpriced: a card-only price ('gpu', 'gpus') the rest of the computer. */
const restOf = (scope) => (scope === 'gpu' || scope === 'gpus' ? 'computer' : null);

/**
 * The plan's cost as one headline that every surface says the same way (D-1): what is paid once
 * (the hardware bought) and what each month costs, a month that is energy alone named as energy,
 * never as "the cost", and what is not counted named. `text` for the plan's Cost row and the
 * reply ("$229,000 up front for 33 nodes + about $1,250 a month for energy, not counting …"),
 * `spoken` for the voice (no brackets, at most two figures), `short` for a pill ("$229,000 +
 * $1,250+/mo energy"), and the figures it adds (`upfront`, `monthly`, `energy`). null before the
 * plan has a cost to state.
 */
function costHeadline(c) {
  const x = c.candidate;
  // What is bought up front: a server to buy, the machine of a local plan, a split's own hardware.
  let up = null;
  // The month: its cost, whether it is all energy, and what it leaves out.
  let month = null;
  if (c.route === 'hybrid') {
    const t = c.hybridTotal;
    if (!t || t.blocked) return null;
    const u = t.upfront;
    if (u)
      up = {
        amount: u.amount,
        figure: u.amount == null ? null : `${money(u.amount)}${u.partial ? '+' : ''}`,
        // What the sum covers: whole computers, or the graphics cards alone, the rest of those
        // computers then named as unknown (D-2).
        what: say1(
          u.cover && phrases.has(`cost.headline.what.${u.cover}`)
            ? `cost.headline.what.${u.cover}`
            : 'cost.headline.what.onsite',
        ),
        rest: restOf(u.cover),
        scope: u.cover,
      };
    if (t.amount != null)
      month = {
        amount: t.amount,
        figure: figureOf(t.amount, t.estimate),
        estimate: Boolean(t.estimate),
        partial: Boolean(t.partial || t.unknowns?.length),
        energy: t.energy != null && Math.abs(t.energy - t.amount) < 0.005 ? 'all' : t.energy,
      };
    const text = c.shortlistInfo?.totalLine;
    return text ? { ...headlineWords(up, month, null), text } : null;
  }
  if (x?.kind === 'system') {
    const u = x.upfront;
    if (u)
      up = {
        amount: u.amount,
        figure: u.amount == null ? null : upfrontFigure(u),
        // A store's price read on a day: rounded, said "about", with that day (D-4).
        about: u.amount != null && Boolean(u.asOf),
        asOf: asOfText(u),
        what: u.nodes ? say1('cost.headline.what.nodes', { nodes: u.nodes }) : '',
        unknown: u.amount == null ? x.upfrontText : null,
      };
    const mc = x.monthlyCost;
    // The month is energy plus colocation rent at its published range where one fits (D-2): a
    // range, its parts named.
    if (mc?.amount != null)
      month = {
        amount: mc.total?.low ?? mc.amount,
        figure: monthRangeFigure(mc) ?? approx(mc.amount, mc.currency ?? 'USD'),
        estimate: true,
        // Energy at full power around the clock is an upper bound (D6): never a "+".
        upper: Boolean(mc.upper),
        partial: !mc.upper && Boolean(mc.partial || mc.unknowns?.length),
        energy: mc.total ? 'rent' : 'all',
        energyAmount: mc.amount,
        parts: mc.total
          ? {
              energy: `${mc.upper ? 'up to' : 'about'} ${approx(mc.amount, mc.currency ?? 'USD')}`,
              rent: `${approx(mc.rent.low, 'USD')}–${approx(mc.rent.high, 'USD')}`,
            }
          : null,
        unknowns: unknownWords(mc),
      };
    return up || month ? headlineWords(up, month, x.cost) : null;
  }
  if (x) {
    const mc = x.monthlyCost;
    if (mc?.amount == null) return { text: x.cost, spoken: null, short: 'cost unknown' };
    const est = estimated(mc);
    const partial = Boolean(mc.partial || mc.unknowns?.length);
    const fig = costFigure(mc);
    const per = x.kind === 'rental' ? 'hours' : ['api', 'endpoint'].includes(x.kind) ? 'use' : '';
    const seats = x.perSeat && c.scenario?.seats > 1 ? c.scenario.seats : null;
    // What a usage bill's screen cost leaves out is said with it (D-6): the first named unknown,
    // its note in brackets dropped, and how many more ("reasoning tokens", "… and 2 other costs").
    const left =
      partial && per === 'use' ? unknownWords(mc).map((u) => u.replace(/\s*\([^)]*\)/g, '')) : [];
    const notCounting = left.length
      ? say1(
          left.length > 1
            ? 'cost.headline.spoken.not_counting_more'
            : 'cost.headline.spoken.not_counting',
          {
            what: left[0],
            more: left.length - 1,
          },
        )
      : '';
    const paidSaid = [
      say1(`cost.headline.spoken.month${seats ? '_seats' : per ? `_${per}` : ''}`, {
        amount: `${est || partial ? 'about ' : ''}${fig}`,
        seats,
      }),
      notCounting,
    ]
      .filter(Boolean)
      .join(', ');
    const short = `${fig}${partial ? '+' : ''}/mo`;
    // A free tier for it (D-4) is said first, with what it costs in privacy.
    const ft = mc.freeTier;
    return {
      text: x.cost,
      spoken:
        mc.amount === 0 && x.kind === 'plan'
          ? say1('cost.headline.spoken.free')
          : ft
            ? say1(`cost.headline.spoken.free_tier${ft.trainsOnPrompts ? '_trains' : ''}`, {
                paid: paidSaid,
              })
            : paidSaid,
      short: ft ? say1('cost.headline.short.free_tier', { paid: short }) : short,
      upfront: null,
      monthly: mc.amount,
      energy: null,
    };
  }
  // A machine of yours: its price (hwPrice), and its energy where the plan works it out (a server).
  const p = c.hwPrice;
  if (!p) return null;
  up = {
    amount: p.priceUsd ?? null,
    figure: p.priceUsd != null ? money(p.priceUsd) : null,
    what: phrases.has(`cost.headline.what.${p.priceScope}`)
      ? say1(`cost.headline.what.${p.priceScope}`)
      : '',
    unknown: p.priceUsd == null ? say1('price.row', { item: p }) : null,
    scope: p.priceScope,
    rest: restOf(p.priceScope),
  };
  const fm = c.facility?.monthly;
  if (fm?.amount != null)
    month = {
      amount: fm.amount,
      figure: approx(fm.amount, 'USD'),
      estimate: true,
      upper: Boolean(fm.upper),
      partial: !fm.upper && Boolean(fm.partial || fm.unknowns?.length),
      energy: 'all',
      unknowns: unknownWords(fm),
    };
  return headlineWords(up, month, null);
}

/**
 * The headline's words from its parts (costHeadline): `up` ({ amount, figure, about, asOf, what,
 * unknown }) and `month` ({ amount, figure, estimate, partial, energy: 'all' | 'rent' | amount |
 * null, energyAmount, parts, unknowns }): 'rent' is energy plus colocation rent, a range (D-2).
 * `monthText` stands for a month that is not energy and is already worded (x.cost).
 */
function headlineWords(up, month, monthText) {
  // A rounded store price says "about" and the day it was read (D-4).
  const upFigure = up?.figure != null ? `${up.about ? 'about ' : ''}${up.figure}` : null;
  const upText = up
    ? upFigure != null
      ? say1('cost.headline.upfront', {
          amount: upFigure,
          what: `${up.what ? ` ${up.what}` : ''}${up.asOf ? ` (${up.asOf})` : ''}`,
        }) + (up.rest ? ` + ${say1(`cost.headline.rest.${up.rest}`)}` : '')
      : say1('cost.headline.upfront_unknown', { words: up.unknown ?? say1('upfront.unknown') })
    : '';
  // Said with a card-only figure: what it covers, and the unpriced rest as unknown (D-2). A whole
  // system's price says neither (its nodes are on screen; the voice keeps room for its speed).
  const restSaid = up?.rest ? say1(`cost.headline.spoken.rest.${up.rest}`) : '';
  const upWords = {
    what: restSaid && up.what ? ` ${up.what}` : '',
    // Mid-sentence ("…, the rest of the computer unknown, and …") and at a clause's end.
    rest: restSaid ? `, ${restSaid},` : '',
    restEnd: restSaid ? `; ${restSaid}` : '',
  };
  // Energy at full power around the clock is an upper bound (D6): "up to", never "about … +".
  const about = (m) =>
    m.upper && m.energy === 'all'
      ? `up to ${m.figure}`
      : `${m.estimate ? 'about ' : ''}${m.figure}`;
  const unknownsKey = (key) => (month.unknowns?.length ? `${key}_partial` : key);
  const mText = month
    ? month.energy === 'all'
      ? say1(unknownsKey('cost.headline.energy'), {
          amount: about(month),
          unknowns: month.unknowns ?? [],
        })
      : month.energy === 'rent'
        ? say1(unknownsKey('cost.headline.rent'), {
            amount: about(month),
            ...month.parts,
            unknowns: month.unknowns ?? [],
          })
        : (monthText ?? say1('cost.headline.month', { amount: about(month) }))
    : '';
  const text = [upText, mText].filter(Boolean).join(' + ');
  const energy = month?.energy === 'all';
  const rent = month?.energy === 'rent';
  const spoken =
    upFigure != null && month
      ? say1(
          energy
            ? 'cost.headline.spoken.upfront_energy'
            : rent
              ? 'cost.headline.spoken.upfront_rent'
              : 'cost.headline.spoken.upfront_month',
          {
            upfront: upFigure.replace(/\+$/, ''),
            ...upWords,
            // A range is two figures: the voice says where it starts, the screen the range (a
            // result line says at most three numbers, speech.js MAX_RESULT_NUMBERS).
            amount: rent ? `from ${approx(month.amount, 'USD')}` : about(month),
          },
        )
      : upFigure != null
        ? say1(
            phrases.has(`cost.headline.spoken.lists.${up.scope}`)
              ? `cost.headline.spoken.lists.${up.scope}`
              : 'cost.headline.spoken.upfront',
            { amount: upFigure.replace(/\+$/, ''), ...upWords },
          )
        : month
          ? say1(
              energy
                ? 'cost.headline.spoken.energy'
                : rent
                  ? 'cost.headline.spoken.rent'
                  : 'cost.headline.spoken.month',
              { amount: about(month) },
            )
          : null;
  const plus = month?.partial ? '+' : '';
  const tail = energy ? ' energy' : rent ? ' with rent' : '';
  // A card-only price says so even in a pill ("$1,198 cards + $79/mo energy").
  const cards = up?.rest ? (up.scope === 'gpu' ? ' card' : ' cards') : '';
  const short =
    up?.figure != null && month
      ? `${up.figure}${cards} + ${month.upper && energy ? 'up to ' : ''}${month.figure}${plus}/mo${tail}`
      : up?.figure != null
        ? `${up.figure}${cards} up front`
        : month
          ? `${month.upper && energy ? 'up to ' : ''}${month.figure}${plus}/mo${tail}`
          : 'cost unknown';
  return {
    text,
    spoken,
    short,
    upfront: up?.amount ?? null,
    monthly: month?.amount ?? null,
    energy: energy
      ? (month?.amount ?? null)
      : rent
        ? (month.energyAmount ?? null)
        : typeof month?.energy === 'number'
          ? month.energy
          : null,
  };
}

/**
 * The API shortlist's order (providers.js apiRanked): the picks and the benchmark they compare,
 * or by cost when no benchmark is shared. The providers' (hostedRanked): speed and price picks,
 * where speed and prices come from, and the model's own score once, as it is the same on each.
 * Null for other routes (the rail words theirs).
 */
function orderNote(c, list) {
  if (list[0]?.kind === 'endpoint') {
    const q = list[0].quality;
    const words = { task: q?.task.label.toLowerCase(), model: c.model?.name ?? 'this model' };
    const measured = list.some((x) => x.facts?.some((f) => f.key === 'tps'));
    // One measured provider is compared with none (providers.js namePick): never "fastest"; nor
    // is one whose readings overlap another's (D-6).
    const one = list.some((x) => x.pickOf?.only_measured != null);
    const fastest = list.some((x) => x.pickOf?.fastest != null);
    return [
      say1(
        one
          ? 'shortlist.order.endpoint_one'
          : !measured
            ? 'shortlist.order.endpoint_unmeasured'
            : fastest
              ? 'shortlist.order.endpoint'
              : 'shortlist.order.endpoint_overlap',
      ),
      q?.score
        ? say1('shortlist.order.endpoint_score', {
            ...words,
            score: q.score.text,
            bench: q.score.vendor
              ? say1('shortlist.bench_vendor', { name: q.score.name })
              : q.score.name,
          })
        : q
          ? say1('shortlist.order.endpoint_unscored', words)
          : '',
    ]
      .filter(Boolean)
      .join(' ');
  }
  if (list[0]?.kind !== 'api') return null;
  const b = c.rankBench;
  const task = c.task?.label.toLowerCase();
  if (!task) return say1('shortlist.order.api_cost');
  if (!b) return say1('shortlist.order.api_unscored', { task });
  return say1('shortlist.order.api', {
    task,
    bench: b.vendor ? say1('shortlist.bench_vendor', { name: b.name }) : b.name,
  });
}

/** The evidence in words: what is missing, what needs a signature, and where the questions are. */
function evidenceWords(ev, open, unsigned, checklistKey) {
  return [
    open.length ? say1('evidence.missing', { what: reqList(open) }) : '',
    unsigned.length ? say1('evidence.unsigned', { what: reqList(unsigned) }) : '',
    ev.checklist.length
      ? say1(checklistKey, {
          count: ev.checklist.length,
          title: say1('evidence.questions_title', { count: ev.checklist.length }),
        })
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/**
 * Sentences for teams, regulated data, servers and hybrids: what was left out and why, what is
 * listed apart as not confirmed, the evidence still missing (never a verdict), seats beside the
 * peak, the load at target beside one node down, the facility bill, and the legs of a hybrid.
 */
function phase3Words(c) {
  const excluded = (c.excluded ?? []).slice(0, 3);
  const apart = c.notConfirmed ?? [];
  const ev = c.evidence;
  const missing = [...new Set((ev?.missing ?? []).map((m) => m.req))];
  const unsigned = (ev?.missing ?? []).filter((m) => m.why === 'signature').map((m) => m.req);
  const open = missing.filter((k) => !unsigned.includes(k));
  const legs = c.legs ?? [];
  const total = c.hybridTotal;
  return {
    excludedLine: excluded.length
      ? say1('shortlist.excluded', {
          items: excluded.map((e) =>
            say1('shortlist.excluded_item', {
              title: e.title,
              why: e.why ?? (e.whyCode ? say1(`excluded.${e.whyCode}`) : say1('excluded.other')),
            }),
          ),
        })
      : '',
    notConfirmedLine: apart.length
      ? say1('shortlist.not_confirmed', {
          items: [
            ...apart
              .slice(0, 3)
              .map((x) =>
                x.unresolvedText
                  ? say1('shortlist.not_confirmed_item', { title: x.title, what: x.unresolvedText })
                  : x.title,
              ),
            ...(apart.length > 3 ? [say1('shortlist.more_count', { n: apart.length - 3 })] : []),
          ],
        })
      : '',
    // A rental states nothing about training: under the no-training rule none is confirmed.
    trainingLine:
      c.route === 'rented_gpu' && c.values?.dataBoundary === 'no_training'
        ? say1('shortlist.rental_training')
        : '',
    missingCount: missing.length,
    // On the evidence panel itself its questions are on screen; anywhere else the reply names the
    // link that opens them (rail.js foot, titled 'evidence.questions_title'), never "on screen".
    evidenceLine: ev ? evidenceWords(ev, open, unsigned, 'evidence.checklist') : '',
    evidenceTapLine: ev ? evidenceWords(ev, open, unsigned, 'evidence.checklist_tap') : '',
    licenseLine:
      c.license && c.load?.peakStreams != null
        ? say1('license.line', {
            seats: c.license.seats,
            peak: ofYours(c, 'peakConcurrency', c.load.peakStreams),
            amount: c.license.monthly != null ? money(c.license.monthly) : null,
          })
        : '',
    loadLine: c.load && !c.load.vendorRun ? loadWords(c.load) : '',
    facilityLine: facilityWords(c.facility),
    legsLine: legs.length
      ? say1('legs.line', {
          items: legs.map((l) =>
            say1(l.share == null ? 'legs.item' : 'legs.item_share', {
              data: say1(`legclass.label.${l.dataClass}`),
              route: say1(`route.spoken.${l.route}`),
              share: l.share,
            }),
          ),
        })
      : '',
    // A hybrid leg being picked: its options are priced for its share of the traffic, said so in
    // the sentence that quotes the prices (the caption keeps only that one).
    ...legShareWords(c),
    legShareTag: c.legShare ? ` · ${say1('leg.share_tag', { share: c.legShare.share })}` : '',
    totalLine: total
      ? total.amount == null
        ? say1('legs.total_unknown')
        : say1(total.partial ? 'legs.total_partial' : 'legs.total', {
            // What the split buys once (its own hardware), before its month (D-1): what the sum
            // covers, and the rest of the computer as unknown when it is graphics cards alone (D-2).
            upfront:
              total.upfront?.amount != null
                ? `${say1('legs.total_upfront', {
                    amount: `${money(total.upfront.amount)}${total.upfront.partial ? '+' : ''}`,
                    what: say1(
                      phrases.has(`cost.headline.what.${total.upfront.cover}`)
                        ? `cost.headline.what.${total.upfront.cover}`
                        : 'cost.headline.what.onsite',
                    ),
                  })}${restOf(total.upfront.cover) ? ` + ${say1(`cost.headline.rest.${restOf(total.upfront.cover)}`)}` : ''} + `
                : '',
            // A usage bill rounded to 0 is under a cent, not free (only a plan fee of 0 is free).
            amount:
              total.amount === 0 &&
              legs.some((l) => l.monthlyCost.amount === 0 && l.monthlyCost.basisCode !== 'plan')
                ? 'under $0.01'
                : figureOf(total.amount, total.estimate),
            // The part of the month that is energy, named as energy.
            energy:
              total.energy == null
                ? ''
                : Math.abs(total.energy - total.amount) < 0.005
                  ? ` ${say1('legs.total_energy_all')}`
                  : total.amount > 0 && total.energy / total.amount >= 0.95
                    ? say1('legs.total_energy_most')
                    : say1('legs.total_energy', { amount: approx(total.energy, 'USD') }),
            // A leg without a cost is named by its data; a leg whose cost leaves something out
            // (reasoning tokens, storage) names what, so the sentence never ends "the part for,".
            unknowns: legs
              .filter((l) => l.monthlyCost.amount == null || l.monthlyCost.partial)
              .map((l) => {
                const data = say1(`legclass.label.${l.dataClass}`);
                const what = l.monthlyCost.amount == null ? [] : unknownWords(l.monthlyCost);
                return what.length ? say1('legs.unknown_part', { what, data }) : data;
              }),
          }) +
          (total.promo && total.regular?.amount != null
            ? ' ' +
              say1('legs.total_intro', {
                until: dayText(total.promo.until),
                regular: money(total.regular.amount),
              })
            : '')
      : '',
  };
}

const unknownWords = (cost) =>
  (cost?.unknowns ?? []).map((u) => (phrases.has(`unknown.${u}`) ? say1(`unknown.${u}`) : u));

/**
 * A number the visitor stated, as the part a hybrid leg serves of it ("5 of your 10"), when the
 * figure is that leg's share; else the figure as it is.
 */
function ofYours(c, id, n) {
  const total = c.values?.[id];
  return c.legShare && total != null && total !== '' && Number(total) !== n
    ? say1('leg.of_yours', { n, total: Number(total) })
    : n;
}

/**
 * What the hybrid leg being picked is sized for, as its share of each number the visitor said
 * that is asked here and applies to that leg's route: a sentence (`legShareLine`), a clause after
 * a shortlist's subject (`legShareFor`), and the requests a day after the visitor's own figure
 * (`legShareAt`).
 */
function legShareWords(c) {
  const leg = c.legShare;
  const none = { legShareLine: '', legShareFor: '', legShareAt: '' };
  if (!leg) return none;
  const ids = LEG_SCALED.filter(
    (id) =>
      c.values?.[id] != null &&
      c.values[id] !== '' &&
      inRouteOf(id, [leg.route]) &&
      SLOT(id).relevant(c),
  );
  if (!ids.length) return none;
  const n = (id) => legShareOf(c.values[id], leg.share);
  const parts = ids.map((id) => say1(`leg.share.${id}`, { n: n(id), total: Number(c.values[id]) }));
  return {
    legShareLine: say1('leg.share_line', {
      share: leg.share,
      route: say1(`route.spoken.${leg.route}`),
      parts,
    }),
    legShareFor: `, ${say1('leg.share_for', { share: leg.share, parts })}`,
    legShareAt: ids.includes('requestsPerDay')
      ? ` (${say1('leg.share_at', { share: leg.share, n: n('requestsPerDay') })})`
      : '',
  };
}

/**
 * In a hybrid, a number every leg serves a share of keeps the visitor's own figure, and each leg
 * the step applies to shows its share beside it ("100 requests a day · Own server 50 · Model API
 * 50"). A leg with all the work, or no stated share, adds nothing.
 */
function legSharesPill(c, id) {
  if (c.route !== 'hybrid' || !LEG_SCALED.includes(id)) return null;
  const said = c.values?.[id];
  if (said == null || said === '') return null;
  const legs = (c.legs ?? []).filter(
    (l) => l.share > 0 && l.share < 100 && inRouteOf(id, [l.route]),
  );
  return legs.length
    ? legs.map((l) =>
        // One leg's share never breaks across lines ("Own server 70"): a crumb wraps between legs.
        say1('pill.leg_share', {
          route: say1(`route.short.${l.route}`),
          n: legShareOf(said, l.share),
        }).replace(/ /g, '\u00a0'),
      )
    : null;
}

// `item` and `option` are read when an expression asks for them: a step's scope lists its options
// only then (slotScope).
const envOf = (c, scope = {}, changed, changedAny) => ({
  answers: c.values,
  context: c,
  get item() {
    return scope.item;
  },
  get option() {
    return scope.option;
  },
  changed,
  changedAny,
});

/**
 * Resolve a field spec: a template string, a literal, a list of { when, text } alternatives (first
 * that holds wins), or an object whose fields are resolved in turn ({ when } gates the whole object).
 * A template that is exactly one placeholder keeps the value's type ("{item.gb}" stays a number).
 */
export function resolve(spec, scope, env) {
  if (typeof spec === 'string') {
    const single = /^\{([^{}|@]+)\}$/.exec(spec);
    return single
      ? get(scope, single[1].trim())
      : phrases.render(spec, scope, { detail: scope.detail });
  }
  if (Array.isArray(spec)) {
    const hit = spec.find((alt) => alt.when === undefined || holds(alt.when, env));
    return hit ? resolve(hit.text, scope, env) : undefined;
  }
  if (spec && typeof spec === 'object') {
    if ('when' in spec && !holds(spec.when, env)) return undefined;
    const keys = Object.keys(spec).filter((k) => k !== 'when');
    if (keys.length === 1 && keys[0] === 'text') return resolve(spec.text, scope, env);
    return Object.fromEntries(keys.map((k) => [k, resolve(spec[k], scope, env)]));
  }
  return spec;
}

const OPTION_LITERALS = new Set(['transient', 'effect']);

function buildOptions(spec, c) {
  const sources = Array.isArray(spec.options) ? spec.options : spec.options ? [spec.options] : [];
  const out = [];
  for (const source of sources) {
    let items = source.list ?? COLLECTIONS[source.from](c);
    // One field ("-created": newest first) or several, comma-separated, each breaking the ties of
    // the one before; `{ when, text }` alternatives order by route (the hosted model step).
    const order =
      typeof source.orderBy === 'string' ? source.orderBy : resolve(source.orderBy, c, envOf(c));
    if (order) {
      const keys = order.split(',').map((k) => [k.replace(/^-/, ''), k.startsWith('-') ? -1 : 1]);
      items = [...items].sort((a, b) => {
        for (const [key, dir] of keys) {
          const d = String(a[key]).localeCompare(String(b[key])) * dir;
          if (d) return d;
        }
        return 0;
      });
    }
    for (const item of items) {
      const fields = source.item ?? item;
      const scope = { ...c, item };
      const env = envOf(c, scope);
      if (source.where && !holds(source.where, env)) continue;
      const option = { item };
      for (const [k, v] of Object.entries(fields))
        option[k] = OPTION_LITERALS.has(k) ? v : resolve(v, scope, env);
      if (option.disabled === undefined) delete option.disabled;
      out.push(option);
    }
  }
  // Recommendation: the first rule (in schema order) that an enabled option satisfies picks it.
  for (const rule of spec.recommend ?? []) {
    const pick = out.find((o) => !o.disabled && holds(rule.when, envOf(c, { item: o.item })));
    if (!pick) continue;
    pick.recommended = true;
    pick.because = resolve(
      rule.because,
      { ...c, item: pick.item, option: pick },
      envOf(c, { item: pick.item }),
    );
    break;
  }
  return out;
}

/**
 * A step's words see its options, the one chosen and the suggested one. Each is worked out when
 * first read: a chip that names the build's model ("{model.short}") rates no other model.
 */
function slotScope(slot, c, extra = {}) {
  const once = (make) => {
    let done = false;
    let value;
    return () => {
      if (!done) {
        value = make();
        done = true;
      }
      return value;
    };
  };
  const options = once(() => (slot.kind === 'choice' ? slot.options(c) : []));
  const selected = once(
    () =>
      options().find((o) => String(o.value) === String(c.values[slot.id])) ??
      (c.values[slot.id] != null ? slot.option(c, c.values[slot.id]) : undefined),
  );
  const lazy = (get) => ({ get, enumerable: true, configurable: true });
  const scope = { ...c };
  Object.defineProperties(scope, {
    options: lazy(options),
    // What can be said aloud as choices: only options that can actually be picked.
    optionsSpoken: lazy(
      once(() =>
        options()
          .filter((o) => !o.disabled)
          .map((o) => o.spoken),
      ),
    ),
    optionLabels: lazy(
      once(() =>
        options()
          .filter((o) => !o.disabled)
          .map((o) => o.label),
      ),
    ),
    selected: lazy(selected),
    // The option a `recommend` rule picked, for words that name it ("Here's my pick: …").
    suggested: lazy(once(() => options().find((o) => o.recommended && !o.disabled))),
    option: lazy(selected),
    item: lazy(() => selected()?.item),
  });
  for (const [k, value] of Object.entries(extra))
    Object.defineProperty(scope, k, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return scope;
}

function renderItems(slot, sec, c, r, scope) {
  const items = [];
  let hidden = [];
  let more = [];
  (sec.items ?? []).forEach((spec, i) => {
    const item = resolve(spec, scope, envOf(c, scope));
    if (item) items.push({ key: `${slot.id}-${spec.key ?? i}`, ...item });
  });
  if (sec.from === 'options') {
    // One option as a drawn item: its fields from the section's spec, its action and highlight.
    const optionItem = (o) => {
      const s = { ...scope, item: o.item, option: o };
      const fields = resolve(sec.item, s, envOf(c, s));
      const hl = r.hl(slot.id, o.value);
      return {
        key: `${slot.id}-${o.value}`,
        action: r.act(slot.id, o.value),
        hl,
        solid: hl,
        ...fields,
        tip: sec.item.tip ? `${slot.id}:${o.value}` : undefined,
      };
    };
    let options = scope.options;
    if (sec.where)
      options = options.filter((o) => holds(sec.where, envOf(c, { item: o.item, option: o })));
    if (sec.limit && options.length > sec.limit) {
      // Highlighted, chosen or suggested options always stay on screen; the rest are named in a
      // note (and handed along as `more`, for a view that can unfold them).
      const keep = options.filter((o) => r.hl(slot.id, o.value) || o.recommended);
      const rest = options.filter((o) => !keep.includes(o));
      const shown = new Set([...keep, ...rest.slice(0, Math.max(0, sec.limit - keep.length))]);
      hidden = options.filter((o) => !shown.has(o));
      options = options.filter((o) => shown.has(o));
    }
    items.push(...options.map(optionItem));
    more = hidden.map(optionItem);
  }
  if (sec.each) {
    (get(c, sec.each) ?? []).slice(0, sec.limit ?? Infinity).forEach((each, i) => {
      const s = { ...scope, each };
      items.push({ key: `${slot.id}-${sec.each}-${i}`, ...resolve(sec.item, s, envOf(c, s)) });
    });
  }
  // Status is drawn as [tone, text].
  for (const it of [...items, ...more])
    if (it.status && !Array.isArray(it.status)) it.status = [it.status.tone, it.status.text];
  return { items, hidden, more };
}

export function renderSections(slot, specs, c, r, scope) {
  const out = [];
  specs.forEach((sec, i) => {
    if (sec.when !== undefined && !holds(sec.when, envOf(c, scope))) return;
    const key = `${slot.id}-${sec.type}-${i}`;
    if (sec.type === 'embed') out.push(...SLOT(sec.slot).render(c, { ...r, focused: false }));
    else if (sec.type === 'heading' || sec.type === 'text') {
      const text = resolve(sec.text, scope, envOf(c, scope));
      if (text) out.push({ type: sec.type, key, text, cls: sec.cls });
    } else if (sec.type === 'summary') {
      const lines = sec.lines
        .filter((l) => l.when === undefined || holds(l.when, envOf(c, scope)))
        .map((l) => [
          l.cls,
          resolve(l.text, scope, envOf(c, scope)),
          l.size,
          ...(l.src ? [lineSources(c, l.src)] : []),
        ])
        .filter((l) => l[1]);
      out.push({ type: 'summary', key, lines });
    } else {
      const { items, hidden, more } = renderItems(slot, sec, c, r, scope);
      out.push({ type: sec.type, key, w: sec.w, items, ...(more.length ? { more } : {}) });
      if (hidden.length && sec.more) {
        const s = { ...scope, count: hidden.length, hidden: hidden.map((o) => o.label) };
        out.push({ type: 'text', key: `${key}-more`, text: resolve(sec.more, s, envOf(c, s)) });
      }
    }
  });
  return out;
}

/**
 * A fact's page as a source row: { label, url, checked, status, note, priceDate }; null without a
 * URL. `priceDate` is the day a price is from (a maker's launch), apart from the day the record
 * was checked (D7).
 */
const sourceRow = (url, extra = {}) =>
  url
    ? {
        label: extra.label ?? null,
        url,
        checked: extra.checked ?? null,
        status: extra.status ?? 'sourced',
        ...(extra.note ? { note: extra.note } : {}),
        ...(extra.priceDate ? { priceDate: extra.priceDate } : {}),
      }
    : null;
/** Source rows, one per page and label, in order. */
const uniqueSources = (rows) => {
  const seen = new Set();
  return rows.filter((s) => {
    const k = s && `${s.url}|${s.label ?? ''}`;
    if (!s?.url || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
/** A cost's own source rows (offers.js `sources`: rates, prices, tariffs). */
const costRows = (mc) =>
  (mc?.sources ?? []).map((s) => sourceRow(s.url, { ...s, label: s.label ?? 'price' }));
/**
 * A machine price (providers.js machinePrice) as a source row: the maker's page, the day the price
 * is from and the day the record was checked, never one for the other (D7).
 */
const priceRow = (p) =>
  p?.price?.source
    ? sourceRow(p.price.source, {
        label: `price: ${p.price.basis ?? 'list price'}`,
        checked: p.priceChecked ?? p.price.checked ?? null,
        priceDate: p.price.date ?? null,
      })
    : null;
/**
 * The facility bill's pages, each beside the figure it is the source of (D-3): the price per kWh
 * of each energy line (EIA), the PUE (its own source, the Uptime Institute survey, where it is the
 * data-centre average), and the colocation rate cards it ranges over.
 */
function facilityRows(f) {
  if (!f) return [];
  const lines = f.lines ?? [];
  const energy = lines.filter((l) => l.rateUnit);
  return [
    ...energy.map((l) =>
      sourceRow(l.source, {
        label: say1('src.row.energy_price', { label: l.label }),
        checked: l.checked,
        status: l.status,
      }),
    ),
    ...(f.assumptions ?? [])
      .filter((a) => a.source)
      .map((a) => sourceRow(a.source, { label: a.label, checked: a.checked, status: a.status })),
    ...lines
      .filter((l) => !energy.includes(l))
      .flatMap((l) => [
        sourceRow(l.source, { label: l.label, checked: l.checked, status: l.status }),
        ...(l.retail?.sources ?? l.sources ?? []).map((s) =>
          sourceRow(s.url, {
            label: `colocation: ${s.label}`,
            checked: s.checked,
            status: 'sourced',
          }),
        ),
        ...(l.reference?.url
          ? [
              sourceRow(l.reference.url, {
                label: l.reference.citation,
                checked: l.reference.checked,
              }),
            ]
          : []),
      ]),
  ];
}
/** How the facility's month is worked out, in words; null before its power is known. */
function facilityDerived(f) {
  const rate = f?.lines?.find((l) => l.key === 'it')?.rate;
  return f?.itKw != null && rate != null
    ? say1('src.derived.energy', {
        kw: f.itKw,
        pue: f.pue,
        cents: Math.round(rate * 10000) / 100,
      })
    : null;
}

/**
 * A plan row's sources (D-3), by what the row states (schema `src`): `sources` (the pages its
 * figures come from, each with its check date) and `derived` (how a figure worked out here is
 * computed from them). A row with neither says its source is unknown; one worked out here names
 * its inputs' sources, never "unknown".
 */
function lineSources(c, what) {
  const x = c.candidate;
  const s = c.scenario ?? {};
  const out = (rows, derived = null) => ({ sources: uniqueSources(rows), derived });
  if (what === 'cost') {
    if (c.route === 'hybrid')
      return out(
        (c.legs ?? []).flatMap((l) => [
          ...costRows(l.monthlyCost),
          ...costRows(l.candidate?.upfront),
          ...facilityRows(l.candidate?.facility),
        ]),
        say1('src.derived.total'),
      );
    if (x?.kind === 'system')
      return out(
        [...costRows(x.upfront), ...facilityRows(x.facility ?? c.facility)],
        [
          x.upfront?.nodes > 1 && x.upfront.amount != null
            ? say1('src.derived.nodes', {
                each: money(x.upfront.amount / x.upfront.nodes),
                nodes: x.upfront.nodes,
              })
            : null,
          facilityDerived(x.facility ?? c.facility),
        ]
          .filter(Boolean)
          .join(' ') || null,
      );
    if (x) {
      const mc = x.monthlyCost;
      const derived = !estimated(mc)
        ? x.perSeat && s.seats > 1
          ? say1('src.derived.seats', { seats: s.seats })
          : null
        : x.kind === 'rental' && s.hoursPerMonth != null
          ? say1('src.derived.hours', { hours: s.hoursPerMonth })
          : s.requestsPerDay != null
            ? say1('src.derived.usage', {
                requests: s.requestsPerDay,
                input: s.inputTokens ?? 0,
                output: s.outputTokens ?? 0,
              })
            : null;
      return out(costRows(mc), derived);
    }
    return out([priceRow(c.hwPrice), ...facilityRows(c.facility)], facilityDerived(c.facility));
  }
  if (what === 'price') return out([priceRow(c.hwPrice)]);
  if (what === 'facility') {
    const f = x?.facility ?? c.facility;
    return out(facilityRows(f), facilityDerived(f));
  }
  if (what === 'load') return out([], say1('src.derived.load'));
  if (what === 'speed') {
    const tps = x?.facts?.find((f) => f.key === 'tps' && Number.isFinite(f.value));
    if (tps?.source && tps.status !== 'estimated')
      return out([
        sourceRow(tps.source, { label: 'speed', checked: tps.checked, status: 'measured' }),
      ]);
    // A plan or an API that publishes no speed: nothing estimated here, nothing to source.
    if (x && x.kind !== 'system' && !tps) return out([]);
    const m = x ? null : c.chosen?.measured;
    return out(
      [
        // An estimate's input page (a rental GPU's memory bandwidth), and a public run beside it.
        tps?.source
          ? sourceRow(tps.source, { label: 'bandwidth', checked: tps.checked, status: 'estimated' })
          : null,
        m?.source
          ? sourceRow(m.source, { label: 'a public measurement', checked: m.checked })
          : null,
      ],
      // Your own build has a Formula panel (Advanced); an offer's estimate (a rental, a server to
      // buy) has none, so its words never send you to one (D-8).
      x
        ? say1('src.derived.speed_offer')
        : phrases.say('src.derived.speed', {}, { detail: c.detail }),
    );
  }
  if (what === 'privacy') return out(privacySources(x?.privacy));
  // A price on request: the page whose Contact sales asks for a quote (D-5).
  if (what === 'quote')
    return out(
      x?.start?.url
        ? [sourceRow(x.start.url, { label: say1('plan.card.quote_source'), status: 'sourced' })]
        : [],
    );
  return out([]);
}

function facts(spec, c, value, slot) {
  const option = slot.option(c, value);
  const scope = { ...c, item: option?.item, option };
  const rows = [];
  for (const row of spec) {
    if (row.when !== undefined && !holds(row.when, envOf(c, scope))) continue;
    const each = row.each ? (get(scope, row.each) ?? []) : [undefined];
    for (const e of each) {
      const s = { ...scope, each: e };
      const env = envOf(c, s);
      const value = resolve(row.value, s, env);
      if (value == null || value === '') continue;
      rows.push([
        resolve(row.label, s, env),
        value,
        row.spoken ? resolve(row.spoken, s, env) : undefined,
      ]);
    }
  }
  return rows;
}

/**
 * A hybrid's legs as a finished answer, not an edit: two or three distinct routes, each with a
 * known data class; shares either all unset or all set and adding up to 100.
 */
function finalLegs(value) {
  const legs = legsOf(value);
  if (legs.length < 2 || legs.length > 3) return undefined;
  if (new Set(legs.map((l) => l.route)).size !== legs.length) return undefined;
  if (!legs.every((l) => LEG_ROUTES.includes(l.route) && LEG_CLASSES.includes(l.dataClass)))
    return undefined;
  const shares = legs.map((l) => l.share);
  const set = shares.filter((s) => s != null);
  if (set.length && (set.length !== legs.length || !set.every((s) => Number.isInteger(s) && s > 0)))
    return undefined;
  if (set.length && set.reduce((a, b) => a + b, 0) !== 100) return undefined;
  const canonical = legsValue(legs);
  return canonical === String(value) ? canonical : undefined;
}
const FINAL_VALUES = { legs: finalLegs };
// A step only speech asks (no rail render of its own: what it is for, users, the market) reopened
// by its chip or a figure part: its options under its question, so the rail never stands empty
// with the voice asking (S1).
const REOPENED = [{ type: 'chips', from: 'options', item: { label: '{option.label}', w: 170 } }];

function buildSlot(spec) {
  const listed = new WeakMap(); // context → its options
  const slot = {
    id: spec.id,
    // A finished value of a step whose options are only edits of its current value: returns the
    // canonical value, or undefined when it is not a complete valid answer.
    finalValue: FINAL_VALUES[spec.id],
    label: spec.label,
    topic: spec.topic ?? spec.label,
    summary: spec.summary !== false,
    plural: spec.plural ?? spec.label,
    autoSingle: Boolean(spec.autoSingle),
    priority: spec.priority ?? 0,
    icon: spec.icon,
    kind: spec.kind,
    static: Boolean(spec.static),
    // Steps that apply only on some routes: `inRoute` is false while another route is chosen (its
    // answers are parked); `isStatic` asks a static step ahead of time only on its routes, and a
    // static condition ({ … }) narrows that further (the API usage numbers: only on code routes).
    inRoute: (c) => inRouteOf(spec.id, c.routes),
    isStatic: (c) =>
      Boolean(spec.static) &&
      inRouteOf(spec.id, c.routes) &&
      (spec.static === true || holds(spec.static, envOf(c))),
    // Several answers at once ("I pay for ChatGPT Plus and Claude Pro"), stored joined by commas.
    multi: Boolean(spec.multi),
    // Answers another answer locks on (health data's BAA among the must-haves): the context key
    // listing them. Done with nothing else picked answers the step with them; it is never skipped.
    locked: (c) => (spec.locked ? (c?.[spec.locked] ?? []) : []),
    // Cap on options sent to Jev for this step (word overlap picks them, engine.js candidates).
    maxOptions: spec.maxOptions ?? null,
    // Typed questions about how the step was spoken of (schema `stance`: chosen / compared /
    // mentioned; `strength`: a must or a preference, with the value a preference softens to).
    stance: spec.stance ?? null,
    strength: spec.strength ?? null,
    // The same number heard by two steps: the step of the other route yields (seats vs users).
    twin: spec.twin ?? null,
    mentionSelects: Boolean(spec.mentionSelects),
    ack: spec.ack !== false,
    // A yes on this slot asks for a suggestion on the step at hand ("I don't know which one").
    requestsSuggestion: Boolean(spec.requestsSuggestion),
    // Choosing this step is evidence of the speaker's vocabulary (0 = everyday words … 4 = expert),
    // smoothed into the literacy like Jev's score: an everyday tile picked by click counts too.
    literacy: spec.literacy ?? null,
    jev: spec.jev,
    // A number step ({ min, max }): the listed options are what Jev chooses from; any whole number
    // in the range is a valid answer too (a stepper, or the exact number the speaker said).
    range: spec.range ?? null,
    // Steps that win when both are answered in the same utterance ("50 users" is a number of users,
    // not also a number of sessions at once).
    yieldsTo: spec.yieldsTo ?? [],
    // The value an unanswered step amounts to (no route = the own-computer path as before routes).
    unsetIs: spec.unsetIs ?? null,
    // Changing this step re-reads the finished build's summary (false for figures that only tune
    // the load, such as a number of users).
    summarize: spec.summarize !== false,
    // An alias resolves to an option by position ({ index }) or to the first option whose item
    // satisfies a condition ({ first }); unresolvable aliases resolve to undefined.
    aliases: (c) => [
      ...(spec.aliases ?? []).map((a) => {
        const options = slot.options(c);
        const hit =
          a.resolve.first !== undefined
            ? options.find((o) => !o.disabled && holds(a.resolve.first, envOf(c, { item: o.item })))
            : options[a.resolve.index];
        const say = a.say ? resolve(a.say, c, envOf(c)) : null;
        return { value: a.value, describe: a.describe, resolve: hit?.value, say };
      }),
      // "Use the suggested one": every step with suggestions understands it.
      ...(spec.recommend
        ? [
            {
              value: 'suggested',
              describe: PROMPTS.suggestedAlias,
              resolve: slot.options(c).find((o) => o.recommended && !o.disabled)?.value,
            },
          ]
        : []),
    ],
    // Machines a bare name ("a MacBook") stands for, said to be an assumed example (engine.js).
    assumedWhenBare: (spec.assumedWhenBare ?? []).map((x) => ({
      value: x.value,
      named: new RegExp(x.named, 'i'),
      unless: new RegExp(x.unless, 'i'),
      say: x.say,
    })),
    derive: spec.derive ?? null,
    // Which of the enabled options a preference matches it fills the step with: those meeting the
    // first `derive.prefer` condition any of them meets ("4-bit" names no file format), else all;
    // then the first in option order.
    derivePick: (c, options) => {
      for (const when of spec.derive?.prefer ?? []) {
        const hit = options.find((o) => holds(when, envOf(c, { item: o.item })));
        if (hit) return hit;
      }
      return options[0];
    },
    // An answer that belongs to another step's answer ({ slot, field }: a model to its family).
    // Changing that step drops an answer of this one that no longer belongs; choosing this step
    // directly makes that step follow it (engine.js applyTurn).
    belongsTo: spec.belongsTo ?? null,
    relevant: (c) => inRouteOf(spec.id, c.routes) && holds(spec.relevant, envOf(c)),
    // Still asked while unanswered, or until `openUntil` holds: an answer that does not settle the
    // step ("I only have a phone") is kept, and the step stays open.
    open: (c) =>
      c.values[spec.id] == null ||
      (spec.openUntil !== undefined && !holds(spec.openUntil, envOf(c))),
    required: (c) => holds(spec.required, envOf(c)),
    // Listed once per context (contexts are shared, makeContext): a turn checks and draws a step's
    // options many times over. Shared, so frozen; every caller gets its own array.
    options: (c) => {
      let list = listed.get(c);
      if (!list) listed.set(c, (list = buildOptions(spec, c).map(Object.freeze)));
      return [...list];
    },
    question: (c) => resolve(spec.question, slotScope(slot, c), envOf(c, slotScope(slot, c))),
    // Said when a suggestion was asked for but no option qualifies yet.
    noSuggestion: (c) =>
      spec.noSuggestion
        ? resolve(spec.noSuggestion, slotScope(slot, c), envOf(c, slotScope(slot, c)))
        : null,
    onSet: () => (spec.onSet ?? []).map((x) => ({ type: 'set', slot: x.slot, value: x.value })),
    pill: (c) => {
      if (!spec.pill) return null;
      const scope = slotScope(slot, c);
      const pill = resolve(spec.pill, scope, envOf(c, scope)) ?? null;
      if (!pill?.label) return pill;
      // The step chip's words come from one source in both modes: the pill at the plain detail
      // ("6-bit MLX" whether or not Advanced is on, r10 V-4).
      const plain =
        c.detail === CHIP_DETAIL
          ? pill.label
          : (resolve(
              spec.pill,
              Object.assign(Object.create(scope), { detail: CHIP_DETAIL }),
              envOf(c, scope),
            )?.label ?? pill.label);
      const shares = legSharesPill(c, spec.id);
      const withShares = (label) =>
        shares ? say1('pill.leg_shares', { label, legs: shares.join(' · ') }) : label;
      return { ...pill, label: withShares(pill.label), chip: withShares(plain) };
    },
    // A chip or a figure part reopens the step: it has a question of its own to show (S1).
    reopens: Boolean(spec.render?.length || spec.question),
    render: (c, r) => {
      const scope = slotScope(slot, c, {
        revisiting: r.focused ? phrases.say('word.revisiting') : '',
      });
      if (spec.render?.length || !r.focused || !spec.question)
        return renderSections(slot, spec.render ?? [], c, r, scope);
      return [
        { type: 'heading', key: `${slot.id}-heading`, text: slot.question(c) },
        ...renderSections(slot, REOPENED, c, r, scope),
      ];
    },
  };
  if (spec.unsupported)
    slot.unsupported = {
      describe: spec.unsupported.describe,
      say: (c) => resolve(spec.unsupported.say, slotScope(slot, c), envOf(c)),
    };
  if (spec.spoken) slot.spoken = (c) => resolve(spec.spoken, c, envOf(c));
  if (spec.facts) slot.facts = (c, value) => facts(spec.facts, c, value, slot);
  if (spec.say)
    slot.say = (c, value) => {
      const option = slot.option(c, value);
      const scope = { ...c, item: option?.item, option };
      return resolve(spec.say, scope, envOf(c, scope));
    };
  /**
   * Resolve an option's side effects ({ when, slot, value, assumed }) into actions. `assumed`: the
   * value is an example for what was said (a gaming PC's card), marked until stated (engine.js).
   */
  slot.effects = (c, option) =>
    (option.effect ?? [])
      .filter((e) => e.when === undefined || holds(e.when, envOf(c, { item: option.item })))
      .map((e) => ({
        type: 'set',
        slot: e.slot,
        value: resolve(e.value, { ...c, item: option.item }, envOf(c)),
        ...(e.assumed ? { assumed: true } : {}),
      }));
  /**
   * The option for a value: a listed one; for a number step any whole number in its range; for a
   * step with several answers, the listed options joined ("chatgpt-plus,claude-pro").
   */
  slot.option = (c, value) => {
    if (slot.kind !== 'choice') return undefined;
    const options = slot.options(c);
    const listed = options.find((o) => String(o.value) === String(value));
    if (listed) return listed;
    if (spec.multi && String(value).includes(',')) {
      const parts = String(value)
        .split(',')
        .map((v) => options.find((o) => String(o.value) === v));
      if (parts.some((p) => !p)) return undefined;
      return {
        value: String(value),
        label: phrases.list(parts.map((p) => p.label)),
        spoken: phrases.list(parts.map((p) => p.spoken)),
        parts,
        item: parts[0].item,
        effect: parts[0].effect,
      };
    }
    if (!spec.range) return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < spec.range.min || n > spec.range.max) return undefined;
    return buildOptions({ options: { ...spec.options, list: [{ n }] } }, c)[0];
  };
  // A step whose rows are a collection's rows as they are (no `where`, never disabled, the row's
  // id as the value) offers a value when a row has that id: checking that an answer still stands
  // then rates no row (COLLECTIONS `ids`).
  const src = spec.options && !Array.isArray(spec.options) ? spec.options : null;
  const byId =
    src?.from &&
    !src.where &&
    src.item &&
    !('disabled' in src.item) &&
    src.item.value === '{item.id}' &&
    !spec.multi &&
    !spec.range;
  /** Whether `value` is an option of this step in this context, and not disabled. */
  slot.offers = (c, value) => {
    const ids = byId && !listed.has(c) ? COLLECTIONS[src.from].ids : null;
    if (ids) return ids(c).has(String(value));
    const option =
      slot.options(c).find((o) => String(o.value) === String(value)) ?? slot.option(c, value);
    return Boolean(option && !option.disabled);
  };
  return slot;
}

export const SLOTS = schema.slots.map(buildSlot);
export const SLOT = (id) => SLOTS.find((s) => s.id === id);

/** Left-column machine picture. */
export function machineView(c) {
  const spec = schema.views.machine;
  if (!holds(spec.when, envOf(c))) return null;
  const env = envOf(c);
  return {
    drawing: resolve(spec.drawing, c, env),
    lines: spec.lines
      .filter((l) => l.when === undefined || holds(l.when, env))
      .map((l) => resolve(l.text, c, env)),
    memFrac: resolve(spec.memFrac, c, env) ?? 0,
    memLabel: resolve(spec.memLabel, c, env),
  };
}

const COMPLETE = { id: 'complete' };

/**
 * The finished view: a hybrid's legs, a route's chosen candidate, or the local build. Steps embedded
 * in it (a tariff, a spare node) keep their own options, actions and highlights.
 */
const completeSpec = (c) =>
  c.route === 'hybrid' && schema.views.hybrid
    ? schema.views.hybrid
    : c.candidate && schema.views.route
      ? schema.views.route
      : schema.views.complete;

/** Right column when every open question is answered: the local build, or a route's choice. */
export function completeView(c) {
  const spec = completeSpec(c);
  if (!holds(spec.when, envOf(c))) return [];
  const scope = { ...c, item: c.candidate ?? c.chosen };
  const helpers = {
    hl: (slotId, value) => String(c.values[slotId]) === String(value),
    act: (slotId, value) => `set:${slotId}:${value}`,
  };
  return renderSections(COMPLETE, spec.sections, c, helpers, scope);
}

const MEMBERS = { id: 'members' };

/**
 * The members of the repeatable group (models on this machine), with the finished build
 * (`complete`) and whenever there are several. Empty when the view's condition does not hold.
 */
export function membersView(c, complete) {
  const spec = schema.views.members;
  if (!spec) return [];
  const cc = { ...c, complete };
  if (!holds(spec.when, envOf(cc))) return [];
  return renderSections(MEMBERS, spec.sections, cc, { hl: () => false, act: () => '' }, cc);
}

export function completeSay(c) {
  const spec = completeSpec(c);
  const scope = { ...c, item: c.candidate ?? c.chosen };
  return holds(spec.when, envOf(c)) ? resolve(spec.say, scope, envOf(c)) : '';
}

/**
 * Lines said once per conversation (`conversation.once`): the ids whose condition holds now and
 * that were not said yet (`told`).
 */
export function onceDue(c, told = []) {
  return (CONVERSATION.once ?? [])
    .filter((x) => !told.includes(x.id) && holds(x.when, envOf(c)))
    .map((x) => x.id);
}

export const onceSay = (id, c) =>
  resolve(CONVERSATION.once.find((x) => x.id === id).say, c, envOf(c));

/**
 * What changed in the build, said after a turn, as one function per line (the engine works each
 * out for the screen, and again in spoken words for the one it says). `changed`: steps of the
 * model in view (and shared steps); `changedAny`: steps changed for any model on the machine.
 */
export function consequences(c, changed, changedAny = changed) {
  const env = envOf(c, {}, changed, changedAny);
  return schema.consequences
    .filter((x) => holds(x.when, env))
    .map((x) => () => resolve(x.say, c, env));
}

// ---------- explanations (knowledge.json, numbers from knowledge.js) ----------
// A concept is said at the speaker's detail level and followed by what it means for the build in
// view: the entry's `context` kinds pick phrasebook `explain.ctx.*` lines over the build's own
// numbers (knowledge.js buildFacts) and its options (chosen, suggested, ruled out). Kinds that need
// a build say so once when there is none yet; nothing is guessed.
const BUILD_KINDS = new Set(['speed', 'depth', 'faster', 'memory', 'estimate', 'kvcache']);
const sayIn = (c, key, scope = {}) => phrases.say(key, { ...c, ...scope }, { detail: c.detail });
const optionIn = (slot, c, value) =>
  value == null ? null : (slot.options(c).find((o) => String(o.value) === String(value)) ?? null);
const nameOf = (o) => o.spoken ?? o.label;

/** The option a concept names, in this build: chosen, suggested, ruled out, or beside another. */
function optionLines(slot, c, value) {
  if (!slot || !slot.inRoute(c) || !slot.relevant(c) || slot.kind !== 'choice') return [];
  const o = optionIn(slot, c, value);
  if (!o) return [];
  const current = optionIn(slot, c, c.values[slot.id]);
  const suggested = slot.options(c).find((x) => x.recommended && !x.disabled) ?? null;
  const s = { name: nameOf(o), label: slot.label, because: o.because };
  const same = (x) => x && String(x.value) === String(o.value);
  if (same(current))
    return [
      sayIn(
        c,
        same(suggested) ? 'explain.ctx.option.chosen_suggested' : 'explain.ctx.option.chosen',
        s,
      ),
    ];
  if (o.disabled) return [sayIn(c, 'explain.ctx.option.ruled_out', { ...s, reason: o.disabled })];
  if (current) return [sayIn(c, 'explain.ctx.option.instead', { ...s, current: nameOf(current) })];
  if (same(suggested)) return [sayIn(c, 'explain.ctx.option.suggested', s)];
  if (suggested)
    return [
      sayIn(c, 'explain.ctx.option.other', {
        ...s,
        suggested: nameOf(suggested),
        because: suggested.because,
      }),
    ];
  return [sayIn(c, 'explain.ctx.option.available', s)];
}

/** The step a concept explains: what the build has there, or what is suggested for it. */
function stepLines(slot, c) {
  if (!slot || !slot.inRoute(c) || !slot.relevant(c) || slot.kind !== 'choice') return [];
  const current = optionIn(slot, c, c.values[slot.id]);
  if (current)
    return [sayIn(c, 'explain.ctx.step.chosen', { label: slot.label, name: nameOf(current) })];
  const suggested = slot.options(c).find((x) => x.recommended && !x.disabled);
  return suggested
    ? [
        sayIn(c, 'explain.ctx.step.suggested', {
          label: slot.label,
          name: nameOf(suggested),
          because: suggested.because,
        }),
      ]
    : [];
}

/**
 * What would make the build faster (an entry's `levers`): a fact that holds (`fact`, optionally
 * `below` another times `factor`), or the first / fastest option of a step whose `field` beats
 * the current speed by `gain`.
 */
function leverItems(levers, c, scope) {
  const tps = scope.f?.tps;
  const items = [];
  for (const l of levers ?? []) {
    if (l.fact) {
      const v = get(scope, l.fact);
      if (!v) continue;
      if (l.below && !(v < (l.factor ?? 1) * (get(scope, l.below) ?? -Infinity))) continue;
      items.push(sayIn(c, l.say, scope));
    } else if (l.slot && tps) {
      const slot = SLOT(l.slot);
      if (!slot?.relevant(c) && !slot?.isStatic(c)) continue;
      const better = slot
        .options(c)
        .filter((o) => !o.disabled && String(o.value) !== String(c.values[slot.id]))
        .map((o) => ({ o, v: get(o.item ?? {}, l.field) }))
        .filter((x) => typeof x.v === 'number' && x.v >= l.gain * tps);
      const pick = l.pick === 'max' ? better.sort((a, b) => b.v - a.v)[0] : better[0];
      if (pick) items.push(sayIn(c, l.say, { ...scope, name: nameOf(pick.o), tps: pick.v }));
    }
  }
  return items;
}

function contextLines(entry, c, { step } = {}) {
  const f = buildFacts(c);
  const scope = {
    f,
    item: c.chosen,
    ctxK: Math.round(c.opts.contextTokens / 1024),
    maxK: c.model?.contextMax ? Math.round(c.model.contextMax / 1024) : null,
  };
  const say = (key, extra = {}) => sayIn(c, key, { ...scope, ...extra });
  const out = [];
  for (const kind of entry.context ?? []) {
    const n = out.length;
    if (kind === 'option' && entry.option)
      out.push(...optionLines(SLOT(entry.option.slot), c, entry.option.value));
    else if (kind === 'step') out.push(...stepLines(SLOT(entry.step ?? step), c));
    else if (kind === 'speed' && f?.tps) {
      out.push(say('explain.ctx.speed'));
      if (f.bound && phrases.has(`explain.ctx.bound.${f.bound}`))
        out.push(say(`explain.ctx.bound.${f.bound}`));
    } else if (kind === 'depth' && f?.tps && f.tpsFull) {
      out.push(say('explain.ctx.depth'));
      if (f.kvTip?.full) out.push(say('explain.ctx.depth_kv'));
    } else if (kind === 'faster' && f?.tps) {
      const items = leverItems(entry.levers, c, { ...c, ...scope });
      out.push(
        items.length ? say('explain.ctx.faster', { items }) : say('explain.ctx.faster_none'),
      );
    } else if (kind === 'memory' && f?.usedGb) {
      out.push(say('explain.ctx.memory'));
      if (c.chosen?.offloaded) out.push(say('explain.ctx.memory_ram'));
    } else if (kind === 'moe' && c.model) {
      const m = c.model;
      if (m.experts !== undefined && m.activeParamsB)
        out.push(
          say(
            m.experts?.total && m.experts?.active
              ? 'explain.ctx.moe'
              : 'explain.ctx.moe_counts_unknown',
          ),
        );
      else if (m.paramsSpoken) out.push(say('explain.ctx.dense'));
    } else if (kind === 'context' && c.model && scope.maxK) {
      out.push(say('explain.ctx.context'));
      if (f?.kvPerSessionGb) out.push(say('explain.ctx.context_kv'));
    } else if (kind === 'kvcache' && f) {
      if (f.kvTip?.gb) out.push(say('explain.ctx.kvcache.tip'));
      else if (f.kvGb) out.push(say('explain.ctx.kvcache.size'));
    } else if (kind === 'quant' && c.chosen) out.push(say('explain.ctx.quant'));
    else if (kind === 'offload' && c.chosen)
      out.push(say(c.chosen.offloaded ? 'explain.ctx.offload' : 'explain.ctx.offload_none'));
    else if (kind === 'estimate' && f?.tps && f.efficiencyPct != null)
      out.push(say('explain.ctx.estimate'));
    else if (kind === 'speculative' && f?.speculative) {
      const s = f.speculative;
      if (s.speedup != null) out.push(say('explain.ctx.spec.measured'));
      else if (s.supported) out.push(say('explain.ctx.spec.supported'));
      else if (s.mtpLayers || s.drafts) out.push(say('explain.ctx.spec.model'));
    }
    if (
      out.length === n &&
      BUILD_KINDS.has(kind) &&
      !f &&
      !out.includes(say('explain.ctx.needs_build'))
    )
      out.push(say('explain.ctx.needs_build'));
  }
  return out.filter(Boolean);
}

/** Text of a concept at a detail level: plain first, then more, then the specifics. */
const levelTexts = (e, detail) =>
  detail <= 1 ? [e.short] : detail === 2 ? [e.short, e.detail] : [e.detail, e.technical];

/**
 * The Explain panel for a concept (null id: the index of every concept by category), with the
 * build's own lines, related concepts and sources. `step` is the step on screen ("why this one?").
 */
export function explainView(id, c, { step = null } = {}) {
  const detail = c.detail;
  const e = id ? entryOf(id) : null;
  const ui = (key, scope = {}) => phrases.say(`ui.explain.${key}`, scope);
  const labels = {
    heading: e ? ui('term', { title: e.title }) : ui('heading'),
    simpler: ui('simpler'),
    more: ui('more'),
    close: phrases.say('ui.close'),
    level: ui('level', { level: detail }),
    yourBuild: ui('your_build'),
    related: ui('related'),
    sources: ui('sources'),
    index: ui('index'),
  };
  if (!e)
    return {
      id: null,
      detail,
      labels,
      index: Object.entries(CATEGORIES).map(([key, label]) => ({
        key,
        label,
        items: ENTRIES.filter((x) => x.category === key).map((x) => ({ id: x.id, title: x.title })),
      })),
    };
  return {
    id: e.id,
    title: e.title,
    category: CATEGORIES[e.category] ?? '',
    detail,
    labels,
    texts: levelTexts(e, detail),
    build: contextLines(e, c, { step }),
    related: (e.related ?? [])
      .map(entryOf)
      .filter(Boolean)
      .map((x) => ({ id: x.id, title: x.title })),
    sources: e.sources.map((s) => ({
      ...s,
      checkedText: ui('checked', { checked: dayText(s.checked) }),
    })),
  };
}

/**
 * A concept said aloud: plain at detail 1–2, more at 3, the specifics from 4, then what it means
 * for this build. Asked as "why …?" the build's own reason comes first.
 */
export function explainSay(id, c, { why = false, step = null } = {}) {
  const e = entryOf(id);
  if (!e) return '';
  const text = c.detail <= 2 ? e.short : c.detail === 3 ? e.detail : e.technical;
  const lines = contextLines(e, c, { step });
  return (why && lines.length ? [...lines, text] : [text, ...lines]).join(' ');
}

/** A prompt template from schema.json, filled in. */
export const prompt = (template, scope = {}) => phrases.render(template, scope);

/** Words the speech recognizer should expect, taken from option fields named in schema.hearing. */
export function hearingTerms() {
  const c = makeContext({});
  return (schema.hearing?.keyterms ?? []).flatMap(({ slot, fields }) =>
    SLOT(slot)
      .options(c)
      .flatMap((o) => fields.map((f) => get(o, f)))
      .filter(Boolean),
  );
}
