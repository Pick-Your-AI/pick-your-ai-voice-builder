#!/usr/bin/env node
// Performance gates for the voice builder, measured in headless Chrome over CDP.
//
//   npm run perf                       both profiles, 3 loads each (median), one walk each
//   node scripts/perf.mjs --profile mobile --runs 5 --json out.json
//   node scripts/perf.mjs --url http://127.0.0.1:5321/   measure a server that is already up
//
// Needs Chrome and playwright-core: `npm i --no-save playwright-core`, or point PLAYWRIGHT_CORE at
// its index.mjs (a path or file:// URL). Without --url it starts app/server.mjs on PERF_PORT
// (default 5321) unless something already answers there. /api/tts, /api/stt-token, /api/decide,
// /api/trace and /api/consent are answered 503 by the harness (no paid call, no recording); talk
// is never pressed.
//
// Profiles: desktop 1440x900 unthrottled; mobile 390x844 (DPR 3, touch) with 4x CPU throttling and
// DevTools' Fast 4G (9 Mbps down, 1.5 Mbps up, 165 ms latency). Cache disabled in both.
//
// What is measured, per fresh load:
//   transfer    encoded bytes (headers included) of every request sent before the first question's
//               options were clickable
//   usable      first frame with a visible, enabled option of the first question; the walk then
//               clicks it, so a dead option would fail the run
//   LCP         largest-contentful-paint before any input
//   TBT         sum of (long task - 50 ms) from FCP to the end of the load window (usable or the
//               load event, whichever is later, plus 2 s)
//   idle        the next 10 s untouched with the cloud open: long tasks, main-thread rAF intervals
//               (the band) and the cloud worker's rAF intervals
// and on one walk per profile (the default path, then the app, API and own-hardware routes from a
// fresh start; with the first click of every fresh load, at least 30 clicks): each option click
// timed two ways,
//   event       Chrome's Event Timing, the INP method: for the click's interaction (pointerdown,
//               pointerup, click), the longest entry's duration, from the input's timestamp to the
//               next paint after its handlers ran (8 ms granularity; an interaction under the
//               16 ms threshold reports no entry and counts as 16 ms)
//   frame       the click's input timestamp to the frame after the rail shows the next question
// and the JS heap after the walk (after GC), and console errors/warnings. Browser "Failed to load
// resource" lines for the stubbed endpoints are the harness's own 503s and are counted apart.
/* global document, window, requestAnimationFrame, self */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const PORT = Number(process.env.PERF_PORT || 5321);
const URL_ = opt('url', `http://127.0.0.1:${PORT}/`);
const RUNS = Number(opt('runs', 3));
const PROFILES = (
  opt('profile', 'desktop,mobile') === 'both' ? 'desktop,mobile' : opt('profile', 'desktop,mobile')
).split(',');
const JSON_OUT = opt('json', null);
const STUBBED = ['/api/tts', '/api/stt-token', '/api/decide', '/api/trace', '/api/consent'];
const OPTION = '.rg .rt[data-action^="set:"]';

const PROFILE = {
  desktop: {
    context: { viewport: { width: 1440, height: 900 } },
    cpu: 1,
    network: null,
  },
  mobile: {
    context: {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    },
    cpu: 4,
    // Chrome DevTools' "Fast 4G" preset.
    network: {
      offline: false,
      latency: 60 * 2.75,
      downloadThroughput: ((9 * 1000 * 1000) / 8) * 0.9,
      uploadThroughput: ((1.5 * 1000 * 1000) / 8) * 0.9,
    },
  },
};

// [metric, desktop gate, mobile gate, unit]; lower is better except fps.
const GATES = [
  ['transferKB', 1200, 600, 'KB'],
  ['lcpMs', 1000, 2500, 'ms'],
  ['usableMs', 1500, 3500, 'ms'],
  ['tbtMs', 80, 300, 'ms'],
  ['eventP95Ms', 100, 200, 'ms'],
  ['clickP95Ms', 100, 200, 'ms'],
  // A fresh page's click 1.5 s after it is usable (soonClick), the slowest of them.
  ['soonClickEventMs', 100, 150, 'ms'],
  ['idleLongTasks', 0, 2, ''],
  // Idle with the cloud open: nothing restarts a compositor animation or draws past the budget's
  // rate, so no frame is held (r10 P-2).
  ['bandP95Ms', 17, null, 'ms'],
  ['cloudP95Ms', 17, null, 'ms'],
  ['heapMB', 120, 120, 'MB'],
  ['consoleIssues', 0, 0, ''],
];

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_CORE, 'playwright-core'].filter(Boolean);
  for (const spec of candidates) {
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
    env: { ...process.env, VOICE_DEMO_PORT: String(PORT) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (await reachable(URL_)) return server;
  }
  server.kill();
  throw new Error(`app/server.mjs did not come up on ${URL_}`);
}

// In the page from the first byte: paint, LCP and long-task observers, and the first frame with a
// clickable option of the first question.
function pageProbe(selector) {
  const P = (window.__perf = { lt: [], lcp: [], fcp: null, usable: null, raf: [], events: [] });
  const watch = (type, fn) => {
    try {
      new PerformanceObserver((list) => list.getEntries().forEach(fn)).observe({
        type,
        buffered: true,
      });
    } catch {
      // unsupported entry type
    }
  };
  watch('longtask', (e) => P.lt.push([e.startTime, e.duration]));
  watch('largest-contentful-paint', (e) => P.lcp.push(e.startTime));
  watch('paint', (e) => e.name === 'first-contentful-paint' && (P.fcp = e.startTime));
  // Event Timing (the click's interaction): name, duration, start.
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) P.events.push([e.name, e.duration, e.startTime]);
    }).observe({ type: 'event', durationThreshold: 16, buffered: true });
  } catch {
    // no Event Timing
  }
  // Options on screen: laid out, visible (not in a rail still hidden while it fits), enabled, not
  // in a group the rail is animating out.
  window.__live = (sel) =>
    [...document.querySelectorAll(sel)].filter(
      (el) =>
        el.offsetParent !== null &&
        el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        !el.disabled &&
        !el.closest('.leaving, [hidden]'),
    );
  const tick = () => {
    if (window.__live(selector).length) P.usable = performance.now();
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const pct = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const median = (xs) => pct(xs, 50);
const round = (x, d = 0) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

async function openPage(browser, profile) {
  const spec = PROFILE[profile];
  const context = await browser.newContext(spec.context);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (spec.network) await cdp.send('Network.emulateNetworkConditions', spec.network);
  if (spec.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: spec.cpu });
  // Only the four paid/recording endpoints are intercepted; every other request goes untouched.
  await cdp.send('Fetch.enable', {
    patterns: STUBBED.map((p) => ({ urlPattern: `*${p}*` })),
  });
  cdp.on('Fetch.requestPaused', ({ requestId }) =>
    cdp
      .send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 503,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from('{"error":"stubbed by scripts/perf.mjs"}').toString('base64'),
      })
      .catch(() => {}),
  );
  const requests = new Map();
  cdp.on('Network.requestWillBeSent', ({ requestId, request, timestamp }) => {
    if (!requests.has(requestId)) requests.set(requestId, { url: request.url, start: timestamp });
  });
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength, timestamp }) => {
    const r = requests.get(requestId);
    if (r) Object.assign(r, { bytes: encodedDataLength, end: timestamp });
  });
  const issues = { app: [], stubbed: 0 };
  page.on('console', (m) => {
    if (m.type() !== 'error' && m.type() !== 'warning') return;
    const where = m.location()?.url ?? '';
    if (STUBBED.some((p) => where.includes(p))) issues.stubbed++;
    else issues.app.push(`${m.type()}: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => issues.app.push(`pageerror: ${e.message}`));
  await page.addInitScript(pageProbe, OPTION);
  return { context, page, cdp, requests, issues };
}

async function measureLoad(browser, profile, keepOpen) {
  const run = await openPage(browser, profile);
  const { page, requests } = run;
  await page.goto(URL_, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForFunction(() => window.__perf.usable !== null, null, { timeout: 60_000 });
  const timing = await page.evaluate(() => ({
    usable: window.__perf.usable,
    load: performance.getEntriesByType('navigation')[0]?.loadEventEnd ?? 0,
  }));
  const windowEnd = Math.max(timing.usable, timing.load) + 2000;
  await page.waitForFunction((t) => performance.now() >= t, windowEnd, { timeout: 60_000 });
  const doc = [...requests.values()].find((r) => r.url === URL_);
  const usableTs = doc.start + timing.usable / 1000;
  const sent = [...requests.values()];
  const firstLoad = sent.filter((r) => r.start <= usableTs);
  const p = await page.evaluate(() => window.__perf);
  const tbt = p.lt
    .filter(([s]) => s >= (p.fcp ?? 0) && s <= windowEnd)
    .reduce((a, [, d]) => a + Math.max(0, d - 50), 0);

  // Idle: 10 s untouched, the cloud open. Main-thread rAF (the band) and the cloud worker's rAF.
  const worker = page.workers().find((w) => w.url().includes('cloud.worker'));
  const idleFrom = await page.evaluate(() => {
    const P = window.__perf;
    P.raf = [];
    const loop = (t) => {
      P.raf.push(t);
      if (P.raf.length < 2000) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    return performance.now();
  });
  if (worker)
    await worker.evaluate(() => {
      const ts = (self.__raf = []);
      const raf = self.requestAnimationFrame.bind(self);
      self.requestAnimationFrame = (cb) =>
        raf((t) => {
          ts.push(t);
          cb(t);
        });
    });
  await page.waitForTimeout(10_000);
  const idle = await page.evaluate((from) => {
    const P = window.__perf;
    return {
      longTasks: P.lt.filter(([s]) => s >= from && s <= from + 10_000).length,
      raf: P.raf.filter((t) => t <= from + 10_000),
      cloudOpen: document.querySelector('.cloud-on') !== null,
    };
  }, idleFrom);
  const cloudRaf = worker ? await worker.evaluate(() => self.__raf.slice()) : [];
  const gaps = (ts) => ts.slice(1).map((t, i) => t - ts[i]);
  const result = {
    transferKB: firstLoad.reduce((a, r) => a + (r.bytes ?? 0), 0) / 1024,
    requestsBeforeUsable: firstLoad.length,
    totalTransferKB: sent.reduce((a, r) => a + (r.bytes ?? 0), 0) / 1024,
    lcpMs: p.lcp.at(-1) ?? null,
    fcpMs: p.fcp,
    usableMs: timing.usable,
    tbtMs: tbt,
    idleLongTasks: idle.longTasks,
    bandP95Ms: pct(gaps(idle.raf), 95),
    bandFps:
      idle.raf.length > 1 ? (1000 * (idle.raf.length - 1)) / (idle.raf.at(-1) - idle.raf[0]) : 0,
    cloudP95Ms: pct(gaps(cloudRaf), 95),
    cloudFps:
      cloudRaf.length > 1 ? (1000 * (cloudRaf.length - 1)) / (cloudRaf.at(-1) - cloudRaf[0]) : 0,
    cloudOpen: idle.cloudOpen,
    cloudWorker: Boolean(worker),
  };
  // A fresh page's first click (the walk's page makes its own).
  const first = keepOpen
    ? null
    : await clickOption(run.page, { action: (await liveOptions(run.page))[0] });
  if (!keepOpen) await run.context.close();
  return { result, run, first };
}

const TARGETS = '#rail [data-action]';
const POINTER_EVENTS = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'];
// One click on the rail (`target`: { action }, { prefix } of an action, or { text } a button starts
// with), timed by Event Timing and by frames: { action, ms (frames), event (Event Timing) };
// { missing } when no such control is on screen.
async function clickOption(page, target) {
  await page.mouse.move(1, 1); // no hover popover over the option
  const point = await page.evaluate(
    ([selector, all, target]) => {
      const el = window
        .__live(all)
        .find((b) =>
          target.text
            ? b.textContent.replace(/\s+/g, ' ').trim().startsWith(target.text)
            : target.prefix
              ? b.dataset.action.startsWith(target.prefix)
              : b.dataset.action === target.action,
        );
      if (!el) return { missing: true };
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (document.elementFromPoint(x, y)?.closest('[data-action]') !== el) return null;
      const sig = () =>
        window
          .__live(selector)
          .map((b) => b.dataset.action)
          .join(',');
      const before = sig();
      window.__down = null;
      window.__clickAt = null;
      document.addEventListener('pointerdown', (e) => (window.__down = e.timeStamp), {
        capture: true,
        once: true,
      });
      window.__click = new Promise((resolve) => {
        document.addEventListener(
          'click',
          (e) => {
            const t0 = e.timeStamp;
            window.__clickAt = t0;
            const limit = performance.now() + 5000;
            const poll = () => {
              if (sig() !== before)
                // the change is in this frame: it is on screen once this frame's task is done
                return setTimeout(() => resolve(performance.now() - t0));
              if (performance.now() > limit) return resolve(null);
              requestAnimationFrame(poll);
            };
            requestAnimationFrame(poll);
          },
          { capture: true, once: true },
        );
      });
      return { x, y, action: el.dataset.action };
    },
    [OPTION, TARGETS, target],
  );
  if (point?.missing) return { missing: true };
  if (!point) throw new Error(`${JSON.stringify(target)} is covered`);
  await page.mouse.click(point.x, point.y);
  const ms = await page.evaluate(() => window.__click);
  // The interaction's entries come after its next paint: the longest of them, else (none over the
  // threshold) the threshold.
  const event = await page
    .waitForFunction(
      (names) => {
        const from = (window.__down ?? window.__clickAt) - 1;
        const to = window.__clickAt + 1;
        const own = window.__perf.events.filter(
          ([name, , start]) => names.includes(name) && start >= from && start <= to,
        );
        return own.some(([name]) => name === 'click') ? Math.max(...own.map(([, d]) => d)) : null;
      },
      POINTER_EVENTS,
      { timeout: 1500 },
    )
    .then((h) => h.jsonValue())
    .catch(() => 16);
  // The previous question animates out; the next pick waits until it is gone.
  await page.waitForFunction(() => !document.querySelector('.leaving'), null, { timeout: 5000 });
  return { action: point.action, ms, event };
}

const liveOptions = (page) =>
  page.evaluate((selector) => window.__live(selector).map((b) => b.dataset.action), OPTION);

async function walkPath(page, pick, clicks) {
  for (let step = 0; step < 15; step++) {
    const options = await liveOptions(page);
    if (!options.length) return;
    clicks.push(await clickOption(page, { action: options[Math.min(pick, options.length - 1)] }));
    await page.waitForTimeout(150);
  }
}

// The routes a visitor takes from the first screen, by the controls they click (an action's
// prefix picks the first such option on screen).
const ROUTE_WALKS = [
  [
    { text: 'Use an app' },
    { prefix: 'set:needs:writing' },
    { prefix: 'set:use:regular' },
    { prefix: 'set:hostedPlan:' },
  ],
  [
    { text: 'From my code' },
    { prefix: 'set:route:model_api' },
    { prefix: 'set:task:coding' },
    { prefix: 'set:use:regular' },
    { prefix: 'set:apiModel:' },
  ],
  [
    { prefix: 'set:family:qwen' },
    { prefix: 'set:model:' },
    { prefix: 'set:hw:' },
    { prefix: 'set:ram:64' },
  ],
  [
    { prefix: 'set:family:openai' },
    { prefix: 'set:model:' },
    { prefix: 'set:hw:' },
    { prefix: 'set:ram:' },
  ],
];

// A full walk: the default path answered to the end, then each route from a fresh start.
async function walk(page) {
  const clicks = [];
  await walkPath(page, 0, clicks);
  const startOver = async () => {
    await page.locator('#reset').click();
    await page.waitForFunction((s) => window.__live(s).length > 0, OPTION);
    await page.waitForFunction(() => !document.querySelector('.leaving'), null, { timeout: 5000 });
  };
  await startOver();
  await walkPath(page, 1, clicks);
  for (const route of ['set:route:assistant_app', 'set:fromCode:true', 'focus:org']) {
    await startOver();
    const button = page.locator(`.ra-route[data-action="${route}"]`).first();
    if (!(await button.isVisible())) continue;
    await button.click();
    await page.waitForTimeout(300);
    await walkPath(page, 0, clicks);
  }
  for (const steps of ROUTE_WALKS) {
    await startOver();
    for (const target of steps) {
      const click = await clickOption(page, target);
      if (click.missing) break;
      clicks.push(click);
      await page.waitForTimeout(150);
    }
  }
  return clicks;
}

// A fresh page clicked 1.5 s after its first question is usable, as a visitor who reads it and
// taps: the start-up work still running then, and the first layout of the screen its option
// brings, are that click's. One per kind of first screen: a family's models, a route's first
// question (from code, in an app) and the advice path.
const SOON_MS = 1500;
const SOON_TARGETS = [
  { prefix: 'set:family:' },
  { action: 'set:fromCode:true' },
  { action: 'set:route:assistant_app' },
  { action: 'set:advice:true' },
];
async function soonClick(browser, profile, target) {
  const run = await openPage(browser, profile);
  const { page } = run;
  await page.goto(URL_, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForFunction(() => window.__perf.usable !== null, null, { timeout: 60_000 });
  await page.waitForFunction((t) => performance.now() >= window.__perf.usable + t, SOON_MS, {
    timeout: 60_000,
  });
  const click = await clickOption(page, target);
  await run.context.close();
  return click;
}

async function profileRun(browser, profile) {
  const loads = [];
  const firsts = []; // each fresh load's first click
  let walked = null;
  for (let i = 0; i < RUNS; i++) {
    const last = i === RUNS - 1;
    const { result, run, first } = await measureLoad(browser, profile, last);
    loads.push(result);
    if (first) firsts.push(first);
    if (last) walked = run;
  }
  const soon = [];
  for (const target of SOON_TARGETS) {
    const click = await soonClick(browser, profile, target);
    if (click && !click.missing) soon.push(click);
  }
  const { page, cdp, issues, context } = walked;
  const walkClicks = await walk(page);
  if (walkClicks[0]) firsts.push(walkClicks[0]);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  await context.close();
  const clicks = [...firsts.slice(0, -1), ...walkClicks];
  const ms = clicks.map((c) => c.ms).filter((x) => x !== null);
  const events = clicks.map((c) => c.event);
  const pick = (k) => median(loads.map((l) => l[k]).filter((x) => x !== null));
  const out = {};
  for (const k of Object.keys(loads[0]))
    out[k] = typeof loads[0][k] === 'boolean' ? loads.every((l) => l[k]) : pick(k);
  // A long-task gate holds for every load, not only the median one.
  out.idleLongTasks = Math.max(...loads.map((l) => l.idleLongTasks));
  return {
    ...out,
    clicks: clicks.length,
    clicksTimedOut: clicks.filter((c) => c.ms === null).length,
    eventP95Ms: pct(events, 95),
    eventMedianMs: median(events),
    eventMaxMs: Math.max(...events),
    firstClickEventMs: Math.max(...firsts.map((c) => c.event)),
    soonClickEventMs: Math.max(...soon.map((c) => c.event)),
    soonClicks: soon.map((c) => ({ action: c.action, event: c.event, ms: c.ms })),
    firstClicks: firsts.map((c) => ({ action: c.action, event: c.event, ms: c.ms })),
    clickP95Ms: pct(ms, 95),
    clickMedianMs: median(ms),
    slowestClicks: [...clicks].sort((a, b) => b.event - a.event).slice(0, 3),
    clickLog: clicks,
    heapMB: heap.usedSize / 1024 / 1024,
    consoleIssues: issues.app.length,
    consoleLines: issues.app.slice(0, 20),
    stubbed503Lines: issues.stubbed,
    loads,
  };
}

function report(results) {
  const lines = [
    '| Metric | Profile | Value | Gate | 75 % target | |',
    '|---|---|---|---|---|---|',
  ];
  let failed = false;
  for (const [metric, dGate, mGate, unit] of GATES) {
    for (const profile of Object.keys(results)) {
      const gate = profile === 'desktop' ? dGate : mGate;
      if (gate === null) continue;
      const value = results[profile][metric];
      const ok = value !== null && value <= gate;
      const target = gate === 0 ? 0 : gate * 0.75;
      failed ||= !ok;
      lines.push(
        `| ${metric} | ${profile} | ${round(value, 1)} ${unit} | ≤ ${gate} | ≤ ${round(target, 1)} | ${
          !ok ? 'FAIL' : value <= target ? 'ok' : 'tight'
        } |`,
      );
    }
  }
  console.log(lines.join('\n'));
  for (const [profile, r] of Object.entries(results)) {
    console.log(
      `\n${profile}: ${round(r.requestsBeforeUsable)} requests before usable, ${round(r.totalTransferKB)} KB in all, FCP ${round(r.fcpMs)} ms, band ${round(r.bandFps, 1)} fps, cloud ${round(r.cloudFps, 1)} fps (worker ${r.cloudWorker}, open ${r.cloudOpen}), ${r.stubbed503Lines} stubbed-503 lines`,
    );
    console.log(
      `  ${r.clicks} clicks: Event Timing median ${round(r.eventMedianMs)} ms, max ${round(r.eventMaxMs)} ms, first click on a fresh page up to ${round(r.firstClickEventMs)} ms; frames median ${round(r.clickMedianMs)} ms (${r.clicksTimedOut} timed out)`,
    );
    console.log(
      `  slowest clicks (Event Timing / frames): ${r.slowestClicks.map((c) => `${c.action} ${round(c.event)} / ${round(c.ms)} ms`).join(', ')}`,
    );
    for (const line of r.consoleLines) console.log(`  console ${line}`);
  }
  return failed;
}

const chromium = await loadPlaywright();
const server = await ensureServer();
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
const results = {};
// One unmeasured load of a plain page first: a cold browser's first navigation (process and GPU
// start-up) is not the page's cost. Not of the page itself: what the page is first to start in a
// browser (its media stack, a 2D canvas's raster) is its own cost, and a load that pays it shows it.
{
  const warm = await openPage(browser, 'desktop');
  await warm.page.goto('data:text/html,<p>warm</p>', { waitUntil: 'load', timeout: 60_000 });
  await warm.page.waitForTimeout(300);
  await warm.context.close();
}
try {
  for (const profile of PROFILES) results[profile] = await profileRun(browser, profile);
} finally {
  await browser.close();
  server?.kill();
}
if (JSON_OUT) writeFileSync(JSON_OUT, `${JSON.stringify(results, null, 2)}\n`);
process.exitCode = report(results) ? 1 : 0;
