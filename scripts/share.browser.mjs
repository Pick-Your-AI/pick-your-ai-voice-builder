#!/usr/bin/env node
// Browser check of shared build links (More → Share, #b=…) in headless Chrome: a link opens on its
// build, with no error on the page; what the visitor did before that applies to the build; and a
// visit without a link still gets its first question before the late data (app/late-data.js) is in.
// That data's file is held back here, as on a slow connection. The Node checks (app/share.check.mjs)
// import the data itself, so in them it is never missing.
//
//   npm run check:share-browser
//
// Needs Chrome and playwright-core, and starts app/server.mjs, as scripts/ui-lib.mjs says.
/* global window */
import assert from 'node:assert/strict';
import { applyTurn, context, initialState, parseAction, shareOf } from '../app/engine.js';
import { URL_, ensureServer, launch } from './ui-lib.mjs';

const OPTION = '#rail .rg:not(.leaving) .rt[data-action^="set:"]';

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
// As the page writes and reads them (app.js shareView, openShared).
const linkOf = (state) =>
  `#b=${Buffer.from(JSON.stringify({ v: 1, ...shareOf(state) })).toString('base64url')}`;
const inLink = (url) => JSON.parse(Buffer.from(url.split('#b=')[1], 'base64url').toString());

/** A new visitor's page at `hash`; its late file comes `lateMs` after it is asked for, or never. */
async function visit(browser, hash, lateMs = 1000) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', (r) => r.fulfill({ status: 503, body: '{}' }));
  await page.route('**/data/late-*', (r) => {
    if (lateMs !== Infinity) setTimeout(() => r.continue().catch(() => {}), lateMs);
  });
  await page.goto(URL_ + hash, { waitUntil: 'load' });
  const shows = (locator) =>
    locator
      .first()
      .waitFor({ timeout: 15_000 })
      .then(
        () => true,
        () => false,
      );
  return { context, page, errors, shows };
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
    const { context, page, errors, shows } = await visit(browser, linkOf(BUILDS['an app plan']));
    await page.click('#reset');
    assert.ok(await shows(page.locator(OPTION)), 'the first question');
    await page.click('#undo');
    assert.ok(
      await shows(page.locator('#rail .rg[data-slot="complete"]:not([hidden])')),
      'its plan',
    );
    assert.deepEqual(errors, []);
    await context.close();
  });
  await check('a visit without a link does not wait for the late data', async () => {
    const { context, page, errors, shows } = await visit(browser, '', Infinity);
    assert.ok(await shows(page.locator(OPTION)), 'the first question');
    assert.equal(await page.evaluate(() => globalThis.__vbLate.isIn()), false);
    assert.deepEqual(errors, []);
    await context.close();
  });
} finally {
  await browser.close();
  server?.kill();
}
process.exit(failed ? 1 : 0);
