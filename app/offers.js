// Shopping records for the routes that don't run on the user's own device: assistant app plans,
// closed-model API price sheets, open-model endpoints and GPU rentals; and for teams, regulated
// data, on-prem hardware and facilities: workspace admin facts, compliance evidence, servers,
// electricity and evidence checklists. Pure and synchronous: every function reads the snapshot
// files in offers/ and returns new plain objects. These are demo-only records, not contract
// types. Each visible number carries its source URL, checked date and status ('sourced' |
// 'inferred' | 'unknown' | 'vendor_states' | 'community'); an unknown is never shown as 0 or free,
// and a monthly cost with unknown parts is a known subtotal plus named unknowns. Evidence is never
// a verdict: outcomes are 'yes' (the vendor states it is offered), 'no' or 'not_confirmed'.
// Community data (models.dev, offers/models-dev.json) sits under the vendor files: it adds the API
// models and endpoints they don't price, and limits they leave unknown, never replacing a value.
import catalogFile from './catalog.json' with { type: 'json' };
import plansFile from './offers/plans.json' with { type: 'json' };
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import communityFile from './offers/models-dev.json' with { type: 'json' };
import rentalsFile from './offers/rentals.json' with { type: 'json' };
import teamAdminFile from './offers/team-admin.json' with { type: 'json' };
import complianceFile from './offers/compliance.json' with { type: 'json' };
import onpremFile from './offers/onprem.json' with { type: 'json' };
import facilityFile from './offers/facility.json' with { type: 'json' };
import checklistsFile from './offers/checklists.json' with { type: 'json' };
import coloFile from './offers/colo.json' with { type: 'json' };
import { UC, coloRange, dayText, localDate, ucExpand } from './offers/sources.js';
import { mergeApiModels, mergeEndpoints } from './offers/models-dev.js';
import priceHistoryFile from './offers/price-history.json' with { type: 'json' };
import { FIELDS as HISTORY_FIELDS, changeUrl, historyText } from './offers/price-history.js';
import { DAYS_PER_MONTH, approx, usd } from './units.js';
import { whenIn } from './late-data.js';

// The side files (models.dev, team admin, compliance, facility, checklists, colocation, price
// history) come after the first question in the page (late-data.js): what is made from them is
// made once they are in, or on first use.
export const SNAPSHOT = Object.freeze({
  plans: plansFile.snapshot,
  api: apiFile.snapshot,
  endpoints: endpointsFile.snapshot,
  rentals: rentalsFile.snapshot,
  get teamAdmin() {
    return teamAdminFile.snapshot;
  },
  get compliance() {
    return complianceFile.snapshot;
  },
  onprem: onpremFile.snapshot,
  get facility() {
    return facilityFile.snapshot;
  },
  get colo() {
    return coloFile.snapshot;
  },
  get checklists() {
    return checklistsFile.snapshot;
  },
  get community() {
    return communityFile.snapshot;
  },
});

const PRICED_MARKET = 'US';
const CURRENCY = 'USD';
const HOURS_PER_MONTH = 730;
const PER_M = 'USD per 1M tokens';

const marketId = (market) =>
  String(
    (market && typeof market === 'object' ? market.id : market) ?? PRICED_MARKET,
  ).toUpperCase();
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const cents = (v) => (v == null ? null : Math.round(v * 100) / 100);
// Usage bills stay exact (to a millionth of a dollar, past float noise): a sub-cent bill is
// ranked and shown as itself, never as the cent it rounds to.
const exact = (v) => (v == null ? null : Math.round(v * 1e6) / 1e6);
const byCostThenName = (cost, name) => (a, b) => {
  const ca = cost(a);
  const cb = cost(b);
  if (ca !== cb) {
    if (ca == null) return 1;
    if (cb == null) return -1;
    return ca - cb;
  }
  return name(a).localeCompare(name(b));
};

// ---------------------------------------------------------------- assistant app plans
// Which entitlement keys show that a plan covers a catalog need. General chat covers the
// everyday needs only as an inference; files and coding need their own sourced entitlement.
const NEED_KEYS = {
  writing: ['chat'],
  everyday: ['chat'],
  learning: ['chat'],
  private: ['chat'],
  documents: ['file_upload', 'image_understanding'],
  coding: ['agents_coding'],
};
const NEED_LABEL = {
  writing: 'writing',
  everyday: 'everyday questions',
  learning: 'learning help',
  private: 'private notes',
  documents: 'reading your files',
  coding: 'coding help',
};
const NEGATIVE = /^(no\b|none|not published|not available|n\/a)/i;

/** Why a price is missing, in one set of words: "not published" only when the record says so. */
export function priceGapWords(status) {
  return status === 'not_public'
    ? 'price not published'
    : status === 'not_verified'
      ? 'price unknown (not verified)'
      : status === 'not_applicable'
        ? 'not applicable'
        : 'price unknown';
}
const ELIGIBILITY_ORDER = { eligible: 0, not_confirmed: 1, excluded: 2 };

function needCoverage(plan, need) {
  const keys = NEED_KEYS[need];
  const hit = plan.entitlements.find(
    (e) => keys.includes(e.key) && !NEGATIVE.test(String(e.value)),
  );
  if (!hit) {
    return {
      need,
      label: NEED_LABEL[need],
      status: 'unknown',
      value: null,
      source: null,
      checked: null,
    };
  }
  const general = keys[0] === 'chat';
  return {
    need,
    label: NEED_LABEL[need],
    status: general ? 'inferred' : hit.status,
    value: hit.value,
    source: hit.source,
    checked: hit.checked,
    note: general ? 'general chat assistant; fit for this task not evaluated' : hit.note,
  };
}

// A plan's billing terms in plans.json: an annual commitment and month-to-month, each a price per
// seat (or person) a month with its source and date. A promotion (price-audit.mjs) lowers one term
// (`appliesTo`) for a while (`term`): it is shown on that term, beside the list price, while it is
// active and its end date (`until`) is not past; one without an end date only until its check is
// PROMO_FRESH_DAYS old. A promotion row that says neither is never shown.
const TERM_LABEL = { annual: 'billed annually', monthly: 'billed monthly' };
// An annual term the vendor bills by the month (`billed: 'monthly'`, Google Workspace): the year is
// a commitment, and nothing is paid up front.
const BY_MONTH = 'billed monthly on a one-year commitment';
const PROMO_FRESH_DAYS = 14;
/** Current UTC calendar day (YYYY-MM-DD): all dated offers and quote caches roll over at 00:00 UTC. */
export const quoteDay = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
const billedOn = (t, price) => t.kind !== 'promo' && (t.list ?? t.value) === price.value;
/**
 * The months of a year a promotion's term covers: "first 3 months" 3, "first year" 12; null when
 * the term says no length (the year is then costed at the list price, never at the promotion).
 */
export function promoMonthsOf(term) {
  const s = String(term ?? '').toLowerCase();
  const months = /(\d+)\s*months?\b/.exec(s);
  if (months) return Math.min(12, Number(months[1]));
  const years = /(?:(\d+)\s*)?years?\b/.exec(s);
  return years ? Math.min(12, 12 * Number(years[1] ?? 1)) : null;
}
/**
 * A total over `months` whose first `promoMonths` are at `promo` and the rest at `list` (D1): a
 * promotion lowers only its own months, never the whole year. `promoMonths` null: all at list.
 */
export function splitTotal(promo, list, promoMonths, months = 12) {
  const p = promoMonths == null ? 0 : Math.min(Math.max(promoMonths, 0), months);
  return promo * p + list * (months - p);
}
const promoScope = (p) =>
  (p.maxSeats != null ? ` on the first ${p.maxSeats} seats` : '') +
  (p.newCustomersOnly ? ' for new customers only' : '');

function customerStatusFor(plan, ownedProducts, workspaceCustomer) {
  if (ownedProducts.has(plan.product)) return 'existing';
  if (
    plan.product === 'Google Workspace' &&
    (workspaceCustomer === 'existing' || workspaceCustomer === 'new')
  )
    return workspaceCustomer;
  return 'unknown';
}

function billingTerms(plan, price, count, today, customerStatus) {
  if (price.value === 0) return [];
  const live = (b) =>
    b.kind === 'promo' &&
    b.active === true &&
    b.value != null &&
    (b.until ? b.until >= today : b.checked && daysBetween(b.checked, today) <= PROMO_FRESH_DAYS);
  const promos = (plan.billing ?? []).filter(live);
  // Said on the term itself, never in brackets a short row drops (D-6): what it is, until when,
  // and the list price it lowers. A promotion the page says only "up to" is said so, with the day
  // it was read (D2), as is one with no end date.
  const promoWords = (p, list) => {
    const term = p.term ? `${String(p.term).replace(/\s+/g, '-')} ` : '';
    const saving = p.percentOff != null ? `${p.percentOff}%` : usd(list - p.value);
    const offer = p.upTo
      ? `up to ${saving} off${p.term ? ` for the ${p.term}` : ''}`
      : `${term}promo`;
    const end = p.until ? ` until ${dayText(p.until)}` : ', end date not published';
    const checked = p.upTo || !p.until ? `, checked ${dayText(p.checked)}` : '';
    return `${offer}${promoScope(p)}${end}${checked}, list ${usd(list)}`;
  };
  const calcPromo = (p, b) => {
    const months = promoMonthsOf(p.term);
    // A cap limits the discount, never the number of seats billed.
    const discounted = Math.min(count, p.maxSeats ?? count);
    const month = cents(discounted * p.value + (count - discounted) * b.value);
    return {
      discounted,
      maxSeats: p.maxSeats,
      newCustomersOnly: Boolean(p.newCustomersOnly),
      until: p.until,
      term: p.term ?? null,
      months,
      upTo: p.upTo === true,
      checked: p.checked ?? null,
      value: p.value,
      list: b.value,
      amount: month,
      yearAmount: cents(splitTotal(month, b.value * count, months)),
      promoText: promoWords(p, b.value),
      product: plan.product,
      source: p.source ?? null,
      status: p.status ?? null,
      note: p.note ?? null,
    };
  };
  const terms = (plan.billing ?? [])
    .filter((b) => b.value != null && b.period === 'month' && TERM_LABEL[b.kind])
    .map((b) => {
      const rawPromo = promos.find((p) => p.appliesTo === b.kind && p.value < b.value) ?? null;
      // New-customer-only offers apply only when confirmed new; unknown keeps list pricing with
      // the offer carried as conditional, and existing customers see list pricing alone.
      const applyPromo =
        rawPromo && (!rawPromo.newCustomersOnly || customerStatus === 'new') ? rawPromo : null;
      const conditional =
        rawPromo && rawPromo.newCustomersOnly && customerStatus === 'unknown' ? rawPromo : null;
      const at = applyPromo ?? b;
      const applied = applyPromo ? calcPromo(applyPromo, b) : null;
      const conditionalPromo = conditional ? calcPromo(conditional, b) : null;
      const listMonth = cents(b.value * count);
      const listYear = cents(b.value * count * 12);
      return {
        kind: b.kind,
        units: count,
        label: b.billed === 'monthly' ? BY_MONTH : TERM_LABEL[b.kind],
        ...(b.billed ? { billed: b.billed } : {}),
        ...(applied ? { promoText: applied.promoText } : {}),
        value: at.value,
        ...(applied
          ? {
              list: b.value,
              promo: {
                discounted: applied.discounted,
                maxSeats: applied.maxSeats,
                newCustomersOnly: applied.newCustomersOnly,
                until: applied.until,
                term: applied.term,
                months: applied.months,
                upTo: applied.upTo,
                checked: applied.checked,
              },
            }
          : {}),
        ...(conditionalPromo ? { conditionalPromo } : {}),
        perSeat: Boolean(b.perSeat),
        amount: applied ? applied.amount : listMonth,
        yearAmount: applied ? applied.yearAmount : listYear,
        source: at.source ?? null,
        checked: at.checked ?? null,
        status: at.status ?? null,
        note: at.note ?? null,
      };
    });
  // The term the price (and so the monthly figure) is billed on comes first.
  const used = terms.find((t) => billedOn(t, price));
  return used ? [used, ...terms.filter((t) => t !== used)] : terms;
}

/**
 * A promoted term's first year in words (D1): "first 3 months at the promo price, then 9 at
 * list" ("up to" one: "at best"), a whole-year promotion as itself; '' without a promotion.
 */
export function promoYearWords(t) {
  const p = t?.promo;
  if (!p) return '';
  const limits = promoScope(p) + (p.upTo ? ' (at best)' : '');
  if (p.months == null) return 'promo length not published, so costed at list';
  if (p.months >= 12) return `${String(p.term).replace(/\s+/g, '-')} promo${limits}`;
  return `first ${p.months} month${p.months === 1 ? '' : 's'} at the promo price${limits}, then ${12 - p.months} at list`;
}

function planCost(plan, seats, us, today, customerStatus) {
  const unknowns = [];
  let price = plan.price;
  const freeEverywhere =
    price?.value === 0 && /global|included|where available/i.test(plan.priceRegion);
  if (!us && !freeEverywhere) {
    price = null;
    unknowns.push('price for your market');
  } else if (!price) {
    unknowns.push(plan.salesLed ? 'price on request (contact sales)' : priceGapWords(null));
  }
  unknowns.push(...plan.extraUnknowns);
  if (!price) {
    return {
      price: null,
      monthlyCost: {
        amount: null,
        currency: CURRENCY,
        basis: 'price unknown',
        partial: false,
        unknowns,
      },
    };
  }
  const minSeats = plan.seats?.min ?? 1;
  const perPerson = plan.scope === 'personal' || plan.scope === 'included';
  const count = price.perSeat ? Math.max(seats, minSeats) : perPerson ? seats : 1;
  const unit = price.perSeat ? 'seat' : perPerson ? 'person' : 'subscription';
  const amount = cents(price.value * count);
  const terms = us ? billingTerms(plan, price, count, today, customerStatus) : [];
  const term = terms.find((t) => billedOn(t, price));
  const billedAs = term?.kind ?? (price.annualOnly ? 'annual' : null);
  const billingLabel = term?.label ?? TERM_LABEL[billedAs];
  const basis = [
    price.value === 0
      ? 'free'
      : `${usd(price.value)}/month × ${count} ${unit}${count === 1 ? '' : 's'}`,
    billingLabel,
    price.value === 0 ? null : 'before tax',
    price.perSeat && count > seats ? `minimum ${minSeats} seats` : null,
  ]
    .filter(Boolean)
    .join(', ');
  // A year (D-3): at the cheapest annual billing the plan publishes, else twelve months at the
  // monthly rate, said so; never the monthly rate unnamed. A promotion lowers only its own months
  // (D1): "first 3 months" is 3 at the promo price and 9 at list, said so.
  const annual = terms
    .filter((t) => t.kind === 'annual')
    .sort((a, b) => a.yearAmount - b.yearAmount)[0];
  const yearly = annual?.billed === 'monthly' ? annual.label : 'billed yearly';
  const conditionalYear = (t) => {
    const cp = t?.conditionalPromo;
    if (!cp) return '';
    if (cp.months == null) return `; ${promoYearWords({ promo: cp })}`;
    const from = cp.upTo ? 'from ' : '';
    return `; new ${cp.product} customers: ${from}${usd(cp.yearAmount)} (${promoYearWords({ promo: cp })})`;
  };
  const year =
    price.value === 0
      ? null
      : annual
        ? {
            amount: annual.yearAmount,
            label: annual.promo
              ? `${yearly}, ${promoYearWords(annual)}`
              : `${yearly}${conditionalYear(annual)}`,
            source: annual.source,
            checked: annual.checked,
          }
        : {
            amount: cents(amount * 12),
            label: billedAs === 'annual' ? 'billed yearly' : 'at the monthly rate',
          };
  return {
    price,
    units: count,
    monthlyCost: {
      amount,
      currency: CURRENCY,
      basis,
      partial: unknowns.length > 0,
      unknowns,
      year,
      terms,
      billedAs,
      billingLabel,
    },
  };
}

function privacyCheck(plan, dataBoundary, hard, soft, notes) {
  const td = plan.privacy.trainingDefault.value;
  const oo = plan.privacy.optOut.value;
  if (dataBoundary === 'device_only') {
    hard.push(
      plan.scope === 'included'
        ? 'server features run on the vendor’s servers, not only on this device'
        : 'runs on the vendor’s servers; your words leave this device',
    );
    return;
  }
  if (td === 'off') {
    notes.push('not used for training by default');
    return;
  }
  if (oo === 'yes') {
    notes.push(
      td === 'on'
        ? 'trains on chats unless you turn it off in settings'
        : td === 'user_choice'
          ? 'training is your choice in settings'
          : 'training default not published; can be turned off in settings',
    );
    return;
  }
  if (dataBoundary !== 'no_training') {
    if (td === 'on') notes.push('trains on chats; opt-out not confirmed');
    return;
  }
  if (td === 'on' && oo === 'no') hard.push('trains on chats and offers no opt-out');
  else soft.push('no-training setting not confirmed on the vendor’s pages');
}

/** Whether a prompt of `inTok` tokens pays a model's long-context rates (one rule for every quote). */
export function isLongContext(lc, inTok) {
  return (
    lc != null &&
    inTok != null &&
    (lc.compare === 'gte' ? inTok >= lc.thresholdInputTokens : inTok > lc.thresholdInputTokens)
  );
}

/**
 * The long-context band a prompt of `inTok` tokens pays, or null for the standard rates. A model
 * with several context tiers (`longContextBands`, lowest first) pays the highest one it passes.
 */
export function longContextBand(m, inTok) {
  const bands = m?.longContextBands ?? (m?.longContext ? [m.longContext] : []);
  return bands.filter((b) => isLongContext(b, inTok)).at(-1) ?? null;
}

/**
 * One three-valued assessment of a request against a context limit, shared by API models and
 * hosted endpoints (volume never enters it). `fits`: false when what is already known of the
 * request (input and/or output) exceeds a published limit, true when the whole request is known
 * and within it, null otherwise. `eligibility`: 'excluded' on a known excess; 'not_confirmed'
 * when a request is stated but the limit is not published; 'eligible' otherwise (no request
 * stated is no requirement, not unknown evidence).
 */
export function contextAssessment(contextLimit, inputTokens, outputTokens) {
  const limit = contextLimit?.value;
  const inTok = finite(inputTokens);
  const outTok = finite(outputTokens);
  const stated = inTok != null || outTok != null;
  const whole = inTok != null && outTok != null;
  // A missing component is at least one token, so that is the least the request can total.
  const requested = (inTok ?? 1) + (outTok ?? 1);
  if (typeof limit !== 'number') {
    return { fits: null, eligibility: stated ? 'not_confirmed' : 'eligible', requested, whole };
  }
  if (stated && requested > limit)
    return { fits: false, eligibility: 'excluded', requested, whole };
  // Half a request that is within the limit so far is not a verified fit: it waits for the other size.
  if (stated && !whole)
    return { fits: null, eligibility: 'not_confirmed', requested, whole, incomplete: true };
  return { fits: whole ? true : null, eligibility: 'eligible', requested, whole };
}

/** Whether one request fits a published limit: true or false, or null while unknown. */
export function contextFit(contextLimit, inputTokens, outputTokens) {
  return contextAssessment(contextLimit, inputTokens, outputTokens).fits;
}

const needListOf = (needs) =>
  (Array.isArray(needs) ? needs : needs ? [needs] : []).filter((n) => NEED_KEYS[n]);

// Free-only: a paid plan is excluded, a sales-led one with no published price too. Returns
// whether the preference applied (then the caller adds no price note of its own).
function spendCheck(plan, price, spendPreference, hard, soft) {
  if (spendPreference !== 'free') return false;
  if (price && price.value > 0) hard.push('paid plan');
  else if (!price && plan.salesLed) hard.push('sales-led plan; no free tier published');
  else if (!price) soft.push('price for your market unknown');
  return true;
}

// Sold to schools and universities: left out for any other stated organisation (a person, a team,
// a company); an organisation not stated yet leaves it not confirmed.
function educationCheck(plan, org, hard, soft) {
  if (plan.scope !== 'education') return;
  if (org != null && org !== 'school') hard.push('for schools and universities only');
  else soft.push('requires an eligible school or university');
}

// The stated tasks against the plan's entitlements: coverage rows; an unconfirmed one is soft.
function coverageChecks(plan, needList, soft) {
  const coverage = needList.map((n) => needCoverage(plan, n));
  for (const c of coverage) {
    if (c.status === 'unknown') soft.push(`${c.label} not confirmed on the vendor’s pages`);
  }
  return coverage;
}

/**
 * Every US assistant-app plan with its eligibility for this scenario. Eligible plans first, then
 * 'not_confirmed' (an unknown blocks a hard requirement), then 'excluded'; a plan the user already
 * pays for leads unless excluded. Ties sort by monthly cost, then title (never by brand).
 * `plans` evaluates other records of the same shape (checks use it); default: the snapshot.
 */
export function plansFor({
  market = PRICED_MARKET,
  needs,
  spendPreference = 'any',
  dataBoundary = 'any',
  seats = 1,
  have = [],
  workspaceCustomer = 'unknown',
  org,
  plans = plansFile.plans,
  // Today's date (YYYY-MM-DD): a promotion shows only until its end date.
  today = quoteDay(),
} = {}) {
  const us = marketId(market) === PRICED_MARKET;
  const seatCount = Math.max(1, Math.ceil(finite(seats) ?? 1));
  const needList = needListOf(needs);
  const owned = new Set(have);
  // A different tier of the same product still makes this an existing customer.
  const ownedProducts = new Set(plans.filter((p) => owned.has(p.id)).map((p) => p.product));
  const out = plans.map((plan) => {
    const hard = [];
    const soft = [];
    const notes = [];
    const {
      price,
      monthlyCost,
      units = null,
    } = planCost(
      plan,
      seatCount,
      us,
      today,
      customerStatusFor(plan, ownedProducts, workspaceCustomer),
    );
    privacyCheck(plan, dataBoundary, hard, soft, notes);
    if (plan.seats?.max != null && seatCount > plan.seats.max)
      hard.push(`up to ${plan.seats.max} seats`);
    if (plan.seats?.min != null && seatCount < plan.seats.min)
      hard.push(`needs at least ${plan.seats.min} seats`);
    if (plan.aiSeats && seatCount > plan.aiSeats.max) hard.push(plan.aiSeats.note);
    if (!spendCheck(plan, price, spendPreference, hard, soft) && !price) {
      soft.push(us ? 'price on request from sales' : 'price for your market unknown');
    }
    educationCheck(plan, org, hard, soft);
    const coverage = coverageChecks(plan, needList, soft);
    const eligibility = hard.length ? 'excluded' : soft.length ? 'not_confirmed' : 'eligible';
    const costWord =
      monthlyCost.amount == null
        ? 'cost unknown'
        : monthlyCost.amount === 0
          ? 'free'
          : [`${usd(monthlyCost.amount)}/month`, monthlyCost.billingLabel]
              .filter(Boolean)
              .join(' ');
    // The privacy notes stay in `reasons`: the card's privacy row already says them.
    const why = hard[0] ?? soft[0] ?? costWord;
    const isHave = owned.has(plan.id);
    return {
      id: plan.id,
      kind: 'plan',
      vendor: plan.vendor,
      product: plan.product,
      plan: plan.plan,
      title: plan.title,
      scope: plan.scope,
      salesLed: Boolean(plan.salesLed),
      price: price && {
        value: price.value,
        currency: price.currency,
        period: price.period,
        perSeat: price.perSeat,
        annualOnly: price.annualOnly,
        source: price.source,
        checked: price.checked,
        status: price.status,
        note: price.note,
      },
      billing: us ? plan.billing.map((b) => ({ ...b })) : [],
      monthlyCost: isHave
        ? { ...monthlyCost, basis: `you already pay this; ${monthlyCost.basis}`, marginalAmount: 0 }
        : monthlyCost,
      seats: plan.seats && { ...plan.seats },
      // Seats, people or subscriptions billed (the monthly cost's multiplier); null: no price.
      billedUnits: units,
      entitlements: plan.entitlements.map((e) => ({ ...e })),
      needs: coverage,
      privacy: {
        trainingDefault: { ...plan.privacy.trainingDefault },
        optOut: { ...plan.privacy.optOut },
        retention: { ...plan.privacy.retention },
        businessNoTraining: { ...plan.privacy.businessNoTraining },
        source: plan.privacy.source,
        checked: plan.privacy.checked,
      },
      limits: plan.limits.map((l) => ({ ...l })),
      policies: plan.policies.map((p) => ({ ...p })),
      platforms: [...plan.platforms],
      start: { ...plan.start },
      affiliate: null,
      eligible: eligibility === 'eligible',
      eligibility,
      why,
      reasons: [...hard, ...soft, ...notes],
      have: isHave,
    };
  });
  const cost = byCostThenName(
    (p) => p.monthlyCost.amount,
    (p) => p.title,
  );
  // Plans the user already pays for come first unless excluded; then eligible, not confirmed,
  // excluded; ties by monthly cost, then title.
  const rank = (p) =>
    p.eligibility !== 'excluded' && p.have ? -1 : ELIGIBILITY_ORDER[p.eligibility];
  return out.sort((a, b) => rank(a) - rank(b) || cost(a, b));
}

// ---------------------------------------------------------------- model APIs
const CURRENT = new Set(['current', 'preview']);
// With the models.dev fills and community rows once they are in; made on first use.
let apiMerged = null;
const API_MODELS = () => (apiMerged ??= mergeApiModels(apiFile.models, communityFile));
whenIn(() => (apiMerged = null), communityFile);

function findApiModel(modelId) {
  const id = String(modelId ?? '');
  const all = API_MODELS();
  return all.find((m) => m.id === id) ?? all.find((m) => m.modelId === id) ?? null;
}

const todayYmd = quoteDay;

/**
 * A model's rates on `today` (YYYY-MM-DD). An announced change in effect replaces the sheet's
 * rates. Before it, an intro price (priceChange.kind 'intro_end') is today's price, and the
 * change is the regular price (`regular`) it ends in on `promo.from`; `promo.until` is its last
 * day. Rankings use the regular price (rankCost), so an intro price never wins a label alone.
 */
function ratesOn(m, today = todayYmd()) {
  const pc = m.priceChange;
  if (!pc) return { rates: m.rates, regular: null, promo: null };
  const after = {
    ...m.rates,
    input: pc.input,
    cachedInput: pc.cachedInput?.value != null ? pc.cachedInput : m.rates.cachedInput,
    output: pc.output,
  };
  if (today >= pc.effective) return { rates: after, regular: null, promo: null };
  if (pc.kind !== 'intro_end') return { rates: m.rates, regular: null, promo: null };
  return {
    rates: m.rates,
    regular: after,
    promo: { kind: 'intro', until: pc.introUntil, from: pc.effective },
  };
}

/**
 * The amount a monthly cost is ranked on: its regular price when today's is an intro price or a
 * promotion (monthlyCost.regular), else the amount shown. Every "cheapest", "best value" and
 * "lowest" pick compares this, never a promotional figure.
 */
export const rankCost = (mc) => (mc?.regular ? (mc.regular.amount ?? null) : (mc?.amount ?? null));

/** The months from `today` an intro price still runs (to its regular rates' first day), 0–12. */
export const introMonthsOf = (promo, today = todayYmd()) =>
  promo?.from ? Math.min(12, Math.max(0, daysBetween(today, promo.from) / DAYS_PER_MONTH)) : 0;

/** A rate fact's note while it is an intro price: its last day and the regular rate after. */
const introNote = (promo, after) =>
  promo && after?.value != null
    ? { note: `intro price until ${promo.until}; $${after.value} ${PER_M} from ${promo.from}` }
    : {};

/**
 * API models for option lists: current and preview models unless `includeOlder`. `origin` is
 * 'vendor' (api.json) or 'models.dev' (community data, every rate labelled as such).
 */
export function apiModels({
  market = PRICED_MARKET,
  tier,
  includeOlder = false,
  today = todayYmd(),
} = {}) {
  const us = marketId(market) === PRICED_MARKET;
  return API_MODELS()
    .filter((m) => (includeOlder || CURRENT.has(m.status)) && (!tier || m.tier === tier))
    .map((m) => {
      const { rates, regular, promo } = ratesOn(m, today);
      return {
        id: m.id,
        modelId: m.modelId,
        name: m.name,
        nameSource: { ...m.nameSource },
        vendor: m.vendor,
        tier: m.tier,
        tierNote: m.tierNote,
        status: m.status,
        origin: m.origin ?? 'vendor',
        openWeights: m.openWeights?.value ?? null,
        input: { ...rates.input, ...introNote(promo, regular?.input) },
        cachedInput: { ...rates.cachedInput, ...introNote(promo, regular?.cachedInput) },
        output: { ...rates.output, ...introNote(promo, regular?.output) },
        // Today's rates are an intro price: what they become, and when.
        regular: regular
          ? {
              input: { ...regular.input },
              cachedInput: { ...regular.cachedInput },
              output: { ...regular.output },
            }
          : null,
        promo,
        // A free tier the vendor's price sheet shows for this model (offers/api.json freeTier):
        // $0 there, with its terms (free-tier prompts train the vendor's models); null when none.
        freeTier: m.freeTier?.value
          ? {
              trainsOnPrompts: m.freeTier.trainsOnPrompts === true,
              source: m.freeTier.source,
              checked: m.freeTier.checked,
            }
          : null,
        contextLimit: { ...m.contextLimit },
        priceMarket: PRICED_MARKET,
        marketNote: us ? null : 'USD list price; price for your market not checked',
        start: { ...m.start },
        affiliate: null,
      };
    })
    .sort(
      byCostThenName(
        (m) => (m.regular ?? m).input.value,
        (m) => m.id,
      ),
    );
}

/**
 * LiteLLM's earlier prices for one of our records (offers/price-history.json, MIT): one
 * { field, text, url } per price that had another before, e.g. text 'was $0.60 until 2026-10-17
 * (LiteLLM, MIT)' and the LiteLLM commit where today's price landed. A series is used only while
 * it ends at the price we show (`current`: { input, cachedInput, output }).
 */
export function priceHistory(recordId, current) {
  const r = priceHistoryFile.records[recordId];
  if (!r) return [];
  return Object.keys(HISTORY_FIELDS).flatMap((field) => {
    const series = r[field];
    const now = current?.[field];
    const text = historyText(series);
    if (!text || now == null || Math.abs(series.at(-1)[1] - now) > 1e-9 * Math.max(1, now))
      return [];
    return [{ field, text, url: changeUrl(series) }];
  });
}

function line(label, quantity, rate, history = null) {
  return {
    label,
    quantity,
    unit: 'tokens',
    rate: rate.value,
    rateUnit: PER_M,
    amount: rate.value == null ? null : exact((quantity / 1e6) * rate.value),
    source: rate.source,
    checked: rate.checked,
    status: rate.value == null ? 'unknown' : rate.status,
    note: rate.note,
    ...(history ? { history: [history] } : {}),
  };
}

/**
 * Monthly cost of a steady API workload. Input splits into uncached and cached tokens at their
 * own rates; a prompt above a model's long-context threshold pays the long-context rates for the
 * whole request. Batch, off-peak, priority and regional rates are never assumed.
 */
export function apiQuote({
  modelId,
  requestsPerDay,
  inputTokens,
  outputTokens,
  cachedShare = 0,
  days = DAYS_PER_MONTH,
  today = todayYmd(),
} = {}) {
  const m = findApiModel(modelId);
  if (!m) return null;
  const reqs = finite(requestsPerDay);
  const inTok = finite(inputTokens);
  const outTok = finite(outputTokens);
  const share = Math.min(1, Math.max(0, finite(cachedShare) ?? 0));
  const notes = [];
  const unknowns = [];
  const lc = longContextBand(m, inTok);
  const long = lc != null;
  const on = ratesOn(m, today);
  const rates = long ? lc : on.rates;
  // An intro price on the standard rates: the same use at the regular rates it ends in.
  const regular = !long && on.regular ? on.regular : null;
  const base = {
    modelId: m.id,
    name: m.name,
    vendor: m.vendor,
    contextLimit: { ...m.contextLimit },
    band: long ? 'long_context' : 'standard',
    start: { ...m.start },
    affiliate: null,
  };
  for (const [v, name] of [
    [reqs, 'requests per day'],
    [inTok, 'input tokens per request'],
    [outTok, 'output tokens per request'],
  ]) {
    if (v == null) unknowns.push(name);
  }
  if (unknowns.length) {
    return {
      ...base,
      lines: [],
      monthly: { amount: null, currency: CURRENCY, partial: false, unknowns },
      fits: contextFit(m.contextLimit, inTok, outTok),
      notes,
    };
  }
  const requests = reqs * (finite(days) ?? DAYS_PER_MONTH);
  // Earlier list prices apply to the standard rates only, never to a long-context band.
  const past = long
    ? []
    : priceHistory(m.id, {
        input: m.rates.input?.value,
        cachedInput: m.rates.cachedInput?.value,
        output: m.rates.output?.value,
      });
  const was = (field) => past.find((h) => h.field === field) ?? null;
  const lines = [
    line(
      share > 0 ? 'Uncached input' : 'Input',
      requests * inTok * (1 - share),
      rates.input,
      was('input'),
    ),
  ];
  if (share > 0)
    lines.push(
      line('Cached input', requests * inTok * share, rates.cachedInput, was('cachedInput')),
    );
  lines.push(line('Output', requests * outTok, rates.output, was('output')));
  for (const l of lines) if (l.amount == null) unknowns.push(`${l.label.toLowerCase()} rate`);
  if (share > 0) {
    if (m.cacheWrites.length)
      unknowns.push('cache write charges (depend on how often the cache is written)');
    if (m.cacheStorage) unknowns.push('cache storage charges (per token-hour)');
    if (!m.cacheWrites.length && !m.cacheStorage)
      unknowns.push('cache write terms (not published on the price sheet)');
  }
  const known = lines.filter((l) => l.amount != null);
  const amount = known.length ? exact(known.reduce((s, l) => s + l.amount, 0)) : null;
  if (long) {
    notes.push(
      `long-context rates: the prompt is ${lc.compare === 'gte' ? 'at least' : 'over'} ${lc.thresholdInputTokens.toLocaleString('en-US')} tokens, so the whole request pays the higher rates`,
    );
  }
  const limit = m.contextLimit.value;
  const fits = contextFit(m.contextLimit, inTok, outTok);
  if (fits === false)
    notes.push(`a request of ${inTok + outTok} tokens exceeds the ${limit}-token context limit`);
  // The regular month: today's lines at the rates the intro price ends in.
  const regularAmount = regular
    ? exact(
        lines.reduce((s, l) => {
          const r =
            l.label === 'Output'
              ? regular.output
              : l.label === 'Cached input'
                ? regular.cachedInput
                : regular.input;
          return r?.value == null ? s : s + (l.quantity / 1e6) * r.value;
        }, 0),
      )
    : null;
  if (regular) {
    notes.push(
      `intro price until ${on.promo.until}; from ${on.promo.from} input ${regular.input.value}, output ${regular.output.value} ${PER_M}`,
    );
  } else if (m.priceChange && today < m.priceChange.effective) {
    notes.push(
      `rates change on ${m.priceChange.effective}: input ${m.priceChange.input.value}, output ${m.priceChange.output.value} ${PER_M}`,
    );
  }
  if (m.batch)
    notes.push(
      `Batch API rates not applied (input ${m.batch.input.value}, output ${m.batch.output.value})`,
    );
  if (m.offPeak) notes.push('off-peak discount not applied');
  return {
    ...base,
    lines,
    monthly: {
      amount,
      currency: CURRENCY,
      partial: unknowns.length > 0 && amount != null,
      ...(regular
        ? {
            regular: { amount: regularAmount, from: on.promo.from },
            promo: { ...on.promo },
            // A year from today (D1): the months left at the intro price, the rest at the
            // regular rates it ends in; never twelve months of the intro price.
            ...(amount != null && regularAmount != null
              ? {
                  year: {
                    amount: exact(
                      splitTotal(amount, regularAmount, introMonthsOf(on.promo, today)),
                    ),
                    label: `intro price until ${dayText(on.promo.until)}, then the regular rates`,
                  },
                }
              : {}),
          }
        : {}),
      unknowns,
    },
    fits,
    notes,
  };
}

// ---------------------------------------------------------------- open-model endpoints
// With the models.dev fills and community rows: made once they are in (none before; the page reads
// them only after the first question).
let ENDPOINTS = null;
let SRC = null;
let PROVIDERS = null;
whenIn(() => {
  ENDPOINTS = mergeEndpoints(endpointsFile, communityFile);
  SRC = ENDPOINTS.sources;
  PROVIDERS = new Map(ENDPOINTS.providers.map((p) => [p.id, p]));
}, communityFile);

function sourced(value, key, extra = {}) {
  const s = SRC[key];
  return {
    value: value ?? null,
    ...(extra.unit ? { unit: extra.unit } : {}),
    source: s?.url ?? null,
    checked: extra.checked ?? s?.checked ?? null,
    status: value == null ? 'unknown' : (extra.status ?? 'sourced'),
    ...(s?.licence ? { licence: s.licence } : {}),
    ...(extra.note ? { note: extra.note } : {}),
  };
}

/**
 * The Hugging Face router's speed for an endpoint (r9 D-6): the median of its readings
 * (offers/router-refresh.mjs samples, [day, tok/s, ms]), their lowest and highest, how many,
 * and the days of the first and last.
 */
function measuredOf(e) {
  const m = e.measured;
  const samples = m.samples ?? [];
  const speeds = samples.map((s) => s[1]).filter((v) => Number.isFinite(v));
  return {
    ttftMs: m.ttftMs,
    tps: m.tps,
    low: speeds.length ? Math.min(...speeds) : m.tps,
    high: speeds.length ? Math.max(...speeds) : m.tps,
    readings: Math.max(1, speeds.length),
    first: samples[0]?.[0] ?? e.routerChecked ?? SRC.hf.checked,
    source: SRC.hf.url,
    checked: samples.at(-1)?.[0] ?? e.routerChecked ?? SRC.hf.checked,
    label: 'measured by the Hugging Face router',
  };
}

function retentionOf(e) {
  const policy = PROVIDERS.get(e.provider)?.policy;
  if (policy) {
    const s = SRC[policy.src];
    return {
      zeroRetention: policy.zeroRetention,
      noTraining: policy.noTraining,
      noTrainingStatus: policy.noTrainingStatus,
      summary: policy.summary,
      source: s.url,
      checked: s.checked,
      status: 'sourced',
      note: policy.noTrainingNote,
    };
  }
  const viaRouter = e.via.includes('hf-router') && !e.via.includes('direct');
  const router =
    'Through the Hugging Face router: HF does not store request or response bodies or train on them';
  // No endpoint policy: the provider's own no-training answer (compliance.json), when it has one.
  const own = dataUseFor(e.provider);
  if (own) {
    const says = `${COMPLIANCE_BY_SUBJECT.get(e.provider).provider} ${TRAINING_SAYS[own.trainingDefault]}`;
    return {
      zeroRetention: null,
      noTraining: { off: true, on: false }[own.trainingDefault] ?? null,
      training: own.trainingDefault,
      summary: viaRouter ? `${router}; ${says}` : says,
      source: own.source,
      checked: own.checked,
      status: own.status,
    };
  }
  const s = SRC['hf-security'];
  return {
    zeroRetention: null,
    noTraining: null,
    summary: viaRouter
      ? `${router}; the serving provider’s own policy also applies and was not checked`
      : e.via.includes('models.dev')
        ? 'not checked: this offer comes from models.dev community price data'
        : 'not published on the provider pages that were fetched',
    source: viaRouter ? s.url : null,
    checked: viaRouter ? s.checked : null,
    status: 'unknown',
  };
}

// Upstream repo identity: the Hugging Face id, trimmed and lower-cased. An endpoint belongs to a
// catalog model when its upstream repo is the model's repo, whatever catalog id the snapshot
// recorded (a model added to the catalog later still finds its endpoints).
const repoKey = (id) => (id == null ? null : String(id).trim().toLowerCase());
const CATALOG_BY_REPO = new Map(catalogFile.models.map((m) => [repoKey(m.repo), m.id]));
const catalogIdOf = (model) => model.catalogId ?? CATALOG_BY_REPO.get(repoKey(model.hfId)) ?? null;

function matchesModel(e, id) {
  const q = repoKey(id);
  const cat = catalogIdOf(e.model);
  return (
    e.model.openModelId === id ||
    (cat != null && cat === id) ||
    repoKey(e.model.hfId) === q ||
    e.model.openModelId.toLowerCase() === q
  );
}

/** Serverless endpoints serving one open model, cheapest output price first. */
export function endpointsFor({ openModelId, quantization } = {}) {
  const quant = quantization ? String(quantization).toLowerCase() : null;
  return ENDPOINTS.endpoints
    .filter((e) => matchesModel(e, openModelId))
    .filter((e) => !quant || (e.quantization ?? '').toLowerCase() === quant)
    .map((e) => {
      const p = PROVIDERS.get(e.provider);
      // The provider's own sheet first; the Hugging Face router's price where the sheet has none.
      const router =
        (e.in == null || e.out == null) &&
        e.hfRouterPrice?.in != null &&
        e.hfRouterPrice?.out != null;
      const r = router
        ? { in: e.hfRouterPrice.in, out: e.hfRouterPrice.out, cachedIn: null, src: 'hf' }
        : { in: e.in, out: e.out, cachedIn: e.cachedIn, src: e.src.price };
      const status = router ? 'sourced' : e.priceStatus;
      // A router price is as old as the router's last listing of this endpoint (D-6).
      const priceExtra = {
        unit: PER_M,
        status,
        note: router ? undefined : e.priceNote,
        checked: r.src === 'hf' ? e.routerChecked : undefined,
      };
      const price = SRC[r.src];
      const history = priceHistory(e.id, { input: r.in, cachedInput: r.cachedIn, output: r.out });
      return {
        endpointId: e.id,
        provider: e.provider,
        providerName: p?.name ?? e.provider,
        model: { ...e.model, catalogId: catalogIdOf(e.model) },
        variant: e.variant,
        flags: [...e.flags],
        via: [...e.via],
        // Where the price was read: the provider's own sheet ('vendor'), the Hugging Face router's
        // list ('router', checked) or models.dev community data ('community', not checked).
        priceFrom: e.via.includes('models.dev')
          ? 'community'
          : r.src === 'hf'
            ? 'router'
            : 'vendor',
        price: {
          in: r.in,
          out: r.out,
          cachedIn: r.cachedIn,
          unit: PER_M,
          source: price.url,
          checked: priceExtra.checked ?? price.checked,
          status: r.in == null || r.out == null ? 'unknown' : status,
          note: priceExtra.note,
          ...(history.length ? { history } : {}),
        },
        priceFacts: {
          in: sourced(r.in, r.src, priceExtra),
          cachedIn: sourced(r.cachedIn, r.src, priceExtra),
          out: sourced(r.out, r.src, priceExtra),
        },
        variants: e.variants.map((v) => ({
          ...v,
          unit: PER_M,
          source: price.url,
          checked: price.checked,
          status: 'sourced',
        })),
        // Number formats are written in capitals (FP4, BF16, MXFP4), as their specs write them.
        quantization: sourced(e.quantization?.toUpperCase() ?? null, e.src.quantization, {
          note: e.quantization ? 'as reported by the Hugging Face router' : undefined,
        }),
        contextLimit: sourced(e.contextLimit, e.src.context, {
          unit: 'tokens',
          status: e.contextStatus,
          note: e.contextNote,
        }),
        retention: retentionOf(e),
        measured: e.measured && measuredOf(e),
        claimed:
          e.claimedTps == null
            ? null
            : {
                tps: e.claimedTps,
                source: SRC[e.src.claimed].url,
                checked: SRC[e.src.claimed].checked,
                label: 'claimed by the provider',
              },
        hfRouterPrice: e.hfRouterPrice && {
          ...e.hfRouterPrice,
          source: SRC.hf.url,
          checked: SRC.hf.checked,
        },
        // A neutral link (no affiliate). A provider reached only through Hugging Face starts on
        // HF's page, not its own site: `via` says so, for the link's name (D-8).
        start: {
          url: SRC[e.src.start].url,
          kind: 'official',
          ...(/^hf\b/.test(e.src.start) && e.provider !== 'huggingface'
            ? { via: 'hf-router' }
            : {}),
        },
        affiliate: null,
      };
    })
    .sort(
      (a, b) =>
        byCostThenName(
          (x) => x.price.out,
          (x) => x.providerName,
        )(a, b) ||
        (a.price.in ?? Infinity) - (b.price.in ?? Infinity) ||
        a.endpointId.localeCompare(b.endpointId),
    );
}

/** Open models that have at least one endpoint, with their catalog id when the catalog has them. */
export function openModels() {
  return ENDPOINTS.models.map((m) => ({ ...m, catalogId: catalogIdOf(m) }));
}

// ---------------------------------------------------------------- GPU rentals
// rentals.json holds hand-checked rows and compact United Compute rows (`via: 'unitedcompute'`,
// CC BY 4.0), expanded here to one shape.
const RENTAL_ROWS = rentalsFile.rentals.map((r) => (r.via === 'unitedcompute' ? ucExpand(r) : r));
const GPU_TABLE = rentalsFile.gpus.map((g) => ({ ...g, re: new RegExp(g.pattern) }));
const RENTAL_PROVIDERS = new Map(rentalsFile.providers.map((p) => [p.id, p]));

function gpuKey(gpu) {
  const q = String(gpu ?? '').trim();
  const exact = GPU_TABLE.find((g) => g.gpu === q || g.catalogHardware.includes(q));
  if (exact) return exact.gpu;
  const lower = q.toLowerCase();
  return GPU_TABLE.find((g) => g.re.test(lower))?.gpu ?? null;
}

/** Distinct rented GPUs with offers, for sizing a rental to a model's memory. */
export function rentalGpus() {
  return GPU_TABLE.map(({ gpu, label, vramGb, catalogHardware }) => ({
    gpu,
    label,
    vramGb,
    catalogHardware: [...catalogHardware],
  }));
}

// How old each offer's price is, counted from its own check: United Compute's `checkedAt` for a
// marketplace listing, the hand check's `checked` date for a list price. An offer is `stale` when
// that check was already older than the file's last refresh (RENTALS_REFRESHED) by more than its
// kind's window when the refresh ran: a marketplace listing can be gone within days, a cloud's
// own list price rarely changes. A snapshot that has simply aged does not make its offers stale
// (they were fetched together, and stay ranked by cost); every row says its age instead.
export const RENTAL_FRESH_DAYS = Object.freeze({ marketplace: 3, list: 30 });
export const RENTALS_REFRESHED = Date.parse(
  rentalsFile.sources?.unitedcompute?.updatedAt ?? rentalsFile.snapshot,
);
const dayNumber = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};
/**
 * Local calendar days from an offer's own check to `at` (DE-7): seen yesterday evening is 1 day
 * ago this morning, not 0. 0 if `at` is earlier; null if undated.
 */
const daysSince = (r, at) => {
  const day = localDate((r.via === 'unitedcompute' ? r.checkedAt : r.checked) ?? '');
  const today = Number.isFinite(at) ? localDate(new Date(at).toISOString()) : null;
  return day && today ? Math.max(0, dayNumber(today) - dayNumber(day)) : null;
};
const staleAt = (r, refreshed) =>
  (daysSince(r, refreshed) ?? 0) >
  RENTAL_FRESH_DAYS[r.via === 'unitedcompute' ? 'marketplace' : 'list'];

/**
 * Rental offers for `count` GPUs of one kind. Billing follows the provider's unit: a per-instance
 * price (or a per-GPU price sold only in multi-GPU instances) bills whole instances, so idle GPUs
 * are paid for. Reserved capacity bills every hour of the month. Storage and data transfer are
 * never included, so every total is partial with those named. Rows read through United Compute
 * carry `via: 'unitedcompute'`, its `credit`, `checkedAt` (its check time), `cloudType` and `stock`.
 * Every row has `ageDays` (days from its own check to `now`) and `stale` (its check was older than
 * RENTAL_FRESH_DAYS of its kind at the file's refresh, `refreshed`); stale rows sort last.
 * commitment: 'on_demand' | 'spot' | 'reserved' | 'flex' | 'serverless' | 'any'.
 */
/** Why a marketplace price (United Compute) is unverified: what the rental cards say. */
export const UC_UNVERIFIED =
  'a marketplace price, seen once at the time shown; it changes by the hour, so it is unverified until the live check finds it still listed';

export function rentalsFor({
  gpu,
  count = 1,
  hoursPerMonth = HOURS_PER_MONTH,
  commitment = 'on_demand',
  now = Date.now(),
  refreshed = RENTALS_REFRESHED,
} = {}) {
  const key = gpuKey(gpu);
  if (!key) return [];
  const want = Math.max(1, Math.ceil(finite(count) ?? 1));
  const hours = Math.max(0, finite(hoursPerMonth) ?? HOURS_PER_MONTH);
  return RENTAL_ROWS.filter(
    (r) => r.gpu === key && (commitment === 'any' || r.commitment === commitment),
  )
    .map((r) => {
      const p = RENTAL_PROVIDERS.get(r.provider);
      const needed = Math.max(want, r.minGpus);
      const units = Math.ceil(needed / r.gpusPerUnit);
      const billedGpus = units * r.gpusPerUnit;
      const continuous = r.commitment === 'reserved';
      const billedHours = continuous ? HOURS_PER_MONTH : hours;
      const unknowns = ['storage', 'data transfer (egress)', ...(r.unknowns ?? [])];
      const amount = r.instanceHour == null ? null : cents(units * r.instanceHour * billedHours);
      const basis = [
        `${units} × ${r.gpusPerUnit === 1 ? 'GPU' : `${r.gpusPerUnit}-GPU instance`} × ${usd(r.instanceHour ?? 0)}/h × ${billedHours} h`,
        continuous ? 'reserved capacity bills every hour' : null,
        billedGpus > want
          ? `${billedGpus - want} GPU${billedGpus - want === 1 ? '' : 's'} idle but billed`
          : null,
        'before tax',
      ]
        .filter(Boolean)
        .join(', ');
      const viaUc = r.via === 'unitedcompute';
      // A marketplace price (United Compute) is seen once, at its snapshot time, and moves by the
      // hour: unverified until the live check beside it (live-prices.js) finds it still listed.
      const unverified = (unit) => viaUc && Boolean(unit?.startsWith('USD'));
      const fact = (value, unit, derived) => ({
        value,
        ...(unit ? { unit } : {}),
        source: r.source,
        checked: r.checked,
        status: value == null ? 'unknown' : unverified(unit) ? 'unverified' : 'sourced',
        ...(derived || viaUc
          ? {
              note: [derived, unverified(unit) ? UC_UNVERIFIED : null, viaUc ? UC.credit : null]
                .filter(Boolean)
                .join('; '),
            }
          : {}),
      });
      return {
        id: r.id,
        provider: r.provider,
        providerName: p?.name ?? r.provider,
        sku: r.sku,
        gpu: r.gpu,
        gpuLabel: r.gpuLabel,
        vramGb: r.vramGb,
        gpus: billedGpus,
        units,
        gpusPerUnit: fact(
          r.gpusPerUnit,
          'GPUs',
          r.status?.gpusPerUnit === 'inferred' ? 'GPU count inferred' : null,
        ),
        billing: r.billing,
        commitment: r.commitment,
        term: r.term,
        perGpuHour: fact(
          r.perGpuHour,
          'USD per GPU-hour',
          r.derived === 'perGpuHour' ? 'instance price / GPUs per instance' : null,
        ),
        instanceHour: fact(
          r.instanceHour,
          'USD per instance-hour',
          r.derived === 'instanceHour' ? `${r.gpusPerUnit} × per-GPU price` : null,
        ),
        monthly: { amount, currency: CURRENCY, basis, partial: amount != null, unknowns },
        region: fact(r.region, null, null),
        // The offer's own billing and conditions; null when the record states none. The data
        // licence is a source credit (`credit`), never a term of the rental.
        // For a row read through United Compute the provider's own billing text comes from the
        // provider's page, not the offer: it is kept apart (`providerBilling`) with its own
        // source and date, so each statement cites the page it was read from.
        terms:
          [viaUc ? null : p?.billing, r.term, ...(r.notes ?? []).filter((n) => n !== UC.credit)]
            .filter(Boolean)
            .join('; ') || null,
        providerBilling:
          viaUc && p?.billing
            ? { text: p.billing, source: p.pricingUrl, checked: p.checked ?? null }
            : null,
        cautions: [...(r.cautions ?? [])],
        source: r.source,
        checked: r.checked,
        checkedAt: r.checkedAt ?? null,
        ageDays: daysSince(r, now),
        stale: staleAt(r, refreshed),
        // A marketplace listing seen more than a few days ago may have been taken since.
        mayBeGone: viaUc && (daysSince(r, now) ?? 0) > RENTAL_FRESH_DAYS.marketplace,
        via: r.via ?? null,
        credit: viaUc ? UC.credit : null,
        cloudType: r.cloudType ?? null,
        stock: r.stock ?? null,
        start: { url: p?.pricingUrl ?? r.source, kind: 'official' },
        affiliate: null,
      };
    })
    .sort(
      (a, b) =>
        Number(a.stale) - Number(b.stale) ||
        byCostThenName(
          (r) => r.monthly.amount,
          (r) => `${r.providerName} ${r.id}`,
        )(a, b),
    );
}

// ---------------------------------------------------------------- teams and evidence
/** Requirement keys accepted by teamPlansFor / complianceFor, in display order. */
export let REQUIREMENTS = Object.freeze([]);
const REQUIREMENT_LABEL = {
  sso: 'single sign-on',
  scim: 'automatic user provisioning (SCIM)',
  audit_logs: 'audit logs',
  retention_controls: 'retention controls',
  residency_us: 'data kept in the US',
  residency_eu: 'data kept in the EU',
  baa: 'a signed health-data agreement (BAA)',
  no_training: 'no training on your data by default',
  dpa: 'a data processing agreement',
  fedramp_moderate: 'FedRAMP Moderate or higher',
};
const ADMIN_LABEL = {
  sso: 'Single sign-on',
  scim: 'User provisioning (SCIM)',
  admin_console: 'Admin console',
  audit_logs: 'Audit logs',
  retention_controls: 'Retention controls',
  residency: 'Data residency',
  // The fact's value says yes or no to this label ("yes — no training on business data"), so
  // the label is the protection itself: "Training on your data: Yes" read as the opposite.
  no_training: 'Not used to train models',
  dpa: 'Data processing agreement',
  baa: 'Business associate agreement (HIPAA)',
  fedramp: 'FedRAMP',
  certifications: 'Certifications',
};
// The evidence each data class asks for; CLASS_HARD are the ones that exclude a team plan even
// when the user did not name them (HHS: a service that receives PHI needs a BAA).
const CLASS_REQUIREMENTS = {
  health: ['baa', 'audit_logs', 'retention_controls', 'no_training'],
  legal: ['no_training', 'retention_controls'],
  public_sector: ['fedramp_moderate', 'residency_us'],
  eu_personal: ['dpa', 'residency_eu'],
  student: ['no_training', 'retention_controls'],
  none: [],
};
const CLASS_HARD = { health: ['baa'] };

/** Requirements a data class makes hard even when the user did not name them (health: BAA). */
export const impliedRequirements = (dataClass) => [...(CLASS_HARD[dataClass] ?? [])];
let CHECKLIST_BY_CLASS = new Map();
let TEAM_BY_PLAN = new Map();
let COMPLIANCE_BY_SUBJECT = new Map();
whenIn(
  () => {
    REQUIREMENTS = Object.freeze([...teamAdminFile.requirements]);
    CHECKLIST_BY_CLASS = new Map(checklistsFile.domains.map((d) => [d.dataClass, d]));
    TEAM_BY_PLAN = new Map(teamAdminFile.plans.flatMap((t) => t.planIds.map((id) => [id, t])));
    COMPLIANCE_BY_SUBJECT = new Map(
      complianceFile.providers.flatMap((c) => [c.id, ...c.subjects].map((id) => [id, c])),
    );
  },
  teamAdminFile,
  checklistsFile,
  complianceFile,
);

// A provider's training default in words, after its name ("Together AI says it doesn't …").
const TRAINING_SAYS = {
  off: 'says it doesn’t train on requests',
  on: 'says it may train on requests',
  user_choice: 'lets you choose whether requests train models',
};

/**
 * What an API vendor or serving provider states about training on requests (compliance.json,
 * D-6): { trainingDefault: 'off' | 'on' | 'user_choice', note, source, checked, status }, the
 * source being its cited no-training fact; null when no record answers it.
 */
export function dataUseFor(subjectId) {
  const r = COMPLIANCE_BY_SUBJECT.get(String(subjectId ?? ''));
  const f = r?.facts.no_training;
  if (!r?.training || !TRAINING_SAYS[r.training.value] || !f?.source) return null;
  return {
    trainingDefault: r.training.value,
    note: r.training.note ?? null,
    source: f.source,
    checked: f.checked,
    status: f.status,
  };
}
const OUTCOME_WORD = { no: 'not offered', not_confirmed: 'not confirmed' };

const listOf = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const knownRequirements = (v) => [...new Set(listOf(v))].filter((r) => REQUIREMENT_LABEL[r]);
const factRow = (key, label, f) => ({
  key,
  label,
  value: f.value,
  source: f.source,
  checked: f.checked,
  status: f.status,
  ...(f.note ? { note: f.note } : {}),
});

const UNPUBLISHED = { value: null, source: null, checked: null, status: 'unknown' };

// One row per requirement for a fact set and its outcomes (plan-level overrides win). A
// requirement with no fact in the set (e.g. SSO for an API) is an unknown, never a 'no'.
function requirementRows(facts, meets, override = {}) {
  return REQUIREMENTS.map((key) => {
    const m = override[key] ?? meets[key];
    const f = facts[m.fact] ?? UNPUBLISHED;
    return {
      ...factRow(key, REQUIREMENT_LABEL[key], f),
      outcome: m.outcome,
      ...(m.note ? { note: m.note } : f.note ? { note: f.note } : {}),
    };
  });
}

function evidenceFor(rows, dataClass, extra = []) {
  const keys = [...new Set([...(CLASS_REQUIREMENTS[dataClass] ?? []), ...extra])];
  const outcome = new Map(rows.map((r) => [r.key, r.outcome]));
  return {
    met: keys.filter((k) => outcome.get(k) === 'yes'),
    missing: keys.filter((k) => outcome.get(k) !== 'yes'),
    checklistIds: (CHECKLIST_BY_CLASS.get(dataClass)?.questions ?? []).map((q) => q.id),
  };
}

function seatRulesFor(plan, team) {
  if (plan.seats) {
    const { min, max, source, checked, status, note } = plan.seats;
    return { min, max, source, checked, status, ...(note ? { note } : {}) };
  }
  const n = (f) => (typeof f.value === 'number' ? f.value : null);
  const { min, max } = team.seats;
  return {
    min: n(min),
    max: n(max),
    source: min.source,
    checked: min.checked,
    status: n(min) == null && n(max) == null ? 'unknown' : min.status,
    note: [typeof min.value === 'string' ? min.value : null, min.note].filter(Boolean).join('; '),
  };
}

/**
 * Team and enterprise assistant plans (those with workspace admin records) for `seats` people,
 * with admin facts, requirement outcomes and seat rules. A requirement the vendor states is not
 * offered ('no') or a seat rule the team breaks excludes the plan with its reason; an unclear one
 * ('not_confirmed') lists it apart. `dataClass` adds its evidence list and, for health data, the
 * BAA as a requirement. Seats are licences; `peak` (people at the same moment) never changes the
 * licence cost and is only echoed for the separate load row. Ordered like plansFor, except that
 * within an eligibility the plans stating more of the data class's evidence come first.
 */
export function teamPlansFor({
  market = PRICED_MARKET,
  seats = 1,
  have = [],
  workspaceCustomer = 'unknown',
  today,
  peak,
  requirements,
  dataClass,
  needs,
  spendPreference = 'any',
  dataBoundary = 'any',
  org,
  plans = plansFile.plans,
} = {}) {
  const seatCount = Math.max(1, Math.ceil(finite(seats) ?? 1));
  const peakCount = finite(peak) == null ? null : Math.max(0, Math.ceil(peak));
  const asked = knownRequirements(requirements);
  const implied = (CLASS_HARD[dataClass] ?? []).filter((r) => !asked.includes(r));
  const wanted = [...asked, ...implied];
  const needList = needListOf(needs);
  const team = plans.filter((p) => TEAM_BY_PLAN.has(p.id));
  const priced = new Map(
    plansFor({ market, seats: seatCount, plans: team, have, workspaceCustomer, today }).map((p) => [
      p.id,
      p,
    ]),
  );
  const out = team.map((plan) => {
    const t = TEAM_BY_PLAN.get(plan.id);
    const p = priced.get(plan.id);
    const rows = requirementRows(t.admin, t.meets, t.byPlan?.[plan.id]);
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const seatRules = seatRulesFor(plan, t);
    const hard = [];
    const soft = [];
    const notes = [];
    if (seatRules.max != null && seatCount > seatRules.max)
      hard.push(`up to ${seatRules.max} seats`);
    if (seatRules.min != null && seatCount < seatRules.min)
      hard.push(`needs at least ${seatRules.min} seats`);
    for (const key of wanted) {
      const r = byKey.get(key);
      if (r.outcome === 'yes') continue;
      const reason = `${REQUIREMENT_LABEL[key]}: ${OUTCOME_WORD[r.outcome]}`;
      (r.outcome === 'no' ? hard : soft).push(reason);
    }
    educationCheck(plan, org, hard, soft);
    // The request's own checks, as for a personal plan: privacy boundary, free-only, the task.
    privacyCheck(plan, dataBoundary, hard, soft, notes);
    const free = spendCheck(plan, p.price, spendPreference, hard, soft);
    const coverage = coverageChecks(plan, needList, soft);
    if (!free && !p.price)
      notes.push(
        p.monthlyCost.unknowns?.includes('price for your market')
          ? 'price for your market not checked'
          : plan.salesLed
            ? 'price on request from sales'
            : priceGapWords(plan.price?.status),
      );
    const eligibility = hard.length ? 'excluded' : soft.length ? 'not_confirmed' : 'eligible';
    const amount = p.monthlyCost.amount;
    const costWord = amount == null ? 'cost unknown' : `${usd(amount)}/month`;
    const perSeat = p.price?.perSeat ? p.price.value : null;
    return {
      ...p,
      needs: coverage,
      eligible: eligibility === 'eligible',
      eligibility,
      why: hard[0] ?? soft[0] ?? costWord,
      reasons: [...hard, ...soft, ...notes],
      teamAdminId: t.id,
      seatRules,
      license: {
        seats: seatCount,
        billedSeats: p.billedUnits,
        perSeat,
        monthly: amount,
        currency: CURRENCY,
        source: p.price?.source ?? null,
        checked: p.price?.checked ?? null,
        partial: amount == null || p.monthlyCost.partial,
        unknowns: [...p.monthlyCost.unknowns],
        peak: peakCount,
        note:
          peakCount != null && peakCount > seatCount
            ? 'more people at once than seats: everyone who uses it needs a seat'
            : 'billed per seat; how many people use it at the same moment does not change it',
      },
      admin: Object.entries(t.admin).map(([key, f]) => factRow(key, ADMIN_LABEL[key], f)),
      meets: Object.fromEntries(rows.map((r) => [r.key, r.outcome])),
      requirements: (wanted.length ? wanted : REQUIREMENTS).map((key) => ({
        ...byKey.get(key),
        implied: implied.includes(key),
      })),
      evidence: evidenceFor(rows, dataClass, wanted),
    };
  });
  const cost = byCostThenName(
    (p) => p.monthlyCost.amount,
    (p) => p.title,
  );
  // Within an eligibility, plans that state more of the data class's evidence come first (EU
  // personal data: those with EU residency and a DPA), then by cost; it never excludes a plan.
  return out.sort(
    (a, b) =>
      ELIGIBILITY_ORDER[a.eligibility] - ELIGIBILITY_ORDER[b.eligibility] ||
      (a.eligibility === 'eligible' && b.eligibility === 'eligible'
        ? b.evidence.met.length - a.evidence.met.length
        : 0) ||
      cost(a, b),
  );
}

/**
 * Evidence for one subject: a plan id (plans.json), an API vendor id (api.json), an open-model
 * provider id (endpoints.json) or a compliance record id. `kind` ('plan' | 'api' | 'endpoint' |
 * 'rental') disambiguates ids shared with GPU rental clouds; rental clouds have no records, so
 * every requirement stays missing. `missing` lists the data class's requirements (plus any
 * `requirements`) whose outcome is not 'yes'; `checklistIds` are the buyer questions to ask.
 */
export function complianceFor({ subjectId, dataClass, requirements, kind } = {}) {
  const id = String(subjectId ?? '');
  const extra = knownRequirements(requirements);
  const team = kind == null || kind === 'plan' ? TEAM_BY_PLAN.get(id) : null;
  const record =
    !team && kind !== 'plan' && kind !== 'rental' ? COMPLIANCE_BY_SUBJECT.get(id) : null;
  let subject = null;
  let facts = [];
  let rows = REQUIREMENTS.map((key) => ({ key, outcome: 'not_confirmed' }));
  if (team) {
    const plan = plansFile.plans.find((p) => p.id === id);
    subject = { id, kind: 'plan', title: plan?.title ?? team.title, record: team.id };
    facts = Object.entries(team.admin).map(([key, f]) => factRow(key, ADMIN_LABEL[key], f));
    rows = requirementRows(team.admin, team.meets, team.byPlan?.[id]);
  } else if (record) {
    subject = {
      id,
      kind: record.id === id ? 'service' : (kind ?? 'service'),
      title: `${record.provider} — ${record.service}`,
      record: record.id,
    };
    facts = Object.entries(record.facts).map(([key, f]) => factRow(key, ADMIN_LABEL[key], f));
    rows = requirementRows(record.facts, record.meets);
  }
  const { met, missing, checklistIds } = evidenceFor(rows, dataClass, extra);
  return {
    subject,
    facts,
    meets: Object.fromEntries(rows.map((r) => [r.key, r.outcome])),
    requirements: subject ? rows.map((r) => ({ ...r })) : [],
    met,
    missing,
    checklistIds,
    trustCenter: (team ?? record)?.trustCenter ? { ...(team ?? record).trustCenter } : null,
  };
}

// ---------------------------------------------------------------- on-prem hardware
const FIT_ORDER = { fits: 0, not_confirmed: 1, excluded: 2 };

/**
 * Every on-prem system with its fit for one node: at least `gpusNeeded` accelerators and
 * `memoryGb` accelerator memory, within `budget` (USD), `rackUnitsMax` and `powerKwMax`.
 * A published value that breaks a limit excludes the system; an unpublished one (quote-required
 * price, unknown power or rack units) leaves it 'not_confirmed'. Price is null for quotes, never 0.
 * `rackMountOnly` (servers for a rack or colocation cage, D-4) excludes a system that is not
 * rack-mounted: no rack units published, and neither its form factor nor its class says rack
 * (a desktop, a desk-side box or a deskside tower).
 */
export function onpremFor({
  gpusNeeded,
  memoryGb,
  budget,
  rackUnitsMax,
  powerKwMax,
  rackMountOnly = false,
} = {}) {
  const need = {
    gpus: finite(gpusNeeded),
    memory: finite(memoryGb),
    budget: finite(budget),
    rack: finite(rackUnitsMax),
    power: finite(powerKwMax),
  };
  return onpremFile.systems
    .map((s) => {
      const hard = [];
      const soft = [];
      const rackMount =
        s.rackUnits.value != null || /\brack/i.test(`${s.formFactor.value ?? ''} ${s.class}`);
      if (rackMountOnly && !rackMount)
        hard.push(`a ${s.class}, not rack-mounted: it has no place in a server rack`);
      const check = (limit, value, over, unknown, breaks) => {
        if (limit == null) return;
        if (value == null) soft.push(unknown);
        else if (over(value, limit)) hard.push(breaks(value, limit));
      };
      const gpus = s.gpus.value;
      const memory = s.memoryGb.value;
      const price = s.price.value;
      const rack = s.rackUnits.value;
      const kw = s.powerKw.max;
      const lt = (v, l) => v < l;
      const gt = (v, l) => v > l;
      check(
        need.gpus,
        gpus,
        lt,
        'GPU count not published',
        (v, l) => `${v} GPU${v === 1 ? '' : 's'}; ${l} needed`,
      );
      check(
        need.memory,
        memory,
        lt,
        'accelerator memory not published',
        (v, l) => `${v} GB memory; ${l} GB needed`,
      );
      check(
        need.budget,
        price,
        gt,
        s.price.quote ? 'quote required' : priceGapWords(s.price?.status),
        (v, l) => `${usd(v)}, over the ${usd(l)} budget`,
      );
      check(
        need.rack,
        rack,
        gt,
        'rack units not published or not rack-mounted',
        (v, l) => `${v}U; ${l}U available`,
      );
      check(
        need.power,
        kw,
        gt,
        'power draw not published',
        (v, l) => `up to ${v} kW; ${l} kW available`,
      );
      // A price read during a sale whose regular price is not recorded is never ranked as a
      // confirmed price: the system is listed apart, the sale named.
      if (price != null && s.price.promo?.status === 'possible' && s.price.promo.regular == null)
        soft.push('price read during a sale; the regular price is not recorded');
      const fit = hard.length ? 'excluded' : soft.length ? 'not_confirmed' : 'fits';
      return {
        id: s.id,
        title: s.title,
        vendor: s.vendor,
        product: s.product,
        class: s.class,
        rackMount,
        catalogHw: s.catalogHw,
        gpus,
        memoryGb: memory,
        memoryKind: s.memoryKind,
        gpusFact: { ...s.gpus },
        memoryGbFact: { ...s.memoryGb },
        price: {
          value: price,
          currency: s.price.currency,
          quote: s.price.quote,
          from: s.price.from,
          asOf: s.price.asOf,
          source: s.price.source,
          checked: s.price.checked,
          status: s.price.status,
          ...(s.price.note ? { note: s.price.note } : {}),
          ...(s.price.promo ? { promo: { ...s.price.promo } } : {}),
        },
        powerKw: { ...s.powerKw },
        rackUnits: rack,
        formFactor: s.formFactor.value,
        cooling: s.cooling.value,
        facts: {
          memory: { ...s.memory },
          power: { ...s.power },
          rackUnits: { ...s.rackUnits },
          formFactor: { ...s.formFactor },
          cooling: { ...s.cooling },
        },
        source: s.price.source,
        start: { url: s.start, kind: 'official' },
        affiliate: null,
        fit,
        reasons: [...hard, ...soft],
        // What leaves it out, every hard reason (not rack-mounted, too little memory …).
        excludedBy: hard,
      };
    })
    .sort(
      (a, b) =>
        FIT_ORDER[a.fit] - FIT_ORDER[b.fit] ||
        byCostThenName(
          (s) => s.price.value,
          (s) => s.title,
        )(a, b),
    );
}

// ---------------------------------------------------------------- facility power
let ELECTRICITY = { rows: [], caveats: [] };
let STATE_ROWS = new Map();
const TARIFFS = ['residential', 'commercial', 'industrial'];
let DEFAULT_PUE = null;
let COLO_REF = {};
let COLO_DATASETS = [];
whenIn(
  () => {
    ELECTRICITY = facilityFile.electricity;
    STATE_ROWS = new Map(ELECTRICITY.rows.map((r) => [r.code, r]));
    DEFAULT_PUE = facilityFile.pue.value;
    COLO_REF = facilityFile.colocation.marketReference;
    COLO_DATASETS = [
      {
        label: `${coloFile.sources.wattandrack.name}: published colocation retail prices (${coloFile.sources.wattandrack.licence})`,
        url: coloFile.sources.wattandrack.url,
        checked: coloFile.sources.wattandrack.updated,
        status: 'sourced',
        note: coloFile.sources.wattandrack.credit,
      },
      {
        label: `${coloFile.sources.coloprice.name}: colocation price index, ${coloFile.sources.coloprice.period} (${coloFile.sources.coloprice.licence})`,
        url: coloFile.sources.coloprice.url,
        checked: coloFile.sources.coloprice.updated,
        status: 'sourced',
        note: coloFile.sources.coloprice.credit,
      },
    ];
  },
  facilityFile,
  coloFile,
);

/**
 * The colocation line for `code` and `kw` from colocation data shaped like offers/colo.json (the
 * snapshot, or the same shape fetched live): the published per-kW ranges (retail operator rate
 * cards; the wholesale benchmark), the fitting range × kW as `amountRange`, and the CBRE market
 * reference kept as `rate`. Amount stays null: a range is not a quote. A state with no published
 * rate keeps only the reference, with status 'reference'.
 */
export function coloLine({ state, itKw } = {}, colo = coloFile) {
  const r = coloRange(colo, { state, itKw });
  const code = r.state;
  const kw = finite(itKw) != null && itKw >= 0 ? itKw : null;
  const area = code === 'US' ? 'the US' : (STATE_ROWS.get(code)?.area ?? code);
  const fit = r.tier === 'wholesale' ? r.wholesale : r.tier === 'retail' ? r.retail : null;
  const notes = [
    r.retail
      ? `retail: ${r.retail.cards} operator rate card${r.retail.cards === 1 ? '' : 's'} (${r.retail.operators.join(', ')})${r.retail.kwMax != null ? ` for racks of ${r.retail.kwMin}–${r.retail.kwMax} kW` : ''}; list prices, power included unless metered`
      : `retail: no published rate card with a stated kW for ${area}`,
    r.wholesale
      ? `wholesale: ${r.wholesale.markets.join(', ')}, a broker benchmark for ${COLO_REF.kwMin}–${COLO_REF.kwMax} kW (via Coloprice, from CBRE), not an offer${kw != null && kw < COLO_REF.kwMin ? `; it does not apply at ${kw} kW` : ''}`
      : `wholesale: no published benchmark for ${area}`,
    r.tier && !fit
      ? `no published ${r.tier} rate for ${area} at ${kw} kW: the fee stays unknown`
      : null,
    r.tier === 'retail' && fit?.kwMax != null && kw > fit.kwMax
      ? `${kw} kW is above the largest published rack (${fit.kwMax} kW): expect a quote`
      : null,
  ].filter(Boolean);
  // The CBRE reference is a wholesale figure for kwMin–kwMax kW: below that scale it is no
  // guide to a fee, so it is left out (the retail rate cards stand for the size), never scaled.
  const applies = kw != null && kw >= COLO_REF.kwMin;
  return {
    key: 'colo',
    label: r.known
      ? `Colocation: published rates for ${area}, a range, not a quote`
      : applies
        ? `Colocation: no published rate for ${area}; market reference (${COLO_REF.scope}), not a price (${COLO_REF.citation})`
        : `Colocation: no published rate for ${area} at this size; quote required`,
    quantity: kw,
    unit: 'kW',
    rate: applies ? COLO_REF.value : null,
    rateUnit: applies ? COLO_REF.unit : null,
    amount: null,
    amountRange: r.amountRange,
    tier: r.tier,
    retail: r.retail,
    wholesale: r.wholesale,
    reference: applies ? { ...COLO_REF } : null,
    source: applies ? COLO_REF.source : null,
    checked: applies ? COLO_REF.checked : null,
    status: r.known ? 'range' : applies ? 'reference' : 'unknown',
    note: notes.join('; '),
    snapshot: colo.snapshot ?? null,
    credit: [...(colo.credit ?? [])],
    sources: r.known ? COLO_DATASETS.map((s) => ({ ...s })) : [],
  };
}

/** A tariff in the words a cost's basis uses beside it. */
const TARIFF_WORD = {
  residential: 'home rate',
  commercial: 'business rate',
  industrial: 'industrial rate',
};

/**
 * The electricity price per kWh of IT load, the one basis every running cost of an audience
 * uses (setup cards, the gauge, the data sheet and the plan's facility bill): the EIA average
 * for `state` and `tariff` times the PUE (a facility's cooling and power losses). A home
 * (`home`) pays the residential average, a company the commercial average. The industry-average
 * PUE is a data centre's (Uptime's survey): it applies in colocation (`colo`) only; a machine on
 * your own site (a home, an office) counts none (PUE 1) unless one is stated. `short` names the
 * basis beside a cost ("home rate", "business rate × PUE 1.52"); `label` says it in full.
 */
export function energyRate({ state, tariff, pue, home = false, colo = false } = {}) {
  const code = String(state ?? 'US')
    .trim()
    .toUpperCase();
  const row = STATE_ROWS.get(code) ?? null;
  const tariffKey =
    tariff == null
      ? home
        ? 'residential'
        : 'commercial'
      : TARIFFS.includes(tariff)
        ? tariff
        : null;
  const centsPerKwh = row && tariffKey ? row[tariffKey] : null;
  const p = pue == null ? (colo ? DEFAULT_PUE : 1) : finite(pue) != null && pue >= 1 ? pue : null;
  const usdPerKwh = centsPerKwh == null || p == null ? null : (centsPerKwh / 100) * p;
  const word = TARIFF_WORD[tariffKey] ?? 'rate unknown';
  return {
    state: code,
    tariff: tariffKey,
    centsPerKwh,
    pue: p,
    usdPerKwh,
    short: p != null && p !== 1 ? `${word} × PUE ${p}` : word,
    label: [
      `${row?.area ?? code} ${tariffKey ?? 'unknown'} average ${centsPerKwh ?? '?'}¢/kWh, ${ELECTRICITY.month} (${ELECTRICITY.citation})`,
      p == null
        ? 'PUE unknown'
        : p === 1
          ? home
            ? 'no facility cooling counted'
            : 'on your own site: no data-centre cooling counted'
          : `× PUE ${p}${pue == null ? ` (data-centre industry average, ${facilityFile.pue.citation})` : ' (your value)'}`,
    ].join('; '),
    source: ELECTRICITY.source,
    checked: ELECTRICITY.checked,
    month: ELECTRICITY.month,
  };
}

// The energy is the IT load's power rating drawn every hour counted, never scaled by a duty cycle
// (none is published): an upper bound, said so wherever its formula is written out (D6).
const ENERGY_UPPER_NOTE = 'at full power every hour: an upper bound';

/**
 * Monthly facility energy for `itKw` of IT load: itKw × PUE × hours × the EIA average price for
 * `state` (a state code or 'US') and `tariff`. Lines split IT energy and the PUE overhead; with
 * `colo`, a colocation line is added (coloLine: published per-kW ranges for the state and the CBRE
 * reference; amount null, a range is not a quote) and the colocation fee is a named unknown.
 * Demand charges, network and the room's equipment are always unknowns, so a known amount is a
 * partial subtotal. Unknown state, tariff, load or PUE: amount null.
 */
export function facilityCost({
  state,
  tariff,
  itKw,
  hoursPerMonth,
  pue,
  colo = false,
  home = false,
} = {}) {
  const code = String(state ?? 'US')
    .trim()
    .toUpperCase();
  const row = STATE_ROWS.get(code) ?? null;
  // The same basis as every other running cost of this audience (energyRate).
  const basis = energyRate({ state, tariff, pue, home, colo });
  const tariffKey = basis.tariff;
  const centsPerKwh = row && tariffKey ? row[tariffKey] : null;
  const rate = centsPerKwh == null ? null : Math.round(centsPerKwh * 1e4) / 1e6;
  const kw = finite(itKw) != null && itKw >= 0 ? itKw : null;
  const p = basis.pue;
  const hours =
    hoursPerMonth == null
      ? HOURS_PER_MONTH
      : finite(hoursPerMonth) != null && hoursPerMonth >= 0
        ? hoursPerMonth
        : null;
  const unknowns = [];
  if (!row) unknowns.push(`electricity price for ${code || 'your state'}`);
  if (!tariffKey) unknowns.push('tariff (residential, commercial or industrial)');
  if (kw == null) unknowns.push('IT power draw (kW)');
  if (p == null) unknowns.push('PUE (1.0 or more)');
  if (hours == null) unknowns.push('hours per month');
  const energyLine = (key, label, kwh) => ({
    key,
    label,
    quantity: kwh == null ? null : Math.round(kwh * 10) / 10,
    unit: 'kWh',
    rate,
    rateUnit: 'USD per kWh',
    amount: kwh == null || rate == null ? null : cents(kwh * rate),
    source: ELECTRICITY.source,
    checked: ELECTRICITY.checked,
    status: kwh == null || rate == null ? 'unknown' : 'sourced',
  });
  const known = kw != null && hours != null;
  const lines = [
    energyLine('it', 'IT equipment energy', known ? kw * hours : null),
    energyLine(
      'overhead',
      'Cooling and power losses (PUE overhead)',
      known && p != null ? kw * (p - 1) * hours : null,
    ),
  ];
  const coloRef = colo ? coloLine({ state: code, itKw: kw ?? undefined }) : null;
  if (coloRef) lines.push(coloRef);
  const [it, overhead] = lines;
  const amount =
    it.amount == null || overhead.amount == null ? null : cents(it.amount + overhead.amount);
  // The colocation fee stays out of the sum (a range is not a quote); its published range is
  // named where it is left out, so cash over years that adds the range is not a surprise (QA 64).
  const range = coloRef?.amountRange;
  const rangeWords = range
    ? `published rates ${approx(range.low, 'USD')}–${approx(range.high, 'USD')} a month; `
    : '';
  // Each reads on its own and inside "a, b and c" (no inner "and" that splits it wrongly).
  unknowns.push(
    'demand and time-of-use electricity charges',
    'network bandwidth',
    colo
      ? `the colocation fee for space and power (${rangeWords}quote required)`
      : "the room's power and cooling equipment",
  );
  const tariffLabel = tariffKey ?? String(tariff);
  const assumptions = [
    {
      key: 'pue',
      label:
        pue == null && !colo
          ? home
            ? 'PUE 1: a home, no facility cooling counted'
            : 'PUE 1: on your own site, no data-centre cooling counted'
          : pue == null
            ? `PUE ${DEFAULT_PUE}: data-centre industry average (${facilityFile.pue.citation})`
            : `PUE ${pue}: your value`,
      value: p,
      source: pue == null && colo ? facilityFile.pue.source : null,
      checked: pue == null && colo ? facilityFile.pue.checked : null,
      status: p == null ? 'unknown' : pue == null ? (colo ? 'sourced' : 'assumed') : 'user',
      editable: true,
      note: facilityFile.pue.note,
    },
    {
      key: 'tariff',
      label:
        tariffKey === 'residential'
          ? 'residential average price: for a home, never a business facility'
          : `${tariffLabel} average price, not your tariff`,
      value: tariffKey,
      source: null,
      checked: null,
      status: tariffKey == null ? 'unknown' : tariff == null ? 'assumed' : 'user',
      editable: true,
    },
    {
      key: 'price',
      label: `${row?.area ?? code} ${tariffLabel} average, ${ELECTRICITY.month} (${ELECTRICITY.citation})`,
      value: centsPerKwh,
      unit: ELECTRICITY.unit,
      source: ELECTRICITY.source,
      checked: ELECTRICITY.checked,
      status: centsPerKwh == null ? 'unknown' : 'sourced',
      editable: false,
      note: [
        ...ELECTRICITY.caveats,
        colo
          ? 'assumes the colocation contract meters power at this average price; many bundle power into a per-kW fee instead'
          : null,
      ]
        .filter(Boolean)
        .join('; '),
    },
    {
      key: 'hours',
      label: `${hours ?? '?'} hours per month`,
      value: hours,
      unit: 'hours per month',
      source: null,
      checked: null,
      status: hours == null ? 'unknown' : hoursPerMonth == null ? 'assumed' : 'user',
      editable: true,
    },
  ];
  return {
    state: code,
    tariff: tariffKey,
    // The IT load (the machine's power rating) drawn every hour counted (D6): an upper bound on
    // the energy, never a floor; no duty cycle is published to scale it down.
    monthly: {
      amount,
      currency: CURRENCY,
      partial: amount != null,
      upper: amount != null,
      unknowns,
    },
    lines,
    assumptions,
  };
}

/** Electricity areas for a state picker: the US average first, then states and DC by name. */
export function facilityStates() {
  return [
    { code: 'US', area: 'US average' },
    ...ELECTRICITY.rows
      .filter((r) => r.code !== 'US')
      .map((r) => ({ code: r.code, area: r.area }))
      .sort((a, b) => a.area.localeCompare(b.area)),
  ];
}

// ---------------------------------------------------------------- unit economics
// Cost per million output tokens on every route at the stated use, the requests per day where
// owning or renting beats a reference API, and cash over 1/3/5 years. Every input is a fact row
// (value, unit, source, checked, status, editable); an unknown input leaves the result unknown,
// or a known subtotal with the unknown named, never 0.
const PER_M_OUT = 'USD per 1M output tokens';
// A month is DAYS_PER_MONTH days (365 / 12) everywhere: a monthly figure is a day × this.
const DAYS = DAYS_PER_MONTH;

/**
 * Defaults the economics assume when the speaker said nothing: the hardware written off evenly
 * over `lifeYears` with no resale value (an assumption, editable), periods for cash over time.
 */
export const ECONOMICS_DEFAULTS = Object.freeze({
  lifeYears: 3,
  lifeNote:
    'assumed: straight-line write-off with no resale value; change it to your own depreciation period',
  years: Object.freeze([1, 3, 5]),
  days: DAYS,
});

const input = (key, label, value, extra = {}) => ({
  key,
  label,
  value: value ?? null,
  unit: extra.unit ?? null,
  source: extra.source ?? null,
  checked: extra.checked ?? null,
  status: value == null ? 'unknown' : (extra.status ?? 'sourced'),
  editable: Boolean(extra.editable),
  ...(extra.note ? { note: extra.note } : {}),
});
const mul = (...xs) => (xs.some((x) => x == null) ? null : xs.reduce((a, b) => a * b, 1));

/** Output tokens a month at the stated requests per day and output tokens per request. */
export function outputTokensPerMonth({ requestsPerDay, outputTokens, days = DAYS } = {}) {
  return mul(finite(requestsPerDay), finite(outputTokens), finite(days));
}

// Converting between monthly tokens and daily requests can round an exact fit just past the limit.
export const exceedsCapacity = (demand, capacity) =>
  demand != null && capacity != null && demand - capacity > Number.EPSILON * capacity;

/**
 * Cost of one request at list rates: input (uncached and cached at their rates) plus output,
 * unrounded (a cent-rounded line would hide sub-cent requests). null when a rate or the request
 * shape is unknown; `unknowns` names which.
 */
export function requestCost({
  inputRate,
  outputRate,
  cachedInputRate,
  cachedShare = 0,
  inputTokens,
  outputTokens,
} = {}) {
  const share = Math.min(1, Math.max(0, finite(cachedShare) ?? 0));
  const inTok = finite(inputTokens);
  const outTok = finite(outputTokens);
  const inR = finite(inputRate);
  const outR = finite(outputRate);
  const cR = share > 0 ? finite(cachedInputRate) : 0;
  const unknowns = [
    inTok == null && 'input tokens per request',
    outTok == null && 'output tokens per request',
    inR == null && 'input rate',
    outR == null && 'output rate',
    cR == null && 'cached input rate',
  ].filter(Boolean);
  if (unknowns.length) return { amount: null, currency: CURRENCY, unknowns };
  return {
    amount: (inTok * (1 - share) * inR + inTok * share * cR + outTok * outR) / 1e6,
    currency: CURRENCY,
    unknowns: [],
  };
}

/**
 * List rates of an API model (api.json) as rate facts, or null for an unknown id. With the
 * request's `inputTokens`, a prompt past the model's long-context threshold gets the long-context
 * rates, as apiQuote does.
 */
export function apiRates(modelId, inputTokens = null, today = todayYmd()) {
  const m = findApiModel(modelId);
  if (!m) return null;
  const inTok = finite(inputTokens);
  const lc = longContextBand(m, inTok);
  const on = ratesOn(m, today);
  const rates = lc ?? on.rates;
  return {
    id: m.id,
    name: m.name,
    input: { ...rates.input, unit: PER_M },
    output: { ...rates.output, unit: PER_M },
    cachedInput: { ...rates.cachedInput, unit: PER_M },
    // Today's standard rates are an intro price: the rates it ends in, and when (D1).
    ...(!lc && on.regular
      ? {
          regular: {
            input: { ...on.regular.input, unit: PER_M },
            output: { ...on.regular.output, unit: PER_M },
            cachedInput: { ...on.regular.cachedInput, unit: PER_M },
          },
          promo: { ...on.promo },
        }
      : {}),
  };
}

/**
 * Cost per million output tokens. `kind`:
 * - 'usage' (a model API or provider endpoint): the list output rate, and per million output
 *   tokens with the input each request sends (needs the request shape);
 * - 'rental': the hours billed × the hourly rate ÷ the tokens served in them;
 * - 'owned': the hardware written off over `lifeYears` + electricity (+ colocation, a range) a
 *   month ÷ the tokens served that month;
 * - 'plan': n/a, a flat price per seat with usage limits, not a price per token.
 * Tokens served: the stated demand (output tokens a month) when known, at most what the machine
 * produces in the billed or powered hours (`tokensPerSecond` × hours); else that full capacity,
 * said so. `atFullUse` is the cost at full use of those hours.
 */
export function costPerMtok(x = {}) {
  const kind = x.kind;
  const base = {
    kind,
    applies: kind !== 'plan',
    reason: null,
    amount: null,
    low: null,
    high: null,
    currency: CURRENCY,
    unit: PER_M_OUT,
    partial: false,
    unknowns: [],
    basis: null,
    listOutput: null,
    atFullUse: null,
    utilisation: null,
    overCapacity: false,
    tokensPerMonth: null,
    capacityTokensPerMonth: null,
    inputs: [],
  };
  if (kind === 'plan')
    return {
      ...base,
      reason: 'a flat price per seat; the plan sets usage limits, not a price per token',
    };
  if (kind === 'usage') {
    const rate = (f) => (f && typeof f === 'object' ? finite(f.value) : finite(f));
    const out = rate(x.outputRate);
    const req = requestCost({
      inputRate: rate(x.inputRate),
      outputRate: out,
      cachedInputRate: rate(x.cachedInputRate),
      cachedShare: x.cachedShare,
      inputTokens: x.inputTokens,
      outputTokens: x.outputTokens,
    });
    const outTok = finite(x.outputTokens);
    const src = (f) => (f && typeof f === 'object' ? f : {});
    return {
      ...base,
      listOutput: out,
      amount: req.amount == null || !outTok ? null : (req.amount / outTok) * 1e6,
      unknowns: req.unknowns,
      basis:
        req.amount == null
          ? 'list output rate; the input each request sends is not counted until the request size is known'
          : 'list rates: output, plus the input each request sends, per million output tokens',
      inputs: [
        input('inputRate', 'input rate', rate(x.inputRate), { ...src(x.inputRate), unit: PER_M }),
        input('outputRate', 'output rate', out, { ...src(x.outputRate), unit: PER_M }),
        input('inputTokens', 'input tokens per request', finite(x.inputTokens), {
          status: 'user',
          editable: true,
        }),
        input('outputTokens', 'output tokens per request', outTok, {
          status: 'user',
          editable: true,
        }),
      ],
    };
  }
  const tps = finite(x.tokensPerSecond);
  const hours = finite(x.hoursPerMonth);
  const demand = outputTokensPerMonth(x);
  const capacity = mul(tps, 3600, hours);
  const served =
    demand != null && capacity != null ? Math.min(demand, capacity) : (capacity ?? null);
  const unknowns = [
    tps == null && 'throughput (output tokens per second)',
    hours == null && 'hours a month',
  ].filter(Boolean);
  const tokenInputs = [
    input('tokensPerSecond', 'output tokens per second, all sessions', tps, {
      unit: 'tokens/s',
      status: x.tokensPerSecondStatus ?? 'estimated',
      ...(x.tokensPerSecondNote ? { note: x.tokensPerSecondNote } : {}),
    }),
    input('hoursPerMonth', 'hours a month', hours, {
      unit: 'h',
      status: x.hoursStatus ?? 'user',
      editable: true,
      ...(x.hoursNote ? { note: x.hoursNote } : {}),
    }),
  ];
  let monthly = null;
  let low = null;
  let high = null;
  let inputs = tokenInputs;
  let basis;
  if (kind === 'rental') {
    const rate = finite(x.hourly);
    if (rate == null) unknowns.push('hourly rate');
    monthly = mul(rate, hours);
    unknowns.push(...(x.unknowns ?? []));
    inputs = [
      input('hourly', 'rental per hour, the whole machine', rate, {
        unit: 'USD per hour',
        source: x.hourlySource,
        checked: x.hourlyChecked,
      }),
      ...tokenInputs,
    ];
    basis = 'hourly rate × hours billed ÷ tokens served';
  } else {
    const capex = finite(x.capex);
    const life = finite(x.lifeYears) ?? ECONOMICS_DEFAULTS.lifeYears;
    const energy = finite(x.energyMonthly);
    const colo = x.coloMonthly ?? null;
    if (capex == null && !x.owned) unknowns.push(x.capexUnknown ?? 'hardware price');
    // Unknown hours already name themselves; electricity is unknown only for another reason
    // (QA 65: the price and the draw are shown).
    if (energy == null && hours != null) unknowns.push('electricity');
    unknowns.push(...(x.unknowns ?? []));
    const writeOff = x.owned ? 0 : capex == null ? null : capex / (life * 12);
    const known = [writeOff, energy].filter((v) => v != null);
    monthly = known.length ? known.reduce((a, b) => a + b, 0) : null;
    // A published colocation range: the figure is its low end, `low`–`high` the band.
    if (monthly != null && colo && finite(colo.low) != null && finite(colo.high) != null) {
      low = monthly + colo.low;
      high = monthly + colo.high;
      monthly = low;
    } else if (x.colo && monthly != null) unknowns.push('colocation fee');
    inputs = [
      input(
        'capex',
        x.owned ? 'hardware (already owned, not counted)' : 'hardware price',
        x.owned ? 0 : capex,
        {
          unit: 'USD',
          source: x.capexSource,
          checked: x.capexChecked,
          status: x.owned ? 'user' : x.capexStatus,
          editable: true,
        },
      ),
      input('lifeYears', 'written off over', life, {
        unit: 'years',
        status: x.lifeYears == null ? 'assumed' : 'user',
        editable: true,
        note: ECONOMICS_DEFAULTS.lifeNote,
      }),
      input('energyMonthly', 'electricity a month', energy, {
        unit: 'USD',
        status: energy == null ? 'unknown' : 'derived',
        ...(x.energyNote ? { note: x.energyNote } : {}),
      }),
      ...(x.colo
        ? [
            input('coloMonthly', 'colocation a month (published range)', colo && finite(colo.low), {
              unit: 'USD',
              status: colo ? 'range' : 'unknown',
              editable: true,
              note: colo ? `${usd(colo.low)}–${usd(colo.high)} a month, not a quote` : undefined,
            }),
          ]
        : []),
      ...tokenInputs,
    ];
    basis = x.owned
      ? 'electricity ÷ tokens served (the hardware is already owned)'
      : `hardware over ${life} years + electricity${x.colo ? ' + colocation' : ''} ÷ tokens served`;
  }
  const perM = (v) => (v == null || !served ? null : (v / served) * 1e6);
  const partial = unknowns.length > 0;
  return {
    ...base,
    amount: perM(monthly),
    low: perM(low),
    high: perM(high),
    partial: partial && monthly != null && served != null,
    unknowns,
    basis:
      demand == null
        ? `${basis}, at full use of the hours (requests per day not stated)`
        : `${basis}, at your requests`,
    atFullUse: capacity ? (monthly == null ? null : (monthly / capacity) * 1e6) : null,
    utilisation: demand != null && capacity ? Math.min(1, demand / capacity) : null,
    overCapacity: exceedsCapacity(demand, capacity),
    monthly,
    tokensPerMonth: served,
    capacityTokensPerMonth: capacity,
    inputs,
  };
}

/**
 * Requests a day where a fixed monthly cost (owning or renting for the stated hours) beats paying
 * an API per request: fixed ÷ (days × API cost per request). Above `capacityRequestsPerDay` the
 * machine cannot keep up (more machines would change the fixed cost), so `within` says whether the
 * break-even is reachable. `series` is the chart: monthly cost of each at `points` request rates
 * from 0 to a ceiling past the break-even and the stated use; the fixed line ends at capacity.
 * `fixedLow`/`fixedHigh` give a band when the fixed cost is a range (colocation).
 */
export function breakEven({
  fixedMonthly,
  fixedLow = null,
  fixedHigh = null,
  apiPerRequest,
  capacityRequestsPerDay = null,
  requestsPerDay = null,
  days = DAYS,
  points = 24,
  unknowns = [],
} = {}) {
  const fixed = finite(fixedMonthly);
  const per = finite(apiPerRequest);
  const cap = finite(capacityRequestsPerDay);
  const missing = [
    ...unknowns,
    fixed == null && 'fixed monthly cost',
    per == null && 'API cost per request',
  ].filter(Boolean);
  const at = (f) => (f == null || per == null || per <= 0 ? null : f / (days * per));
  const r = at(fixed);
  const fits = (q) => !exceedsCapacity(q, cap);
  const out = {
    requestsPerDay: r,
    low: at(finite(fixedLow)),
    high: at(finite(fixedHigh)),
    capacityRequestsPerDay: cap,
    within: r == null || cap == null ? null : fits(r),
    stated: finite(requestsPerDay),
    statedBeats:
      r == null || finite(requestsPerDay) == null
        ? null
        : finite(requestsPerDay) >= r && fits(finite(requestsPerDay)),
    partial: missing.length > 0 && r != null,
    unknowns: missing,
    series: [],
  };
  if (r == null) return out;
  const top = Math.max(r * 2, finite(requestsPerDay) ?? 0, Math.min(cap ?? 0, r * 4)) || 1;
  for (let i = 0; i <= points; i += 1) {
    const q = (top * i) / points;
    out.series.push({
      requestsPerDay: q,
      api: q * days * per,
      fixed: fits(q) ? fixed : null,
      ...(finite(fixedLow) != null ? { fixedLow, fixedHigh } : {}),
    });
  }
  return out;
}

/**
 * Cash over each period in `years`: owning = hardware up front + (electricity + colocation) each
 * month; renting and the API = their monthly cost × months. A part that is unknown is named and
 * the rest is a known subtotal; a range (colocation) gives low and high. Never discounted.
 */
export function ownershipCost({
  years = ECONOMICS_DEFAULTS.years,
  capex,
  owned = false,
  energyMonthly,
  coloMonthly = null,
  colo = false,
  ownUnknowns = [],
  // What makes electricity unknown, in words ('hours a month' when only the hours are missing).
  energyUnknown = 'electricity',
  rentMonthly,
  rentUnknowns = [],
  apiMonthly,
  apiUnknowns = [],
  // The API at an intro price (D1): { months it still runs, regularMonthly after it }.
  apiIntro = null,
} = {}) {
  const cx = owned ? 0 : finite(capex);
  const energy = finite(energyMonthly);
  const lo = coloMonthly ? finite(coloMonthly.low) : null;
  const hi = coloMonthly ? finite(coloMonthly.high) : null;
  const ownMissing = [
    cx == null && 'hardware price',
    energy == null && energyUnknown,
    colo && lo == null && 'colocation fee',
    ...ownUnknowns,
    'resale value',
    'support contracts and spare parts',
    'staff time',
  ].filter(Boolean);
  const total = (monthly, unknowns, n, upfront = 0, intro = null) => {
    const m = finite(monthly);
    const months =
      m == null ? 0 : intro ? splitTotal(m, intro.regularMonthly, intro.months, n) : m * n;
    return {
      amount: m == null && !upfront ? null : cents((upfront ?? 0) + months),
      partial: unknowns.length > 0 && (m != null || Boolean(upfront)),
      unknowns: m == null && !unknowns.length ? ['monthly cost'] : [...unknowns],
    };
  };
  const dollars = (v) => usd(v);
  return years.map((y) => {
    const n = y * 12;
    const known = cx != null || energy != null;
    const base = (cx ?? 0) + (energy ?? 0) * n;
    return {
      years: y,
      own: {
        amount: known ? cents(base + (lo != null ? lo * n : 0)) : null,
        low: known && lo != null ? cents(base + lo * n) : null,
        high: known && hi != null ? cents(base + hi * n) : null,
        partial: known,
        unknowns: ownMissing,
        // What the sum holds beyond hardware and electricity, said where it is shown (QA 64).
        note:
          lo != null
            ? `includes colocation at published rates, ${dollars(lo)}${hi != null && hi !== lo ? `–${dollars(hi)}` : ''} a month (a range, not a quote)`
            : null,
      },
      rent: total(rentMonthly, rentUnknowns, n),
      api: total(apiMonthly, apiUnknowns, n, 0, apiIntro),
    };
  });
}

/**
 * The economics of one candidate (the routes contract's shortlist items) at the stated use:
 * { perMtok, breakEven, tco, reference }. `ctx`: { scenario (requestsPerDay, inputTokens,
 * outputTokens, cachedShare, hoursPerMonth), reference (an API candidate: its id and rates, the
 * break-even and TCO's API column), rental and rentalSessions (a rental candidate and the
 * sessions it is sized for: the TCO's rent column, used only at the candidate's own size),
 * state, tariff, lifeYears, years }. Throughput: `cand.throughput.tokensPerSecond` (all
 * sessions), else a sized server's load at the peak, else the speed fact (one stream, said so).
 * Pure; unknowns stay named.
 */
export function economicsFor(cand, ctx = {}) {
  if (!cand) return null;
  const s = ctx.scenario ?? {};
  const shape = {
    requestsPerDay: s.requestsPerDay,
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    cachedShare: s.cachedShare ?? 0,
  };
  const factOf = (c, key) => (c?.facts ?? []).find((f) => f.key === key) ?? null;
  const ratesOf = (c) => {
    if (!c) return null;
    if (c.kind === 'api') {
      const r = apiRates(c.id, s.inputTokens);
      return r && { input: r.input, output: r.output, cachedInput: r.cachedInput };
    }
    if (c.kind === 'endpoint')
      return {
        input: factOf(c, 'inputRate'),
        output: factOf(c, 'outputRate'),
        cachedInput: factOf(c, 'cachedInputRate'),
      };
    return null;
  };
  const ref = ctx.reference ?? null;
  const refRates = ratesOf(ref);
  const refReq = refRates
    ? requestCost({
        inputRate: refRates.input?.value,
        outputRate: refRates.output?.value,
        cachedInputRate: refRates.cachedInput?.value,
        ...shape,
      })
    : { amount: null, unknowns: ['reference API'] };
  const reference = ref
    ? {
        key: ref.key ?? null,
        id: ref.id ?? null,
        title: ref.title ?? null,
        perRequest: refReq.amount,
        perMtok: costPerMtok({
          kind: 'usage',
          inputRate: refRates?.input,
          outputRate: refRates?.output,
          cachedInputRate: refRates?.cachedInput,
          ...shape,
        }),
      }
    : null;
  const apiMonthly =
    refReq.amount != null && finite(s.requestsPerDay) != null
      ? refReq.amount * s.requestsPerDay * DAYS
      : null;
  // The reference API at an intro price (D1): the month at the regular rates it ends in and the
  // months the intro still runs, so cash over years never counts every month at the intro price.
  const refApi = ref?.kind === 'api' ? apiRates(ref.id, s.inputTokens) : null;
  const regularReq = refApi?.regular
    ? requestCost({
        inputRate: refApi.regular.input?.value,
        outputRate: refApi.regular.output?.value,
        cachedInputRate: refApi.regular.cachedInput?.value,
        ...shape,
      })
    : null;
  const apiIntro =
    apiMonthly != null && regularReq?.amount != null
      ? {
          months: introMonthsOf(refApi.promo),
          regularMonthly: regularReq.amount * s.requestsPerDay * DAYS,
        }
      : null;
  const apiUnknowns = [
    ...refReq.unknowns,
    finite(s.requestsPerDay) == null && 'requests per day',
  ].filter(Boolean);

  const kind = cand.kind;
  if (kind === 'plan')
    return { perMtok: costPerMtok({ kind: 'plan' }), breakEven: null, tco: null, reference };
  if (kind === 'api' || kind === 'endpoint') {
    const r = ratesOf(cand);
    return {
      perMtok: costPerMtok({
        kind: 'usage',
        inputRate: r?.input,
        outputRate: r?.output,
        cachedInputRate: r?.cachedInput,
        ...shape,
      }),
      breakEven: null,
      tco: null,
      reference,
    };
  }

  // Throughput: all sessions together when the route gives it; for a sized server, the speed per
  // session at the peak × the sessions served; else one stream (said so).
  const tpsFact = factOf(cand, 'tps');
  const at = cand.load?.atTarget ?? null;
  const servedStreams =
    at && finite(at.tps) != null && finite(at.peakStreams) != null
      ? Math.min(at.peakStreams, finite(at.capacityStreams) ?? at.peakStreams)
      : null;
  const tp =
    cand.throughput ??
    (servedStreams
      ? {
          tokensPerSecond: at.tps * servedStreams,
          streams: servedStreams,
          status: 'estimated',
          note: `${servedStreams} sessions at once × ~${Math.round(at.tps * 10) / 10} tok/s each at the peak`,
        }
      : null);
  const tokensPerSecond = finite(tp?.tokensPerSecond) ?? finite(tpsFact?.value);
  const tpsNote = tp
    ? (tp.note ?? (tp.streams != null ? `${tp.streams} sessions at once` : null))
    : tpsFact
      ? 'one stream at a time; serving several at once yields more tokens per hour'
      : null;
  const tpsStatus = tp?.status ?? tpsFact?.status ?? 'estimated';
  // Sessions this option is sized for: a rental counts for cash over time only at the same size.
  const sessions = finite(tp?.streams) ?? finite(cand.load?.peakStreams) ?? 1;
  const rentalLike = kind === 'rental';
  const facility = cand.facility ?? null;
  const owned = cand.route === 'own_server';
  const statedHours = finite(s.hoursPerMonth);
  // Servers run around the clock unless told otherwise; a machine at home runs the stated hours.
  const hours =
    statedHours ??
    (kind === 'system' || owned || rentalLike ? HOURS_PER_MONTH : finite(ctx.hoursPerMonth));
  const hoursStatus = statedHours != null ? 'user' : hours != null ? 'assumed' : 'unknown';
  const hoursNote = statedHours == null && hours != null ? 'assumed on all month (730 h)' : null;
  const common = {
    ...shape,
    tokensPerSecond,
    tokensPerSecondStatus: tpsStatus,
    tokensPerSecondNote: tpsNote,
    hoursPerMonth: hours,
    hoursStatus,
    hoursNote,
  };
  const capacityRequestsPerDay =
    tokensPerSecond != null && hours != null && finite(s.outputTokens)
      ? (tokensPerSecond * 3600 * hours) / DAYS / s.outputTokens
      : null;
  const years = ctx.years ?? ECONOMICS_DEFAULTS.years;

  if (rentalLike) {
    const hourly = finite(cand.hourly?.amount);
    const perMtok = costPerMtok({
      kind: 'rental',
      hourly,
      hourlySource: cand.hourly?.source,
      hourlyChecked: cand.hourly?.checked,
      unknowns: cand.monthlyCost?.unknowns ?? [],
      ...common,
    });
    return {
      perMtok,
      breakEven: breakEven({
        fixedMonthly: perMtok.monthly,
        apiPerRequest: refReq.amount,
        capacityRequestsPerDay,
        requestsPerDay: s.requestsPerDay,
        unknowns: refReq.amount == null ? refReq.unknowns : [],
      }),
      tco: {
        years: ownershipCost({
          years,
          capex: null,
          rentMonthly: perMtok.monthly,
          rentUnknowns: cand.monthlyCost?.unknowns ?? [],
          apiMonthly,
          apiIntro,
          apiUnknowns,
        }).map(({ years: y, rent, api }) => ({ years: y, own: null, rent, api })),
        inputs: perMtok.inputs,
      },
      reference,
    };
  }

  // Owned or bought: hardware, electricity at the facility's tariff (else the local power draw
  // at the stated tariff), colocation for servers to buy.
  const up = cand.upfront ?? null;
  const capex = owned ? 0 : finite(up?.amount);
  const itKw = finite(facility?.itKw) ?? finite(cand.powerKw?.value ?? cand.powerKw);
  let energy = null;
  let energyNote = null;
  let price = null;
  if (facility?.lines) {
    const it = facility.lines.find((l) => l.key === 'it');
    const rate = it?.rate ?? null;
    const pue = facility.pue ?? facility.assumptions?.find((a) => a.key === 'pue')?.value ?? null;
    energy = mul(itKw, pue, hours, rate);
    price = rate;
    energyNote = `${itKw ?? '?'} kW × PUE ${pue ?? '?'} × $${rate ?? '?'}/kWh × ${hours ?? '?'} h, ${ENERGY_UPPER_NOTE}`;
  } else if (itKw != null) {
    // The audience's one basis (energyRate): a home's or a company's rate, with no data-centre
    // overhead on its own site. A caller without `home` says it through the tariff.
    const home = ctx.home ?? (ctx.tariff == null || ctx.tariff === 'residential');
    const args = {
      state: ctx.state ?? 'US',
      tariff: ctx.tariff ?? undefined,
      pue: ctx.pue ?? undefined,
      home,
    };
    const b = energyRate(args);
    const f = facilityCost({ ...args, itKw, hoursPerMonth: hours ?? undefined });
    price = f.lines[0].rate;
    energy = hours == null ? null : f.monthly.amount;
    energyNote = `${itKw} kW${b.pue != null && b.pue !== 1 ? ` × PUE ${b.pue}` : ''} × $${price ?? '?'}/kWh (${f.state} ${f.tariff} average, ${b.short}) × ${hours ?? '?'} h, ${ENERGY_UPPER_NOTE}${b.pue === 1 ? `; no data-centre overhead ${home ? 'at home' : 'on your own site'}` : ''}`;
  }
  const colo = kind === 'system';
  const coloLineOf = facility?.lines?.find((l) => l.key === 'colo') ?? null;
  const coloMonthly = coloLineOf?.amountRange
    ? { low: coloLineOf.amountRange.low, high: coloLineOf.amountRange.high }
    : null;
  const capexUnknown = up?.quote ? 'hardware price (quote required)' : 'hardware price';
  // The facility's own unknowns (demand charges, network…); a colocation fee the published range
  // stands in for is not also unknown.
  const facilityUnknowns = (facility?.monthly?.unknowns ?? []).filter(
    (u) => !(coloMonthly && /colocation/i.test(u)),
  );
  const perMtok = costPerMtok({
    kind: 'owned',
    owned,
    capex,
    capexUnknown,
    capexSource: up?.sources?.[0]?.url ?? null,
    capexChecked: up?.sources?.[0]?.checked ?? null,
    capexStatus: up?.sources?.[0]?.status ?? 'sourced',
    lifeYears: ctx.lifeYears,
    energyMonthly: energy,
    energyNote,
    colo,
    coloMonthly,
    ...common,
    unknowns: facilityUnknowns,
  });
  const life = finite(ctx.lifeYears) ?? ECONOMICS_DEFAULTS.lifeYears;
  const writeOff = owned ? 0 : capex == null ? null : capex / (life * 12);
  // Fixed a month: write-off + electricity, + colocation at the low end of its range (the high
  // end as the band's top).
  const base = writeOff == null || energy == null ? null : writeOff + energy;
  const fixed = base == null ? null : base + (coloMonthly ? coloMonthly.low : 0);
  // A rental counts only when it is sized for the same sessions (ctx.rentalSessions), at its
  // hourly rate × hours as in its own column (not its cent-rounded monthly line, QA 63).
  const rent = ctx.rental && finite(ctx.rentalSessions) === sessions ? ctx.rental : null;
  // A rental billed by the month (no hourly rate) counts at its monthly amount.
  const rentMonthly = rent
    ? (mul(finite(rent.hourly?.amount), statedHours ?? HOURS_PER_MONTH) ??
      finite(rent.monthlyCost?.amount))
    : null;
  // The price and the draw known, only the hours missing: name the hours (QA 65).
  const energyUnknown =
    hours == null && itKw != null && price != null ? 'hours a month' : 'electricity';
  return {
    perMtok,
    breakEven: breakEven({
      fixedMonthly: fixed,
      fixedLow: base != null && coloMonthly ? base + coloMonthly.low : null,
      fixedHigh: base != null && coloMonthly ? base + coloMonthly.high : null,
      apiPerRequest: refReq.amount,
      capacityRequestsPerDay,
      requestsPerDay: s.requestsPerDay,
      unknowns: [
        writeOff == null && capexUnknown,
        energy == null && energyUnknown,
        colo && !coloMonthly && 'colocation fee',
        ...facilityUnknowns,
        ...(refReq.amount == null ? refReq.unknowns : []),
      ].filter(Boolean),
    }),
    tco: {
      years: ownershipCost({
        years,
        capex,
        owned,
        energyMonthly: energy,
        energyUnknown,
        coloMonthly,
        colo,
        rentMonthly,
        rentUnknowns: rent
          ? (rent.monthlyCost?.unknowns ?? [])
          : [`a rental sized for ${sessions} ${sessions === 1 ? 'session' : 'sessions'} at once`],
        apiMonthly,
        apiIntro,
        ownUnknowns: facilityUnknowns,
        apiUnknowns,
      }),
      inputs: perMtok.inputs,
      rental: rent ? { key: rent.key ?? null, title: rent.title ?? null } : null,
      price,
    },
    reference,
  };
}

// ---------------------------------------------------------------- regulated checklists
/** Buyer evidence questions for a data class ('health' | 'legal' | 'public_sector' | 'eu_personal' | 'student'); [] for 'none'. */
export function checklistFor(dataClass) {
  const d = CHECKLIST_BY_CLASS.get(dataClass);
  if (!d) return [];
  return d.questions.map((q) => ({
    id: q.id,
    question: q.question,
    why: q.why,
    source: q.source,
    checked: q.checked,
    status: q.status,
    domain: d.id,
    domainTitle: d.title,
    ...(q.readVia ? { readVia: q.readVia } : {}),
  }));
}
