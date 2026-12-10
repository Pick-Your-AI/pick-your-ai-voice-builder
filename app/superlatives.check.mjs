// Every "cheapest", "best value", "fastest" and "lowest" label holds on regular prices: a pick
// never wins on an intro price or a promotion, and every promotion in the offer data is stored
// with what it costs after (or kept out of every ranking). Walks the real engine through the API
// and hosted shortlists at each task and use; then audits the snapshot files for promotions.
// Run: node app/superlatives.check.mjs
import assert from 'node:assert/strict';
import { costText } from './candidate-view.js';
import { applyTurn, context, initialState, parseAction } from './engine.js';
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import onpremFile from './offers/onprem.json' with { type: 'json' };
import plansFile from './offers/plans.json' with { type: 'json' };
import { apiQuote, onpremFor, plansFor } from './offers.js';

const TODAY = new Date().toISOString().slice(0, 10);
const API = new Map(apiFile.models.map((m) => [m.id, m]));
const dayBefore = (ymd) => new Date(Date.parse(ymd) - 86_400_000).toISOString().slice(0, 10);
const EPS = 1e-9;

// ---------- the regular month, recomputed from the snapshot (never from rankCost) ----------
/** What a candidate costs a month at regular prices: an API on an intro price at its later rates. */
function regularOf(x) {
  const mc = x.monthlyCost;
  if (mc?.amount == null) return null;
  const m = x.kind === 'api' ? API.get(x.id) : null;
  const pc = m?.priceChange;
  if (!pc || pc.kind !== 'intro_end' || TODAY >= pc.effective || x.band === 'long_context')
    return mc.amount;
  const rate = (label) =>
    label === 'Output' ? pc.output : label === 'Cached input' ? pc.cachedInput : pc.input;
  return x.lines.reduce((s, l) => s + (l.quantity / 1e6) * (rate(l.label)?.value ?? 0), 0);
}

const walk = (actions) => {
  let s = initialState();
  for (const a of actions) s = applyTurn(s, parseAction(s, a)).state;
  return context(s);
};

const TASKS = ['conversation', 'instructions', 'reasoning', 'coding', 'tools'];
const USES = ['light', 'regular', 'heavy'];
let labelled = 0;
let introSeen = 0;

/** The labels on one shortlist, each checked against every eligible option at regular prices. */
function checkLabels(c, where, { checkedOf, speedOf }) {
  const all = [...(c.shortlist ?? []), ...(c.more ?? [])];
  const rows = all.map((x) => ({ x, reg: regularOf(x) }));
  for (const { x, reg } of rows) {
    // Shown at an intro price: its end and the regular month are always said beside it.
    if (x.monthlyCost?.promo) {
      introSeen++;
      assert.ok(x.monthlyCost.regular?.amount != null, `${where}: ${x.title} has no regular month`);
      assert.ok(
        Math.abs(x.monthlyCost.regular.amount - reg) < 1e-6,
        `${where}: ${x.title} regular ${x.monthlyCost.regular.amount} ≠ ${reg}`,
      );
      const t = costText(x.monthlyCost);
      assert.match(
        t.then ?? '',
        /^intro price until \d+ \w+ \d{4}, then \$/,
        `${where}: ${x.title}`,
      );
      assert.match(x.cost ?? '', /intro price until/, `${where}: ${x.title} words`);
    }
  }
  const costed = rows.filter((r) => r.reg != null);
  const checked = costed.filter((r) => checkedOf(r.x));
  const pool = checked.length ? checked : costed;
  const min = Math.min(...pool.map((r) => r.reg));
  for (const x of c.shortlist ?? []) {
    for (const pick of (x.pick ?? '').split('+').filter(Boolean)) {
      labelled++;
      const me = rows.find((r) => r.x === x);
      const label = `${where}: ${x.title} "${pick}"`;
      if (pick === 'cheapest' || pick === 'cheapest_checked') {
        assert.ok(me.reg != null && me.reg <= min + EPS, `${label}: ${me.reg} > ${min} (regular)`);
      } else if (pick === 'fastest') {
        const top = Math.max(...rows.map((r) => speedOf(r.x) ?? -Infinity));
        assert.equal(speedOf(x), top, `${label}: not the fastest measured`);
        // The router's readings move (r9 D-6): "fastest" only when its slowest reading beats
        // the fastest reading of every other it was compared with.
        const range = (y) => y.facts?.find((f) => f.key === 'tps');
        for (const r of pool)
          if (r.x !== x && range(r.x))
            assert.ok(
              range(r.x).high < range(x).low,
              `${label}: its range ${range(x).low}–${range(x).high} overlaps ${r.x.title}'s ${range(r.x).low}–${range(r.x).high}`,
            );
      } else if (pick === 'best_value' || pick === 'best_value_speed') {
        // The most gained (score or measured speed) per extra regular dollar over the cheapest
        // option that has the measure: no other option gains more per dollar.
        const gainOf =
          pick === 'best_value'
            ? (y) =>
                y.rankScore
                  ? (/lower is better/.test(y.rankScore.unit ?? '') ? -1 : 1) *
                    Number(y.rankScore.value)
                  : null
            : speedOf;
        const valued = pool.filter((r) => gainOf(r.x) != null);
        const base = valued.reduce((a, r) => (r.reg < a.reg ? r : a), valued[0]);
        const lift = (r) =>
          r.reg > base.reg && gainOf(r.x) > gainOf(base.x)
            ? (gainOf(r.x) - gainOf(base.x)) / (r.reg - base.reg)
            : 0;
        const best = Math.max(...valued.map(lift));
        assert.ok(me.reg != null, `${label}: no regular price`);
        assert.ok(lift(me) >= best - 1e-9 || (best === 0 && me.reg <= base.reg + EPS), label);
      } else if (pick !== 'best_score') {
        assert.fail(`${label}: unknown pick; add its rule here`);
      }
    }
  }
}

for (const task of TASKS)
  for (const use of USES) {
    const c = walk([
      'set:fromCode:true',
      'set:route:model_api',
      `set:task:${task}`,
      `set:use:${use}`,
    ]);
    assert.ok(c.shortlist?.length, `API ${task}/${use}: no shortlist`);
    checkLabels(c, `API ${task}/${use}`, { checkedOf: (x) => x.origin !== 'models.dev' });
  }

const speedOf = (x) => x.facts?.find((f) => f.key === 'tps')?.value ?? null;
for (const [family, model] of [
  ['qwen', 'q36'],
  ['qwen', 'q4_35'],
  ['gemma', null],
  ['deepseek', null],
])
  for (const use of USES) {
    const steps = ['set:fromCode:true', 'set:route:hosted_weights', 'set:task:coding'];
    steps.push(`set:use:${use}`, `set:family:${family}`);
    let c = walk(steps);
    if (!c.shortlist?.length && model) c = walk([...steps, `set:model:${model}`]);
    if (!c.shortlist?.length) continue;
    checkLabels(c, `hosted ${family}/${model}/${use}`, {
      checkedOf: (x) => x.priceFrom !== 'community',
      speedOf,
    });
  }
assert.ok(labelled > 40, `only ${labelled} labels were checked`);

// ---------- the snapshot: every promotion is stored with its end and kept out of rankings ----------
// API: a model the vendor sells at an intro price has the regular rates and the last intro day.
for (const m of apiFile.models) {
  const intro = /\bintro(ductory)? price\b/i.test(
    `${m.tierNote ?? ''} ${(m.notes ?? []).join(' ')}`,
  );
  const pc = m.priceChange;
  if (intro) {
    assert.equal(pc?.kind, 'intro_end', `${m.id}: intro price without its regular rates`);
    assert.equal(pc.introUntil, dayBefore(pc.effective), `${m.id}: intro end date`);
    assert.ok(pc.input?.value != null && pc.output?.value != null, `${m.id}: regular rates`);
    if (TODAY < pc.effective && CURRENT_OR_PREVIEW(m)) {
      const q = apiQuote({
        modelId: m.id,
        requestsPerDay: 1000,
        inputTokens: 2000,
        outputTokens: 500,
      });
      assert.ok(q.monthly.regular.amount > 0 && q.monthly.promo.until === pc.introUntil, m.id);
    }
  } else if (pc) assert.notEqual(pc.kind, 'intro_end', `${m.id}: intro end on a non-intro price`);
}
function CURRENT_OR_PREVIEW(m) {
  return m.status === 'current' || m.status === 'preview';
}
// While an intro price runs, at least one walked shortlist showed it (the guard is exercised).
if (
  apiFile.models.some((m) => m.priceChange?.kind === 'intro_end' && TODAY < m.priceChange.effective)
)
  assert.ok(introSeen > 0, 'no shortlist showed an intro price: the walk misses them');

// Plans: a promotion names its end (or its check date) and never sets the monthly figure.
for (const plan of plansFile.plans)
  for (const b of plan.billing ?? [])
    if (b.kind === 'promo') {
      assert.ok(b.until || b.checked, `${plan.id}: promotion without an end or check date`);
      assert.ok(b.appliesTo, `${plan.id}: promotion without the term it lowers`);
    }
for (const p of plansFor({ seats: 1 }))
  if (p.price?.value != null && p.monthlyCost.amount != null)
    for (const t of p.monthlyCost.terms ?? [])
      if (t.promo)
        assert.notEqual(p.monthlyCost.amount, t.amount, `${p.id}: billed at a promotion`);

// Endpoints: a promotional variant is never the price an endpoint is costed or ranked at.
for (const e of endpointsFile.endpoints)
  for (const v of e.variants ?? [])
    if (v.kind === 'promo')
      assert.ok(v.in !== e.in || v.out !== e.out, `${e.id}: the promotion is its listed price`);

// Servers: a price read during a sale is stored as such and never ranked as a confirmed price.
const SALE = /\b(banner|cyber week|black friday|on sale|sale price|discounted)\b/i;
for (const s of onpremFile.systems)
  if (SALE.test(s.price.note ?? ''))
    assert.ok(s.price.promo, `${s.id}: price read during a sale has no promo record`);
for (const s of onpremFor({ gpusNeeded: 1, memoryGb: 1 }))
  if (s.price.promo && s.price.promo.regular == null)
    assert.notEqual(s.fit, 'fits', `${s.id}: a sale price ranked as a confirmed price`);

console.log(
  `superlatives: ${labelled} labels hold on regular prices; ${introSeen} intro prices shown with their end`,
);
