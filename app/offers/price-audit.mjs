// A dated re-check of every team and enterprise plan price against its official page, applied
// over the research snapshot (import.mjs runs it on every import; `node app/offers/price-audit.mjs`
// applies it to plans.json in place). Each audited plan's price, billing terms and seat limits
// carry the audit date as their check date; a value the page now states differently is corrected
// here, and a promotion is stored with what it lowers (`appliesTo`), for how long (`term`) and
// until when (`until`, null when the page gives no end date).
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// https://workspace.google.com/pricing (US, annual selected). The cards give the shorter
// duration and the offer footnote limits who qualifies. Both limits apply to the estimate.
const workspace = (value) => ({
  checked: '2026-12-25',
  billed: 'monthly',
  note: 'Per user per month with a one-year commitment, billed monthly. Flexible pricing not captured.',
  promo: {
    value,
    term: 'first 3 months',
    upTo: true,
    percentOff: 50,
    maxSeats: 20,
    newCustomersOnly: true,
    note: 'The cards show up to 50% off for 3 months. The footnote says 12 months and limits the offer to the first 20 users of new Workspace customers. Offers vary by visit. Check the final price at signup.',
  },
});

export const PRICE_AUDIT = {
  checked: '2026-12-07',
  method:
    'Official pricing page fetched (curl, or headless Chrome where the page blocks curl) and every listed price, billing term, seat limit and promotion compared with the record.',
  plans: {
    // chatgpt.com/business/pricing: Standard "$20/month if billed annually. $25/month if billed
    // monthly", Premium "$100 … $125"; "For teams of 2–200 employees".
    'chatgpt-business-standard': {},
    'chatgpt-business-premium': {},
    // claude.com/pricing: Team "For teams of 2 to 150", Standard $20 annual / $25 monthly, Premium
    // $100 / $125; Enterprise "US$20/seat/month + tax, billed annually, 20 seat minimum".
    'claude-team-standard': {},
    'claude-team-premium': {},
    'claude-enterprise': {},
    // Monthly list prices per user: Starter $7, Standard $14, Plus $22.
    'workspace-business-starter': workspace(3.5),
    'workspace-business-standard': workspace(7),
    'workspace-business-plus': workspace(11),
    // microsoft.com/en-us/copilot/pricing/business: "Originally starting from $21.00 now starting
    // from $18.00 … user/month, paid yearly"; "$25.20 user/month Monthly subscription"; footnote:
    // "This discount offer is available between July 1, 2026, and December 31, 2026 … promotional
    // pricing applies to the first year only."
    'm365-copilot-business': {
      promo: {
        value: 18,
        term: 'first year',
        until: '2026-12-31',
        note: "'Originally starting from $21.00 now starting from $18.00'; 'This discount offer is available between July 1, 2026, and December 31, 2026 … promotional pricing applies to the first year only.'",
      },
    },
    // The old address now redirects here: "Microsoft 365 Copilot $30.00 user/month, paid yearly".
    'm365-copilot-enterprise': {
      source: 'https://www.microsoft.com/en-us/copilot/solutions/enterprise',
    },
    // Perplexity help center: "Enterprise Pro: Each seat is $40 per month or $400 per year";
    // "Enterprise Max: Each seat is $325 per month or $3,250 per year".
    'perplexity-enterprise-pro': {},
    'perplexity-enterprise-max': {},
    // mistral.ai/pricing: "Team … $24.99 /user/mo Excluding taxes".
    'mistral-team': {},
  },
};

const PROMO_NOTE_NO_END = 'limited-time offer; the page gives no end date';

/** The audit over plan records (a new array; records not audited are returned as they are). */
export function applyPriceAudit(plans, audit = PRICE_AUDIT) {
  const seen = new Set();
  const out = plans.map((p) => {
    const fix = audit.plans[p.id];
    if (!fix) return p;
    seen.add(p.id);
    // A plan re-checked on its own day says that day; the rest, the audit's.
    const checked = fix.checked ?? audit.checked;
    const old = p.price?.source ?? null;
    const source = fix.source ?? old;
    const moved = (url) => (url === old ? source : url);
    // Only what the audited page states takes the audit date; the page's own old words go.
    const onPage = (x) => ({
      ...x,
      ...(fix.billed && x.kind === 'annual' ? { billed: fix.billed } : {}),
      source: moved(x.source),
      ...(x.source === old ? { checked } : {}),
      ...(fix.note && x.note === p.price?.note ? { note: fix.note } : {}),
    });
    const billing = (p.billing ?? []).filter((b) => b.kind !== 'promo').map(onPage);
    if (fix.promo) {
      const list = billing.find((b) => b.kind === (fix.promo.appliesTo ?? 'annual'));
      if (!list) throw new Error(`price audit: ${p.id} has no ${fix.promo.appliesTo} term`);
      billing.push({
        kind: 'promo',
        appliesTo: list.kind,
        value: fix.promo.value,
        period: 'month',
        perSeat: list.perSeat,
        active: true,
        until: fix.promo.until ?? null,
        term: fix.promo.term,
        ...(fix.promo.upTo ? { upTo: true, percentOff: fix.promo.percentOff ?? null } : {}),
        ...(fix.promo.maxSeats != null ? { maxSeats: fix.promo.maxSeats } : {}),
        ...(fix.promo.newCustomersOnly ? { newCustomersOnly: true } : {}),
        source,
        checked,
        status: 'sourced',
        note: fix.promo.note ?? PROMO_NOTE_NO_END,
      });
    }
    return {
      ...p,
      price: p.price ? onPage(p.price) : p.price,
      billing,
      seats: p.seats ? onPage(p.seats) : p.seats,
      start: p.start ? { ...p.start, url: moved(p.start.url) } : p.start,
      sources: (p.sources ?? []).map((s) => (s.url === old ? { ...s, url: source, checked } : s)),
      priceAudit: { checked, method: audit.method },
    };
  });
  const missing = Object.keys(audit.plans).filter((id) => !seen.has(id));
  if (missing.length) throw new Error(`price audit: no plan ${missing.join(', ')}`);
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = join(dirname(fileURLToPath(import.meta.url)), 'plans.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.plans = applyPriceAudit(data.plans);
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  console.log(`price audit ${PRICE_AUDIT.checked}: ${Object.keys(PRICE_AUDIT.plans).length} plans`);
}
