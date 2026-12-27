#!/usr/bin/env node
// Browser check of shared build links (More → Share, #b=…) in headless Chrome. A link opens on its
// build whether the late data (app/late-data.js) is in before it, comes later, fails or never
// comes; what the visitor does meanwhile applies to that build and stays; only a link that holds
// nothing is called damaged; and a visit without a link gets its first question before the late
// data is in. app/share.check.mjs checks the same of the engine, answer by answer.
//
//   npm run check:share-browser
//
// Needs Chrome and playwright-core, and starts app/server.mjs, as scripts/ui-lib.mjs says.
/* global window */
import assert from 'node:assert/strict';
import { applyTurn, context, initialState, parseAction, shareOf } from '../app/engine.js';
import { URL_, ensureServer, launch } from './ui-lib.mjs';

const OPTION = '#rail .rg:not(.leaving) .rt[data-action^="set:"]';
const PLAN = '#rail .rg[data-slot="complete"]:not([hidden])';

/** A build from its answers; `firstOffer` takes the first offer listed at that point. */
const firstOffer = (state) => context(state).shortlist[0].action;
const build = (...actions) =>
  actions.reduce(
    (s, a) => applyTurn(s, parseAction(s, typeof a === 'function' ? a(s) : a)).state,
    initialState(),
  );
const BUILDS = {
  'an app plan': build('set:route:assistant_app', 'set:needs:writing', 'set:use:light', firstOffer),
  'a model API': build(
    'set:route:model_api',
    'set:task:conversation',
    'set:use:regular',
    firstOffer,
  ),
  'help me choose': build(
    'set:advice:true',
    'set:needs:writing',
    'set:device:phone',
    'set:use:light',
    firstOffer,
  ),
  'your own computer': build(
    'set:route:own_device',
    'set:model:q36',
    'set:hw:desktop5090',
    'set:ram:64',
  ),
};
// A complete colocation build whose monthly electricity and colocation prices come from late data.
const COLO = [
  'set:forTeam:true',
  'set:org:company',
  'set:route:buy_or_colo',
  'set:model:q36',
  'set:concurrency:256',
  'set:nodesSpare:1',
  firstOffer,
];
const COLO_BUILD = build(...COLO);
// Builds with an answer the page cannot read before the late data is in: a state, a team's plan.
const LATE_BUILDS = {
  'only a state': build('set:state:TX'),
  'servers in a state': build(...COLO, 'set:state:TX'),
  'a plan for a team': build(
    'set:forTeam:true',
    'set:org:company',
    'set:route:assistant_app',
    'set:seats:10',
    firstOffer,
  ),
};
// As the page writes and reads them (app.js shareView, readLink).
const rawLink = (payload) => `#b=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
const linkOf = (state) => rawLink({ v: 1, ...shareOf(state) });
const inLink = (url) => JSON.parse(Buffer.from(url.split('#b=')[1], 'base64url').toString());
const BAD_LINKS = [
  '#b=not-valid-base64!!!',
  '#b=YWJj',
  '#b=e30',
  rawLink({ v: 2, values: { route: 'assistant_app' } }),
  rawLink({ v: 0, values: { route: 'assistant_app' } }),
  rawLink({ v: 1, values: { route: 'not-a-route' } }),
  rawLink({ v: 1, values: { needs: 'not-a-need' } }),
];
const DAMAGED_ERROR = 'That build link is damaged: starting with an empty build.';
const LATE_ERROR = /did not load.*unknown/i;

/**
 * A new visitor's page at `hash`, returned as soon as it is there, so that what follows can come
 * before the build is open. `late`: the late data (`data/late-*`) comes after so many ms, fails
 * ('fail': 503) or stays under way (Infinity); `lateComes` lets it through.
 */
async function visit(browser, hash, late) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, body: '{}' }));
  const underWay = [];
  const answer = (r) => {
    if (late === Infinity) underWay.push(r);
    else if (late === 'fail') r.fulfill({ status: 503, body: '' }).catch(() => {});
    else setTimeout(() => r.continue().catch(() => {}), late);
  };
  const setLate = (next) => {
    late = next;
    underWay.splice(0).forEach(answer);
  };
  await page.route('**/data/late-*', answer);
  const lateRequested = page.waitForRequest('**/data/late-*').catch(() => {});
  await page.goto(URL_ + hash, { waitUntil: 'commit' });
  const position = () => page.locator('#history-pos').textContent();
  // More → Share opens and closes its panel; the build of the link in it.
  const pressShare = () =>
    page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'share' } })),
    );
  const inShare = async () =>
    inLink(await page.locator('.lab-url').inputValue({ timeout: 15_000 }));
  return {
    context,
    page,
    errors,
    lateRequested,
    setLate,
    lateIn: () => page.evaluate(() => globalThis.__vbLate.isIn()),
    lateComes: () => {
      setLate(0);
      return page.waitForFunction(() => globalThis.__vbLate.isIn(), null, { timeout: 10_000 });
    },
    shows: (selector, timeout = 15_000) =>
      page
        .locator(selector)
        .first()
        .waitFor({ timeout })
        .then(
          () => true,
          () => false,
        ),
    text: (selector) => page.locator(selector).textContent(),
    hash: () => page.evaluate(() => window.location.hash),
    type: async (words) => {
      await page.fill('#type-input', words);
      await page.press('#type-input', 'Enter');
    },
    /** Does something that must add a step to the history. */
    step: async (act) => {
      const was = await position();
      await act();
      await page.waitForFunction(
        (before) => window.document.getElementById('history-pos').textContent !== before,
        was,
        { timeout: 5000 },
      );
    },
    pressShare,
    inShare,
    /** What the page shares now. */
    shared: async () => {
      await pressShare();
      const build = await inShare();
      await pressShare();
      return build;
    },
  };
}

const server = await ensureServer();
const browser = await launch();
let failed = 0;
/** `fn` with the page of a new visitor at `hash` (visit), which must run without an error. */
const check = async (name, hash, late, fn) => {
  const v = await visit(browser, hash, late);
  try {
    await fn(v);
    assert.deepEqual(v.errors, [], 'no error on the page');
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    const lines = [...error.message.split('\n').slice(0, 6), ...v.errors];
    console.log(`FAIL ${name}\n     ${lines.join('\n     ')}`);
  }
  await v.context.close();
};
const OPENED = 'text=/Opened a shared build/';
try {
  for (const [name, state] of Object.entries(BUILDS))
    await check(`a shared link opens: ${name}`, linkOf(state), 1000, async (v) => {
      assert.ok(await v.shows(OPENED), 'the page says it opened the build');
      // What the page shares now is what the link held.
      assert.deepEqual(await v.shared(), inLink(linkOf(state)));
    });
  await check(
    'Start over before the build is open starts over from it',
    linkOf(BUILDS['an app plan']),
    Infinity,
    async (v) => {
      await v.lateRequested;
      assert.equal(await v.lateIn(), false, 'late data held');
      assert.match(await v.hash(), /^#b=/, 'hash kept while waiting');
      assert.equal(await v.page.locator(PLAN).count(), 0, 'plan is not open yet');
      assert.equal(await v.page.locator(OPTION).count(), 0, 'first question is not open yet');
      await v.page.click('#reset');
      assert.equal(await v.lateIn(), false, 'late data still held after clicking Start over');
      await v.lateComes();
      assert.ok(await v.shows(OPTION), 'the first question');
      await v.page.click('#undo');
      assert.ok(await v.shows(PLAN), 'its plan');
    },
  );
  await check(
    'Start over while waiting still cancels cleanly when late data fails',
    linkOf(BUILDS['an app plan']),
    Infinity,
    async (v) => {
      await v.lateRequested;
      await v.page.click('#reset');
      v.setLate('fail');
      assert.ok(await v.shows(OPTION), 'the first question');
      assert.equal(await v.text('#error'), '', 'error cleared after Start over');
    },
  );
  await check(
    'Advanced and Share pressed before the build is open are for it, and no other question shows',
    linkOf(BUILDS['your own computer']),
    Infinity,
    async (v) => {
      await v.lateRequested;
      await v.page.click('#advanced');
      await v.pressShare();
      assert.equal(await v.page.locator(OPTION).count(), 0, 'no question before the build');
      v.setLate('fail');
      assert.deepEqual(await v.inShare(), inLink(linkOf(BUILDS['your own computer'])));
      assert.equal(await v.page.getAttribute('#advanced', 'aria-checked'), 'true');
    },
  );
  await check(
    'an answer typed before the build is open applies to it',
    linkOf(build('set:route:assistant_app', 'set:needs:writing')),
    Infinity,
    async (v) => {
      await v.lateRequested;
      await v.type('light use');
      await v.step(v.lateComes);
      const { route, needs, messagesPerDay } = (await v.shared()).values;
      assert.deepEqual([route, needs, messagesPerDay], ['assistant_app', 'writing', 5]);
    },
  );
  for (const [bad, late] of [
    ...BAD_LINKS.map((bad) => [bad, Infinity]),
    [BAD_LINKS[3], 'fail'],
    [BAD_LINKS[5], 'fail'],
  ])
    await check(
      `a damaged link is said so at once, late data ${late}: ${bad}`,
      bad,
      late,
      async (v) => {
        assert.ok(await v.shows(OPTION, 3000), 'first question opens at once');
        assert.equal(await v.text('#error'), DAMAGED_ERROR);
        assert.equal(await v.hash(), '', 'damaged hash cleared');
        assert.equal(await v.lateIn(), false);
        await v.lateComes();
        assert.equal(await v.text('#error'), DAMAGED_ERROR, 'and stays once late data arrives');
      },
    );
  await check(
    'a shared link falls back with unknown prices and an error when late data fails',
    linkOf(COLO_BUILD),
    'fail',
    async (v) => {
      assert.ok(await v.shows(PLAN, 3000), 'plan opens without hanging');
      assert.match(await v.text('#error'), LATE_ERROR, 'clear error notice shown');
      assert.match(await v.text(PLAN), /Electricity.*unknown/i, 'missing price shown as unknown');
      assert.equal(await v.lateIn(), false);
      assert.deepEqual(await v.shared(), inLink(linkOf(COLO_BUILD)));
      await v.lateComes();
      assert.equal(await v.text('#error'), '', 'error cleared once late data in');
      assert.ok(await v.shows(`${PLAN} >> text=/colocation rent/i`, 5000), 'prices fill in');
    },
  );
  for (const [name, state] of Object.entries(LATE_BUILDS))
    for (const late of ['fail', Infinity])
      await check(
        `a link the late data is needed to read opens without it, whole again once it is in (${name}, ${late})`,
        linkOf(state),
        late,
        async (v) => {
          const step = state.values.state ? 'state' : 'hostedPlan';
          const chip = v.page.locator(`#rail .st[data-slot="${step}"]`);
          assert.ok(await v.shows(OPENED), 'not called damaged');
          assert.match(await v.text('#error'), LATE_ERROR);
          assert.equal(await chip.count(), 0, 'the answer it cannot read is not shown as given');
          assert.deepEqual(await v.shared(), inLink(linkOf(state)), 'shared on, it is all there');
          assert.match(await v.hash(), /^#b=/, 'a reload opens it again');
          await v.lateComes();
          await chip.waitFor({ state: 'attached', timeout: 5000 });
          assert.equal(await v.text('#error'), '');
          assert.equal(await v.hash(), '');
          assert.deepEqual(await v.shared(), inLink(linkOf(state)));
        },
      );
  const NO_STATE = rawLink({ v: 1, values: { state: 'ZZ' } });
  await check(
    'a link with a state that does not exist is said to be damaged once the late data is in',
    NO_STATE,
    'fail',
    async (v) => {
      assert.ok(await v.shows(OPENED), 'the page cannot tell yet');
      await v.lateComes();
      assert.equal(await v.text('#error'), DAMAGED_ERROR);
      await v.page.locator(OPENED).waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(await v.hash(), '');
    },
  );
  await check(
    'an answer given to a link with a state that does not exist stays when it is said',
    NO_STATE,
    'fail',
    async (v) => {
      assert.ok(await v.shows(OPENED));
      await v.step(() => v.page.locator(OPTION).first().click());
      const own = (await v.shared()).values;
      delete own.state;
      await v.lateComes();
      assert.match(await v.text('#error'), /link is damaged/);
      assert.equal(await v.hash(), '');
      assert.deepEqual((await v.shared()).values, own);
    },
  );
  await check(
    'option clicks, typing and Start over keep working in shared fallback while offline',
    linkOf(build('set:route:assistant_app')),
    'fail',
    async (v) => {
      assert.ok(await v.shows(OPTION, 3000), 'shared build question opens in fallback');
      assert.match(await v.text('#error'), LATE_ERROR);
      assert.equal(await v.page.locator('#undo').isDisabled(), true, 'starts at frame 0');
      const pick = () => v.page.locator(OPTION).first().click();
      await v.step(pick);
      assert.match(await v.text('#error'), LATE_ERROR, 'warning stays after offline edit');
      await v.step(() => v.type('light use'));
      await v.page.click('#reset');
      assert.ok(await v.shows(OPTION, 3000), 'first question after Start over');
      assert.equal(await v.text('#error'), '', 'error cleared on empty build');
      assert.equal(await v.hash(), '', 'a reload does not bring the link back');
      await v.step(pick);
      assert.match(await v.text('#error'), LATE_ERROR, 'warning back with an offline answer');
      assert.equal(await v.lateIn(), false);
    },
  );
  await check(
    'a shared link times out and falls back instead of hanging when late data never arrives',
    linkOf(BUILDS['a model API']),
    Infinity,
    async (v) => {
      assert.ok(await v.shows(PLAN, 10_000), 'plan opens after bounded wait');
      assert.match(await v.text('#error'), LATE_ERROR, 'clear error notice shown');
      await v.page.click('#reset');
      assert.ok(await v.shows(OPTION, 3000), 'first question opens after Start over');
      await v.step(() => v.page.locator(OPTION).first().click());
      assert.equal(await v.lateIn(), false);
    },
  );
  await check(
    'late data arriving after an offline edit in fallback clears the error and refreshes the edited build',
    linkOf(LATE_BUILDS['servers in a state']),
    'fail',
    async (v) => {
      assert.ok(await v.shows(PLAN, 5000), 'plan opens in fallback');
      // Edit a step while still offline via the step bar (focus -> set).
      await v.page.locator('[data-action="focus:nodesSpare"]').first().click();
      assert.ok(await v.shows(OPTION, 3000), 'reopened spare-nodes step offline');
      await v.page.locator('.rt[data-action="set:nodesSpare:0"]').click();
      assert.ok(await v.shows(PLAN, 3000), 'edited plan renders offline');
      assert.match(await v.text('#error'), LATE_ERROR);
      await v.lateComes();
      assert.equal(await v.text('#error'), '', 'error cleared on recovery');
      assert.ok(
        await v.shows(`${PLAN} >> text=/colocation rent/i`, 5000),
        'late-data prices fill in on edited build',
      );
      const { nodesSpare, state } = (await v.shared()).values;
      assert.deepEqual([nodesSpare, state], [0, 'TX'], 'the edit and the link’s state');
    },
  );
  await check(
    'a visit without a link gets its first question at once, and its turns wait for the late data',
    '',
    Infinity,
    async (v) => {
      assert.ok(await v.shows(OPTION), 'the first question');
      await v.lateRequested;
      // Past the 4 s a shared link waits (app.js SHARED_WAIT_MS), the late data still under way.
      await v.page.waitForTimeout(4500);
      assert.equal(await v.lateIn(), false);
      await v.page.locator(OPTION).first().click();
      await v.page.waitForTimeout(300);
      assert.equal(await v.page.locator('#undo').isDisabled(), true, 'turn waited for late data');
      await v.step(v.lateComes);
    },
  );
} finally {
  await browser.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
