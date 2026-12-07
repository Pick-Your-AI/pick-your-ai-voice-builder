#!/usr/bin/env node
// Performance gates for the voice builder, measured in headless Chrome over CDP.
//
//   npm run perf                       both profiles, 3 loads each (median), one walk each
//   node scripts/perf.mjs --profile mobile --runs 5 --json out.json
//   node scripts/perf.mjs --url http://127.0.0.1:5321/   measure a server that is already up
//
// Needs Chrome and playwright-core: `npm i --no-save playwright-core`, or point PLAYWRIGHT_CORE at
// its index.mjs (a path or file:// URL). Without --url it starts app/server.mjs on PERF_PORT
// (default 5321) unless something already answers there. /api/tts, /api/stt-token, /api/decide
// and /api/trace are answered 503 by the harness (no paid call, no recording); talk is never
// pressed.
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
// and on one walk per profile: option click -> next question painted (the click's input timestamp
// to the frame after the rail shows the next question), the JS heap after the walk (after GC), and
// console errors/warnings. Browser "Failed to load resource" lines for the four stubbed endpoints
// are the harness's own 503s and are counted apart.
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
const STUBBED = ['/api/tts', '/api/stt-token', '/api/decide', '/api/trace'];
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
  ['tbtMs', 100, 300, 'ms'],
  ['clickP95Ms', 100, 200, 'ms'],
  ['idleLongTasks', 0, 2, ''],
  ['bandP95Ms', 20, null, 'ms'],
  ['cloudP95Ms', 20, null, 'ms'],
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
  const P = (window.__perf = { lt: [], lcp: [], fcp: null, usable: null, raf: [] });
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
  // Options on screen: laid out, enabled, not in a group the rail is animating out.
  window.__live = (sel) =>
    [...document.querySelectorAll(sel)].filter(
      (el) => el.offsetParent !== null && !el.disabled && !el.closest('.leaving, [hidden]'),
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
  if (!keepOpen) await run.context.close();
  return { result, run };
}

// One option click: input timestamp -> the frame after the rail shows a different question.
async function clickOption(page, action) {
  await page.mouse.move(1, 1); // no hover popover over the option
  const point = await page.evaluate(
    ([selector, action]) => {
      const el = window.__live(selector).find((b) => b.dataset.action === action);
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (document.elementFromPoint(x, y)?.closest('.rt') !== el) return null;
      const sig = () =>
        window
          .__live(selector)
          .map((b) => b.dataset.action)
          .join(',');
      const before = sig();
      window.__click = new Promise((resolve) => {
        document.addEventListener(
          'click',
          (e) => {
            const t0 = e.timeStamp;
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
      return { x, y };
    },
    [OPTION, action],
  );
  if (!point) throw new Error(`${action} is covered`);
  await page.mouse.click(point.x, point.y);
  const ms = await page.evaluate(() => window.__click);
  // The previous question animates out; the next pick waits until it is gone.
  await page.waitForFunction(() => !document.querySelector('.leaving'), null, { timeout: 5000 });
  return ms;
}

const liveOptions = (page) =>
  page.evaluate((selector) => window.__live(selector).map((b) => b.dataset.action), OPTION);

async function walkPath(page, pick, clicks) {
  for (let step = 0; step < 15; step++) {
    const options = await liveOptions(page);
    if (!options.length) return;
    const action = options[Math.min(pick, options.length - 1)];
    clicks.push({ action, ms: await clickOption(page, action) });
    await page.waitForTimeout(150);
  }
}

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
  return clicks;
}

async function profileRun(browser, profile) {
  const loads = [];
  let walked = null;
  for (let i = 0; i < RUNS; i++) {
    const last = i === RUNS - 1;
    const { result, run } = await measureLoad(browser, profile, last);
    loads.push(result);
    if (last) walked = run;
  }
  const { page, cdp, issues, context } = walked;
  const clicks = await walk(page);
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  await context.close();
  const ms = clicks.map((c) => c.ms).filter((x) => x !== null);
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
    clickP95Ms: pct(ms, 95),
    clickMedianMs: median(ms),
    slowestClicks: [...clicks].sort((a, b) => (b.ms ?? 1e9) - (a.ms ?? 1e9)).slice(0, 3),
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
      `\n${profile}: ${round(r.requestsBeforeUsable)} requests before usable, ${round(r.totalTransferKB)} KB in all, FCP ${round(r.fcpMs)} ms, band ${round(r.bandFps, 1)} fps, cloud ${round(r.cloudFps, 1)} fps (worker ${r.cloudWorker}, open ${r.cloudOpen}), ${r.clicks} clicks (${r.clicksTimedOut} timed out, median ${round(r.clickMedianMs)} ms), ${r.stubbed503Lines} stubbed-503 lines`,
    );
    console.log(
      `  slowest clicks: ${r.slowestClicks.map((c) => `${c.action} ${round(c.ms)} ms`).join(', ')}`,
    );
    for (const line of r.consoleLines) console.log(`  console ${line}`);
  }
  return failed;
}

const chromium = await loadPlaywright();
const server = await ensureServer();
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
const results = {};
// One unmeasured load first: a cold browser's first navigation (process and GPU start-up) is not the
// page's cost.
{
  const warm = await openPage(browser, 'desktop');
  await warm.page.goto(URL_, { waitUntil: 'load', timeout: 60_000 });
  await warm.page.waitForFunction(() => window.__perf.usable !== null, null, { timeout: 60_000 });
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
