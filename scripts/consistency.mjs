#!/usr/bin/env node
// One build, one set of figures. Walks many builds to their plan at 1440×900 and 390×844, in the
// dark and the light theme, and, at each, reads every figure shown for that build on every screen
// that shows it:
//
//   card     the option's row or card on the list it is picked from
//   popover  that option's details popover ("i", or the I key on the row)
//   plan     the plan in the rail, every page of it and the rows it folds into "n more facts"
//   gauge    the speedometer (on a phone, its line in the figure card)
//   sheet    the data sheet (the printable page) where the build offers one
//   compare  your column of the comparison where the build offers one
//
// and asserts the same figure agrees on all of them after rounding (16.2 and ~16 agree; 108 and
// 16.2 do not): the speed per session, the total, one chat alone, memory in use, what spills to
// RAM, the price, the month (a range, end by end, where it holds colocation rent), its energy part
// and the rent, up front and the node count. Across figures, the total is the speed per session
// times the sessions, and a month with rent is its energy plus the rent. Each build also names the
// screens that must show a figure, so a figure that silently disappears fails too.
//
//   npm run consistency
//   node scripts/consistency.mjs --build server-16,colo --profile mobile --theme light
//   node scripts/consistency.mjs --dump          print what each screen showed
//   node scripts/consistency.mjs --url http://127.0.0.1:5841/   a server that is already up
import { readFileSync } from 'node:fs';
import {
  ensureServer,
  launch,
  openPage,
  opt,
  profilesAsked,
  report,
  settle,
  themesAsked,
} from './ui-lib.mjs';

// A free plan's COST row, in the app's own words for it ("COST no fee": phrasebook cost.free).
const FREE_ROW = new RegExp(
  `\\b(?:COST|Cost)\\b:? ${JSON.parse(
    readFileSync(new URL('../app/phrasebook.json', import.meta.url)),
  )['cost.free'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`,
  'i',
);

const LIVE = '.rg:not(.leaving):not([hidden])';
const SERVER = ['set:forTeam:true', 'set:org:company', 'set:route:own_server'];
const QWEN = ['set:family:qwen', 'set:model:q36'];

/**
 * The builds. `list`: the steps to the list the build is picked from (`finish`: the first option
 * of every question left, until the plan shows; `advanced`: the Advanced switch); `pick`: its
 * option (an action prefix: the first that matches); `then`: steps after it (else the first
 * option of every question left, until the plan shows). `early`: the gauge is also read once
 * `then` is done, before the questions left are answered (`gauge-early`): while the version and
 * the engine are open it shows the ones the plan will have (D4). `planSheet`: the sheet is read
 * from the plan, not the option's row. `sessions`: the sessions the figures are for. `need`:
 * figure → the screens that must show it.
 */
const BUILDS = [
  {
    id: 'own-5090',
    list: [...QWEN, 'tab:PC · NVIDIA'],
    pick: 'set:hw:desktop5090',
    then: ['set:ram:64'],
    sessions: 1,
    need: { each: ['plan', 'gauge', 'sheet', 'compare'], price: ['plan', 'compare'] },
  },
  {
    id: 'own-mac',
    list: [...QWEN, 'tab:Mac'],
    pick: 'set:hw:studiom5max',
    sessions: 1,
    // Its list price is not checked: the plan says so and shows none.
    need: { each: ['plan', 'gauge', 'sheet'] },
  },
  {
    id: 'own-amd',
    list: [...QWEN, 'tab:PC · AMD or Intel'],
    pick: 'set:hw:rx9070xt',
    then: ['set:ram:64'],
    sessions: 1,
    need: { each: ['plan', 'gauge', 'sheet'], price: ['plan'] },
  },
  // The gauge before the version and the engine are picked (D4): the build the plan will be, the
  // version and the engine their steps suggest, never another version (a build that spills to RAM:
  // the speed and the spill both differ by version). Simple mode reads it on "How will you use
  // it?", Advanced on the version step. The gauge says how much spills only where it has the
  // room (desktop Advanced): wherever it does, it agrees with the plan.
  {
    id: 'own-early',
    list: [...QWEN, 'tab:PC · AMD or Intel'],
    pick: 'set:hw:rx9060xt',
    then: ['set:ram:32'],
    early: true,
    sessions: 1,
    need: { each: ['gauge-early', 'plan', 'gauge'], spill: ['plan'] },
  },
  {
    id: 'own-early-adv',
    list: [...QWEN, 'advanced', 'tab:PC · AMD or Intel'],
    pick: 'set:hw:rx9060xt',
    then: ['set:ram:32', 'set:usage:chat'],
    early: true,
    sessions: 1,
    need: { each: ['gauge-early', 'plan', 'gauge'], spill: ['plan'] },
  },
  {
    // Two models on one Mac (Advanced: Models on this machine, then Add model): the second one's
    // plan, dial and sheet say it as the mix runs it, each user's speed at busy times and one chat
    // alone.
    id: 'mix',
    list: [
      ...QWEN,
      'tab:Mac',
      'set:hw:studiom5max',
      'finish',
      'advanced',
      'next',
      'add',
      'set:family:qwen',
    ],
    pick: 'set:model:q9',
    planSheet: true,
    need: {
      each: ['plan', 'gauge', 'sheet', 'compare'],
      // A phone's speed line says the figure alone; the dial says one chat alone beside it.
      alone: ['plan', 'sheet'],
      total: ['plan', 'sheet', 'compare'],
    },
  },
  ...[1, 4, 16].map((n) => ({
    id: `server-${n}`,
    // How it will be used is asked before the setups (a chat app: a team chatting).
    list: [...SERVER, ...QWEN, `set:concurrency:${n}`, 'set:usage:chat'],
    pick: 'set:solutions:',
    sessions: n,
    need: {
      each: ['card', 'plan', 'gauge', 'sheet'],
      ...(n > 1 ? { total: ['card', 'plan', 'sheet'], alone: ['plan'] } : {}),
    },
  })),
  {
    id: 'colo',
    list: [
      'set:forTeam:true',
      'set:org:company',
      'set:route:buy_or_colo',
      ...QWEN,
      'set:concurrency:256',
      'set:nodesSpare:1',
    ],
    // Several nodes: the 8-GPU server (2 with the spare); DGX Spark takes 33.
    pick: 'set:system:supermicro',
    sessions: 256,
    // The month is energy plus colocation rent, a range (D-2): wherever it shows, its energy part
    // is named; the plan gives the rent's range too.
    need: {
      nodes: ['card', 'plan'],
      upfront: ['card', 'plan'],
      month: ['card', 'plan', 'gauge'],
      energy: ['card', 'plan', 'gauge'],
      rent: ['plan'],
    },
    energy: true,
  },
  {
    id: 'hybrid',
    list: [
      'set:forTeam:true',
      'set:org:company',
      'set:route:hybrid',
      'set:legs:own_server.restricted.50+model_api.public.50',
      'set:dataClass:health',
      'set:requirements:baa',
      'set:requirements:baa,no_training',
      'next',
      'set:task:conversation',
      'set:use:regular',
      // The public-text leg's shortlist: health data stays on the own server, so no BAA (D3).
      'set:apiModel:anthropic:claude-haiku',
      ...QWEN,
    ],
    pick: 'set:solutions:',
    need: { each: ['card', 'gauge'] },
  },
  {
    id: 'rented',
    list: ['set:fromCode:true', 'set:route:rented_gpu', 'set:hoursPerMonth:200', ...QWEN],
    pick: 'set:rental:',
    sessions: 1,
    need: { each: ['card', 'plan'], month: ['card', 'plan'] },
  },
  {
    id: 'api',
    list: ['set:fromCode:true', 'set:route:model_api', 'set:task:conversation', 'set:use:regular'],
    pick: 'set:apiModel:',
    need: { month: ['card', 'plan'] },
  },
  {
    id: 'app',
    list: ['set:route:assistant_app', 'set:needs:writing', 'set:use:regular'],
    pick: 'set:hostedPlan:',
    need: { month: ['card', 'plan'], fit: ['card', 'plan'] },
  },
];

const buildsAsked = opt('build', BUILDS.map((b) => b.id).join(',')).split(',');
const dump = process.argv.includes('--dump');

// ---------- reading the screens ----------

/* global document */
const text = (page, selector) =>
  page.evaluate(
    (s) =>
      [...document.querySelectorAll(s)]
        .filter((el) => el.getClientRects().length)
        .map((el) => el.innerText)
        .join('\n'),
    selector,
  );

// A pager's next page, while there is one (the last page's button is aria-disabled).
const NEXT = '.pg-next:not([disabled]):not([aria-disabled="true"])';

/** The control of `action`, turning the pager of its list until it shows (as ui-lib `step`). */
async function reveal(page, action) {
  const target =
    action === 'next'
      ? page.locator('.rail-link').first()
      : action.startsWith('tab:')
        ? page.locator(`${LIVE} .rg-tab`, { hasText: action.slice(4) }).first()
        : page.locator(`${LIVE} [data-action^="${action}"]`).first();
  // The next question may still be on its way in.
  await target.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
  for (let turn = 0; turn < 12 && !(await target.isVisible().catch(() => false)); turn++) {
    const all = page.locator(`${LIVE} .pg-all:not([hidden])`).first();
    const next = page.locator(`${LIVE} ${NEXT}`).first();
    // Simple mode's "Other … (n)" after a list of a step's options: the rest of them, from where
    // it says (a shortlist's "Other" asks a narrowing instead, and has no `data-from`).
    const other = page.locator(`${LIVE} .rt-nav[data-from]`).first();
    if (await next.isVisible().catch(() => false)) await next.click();
    else if (await all.isVisible().catch(() => false)) await all.click();
    else if (await other.isVisible().catch(() => false)) await other.click();
    else return null;
    await settle(page);
  }
  return (await target.isVisible().catch(() => false)) ? target : null;
}

async function click(page, action) {
  const target = await reveal(page, action);
  if (!target) return false;
  await target.click({ timeout: 10_000 });
  await settle(page);
  return true;
}

const planShown = (page) =>
  page.evaluate(() => /\byour plan\b/i.test(document.querySelector('.rail')?.innerText ?? ''));

/** The questions left after the pick: each one's suggestion (else its first option), to the plan. */
async function finish(page) {
  for (let i = 0; i < 8 && !(await planShown(page)); i++) {
    const sug = page.locator(`${LIVE} li[data-sug] [data-action^="set:"]`).first();
    const first = (await sug.isVisible().catch(() => false))
      ? sug
      : page.locator(`${LIVE} [data-action^="set:"]`).first();
    if (!(await first.isVisible().catch(() => false))) return false;
    await first.click({ timeout: 10_000 });
    await settle(page);
  }
  return planShown(page);
}

/** The option's details popover: the row focused, then I (its shortcut); null when it has none. */
async function popoverOf(page, target) {
  if ((await target.getAttribute('data-detail')) == null) return null;
  await target.focus();
  await page.keyboard.press('i');
  await page.waitForTimeout(350);
  const out = await text(page, '.rail-pop:not([hidden])');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  return out || null;
}

/**
 * Every page of the plan in the rail ("More", then each next page), and the rows it folds into
 * one "n more facts" row to keep to one page (rail.js foldRows), read in that row's popover.
 */
async function planText(page) {
  const out = [await text(page, '.rail')];
  const fold = page.locator('.rail .rs-fold-b:visible').first();
  if (await fold.isVisible().catch(() => false)) {
    await fold.click();
    await page.waitForTimeout(350);
    out.push(await text(page, '.rail-pop:not([hidden])'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  const all = page.locator('.rail .pg-all:visible').first();
  if (/more/i.test(await all.innerText({ timeout: 500 }).catch(() => ''))) {
    await all.click();
    await settle(page);
    out.push(await text(page, '.rail'));
    for (let i = 0; i < 6; i++) {
      const next = page.locator(`.rail ${NEXT}`).first();
      if (!(await next.isVisible().catch(() => false))) break;
      await next.click();
      await settle(page);
      out.push(await text(page, '.rail'));
    }
  }
  return out.join('\n');
}

/** The data sheet behind `button` (it opens as its own page), as text. */
async function sheetOf(page, button) {
  const [win] = await Promise.all([
    page
      .context()
      .waitForEvent('page', { timeout: 15_000 })
      .catch(() => null),
    button.click(),
  ]);
  if (!win) return null;
  await win.waitForLoadState('load').catch(() => {});
  await win.waitForTimeout(600);
  const out = await win.evaluate(() => document.body.innerText);
  await win.close();
  return out;
}

/**
 * Your column of the comparison, row by row ("speed: 226 tok/s"), and every delta of the other
 * columns ("delta: 65% slower"), then the view closed.
 */
async function compareOf(page, button) {
  await button.click();
  await page.waitForTimeout(1600);
  const out = await page.evaluate(() =>
    [
      ...[...document.querySelectorAll('#compare tr[data-row]')].map((tr) => {
        const you = tr.querySelector('td.cmp-you');
        return you ? `${tr.dataset.row}: ${you.innerText.replace(/\s+/g, ' ')}` : null;
      }),
      ...[...document.querySelectorAll('#compare .cmp-d')].map((d) => `delta: ${d.textContent}`),
    ]
      .filter(Boolean)
      .join('\n'),
  );
  await page.keyboard.press('Escape');
  await page.waitForTimeout(900);
  return out || null;
}

// ---------- the figures in the words ----------

const N = String.raw`(\d[\d,]*(?:\.\d+)?)`;
/** An amount after its "$", or a range of two ("4,670–$7,950"): the low end, then the high. */
const MONEY = String.raw`${N}(?:–\$${N})?`;
const num = (s) => Number(s.replace(/,/g, ''));
const places = (s) => (s.includes('.') ? s.split('.')[1].length : 0);

/** Phrases that state another build's figure or a what-if, never this build's own. */
const ASIDE = [
  /with one node down[^.;]*/gi, // the setup with a node out, a figure of its own
  /if spread over[^.;]*/gi,
  /published rates[^;)]*/gi,
  /\bmin usable[^.;]*/gi,
  /when a [\dK]+ conversation is full[^.;]*/gi,
  // A free app plan's paid tier ("paid tier: ChatGPT Go $8/month"): another plan's price.
  /paid tier:? [^$·]*\$[\d,.]+(?:\/\w+)*/gi,
];

/**
 * Each figure: its patterns (the first group is the number) over a screen's text, whitespace
 * collapsed.
 */
const FIGURES = {
  each: [
    new RegExp(`~?${N} ?tok/s (?:each|per session|per stream|per chat)\\b`, 'g'),
    new RegExp(`per session:? ~?${N}`, 'gi'),
  ],
  total: [
    new RegExp(`~?${N} ?(?:tok/s )?total\\b`, 'g'),
    new RegExp(`all sessions(?: together)?:? ~?${N}`, 'gi'),
  ],
  alone: [new RegExp(`one chat alone:? ~?${N}`, 'gi')],
  used: [new RegExp(`${N} ?of ${N} ?GB`, 'g')],
  spill: [
    new RegExp(`${N} ?GB (?:spills to|in) (?:system )?RAM`, 'gi'),
    new RegExp(`part in RAM \\(${N} ?GB\\)`, 'gi'),
  ],
  nodes: [
    new RegExp(`for ${N} nodes?\\b`, 'g'),
    new RegExp(`the ${N}-node setup`, 'g'),
    new RegExp(`nodes:? ${N}\\b`, 'gi'),
  ],
  upfront: [new RegExp(`\\$${N} up front`, 'g')],
  // A month with colocation rent names its parts, the same words on every screen (D-2): its
  // energy, an upper bound (D6: "energy up to $2,000 + colocation rent"), and, where it says it,
  // the rent's range.
  energy: [new RegExp(`\\benergy up to \\$${N} \\+ colocation rent`, 'gi')],
  rent: [new RegExp(`colocation rent \\$${MONEY}`, 'gi')],
};
/** Your compare column, row by row: only the rows that state this build's own figures. */
const COMPARE_FIGURES = {
  each: [new RegExp(`^speed: ${N} ?tok/s`, 'gm')],
  total: [new RegExp(`^total: ${N} ?tok/s`, 'gm')],
  used: [new RegExp(`^memory: ${N} ?of ${N} ?GB`, 'gm')],
  price: [new RegExp(`^price: \\$${N}`, 'gm')],
  month: [new RegExp(`^(?:cost|month)[^:]*: \\$${MONEY}\\+?/month`, 'gm')],
  energy: FIGURES.energy,
  rent: FIGURES.rent,
};
/** The figures that may be a range ("$4,670–$7,950"): the high end is read with the low. */
const RANGED = new Set(['month', 'rent']);
// A speed range ("~167–230 tok/s"): a machine's row while its engine or RAM is still open.
const RANGE = new RegExp(`~?${N} ?[–-] ?${N} ?tok/s`, 'g');

/**
 * A figure matched: its number (group 1) and, for a range, its high end (group 2, `hi`), rounded
 * as the coarser of the two.
 */
const figOf = (m, ranged = false) =>
  ranged && m[2] != null
    ? { v: num(m[1]), hi: num(m[2]), p: Math.min(places(m[1]), places(m[2])), s: m[0] }
    : { v: num(m[1]), p: places(m[1]), s: m[0] };

/**
 * The month on a card ("$66/month", "$1,254.05+/month energy", "$4,670–$7,950+/month: energy
 * …"), the gauge's cost line (its phone line says "/mo"), a data sheet's cost, or a plan's cost
 * row. A month with colocation rent is a range. A phone's gauge line gives one short figure
 * ("$444K + $4.7K+/mo", r9 V-10), a range as a short range ("$73.1K + $1.0–1.7K/mo", r10 D-1):
 * `low`, at its own rounding, without the energy part.
 */
function monthOf(where, t) {
  if (where === 'gauge') {
    const short = /\$(\d+(?:\.\d+)?)(?:–(\d+(?:\.\d+)?))?([KM])\+?\/mo\b/.exec(t);
    if (short) {
      const scale = short[3] === 'K' ? 3 : 6;
      const p = Math.min(places(short[1]), places(short[2] ?? short[1])) - scale;
      return [
        {
          v: Number(short[1]) * 10 ** scale,
          ...(short[2] != null ? { hi: Number(short[2]) * 10 ** scale } : {}),
          p,
          s: short[0],
          low: true,
        },
      ];
    }
  }
  const re =
    where === 'card'
      ? new RegExp(`\\$${MONEY}\\+?/month`)
      : where === 'gauge'
        ? new RegExp(`\\$${MONEY}\\+?/mo(?:nth)?\\b`)
        : where === 'sheet'
          ? new RegExp(`\\bCost at (?:this|your) use:? \\$${MONEY}\\+?/month`, 'i')
          : null;
  if (re) {
    const m = re.exec(t);
    return m ? [figOf(m, true)] : [];
  }
  if (where === 'plan') {
    // The month after anything paid up front ("COST $229,000 up front for 33 nodes + about $1,250
    // a month for energy"): one headline names both (D-1).
    const m = new RegExp(
      `\\b(?:COST|ENERGY|KNOWN SO FAR|TOGETHER|Cost|Energy|Known so far|Together)\\b:? (?:[^+\\n]*? up front[^+\\n]*?\\+ )?(?:about |up to )?\\$${MONEY}\\+? (?:a|per) month`,
    ).exec(t);
    if (m) return [figOf(m, true)];
    // A free plan (D-2 can lead with one): its cost row (FREE_ROW), the card "$0/month".
    const free = FREE_ROW.exec(t);
    return free ? [{ v: 0, p: 0, s: free[0] }] : [];
  }
  return [];
}

/** The hardware price: the card's, the plan's PRICE row, a popover's Price. */
function priceOf(where, t) {
  const re =
    where === 'plan'
      ? new RegExp(`\\bPRICE (?:graphics cards?: )?\\$${N}`)
      : where === 'popover'
        ? new RegExp(`\\bPrice:? \\$${N}`, 'i')
        : where === 'card'
          ? // Not a month, a total over years, the price up front, nor a month's parts.
            new RegExp(
              `(?<!(?:energy about|energy up to|colocation rent) )\\$${N}(?![\\d,.]*(?:–\\$[\\d,.]+)?\\+?(?:/(?:month|mo|h)| up front| over))`,
            )
          : null;
  const m = re?.exec(t);
  return m ? [{ v: num(m[1]), p: places(m[1]), s: m[0] }] : [];
}

/**
 * An app plan's fit to the use, as its verdict: the card's short words ("20 messages a day: limits
 * not published") and the plan's full ones ("(regular use): fit unknown: ...") agree.
 */
function fitOf(t) {
  const m =
    /\b(?:(?:light|regular|heavy) use\)?|[\d,]+ messages? a day): ([a-z][^·;|\n]*?)(?= ·|;|\n|$)/i.exec(
      t,
    );
  if (!m) return [];
  const w = m[1].toLowerCase();
  const v = /fit unknown|limits not published/.test(w)
    ? 'unknown'
    : /likely past/.test(w) || /free tier whose limits/.test(w)
      ? 'likely past'
      : /\bpast its/.test(w)
        ? 'past its cap'
        : /within its/.test(w)
          ? 'within its cap'
          : /^covered\b/.test(w)
            ? 'covered'
            : w;
  return [{ v, s: m[0] }];
}

function figuresIn(screen, raw) {
  // The gauge read early (before the version and the engine are picked) reads as the gauge.
  const where = screen === 'gauge-early' ? 'gauge' : screen;
  let t = raw.replace(/[ \t\u00a0]+/g, ' ').replace(/\n+/g, where === 'compare' ? '\n' : ' ');
  for (const re of ASIDE) t = t.replace(re, '');
  const out = {};
  for (const [key, list] of Object.entries(where === 'compare' ? COMPARE_FIGURES : FIGURES)) {
    const found = [];
    for (const re of list)
      for (const m of t.matchAll(re)) {
        // "X of Y GB": the figure is what is in use; its capacity is checked as `cap`.
        found.push(figOf(m, RANGED.has(key)));
        if (key === 'used') (out.cap ??= []).push({ v: num(m[2]), p: places(m[2]), s: m[0] });
      }
    if (found.length) out[key] = found;
  }
  const ranges = [...t.matchAll(RANGE)].map((m) => ({
    lo: num(m[1]),
    hi: num(m[2]),
    p: Math.min(places(m[1]), places(m[2])),
    s: m[0],
  }));
  if (ranges.length) out.range = ranges;
  // A phone's speed line starts with the build's figure ("69.9 tok/s est."), its unit words left
  // to the plan; a range there is read as one above.
  const line =
    where === 'gauge' && !out.each && !ranges.length && new RegExp(`^\\s*${N} ?tok/s`).exec(t);
  if (line) out.each = [{ v: num(line[1]), p: places(line[1]), s: line[0] }];
  if (where === 'compare') return out;
  const month = monthOf(where, t);
  if (month.length) out.month = month;
  const price = priceOf(where, t);
  if (price.length) out.price = price;
  const fit = fitOf(t);
  if (fit.length) out.fit = fit;
  return out;
}

/**
 * Two shown figures agree when they are equal at the coarser of their two roundings. A range
 * ("$4,670–$7,950") agrees only with a range, end by end; a `low` figure (a phone's short line)
 * with its low end.
 */
function agree(a, b) {
  if (typeof a.v === 'string' || typeof b.v === 'string') return a.v === b.v;
  const low = a.low || b.low;
  if (!low && (a.hi == null) !== (b.hi == null)) return false;
  const unit = 10 ** -Math.min(a.p, b.p);
  const near = (x, y) =>
    Math.abs(x - y) <= unit / 2 + 1e-9 + Math.max(Math.abs(x), Math.abs(y)) * 0.005;
  return near(a.v, b.v) && (a.hi == null || b.hi == null || near(a.hi, b.hi));
}

/** The checks of one build: every figure agrees across screens; the screens that must show it do. */
function check(build, shown) {
  const failures = [];
  const where = Object.keys(shown);
  const figs = Object.fromEntries(where.map((w) => [w, figuresIn(w, shown[w] ?? '')]));
  const keys = new Set(where.flatMap((w) => Object.keys(figs[w])));
  for (const key of keys) {
    if (key === 'range') continue;
    const all = where.flatMap((w) => (figs[w][key] ?? []).map((f) => ({ ...f, w })));
    // Within a screen and across screens: one value for the figure.
    const first = all[0];
    const odd = all.filter((f) => !agree(f, first));
    if (odd.length)
      failures.push(`${key}: ${[first, ...odd].map((f) => `${f.w} "${f.s}"`).join(' ≠ ')}`);
  }
  // A range (a machine's row while its engine or RAM is open) holds the speed the build has.
  const eachAll = where.flatMap((w) => (figs[w].each ?? []).map((f) => ({ ...f, w })));
  for (const w of where)
    for (const r of figs[w].range ?? []) {
      const half = 10 ** -r.p / 2;
      const out = eachAll.filter((f) => f.v < r.lo - half - 1e-9 || f.v > r.hi + half + 1e-9);
      if (out.length)
        failures.push(
          `each: ${w} "${r.s}" does not hold ${out.map((f) => `${f.w} "${f.s}"`).join(', ')}`,
        );
    }
  // A phone's gauge line is one short figure or range (monthOf `low`): its energy part is the
  // plan's.
  const short = (w) => figs[w]?.month?.some((f) => f.low);
  for (const [key, screens] of Object.entries(build.need ?? {}))
    for (const w of screens)
      if (key === 'energy' && short(w)) continue;
      else if (w in shown && shown[w] != null && !figs[w][key]?.length)
        failures.push(`${key}: not shown on ${w}`);
      else if (!(w in shown) || shown[w] == null) failures.push(`${w}: not reached`);
  // The total is the speed per session times the sessions.
  const each = where.map((w) => figs[w].each?.[0]).find(Boolean);
  const total = where.map((w) => figs[w].total?.[0]).find(Boolean);
  if (build.sessions > 1 && each && total) {
    const slack = build.sessions * (10 ** -each.p / 2) + 10 ** -total.p / 2;
    if (Math.abs(each.v * build.sessions - total.v) > slack + total.v * 0.01)
      failures.push(
        `total ≠ each × ${build.sessions}: "${total.s}" (${total.w}) vs "${each.s}" (${each.w})`,
      );
  }
  // A month with colocation rent is a range, energy plus the rent (D-2): every screen that shows
  // it names its energy part, never calls it energy alone, and its parts add up to it (each part
  // rounded on its own: within 1%; without the rent's range shown, the energy is below it).
  const ranged = where.filter((w) => !short(w) && figs[w].month?.some((f) => f.hi != null));
  const rentAt = where.find((w) => figs[w].rent?.some((f) => f.hi != null));
  const rent = rentAt && figs[rentAt].rent.find((f) => f.hi != null);
  for (const w of ranged) {
    const m = figs[w].month.find((f) => f.hi != null);
    const e = figs[w].energy?.[0];
    if (/a month for energy|\/mo(?:nth)? energy\b/.test(shown[w].replace(/\s+/g, ' ')))
      failures.push(`${w}: the month with colocation rent "${m.s}" is called energy alone`);
    if (!e) failures.push(`${w}: the month "${m.s}" does not name its energy part`);
    else if (
      rent
        ? Math.abs(e.v + rent.v - m.v) > m.v * 0.01 || Math.abs(e.v + rent.hi - m.hi) > m.hi * 0.01
        : e.v >= m.v
    )
      failures.push(
        `month ≠ energy + rent: ${w} "${m.s}", "${e.s}"${rent ? `, ${rentAt} "${rent.s}"` : ''}`,
      );
  }
  // Else a server's month is its energy: said so wherever it is shown, never as the cost on its own.
  if (build.energy && !ranged.length) {
    const plan = (shown.plan ?? '').replace(/\s+/g, ' ');
    if (/\bCOST\b/i.test(plan) && !/a month for energy/.test(plan))
      failures.push('plan: the energy-only month is labelled Cost');
    if (shown.card && !/\/month energy/.test(shown.card.replace(/\s+/g, ' ')))
      failures.push(
        `card: the month is not labelled energy ("${shown.card.replace(/\s+/g, ' ')}")`,
      );
  }
  // A plan that publishes no numeric limits never "fits" and never has "no limit flagged".
  for (const w of where) {
    const t = (shown[w] ?? '').replace(/\s+/g, ' ');
    if (
      /no numbers published|numeric caps: not published/.test(t) &&
      /: fits\b|no limit flagged/.test(t)
    )
      failures.push(`${w}: a plan without published limits is said to fit`);
  }
  // The comparison's deltas say the direction in words, never with a sign as well.
  for (const m of (shown.compare ?? '').matchAll(/^delta: ([−+-].*)$/gm))
    failures.push(`compare: signed delta "${m[1]}"`);
  return { failures, figs };
}

// ---------- the walk ----------

/** One step of a build's list: `finish`, `advanced` (the switch), else a click (`click`). */
async function listStep(page, action) {
  if (action === 'finish') return finish(page);
  if (action !== 'advanced') return click(page, action);
  const sw = page.locator('#advanced');
  if (!(await sw.isVisible().catch(() => false))) return false;
  await sw.click({ timeout: 10_000 });
  await settle(page);
  return (await sw.getAttribute('aria-checked')) === 'true';
}

async function walkBuild(browser, profile, theme, build) {
  const { context, page, errors } = await openPage(browser, profile, theme);
  const shown = {};
  // A step that never showed: the rail as it stood, for --dump.
  const stuck = async (failure) => ({
    failures: [failure],
    shown: { rail: await text(page, '.rail') },
  });
  try {
    for (const action of build.list)
      if (!(await listStep(page, action))) return stuck(`step ${action} not found`);
    const option = await reveal(page, build.pick);
    if (!option) return stuck(`option ${build.pick} not on the list`);
    // The option's card (its list row) and, from there, its sheet and comparison.
    const card = option.locator('xpath=ancestor-or-self::li[1]');
    shown.card = (await card.innerText().catch(() => null)) ?? (await option.innerText());
    shown.popover = await popoverOf(page, option);
    // A model added beside another: its row's sheet is the model alone, the plan's the mix.
    const cardSheet = card.locator('[data-export]').first();
    if (!build.planSheet && (await cardSheet.isVisible().catch(() => false)))
      shown.sheet = await sheetOf(page, cardSheet);
    await option.click({ timeout: 10_000 });
    await settle(page);
    for (const action of build.then ?? [])
      if (!(await click(page, action))) return stuck(`step ${action} not found`);
    // The speedometer; on a phone, its line in the figure card (gauges.css). Its box may be
    // `display: contents`: the parts that show are read.
    const gauge = () =>
      page.evaluate(() => {
        const el = document.querySelector('#speedo');
        if (!el || el.hidden) return null;
        const parts = [...el.children].filter((ch) => ch.getClientRects().length);
        return parts.length ? parts.map((ch) => ch.innerText).join('\n') : null;
      });
    if (build.early) shown['gauge-early'] = await gauge();
    if (!(await finish(page))) return stuck('the plan never showed');
    shown.gauge = await gauge();
    // The plan's own sheet and comparison (before its pages turn, while they show).
    const sheet = page.locator('.rail [data-export]:visible').first();
    if (!shown.sheet && (await sheet.isVisible().catch(() => false)))
      shown.sheet = await sheetOf(page, sheet);
    const cmp = page
      .locator('.rail [data-action^="compare:"]:visible, .rail [data-action^="cmpc:"]:visible')
      .first();
    if (await cmp.isVisible().catch(() => false)) shown.compare = await compareOf(page, cmp);
    shown.plan = await planText(page);
    if (errors.length) return { failures: [`page errors: ${errors.join(' | ')}`], shown };
    return { ...check(build, shown), shown };
  } finally {
    await context.close();
  }
}

const server = await ensureServer();
const browser = await launch();
const failures = [];
let n = 0;
try {
  for (const profile of profilesAsked())
    for (const theme of themesAsked())
      for (const build of BUILDS.filter((b) => buildsAsked.includes(b.id))) {
        const r = await walkBuild(browser, profile, theme, build).catch((e) => ({
          failures: [`stopped: ${String(e.message).split('\n')[0]}`],
        }));
        n++;
        for (const f of r.failures) failures.push(`${profile} ${theme} ${build.id}: ${f}`);
        if (dump) {
          console.log(`\n=== ${profile} ${theme} ${build.id}`);
          for (const [w, t] of Object.entries(r.shown ?? {}))
            console.log(
              `--- ${w}\n${t == null ? '(none)' : t.replace(/\n{2,}/g, '\n').slice(0, 4000)}`,
            );
          console.log(`--- figures ${JSON.stringify(r.figs ?? {})}`);
        }
      }
} finally {
  await browser.close();
  server?.kill();
}
report(
  failures,
  `consistency: ${n} builds, every figure agrees across card, popover, plan, gauge, sheet and compare`,
);
