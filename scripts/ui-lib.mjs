// Shared harness of the browser guards (scripts/ui-walk.mjs, scripts/tour-check.mjs): Chrome
// through playwright-core, app/server.mjs started when nothing answers, the voice, reader and
// consent endpoints answered 503 (as a visitor without keys sees them), both sizes and both themes,
// and the routes walked to a plan by their click actions (data-action), never by wording.
//
// Needs Chrome and playwright-core, as scripts/perf.mjs does (PLAYWRIGHT_CORE may point at its
// index.mjs). --url checks a server that is already up; else app/server.mjs runs on UI_PORT
// (default 5324).
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const args = process.argv.slice(2);
export const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(process.env.UI_PORT || 5324);
export const URL_ = opt('url', `http://127.0.0.1:${PORT}/`);
const STUBBED = /\/api\/(tts|stt-token|decide|trace|consent)$/;

export const PROFILES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
};
export const THEMES = ['dark', 'light'];
/** The profiles and themes asked for (--profile desktop,mobile --theme dark,light). */
export const profilesAsked = () => opt('profile', Object.keys(PROFILES).join(',')).split(',');
export const themesAsked = () => opt('theme', THEMES.join(',')).split(',');

/**
 * The routes, each from the first screen to its plan. A step is a click action (data-action, the
 * first visible control whose action starts with it), `tab:<label>` (a kind tab of a list), or
 * `next` (the rail's Next link). Advanced mode where a route is checked there.
 */
export const ROUTES = {
  own: ['set:family:qwen', 'set:model:q36', 'tab:PC · NVIDIA', 'set:hw:desktop5090', 'set:ram:64'],
  app: ['set:route:assistant_app', 'set:needs:writing', 'set:use:regular', 'set:hostedPlan:'],
  api: [
    'set:fromCode:true',
    'set:route:model_api',
    'set:task:conversation',
    'set:use:regular',
    'set:apiModel:',
  ],
  hosted: [
    'set:fromCode:true',
    'set:route:hosted_weights',
    'set:task:conversation',
    'set:use:regular',
    'set:family:qwen',
    'set:model:q36',
  ],
  rent: [
    'set:fromCode:true',
    'set:route:rented_gpu',
    'set:hoursPerMonth:100',
    'set:family:qwen',
    'set:model:q36',
  ],
  server: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:own_server',
    'set:family:qwen',
    'set:model:q36',
    'set:concurrency:16',
    'set:usage:chat',
    'set:solutions:',
  ],
  colo: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:buy_or_colo',
    'set:family:qwen',
    'set:model:q36',
    'set:concurrency:256',
    'set:nodesSpare:1',
    'set:system:',
  ],
  // To its plan: the setups list is not one the walk picks from on its own (as on `server`). The
  // on-site part takes its model family from the API's model and its usage from the split.
  hybrid: [
    'set:forTeam:true',
    'set:org:company',
    'set:route:hybrid',
    'set:legs:own_server',
    'set:dataClass:health',
    'set:requirements:sso',
    'next',
    'set:task:conversation',
    'set:use:light',
    'set:apiModel:',
    'set:family:qwen',
    'set:model:q36',
    'set:solutions:',
  ],
  advice: ['set:advice:true'],
};

export async function loadPlaywright() {
  for (const spec of [
    process.env.PLAYWRIGHT_CORE,
    'playwright-core',
    'file:///H:/pick-your-ai-website/node_modules/playwright-core/index.mjs',
  ].filter(Boolean)) {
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

/** The server to check: the one at --url, else app/server.mjs started here (null if it was up). */
export async function ensureServer() {
  if (await reachable(URL_)) return null;
  if (opt('url', null)) throw new Error(`${URL_} does not answer`);
  const server = spawn(process.execPath, [join(ROOT, 'app', 'server.mjs')], {
    env: { ...process.env, VOICE_DEMO_PORT: String(PORT), VOICE_RECORD_WITHOUT_CONSENT: '0' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await reachable(URL_)) return server;
  }
  server.kill();
  throw new Error(`app/server.mjs did not come up on ${URL_}`);
}

export async function launch() {
  const chromium = await loadPlaywright();
  return chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
}

/* global document, requestAnimationFrame, MutationObserver */
/**
 * In the page: resolves once the figure and the speed line are at rest. The figure is drawn in
 * background tasks after the rail (app.js renderSide, bench.js draw) and its new part then flies
 * in from the option picked, across the speed line on phones: on a busy machine that is still
 * under way when the rail has settled. At rest: none of the page's tasks wait (openPage counts
 * them), and nothing in the figure or the speed line changed, and none of their finite animations
 * ran, for 300 ms (10 s at most). The shuttles' laps never end: their cars' moves, the plates
 * they light and the lap counter's lamps do not count.
 */
function atRest() {
  const watched = ['#bench', '.stage > .gauges']
    .map((s) => document.querySelector(s))
    .filter(Boolean);
  const moving = () =>
    watched.some((w) =>
      w
        .getAnimations({ subtree: true })
        .some(
          (a) =>
            a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime),
        ),
    );
  return new Promise((resolve) => {
    const start = performance.now();
    let last = start;
    const lap = (r) =>
      r.target.closest?.('.bench-shuttle') ||
      (r.type === 'attributes' && /^data-(hot|on)$/.test(r.attributeName)) ||
      (r.type === 'childList' &&
        [...r.addedNodes, ...r.removedNodes].every((n) => n.classList?.contains('bench-shuttle')));
    const mo = new MutationObserver((records) => {
      if (!records.every(lap)) last = performance.now();
    });
    for (const w of watched)
      mo.observe(w, { subtree: true, childList: true, attributes: true, characterData: true });
    const tick = () => {
      const now = performance.now();
      if (moving() || globalThis.__vbTasks > 0) last = now;
      if (now - last < 300 && now - start < 10_000) return requestAnimationFrame(tick);
      mo.disconnect();
      resolve(now - start);
    };
    requestAnimationFrame(tick);
  });
}
/** Wait until the rows of the last pick are gone, the figure is at rest, and two frames passed. */
export const settle = (page) =>
  page
    .waitForFunction(
      () =>
        !document.querySelector('.leaving') &&
        new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
      null,
      { timeout: 8000 },
    )
    .then(() => page.waitForTimeout(450))
    .then(() => page.evaluate(atRest));

/**
 * A fresh page at a profile and theme (and mode), on the first question. `init`: { fn, arg }, a
 * function run in the page with `arg` before its own scripts (a watcher from its first frame).
 */
export async function openPage(
  browser,
  profile,
  theme,
  { mode = 'simple', query = '', init = null } = {},
) {
  const context = await browser.newContext({ ...PROFILES[profile], colorScheme: theme });
  if (init) await context.addInitScript(init.fn, init.arg);
  await context.addInitScript(
    ([t, m]) => {
      try {
        localStorage.setItem('vb.theme', t);
        localStorage.setItem('vb.mode', m);
      } catch {
        // storage off: the page's own defaults
      }
      // The page's tasks still to run (scheduler.postTask: the figure's slices, the readouts),
      // for atRest: the figure can sit unchanged for a while before its new build is swapped in.
      const post = globalThis.scheduler?.postTask?.bind(globalThis.scheduler);
      globalThis.__vbTasks = 0;
      if (post)
        globalThis.scheduler.postTask = (fn, options) => {
          globalThis.__vbTasks += 1;
          const task = post(fn, options);
          task
            .finally(() => {
              globalThis.__vbTasks -= 1;
            })
            .catch(() => {});
          return task;
        };
    },
    [theme, mode],
  );
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(STUBBED, (r) => r.fulfill({ status: 503, body: '{}' }));
  await page.goto(URL_ + query, { waitUntil: 'load', timeout: 60_000 });
  try {
    await page.waitForSelector('.rg:not(.leaving) .rt[data-action^="set:"]', {
      state: 'attached',
      timeout: 60_000,
    });
  } catch (error) {
    await context.close();
    throw new Error(`the first question never showed (${errors.join(' | ') || error.message})`);
  }
  await settle(page);
  return { context, page, errors };
}

/**
 * Words typed into the page's input and sent, as a visitor sends them. The first typed (or spoken)
 * words open the recording question (app/recording.js), and they wait for its answer: it is
 * answered as a visitor who declines does, "No, don't save" (nothing is saved without a yes).
 */
export async function typeLine(page, text) {
  await page.fill('#type-input', text);
  await page.press('#type-input', 'Enter');
  const ask = page.locator('#recording[open][data-view="ask"]');
  if (!(await ask.isVisible())) return;
  await ask.locator('[data-choice="no"]').click();
  await ask.waitFor({ state: 'hidden' });
}

/**
 * One step of a route. The control may sit on a later page of its list: the pager turns (Show all
 * / More, then next), or in simple mode its question's "Other … (n)" card asks it again with the
 * rest (narrow.js), until it shows. False when it never does.
 */
export async function step(page, action) {
  const live = '.rg:not(.leaving):not([hidden])';
  let target;
  if (action === 'next') target = page.locator('.rail-link').first();
  else if (action.startsWith('tab:'))
    target = page.locator(`${live} .rg-tab`, { hasText: action.slice(4) }).first();
  else target = page.locator(`${live} [data-action^="${action}"]`).first();
  // Simple mode's "Other … (n)" of the step the action answers.
  const slot = /^set:([^:]+):/.exec(action)?.[1];
  for (let turn = 0; turn < 12 && !(await target.isVisible().catch(() => false)); turn++) {
    const all = page.locator(`${live} .pg-all:not([hidden])`).first();
    const next = page.locator(`${live} .pg-next:not([disabled], [aria-disabled="true"])`).first();
    const other = page.locator(`${live} [data-action="narrow:${slot}"]`).first();
    if (await next.isVisible().catch(() => false)) await next.click();
    else if (await all.isVisible().catch(() => false)) await all.click();
    else if (slot && (await other.isVisible().catch(() => false))) await other.click();
    else return false;
    await settle(page);
  }
  if (!(await target.isVisible().catch(() => false))) return false;
  await target.click({ timeout: 10_000 });
  await settle(page);
  return true;
}

/**
 * A route (a ROUTES name, or its own list of steps) walked to its plan. Its listed steps first;
 * then each question's first option not picked yet (its suggestion when it has one) until the plan
 * shows, a question that takes several answers (the must-haves) going on by its Next link.
 * `onScreen(i, action)` runs on the first screen (0, 'first screen') and after every step. The
 * failures, as `#i (action) …`.
 */
export async function walk(page, route, onScreen) {
  const steps = Array.isArray(route) ? route : ROUTES[route];
  const failures = [];
  await onScreen(0, 'first screen');
  let i = 0;
  for (const action of steps) {
    i += 1;
    if (!(await step(page, action))) {
      failures.push(`#${i} (${action}) no control for ${action}`);
      break;
    }
    await onScreen(i, action);
  }
  const picked = new Set(steps);
  const answered = new Set(); // the several-answer questions given one already
  for (let n = 0; n < 24; n++) {
    // In the rail on screen only: rail.js warms the next drawing (the plan, as often as not) in a
    // hidden, inert copy of the rail beside it, never the plan shown.
    const front = await page.evaluate(() => {
      if (document.querySelector('#rail .rg[data-slot="complete"]:not([hidden]):not(.leaving)'))
        return null;
      const g = [...document.querySelectorAll('#rail .rg:not(.leaving):not([hidden])')].find((x) =>
        x.querySelector('[data-action^="set:"]'),
      );
      const options = [
        ...(g?.querySelectorAll(
          '[data-sug] [data-action^="set:"], [data-action^="set:"].is-hint',
        ) ?? []),
        ...[...(g?.querySelectorAll('[data-action^="set:"]') ?? [])].filter(
          (b) => b.getClientRects().length && !b.closest('.ra-routes, .rg-acts'),
        ),
      ].map((b) => b.dataset.action);
      return {
        key: g?.dataset.key ?? '',
        multi: !!document.querySelector('.rail-link[data-close]'),
        options,
      };
    });
    if (!front) break;
    let action = front.options.find((a) => !picked.has(a)) ?? 'next';
    if (front.multi) {
      if (answered.has(front.key)) action = 'next';
      answered.add(front.key);
    }
    if (action === 'next' && !(await page.locator('.rail-link').count())) break;
    picked.add(action);
    i += 1;
    if (!(await step(page, action))) break;
    await onScreen(i, action);
  }
  return { failures, steps: i };
}

/** Report the failures and set the exit code. */
export function report(failures, okText) {
  if (failures.length) {
    console.error(`FAIL (${failures.length})\n  - ${failures.join('\n  - ')}`);
    process.exitCode = 1;
  } else console.log(`ok   ${okText}`);
}
