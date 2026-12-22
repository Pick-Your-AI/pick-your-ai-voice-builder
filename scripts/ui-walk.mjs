#!/usr/bin/env node
// Walks every route to its plan at 1440×900 and 390×844, dark and light, and checks every screen
// on the way for the classes of visual fault the blind reviews keep finding:
//
//   contrast  every control's edge (its border, ring or fill) is ≥ 3:1 against what is behind it
//             (WCAG 1.4.11): text inputs, option tiles, chips, tabs, buttons. Disabled controls
//             and controls drawn as text alone (links, icon buttons) are exempt. A field's
//             placeholder is text: ≥ 4.5:1 against the field (WCAG 1.4.3, r9 V-3).
//   clip      no control is cut: each one on screen lies whole inside the viewport and inside every
//             box that clips it (a scroll box it can be scrolled into view in does not count); no
//             line of text runs out of the box that clips it either (a card's cost line past its
//             edge, an ellipsis).
//   cover     no control is under something else: the point at its centre hits the control.
//   scroll    the page itself never scrolls, either way; no box in it scrolls sideways (an
//             overflow-x auto or scroll box wider inside than out: a row of tabs that scrolls).
//   labels    the figure's labels (callout boxes, "Fig. 1", the speed gauge and its card) never
//             overlap each other, and never sit on a drawn part (the plate under everything and
//             the empty bays do not count); a callout is one or two lines and stands clear of
//             every part, the plate and thin lines included.
//   status    "Voice is unavailable" shows at most once, in the muted status colour, never as
//             an error; the More menu then says Voice unavailable.
//   repeats   no two ways on that do the same: a Back link to a panel (or the shortlist) the
//             plan's own "Choose another" reopens; "Back to my build" beside "Keep <pick>" on a
//             step reopened from the step bar.
//   figure    the drawing keeps its scale from screen to screen while the layout it is drawn in
//             stays the same (the phone's strip, its thin strip for long lists, the result).
//   type      every word on screen is at least 12 px as drawn (the figure's SVG text scaled); a
//             word engraved on a drawn part's face at least 10 px.
//   shape     a round control is a circle, not an oval; a question's (i) sits centred on the
//             line of words it ends.
//   brief     a value (a plan's row, a price on a card or a row) runs to at most BRIEF_MAX
//             characters unless a popover holds its qualifiers (a source or details button).
//   mic       the mic's state is in the Talk button: no words of their own beside it.
//   twice     no control or list row says the same words twice in a row ("by Alibaba").
//   words     no line breaks inside a word; no number stands alone on a last line.
//   counts    each of the opening's counts shows once (on its cluster or in the caption).
//   placeholder  a field's placeholder fits it whole; the typing field's example names an option
//             on screen (not one of another price band, kind tab or page).
//   live      the reply's live line says what the reply shows (the short spoken line).
//   done      a question of several answers with one chosen goes on by a solid Done button.
//   focus     after a pick the question's kind tabs are at most 5 Tab presses away.
//   band      no panel lies over the dock; the lab and the capacity map not over the reply band.
//   gauge     the speedometer's dial as painted (strokes and words included) lies whole inside
//             its own box and above the reply band, is never cut (by the viewport or a box that
//             clips it) nor covered; wide screens: a panel opened beside the figure leaves it in
//             sight.
//   track     a slider's track takes most of its row.
//   pages     simple mode: a question takes one page (S-1): no "1 of n" past 1 and no More; a
//             long list goes on by its "Other … (n)" card instead.
//   plan      all plan facts and actions are reachable by paging or opening more facts on phones.
//   members   on a phone, More keeps the model controls reachable in Advanced mode.
//   hover     every :hover rule of the page's stylesheets is inside @media (hover: hover): a tap
//             leaves nothing lit (V-3). Read once per run.
//   other     "Other … (n)" is a button, never an option of its group, with its options' height
//             and gap; no two groups on screen share a name (V-1, S-6).
//   chips     the build's own chips (route, model, machine …) never fold behind "+n" (S-3).
//   sources   a source button never starts a line alone, apart from its words (V-4).
//   callouts  a figure label's line never ends on "the", "from" and the like, and a bracket
//             opens and closes on one line (V-7).
//   empty     the opening and a plan leave no more than 30% of the screen empty above the dock
//             (V-6).
//   dialwords no word of the speedometer's dial touches one of its strokes (the ring, a tick, a
//             needle): "usable min" and the tick numbers stand clear (r8 V-3). The needle, at any
//             angle it can turn to, crosses none of its words but the tick numbers it points at,
//             and the reading only where it points now (r10 V-2).
//   onetap    "N earlier answers" opens with one tap: every answer it holds shows at once, whole
//             and on top, and one tap on any of them brings its question (r8 S-4). Open, it is a
//             show/hide control that says "Hide earlier answers", and a tap on it closes the list
//             with its count back (r10 S-1). Read once per walk, at its plan.
//   labelwords  a chip, an option's name, a button, a heading or the typing field's example
//             never says a word twice ("4-bit MLX 4bit") nor shows an internal name ("change the
//             api", "assistant_app", "hostedPlan") (r8 V-8).
//   qmark     a "?" badge stands for unknown only: its row says so ("not confirmed", "unknown"),
//             never "meets it" or "fits" (r8 V-9).
//   names     a control's accessible name starts with the words it shows (WCAG 2.5.3, r8 S-8).
//   kinds     a list's kind tabs (and a shortlist's price bands) are one Tab stop (r8 S-9).
//   info      a question's (i) never overlaps a step chip (r8 V-5).
//   drawing   phones: past the opening, the build's drawing is on screen and at least 64 px
//             tall (r8 N-1); the count of what fits sits inside the figure's card, off its border
//             (r8 V-1).
//   column    the figure's callouts, key labels and "Fig. 1" lie in its column: inside its card,
//             and on wide screens left of the rail, never across it (r9 V-1).
//   brackets  each block of words on screen closes every bracket it opens: no text cut mid-aside
//             (r9 V-5).
//   tagwords  a figure label never names the same thing twice across its lines (r9 V-12).
//   cards     an option without a glyph is drawn as a card (a border or a fill), never bare
//             text (r9 V-11).
//   notes     a status line under the reply is centred on the reply band, one line on wide
//             screens (r9 V-7).
//   readout   phones: the readout's cost is in the page's own face, not underlined (r9 V-10).
//   srcpop    at the plan, every "Show source" popover opens without scrolling, and no page is
//             linked from two of its rows (r9 S-2).
//   hero      phones: as its parts arrive the figure grows to its card's full width for a moment
//             (at least 80 % of it, or 85 % of its height for a tall one), inside the card,
//             labelled with the new answer, each time it is counted (#bench data-heroes); never
//             on wide screens (r9 N-2).
//   share     at the plan, Share this build opens a sheet whole on screen and on top, and the
//             plan's title stays in sight, nothing over it (r9 V-9).
//   tags      the opening's cloud labels, watched every frame from the first for 9 s: no two
//             ever overlap, still or on the move (r9 V-4). Once per size and theme.
//   motion    every frame of every move between screens (a pick, the figure growing for its new
//             part, a glide, Compare opening and closing): the page never wider than the screen,
//             the figure never drawn past its card nor over the rail's chips, question or
//             options, and while Compare shows, never past your column's head (r10 V-1).
//   question  while the lab or the capacity map is open, the question the rail asks (its words
//             and the options on its page) is drawn, clear of the panel and on top: at the plan,
//             Undo brings a question back under each panel (r10 S-5).
//
// The own route is also walked in Advanced mode, and at its plan the panels are opened one by
// one (compare, then in Advanced the capacity map, the formula, the what-if and Run it), each
// screen checked, and each again with a question back (question).
//
//   npm run ui:walk                       everything
//   npm run ui:contrast                   node scripts/ui-walk.mjs --only contrast
//   node scripts/ui-walk.mjs --route own,app --profile mobile --theme light --only clip,cover
//   node scripts/ui-walk.mjs --url http://127.0.0.1:5871/   a server that is already up
//   --shots <dir>                         a screenshot of every screen checked
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROUTES,
  ensureServer,
  launch,
  openPage,
  opt,
  profilesAsked,
  report,
  settle,
  themesAsked,
  walk,
} from './ui-lib.mjs';

const CHECKS = [
  'contrast',
  'clip',
  'cover',
  'scroll',
  'labels',
  'status',
  'repeats',
  'figure',
  'type',
  'shape',
  'brief',
  'mic',
  'twice',
  'words',
  'counts',
  'placeholder',
  'live',
  'done',
  'focus',
  'band',
  'gauge',
  'track',
  'pages',
  'plan',
  'members',
  'hover',
  'other',
  'chips',
  'sources',
  'callouts',
  'empty',
  'dialwords',
  'onetap',
  'labelwords',
  'qmark',
  'names',
  'kinds',
  'info',
  'drawing',
  'column',
  'brackets',
  'tagwords',
  'cards',
  'notes',
  'readout',
  'srcpop',
  'hero',
  'share',
  'tags',
  'motion',
  'question',
];
const only = opt('only', CHECKS.join(',')).split(',');
const routes = opt('route', Object.keys(ROUTES).join(',')).split(',');
const shots = opt('shots', null);
if (shots) mkdirSync(shots, { recursive: true });
// How far the drawing's width may move between two screens of one layout (a part arriving
// reframes it a little).
const FIGURE_DRIFT = 0.08;

/**
 * Every source popover the plan shows, opened in turn and closed again (srcpop): it never
 * scrolls as it opens, and each page it cites is one row. In the page.
 */
function sourcePops() {
  const out = [];
  for (const btn of document.querySelectorAll('.src-b')) {
    if (!btn.getClientRects().length || getComputedStyle(btn).visibility === 'hidden') continue;
    btn.click();
    const pop = document.querySelector('.src-pop:not([hidden])');
    if (!pop) continue;
    const what = btn.getAttribute('aria-label');
    if (pop.scrollHeight > pop.clientHeight + 1)
      out.push(
        `srcpop: "${what}" scrolls as it opens: ${pop.scrollHeight} px in ${pop.clientHeight}`,
      );
    const urls = [...pop.querySelectorAll('.src-a')].map((a) => a.href);
    const twice = urls.find((u, i) => urls.indexOf(u) !== i);
    if (twice) out.push(`srcpop: "${what}" links ${twice} from two rows`);
    pop.querySelector('.src-x').click();
  }
  return out;
}

/* global CSSMediaRule, CSSStyleRule, DOMMatrix, matchMedia, MutationObserver, requestAnimationFrame */
/** Every :hover rule outside @media (hover: hover), as failures. In the page. */
function hoverRules() {
  const out = [];
  const guarded = (rule) => {
    for (let p = rule.parentRule; p; p = p.parentRule)
      if (p instanceof CSSMediaRule && /\(\s*hover\s*:\s*hover\s*\)/.test(p.conditionText))
        return true;
    return false;
  };
  const walkRules = (rules, sheet) => {
    for (const r of rules) {
      if (r.cssRules?.length) walkRules(r.cssRules, sheet);
      if (r instanceof CSSStyleRule && /:hover\b/.test(r.selectorText) && !guarded(r))
        out.push(
          `hover: ${sheet} "${r.selectorText.slice(0, 80)}" is outside @media (hover: hover)`,
        );
    }
  };
  for (const s of document.styleSheets) {
    let rules;
    try {
      rules = s.cssRules;
    } catch {
      continue; // another origin's sheet
    }
    walkRules(rules, (s.href ?? 'an inline <style>').split('/').pop());
  }
  return out;
}

/**
 * The drawing's width on screen (its plate) and the layout it is drawn in; null without one. In
 * the page.
 */
function figureOf() {
  const plate = document.querySelector('#bench .bench-part[data-key="bench"]');
  const r = plate?.getBoundingClientRect();
  if (!r || r.width < 4 || plate.closest('[hidden]')) return null;
  const html = document.documentElement.classList;
  const stage = document.querySelector('.stage')?.classList;
  const layout = [
    ...['vb-list', 'vb-result', 'vb-plan-more', 'touring'].filter((c) => html.contains(c)),
    stage?.contains('is-asking') && 'asking',
    stage?.contains('cloud-open') && 'cloud',
    document.querySelector('#speedo:not([hidden])') && 'speed',
    document.querySelector('#capmap:not([hidden])') && 'capmap',
  ].filter(Boolean);
  // The build's parts drawn: a part arriving (more nodes, a rack) may reframe the drawing.
  const parts = [...document.querySelectorAll('#bench .bench-part')]
    .filter((p) => p.getBoundingClientRect().width > 0)
    .map((p) => p.dataset.key)
    .join(',');
  return { width: r.width, layout: `${layout.join('+') || 'plain'} [${parts}]` };
}

/* global document, getComputedStyle, innerHeight, innerWidth, SVGGraphicsElement, SVGElement, NodeFilter, CSS, Node, DOMPoint */
/** Every check that runs inside the page, on the screen as it is. */
function inPage(only) {
  const out = [];
  const say = (check, text) => out.push(`${check}: ${text}`);
  const CALLOUT_LINES = 2; // a callout on the figure: one or two lines (labels)
  const TRACK_SHARE = 0.6; // a slider's track: at least this share of its row (track)
  const MAX_TABS = 5; // Tab presses from the focus after a pick to the question's kind tabs (focus)
  const shown = (el) => {
    if (!el.getClientRects().length) return false;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    if (el.closest('[hidden], [inert], .leaving, [aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 4 && r.height >= 4;
  };
  const name = (el) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${String(
      el.className.baseVal ?? el.className,
    )
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .join(
        '.',
      )} "${(el.getAttribute('aria-label') || el.textContent || el.value || el.placeholder || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
  const CONTROLS =
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"], [role="radio"], [role="switch"], [role="checkbox"]';
  const controls = [...document.querySelectorAll(CONTROLS)].filter(shown);

  // ---------- colours ----------
  const parse = (c) => {
    const m = /rgba?\(([^)]+)\)/.exec(c ?? '');
    if (!m) return null;
    const p = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (f, b) => ({
    r: f.r * f.a + b.r * (1 - f.a),
    g: f.g * f.a + b.g * (1 - f.a),
    b: f.b * f.a + b.b * (1 - f.a),
    a: 1,
  });
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const x = lum(a);
    const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  /** The colour behind an element: its ancestors' backgrounds over the page's. */
  const behind = (el) => {
    const layers = [];
    for (let e = el.parentElement; e; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) break;
      }
    }
    let base = parse(getComputedStyle(document.documentElement).backgroundColor);
    if (!base || base.a < 1) base = { r: 255, g: 255, b: 255, a: 1 };
    return layers.reverse().reduce((b, f) => over(f, b), base);
  };
  const opacityOf = (el) => {
    let o = 1;
    for (let e = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o;
  };

  if (only.includes('contrast')) {
    const seen = new Set();
    for (const el of controls) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      // A control inside another (a Choose label inside its row's button) is drawn by the outer one.
      if (el.parentElement?.closest(CONTROLS)) continue;
      const s = getComputedStyle(el);
      const back = behind(el);
      const fade = opacityOf(el);
      const edges = [];
      const bw = parseFloat(s.borderTopWidth);
      const bc = parse(s.borderTopColor);
      if (bw >= 1 && s.borderTopStyle !== 'none' && bc && bc.a > 0)
        edges.push(['border', ratio(over({ ...bc, a: bc.a * fade }, back), back)]);
      // A ring drawn as a box shadow (0 0 0 1px colour).
      for (const m of s.boxShadow.matchAll(/(rgba?\([^)]+\))\s+0px\s+0px\s+0px\s+([\d.]+)px/g)) {
        const c = parse(m[1]);
        if (c && c.a > 0 && Number(m[2]) >= 1 && !/inset/.test(s.boxShadow))
          edges.push(['ring', ratio(over({ ...c, a: c.a * fade }, back), back)]);
      }
      const fill = parse(s.backgroundColor);
      if (fill && fill.a > 0)
        edges.push(['fill', ratio(over({ ...fill, a: fill.a * fade }, back), back)]);
      // Text alone (a link, an icon button) needs no edge; anything drawn with one needs 3:1.
      const drawn = edges.filter(([, cr]) => cr > 1.02);
      if (!drawn.length) continue;
      const best = Math.max(...drawn.map(([, cr]) => cr));
      if (best >= 3) continue;
      const key = `${name(el)} ${best.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      say(
        'contrast',
        `${name(el)} edge ${drawn.map(([k, cr]) => `${k} ${cr.toFixed(2)}`).join(', ')} < 3:1`,
      );
    }
    // A placeholder is words a visitor reads: 4.5:1 on the field it is drawn in.
    for (const el of controls) {
      if (!el.placeholder || el.value || !el.matches('input, textarea')) continue;
      const ph = getComputedStyle(el, '::placeholder');
      const c = parse(ph.color);
      if (!c) continue;
      const outer = behind(el);
      const fill = parse(getComputedStyle(el).backgroundColor);
      const field = fill && fill.a > 0 ? over(fill, outer) : outer;
      const cr = ratio(over({ ...c, a: c.a * Number(ph.opacity) * opacityOf(el) }, field), field);
      if (cr >= 4.5) continue;
      const key = `${name(el)} placeholder ${cr.toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      say('contrast', `${name(el)} placeholder ${cr.toFixed(2)} < 4.5:1`);
    }
  }

  // ---------- type size ----------
  // Words a visitor reads are at least TYPE_FLOOR px as drawn: CSS text by its computed size, the
  // figure's SVG text by its size times the drawing's scale on screen (the figure is aria-hidden,
  // still read by eye). Words for screen readers alone (a 1 px box) do not count, nor the words
  // engraved on a drawn part's face at the part's own size: decoration whose words the callouts
  // and keys repeat at full size (bench/build.js "readable labels").
  if (only.includes('type')) {
    const TYPE_FLOOR = 12;
    // Words engraved on a drawn part's face are decoration (the callouts and keys repeat them at
    // full size): drawn at least FACE_FLOOR px, else not drawn at all (bench/build.js faceText).
    const FACE_FLOOR = 10;
    const seenByEye = (el) => {
      if (!el.getClientRects().length || el.closest('[hidden], .leaving')) return false;
      if (getComputedStyle(el).visibility === 'hidden' || opacityOf(el) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const words = t.data.replace(/\s+/g, ' ').trim();
      if (!/[\p{L}\p{N}]/u.test(words)) continue;
      const host = t.parentElement;
      if (!host || host.closest('script, style, noscript, title, desc') || !seenByEye(host))
        continue;
      const floor =
        host.closest('.iso-face-text') && !host.closest('.bench-callout') ? FACE_FLOOR : TYPE_FLOOR;
      const range = document.createRange();
      range.selectNodeContents(t);
      const rects = [...range.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
      if (
        !rects.some(
          (r) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
        )
      )
        continue;
      let px = parseFloat(getComputedStyle(host).fontSize);
      if (host instanceof SVGElement) {
        const m = host.getScreenCTM();
        if (m) px *= Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
      }
      if (px >= floor - 0.05) continue;
      const key = `${name(host)} ${px.toFixed(1)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      say('type', `"${words.slice(0, 30)}" in ${name(host)} is ${px.toFixed(1)} px (< ${floor})`);
    }
  }

  // ---------- round controls ----------
  // A control drawn round (border-radius 50%) is a circle, never an oval; the (i) by a question
  // is centred on the line of words it ends.
  if (only.includes('shape')) {
    for (const el of controls) {
      if (!/^50%/.test(getComputedStyle(el).borderTopLeftRadius)) continue;
      const r = el.getBoundingClientRect();
      if (Math.abs(r.width - r.height) > 1)
        say('shape', `${name(el)} is round but ${Math.round(r.width)}×${Math.round(r.height)} px`);
    }
    for (const el of document.querySelectorAll('.rg-head .rt-i.is-method')) {
      if (!shown(el)) continue;
      // Beside its heading, never in it: the heading's name is the question alone (S-8).
      if (el.closest('h2, h3')) {
        say('shape', `${name(el)} is inside its heading, whose name then ends with its words`);
        continue;
      }
      const h = el.closest('.rg-ql')?.querySelector('h2');
      const text = h && [...h.childNodes].find((n) => n.nodeType === 3 && n.data.trim());
      if (!text) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const line = [...range.getClientRects()].at(-1);
      const r = el.getBoundingClientRect();
      const off = (r.top + r.bottom) / 2 - (line.top + line.bottom) / 2;
      if (Math.abs(off) > 3)
        say('shape', `${name(el)} sits ${Math.round(off)} px off its heading's line`);
    }
  }

  // ---------- clipped or covered ----------
  const clips = (e) => {
    const s = getComputedStyle(e);
    return s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.contain.includes('paint');
  };
  const scrolls = (e) => {
    const s = getComputedStyle(e);
    return (
      (/(auto|scroll)/.test(s.overflowY) && e.scrollHeight > e.clientHeight + 1) ||
      (/(auto|scroll)/.test(s.overflowX) && e.scrollWidth > e.clientWidth + 1)
    );
  };
  if (only.includes('clip')) {
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      let box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      let by = 'the viewport';
      let reachable = false;
      for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
        if (!clips(e)) continue;
        if (scrolls(e)) {
          reachable = true;
          break;
        }
        const c = e.getBoundingClientRect();
        if (c.top > box.top || c.bottom < box.bottom || c.left > box.left || c.right < box.right) {
          box = {
            left: Math.max(box.left, c.left),
            top: Math.max(box.top, c.top),
            right: Math.min(box.right, c.right),
            bottom: Math.min(box.bottom, c.bottom),
          };
          by = name(e);
        }
      }
      if (reachable) continue;
      const cut = Math.max(
        box.left - r.left,
        box.top - r.top,
        r.right - box.right,
        r.bottom - box.bottom,
      );
      const away =
        r.bottom <= box.top || r.top >= box.bottom || r.right <= box.left || r.left >= box.right;
      // Wholly out of its box is out of sight on purpose (a paged row, a closed drawer); partly is
      // a cut control.
      if (cut > 1.5 && !away) say('clip', `${name(el)} cut by ${Math.round(cut)} px at ${by}`);
    }
    // Text cut the same way: a line of words running out of the box that clips it (a card's cost
    // line past its right edge, an ellipsis), or out of the viewport.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.data.trim()) continue;
      const host = t.parentElement;
      if (!host || host.closest('svg, script, style, noscript') || !shown(host)) continue;
      let box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      let by = 'the viewport';
      let skip = false;
      for (let e = host; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e);
        const c = e.getBoundingClientRect();
        // Words read by screen readers alone sit in a 1 px box on purpose (a part laid out without
        // a box of its own, display: contents, has none).
        const tiny = e.getClientRects().length > 0 && (c.width < 4 || c.height < 4);
        if (tiny || s.clip !== 'auto' || s.clipPath !== 'none') {
          skip = true;
          break;
        }
        if (clips(e) && s.display !== 'contents' && s.display !== 'inline') {
          if (scrolls(e)) {
            skip = true;
            break;
          }
          if (
            c.top > box.top ||
            c.bottom < box.bottom ||
            c.left > box.left ||
            c.right < box.right
          ) {
            box = {
              left: Math.max(box.left, c.left),
              top: Math.max(box.top, c.top),
              right: Math.min(box.right, c.right),
              bottom: Math.min(box.bottom, c.bottom),
            };
            by = name(e);
          }
        }
        // A fixed box is clipped by the viewport alone.
        if (s.position === 'fixed') break;
      }
      if (skip) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) {
        if (r.width < 1 || r.height < 1) continue;
        const cut = Math.max(
          box.left - r.left,
          box.top - r.top,
          r.right - box.right,
          r.bottom - box.bottom,
        );
        const away =
          r.bottom <= box.top || r.top >= box.bottom || r.right <= box.left || r.left >= box.right;
        if (cut <= 1.5 || away) continue;
        const key = `${by} ${t.data.trim().slice(0, 30)}`;
        if (seen.has(key)) break;
        seen.add(key);
        say(
          'clip',
          `text "${t.data.replace(/\s+/g, ' ').trim().slice(0, 40)}" cut by ${Math.round(cut)} px at ${by}`,
        );
        break;
      }
    }
    // A label or chip shortened by style (an ellipsis, a line clamp) is cut too: words wrap, whole.
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      const clamp = s.webkitLineClamp && s.webkitLineClamp !== 'none';
      if (s.textOverflow !== 'ellipsis' && !clamp) continue;
      if (!shown(el) || !el.textContent.trim()) continue;
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
        say('clip', `${name(el)} is cut short (${clamp ? 'line clamp' : 'ellipsis'})`);
    }
  }
  if (only.includes('cover')) {
    for (const el of controls) {
      const r = el.getBoundingClientRect();
      const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 1), innerHeight - 1);
      if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      const hit = document.elementFromPoint(x, y);
      if (!hit || el.contains(hit) || hit.contains(el)) continue;
      // The figure's bays are drawn shapes with their own hit areas beside them.
      if (el instanceof SVGElement) continue;
      // A label of the control (its own words in a <label>) is the control too.
      if (hit.closest('label')?.contains(el)) continue;
      // Tooltips and popovers that open on hover sit over things on purpose.
      if (hit.closest('[role="tooltip"], .rail-pop, .src-pop')) continue;
      if (getComputedStyle(el).pointerEvents === 'none') continue;
      say('cover', `${name(el)} is under ${name(hit)}`);
    }
  }
  if (only.includes('scroll')) {
    const de = document.documentElement;
    if (de.scrollHeight > innerHeight + 1)
      say('scroll', `the page scrolls: ${de.scrollHeight} px tall in ${innerHeight}`);
    if (de.scrollWidth > innerWidth + 1)
      say('scroll', `the page scrolls sideways: ${de.scrollWidth} px wide in ${innerWidth}`);
    for (const el of document.body.querySelectorAll('*')) {
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowX) || !shown(el)) continue;
      say('scroll', `${name(el)} scrolls sideways: ${el.scrollWidth} px wide in ${el.clientWidth}`);
    }
  }

  // ---------- the figure's labels ----------
  if (only.includes('labels')) {
    const bench = document.querySelector('#bench');
    const boxes = [];
    const add = (el, what) => {
      if (!el || !shown(el)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      boxes.push({ el, what, r });
    };
    if (bench && shown(bench)) {
      for (const rect of bench.querySelectorAll('.bench-callout > rect'))
        add(rect, `label "${rect.parentElement.textContent.trim().slice(0, 30)}"`);
      for (const c of bench.querySelectorAll('.bench-corner')) add(c, `"${c.textContent.trim()}"`);
    }
    for (const sel of ['#speedo .spd', '#speedo .spd-card', '#speedo .spd-verdict'])
      for (const el of document.querySelectorAll(sel)) add(el, sel.split(' ').pop());
    const meet = (a, b, pad = 0) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > pad &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > pad;
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++)
        if (meet(boxes[i].r, boxes[j].r, 1))
          say('labels', `${boxes[i].what} overlaps ${boxes[j].what}`);
    // A callout is a short tag, one or two lines; what more there is to say is in the rail.
    for (const text of bench?.querySelectorAll('.bench-callout > text') ?? []) {
      const lines = text.querySelectorAll('tspan').length;
      if (lines > CALLOUT_LINES && shown(text))
        say(
          'labels',
          `label "${text.textContent.trim().slice(0, 30)}" runs to ${lines} lines (> ${CALLOUT_LINES})`,
        );
    }
    // A label on a drawn part: probe its box on a grid with the drawing hit-testable. A callout
    // stands clear of every part, the plate under them too, its thin lines included (a finer grid).
    const parts = bench?.querySelector('.bench-parts');
    if (parts) {
      const style = document.createElement('style');
      style.textContent =
        '#bench .bench-parts *{pointer-events:visiblePainted!important}#bench .bench-callout,#bench .bench-callout *,#bench .bench-bays,#bench .bench-bays *,.bench-corner,#speedo,#speedo *{pointer-events:none!important}';
      document.head.append(style);
      const plate = (el, callout) =>
        el.closest(
          callout
            ? '.bench-bay, .bench-callout'
            : '[data-part="bench"], .bench-bay, .bench-callout',
        );
      for (const { el, what, r } of boxes) {
        const callout = el.matches('.bench-callout > rect');
        const step = callout ? 3 : 6;
        let hits = 0;
        let part = '';
        for (let x = r.left + 3; x < r.right - 2; x += step)
          for (let y = r.top + 3; y < r.bottom - 2; y += step) {
            const at = document
              .elementsFromPoint(x, y)
              .find(
                (e) =>
                  e instanceof SVGGraphicsElement &&
                  parts.contains(e) &&
                  !plate(e, callout) &&
                  e.closest('.bench-part'),
              );
            if (at) {
              hits += 1;
              part ||= at.closest('.bench-part').dataset.part ?? '';
            }
          }
        if (hits >= 2) say('labels', `${what} sits on the drawn part ${part} (${hits} probes)`);
      }
      style.remove();
    }
  }

  // ---------- voice status ----------
  if (only.includes('status')) {
    const lines = [...document.querySelectorAll('body *')].filter(
      (e) =>
        shown(e) &&
        [...e.childNodes].some((n) => n.nodeType === 3 && /voice is unavailable/i.test(n.data)),
    );
    if (lines.length > 1) say('status', `"Voice is unavailable" shows ${lines.length} times`);
    for (const e of lines) {
      const c = parse(getComputedStyle(e).color);
      const bad = parse(
        getComputedStyle(document.documentElement).getPropertyValue('--bad').trim()
          ? (() => {
              const probe = document.createElement('span');
              probe.style.color = 'var(--bad)';
              document.body.append(probe);
              const v = getComputedStyle(probe).color;
              probe.remove();
              return v;
            })()
          : '',
      );
      if (c && bad && c.r === bad.r && c.g === bad.g && c.b === bad.b)
        say('status', `"Voice is unavailable" is in the error colour`);
    }
  }

  // ---------- values stay brief; their qualifiers are in a popover ----------
  if (only.includes('brief')) {
    const BRIEF_MAX = 60; // characters: "$1,599 · NVIDIA launch price" is 28
    for (const v of document.querySelectorAll('.rs-kv .rs-v, .rt-p, .sl-cost')) {
      if (!shown(v)) continue;
      // The words drawn: text for screen readers only (.rail-sr, .sr-only) is not on screen.
      const copy = v.cloneNode(true);
      for (const sr of copy.querySelectorAll('.rail-sr, .sr-only')) sr.remove();
      const text = copy.textContent.replace(/\s+/g, ' ').trim();
      if (text.length <= BRIEF_MAX) continue;
      if ((v.closest('li') ?? v).querySelector('[data-src], [data-info]')) continue;
      say(
        'brief',
        `"${text.slice(0, 48)}…" runs to ${text.length} characters with no popover for its qualifiers`,
      );
    }
  }

  // ---------- the mic's state is in its button ----------
  if (only.includes('mic')) {
    const mic = document.getElementById('mic');
    for (const el of mic?.parentElement?.children ?? []) {
      if (el === mic || el.matches(CONTROLS) || el.matches('form, label') || !shown(el)) continue;
      const words = el.innerText.replace(/\s+/g, ' ').trim();
      if (words)
        say('mic', `"${words.slice(0, 40)}" sits beside the Talk button as words of its own`);
    }
  }

  // ---------- two ways on that do the same ----------
  if (only.includes('repeats')) {
    // "Choose another" (clear:<slot>) reopens that step's list: the panel of that step, or the
    // shortlist it was picked from (a panel holding set:<slot>: options).
    const clears = [...document.querySelectorAll('.rg [data-action^="clear:"]')].filter(shown);
    for (const link of document.querySelectorAll('.rail-link[data-lead]')) {
      if (!shown(link)) continue;
      const panel = document.querySelector(`.rg[data-key="${CSS.escape(link.dataset.lead)}"]`);
      const again = clears.find((b) => {
        const s = b.dataset.action.slice(6);
        return (
          panel?.dataset.slot === s ||
          panel?.querySelector(`[data-action^="set:${CSS.escape(s)}:"]`)
        );
      });
      if (again) say('repeats', `${name(link)} does what ${name(again)} does`);
    }
    // One way back to the build: the step bar's "Back to my build" and a reopened step's
    // "Keep <pick>" both close the step.
    const backs = [
      ...document.querySelectorAll('.st[data-slot="~done"] button, .rg [data-key$="-keep"]'),
    ].filter(shown);
    if (backs.length > 1)
      say('repeats', `${backs.map(name).join(' and ')} both go back to the build`);
  }

  // Seen by eye: laid out, not hidden or faded out (aria-hidden words are still read by eye).
  const visible = (el) =>
    el.getClientRects().length > 0 &&
    !el.closest('[hidden], .leaving') &&
    getComputedStyle(el).visibility !== 'hidden' &&
    opacityOf(el) > 0;
  const norm = (t) =>
    String(t ?? '')
      .replace(/\s+/g, ' ')
      .trim();

  // ---------- a card says each thing once ----------
  // No two runs of words next to each other in one control or list row say the same ("Qwen
  // models / by Alibaba / by Alibaba").
  if (only.includes('twice')) {
    for (const box of document.querySelectorAll(`${CONTROLS}, li`)) {
      if (!shown(box)) continue;
      const runs = [];
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const host = t.parentElement;
        if (!t.data.trim() || !host || runs.at(-1) === host) continue;
        if (host.closest('svg, .rail-sr, .sr-only') || !visible(host)) continue;
        runs.push(host);
      }
      const words = runs.map((e) => norm(e.textContent).toLowerCase());
      for (let i = 1; i < runs.length; i++)
        if (
          words[i] &&
          words[i] === words[i - 1] &&
          !runs[i].contains(runs[i - 1]) &&
          !runs[i - 1].contains(runs[i])
        )
          say('twice', `${name(box)} says "${words[i].slice(0, 30)}" twice in a row`);
    }
  }

  // ---------- words wrap whole ----------
  // A line never breaks inside a word ("conversation' / s"), and a number never stands alone on
  // the last line of a run of words ("COMPARED BUILD / 1").
  if (only.includes('words')) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const host = t.parentElement;
      if (!host || !/\S/.test(t.data)) continue;
      if (host.closest('svg, script, style, noscript, title, .rail-sr, .sr-only') || !visible(host))
        continue;
      const tops = [];
      for (const m of t.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(t, m.index);
        range.setEnd(t, m.index + m[0].length);
        const rects = [...range.getClientRects()].filter((r) => r.width >= 1 && r.height >= 1);
        if (!rects.length) continue;
        tops.push([m[0], rects[0].top]);
        const core = m[0].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
        const lines = new Set(rects.map((r) => Math.round(r.top / 3)));
        // A name with a hyphen ("Qwen3-Coder", "35B-A3B") on a control or a heading never breaks
        // at it either (r9 V-6); running prose may.
        const named =
          /^[\p{L}\p{N}'’.]+(?:-[\p{L}\p{N}'’.]+)+$/u.test(core) &&
          Boolean(host.closest(`${CONTROLS}, h1, h2, h3, h4`));
        const whole = /^[\p{L}\p{N}'’]+$/u.test(core) || named;
        if (lines.size > 1 && whole && !seen.has(core)) {
          seen.add(core);
          say('words', `"${core}" breaks across two lines in ${name(host)}`);
        }
      }
      const [last, before] = [tops.at(-1), tops.at(-2)];
      if (last && before && /^\d{1,2}$/.test(last[0]) && last[1] - before[1] > 2)
        say(
          'words',
          `"${before[0]} ${last[0]}" leaves ${last[0]} alone on a line in ${name(host)}`,
        );
    }
  }

  // ---------- each count once ----------
  // The opening's counts ("37 open models") are said once: on their cluster or in the caption.
  if (only.includes('counts')) {
    const said = new Map();
    for (const el of document.querySelectorAll('.cloud-caption, .cloud-tag[data-on="1"]')) {
      if (!visible(el)) continue;
      for (const m of el.textContent.matchAll(/(\d[\d,]*)\s+([A-Za-z][\w-]*(?: [A-Za-z][\w-]*)?)/g))
        said.set(m[0], (said.get(m[0]) ?? 0) + 1);
    }
    for (const [count, n] of said)
      if (n > 1) say('counts', `"${count}" shows ${n} times on the opening`);
  }

  // ---------- a placeholder shows whole, and names an option on screen ----------
  // The typing field's example ("Say or type: …") names an option the screen shows: not one of
  // another price band or kind tab, nor of a page turned away (app.js data-say-action).
  if (only.includes('placeholder')) {
    const ctx = document.createElement('canvas').getContext('2d');
    for (const el of document.querySelectorAll('input[placeholder]')) {
      if (!shown(el) || el.value || !el.placeholder) continue;
      const s = getComputedStyle(el);
      ctx.font = getComputedStyle(el, '::placeholder').font || s.font;
      const room = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
      const width = ctx.measureText(el.placeholder).width;
      if (width > room + 1)
        say(
          'placeholder',
          `"${el.placeholder.slice(0, 40)}" needs ${Math.round(width)} px in a ${Math.round(room)} px field: cut`,
        );
      const action = el.dataset.sayAction;
      if (
        action &&
        ![...document.querySelectorAll(`[data-action="${CSS.escape(action)}"]`)].some(shown)
      )
        say(
          'placeholder',
          `"${el.placeholder.slice(0, 40)}" names ${action}, an option not on screen`,
        );
    }
  }

  // ---------- the reply's live line ----------
  // A screen reader hears what the reply shows: the short spoken line, all of it once "Read
  // more" is open; never the whole long reply behind a short caption.
  if (only.includes('live')) {
    const live = document.querySelector('.orb-said');
    const caption = document.querySelector('.orb-shown');
    const [heard, read] = [norm(live?.textContent), norm(caption?.textContent)];
    if (live && heard && heard !== read)
      say(
        'live',
        `the live line says ${heard.length} characters, the reply shows ${read.length}: "${heard.slice(0, 40)}"`,
      );
  }

  // ---------- a question of several answers ends with a Done ----------
  if (only.includes('done')) {
    const front = [...document.querySelectorAll('#rail .rg')].find(shown);
    const chosen = front?.querySelector('[role="option"][aria-selected="true"]');
    for (const link of document.querySelectorAll('.rail-link[data-close]')) {
      if (!shown(link) || !chosen) continue;
      const fill = parse(getComputedStyle(link).backgroundColor);
      const back = behind(link);
      if (!fill || fill.a < 0.95 || ratio(over(fill, back), back) < 3)
        say('done', `${name(link)} goes on from a chosen answer but is not a solid button`);
    }
  }

  // ---------- the kind tabs are near the focus ----------
  // After a pick the focus sits on the new question (its heading): its kind tabs ("PC · NVIDIA")
  // are at most MAX_TABS Tab presses on.
  if (only.includes('focus')) {
    const at = document.activeElement;
    const front = [...document.querySelectorAll('#rail .rg')].find(shown);
    const tab = [...(front?.querySelectorAll('.rg-tab') ?? [])].find(
      (b) => shown(b) && b.tabIndex >= 0,
    );
    if (tab && at && front.contains(at) && !at.closest('.rg-tab')) {
      const order = [
        ...document.querySelectorAll(
          'a[href], button, input, select, textarea, summary, [tabindex]',
        ),
      ].filter((e) => e.tabIndex >= 0 && !e.disabled && !e.closest('[inert]') && shown(e));
      const after = (e) => at.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING;
      const ahead = order.filter(after);
      const presses = ahead.includes(tab)
        ? ahead.indexOf(tab) + 1
        : ahead.length + order.indexOf(tab) + 1;
      if (presses > MAX_TABS)
        say('focus', `the kind tab ${name(tab)} is ${presses} Tab presses from ${name(at)}`);
    }
  }

  // ---------- panels keep clear of the band, the gauge and their tracks ----------
  const sheets = [...document.querySelectorAll('#lab, #capmap, .cmp')].filter(shown);
  // A panel never lies over the dock (Talk, the field, Undo, Advanced, More); the figure's sheets
  // (the lab, the capacity map) never over the reply band above it either. The compare view is
  // the page's own, the reply's room included.
  if (only.includes('band')) {
    for (const el of sheets) {
      const under = el.matches('.cmp') ? '.dock' : '.bottom';
      const b = document.querySelector(under)?.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      if (b && r.bottom > b.top + 1 && r.top < b.bottom)
        say('band', `${name(el)} lies ${Math.round(r.bottom - b.top)} px over ${under}`);
    }
  }
  // Wide screens: a panel docked over the figure (the lab, the capacity map) leaves the
  // speedometer and its verdict in sight, clear of it. The compare view takes the page.
  const beside = sheets.filter((el) => !el.matches('.cmp'));
  if (only.includes('gauge') && innerWidth >= 1200 && beside.length) {
    for (const el of document.querySelectorAll('#speedo:not([hidden]) > :is(.spd, .spd-card)')) {
      if (!el.getClientRects().length || getComputedStyle(el).display === 'none') continue;
      if (!visible(el)) say('gauge', `${name(el)} steps back while ${name(beside[0])} is open`);
      const r = el.getBoundingClientRect();
      for (const p of beside) {
        const q = p.getBoundingClientRect();
        if (r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom)
          say('gauge', `${name(p)} covers ${name(el)}`);
      }
    }
  }
  // While the lab or the capacity map is open, the question the rail asks stays in sight: its
  // words and every option on the page it shows are drawn (not stepped back), clear of the panel
  // and on top where they stand (r10 S-5).
  if (only.includes('question') && beside.length) {
    const asked = [...document.querySelectorAll('#rail .rg:not(.leaving):not([hidden])')].find(
      (g) => g.dataset.slot !== 'complete' && g.querySelector('[data-action^="set:"]'),
    );
    const parts = [...(asked?.querySelectorAll('.rg-q, [data-action^="set:"]') ?? [])].filter(
      (el) => el.getClientRects().length && !el.closest('[hidden], .leaving'),
    );
    const hid = [];
    for (const el of parts) {
      const r = el.getBoundingClientRect();
      const over = beside.find((p) => {
        const q = p.getBoundingClientRect();
        return r.left < q.right && q.left < r.right && r.top < q.bottom && q.top < r.bottom;
      });
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit =
        x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
          ? document.elementFromPoint(x, y)
          : el;
      if (getComputedStyle(el).visibility === 'hidden') hid.push([el, 'is stepped back']);
      else if (over) hid.push([el, `lies under ${name(over)}`]);
      else if (hit && !el.contains(hit) && !hit.contains(el) && !hit.closest('#rail'))
        hid.push([el, `lies under ${name(hit)}`]);
    }
    if (hid.length)
      say(
        'question',
        `${name(hid[0][0])} ${hid[0][1]} while ${name(beside[0])} is open${hid.length > 1 ? ` (and ${hid.length - 1} more of the question)` : ''}`,
      );
  }
  // A slider's track runs the width of its row; its end stops sit beside or under it.
  if (only.includes('track')) {
    for (const el of document.querySelectorAll('input[type="range"]')) {
      if (!shown(el)) continue;
      const row = (el.closest('.lab-w') ?? el.parentElement).getBoundingClientRect();
      const w = el.getBoundingClientRect().width;
      if (w < row.width * TRACK_SHARE)
        say(
          'track',
          `${name(el)} has a ${Math.round(w)} px track in a ${Math.round(row.width)} px row`,
        );
    }
  }
  // Simple mode's questions take one page each: a long list narrows (narrow.js), never pages.
  if (only.includes('pages') && document.documentElement.dataset.mode !== 'advanced') {
    for (const g of document.querySelectorAll('.rg:not(.leaving):not([hidden])')) {
      if (g.dataset.slot === 'complete' || !g.querySelector('[data-action^="set:"]')) continue;
      const count = g.querySelector('.rg-pager:not([hidden]) .pg-n');
      const pages =
        count && shown(count) ? Number(/(\d+)\D*$/.exec(count.textContent)?.[1] ?? 1) : 1;
      const more = g.querySelector('.rg-pager:not([hidden]) .pg-all');
      if (pages > 1) say('pages', `the ${g.dataset.slot} question takes ${pages} pages`);
      else if (more && shown(more))
        say('pages', `the ${g.dataset.slot} question has "${more.textContent.trim()}"`);
    }
  }

  // ---------- the speedometer whole ----------
  // The dial as painted (its ring, ticks and words, each stroke's outer half included) lies
  // inside its own svg box, the stage above the reply band, the viewport and every box that
  // clips it; nothing lies over its words or its middle (V-2).
  if (only.includes('gauge')) {
    for (const svg of document.querySelectorAll('#speedo:not([hidden]) .spd-dial svg')) {
      if (!visible(svg) || getComputedStyle(svg.closest('.spd')).display === 'none') continue;
      const k = svg.getScreenCTM()?.a ?? 1;
      let r = null;
      for (const e of svg.querySelectorAll(
        'path, line, circle, ellipse, rect, polygon, polyline, text',
      )) {
        if (e.closest('defs') || !visible(e)) continue;
        const q = e.getBoundingClientRect();
        if (!q.width && !q.height) continue;
        const s = getComputedStyle(e);
        const w =
          e.tagName === 'text' || s.stroke === 'none' ? 0 : (parseFloat(s.strokeWidth) * k) / 2;
        r = {
          left: Math.min(r?.left ?? Infinity, q.left - w),
          top: Math.min(r?.top ?? Infinity, q.top - w),
          right: Math.max(r?.right ?? -Infinity, q.right + w),
          bottom: Math.max(r?.bottom ?? -Infinity, q.bottom + w),
        };
      }
      if (!r) continue;
      const past = (c) =>
        Math.max(c.left - r.left, c.top - r.top, r.right - c.right, r.bottom - c.bottom);
      const own = past(svg.getBoundingClientRect());
      if (own > 0.5) say('gauge', `the dial is drawn ${Math.round(own)} px past its own box`);
      const stage = svg.closest('.stage');
      const below = stage ? past(stage.getBoundingClientRect()) : 0;
      if (below > 0.5)
        say('gauge', `the dial runs ${Math.round(below)} px past the stage, into the reply band`);
      let box = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      let by = 'the viewport';
      for (let e = svg; e && e !== document.body; e = e.parentElement) {
        if (!clips(e)) continue;
        const c = e.getBoundingClientRect();
        if (c.top > box.top || c.bottom < box.bottom || c.left > box.left || c.right < box.right) {
          box = {
            left: Math.max(box.left, c.left),
            top: Math.max(box.top, c.top),
            right: Math.min(box.right, c.right),
            bottom: Math.min(box.bottom, c.bottom),
          };
          by = name(e);
        }
      }
      const cut = past(box);
      if (cut > 1.5) say('gauge', `the dial is cut by ${Math.round(cut)} px at ${by}`);
      const probes = [
        ...[...svg.querySelectorAll('text')].filter(visible).map((t) => {
          const q = t.getBoundingClientRect();
          return [q.left + q.width / 2, q.top + q.height / 2, `"${t.textContent.trim()}"`];
        }),
        [(r.left + r.right) / 2, (r.top + r.bottom) / 2, 'its middle'],
      ];
      for (const [x, y, what] of probes) {
        if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest('#speedo, [role="tooltip"], .rail-pop, .src-pop')) continue;
        say('gauge', `${name(hit)} lies over the dial (${what})`);
      }
    }
  }

  // ---------- "Other …" goes on; it is not a choice ----------
  // An "Other … (n)" tile is a button that goes on to more options, not an option of the group
  // (S-6); no two groups on screen share a name; the tile has its options' height and sits the
  // grid's gap from them (V-1).
  if (only.includes('other')) {
    const words = (el) =>
      (el.getAttribute('aria-label') || el.textContent).replace(/\s+/g, ' ').trim();
    for (const el of document.querySelectorAll(
      '[role="radio"], [role="option"], input[type="radio"]',
    ))
      if (shown(el) && /^Other\b/i.test(words(el)))
        say('other', `${name(el)} is an option of its group, though it goes on to more`);
    const named = new Map();
    for (const g of document.querySelectorAll(
      '[role="radiogroup"], [role="group"], [role="listbox"], fieldset',
    )) {
      if (!visible(g) || g.closest('[aria-hidden="true"]')) continue;
      const label =
        g.getAttribute('aria-label') ||
        (g.getAttribute('aria-labelledby') ?? '')
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ');
      const n = label.replace(/\s+/g, ' ').trim();
      if (n) named.set(n, (named.get(n) ?? 0) + 1);
    }
    for (const [n, k] of named) if (k > 1) say('other', `${k} groups are named "${n}"`);
    for (const nav of document.querySelectorAll('.rt-nav')) {
      if (!visible(nav)) continue;
      const cell = nav.closest('li') ?? nav;
      const tiles = [...(cell.parentElement?.children ?? [])]
        .filter((c) => c !== cell && visible(c))
        .map((c) => c.querySelector('.rt:not(.rt-nav)'))
        .filter((t) => t && visible(t))
        .map((t) => t.getBoundingClientRect());
      if (!tiles.length) continue;
      const r = nav.getBoundingClientRect();
      const row = tiles.filter((t) => Math.abs(t.top - r.top) < 2);
      const tall = row.length
        ? Math.max(...row.map((t) => t.height))
        : Math.min(...tiles.map((t) => t.height));
      if (Math.abs(r.height - tall) > 1)
        say(
          'other',
          `${name(nav)} is ${Math.round(r.height)} px tall, its options ${Math.round(tall)} px`,
        );
      // The gaps between the options themselves: beside each other, and row to row.
      const across = [];
      const down = [];
      for (const a of tiles)
        for (const t of tiles) {
          if (Math.abs(t.top - a.top) < 2 && t.left > a.right - 1) across.push(t.left - a.right);
          if (t.top > a.bottom - 1 && Math.abs(t.left - a.left) < 2) down.push(t.top - a.bottom);
        }
      const least = (xs) => (xs.length ? Math.min(...xs) : null);
      const before = row.filter((t) => t.right <= r.left + 1);
      const gapX = least(across);
      const gapY = least(down);
      if (before.length && gapX != null) {
        const g = r.left - Math.max(...before.map((t) => t.right));
        if (Math.abs(g - gapX) > 1)
          say(
            'other',
            `${name(nav)} sits ${Math.round(g)} px from its options, which sit ${Math.round(gapX)} px apart`,
          );
      } else if (gapY != null) {
        const above = tiles.filter((t) => t.bottom <= r.top + 1);
        const g = above.length ? r.top - Math.max(...above.map((t) => t.bottom)) : null;
        if (g != null && Math.abs(g - gapY) > 1)
          say(
            'other',
            `${name(nav)} sits ${Math.round(g)} px under its options, whose rows sit ${Math.round(gapY)} px apart`,
          );
      }
    }
  }

  // ---------- the build's own chips never fold ----------
  // The step bar keeps the chips of the build's route, model and machine in sight; only settings
  // derived around them fold behind "+n" (S-3; rail.js KEY_STEPS).
  if (only.includes('chips')) {
    const KEY_STEPS = [
      'route',
      'legs',
      'family',
      'model',
      'hostedPlan',
      'apiModel',
      'hw',
      'rental',
      'endpoint',
      'system',
      'solutions',
    ];
    for (const li of document.querySelectorAll('.rail-steps .st[data-slot]')) {
      if (!KEY_STEPS.includes(li.dataset.slot) || li.closest('[hidden], .leaving')) continue;
      if (li.classList.contains('is-folded') || !li.getClientRects().length)
        say('chips', `the ${li.dataset.slot} chip folds behind "+n"`);
    }
  }

  // ---------- a source button keeps to its words ----------
  // A row's source button never starts a line alone: it stays on the line of the words it is
  // for (V-4). A button laid out as its own grid or flex item (a column of buttons) is apart by
  // design.
  if (only.includes('sources')) {
    const blockOf = (el) => {
      let e = el;
      while (e && /^inline/.test(getComputedStyle(e).display)) e = e.parentElement;
      return e;
    };
    for (const btn of document.querySelectorAll('.src-b')) {
      if (!visible(btn)) continue;
      const block = blockOf(btn.parentElement);
      if (!block || /flex|grid/.test(getComputedStyle(block).display)) continue;
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let last = null;
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const host = t.parentElement;
        if (!(btn.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING)) break;
        if (!/\S/.test(t.data) || host.closest('.rail-sr, .sr-only, .src-b')) continue;
        if (blockOf(host) === block && visible(host)) last = t;
      }
      if (!last) continue;
      const at = last.data.trimEnd().length - 1;
      const range = document.createRange();
      range.setStart(last, at);
      range.setEnd(last, at + 1);
      const c = range.getBoundingClientRect();
      if (c.height && btn.getBoundingClientRect().top >= c.bottom - 2)
        say('sources', `${name(btn)} starts a line alone after "${last.data.trim().slice(-24)}"`);
    }
  }

  // ---------- the figure's labels break at phrases ----------
  // A callout's line never ends on a word that leads into the next ("PICK A SYSTEM FROM THE /
  // SHORTLIST"), and a bracket opens and closes on one line (V-7).
  if (only.includes('callouts')) {
    const LEADS =
      /\b(?:a|an|the|of|from|to|for|with|and|or|in|on|at|by|per|as|into|than|via|your|its|is|are)$/i;
    for (const t of document.querySelectorAll(
      '#bench .bench-callout text, #bench .bench-keys li',
    )) {
      if (!visible(t)) continue;
      const spans = t.matches('text') ? [...t.querySelectorAll('tspan')] : [];
      const lines = (spans.length ? spans : [t]).map((s) =>
        s.textContent.replace(/\s+/g, ' ').trim(),
      );
      const all = lines.join(' / ');
      for (const l of lines) {
        if (LEADS.test(l))
          say('callouts', `a figure label ends on "${l.split(' ').pop()}": "${all}"`);
        let open = 0;
        for (const ch of l) open += ch === '(' ? 1 : ch === ')' ? -1 : 0;
        if (open) say('callouts', `a figure label's brackets run across lines: "${all}"`);
      }
    }
  }

  // ---------- no large empty lower area ----------
  // The opening and a plan fill the screen down to the reply band over the dock: the lowest of
  // the cloud's words, the rail's words and controls, the speedometer and (on a plan) the
  // drawing leaves at most EMPTY_SHARE of the screen empty above it (V-6). A panel open over
  // the plan (compare, the lab, the capacity map) is a screen of its own.
  if (only.includes('empty') && !sheets.length) {
    const EMPTY_SHARE = 0.3;
    const opening = document.querySelector('.stage.cloud-open');
    // The rail on screen's plan, not the hidden copy rail.js warms the next drawing in.
    const plan = document.querySelector(
      '#rail .rg[data-slot="complete"]:not([hidden]):not(.leaving)',
    );
    const bottom = [...document.querySelectorAll('.bottom, .dock')].find(visible);
    if (opening || plan) {
      const floor = bottom ? bottom.getBoundingClientRect().top : innerHeight;
      const parts = [
        ...document.querySelectorAll(
          '#rail *, .cloud-caption, .cloud-tag[data-on="1"], #speedo:not([hidden]) *',
        ),
        ...(opening ? [] : document.querySelectorAll('#bench .bench-part')),
      ];
      let low = 0;
      for (const el of parts) {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1 || r.top >= floor || r.bottom <= low || !visible(el))
          continue;
        low = r.bottom;
      }
      const gap = floor - low;
      if (gap > EMPTY_SHARE * innerHeight)
        say(
          'empty',
          `the lower ${Math.round(gap)} px (${Math.round((100 * gap) / innerHeight)}% of the screen) of the ${opening ? 'opening' : 'plan'} is empty`,
        );
    }
  }
  // ---------- the dial's words stand clear of its strokes ----------
  // Each word of the dial (its tick numbers, "usable min", the reading) is probed on a 1 px grid
  // over its box: no point of it lies on a painted stroke (the ring, a tick, the needle, r8 V-3).
  if (only.includes('dialwords')) {
    for (const svg of document.querySelectorAll('#speedo:not([hidden]) .spd-dial svg')) {
      if (!visible(svg)) continue;
      const strokes = [...svg.querySelectorAll('path, line, circle, ellipse, polyline, polygon')]
        .filter((e) => !e.closest('defs') && visible(e))
        .filter((e) => {
          const s = getComputedStyle(e);
          return (
            s.stroke !== 'none' && parseFloat(s.strokeWidth) > 0 && Number(s.strokeOpacity) > 0
          );
        });
      // Each line of words by the ink of its glyphs (canvas metrics from its baseline), not its
      // line box, whose room above and below the letters would touch a tick that stands clear.
      const ctx = document.createElement('canvas').getContext('2d');
      const inkOf = (run, owner) => {
        const words = run.textContent.trim();
        const ctm = owner.getScreenCTM();
        if (!words || !ctm || !run.getNumberOfChars()) return null;
        const s = getComputedStyle(run);
        ctx.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
        const m = ctx.measureText(words);
        const p = run.getStartPositionOfChar(0);
        const a = new DOMPoint(
          p.x - m.actualBoundingBoxLeft,
          p.y - m.actualBoundingBoxAscent,
        ).matrixTransform(ctm);
        const b = new DOMPoint(
          p.x + m.actualBoundingBoxRight,
          p.y + m.actualBoundingBoxDescent,
        ).matrixTransform(ctm);
        return { left: a.x, top: a.y, right: b.x, bottom: b.y };
      };
      for (const t of svg.querySelectorAll('text')) {
        if (!visible(t) || !t.textContent.trim()) continue;
        const spans = [...t.querySelectorAll('tspan')].filter((s) => !s.querySelector('tspan'));
        const boxes = (spans.length ? spans : [t]).map((r) => inkOf(r, t)).filter(Boolean);
        const touches = (s, q) => {
          const b = s.getBoundingClientRect();
          const w = parseFloat(getComputedStyle(s).strokeWidth) * (s.getScreenCTM()?.a ?? 1);
          if (b.right + w < q.left || b.left - w > q.right) return false;
          if (b.bottom + w < q.top || b.top - w > q.bottom) return false;
          const m = s.getScreenCTM()?.inverse();
          if (!m) return false;
          for (let x = q.left; x <= q.right; x += 1)
            for (let y = q.top; y <= q.bottom; y += 1)
              if (s.isPointInStroke(new DOMPoint(x, y).matrixTransform(m))) return true;
          return false;
        };
        const hit = strokes.find((s) => boxes.some((q) => touches(s, q)));
        if (hit)
          say(
            'dialwords',
            `"${t.textContent.trim()}" on the dial touches a stroke (${hit.tagName}.${hit.getAttribute('class') ?? ''})`,
          );
      }
      // The needle crosses no word on its way: it turns along the track's arc about the hub, and
      // every word but the scale it points at (the tick numbers) stands clear of every angle on
      // it; the reading, which moves with it, of the angle it points at now (r10 V-2).
      const needle = svg.querySelector('.spd-needle-g');
      const hub = needle?.querySelector('.spd-hub');
      const track = svg.querySelector('.spd-track');
      const toUser = svg.getScreenCTM()?.inverse();
      if (needle && hub && track && toUser && visible(needle)) {
        const cx = hub.cx.baseVal.value;
        const cy = hub.cy.baseVal.value;
        // Its shapes as drawn (pointing right), about the hub.
        const shapes = [...needle.querySelectorAll('polygon')].map((p) =>
          [...p.points].map((q) => [q.x - cx, q.y - cy]),
        );
        const reach = Math.max(0, ...shapes.flat().map(([x, y]) => Math.hypot(x, y)));
        const inside = (poly, x, y) => {
          let odd = false;
          for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
            const [xa, ya] = poly[a];
            const [xb, yb] = poly[b];
            if (ya > y !== yb > y && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) odd = !odd;
          }
          return odd;
        };
        // Its angles: the track's arc in steps of a third of a degree or less.
        const length = track.getTotalLength();
        const sweep = Array.from({ length: 721 }, (_, k) => {
          const p = track.getPointAtLength((length * k) / 720);
          return Math.atan2(p.y - cy, p.x - cx);
        });
        const turned = toUser.multiply(needle.getScreenCTM());
        const now = [Math.atan2(turned.b, turned.a)];
        // A 1 px grid over the word's ink (1 px around it), each point turned back by an angle
        // the needle takes and tested against its shapes as drawn.
        const crossed = (q, angles) => {
          for (let x = q.left - 1; x <= q.right + 1; x += 1)
            for (let y = q.top - 1; y <= q.bottom + 1; y += 1) {
              const p = new DOMPoint(x, y).matrixTransform(toUser);
              const dx = p.x - cx;
              const dy = p.y - cy;
              if (Math.hypot(dx, dy) > reach) continue;
              for (const a of angles) {
                const [c, s] = [Math.cos(a), Math.sin(a)];
                if (shapes.some((poly) => inside(poly, dx * c + dy * s, dy * c - dx * s)))
                  return true;
              }
            }
          return false;
        };
        for (const t of svg.querySelectorAll('text')) {
          if (!visible(t) || !t.textContent.trim() || t.closest('.spd-ticks')) continue;
          const reading = t.matches('.spd-num');
          const spans = [...t.querySelectorAll('tspan')].filter((s) => !s.querySelector('tspan'));
          const boxes = (spans.length ? spans : [t]).map((r) => inkOf(r, t)).filter(Boolean);
          if (boxes.some((q) => crossed(q, reading ? now : sweep)))
            say(
              'dialwords',
              `"${t.textContent.trim()}" on the dial lies ${reading ? 'under the needle' : "on the needle's way"}`,
            );
        }
      }
      // No two of its words touch either: the reading ("23.4–25.6") stands clear of the tick
      // numbers ("1", "1K"), which would read as part of it (r10 V-2).
      const inks = [...svg.querySelectorAll('text')]
        .filter((t) => visible(t) && t.textContent.trim())
        .map((t) => [t.textContent.trim(), inkOf(t, t)])
        .filter(([, q]) => q);
      for (let a = 0; a < inks.length; a++)
        for (let b = a + 1; b < inks.length; b++) {
          const [p, q] = [inks[a][1], inks[b][1]];
          if (p.right + 1 < q.left || q.right + 1 < p.left) continue;
          if (p.bottom + 1 < q.top || q.bottom + 1 < p.top) continue;
          say('dialwords', `"${inks[a][0]}" and "${inks[b][0]}" on the dial touch`);
        }
    }
  }

  // ---------- a plan's labels stay on one line (r10 V-3) ----------
  if (only.includes('words'))
    for (const k of document.querySelectorAll('.rs-k')) {
      if (!visible(k)) continue;
      const lines = new Set([...k.getClientRects()].map((r) => Math.round(r.top)));
      const range = document.createRange();
      range.selectNodeContents(k);
      const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
      if (Math.max(lines.size, tops.size) > 1)
        say('words', `the plan's label "${k.textContent.trim()}" wraps`);
    }

  // ---------- the step chips: words on each, one wording in both modes (r10 V-4) ----------
  if (only.includes('chips'))
    for (const b of document.querySelectorAll('.rail-steps .st-b')) {
      if (!visible(b)) continue;
      const words = b.innerText.trim();
      if (!words)
        say('chips', `a step chip shows no words ("${b.getAttribute('aria-label') ?? ''}")`);
      // The plain wording of a version ("6-bit MLX"), never a file's tag ("6bit MLX").
      else if (/\b\d+bit\b/.test(words))
        say('chips', `the step chip "${words}" names a file's tag`);
    }
  // ---------- labels say each word once, in the visitor's words ----------
  // A chip, an option's name, a button and the typing field's example never repeat a
  // word ("4-bit MLX 4bit": numbers and units such as "16 GB" may) nor show an internal name: an
  // action ("set:hw:"), a snake_case or camelCase id, or a short id written in lower case where
  // the page writes it in capitals ("change the api", r8 V-8).
  if (only.includes('labelwords')) {
    const IDS = /\b(?:api|hw|ram|vram|ctx|gpu|cpu|sso|scim|llm|gguf|mlx)\b/;
    const RAW =
      /\b(?:set|focus|narrow|clear|tab):\S|\b[a-z0-9]+_[a-z0-9_]+\b|\b[a-z]+[A-Z][a-z]+\w*\b/;
    const UNIT =
      /^(?:\d[\d.,]*|gb|tb|mb|k|m|b|a|an|the|of|and|or|to|in|on|at|per|for|with|by|x|×|s|tok|w|kw|h|mo|month|day|year|users?|sessions?|seats?)$/;
    const seenLabel = new Set();
    const check = (text, where) => {
      const words = norm(text);
      if (!words || seenLabel.has(words)) return;
      seenLabel.add(words);
      const raw = RAW.exec(words) ?? IDS.exec(words);
      if (raw)
        say('labelwords', `${where} "${words.slice(0, 50)}" shows the internal name "${raw[0]}"`);
      const seen = new Set();
      for (const w of words.toLowerCase().split(/[\s·,:;()/]+/)) {
        const k = w.replace(/[^\p{L}\p{N}]/gu, '');
        if (k.length < 2 || UNIT.test(k) || !/\p{L}/u.test(k)) continue;
        if (seen.has(k)) {
          say('labelwords', `${where} "${words.slice(0, 50)}" says "${w}" twice`);
          break;
        }
        seen.add(k);
      }
    };
    const ownWords = (el) => {
      let s = '';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode())
        if (!t.parentElement.closest('.rail-sr, .sr-only, [hidden], svg')) s += ` ${t.data}`;
      return s;
    };
    for (const el of document.querySelectorAll('.st-b .st-v, .rt-l, .ra > span, .rail-link'))
      if (visible(el)) check(ownWords(el), name(el.closest(CONTROLS) ?? el));
    for (const el of document.querySelectorAll('input[placeholder]'))
      if (shown(el) && !el.value) check(el.placeholder, `the field's example`);
  }

  // ---------- "?" means unknown ----------
  // A question-mark badge (a "?" of its own, or a line that starts with one) sits only in a row
  // whose words say the thing is unknown or not confirmed, never in one that says it meets or fits
  // (r8 V-9).
  if (only.includes('qmark')) {
    const UNKNOWN =
      /unknown|not confirmed|unconfirmed|not published|not known|no published|not stated|no data|not found|missing|\bno\b[^.]*\bconfirmed\b/i;
    const MEETS = /\bmeets\b|\bfits\b/i;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!/^\s*\?(?:\s|$)/.test(t.data)) continue;
      const host = t.parentElement;
      if (!host || host.closest('script, style, title, .rail-sr, .sr-only') || !visible(host))
        continue;
      const row =
        host.closest('li, tr, [role="radio"], [role="option"], button, .rs-kv, p') ?? host;
      const words = norm(row.textContent);
      if (!UNKNOWN.test(words) || MEETS.test(words))
        say(
          'qmark',
          `a "?" badge in ${name(row)} whose words do not say unknown: "${words.slice(0, 60)}"`,
        );
    }
  }

  // ---------- an accessible name starts with what is shown ----------
  // A control's name (its aria-label, else its words for screen readers included) starts with the
  // words it shows, so a voice-control user can say what they see (WCAG 2.5.3, r8 S-8). Controls
  // shown as an icon or a single glyph (the (i), ×) are named by their label alone.
  if (only.includes('names')) {
    const flat = (s) =>
      String(s ?? '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    const spoken = (el) => {
      const by = el.getAttribute('aria-labelledby');
      if (by)
        return by
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ');
      const label = el.getAttribute('aria-label');
      if (label) return label;
      let s = '';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        // Hidden from screen readers, or not drawn at all (display: none: a phone's short words
        // stand in for a wide screen's), is not in the name; a 1 px box for screen readers is.
        const off = t.parentElement.closest('[aria-hidden="true"], [hidden]');
        if ((off && el.contains(off)) || !t.parentElement.getClientRects().length) continue;
        s += ` ${t.data}`;
      }
      return s;
    };
    const drawn = (el) => {
      let s = '';
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const h = t.parentElement;
        if (h.closest('.rail-sr, .sr-only, [hidden], svg') || !visible(h)) continue;
        s += ` ${t.data}`;
      }
      return s;
    };
    for (const el of controls) {
      if (el.matches('input, select, textarea')) continue;
      const shows = flat(drawn(el));
      if (shows.replace(/\s/g, '').length < 2) continue;
      const said = flat(spoken(el));
      if (!said.startsWith(shows))
        say(
          'names',
          `${name(el)} shows "${shows.slice(0, 40)}" but is named "${said.slice(0, 60)}"`,
        );
    }
  }

  // ---------- a list's kinds are one Tab stop ----------
  if (only.includes('kinds')) {
    for (const group of document.querySelectorAll('.rg-tabs, .sl-bands')) {
      if (!visible(group)) continue;
      const stops = [...group.querySelectorAll('button, [role="tab"], [tabindex]')].filter(
        (b) => b.tabIndex >= 0 && !b.disabled && visible(b),
      );
      if (stops.length > 1) say('kinds', `${name(group)} takes ${stops.length} Tab stops, not one`);
    }
  }

  // ---------- a question's (i) keeps off the step chips ----------
  if (only.includes('info')) {
    const chips = [...document.querySelectorAll('.rail-steps .st')]
      .filter((li) => visible(li) && !li.closest('.st-pop'))
      .map((li) => [li, li.getBoundingClientRect()]);
    for (const i of document.querySelectorAll('#rail .rt-i')) {
      if (!shown(i)) continue;
      const r = i.getBoundingClientRect();
      for (const [li, c] of chips)
        if (r.left < c.right && c.left < r.right && r.top < c.bottom && c.top < r.bottom)
          say('info', `${name(i)} overlaps the step chip ${name(li)}`);
    }
  }

  // ---------- phones keep the drawing, and its count inside its card ----------
  if (only.includes('drawing') && innerWidth <= 600 && !sheets.length) {
    const DRAWING_MIN = 64;
    const stage = document.querySelector('.stage');
    const cmp = document.documentElement.classList.contains('vb-comparing');
    if (stage && !stage.classList.contains('cloud-open') && !cmp) {
      const svg = document.querySelector('#bench .bench-plate .iso-svg');
      const h = svg && visible(svg) ? svg.getBoundingClientRect().height : 0;
      if (h < DRAWING_MIN - 0.5)
        say(
          'drawing',
          h
            ? `the build's drawing is ${Math.round(h)} px tall (< ${DRAWING_MIN})`
            : `the build's drawing is not on screen`,
        );
      const count = document.querySelector('.fit-count');
      const card = document.getElementById('bench');
      if (count && card && visible(count) && visible(card)) {
        const a = count.getBoundingClientRect();
        const s = getComputedStyle(card);
        const b = card.getBoundingClientRect();
        const inner = {
          left: b.left + parseFloat(s.borderLeftWidth),
          top: b.top + parseFloat(s.borderTopWidth),
          right: b.right - parseFloat(s.borderRightWidth),
          bottom: b.bottom - parseFloat(s.borderBottomWidth),
        };
        const out = Math.max(
          inner.left - a.left,
          inner.top - a.top,
          a.right - inner.right,
          a.bottom - inner.bottom,
        );
        if (out > 0.5)
          say(
            'drawing',
            `"${norm(count.textContent).slice(0, 30)}" runs ${Math.round(out)} px out of the figure's card`,
          );
      }
    }
  }

  // ---------- the figure's words stay in its column ----------
  // Its callouts, key labels and "Fig. 1" lie inside the figure's column: inside its card, and on
  // wide screens left of the rail laid beside it, never across the rail's words (r9 V-1).
  if (only.includes('column')) {
    const card = document.getElementById('bench');
    const col = card && visible(card) ? card.getBoundingClientRect() : null;
    const rail = document.getElementById('rail');
    const beside =
      rail && visible(rail) && innerWidth >= 1200 ? rail.getBoundingClientRect() : null;
    if (col && col.width) {
      const right = beside && beside.left > col.left ? Math.min(col.right, beside.left) : col.right;
      for (const el of document.querySelectorAll(
        '#bench :is(.bench-keys li, .bench-callout, .bench-corner)',
      )) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const over = Math.max(col.left - r.left, r.right - right);
        if (over > 1)
          say(
            'column',
            `the figure's "${norm(el.textContent).slice(0, 40)}" runs ${Math.round(over)} px out of its column${beside && r.right > beside.left ? ', over the rail' : ''}`,
          );
      }
    }
  }

  // ---------- no bracket left open ----------
  // A line of words is never cut inside an aside: each block of words on screen closes every
  // bracket it opens ("Speed measured on a near setup (not matched", r9 V-5).
  if (only.includes('brackets')) {
    const blocks = document.querySelectorAll(
      ':is(#rail, #orb, #bench, .gauges, .dock) :is(li, p, dd, dt, h2, h3, button, a)',
    );
    const flagged = new Set();
    for (const el of blocks) {
      if (!visible(el) || el.closest('svg')) continue;
      // The innermost block only: a list row's words are read once.
      if (el.querySelector('li, p, dd, dt')) continue;
      const t = norm(el.innerText);
      const open = (t.match(/[([]/g) ?? []).length;
      const shut = (t.match(/[)\]]/g) ?? []).length;
      if (open > shut && !flagged.has(t)) {
        flagged.add(t);
        say('brackets', `${name(el)} leaves a bracket open: "${t.slice(0, 60)}"`);
      }
    }
  }

  // ---------- a figure label names each thing once ----------
  // A callout or key label never says the same name twice across its lines ("COREWEAVE ·
  // PROVIDER ENDPOINT / COREWEAVE", r9 V-12).
  if (only.includes('tagwords')) {
    const labels = [
      ...[...document.querySelectorAll('#bench .bench-callout')].map((g) =>
        [...g.querySelectorAll('text')].map((t) => t.textContent),
      ),
      ...[...document.querySelectorAll('#bench .bench-keys li')]
        .filter(visible)
        .map((li) => [li.textContent]),
    ];
    for (const lines of labels) {
      const parts = lines
        .flatMap((l) => l.split(' · '))
        .map((p) => norm(p).toLowerCase())
        .filter((p) => p.length > 2);
      const twice = parts.find((p, i) => parts.indexOf(p) !== i);
      if (twice)
        say('tagwords', `a figure label says "${twice}" twice: "${norm(lines.join(' / '))}"`);
    }
  }

  // ---------- every option is a card ----------
  // An option of a question is drawn as a card, its edge ≥ 3:1 (contrast): never a bare line of
  // text beside carded ones (r9 V-11). A row led by its glyph (a model's, a machine's) is drawn by
  // its glyph.
  if (only.includes('cards')) {
    for (const el of document.querySelectorAll(
      '#rail .rt:is([role="radio"], [role="option"], .rt-nav)',
    )) {
      if (!shown(el) || el.querySelector(':scope > .rt-g')) continue;
      const s = getComputedStyle(el);
      const edge = parse(s.borderTopColor);
      const fill = parse(s.backgroundColor);
      const drawn =
        (parseFloat(s.borderTopWidth) >= 1 && s.borderTopStyle !== 'none' && edge?.a > 0) ||
        fill?.a > 0.2;
      if (!drawn) say('cards', `${name(el)} is bare text, not a card`);
    }
  }

  // ---------- status lines sit in the band ----------
  // A status line under the reply (voice unavailable, the reader down, an error) is centred on
  // the reply band and, on wide screens, one line: never small print at the screen's left edge
  // (r9 V-7).
  if (only.includes('notes')) {
    const band = document.querySelector('#orb');
    const b = band && visible(band) ? band.getBoundingClientRect() : null;
    for (const id of ['error', 'voice-note', 'reader-note']) {
      const el = document.getElementById(id);
      if (!el || !b || !norm(el.textContent) || !visible(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const rects = [...range.getClientRects()].filter((r) => r.width >= 1);
      if (!rects.length) continue;
      const left = Math.min(...rects.map((r) => r.left));
      const right = Math.max(...rects.map((r) => r.right));
      const off = Math.abs((left + right) / 2 - (b.left + b.right) / 2);
      if (off > 4)
        say(
          'notes',
          `"${norm(el.textContent).slice(0, 40)}" stands ${Math.round(off)} px off the band's centre`,
        );
      const lines = new Set(rects.map((r) => Math.round(r.top / 4)));
      if (innerWidth >= 1200 && lines.size > 1)
        say('notes', `"${norm(el.textContent).slice(0, 40)}" takes ${lines.size} lines`);
    }
  }

  // ---------- the phone's readout line in the body face ----------
  // Phones: the readout line's cost is set in the page's own face, not underlined monospace
  // (r9 V-10).
  if (only.includes('readout') && innerWidth <= 700) {
    for (const el of document.querySelectorAll('#speedo .spd-cost .cost-short')) {
      if (!visible(el)) continue;
      const s = getComputedStyle(el);
      if (/mono/i.test(s.fontFamily))
        say('readout', `the readout's cost "${norm(el.textContent)}" is set in monospace`);
      if (s.textDecorationLine !== 'none')
        say('readout', `the readout's cost "${norm(el.textContent)}" is underlined`);
    }
  }
  return out;
}

/**
 * "N earlier answers" as it stands once tapped: whether its list is open, the answers in it and
 * those not whole on screen or under something, and the slot of the last answer that is a
 * control. In the page.
 */
function earlierOpen() {
  const more = document.querySelector('.rail-steps .st-moreb');
  const list = document.getElementById(more?.getAttribute('aria-controls') ?? '');
  if (!list || list.hidden || more.getAttribute('aria-expanded') !== 'true') return { open: false };
  const rail = document.getElementById('rail')?.getBoundingClientRect();
  const box = {
    left: Math.max(0, rail?.left ?? 0),
    top: Math.max(0, rail?.top ?? 0),
    right: Math.min(innerWidth, rail?.right ?? innerWidth),
    bottom: Math.min(innerHeight, rail?.bottom ?? innerHeight),
  };
  const bad = [];
  const chips = [...list.querySelectorAll('.st-b')];
  for (const b of chips) {
    const r = b.getBoundingClientRect();
    const words = b.textContent.replace(/\s+/g, ' ').trim();
    if (
      r.left < box.left - 0.5 ||
      r.top < box.top - 0.5 ||
      r.right > box.right + 0.5 ||
      r.bottom > box.bottom + 0.5
    )
      bad.push(`"${words}" is not whole on screen`);
    else {
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !b.contains(hit)) bad.push(`"${words}" is under something`);
    }
  }
  // What it lies over it covers whole or not at all: no row or link of the rail half under its
  // edge ("Back: Your shortlist" cut by its foot, r9 V-8).
  const pop = list.getBoundingClientRect();
  for (const el of document.querySelectorAll(
    '#rail :is(a[href], button, [role="button"], li, .rail-link)',
  )) {
    if (list.contains(el) || el.contains(list) || !el.getClientRects().length) continue;
    if (el.closest('[hidden], .leaving') || getComputedStyle(el).visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const across = r.left < pop.right && r.right > pop.left;
    const cut =
      (r.top < pop.bottom - 1 && r.bottom > pop.bottom + 1) ||
      (r.top < pop.top - 1 && r.bottom > pop.top + 1);
    if (across && cut)
      bad.push(`"${el.textContent.replace(/\s+/g, ' ').trim().slice(0, 30)}" is half under it`);
  }
  const last = chips.filter((b) => /^focus:/.test(b.dataset.action ?? '')).at(-1);
  return {
    open: true,
    n: chips.length,
    bad,
    slot: last?.dataset.action.slice(6) ?? null,
  };
}

/**
 * "N earlier answers" holding several (onetap): one tap opens them all, whole and on top, and one
 * tap on the last of them brings its question to the front, the list closed again. Failures.
 */
async function oneTap(page, profile) {
  const more = page.locator('.rail-steps .st-moreb[aria-expanded]');
  if (!(await more.isVisible().catch(() => false))) return [];
  const n = Number(/\d+/.exec((await more.textContent()) ?? '')?.[0] ?? 0);
  const tap = (l) => (profile === 'mobile' ? l.tap() : l.click());
  await tap(more);
  await settle(page);
  let at = await page.evaluate(earlierOpen);
  if (!at.open) return [`onetap: one tap on "${n} earlier answers" opened nothing`];
  // Open, the fold is a show/hide control: it says so, and a tap on it closes the list again.
  const out = [];
  const shown = ((await more.textContent()) ?? '').trim();
  if (!/^Hide\b/.test(shown))
    out.push(`onetap: opened, the fold still says "${shown}", not "Hide"`);
  await tap(more);
  await settle(page);
  const shut = await page.evaluate(() => ({
    open: document.querySelector('.st-pop:not([hidden])') != null,
    label: document.querySelector('.rail-steps .st-moreb')?.textContent.trim(),
  }));
  if (shut.open) out.push('onetap: a tap on "Hide earlier answers" left the list open');
  if (shut.label !== `${n} earlier answers`)
    out.push(`onetap: closed again, the fold says "${shut.label}", not "${n} earlier answers"`);
  await tap(more);
  await settle(page);
  at = await page.evaluate(earlierOpen);
  if (!at.open) return [...out, `onetap: a second tap on "${n} earlier answers" opened nothing`];
  out.push(...at.bad.map((b) => `onetap: ${b} in the earlier answers`));
  if (at.n !== n) out.push(`onetap: "${n} earlier answers" holds ${at.n}`);
  if (!at.slot) return out;
  await tap(page.locator(`.st-pop .st-b[data-action="focus:${at.slot}"]`));
  await settle(page);
  const after = await page.evaluate(() => ({
    front: [...document.querySelectorAll('#rail .rg')].find(
      (g) => !g.hidden && !g.classList.contains('leaving') && g.getClientRects().length,
    )?.dataset.slot,
    open: document.querySelector('.st-pop:not([hidden])') != null,
  }));
  if (after.front !== at.slot)
    out.push(
      `onetap: tapping the ${at.slot} answer brought ${after.front ?? 'nothing'}, not its question`,
    );
  if (after.open) out.push('onetap: the earlier answers stay open after one was tapped');
  return out;
}

/** The More menu's Voice item, opened and read, then closed; null when there is no such item. */
async function voiceItem(page) {
  const more = page.locator('#more-tools');
  if (!(await more.isVisible().catch(() => false))) return null;
  await more.click();
  await page.waitForTimeout(250);
  // The panel is a plain group of buttons (index.html #more-panel), not an ARIA menu.
  const text = await page.evaluate(() => {
    const item = [...document.querySelectorAll('#more-panel .mi')]
      .filter((e) => e.getClientRects().length)
      .find((e) => /voice/i.test(e.textContent));
    return item ? item.textContent.replace(/\s+/g, ' ').trim() : null;
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  return text;
}

/**
 * Share this build, opened from the More menu at a plan (share): the sheet lies whole on screen
 * and on top, and the plan's title stays in sight beside or under it, nothing over it (r9 V-9).
 * Closed again with Escape. Failures.
 */
async function sharePlan(page) {
  const more = page.locator('#more-tools');
  if (!(await more.isVisible().catch(() => false))) return ['share: no More menu at the plan'];
  await more.click();
  await page.waitForTimeout(250);
  const item = page.locator('#share-build');
  if (!(await item.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return ['share: the More menu has no Share this build'];
  }
  await item.click();
  await settle(page);
  const out = await page.evaluate(() => {
    const bad = [];
    const sheet = document.querySelector('#lab[data-mode="share"]:not([hidden])');
    const title = document.querySelector('#rail .rs-title');
    const whole = (r) =>
      r.width > 0 &&
      r.left >= -0.5 &&
      r.top >= -0.5 &&
      r.right <= innerWidth + 0.5 &&
      r.bottom <= innerHeight + 0.5;
    const onTop = (el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit && el.contains(hit));
    };
    if (!sheet) return ['share: Share this build opened no sheet'];
    const s = sheet.getBoundingClientRect();
    if (!whole(s)) bad.push('share: the sheet is not whole on screen');
    const head = sheet.querySelector('.lab-head') ?? sheet;
    if (!onTop(head)) bad.push('share: the sheet is under something');
    if (!title) bad.push("share: the plan's title is gone while the sheet is open");
    else {
      const t = title.getBoundingClientRect();
      if (getComputedStyle(title).visibility !== 'visible' || !whole(t))
        bad.push(`share: the plan's title "${title.textContent.trim()}" is out of sight`);
      else if (!onTop(title))
        bad.push(`share: the plan's title "${title.textContent.trim()}" is under something`);
    }
    return bad;
  });
  await page.keyboard.press('Escape');
  await settle(page);
  return out;
}

/**
 * In the page, at its start: each time the figure grows for a new part (bench.js hero, N-2), the
 * share of its card the drawing takes (what of it shows, the card's edge clipping the rest) and
 * its label, read halfway through (window.__vbHero). Phones only.
 */
function heroWatch() {
  const plate = document.querySelector('#bench > .bench-plate');
  if (!plate) return;
  const seen = (globalThis.__vbHero = []);
  new MutationObserver(() => {
    if (!plate.classList.contains('is-hero') || plate.dataset.heroRead) return;
    plate.dataset.heroRead = '1';
    setTimeout(() => {
      delete plate.dataset.heroRead;
      if (!plate.classList.contains('is-hero')) return;
      const p = plate.getBoundingClientRect();
      const d = plate.querySelector('.bench-parts').getBoundingClientRect();
      const key = plate.querySelector('.bench-hero-key:not([hidden])');
      seen.push({
        wide: (Math.min(d.right, p.right) - Math.max(d.left, p.left)) / p.width,
        tall: (Math.min(d.bottom, p.bottom) - Math.max(d.top, p.top)) / p.height,
        label: key?.textContent.trim() ?? '',
      });
    }, 850);
  }).observe(plate, { attributes: true, attributeFilter: ['class'] });
}

/**
 * The figure's moments full width (hero) on a walk, as heroWatch read them: on phones at least
 * one, each drawing at least 80 % of its card wide (or 85 % of its height) and labelled, one read
 * per count (#bench data-heroes); on wide screens none. That it stays in its card: motion.
 */
async function heroes(page, profile) {
  const { seen, count } = await page.evaluate(() => ({
    seen: globalThis.__vbHero ?? [],
    count: Number(document.getElementById('bench')?.dataset.heroes ?? 0),
  }));
  if (profile !== 'mobile')
    return count ? [`hero: the figure grew ${count} times on a wide screen`] : [];
  const out = [];
  if (!count) out.push('hero: the figure never grew full width as its parts came (r9 N-2)');
  if (seen.length !== count) out.push(`hero: it grew ${count} times, ${seen.length} were seen`);
  for (const s of seen) {
    if (s.wide < 0.8 && s.tall < 0.85)
      out.push(
        `hero: the drawing grew to ${Math.round(s.wide * 100)} % of its card's width, ${Math.round(s.tall * 100)} % of its height`,
      );
    if (!s.label) out.push('hero: the figure grew with no label for its new part');
  }
  return out;
}

/**
 * In the page, from when it is called: every frame, the moves between screens (a part arriving,
 * the figure growing for it, a glide, Compare opening and closing) as they are drawn
 * (window.__vbMotion, read and emptied by motionTaken):
 * - the page wider than the screen (it would scroll sideways or zoom out on a phone);
 * - the figure drawn past its card: its parts (and the hero's label) where the card does not
 *   clip them;
 * - the figure over the rail: what of it shows across a step chip, the question or an option;
 * - the figure over Compare: while the view shows, any of the figure past your column's head
 *   (its clip-path read through its transform) (r10 V-1).
 */
function motionWatch() {
  const seen = (globalThis.__vbMotion = new Map());
  const note = (key, px) => seen.set(key, Math.max(seen.get(key) ?? 0, Math.round(px)));
  const plate = document.querySelector('#bench > .bench-plate');
  const bench = document.getElementById('bench');
  const cut = (a, b) => ({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
  const area = (r) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
  const clips = (el) => {
    const s = getComputedStyle(el);
    return s.overflowX !== 'visible' || /paint|strict|content/.test(s.contain);
  };
  /** #bench's clip-path inset as a box on screen, through its transform (scale and translate). */
  const clipOnScreen = () => {
    const s = getComputedStyle(bench);
    const inset = /^inset\(([^)]*)\)/.exec(s.clipPath)?.[1].split(/\s+/).map(parseFloat);
    if (!inset) return null;
    const [t, r = t, b = t, l = r] = inset;
    const m = new DOMMatrix(s.transform === 'none' ? undefined : s.transform);
    const [ox, oy] = s.transformOrigin.split(' ').map(parseFloat);
    const w = bench.offsetWidth;
    const h = bench.offsetHeight;
    // The untransformed box's corner on screen: the bounding box less what the transform moved.
    const bb = bench.getBoundingClientRect();
    const x0 = bb.left - (ox + m.e - m.a * ox);
    const y0 = bb.top - (oy + m.f - m.d * oy);
    const at = (x, y) => [x0 + ox + m.e + m.a * (x - ox), y0 + oy + m.f + m.d * (y - oy)];
    const [left, top] = at(l, t);
    const [right, bottom] = at(w - r, h - b);
    return { left, top, right, bottom };
  };
  const tick = () => {
    const stacked = !matchMedia('(min-width: 1200px) and (orientation: landscape)').matches;
    requestAnimationFrame(tick);
    const wide = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (wide > innerWidth + 0.5)
      note(`the page is wider than the ${innerWidth} px screen, by up to`, wide - innerWidth);
    if (!plate || !bench || getComputedStyle(bench).visibility === 'hidden') return;
    const p = plate.getBoundingClientRect();
    const drawn = [
      plate.querySelector('.bench-parts'),
      plate.querySelector('.bench-hero-key:not([hidden])'),
    ]
      .filter(Boolean)
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const cmp = document.querySelector('.cmp:not([hidden])');
    const cmpShown = cmp && Number(getComputedStyle(cmp).opacity) > 0.05;
    for (const d of drawn) {
      let shown = clips(plate) ? cut(d, p) : d;
      if (cmpShown) {
        if (Number(getComputedStyle(bench).opacity) < 0.02) continue;
        const clip = clipOnScreen();
        if (clip) shown = cut(shown, clip);
        const head = cmp.querySelector('th.cmp-you')?.getBoundingClientRect();
        const past = head ? area(shown) - area(cut(shown, head)) : area(shown);
        if (past > 4) note("the figure is drawn over Compare, past your column's head", past);
        continue;
      }
      const past = area(shown) - area(cut(shown, p));
      if (past > 4) note('the figure is drawn past its card', past);
      // Stacked layouts (the rail under the card); a wide screen's rail is a panel laid over the
      // playground, the figure fitted beside it (column).
      if (stacked)
        for (const el of document.querySelectorAll(
          '#rail .rail-steps .st-b, #rail .rg:not(.leaving):not([hidden]) :is(.rg-q, .rt)',
        )) {
          const r = el.getBoundingClientRect();
          if (!r.width || area(cut(shown, r)) <= 4) continue;
          note(
            `the figure is drawn over the rail ("${el.textContent.trim().slice(0, 24)}")`,
            area(cut(shown, r)),
          );
        }
    }
  };
  requestAnimationFrame(tick);
}

/** What motionWatch saw since the last read, as failures; emptied. */
function motionTaken() {
  const seen = globalThis.__vbMotion;
  if (!seen) return [];
  const out = [...seen].map(([what, px]) => `motion: during the move ${what} (${px} px)`);
  seen.clear();
  return out;
}

const TAGS_MS = 9000; // how long the opening's labels are watched from the first frame
/**
 * In the page before its scripts (openPage init): every frame of the opening's first TAGS_MS, the
 * cloud's labels that show (opacity over 0.1) and any two of them that overlap
 * (window.__vbTags).
 */
function tagWatch(ms) {
  const out = (globalThis.__vbTags = { frames: 0, hits: {}, done: false });
  const t0 = performance.now();
  const tick = () => {
    out.frames += 1;
    const on = [...document.querySelectorAll('.cloud-tags:not([hidden]) .cloud-tag')]
      .filter((e) => Number(getComputedStyle(e).opacity) > 0.1)
      .map((e) => [e.textContent.trim(), e.getBoundingClientRect()]);
    for (let i = 0; i < on.length; i++)
      for (let j = i + 1; j < on.length; j++) {
        const [a, b] = [on[i][1], on[j][1]];
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 0.5 && y > 0.5) {
          const key = `"${on[i][0]}" and "${on[j][0]}"`;
          out.hits[key] = Math.max(out.hits[key] ?? 0, Math.round(x * y));
        }
      }
    if (performance.now() - t0 < ms) requestAnimationFrame(tick);
    else out.done = true;
  };
  requestAnimationFrame(tick);
}

/** The opening's labels as tagWatch saw them (tags, r9 V-4): no two ever overlap. Failures. */
async function tagHits(page) {
  await page.waitForFunction(() => globalThis.__vbTags?.done, null, { timeout: TAGS_MS + 30_000 });
  const { frames, hits } = await page.evaluate(() => globalThis.__vbTags);
  const out = Object.entries(hits).map(
    ([pair, px]) => `tags: the cloud's labels ${pair} overlap (up to ${px} px²)`,
  );
  if (frames < 30) out.push(`tags: only ${frames} frames of the opening were seen`);
  return out;
}

// A short phone may have less room than the plan's primary rows and actions alone.
// Check every page before clicking: a click can scroll a clipped control into view.
async function shortPlan(page) {
  const viewport = page.viewportSize();
  const plan = page.locator('#rail .rg[data-slot="complete"]:not(.leaving)');
  const rows = plan.locator(
    '.rs-rows > li:not(.rs-fold), .rs-offer > li, .rs-start > :is(a, button), .rg-acts > button',
  );
  const more = plan.locator('.pg-all');
  const fold = plan.locator('.rs-fold-b');
  const next = plan.locator('.pg-next:not([aria-disabled="true"])');
  const failures = [];
  // If the full pager replaces Show fewer, restoring the viewport must not reopen the list.
  const opened = await more.isVisible();
  if (opened) {
    await more.click();
    await settle(page);
  }
  let lostToggle = false;
  for (const [width, height] of [
    [viewport.width, viewport.height], // Check the expanded plan before the short-phone pager takes over.
    [320, 568],
    [360, 640],
    [375, 812], // The Simple desktop plan folds secondary facts into a popover here.
  ]) {
    const size = `${width}x${height}`;
    await page.setViewportSize({ width, height });
    await settle(page);
    if (opened && !(await more.isVisible())) lostToggle = true;
    const first = await plan.innerText();
    // Include every paged-out row, but skip comparisons and repeated facts that Simple mode
    // deliberately leaves out with CSS.
    const missing = new Map(
      await rows.evaluateAll((els) =>
        els
          .filter((el) => el.hidden || getComputedStyle(el).display !== 'none')
          .map((el) => [el.textContent, el.dataset.line]),
      ),
    );
    if (!missing.size) failures.push(`${size} no plan facts to check`);
    const guards = ['clip', 'cover', 'scroll', 'placeholder', 'type'];
    let turns = 0;
    for (;;) {
      const issues = await page.evaluate(inPage, guards);
      const clipped = await plan.evaluate(
        (g) => g.parentElement.scrollHeight > g.parentElement.clientHeight + 1,
      );
      if (clipped) issues.push('plan is taller than its visible area');
      for (const issue of issues) failures.push(`${size} page ${turns + 1} ${issue}`);
      for (const text of await rows.filter({ visible: true }).allTextContents())
        missing.delete(text);
      if (issues.length || !(await next.isVisible())) break;
      if (turns === 24) {
        failures.push(`${size} could not reach the end of the plan`);
        break;
      }
      await next.click();
      turns++;
    }
    // A folded fact can be longer than its inline label. Check its full text in the popover.
    if (await fold.isVisible()) {
      await fold.click();
      const facts = await page
        .locator('.rail-pop[data-for^="fold-"] li:not([hidden]):visible')
        .evaluateAll((els) =>
          els.map((el) =>
            el.matches('.rp-kv')
              ? [...el.children].map((part) => part.textContent).join(': ')
              : el.textContent,
          ),
        );
      await page.keyboard.press('Escape');
      for (const [text, line] of missing) if (facts.includes(line)) missing.delete(text);
    }
    if (missing.size)
      failures.push(`${size} unreachable plan rows: ${[...missing.keys()].join(', ')}`);
    const prev = plan.locator('.pg-prev');
    for (let i = 0; i < turns; i++) await prev.click();
    if ((await plan.innerText()) !== first)
      failures.push(`${size} Previous did not return to the first page`);
  }
  await page.setViewportSize(viewport);
  await settle(page);
  if (opened && (await plan.evaluate((g) => g.classList.contains('is-all')))) {
    if (lostToggle)
      failures.push('resizing reopened the expanded plan after Show fewer disappeared');
    await more.click();
    await settle(page);
  }
  return failures;
}

// A panel without an options list gets its pager during layout. Wait for the old controls
// to leave after More, then check that the visitor can reach the model's user count.
async function memberPages(page) {
  const panel = page.locator('#rail .rg[data-slot="members"]:not(.leaving)');
  await page.locator('.rail-link[data-lead="g-members"]').click();
  await settle(page);
  // Check before clicking: Playwright can scroll a clipped More button into view.
  const viewport = page.viewportSize();
  const more = panel.locator('.pg-all');
  const back = page.locator('.rail-link[data-lead="g-complete"]');
  const failures = [];
  for (const [width, height] of [
    [320, 568],
    [360, 568],
    [360, 640],
    [360, 740],
  ]) {
    await page.setViewportSize({ width, height });
    await settle(page);
    const issues = await page.evaluate(inPage, ['clip', 'cover', 'scroll', 'placeholder']);
    const moreBox = (await more.isVisible()) ? await more.boundingBox() : null;
    const backBox = (await back.isVisible()) ? await back.boundingBox() : null;
    if (
      !moreBox ||
      moreBox.x < 0 ||
      moreBox.y < 0 ||
      moreBox.x + moreBox.width > width ||
      moreBox.y + moreBox.height > height
    )
      issues.push('More is not fully visible in the viewport');
    else if (!backBox || moreBox.y + moreBox.height > backBox.y)
      issues.push('More is not above the Back link');
    for (const issue of issues) failures.push(`${width}x${height} ${issue}`);
  }
  await page.setViewportSize(viewport);
  await settle(page);
  const opened = await more.isVisible();
  if (opened) {
    await more.click();
    await settle(page);
  }
  const users = panel.locator('[data-set="users@d0"]');
  const next = panel.locator('.pg-next:not([aria-disabled="true"])');
  if (!(await users.isVisible()) && (await next.isVisible())) {
    await next.click();
    await settle(page);
  }
  const reached = (await users.isVisible()) && (!opened || (await more.isVisible()));
  await back.click();
  await settle(page);
  if (!reached) failures.push('could not reach the user count after More');
  return failures;
}

// The route walked in Advanced mode too, whose plan opens every panel (panels).
const PANELS_ROUTE = 'own';
/**
 * The panels off a plan, each opened, checked and closed again: compare (simple mode), then in
 * Advanced the plan itself, the capacity map and the lab's panels (the formula, the what-if, Run
 * it). With the question check, Undo brings a question back while each is open (checked), and
 * Redo the plan. Back in simple mode after. `i`: the first screen's number. The figure's scale is
 * not compared across them (a panel moves the figure out of its way).
 */
async function panels(page, check, i) {
  const open = async (control, what, { back = false } = {}) => {
    if (!(await control.isVisible().catch(() => false))) return false;
    await control.click();
    await settle(page);
    await check(i++, what, { figure: false });
    if (back && only.includes('question')) {
      // Undo is pressed by a pointer that then moves on (no hover state left on it).
      await page.locator('#undo').click();
      await page.mouse.move(0, 0);
      await settle(page);
      await check(i++, `${what}, a question back`, { figure: false });
      await page.locator('#redo').click();
      await settle(page);
    }
    return true;
  };
  const close = async () => {
    await page.keyboard.press('Escape');
    await settle(page);
  };
  // A lab panel or the map closes by its own button again, as a pointer user does (unless the
  // question Undo brought back on a phone closed it).
  const shut = async (control) => {
    if ((await control.getAttribute('aria-expanded')) !== 'true') return;
    await control.click();
    await settle(page);
  };
  const live = '.rg:not(.leaving):not([hidden])';
  if (await open(page.locator(`${live} [data-action^="compare:"]`).first(), 'compare'))
    await close();
  // The switch is flipped by a pointer that then moves on (no hover state left on it).
  await page.locator('#advanced').click();
  await page.mouse.move(0, 0);
  await settle(page);
  await check(i++, 'advanced plan', { figure: false });
  const map = page.locator('#capmap-toggle');
  if (await open(map, 'capacity map', { back: true })) await shut(map);
  for (const lab of ['physics', 'whatif', 'launch']) {
    const button = page.locator(`[data-lab="${lab}"]`).locator('visible=true').first();
    if (await open(button, lab, { back: true })) await shut(button);
  }
  await page.locator('#advanced').click();
  await settle(page);
}

const failures = [];
const server = await ensureServer();
const browser = await launch();
let screens = 0;
let hoverRead = !only.includes('hover');
try {
  for (const profile of profilesAsked())
    for (const theme of themesAsked())
      for (const route of routes)
        for (const mode of route === PANELS_ROUTE ? ['simple', 'advanced'] : ['simple']) {
          let opened;
          // The opening's labels are watched from its first frame, once per profile and theme.
          const watchTags = only.includes('tags') && route === routes[0] && mode === 'simple';
          try {
            opened = await openPage(browser, profile, theme, {
              mode,
              init: watchTags ? { fn: tagWatch, arg: TAGS_MS } : null,
            });
          } catch (error) {
            failures.push(`${profile} ${theme} ${route} ${mode}: ${error.message}`);
            continue;
          }
          const { context, page, errors } = opened;
          if (watchTags)
            for (const f of await tagHits(page)) failures.push(`${profile} ${theme} opening ${f}`);
          if (!hoverRead) {
            hoverRead = true;
            failures.push(...(await page.evaluate(hoverRules)));
          }
          const named = mode === 'simple' ? route : `${route} ${mode}`;
          const where = (i, what) => `${profile} ${theme} ${named} #${i} (${what})`;
          // The drawing's scale on each screen, by the layout it is drawn in (figure).
          const scales = new Map();
          const check = async (i, what, { figure = true } = {}) => {
            screens += 1;
            // The move into this screen, frame by frame (motionWatch).
            if (only.includes('motion'))
              for (const f of await page.evaluate(motionTaken))
                failures.push(`${where(i, what)} ${f}`);
            const found = await page.evaluate(inPage, only);
            for (const f of found) failures.push(`${where(i, what)} ${f}`);
            if (figure && only.includes('figure')) {
              const fig = await page.evaluate(figureOf);
              const was = fig && scales.get(fig.layout);
              if (was && Math.abs(fig.width / was.width - 1) > FIGURE_DRIFT)
                failures.push(
                  `${where(i, what)} figure: the drawing is ${Math.round(fig.width)} px wide, ${Math.round(was.width)} px at #${was.i} (${was.what}), in the same layout (${fig.layout})`,
                );
              if (fig) scales.set(fig.layout, { width: fig.width, i, what });
            }
            if (shots)
              await page.screenshot({
                path: join(
                  shots,
                  `${profile}-${theme}-${named.replace(' ', '-')}-${String(i).padStart(2, '0')}.png`,
                ),
              });
          };
          try {
            if (only.includes('hero')) await page.evaluate(heroWatch);
            if (only.includes('motion')) await page.evaluate(motionWatch);
            const walked = await walk(page, route, check);
            for (const f of walked.failures) failures.push(`${profile} ${theme} ${named} ${f}`);
            if (only.includes('hero'))
              for (const f of await heroes(page, profile))
                failures.push(`${where(walked.steps, 'parts arriving')} ${f}`);
            if (only.includes('share'))
              for (const f of await sharePlan(page))
                failures.push(`${where(walked.steps, 'Share this build')} ${f}`);
            if (only.includes('srcpop'))
              for (const f of await page.evaluate(sourcePops))
                failures.push(`${where(walked.steps, 'sources')} ${f}`);
            const i = walked.steps;
            // The voice endpoints answer 503 here: once a reply tried to speak, the More menu says
            // so instead of offering Voice on.
            if (only.includes('status') && route === routes[0]) {
              const item = await voiceItem(page);
              if (item == null || !/unavailable/i.test(item))
                failures.push(
                  `${where(i, 'More menu')} status: the voice endpoints are down but the menu says "${item}"`,
                );
            }
            if (profile === 'mobile' && (route === PANELS_ROUTE || route === 'rent')) {
              if (only.includes('plan'))
                for (const f of await shortPlan(page))
                  failures.push(`${where(i, 'Your plan')} ${f}`);
              if (only.includes('members') && mode === 'advanced')
                for (const f of await memberPages(page))
                  failures.push(`${where(i, 'Models on this machine')} ${f}`);
            }
            if (route === PANELS_ROUTE && mode === 'simple') await panels(page, check, i + 10);
            if (only.includes('onetap'))
              for (const f of await oneTap(page, profile))
                failures.push(`${where(i, 'earlier answers')} ${f}`);
            // A step reopened from its chip in the step bar: one way back to the build (repeats),
            // and every other check too. Then the hardware step reopened (its chip may wait behind
            // "+n"): every kind shows as a tab, and the tabs wrap, never scroll sideways (scroll).
            const chip = page.locator('.rail-steps .st-b[data-action^="focus:"]').first();
            if (await chip.isVisible().catch(() => false)) {
              await chip.click();
              await settle(page);
              await check(i + 1, 'a step reopened');
            }
            const hw = page.locator('.rail-steps .st-b[data-action="focus:hw"]');
            const fold = page.locator('.rail-steps .st-moreb');
            if (
              !(await hw.isVisible().catch(() => false)) &&
              (await fold.isVisible().catch(() => false))
            ) {
              await fold.click();
              await settle(page);
            }
            if (await hw.isVisible().catch(() => false)) {
              await hw.click();
              await settle(page);
              await check(i + 2, 'hardware reopened');
            }
            if (errors.length) failures.push(`${where(i, 'page')} errors: ${errors.join(' | ')}`);
          } finally {
            await context.close();
          }
        }
} finally {
  await browser.close();
  server?.kill();
}
report(failures, `${screens} screens: ${only.join(', ')} hold`);
