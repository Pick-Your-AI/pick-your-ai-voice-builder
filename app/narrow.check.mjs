// Simple mode's long lists narrow instead of paging (S-1, narrow.js), walked through the engine:
// - no question shows more options than fit (10, twice that for several answers; setups 7), its
//   "Other … (n)" card included, and the card's chain reaches every option once, then the first
//   page again;
// - a long shortlist shows three rows and "Other … (n)"; every narrowing screen from there shows
//   at most three rows and at most nine cards besides "Back to the shortlist", and together they
//   reach every row (checked, community-priced, listed apart);
// - Advanced mode keeps the whole list (its pager pages it on the rail);
// - inside a split, a "nothing found" reply never offers another route for the whole build, and
//   the shortlist has no button that switches it.
// Run: node app/narrow.check.mjs
import assert from 'node:assert/strict';
import { applyTurn, context, initialState, narrate, parseAction, viewModel } from './engine.js';
import { withMode } from './mode.js';
import { SLOT } from './domain.js';
import { ROUTES } from '../scripts/ui-lib.mjs';

let failed = 0;
const check = (label, fn) => {
  try {
    fn();
    console.log(`ok   ${label}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${label}\n     ${error.message}`);
  }
};

const FITS = { chips: 10, models: 10, cards: 10, solutions: 7 };
const ROWS = 3;
const CARDS = 9; // a narrowing question's cards on a page, its "Other" card included

const run = (s, a) => applyTurn(s, parseAction(s, a)).state;
/** Walk `steps` ("set:x:" takes the first row its shortlist offers) from a fresh simple page. */
function walk(steps, mode = 'simple') {
  let s = withMode(initialState(), mode);
  for (let a of steps) {
    if (/^set:\w+:$/.test(a))
      a = (context(s).shortlist ?? []).map((x) => x.action).find((x) => x?.startsWith(a)) ?? a;
    s = run(s, a);
  }
  return s;
}
const optionsOf = (sec, slot) =>
  (sec.items ?? []).filter((it) => String(it.action ?? '').startsWith(`set:${slot}:`));
const narrowsOf = (vm, slot) =>
  vm.sections
    .filter((sec) => sec.key === `${slot}-narrow`)
    .flatMap((sec) => sec.items.map((it) => it.action));

// Every screen of each route walked to its plan, and each question's "Other" chain.
for (const route of Object.keys(ROUTES).filter((r) => r !== 'hybrid')) {
  check(`${route}: every question fits, and its "Other" chain reaches each option once`, () => {
    let s = withMode(initialState(), 'simple');
    const steps = ROUTES[route];
    for (let i = 0; i <= steps.length; i++) {
      const vm = viewModel(s);
      const slot = vm.displayed[0];
      // Each list of the question's options, with its card, fits (a machine list asks its kind
      // first: the rail's kind tabs).
      const cards = narrowsOf(vm, slot).length;
      for (const sec of vm.sections) {
        const opts = optionsOf(sec, slot);
        const fits = FITS[sec.type] * (SLOT(slot)?.multi ? 2 : 1);
        if (!fits || !opts.length || opts.some((it) => it.kind)) continue;
        assert.ok(opts.length + cards <= fits, `${slot}: ${opts.length} ${sec.type} options`);
      }
      const other = narrowsOf(vm, slot).find((a) => a === `narrow:${slot}`);
      if (other && !vm.narrow) {
        // The chain: each page's options, until its last page's way back to the first.
        const seen = [];
        const ranges = [];
        let t = s;
        for (let page = 0; page < 20; page++) {
          const v = viewModel(t);
          const opts = v.sections.flatMap((sec) => optionsOf(sec, slot).map((it) => it.action));
          assert.ok(opts.length < 10 * 2, `${slot} page ${page}: ${opts.length} options`);
          // The card says which of the list the page shows ("1–6 of 21", S-6).
          const card = v.sections.find((sec) => sec.key === `${slot}-narrow`)?.items[0];
          ranges.push([card?.first, seen.length + 1, card?.total]);
          seen.push(...opts);
          const next = narrowsOf(v, slot)[0];
          if (next === `narrow:${slot}:first`) {
            t = run(t, next);
            break;
          }
          assert.equal(next, `narrow:${slot}`, `${slot} page ${page} has no "Other" card`);
          t = run(t, next);
        }
        assert.equal(new Set(seen).size, seen.length, `${slot}: an option shows twice`);
        // Every option Advanced lists; setups: one per machine, the listed ones and then those
        // past the list's limit (simple mode's).
        const advanced = viewModel(withMode(t, 'advanced'));
        const all = advanced.sections.flatMap((sec) => {
          if (sec.type !== 'solutions')
            return [...optionsOf(sec, slot), ...(sec.more ?? [])].map((it) => it.action);
          const machines = new Set();
          const more = (sec.more ?? []).filter((it) => it.action?.startsWith(`set:${slot}:`));
          return [...optionsOf(sec, slot), ...more]
            .filter((it) => !machines.has(it.title) && machines.add(it.title))
            .map((it) => it.action);
        });
        assert.deepEqual(
          new Set(seen),
          new Set(all),
          `${slot}: the "Other" chain shows ${seen.length} of ${all.length}`,
        );
        for (const [first, want, total] of ranges) {
          assert.equal(first, want, `${slot}: a page says it starts at ${first}, not ${want}`);
          assert.equal(
            total,
            all.length,
            `${slot}: a page says ${total} in all, not ${all.length}`,
          );
        }
        assert.deepEqual(
          viewModel(t).sections.flatMap((sec) => optionsOf(sec, slot).map((it) => it.action)),
          viewModel(s).sections.flatMap((sec) => optionsOf(sec, slot).map((it) => it.action)),
          `${slot}: "Back to the first ones" is not the first page`,
        );
      }
      if (i < steps.length) {
        let a = steps[i];
        if (a === 'next' || a.startsWith('tab:')) continue;
        if (/^set:\w+:$/.test(a))
          a = (context(s).shortlist ?? []).map((x) => x.action).find((x) => x?.startsWith(a)) ?? a;
        s = run(s, a);
      }
    }
  });
}

// An "Other … (n)" opens exactly the n options it counts (S-10), whether narrow.js cut the list
// or the rail folded its last rows into it (`narrow:<slot>:from:<k>`, rail.js foldOther): one such
// card per question at most, never one for a list without the step's own options.
const shownOf = (vm, slot) =>
  new Set(vm.sections.flatMap((sec) => optionsOf(sec, slot).map((it) => it.action)));
const othersOf = (vm, slot) =>
  vm.sections
    .filter((sec) => sec.key === `${slot}-narrow`)
    .flatMap((sec) => sec.items)
    .filter((it) => it.action === `narrow:${slot}`);
function otherOpens(t, slot, where) {
  const vm = viewModel(t);
  const cards = othersOf(vm, slot);
  assert.ok(cards.length <= 1, `${where}: ${cards.length} "Other" cards`);
  const card = cards[0];
  // A shortlist's "Other" asks a narrowing question (checked below), not more of its options.
  if (!card || card.from == null) return;
  assert.ok(card.n >= 1 && card.from >= 0, `${where}: "${card.label}" from ${card.from}`);
  const before = shownOf(vm, slot);
  const next = viewModel(run(t, `narrow:${slot}:from:${card.from}`));
  const after = shownOf(next, slot);
  const fresh = [...after].filter((a) => !before.has(a)).length;
  const page = FITS.chips - 1;
  if (card.n <= page) assert.equal(fresh, card.n, `${where}: "${card.label}" opens ${fresh}`);
  else assert.ok(fresh >= 1, `${where}: "${card.label}" opens nothing new`);
  // What it opens counts its own rest only: no second card, none from before its list.
  const then = othersOf(next, slot);
  assert.ok(
    then.length <= (card.n <= page ? 0 : 1) && then.every((it) => it.from >= 0),
    `${where}: after "${card.label}": ${then.map((it) => `"${it.label}" from ${it.from}`).join(', ')}`,
  );
}
for (const route of Object.keys(ROUTES).filter((r) => r !== 'hybrid')) {
  check(`${route}: every "Other (n)" opens exactly n options, after a rail fold too`, () => {
    let s = withMode(initialState(), 'simple');
    for (const a of ROUTES[route]) {
      const vm = viewModel(s);
      const slot = vm.displayed[0];
      if (slot && !SLOT(slot)?.multi) {
        otherOpens(s, slot, `${route} ${slot}`);
        // The rail folded the list's last option: it goes on from there.
        const shown = [...shownOf(vm, slot)];
        if (shown.length > 1 && !othersOf(vm, slot).length) {
          const t = run(s, `narrow:${slot}:from:${shown.length - 1}`);
          otherOpens(t, slot, `${route} ${slot} (folded by the rail)`);
          assert.ok(
            shownOf(viewModel(t), slot).size >= 1,
            `${route} ${slot}: a fold shows nothing`,
          );
        }
      }
      if (a === 'next' || a.startsWith('tab:')) continue;
      const b = /^set:\w+:$/.test(a)
        ? ((context(s).shortlist ?? []).map((x) => x.action).find((x) => x?.startsWith(a)) ?? a)
        : a;
      s = run(s, b);
    }
  });
}

/** Every narrowing screen from a shortlist step, breadth first: the rows each shows. */
function narrowings(s, slot) {
  const seen = new Set();
  const rows = new Set();
  const queue = [run(s, `narrow:${slot}`)];
  let screens = 0;
  while (queue.length && screens < 3000) {
    const t = queue.shift();
    const vm = viewModel(t);
    const acts = narrowsOf(vm, slot);
    const key = JSON.stringify([vm.narrow?.keys, acts]);
    if (seen.has(key)) continue;
    seen.add(key);
    screens += 1;
    assert.equal(vm.narrow?.slot, slot, `${slot}: a narrowing screen lost its rows`);
    assert.ok(vm.narrow.keys.length <= ROWS, `${slot}: ${vm.narrow.keys.length} rows on a screen`);
    assert.ok(acts.includes(`narrow:${slot}:top`), `${slot}: a screen has no way back`);
    assert.ok(acts.length - 1 <= CARDS, `${slot}: ${acts.length - 1} cards on a screen`);
    for (const k of vm.narrow.keys) rows.add(k);
    for (const a of acts) if (a !== `narrow:${slot}:top`) queue.push(run(t, a));
  }
  return { rows, screens };
}

const OFFER_STEPS = {
  api: { slot: 'apiModel', steps: ROUTES.api.slice(0, -1) },
  hosted: { slot: 'endpoint', steps: ROUTES.hosted },
  rent: { slot: 'rental', steps: ROUTES.rent },
  colo: { slot: 'system', steps: ROUTES.colo.slice(0, -1) },
};
for (const [route, { slot, steps }] of Object.entries(OFFER_STEPS))
  check(`${route}: the ${slot} shortlist narrows to every row, three at a time`, () => {
    const s = walk(steps);
    const c = context(s);
    const vm = viewModel(s);
    assert.equal(vm.narrow?.slot, slot, `the ${slot} step draws no narrowed rows`);
    assert.ok(vm.narrow.keys.length <= ROWS, `${vm.narrow.keys.length} rows on its first page`);
    const all = [...(c.shortlist ?? []), ...(c.more ?? []), ...(c.notConfirmed ?? [])];
    if (all.length + (c.excluded?.length ?? 0) <= vm.narrow.keys.length) return;
    assert.deepEqual(narrowsOf(vm, slot), [`narrow:${slot}`], 'no "Other … (n)" card');
    const { rows } = narrowings(s, slot);
    const missing = all.filter((x) => !rows.has(x.action) && !vm.narrow.keys.includes(x.action));
    assert.equal(
      missing.length,
      0,
      `${missing.length} rows never shown, e.g. ${missing[0]?.title}`,
    );
    assert.equal(viewModel(withMode(s, 'advanced')).narrow, null, 'Advanced mode narrows too');
  });

// A split whose public part has no model API confirmed for its must-haves.
const SPLIT = [
  'set:forTeam:true',
  'set:org:company',
  'set:route:hybrid',
  'set:legs:own_server.restricted.50+model_api.public.50',
  'set:dataClass:health',
  'set:requirements:sso',
  'close',
  'set:task:conversation',
  'set:use:light',
];
check('inside a split, "nothing found" offers no other route for the whole build', () => {
  let s = withMode(initialState(), 'simple');
  let reply;
  for (const a of SPLIT) {
    const out = applyTurn(s, parseAction(s, a));
    reply = narrate(s, out.state, out.events, { turn: 1 });
    s = out.state;
  }
  const c = context(s);
  assert.equal(c.shortlist?.length ?? 0, 0, 'the split has a confirmed model API: no test');
  assert.match(reply.text, /confirmed for everything you need/, 'not the "nothing found" reply');
  assert.doesNotMatch(reply.text, /instead\?/, `it offers a route: ${reply.text}`);
  const vm = viewModel(s);
  const switches = vm.sections.flatMap((sec) =>
    (sec.items ?? []).filter((it) => String(it.action).startsWith('set:route:')),
  );
  assert.equal(switches.length, 0, `a route switch on screen: ${switches[0]?.label}`);
  // Without a split, the same reply still offers it.
  const whole = walk([
    'set:fromCode:true',
    'set:route:model_api',
    'set:requirements:sso',
    'set:task:conversation',
  ]);
  const out = applyTurn(whole, parseAction(whole, 'set:use:light'));
  const text = narrate(whole, out.state, out.events, { turn: 1 }).text;
  if (!(context(out.state).shortlist?.length ?? 0))
    assert.match(text, /instead\?/, `outside a split it should offer a route: ${text}`);
});

check('inside a split, the narrowed public part still reaches every model API', () => {
  let s = withMode(initialState(), 'simple');
  for (const a of SPLIT) s = run(s, a);
  const c = context(s);
  const all = [...(c.shortlist ?? []), ...(c.more ?? []), ...(c.notConfirmed ?? [])];
  const vm = viewModel(s);
  const { rows } = narrowings(s, 'apiModel');
  const missing = all.filter((x) => !rows.has(x.action) && !vm.narrow.keys.includes(x.action));
  assert.equal(missing.length, 0, `${missing.length} rows never shown`);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nall passed');
