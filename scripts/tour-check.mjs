#!/usr/bin/env node
// Plays the guided tour (?tour=1) at 1440×900 and 390×844 and checks every step once it has done
// its clicks and its ring has settled:
//
//   covers   the tour card never covers what the step points at (the ringed part).
//   reads    nor the speed gauge (#speedo), any word of the part the step points at (its spot in
//            tour.json, however wide that part is), any word of the reply (#orb) or, on wide
//            screens, of the rail's live question (its step chips, question and options).
//   inside   the card lies whole on screen.
//   ring     the ring runs through no line of words on screen (only round them), and on phones a
//            part of the figure is ringed as the figure's whole card.
//   order    phones: the card reads "Step n of N", the title, the caption, then one row of
//            buttons; nothing of it below the buttons.
//   focus    the focus stays on the tour's own controls while it drives the page: a panel a step
//            opens (Run it) never takes it, so Enter still presses Next (r9 S-6).
//   fit      the ring fits what the part shows (its words and controls): no side of it runs more
//            than FIT_SLACK px past them (r10 V-5: a rail centred in its column, ringed whole).
//   runit    Run it, opened by the tour and too tall for its sheet, shows its command's first
//            lines on its first page, never only its heading (r10 V-6).
//
//   npm run tour:check
//   node scripts/tour-check.mjs --profile mobile --theme light
//   node scripts/tour-check.mjs --url http://127.0.0.1:5871/   a server that is already up
//   --shots <dir>                                             a screenshot of every step
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureServer, launch, openPage, opt, profilesAsked, report } from './ui-lib.mjs';

const STEPS = JSON.parse(readFileSync(new URL('../app/tour.json', import.meta.url), 'utf8')).steps;
const FIT_SLACK = 32; // tour.js SPOT_SLACK (24 px) and a few px of rounding

const shots = opt('shots', null);
if (shots) mkdirSync(shots, { recursive: true });
const themes = opt('theme', 'dark').split(',');
/* global document, innerHeight, innerWidth, NodeFilter, getComputedStyle, HTMLElement */
/**
 * The step on screen: its number, the card's and the target's boxes, the gauge's box, the boxes
 * of the words of the part the step points at (its first spot selector on screen, as tour.js
 * picks it) and of the reply, and the card's reading order.
 */
function stepNow(spot = []) {
  const card = document.querySelector('.tour');
  if (!card) return null;
  const RING_PAD = 6; // tour.js draws the ring this far outside the part
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  const nameOf = (el) =>
    el
      ? `${el.tagName.toLowerCase()}${el.classList[0] ? `.${el.classList[0]}` : ''} "${(el.getAttribute('aria-label') ?? el.textContent).trim().slice(0, 30)}"`
      : 'nothing';
  // A part without a box of its own (display: contents, as #speedo is): the union of its parts.
  const unionOf = (el) => {
    const r = el?.getBoundingClientRect();
    if (!r) return null;
    if (r.width && r.height) return box(el);
    const parts = [...el.children].map(unionOf).filter(Boolean);
    return parts.length
      ? {
          left: Math.min(...parts.map((p) => p.left)),
          top: Math.min(...parts.map((p) => p.top)),
          right: Math.max(...parts.map((p) => p.right)),
          bottom: Math.max(...parts.map((p) => p.bottom)),
        }
      : null;
  };
  const target = spot
    .map((s) => document.querySelector(s))
    .find((el) => el && unionOf(el) && !el.closest('[hidden]'));
  // The words of the part pointed at, and the reply (#orb): neither ever under the card. Wide
  // screens: nor the rail's live question (its step chips, the question, its options, r8 V-2).
  const words = [];
  const rail =
    innerWidth >= 1200
      ? document.querySelectorAll(
          '#rail .rail-steps, #rail .rg:not(.leaving):not([hidden]), #rail .rail-next',
        )
      : [];
  for (const el of [target, document.getElementById('orb'), ...rail]) {
    if (!el) continue;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.data.trim() || getComputedStyle(n.parentElement).visibility === 'hidden') continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects())
        if (r.width && r.height)
          words.push({
            text: n.data.trim().slice(0, 24),
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
          });
    }
  }
  const ring = document.querySelector('.tour-ring:not([hidden])');
  // ring: the lines of words on screen the ring runs through, part inside it and part out (r9
  // V-2: across the chips and the plan's title), the tour's own card aside.
  const cut = [];
  if (ring) {
    const o = ring.getBoundingClientRect();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement;
      if (!n.data.trim() || card.contains(host) || host.closest('[hidden], .leaving')) continue;
      const s = getComputedStyle(host);
      if (s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        if (!r.width || !r.height || r.bottom <= 0 || r.top >= innerHeight) continue;
        const across =
          Math.max(0, Math.min(r.right, o.right) - Math.max(r.left, o.left)) *
          Math.max(0, Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top));
        if (across <= 1 || across >= r.width * r.height - 1) continue;
        // Words read on screen only: not clipped away (screen-reader text) nor under another part.
        const x = Math.min(innerWidth - 1, Math.max(0, (r.left + r.right) / 2));
        const y = Math.min(innerHeight - 1, Math.max(0, (r.top + r.bottom) / 2));
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === host || host.contains(hit)))
          cut.push(n.data.trim().replace(/\s+/g, ' ').slice(0, 30));
      }
    }
  }
  // fit: what the ringed part shows, as one box (its words and controls). A drawing (an SVG part)
  // shows itself whole; the phone's figure card is ringed whole.
  let shows = null;
  if (target instanceof HTMLElement && !(innerWidth <= 600 && spot[0]?.startsWith('#bench '))) {
    const rects = [];
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.data.trim()) continue;
      range.selectNodeContents(n);
      rects.push(...range.getClientRects());
    }
    for (const el of target.querySelectorAll(
      'button, input, select, textarea, a[href], img, svg, canvas, [role="button"], [role="img"]',
    ))
      if (!el.closest('[hidden]') && !el.parentElement?.closest('svg'))
        rects.push(el.getBoundingClientRect());
    const seen = rects.filter((r) => r.width > 1 && r.height > 1);
    if (seen.length)
      shows = {
        left: Math.min(...seen.map((r) => r.left)),
        top: Math.min(...seen.map((r) => r.top)),
        right: Math.max(...seen.map((r) => r.right)),
        bottom: Math.max(...seen.map((r) => r.bottom)),
      };
  }
  // Phones: a part of the figure is ringed as the figure's card, whole (tour.js PHONE_FIGURE).
  const plate = document.querySelector('#bench > .bench-plate');
  const figure = innerWidth <= 600 && spot[0]?.startsWith('#bench ') && plate ? box(plate) : null;
  const shown = (el) => el && !el.hidden && el.getClientRects().length > 0;
  const parts = ['.tour-n', '.tour-t', '.tour-c', '.tour-say', '.tour-note']
    .map((s) => card.querySelector(s))
    .filter(shown);
  const buttons = [...card.querySelectorAll('.tour-ctl > button, .tour-ctl > label')].filter(shown);
  return {
    n: card.querySelector('.tour-n')?.textContent.trim() ?? '',
    title: card.querySelector('.tour-t')?.textContent.trim() ?? '',
    card: box(card),
    target: ring
      ? (({ left, top, right, bottom }) => ({
          left: left + RING_PAD,
          top: top + RING_PAD,
          right: right - RING_PAD,
          bottom: bottom - RING_PAD,
        }))(box(ring))
      : null,
    gauge: unionOf(document.getElementById('speedo')),
    words,
    parts: parts.map((el) => ({ cls: el.className, ...box(el) })),
    buttons: buttons.map((el) => ({ text: el.textContent.trim(), ...box(el) })),
    view: { width: innerWidth, height: innerHeight },
    cut,
    figure,
    shows,
    // runit: Run it open and paged, the page it shows: its number and how many of its command's
    // lines it holds.
    runit: (() => {
      const lab = document.querySelector('#lab[data-mode="launch"]:not([hidden])');
      const nav = lab?.querySelector('.lab-pager:not([hidden])');
      if (!nav) return null;
      return {
        page: nav.querySelector('.lab-pg-n')?.textContent.trim() ?? '',
        lines: [...lab.querySelectorAll('.lab-ln')].filter(shown).length,
      };
    })(),
    // focus: what holds the focus when it is off the tour's card.
    focus: card.contains(document.activeElement) ? null : nameOf(document.activeElement),
  };
}

/** Wait until the step reads `n` and its ring (if any) has stopped moving. */
async function settleStep(page, n, spot) {
  await page.waitForFunction(
    (want) => document.querySelector('.tour .tour-n')?.textContent.includes(want),
    n,
    { timeout: 20_000 },
  );
  let last = '';
  for (let tries = 0; tries < 40; tries++) {
    await page.waitForTimeout(250);
    const s = await page.evaluate(stepNow, spot);
    const key = JSON.stringify([s?.card, s?.target, s?.title]);
    if (key === last && s?.title !== 'One moment…') return s;
    last = key;
  }
  return page.evaluate(stepNow, spot);
}

const area = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

const failures = [];
const server = await ensureServer();
const browser = await launch();
let steps = 0;
try {
  for (const profile of profilesAsked())
    for (const theme of themes) {
      let opened;
      try {
        opened = await openPage(browser, profile, theme, { query: '?tour=1' });
      } catch (error) {
        failures.push(`${profile} ${theme}: ${error.message}`);
        continue;
      }
      const { context, page, errors } = opened;
      try {
        await page.waitForSelector('.tour', { timeout: 20_000 });
        const total = Number((await page.textContent('.tour .tour-n')).match(/of (\d+)/)?.[1] ?? 0);
        if (!total) failures.push(`${profile} ${theme}: the tour card names no steps`);
        for (let k = 1; k <= total + 1; k++) {
          const end = k > total;
          const s = end
            ? await page.waitForTimeout(800).then(() => page.evaluate(stepNow, []))
            : await settleStep(page, `Step ${k} of ${total}`, STEPS[k - 1]?.spot ?? []);
          const where = `${profile} ${theme} ${end ? 'end card' : `step ${k}`} ("${s.title}")`;
          const at = (b) =>
            `(${Math.round(b.left)},${Math.round(b.top)}-${Math.round(b.right)},${Math.round(b.bottom)})`;
          steps += 1;
          if (!end && !s.target) failures.push(`${where}: nothing is ringed`);
          if (!end && s.focus)
            failures.push(`${where} focus: ${s.focus} holds the focus, not the tour`);
          if (s.target) {
            const over = area(s.card, s.target);
            if (over > 0)
              failures.push(
                `${where} covers: the card ${at(s.card)} covers ${Math.round(over)} px² of the ringed part ${at(s.target)}`,
              );
          }
          // ring: it goes round what it points at, never through a line of words.
          if (s.cut.length)
            failures.push(
              `${where} ring: the ring runs through ${s.cut.length} lines of words ("${s.cut.slice(0, 3).join('", "')}")`,
            );
          const f = s.figure;
          if (
            f &&
            (!s.target ||
              Math.abs(s.target.left - f.left) > 1.5 ||
              Math.abs(s.target.top - f.top) > 1.5 ||
              Math.abs(s.target.right - f.right) > 1.5 ||
              Math.abs(s.target.bottom - f.bottom) > 1.5)
          )
            failures.push(
              `${where} ring: on a phone the figure's card ${at(f)} is ringed, not ${s.target ? at(s.target) : 'nothing'}`,
            );
          // fit: the ring comes in to what the part shows, never round empty room.
          if (s.target && s.shows) {
            const o = s.target;
            const room = {
              left: s.shows.left - o.left,
              top: s.shows.top - o.top,
              right: o.right - s.shows.right,
              bottom: o.bottom - s.shows.bottom,
            };
            const loose = Object.entries(room).filter(([, px]) => px > FIT_SLACK);
            if (loose.length)
              failures.push(
                `${where} fit: the ring ${at(o)} runs past what the part shows ${at(s.shows)} (${loose.map(([side, px]) => `${side} ${Math.round(px)} px`).join(', ')})`,
              );
          }
          if (s.runit && /^1 of/.test(s.runit.page) && !s.runit.lines)
            failures.push(
              `${where} runit: Run it's page ${s.runit.page} shows none of its command, only what leads to it`,
            );
          // The gauge's reading and the words pointed at stay readable (a pixel's slack).
          if (s.gauge && area(s.card, s.gauge) > 1)
            failures.push(
              `${where} reads: the card ${at(s.card)} covers the speed gauge ${at(s.gauge)}`,
            );
          const hidden = s.words.filter((w) => area(s.card, w) > 1);
          if (hidden.length)
            failures.push(
              `${where} reads: the card ${at(s.card)} covers ${hidden.length} words of the part pointed at or the reply ("${hidden
                .slice(0, 3)
                .map((w) => w.text)
                .join('", "')}")`,
            );
          const c = s.card;
          if (
            c.left < -1 ||
            c.top < -1 ||
            c.right > s.view.width + 1 ||
            c.bottom > s.view.height + 1
          )
            failures.push(`${where} inside: the card runs off the screen`);
          if (profile === 'mobile') {
            for (let i = 1; i < s.parts.length; i++)
              if (s.parts[i].top < s.parts[i - 1].bottom - 1)
                failures.push(`${where} order: ${s.parts[i].cls} sits above ${s.parts[i - 1].cls}`);
            const textBottom = Math.max(...s.parts.map((p) => p.bottom));
            const firstButton = Math.min(...s.buttons.map((b) => b.top));
            if (s.buttons.length && firstButton < textBottom - 1)
              failures.push(`${where} order: the buttons are not below the words`);
            const rows = new Set(s.buttons.map((b) => Math.round(b.top / 8)));
            if (rows.size > 1)
              failures.push(
                `${where} order: the buttons take ${rows.size} rows (${s.buttons.map((b) => b.text).join(', ')})`,
              );
          }
          if (shots)
            await page.screenshot({
              path: join(shots, `tour-${profile}-${theme}-${String(k).padStart(2, '0')}.png`),
            });
          if (end) break;
          // The last step's button is Finish; it shows the end card.
          await page.click('.tour [data-t="next"]');
        }
        if (errors.length) failures.push(`${profile} ${theme} page errors: ${errors.join(' | ')}`);
      } catch (error) {
        failures.push(`${profile} ${theme}: ${error.message.split('\n')[0]}`);
      } finally {
        await context.close();
      }
    }
} finally {
  await browser.close();
  server?.kill();
}
report(
  failures,
  `${steps} tour steps: the card covers nothing it points at, nor the gauge, the words pointed at or the reply, reads in order and keeps the focus`,
);
