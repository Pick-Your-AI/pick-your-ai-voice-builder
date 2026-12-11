#!/usr/bin/env node
// Browser check of opt-in recording (app/recording.js) in headless Chrome: nothing reaches
// /api/trace before the visitor says yes, one does after; the question comes the first time they
// type, with Yes and No equally prominent and neither preselected, operable by keyboard, without
// making the simple page scroll; No is remembered; withdrawing stops traces and offers deletion.
//
//   npm run check:recording-browser
//   node scripts/recording.browser.mjs --shots <dir>   also save screenshots of the dialog
//
// Needs Chrome and playwright-core (`npm i --no-save playwright-core`, or PLAYWRIGHT_CORE pointing
// at its index.mjs), like scripts/perf.mjs. Starts app/server.mjs on RECORDING_CHECK_PORT (default
// 5323) for the page; every /api/* call the page makes is answered here (a hosted demo with
// opt-in recording, no keys), so nothing is recorded and nothing paid is called.
/* global document, getComputedStyle, innerHeight, innerWidth */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CONSENT_VERSION } from '../app/recording-policy.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.RECORDING_CHECK_PORT || 5323);
const URL_ = `http://127.0.0.1:${PORT}/`;
const SHOTS = process.argv.includes('--shots')
  ? process.argv[process.argv.indexOf('--shots') + 1]
  : null;
// An option in the live rail: rows on their way out are inert and detached a frame later.
const OPTION = '.rg:not(.leaving) .rt[data-action^="set:"]';
// The first option that can be used (visible, enabled, not hidden, leaving or inert), clicked in
// the page so a row that goes while the check looks for it is skipped, not waited on.
function pickFirst(sel) {
  const live = (el) =>
    el.isConnected &&
    !el.closest('[hidden], .leaving, [inert]') &&
    !el.matches(':disabled') &&
    el.getClientRects().length > 0;
  const pick = [...document.querySelectorAll(sel)].find(live);
  pick?.click();
  return Boolean(pick);
}
const CONFIG = {
  mode: 'hosted',
  recording: 'opt-in',
  dictionaryWritable: false,
  stt: false,
  tts: false,
  jev: false,
};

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
  throw new Error('playwright-core not found: `npm i --no-save playwright-core`');
}

async function startServer() {
  const server = spawn(process.execPath, [join(ROOT, 'app', 'server.mjs')], {
    env: { ...process.env, VOICE_DEMO_PORT: String(PORT), VOICE_RECORD_WITHOUT_CONSENT: '' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 200));
    try {
      if ((await fetch(URL_)).ok) return server;
    } catch {
      // not up yet
    }
  }
  server.kill();
  throw new Error(`app/server.mjs did not come up on ${URL_}`);
}

/** A fresh visitor: their own storage, the hosted API answered by the check, every call logged. */
async function visitor(browser, viewport, config = CONFIG) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const calls = [];
  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const { pathname: path, search } = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    if (path === '/api/config') return route.fulfill({ json: config });
    if (path === '/api/dictionary') return route.fallback();
    calls.push({ method: req.method(), path, search, body });
    if (path === '/api/consent') return route.fulfill({ json: { ok: true } });
    if (path === '/api/trace') return route.fulfill({ json: { ok: true, stored: true } });
    if (path.startsWith('/api/session/'))
      return route.fulfill({ json: { ok: true, deleted: { turns: 1, session: 1 } } });
    return route.fulfill({ status: 503, json: { error: 'not in this check' } });
  });
  await page.goto(URL_, { waitUntil: 'load' });
  await page.locator(OPTION).first().waitFor({ state: 'visible', timeout: 30_000 });
  const traces = () => calls.filter((c) => c.path === '/api/trace');
  const clickOption = async () => {
    assert.ok(await page.evaluate(pickFirst, OPTION), 'an option to click is in the rail');
    await page.waitForTimeout(600);
  };
  const type = async (text) => {
    await page.fill('#type-input', text);
    await page.press('#type-input', 'Enter');
  };
  return { context, page, calls, traces, clickOption, type };
}

const dialogOpen = (page) =>
  page.evaluate(() => Boolean(document.querySelector('#recording[open]')));

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

const chromium = await loadPlaywright();
const server = await startServer();
const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
try {
  // 1. Before any answer: clicks are not sent and the question does not interrupt them.
  {
    const v = await visitor(browser, { width: 390, height: 844 });
    await v.clickOption();
    assert.equal(await dialogOpen(v.page), false, 'a click does not ask');
    assert.equal(v.traces().length, 0, 'no trace before consent');

    // 2. Typing asks first, before the turn is sent.
    await v.type('I want to run the new Qwen model at home');
    await v.page.locator('#recording[open]').waitFor();
    assert.equal(v.calls.length, 0, 'nothing sent while the question is open');
    const look = await v.page.evaluate(() => {
      const box = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return {
          w: Math.round(r.width),
          h: Math.round(r.height),
          bg: s.backgroundColor,
          fg: s.color,
          weight: s.fontWeight,
          size: s.fontSize,
          border: s.borderColor,
          pressed: el.getAttribute('aria-pressed'),
        };
      };
      const dialog = document.getElementById('recording');
      const r = dialog.getBoundingClientRect();
      return {
        yes: box(dialog.querySelector('[data-choice="yes"]')),
        no: box(dialog.querySelector('[data-choice="no"]')),
        focus: document.activeElement.id,
        modal: dialog.matches(':modal'),
        label: document.getElementById(dialog.getAttribute('aria-labelledby'))?.textContent,
        fits: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        pageScrolls: document.scrollingElement.scrollHeight > innerHeight + 1,
        simple: document.documentElement.dataset.mode !== 'advanced',
      };
    });
    assert.ok(look.modal, 'a modal dialog');
    assert.equal(look.label, 'Help improve the demo');
    assert.equal(look.focus, 'rec-title', 'focus on the title: neither answer preselected');
    assert.deepEqual(look.yes, look.no, 'Yes and No look the same');
    assert.ok(look.yes.h >= 24 && look.yes.w >= 24, 'targets of at least 24 px (WCAG 2.5.8)');
    assert.ok(
      look.simple && look.fits && !look.pageScrolls,
      'fits the phone; the page does not scroll',
    );
    await shot(v.page, 'recording-ask-phone');

    // 3. Keyboard: Tab to No, Enter. Nothing is sent, and No is remembered.
    await v.page.keyboard.press('Tab');
    assert.equal(await v.page.evaluate(() => document.activeElement.dataset.choice), 'yes');
    await v.page.keyboard.press('Tab');
    assert.equal(await v.page.evaluate(() => document.activeElement.dataset.choice), 'no');
    await v.page.keyboard.press('Enter');
    assert.equal(await dialogOpen(v.page), false);
    await v.clickOption();
    assert.equal(v.traces().length, 0, 'No: no trace');
    assert.equal(v.calls.filter((c) => c.path === '/api/consent').length, 0);
    await v.page.reload({ waitUntil: 'load' });
    await v.page.locator(OPTION).first().waitFor({ state: 'visible' });
    await v.type('hello');
    await v.page.waitForTimeout(400);
    assert.equal(await dialogOpen(v.page), false, 'the answer is remembered');
    await v.context.close();
  }
  console.log('ok   no /api/trace before consent; asked on first typing; No is remembered');

  // 4. Yes: consent first, then the turns, with what was shown and spoken.
  {
    const v = await visitor(browser, { width: 1440, height: 900 });
    await v.type('hello');
    await v.page.locator('#recording[open]').waitFor();
    await shot(v.page, 'recording-ask-desktop');
    await v.page.keyboard.press('Tab');
    await v.page.keyboard.press('Enter');
    await v.page.waitForFunction(() => !document.querySelector('#recording[open]'));
    const [consent] = v.calls;
    assert.equal(consent.path, '/api/consent');
    assert.equal(consent.body.granted, true);
    assert.match(consent.body.session, /^[0-9a-f-]{36}$/);
    assert.equal(v.traces().length, 0, 'no turn yet (typing without Jev changes nothing)');
    await v.clickOption();
    const [trace] = v.traces();
    assert.ok(trace, 'a trace after consent');
    assert.equal(trace.body.sid, consent.body.session);
    assert.equal(trace.body.type, 'turn');
    assert.ok(Number.isSafeInteger(trace.body.seq) && trace.body.seq > 2 ** 31);
    assert.equal(trace.body.input.kind, 'click');
    assert.ok('reply' in trace.body && 'spoken' in trace.body && 'step' in trace.body);

    // Two tabs with the same consent each send a turn without sharing a counter.
    const tab = await v.context.newPage();
    await tab.goto(URL_, { waitUntil: 'load' });
    await tab.locator(OPTION).first().waitFor({ state: 'visible' });
    const start = v.traces().length;
    const traceResponse = (page) =>
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/trace');
    const [first, second] = await Promise.all([
      traceResponse(v.page),
      traceResponse(tab),
      v.clickOption(),
      tab.evaluate(pickFirst, OPTION).then((clicked) => assert.ok(clicked)),
    ]);
    assert.equal(first.status(), 200);
    assert.equal(second.status(), 200);
    const [a, b] = v
      .traces()
      .slice(start)
      .map(({ body }) => body);
    assert.equal(a.sid, trace.body.sid);
    assert.equal(b.sid, trace.body.sid);
    assert.notEqual(a.seq, b.seq);
    await tab.close();

    // 5. More → Recording and privacy: No withdraws at once and offers deletion.
    await v.page.click('#more-tools');
    await v.page.click('#recording-settings');
    await v.page.locator('#recording[open]').waitFor();
    assert.equal(
      await v.page.getAttribute('#recording [data-choice="yes"]', 'aria-pressed'),
      'true',
    );
    await shot(v.page, 'recording-settings');
    await v.page.click('#recording [data-choice="no"]');
    await v.page.waitForFunction(() => document.activeElement?.dataset.act === 'delete', null, {
      timeout: 5000,
    });
    const withdraw = v.calls.find((c) => c.path === '/api/consent' && c.body.granted === false);
    assert.equal(withdraw?.body.session, consent.body.session);
    await shot(v.page, 'recording-withdrawn');
    await v.page.keyboard.press('Enter');
    await v.page.waitForFunction(() =>
      document.querySelector('#recording .rec-state')?.textContent.startsWith('Deleted'),
    );
    const del = v.calls.find((c) => c.method === 'DELETE');
    assert.equal(del.path, `/api/session/${consent.body.session}`);
    await v.page.click('#recording [data-act="close"]');
    const before = v.traces().length;
    await v.clickOption();
    assert.equal(v.traces().length, before, 'withdrawn: no more traces');

    await v.page.evaluate(
      ({ id, version }) =>
        localStorage.setItem(
          'vb.recording',
          JSON.stringify({ id, choice: 'yes', version, expiresAt: Date.now() - 1000 }),
        ),
      { id: consent.body.session, version: CONSENT_VERSION },
    );
    await v.page.reload({ waitUntil: 'load' });
    await v.page.locator(OPTION).first().waitFor({ state: 'visible' });
    const startRenewal = v.calls.length;
    await v.type('hello');
    await v.page.locator('#recording[open] [data-choice="yes"]').click();
    await v.page.waitForFunction(() => !document.querySelector('#recording[open]'));
    const renewal = v.calls.slice(startRenewal).find(({ path }) => path === '/api/consent');
    assert.equal(renewal?.body.granted, true);
    assert.notEqual(renewal.body.session, consent.body.session, 'expired consent gets a fresh ID');
    await v.context.close();
  }
  console.log('ok   concurrent tabs, withdrawal, deletion, and fresh opt-in after expiry');

  {
    const v = await visitor(browser, { width: 1100, height: 900 });
    const delayed = Promise.withResolvers();
    await v.context.route('**/api/consent', async (route) => {
      if (route.request().postDataJSON().granted) await delayed.promise;
      await route.fulfill({ json: { ok: true } });
    });
    const consentRequest = (granted) =>
      v.page.waitForRequest(
        (req) =>
          new URL(req.url()).pathname === '/api/consent' && req.postDataJSON().granted === granted,
      );
    try {
      await v.type('hello');
      const grant = consentRequest(true);
      await v.page.locator('#recording[open] [data-choice="yes"]').click();
      const requested = (await grant).postDataJSON();
      await v.page.keyboard.press('Escape');
      await v.page.locator('#recording[open]').waitFor({ state: 'hidden' });
      const chosen = () =>
        v.page.evaluate(() => JSON.parse(localStorage.getItem('vb.recording')).choice);
      assert.equal(await chosen(), 'no');

      const withdrawal = consentRequest(false);
      delayed.resolve();
      assert.equal((await withdrawal).postDataJSON().session, requested.session);
      await v.clickOption();
      assert.equal(await chosen(), 'no');
      assert.equal(v.traces().length, 0, 'a cancelled grant never enables recording');
    } finally {
      delayed.resolve();
      await v.context.close();
    }
  }
  console.log('ok   Escape cancels a pending grant and withdraws its server-side consent');

  {
    const v = await visitor(browser, { width: 1100, height: 900 }, { ...CONFIG, jev: true });
    await v.type('sort ambient observations');
    const failure = v.page.waitForRequest((req) => {
      return new URL(req.url()).pathname === '/api/trace' && req.postDataJSON().type === 'error';
    });
    await v.page.locator('#recording[open] [data-choice="yes"]').click();
    const trace = (await failure).postDataJSON();
    assert.equal(typeof trace.step, 'string', 'a failed attempt includes the question on screen');
    assert.equal(trace.input.kind, 'typed');
    assert.equal(trace.input.text, 'sort ambient observations');
    await v.context.close();
  }
  console.log('ok   recording a failed attempt preserves its question and input');

  {
    const v = await visitor(browser, { width: 1100, height: 900 }, { ...CONFIG, jev: true });
    const delayed = Promise.withResolvers();
    const sent = [];
    await v.context.route('**/api/decide', (route) =>
      route.fulfill({
        json: {
          model: 'fixture',
          ms: 1,
          answers: { intent_more_detail: { type: 'noul', noul: 1 } },
        },
      }),
    );
    await v.context.route('**/api/trace', async (route) => {
      const trace = route.request().postDataJSON();
      sent.push(trace);
      if (trace.type === 'turn') await delayed.promise;
      await route.fulfill({ json: { ok: true, stored: true } });
    });
    try {
      await v.type('sort ambient observations');
      await v.page.locator('#recording[open] [data-choice="yes"]').click();
      await v.page.waitForFunction(() =>
        document.querySelector('#latency')?.textContent.startsWith('Last turn:'),
      );
      assert.deepEqual(
        sent.map((trace) => trace.type),
        ['turn'],
      );
      const timing = v.page.waitForRequest(
        (req) =>
          new URL(req.url()).pathname === '/api/trace' && req.postDataJSON().type === 'timing',
      );
      delayed.resolve();
      assert.equal((await timing).postDataJSON().ref, sent[0].seq);
    } finally {
      delayed.resolve();
      await v.context.close();
    }
  }
  console.log('ok   timings wait for their exact turn to be stored');

  {
    const v = await visitor(
      browser,
      { width: 1100, height: 900 },
      { ...CONFIG, mode: 'local', recording: true },
    );
    await v.clickOption();
    const [trace] = v.traces();
    assert.ok(trace?.body.session);
    assert.equal(trace.body.sid, undefined);
    await v.page.click('#more-tools');
    await v.page.click('#recording-settings');
    await v.page.getByRole('button', { name: 'Delete this conversation' }).click();
    await v.page
      .getByText('Deleted: 1 saved record. Local development saves each new turn.')
      .waitFor();
    const deletion = v.calls.find((call) => call.method === 'DELETE');
    assert.equal(deletion.path, `/api/session/${trace.body.session}`);
    assert.equal(deletion.search, '?conversation=1');
    await v.context.close();
  }
  console.log('ok   local override can delete its current recording file without a consent ID');
} finally {
  await browser.close();
  server.kill();
}
