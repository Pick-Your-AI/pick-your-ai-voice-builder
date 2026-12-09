// The flow in the browser, at each profile and theme (app/flow.check.mjs checks the engine side):
// - S-1: words typed before the late data is in are held ("One moment…" on the band) and read
//   once it is: the question they answer comes up.
// - r10 S-4: words the page cannot read without Jev are answered in the band, with the options
//   on screen nearest to them to tap (not the muted status line too), and a tap picks one; "The
//   new Qwen 4, on my own computer." takes Qwen4 35B-A3B from the first screen.
// - S-7: a figure part activated from the keyboard (desktop, where the parts are buttons) moves
//   the focus to the question it reopens.
// - S-5: the guided tour keeps the visitor's build: closing it puts every answer back.
// - r9 S-5: the last pick made from the keyboard moves the focus to the plan's heading, as every
//   earlier pick moves it to the next question's.
// Usage:
//   node scripts/flow-check.mjs                                  starts app/server.mjs if needed
//   node scripts/flow-check.mjs --url http://127.0.0.1:5871/     a server that is already up
import {
  URL_,
  PROFILES,
  ensureServer,
  launch,
  profilesAsked,
  report,
  themesAsked,
} from './ui-lib.mjs';

/* global document, window */
const STUBBED = /\/api\/(tts|stt-token|decide|trace)$/;
const failures = [];
const server = await ensureServer();
const browser = await launch();
const stepsNow = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#rail .st-b')]
      .filter((b) => b.offsetParent)
      .map((b) => b.innerText.replace(/\s+/g, ' ').trim()),
  );
async function tap(page, action) {
  await page.locator(`#rail [data-action="${action}"]`).filter({ visible: true }).first().click();
  await page.waitForTimeout(600);
}
try {
  for (const profile of profilesAsked())
    for (const theme of themesAsked()) {
      const at = `${profile} ${theme}`;
      const context = await browser.newContext({ ...PROFILES[profile], colorScheme: theme });
      // The late data waits until the check lets it in (S-1).
      await context.addInitScript(() => {
        let release;
        globalThis.__lateGate = new Promise((r) => (release = r));
        globalThis.__lateOpen = () => release();
        const fetch0 = window.fetch;
        window.fetch = async (input, init) => {
          const url = String(input?.url ?? input);
          if (globalThis.__vbLateFile?.url && url.endsWith(globalThis.__vbLateFile.url))
            await globalThis.__lateGate;
          return fetch0(input, init);
        };
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(STUBBED, (r) => r.fulfill({ status: 503, body: '{}' }));
      await page.goto(URL_, { waitUntil: 'load', timeout: 60_000 });
      await page.waitForSelector('.rg:not(.leaving) .rt[data-action^="set:"]', { timeout: 60_000 });

      // S-1
      await page.fill('#type-input', 'Qwen models');
      await page.press('#type-input', 'Enter');
      await page.waitForTimeout(400);
      const held = await page.evaluate(() => document.getElementById('orb')?.innerText ?? '');
      if (!/One moment/.test(held)) failures.push(`${at}: early words not held ("${held}")`);
      await page.evaluate(() => globalThis.__lateOpen());
      try {
        await page.waitForFunction(
          () =>
            [...document.querySelectorAll('#rail .rg:not(.leaving) .rg-q')].some(
              (h) => h.offsetParent && /Qwen/.test(h.textContent),
            ),
          null,
          { timeout: 15_000 },
        );
      } catch {
        failures.push(`${at}: early "Qwen models" never read once the data was in`);
      }

      // r10 S-4
      await page.click('#reset');
      await page.waitForTimeout(600);
      await page.fill('#type-input', 'asdfgh qwerty');
      await page.press('#type-input', 'Enter');
      const near = page.locator('#orb .orb-choices:not([hidden]) .orb-choice');
      try {
        await near.first().waitFor({ state: 'visible', timeout: 10_000 });
        const band = await page.evaluate(() => ({
          text: document.querySelector('#orb .orb-shown')?.textContent ?? '',
          note: document.getElementById('reader-note')?.textContent ?? '',
        }));
        if (!/can't read whole sentences/.test(band.text))
          failures.push(`${at}: the reader's fallback is not in the band ("${band.text}")`);
        if (band.note)
          failures.push(`${at}: the fallback is also the status line ("${band.note}")`);
        const label = ((await near.first().textContent()) ?? '').trim();
        await near.first().click();
        await page.waitForTimeout(900);
        const steps = await stepsNow(page);
        if (!steps.some((s) => s.includes(label.split(' ')[0])))
          failures.push(`${at}: tapping "${label}" in the band picked nothing (${steps})`);
        if (await near.count()) failures.push(`${at}: the band's options stay after a tap`);
      } catch {
        failures.push(`${at}: "asdfgh qwerty" got no options to tap in the band`);
      }
      await page.click('#reset');
      await page.waitForTimeout(600);
      await page.fill('#type-input', 'The new Qwen 4, on my own computer.');
      await page.press('#type-input', 'Enter');
      await page
        .waitForFunction(
          () =>
            [...document.querySelectorAll('#rail .st-b')].some(
              (b) => b.offsetParent && /Qwen4 35B/.test(b.textContent),
            ),
          null,
          { timeout: 10_000 },
        )
        .catch(async () =>
          failures.push(
            `${at}: "The new Qwen 4 …" did not take Qwen4 35B-A3B (${await stepsNow(page)})`,
          ),
        );

      // A build to keep: gpt-oss 120b on a MacBook Pro, from code.
      await page.click('#reset');
      await page.waitForTimeout(600);
      for (const a of ['set:family:openai', 'set:model:gptoss120', 'set:hw:m5max'])
        await tap(page, a).catch(() => failures.push(`${at}: ${a} not on screen`));
      // r9 S-5: the plan's heading takes the focus.
      const last = page.locator('#rail [data-action="set:usage:api"]').filter({ visible: true });
      await last
        .first()
        .focus()
        .then(() => page.keyboard.press('Enter'))
        .catch(() => failures.push(`${at}: set:usage:api not on screen`));
      await page.waitForTimeout(1200);
      const planFocus = await page.evaluate(() => ({
        head: Boolean(document.activeElement?.matches('.rg[data-slot="complete"] .rs-title')),
        at: `${document.activeElement?.tagName} ${(document.activeElement?.textContent ?? '').trim().slice(0, 30)}`,
      }));
      if (!planFocus.head)
        failures.push(`${at}: the plan came with the focus on ${planFocus.at}, not its heading`);
      const before = await stepsNow(page);

      // S-7 (the parts are buttons on desktop)
      const slot = await page.evaluate(() => {
        const g = [...document.querySelectorAll('#bench .bench-bay[data-slot]')].find(
          (x) => x.getAttribute('tabindex') === '0' && x.getBoundingClientRect().width > 0,
        );
        g?.focus();
        return g?.dataset.slot ?? null;
      });
      if (slot) {
        await page.keyboard.press('Enter');
        await page.waitForTimeout(900);
        const focus = await page.evaluate(() => ({
          q: document.activeElement?.classList.contains('rg-q'),
          slot: document.activeElement?.closest('[data-slot]')?.dataset.slot,
        }));
        if (!focus.q || focus.slot !== slot)
          failures.push(`${at}: figure part ${slot} left the focus on ${JSON.stringify(focus)}`);
        await page.keyboard.press('Escape');
        await page
          .locator('#rail .st-b[data-action="close"]')
          .first()
          .click()
          .catch(() => {});
        await page.waitForTimeout(600);
      } else if (profile === 'desktop') failures.push(`${at}: no figure part to focus`);
      const kept = await stepsNow(page);

      // S-5
      await page.click('#more-tools');
      await page.waitForTimeout(300);
      await page.click('#tour-start');
      await page.waitForTimeout(2500);
      await page.click('.tour [data-t="exit"]');
      await page.waitForTimeout(1500);
      const after = await stepsNow(page);
      if (JSON.stringify(after) !== JSON.stringify(kept))
        failures.push(`${at}: the tour did not put the build back: ${kept} → ${after}`);
      if (!before.length) failures.push(`${at}: no build was made`);
      if (errors.length) failures.push(`${at}: page errors: ${errors.join(' | ')}`);
      await context.close();
    }
} finally {
  await browser.close();
  server?.kill();
}
report(
  failures,
  'early words held and read, figure parts keep the focus, the plan takes the focus, the tour keeps the build',
);
