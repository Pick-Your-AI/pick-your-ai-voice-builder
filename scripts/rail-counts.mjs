#!/usr/bin/env node
// The rail's "Show all (n)" counts in headless Chrome: a count must not depend on the way to a
// screen or on when the rail last fitted.
//
//   npm run rail:counts
//   node scripts/rail-counts.mjs --profile mobile
//   node scripts/rail-counts.mjs --url http://127.0.0.1:5591/   check a server that is already up
//
// Needs Chrome and playwright-core, as scripts/perf.mjs does (PLAYWRIGHT_CORE may point at its
// index.mjs). Without --url it starts app/server.mjs on RAIL_PORT (default 5322) unless something
// already answers there. /api/tts, /api/stt-token, /api/decide, /api/trace and /api/consent are
// answered 503.
//
// Per profile (desktop 1440x900, mobile 390x844):
//   settled  after every pick, once the leave animation is over, each "Show all (n)" on screen says
//            what fitting the rail again (a 1 px resize and back) says: the rows that went with
//            the last pick are never counted (they were, while they faded out: the API shortlist
//            said 7 for its 4 rows when walked to directly)
//   paths    the API shortlist for one scenario has the same count walked to directly and after a
//            detour through a model family and Start over
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(process.env.RAIL_PORT || 5322);
const URL_ = opt('url', `http://127.0.0.1:${PORT}/`);
const PROFILES = opt('profile', 'desktop,mobile').split(',');
const STUBBED = /\/api\/(tts|stt-token|decide|trace|consent)$/;
const CONTEXT = {
  desktop: { viewport: { width: 1440, height: 900 } },
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
};
// From my code to the API shortlist for one scenario. The use question (simple view) is one preset
// whose label spells out its numbers ("100 requests a day, 1,000 tokens in, 200 out"): it is picked
// by its action id, which stays when the wording changes.
const API_PATH = ['set:route:model_api', 'set:task:conversation', 'set:use:light'];

async function loadPlaywright() {
  for (const spec of [process.env.PLAYWRIGHT_CORE, 'playwright-core'].filter(Boolean)) {
    try {
      const url = /^[a-z]:[\\/]|^\//i.test(spec) ? pathToFileURL(spec).href : spec;
      const mod = await import(url);
      return mod.chromium ?? mod.default.chromium;
    } catch {
      // next candidate
    }
  }
  throw new Error(
    'playwright-core not found: `npm i --no-save playwright-core`, or set PLAYWRIGHT_CORE to its index.mjs',
  );
}

async function reachable(url) {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await reachable(URL_)) return null;
  if (opt('url', null)) throw new Error(`${URL_} does not answer`);
  const server = spawn(process.execPath, [join(ROOT, 'app', 'server.mjs')], {
    env: { ...process.env, VOICE_DEMO_PORT: String(PORT), VOICE_RECORD_WITHOUT_CONSENT: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await reachable(URL_)) return server;
  }
  server.kill();
  throw new Error(`app/server.mjs did not come up on ${URL_}`);
}

/* global document, requestAnimationFrame */
// "Show all (n)", and simple mode's "Other … (n)" card that stands in for it (narrow.js, S-1).
const counts = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.rg:not(.leaving) :is(.pg-all, [data-action^="narrow:"])')]
      .filter((b) => !b.hidden && b.getClientRects().length && /\(\d+\)/.test(b.textContent))
      .map((b) => `${b.closest('.rg').dataset.key}: ${b.textContent.trim()}`)
      .join(' | '),
  );

async function open(browser, profile) {
  const context = await browser.newContext(CONTEXT[profile]);
  const page = await context.newPage();
  await page.route(STUBBED, (r) => r.fulfill({ status: 503, body: '{}' }));
  await page.goto(URL_, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForSelector('.rg:not(.leaving) .rt[data-action^="set:"]', { timeout: 60_000 });
  return { context, page };
}

/** Wait until the rows of the last pick are gone and the rail has drawn twice since. */
const settle = (page) =>
  page.waitForFunction(
    () =>
      !document.querySelector('.leaving') &&
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
    null,
    { timeout: 5000 },
  );

/** Each count on screen against the same screen fitted again (the rail fits when its size changes). */
async function refitted(page, profile) {
  const { width, height } = CONTEXT[profile].viewport;
  await page.setViewportSize({ width: width + 1, height: height + 1 });
  await settle(page);
  await page.setViewportSize({ width, height });
  await settle(page);
  return counts(page);
}

async function click(page, sel) {
  await page.locator(`.rg:not(.leaving) ${sel}`).first().click({ timeout: 10_000 });
  await settle(page);
}

const failures = [];
async function walk(browser, profile, detour) {
  const { context, page } = await open(browser, profile);
  try {
    if (detour) {
      await click(page, '.rt[data-action^="set:family:"]');
      await click(page, '.rt[data-action^="set:model:"]');
      await page.locator('#reset').click();
      await settle(page);
    }
    await click(page, '.ra-route[data-action="set:fromCode:true"]');
    let last = '';
    for (const action of API_PATH) {
      await click(page, `.rt[data-action="${action}"]`);
      last = await counts(page);
      const again = await refitted(page, profile);
      if (last !== again)
        failures.push(
          `${profile} ${detour ? 'detour' : 'direct'}, after ${action}: "${last}", fitted again "${again}"`,
        );
    }
    return last;
  } finally {
    await context.close();
  }
}

const chromium = await loadPlaywright();
const server = await ensureServer();
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
try {
  for (const profile of PROFILES) {
    const direct = await walk(browser, profile, false);
    const detour = await walk(browser, profile, true);
    console.log(`${profile}: direct "${direct}", after a detour "${detour}"`);
    if (!direct) failures.push(`${profile}: the API shortlist shows no "Show all (n)"`);
    if (direct !== detour)
      failures.push(
        `${profile}: the API shortlist says "${direct}" walked to directly, "${detour}" after a detour`,
      );
  }
} finally {
  await browser.close();
  server?.kill();
}
if (failures.length) {
  console.error(`FAIL\n  - ${failures.join('\n  - ')}`);
  process.exitCode = 1;
} else console.log('ok   every "Show all (n)" is the same however the rail got there');
