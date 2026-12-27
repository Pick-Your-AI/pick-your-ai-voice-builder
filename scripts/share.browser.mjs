#!/usr/bin/env node
// Browser check of shared build links (More → Share, #b=…) in headless Chrome: a link opens on its
// build, with no error on the page; what the visitor did before that applies to the build; a
// damaged link fails at once without waiting for late data; offline or stalled late data falls back
// instead of hanging; and a visit without a link still gets its first question before the late data
// (app/late-data.js) is in. The Node checks (app/share.check.mjs) import the data itself, so in
// them it is never missing.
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
const COLO_BUILD = build(
  'set:forTeam:true',
  'set:org:company',
  'set:route:buy_or_colo',
  'set:model:q36',
  'set:concurrency:256',
  'set:nodesSpare:1',
  firstOffer,
);
// As the page writes and reads them (app.js shareView, openShared).
const rawLink = (payload) => `#b=${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
const linkOf = (state) => rawLink({ v: 1, ...shareOf(state) });
const inLink = (url) => JSON.parse(Buffer.from(url.split('#b=')[1], 'base64url').toString());
const PARTIAL_BUILD = build('set:route:assistant_app');
const DAMAGED_ERROR = 'That build link is damaged: starting with an empty build.';

/**
 * A new visitor's page at `hash`, navigating with `waitUntil: 'commit'` so callers can interact
 * before top-level `await openShared()` finishes. `late` controls `data/late-*`:
 * - number (default 1000): delay in ms, or Infinity to hold indefinitely;
 * - 'fail': respond 503 on every request;
 * - 'fail-once': respond 503 on the first request, then continue retries;
 * - 'gate': hold the first request until `releaseLate()` or `failLate()` is called
 *   (`lateRequested` resolves as soon as the browser requests it).
 */
async function visit(browser, hash, late = 1000) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, body: '{}' }));
  let resolveRequested;
  let resolveGate;
  let lateRequests = 0;
  let failAfterGate = false;
  const lateRequested = new Promise((r) => {
    resolveRequested = r;
  });
  const gate = new Promise((r) => {
    resolveGate = r;
  });
  const releaseLate = () => resolveGate('continue');
  const failLate = () => {
    failAfterGate = true;
    resolveGate('fail');
  };
  await page.route('**/data/late-*', async (r) => {
    lateRequests += 1;
    resolveRequested();
    if (late === 'fail' || failAfterGate) return r.fulfill({ status: 503, body: '' });
    if (late === 'fail-once')
      return lateRequests === 1 ? r.fulfill({ status: 503, body: '' }) : r.continue();
    if (late === 'gate') {
      const action = await gate;
      if (action === 'fail') return r.fulfill({ status: 503, body: '' });
      return r.continue().catch(() => {});
    }
    if (late !== Infinity) setTimeout(() => r.continue().catch(() => {}), late);
  });
  await page.goto(URL_ + hash, { waitUntil: 'commit' });
  const shows = (locator, timeout = 15_000) =>
    locator
      .first()
      .waitFor({ timeout })
      .then(
        () => true,
        () => false,
      );
  return {
    context,
    page,
    errors,
    shows,
    lateRequested,
    releaseLate,
    failLate,
    lateRequests: () => lateRequests,
  };
}

const server = await ensureServer();
const browser = await launch();
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message.split('\n').slice(0, 6).join('\n     ')}`);
  }
};
try {
  for (const [name, state] of Object.entries(BUILDS))
    await check(`a shared link opens: ${name}`, async () => {
      const { context, page, errors, shows } = await visit(browser, linkOf(state));
      const opened = await shows(page.getByText('Opened a shared build.'));
      assert.deepEqual(errors, [], 'no error on the page');
      assert.ok(opened, 'the page says it opened the build');
      // What the page shares now is what the link held.
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'share' } })),
      );
      const url = await page.locator('.lab-url').inputValue({ timeout: 15_000 });
      assert.deepEqual(inLink(url), inLink(linkOf(state)));
      await context.close();
    });
  await check('Start over before the build is open starts over from it', async () => {
    const { context, page, errors, shows, lateRequested, releaseLate } = await visit(
      browser,
      linkOf(BUILDS['an app plan']),
      'gate',
    );
    // Wait until openShared() is actively blocked on the late-data fetch.
    await lateRequested;
    assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false, 'late data held');
    assert.ok(
      await page.evaluate(() => window.location.hash.startsWith('#b=')),
      'hash kept while waiting',
    );
    assert.equal(await page.locator(PLAN).count(), 0, 'plan is not open yet');
    assert.equal(await page.locator(OPTION).count(), 0, 'first question is not open yet');
    // Click Start over while the late-data response is still gated.
    await page.click('#reset');
    assert.equal(
      await page.evaluate(() => globalThis.__vbLate.isIn()),
      false,
      'late data still held after clicking Start over',
    );
    releaseLate();
    assert.ok(await shows(page.locator(OPTION)), 'the first question');
    await page.click('#undo');
    assert.ok(await shows(page.locator(PLAN)), 'its plan');
    assert.deepEqual(errors, []);
    await context.close();
  });
  await check('Start over while waiting still cancels cleanly when late data fails', async () => {
    const { context, page, errors, shows, lateRequested, failLate } = await visit(
      browser,
      linkOf(BUILDS['an app plan']),
      'gate',
    );
    await lateRequested;
    await page.click('#reset');
    failLate();
    assert.ok(await shows(page.locator(OPTION)), 'the first question');
    assert.equal(await page.locator('#error').textContent(), '', 'error cleared after Start over');
    assert.deepEqual(errors, []);
    await context.close();
  });
  await check('a damaged shared link is rejected immediately while late data is held', async () => {
    const badLinks = [
      '#b=not-valid-base64!!!',
      '#b=YWJj',
      '#b=e30',
      rawLink({ v: 2, values: { route: 'assistant_app' } }),
      rawLink({ v: 0, values: { route: 'assistant_app' } }),
      rawLink({ v: 1, values: { route: 'not-a-route' } }),
      rawLink({ v: 1, values: { needs: 'not-a-need' } }),
    ];
    for (const bad of badLinks) {
      const { context, page, errors, shows } = await visit(browser, bad, Infinity);
      assert.ok(await shows(page.locator(OPTION), 3000), `first question opens at once (${bad})`);
      assert.equal(await page.locator('#error').textContent(), DAMAGED_ERROR);
      assert.equal(await page.evaluate(() => window.location.hash), '', 'damaged hash cleared');
      assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
      assert.deepEqual(errors, []);
      await context.close();
    }
  });
  await check(
    'an invalid or unsupported-version link still shows damaged error when late data fails or arrives later',
    async () => {
      for (const bad of [
        rawLink({ v: 2, values: { route: 'assistant_app' } }),
        rawLink({ v: 1, values: { route: 'not-a-route' } }),
      ]) {
        const { context, page, errors, shows } = await visit(browser, bad, 'fail-once');
        assert.ok(await shows(page.locator(OPTION), 3000), 'first question opens at once');
        assert.equal(await page.locator('#error').textContent(), DAMAGED_ERROR);
        await page.waitForFunction(() => globalThis.__vbLate.isIn(), null, { timeout: 10_000 });
        assert.equal(
          await page.locator('#error').textContent(),
          DAMAGED_ERROR,
          'damaged-link notice stays after late data arrives',
        );
        assert.deepEqual(errors, []);
        await context.close();
      }
    },
  );
  await check(
    'a shared link falls back with unknown prices and an error when late data fails',
    async () => {
      const state = COLO_BUILD;
      const { context, page, errors, shows } = await visit(browser, linkOf(state), 'fail');
      assert.ok(await shows(page.locator(PLAN), 3000), 'plan opens without hanging');
      const alertText = await page.locator('#error').textContent();
      assert.match(alertText, /did not load.*unknown/i, 'clear error notice shown');
      const planText = await page.locator(PLAN).textContent();
      assert.match(planText, /Electricity.*unknown/i, 'missing late-data price shown as unknown');
      assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'share' } })),
      );
      const url = await page.locator('.lab-url').inputValue({ timeout: 5000 });
      assert.deepEqual(inLink(url), inLink(linkOf(state)));
      assert.deepEqual(errors, []);
      await context.close();
    },
  );
  await check(
    'option clicks, typing and Start over keep working in shared fallback while offline',
    async () => {
      const { context, page, errors, shows } = await visit(browser, linkOf(PARTIAL_BUILD), 'fail');
      assert.ok(await shows(page.locator(OPTION), 3000), 'shared build question opens in fallback');
      assert.match(await page.locator('#error').textContent(), /did not load.*unknown/i);
      assert.equal(await page.locator('#undo').isDisabled(), true, 'starts at frame 0');
      // Clicking an option in shared fallback advances instead of silently queueing forever.
      await page.locator(OPTION).first().click();
      await page.waitForFunction(() => !window.document.getElementById('undo').disabled, null, {
        timeout: 5000,
      });
      assert.match(
        await page.locator('#error').textContent(),
        /did not load.*unknown/i,
        'unknown-data warning stays visible after offline edit',
      );
      // Typing a step answer also works in fallback instead of sticking on "One moment…".
      const beforePos = await page.locator('#history-pos').textContent();
      await page.fill('#type-input', 'light use');
      await page.press('#type-input', 'Enter');
      await page.waitForFunction(
        (prev) => window.document.getElementById('history-pos').textContent !== prev,
        beforePos,
        { timeout: 5000 },
      );
      // Start over clears the build and error; clicking an option afterwards still works offline.
      await page.click('#reset');
      assert.ok(await shows(page.locator(OPTION), 3000), 'first question after Start over');
      assert.equal(await page.locator('#error').textContent(), '', 'error cleared on empty build');
      const afterResetPos = await page.locator('#history-pos').textContent();
      await page.locator(OPTION).first().click();
      await page.waitForFunction(
        (prev) => window.document.getElementById('history-pos').textContent !== prev,
        afterResetPos,
        { timeout: 5000 },
      );
      assert.match(
        await page.locator('#error').textContent(),
        /did not load.*unknown/i,
        'unknown-data warning reappears once an offline answer is chosen',
      );
      assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
      assert.deepEqual(errors, []);
      await context.close();
    },
  );
  await check(
    'a shared link times out and falls back instead of hanging when late data never arrives',
    async () => {
      const state = BUILDS['a model API'];
      const { context, page, errors, shows } = await visit(browser, linkOf(state), Infinity);
      assert.ok(await shows(page.locator(PLAN), 10_000), 'plan opens after bounded wait');
      const alertText = await page.locator('#error').textContent();
      assert.match(alertText, /did not load.*unknown/i, 'clear error notice shown');
      // Start over and picking an option still work in timeout fallback while stalled.
      await page.click('#reset');
      assert.ok(await shows(page.locator(OPTION), 3000), 'first question opens after Start over');
      const afterResetPos = await page.locator('#history-pos').textContent();
      await page.locator(OPTION).first().click();
      await page.waitForFunction(
        (prev) => window.document.getElementById('history-pos').textContent !== prev,
        afterResetPos,
        { timeout: 5000 },
      );
      assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
      assert.deepEqual(errors, []);
      await context.close();
    },
  );
  await check('late data arriving after fallback clears the error and refreshes', async () => {
    const state = COLO_BUILD;
    const { context, page, errors, shows } = await visit(browser, linkOf(state), 'fail-once');
    assert.ok(await shows(page.locator(PLAN), 3000), 'plan opens in fallback');
    assert.match(await page.locator('#error').textContent(), /did not load/i);
    assert.match(await page.locator(PLAN).textContent(), /Electricity.*unknown/i);
    await page.waitForFunction(() => globalThis.__vbLate.isIn(), null, { timeout: 10_000 });
    assert.equal(await page.locator('#error').textContent(), '', 'error cleared once late data in');
    assert.ok(
      await shows(page.locator(PLAN).getByText(/colocation rent/i), 5000),
      'late-data prices fill in after recovery',
    );
    assert.deepEqual(errors, []);
    await context.close();
  });
  await check(
    'late data arriving after an offline edit in fallback clears the error and refreshes the edited build',
    async () => {
      const state = COLO_BUILD;
      let allowLate = false;
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/api/**', (r) => r.fulfill({ status: 503, body: '{}' }));
      await page.route('**/data/late-*', (r) =>
        allowLate ? r.continue() : r.fulfill({ status: 503, body: '' }),
      );
      await page.goto(URL_ + linkOf(state), { waitUntil: 'commit' });
      const shows = (locator, timeout = 15_000) =>
        locator
          .first()
          .waitFor({ timeout })
          .then(
            () => true,
            () => false,
          );
      assert.ok(await shows(page.locator(PLAN), 5000), 'plan opens in fallback');
      assert.match(await page.locator('#error').textContent(), /did not load.*unknown/i);
      // Edit a step while still offline via the step bar (focus -> set).
      await page.locator('[data-action="focus:nodesSpare"]').first().click();
      assert.ok(await shows(page.locator(OPTION), 3000), 'reopened spare-nodes step offline');
      await page.locator('.rt[data-action="set:nodesSpare:0"]').click();
      assert.ok(await shows(page.locator(PLAN), 3000), 'edited plan renders offline');
      assert.match(await page.locator('#error').textContent(), /did not load.*unknown/i);
      // Now restore late data: error clears, colocation rent fills in, and our edit stays.
      allowLate = true;
      await page.waitForFunction(() => globalThis.__vbLate.isIn(), null, { timeout: 10_000 });
      assert.equal(await page.locator('#error').textContent(), '', 'error cleared on recovery');
      assert.ok(
        await shows(page.locator(PLAN).getByText(/colocation rent/i), 5000),
        'late-data prices fill in on edited build',
      );
      await page.evaluate(() =>
        window.dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'share' } })),
      );
      const url = await page.locator('.lab-url').inputValue({ timeout: 5000 });
      assert.equal(inLink(url).values.nodesSpare, 0, 'offline edit preserved after late recovery');
      assert.deepEqual(errors, []);
      await context.close();
    },
  );
  await check('a visit without a link does not wait for the late data', async () => {
    const { context, page, errors, shows } = await visit(browser, '', Infinity);
    assert.ok(await shows(page.locator(OPTION)), 'the first question');
    assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
    assert.deepEqual(errors, []);
    await context.close();
  });
  await check(
    'a slow non-shared visit keeps turns waiting past the shared timeout until late data arrives',
    async () => {
      const { context, page, errors, shows, lateRequested, releaseLate } = await visit(
        browser,
        '',
        'gate',
      );
      assert.ok(await shows(page.locator(OPTION)), 'the first question');
      await lateRequested;
      // Wait past SHARED_LATE_WAIT_MS (4 s) while late data is still in flight.
      await page.waitForTimeout(4500);
      assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
      const firstAction = await page.locator(OPTION).first().getAttribute('data-action');
      await page.locator(OPTION).first().click();
      await page.waitForTimeout(300);
      // Turn must still be waiting while late data is in flight (undo disabled, still frame 0).
      assert.equal(await page.locator('#undo').isDisabled(), true, 'turn waited for late data');
      releaseLate();
      await page.waitForFunction(() => globalThis.__vbLate.isIn(), null, { timeout: 10_000 });
      await page.waitForFunction(() => !window.document.getElementById('undo').disabled, null, {
        timeout: 10_000,
      });
      assert.ok(firstAction, 'clicked a live option');
      assert.deepEqual(errors, []);
      await context.close();
    },
  );
} finally {
  await browser.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
