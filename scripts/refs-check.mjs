#!/usr/bin/env node
// Walks every route to its plan and checks that what a reply points at is there to see: each
// "… is on screen" / "… are on screen", "… below" and "Open <name>" in the written reply (the
// band's whole text) and in the words shown for it (the voice's line, with its "there's more on
// screen" cue) resolves to a visible element outside the reply itself:
//
//   on screen   the official link → a visible link out of the page; the N questions to ask → a
//               visible "Questions to ask" block; "more" or "a tip" (the voice's cue) → the band's
//               Read more, since the rest waits behind it; replies → the band; anything else → a
//               visible element showing those words.
//   below       a visible element showing those words, lower on the page than the reply.
//   Open X      a visible control (link, button, tab, option) whose text names X.
//
// A wording the guard cannot match to anything fails too, so a new phrasing gets a rule here.
//
//   npm run ui:refs
//   node scripts/refs-check.mjs --route hybrid,team --profile mobile --mode advanced
//   node scripts/refs-check.mjs --url http://127.0.0.1:5871/   a server that is already up
//
// Defaults: every route, desktop and mobile, the dark theme, simple and advanced mode.
import {
  ROUTES,
  ensureServer,
  launch,
  openPage,
  opt,
  profilesAsked,
  report,
  walk,
} from './ui-lib.mjs';

const routes = opt('route', Object.keys(ROUTES).join(',')).split(',');
const themes = opt('theme', 'dark').split(',');
const modes = opt('mode', 'simple,advanced').split(',');
const list = process.argv.includes('--list'); // print every reply walked and what it points at

/* global document, innerHeight, innerWidth, getComputedStyle */
/** In the page: every reference in the reply and the words shown for it, with what it resolved to. */
function inPage() {
  const norm = (s) =>
    String(s ?? '')
      .replace(/[\u00a0\s]+/g, ' ')
      .replace(/[‘’]/g, "'")
      .trim()
      .toLowerCase();
  const band = document.querySelector('.orb');
  const reply = document.querySelector('.orb-reply');
  // The reply and the words shown for it, then the plan's own summary lines ("Open Questions to
  // ask (9) for what to ask the vendor"), which point at the screen too.
  const texts = [
    document.querySelector('.orb-said')?.textContent ?? '',
    document.querySelector('.orb-shown')?.textContent ?? '',
    ...[...document.querySelectorAll('.rg:not(.leaving):not([hidden]) .rs-tx')]
      .filter((el) => el.getClientRects().length)
      .map((el) => el.textContent),
  ];
  const seen = (el) => {
    if (!el?.getClientRects().length) return false;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0)
        return false;
      if (e.hidden || e.inert || e.getAttribute('aria-hidden') === 'true') return false;
    }
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.right > 0 &&
      r.top < innerHeight &&
      r.left < innerWidth
    );
  };
  // Elements outside the reply band, innermost first, whose own text shows `words`.
  const showing = (words, sel = '*') =>
    [...document.body.querySelectorAll(sel)].filter(
      (el) =>
        !band?.contains(el) &&
        norm(el.innerText ?? el.textContent).includes(words) &&
        ![...el.children].some(
          (ch) => norm(ch.innerText ?? ch.textContent).includes(words) && seen(ch),
        ) &&
        seen(el),
    );
  const controls =
    'a[href], button, [role="button"], [role="tab"], [role="link"], [data-action], summary, .rail-link';
  const found = [];
  const add = (kind, words, ok, why) => found.push({ kind, words, ok, why });
  const sentences = new Set(
    texts
      .flatMap((t) => t.split(/(?<=[.!?…])\s+(?=[A-Z"“(])/))
      .map((s) => s.trim())
      .filter(Boolean),
  );
  for (const s of sentences) {
    // "… is on screen", "… are on screen", "… stay on screen"
    for (const m of s.matchAll(/([^.;:!?]*?)\s+(?:is|are|stays?)\s+on screen/gi)) {
      const subject = norm(m[1])
        .replace(/^.*?\b(?:and|but|so|then|that|while)\s+/, '')
        .replace(/^(?:there's|there is|there are)\s+/, '')
        .replace(/^(?:the|a|an|its|your)\s+/, '');
      const words = m[0].trim();
      if (/\b(?:more|tip|tips|rest)$/.test(subject)) {
        const more = document.querySelector('.orb-more');
        add(
          'on screen',
          words,
          seen(more),
          'the band has no Read more: nothing more waits behind it',
        );
      } else if (/^repl(?:y|ies)$/.test(subject))
        add('on screen', words, seen(reply), 'the reply band is hidden');
      else if (/official link|links?$/.test(subject))
        add(
          'on screen',
          words,
          [...document.querySelectorAll('a[href^="http"]')].some(
            (a) => !band?.contains(a) && seen(a),
          ),
          'no link out of the page is visible',
        );
      else if (/questions to ask$/.test(subject))
        add(
          'on screen',
          words,
          showing('questions to ask').length > 0 &&
            showing(norm(subject.replace(/^\d+\s+/, ''))).length > 0,
          'no "Questions to ask" block is visible',
        );
      else if (subject)
        add('on screen', words, showing(subject).length > 0, `nothing visible shows "${subject}"`);
      else add('on screen', words, false, 'no subject the guard can resolve');
    }
    // "… below"
    for (const m of s.matchAll(/([^.;:!?,]*?)\s+below\b/gi)) {
      const subject = norm(m[1])
        .replace(/^.*?\b(?:see|in|on|at|from|under|use|with)\s+/, '')
        .replace(/^(?:the|a|an|its|your)\s+/, '');
      const top = reply?.getBoundingClientRect().bottom ?? 0;
      const ok =
        subject && showing(subject).some((el) => el.getBoundingClientRect().top >= top - 1);
      add('below', m[0].trim(), Boolean(ok), `nothing showing "${subject}" sits below the reply`);
    }
    // "Open <Name>": an imperative, at a sentence's start or after tap/click/then/or/and/to.
    for (const m of s.matchAll(
      /(?:^|[:;]\s+|\b(?:tap|click|then|or|and|to|just)\s+)open\s+(?:the\s+)?["“]?([A-Z][^.;:!?"”]*?)["”]?(?=\s+(?:for|to|and|on|in|at|with|if|when|below|above)\b|[.;:!?,]|$)/g,
    )) {
      const name = norm(m[1]);
      const ok =
        showing(name, controls).length > 0 ||
        [...document.querySelectorAll(controls)].some(
          (el) =>
            !band?.contains(el) && seen(el) && norm(el.innerText ?? el.textContent).includes(name),
        );
      add('open', m[0].trim(), ok, `no visible control is named "${m[1]}"`);
    }
  }
  return { found, reply: texts[0] };
}

const failures = [];
const server = await ensureServer();
const browser = await launch();
let refs = 0;
let screens = 0;
try {
  for (const profile of profilesAsked())
    for (const theme of themes)
      for (const mode of modes)
        for (const route of routes) {
          const where = `${profile} ${theme} ${mode} ${route}`;
          let opened;
          try {
            opened = await openPage(browser, profile, theme, { mode });
          } catch (error) {
            failures.push(`${where}: ${error.message}`);
            continue;
          }
          const { context, page, errors } = opened;
          try {
            // Advanced asks the use step by step (no preset chips) and in its own order: its walk
            // stops listing at the preset and goes on with each question's first option.
            const listed = ROUTES[route];
            const cut = listed.findIndex((a) => a.startsWith('set:use:'));
            const steps = mode === 'advanced' && cut >= 0 ? listed.slice(0, cut) : route;
            const walked = await walk(page, steps, async (i, action) => {
              screens += 1;
              const { found, reply } = await page.evaluate(inPage);
              if (list) console.log(`${where} #${i} (${action}) ${reply}`);
              for (const f of found) {
                refs += 1;
                if (list) console.log(`  ${f.ok ? 'ok  ' : 'FAIL'} ${f.kind}: "${f.words}"`);
                if (!f.ok)
                  failures.push(
                    `${where} #${i} (${action}) "${f.words}": ${f.why}\n      reply: ${reply}`,
                  );
              }
            });
            for (const f of walked.failures) failures.push(`${where} ${f}`);
            if (errors.length) failures.push(`${where} page errors: ${errors.join(' | ')}`);
          } finally {
            await context.close();
          }
        }
} finally {
  await browser.close();
  server?.kill();
}
report(failures, `${screens} screens, ${refs} references to the screen: each one visible`);
