// Guided tour (tour.json): "Take the tour" or ?tour=1 walks through a few steps by clicking the
// real controls, so the rail, the figure and the gauges react exactly as they do for a visitor.
// Where a step has no control on screen, the same click action is committed through app.js
// (`act`). A step waits on screen until Next: nothing advances by itself.
// The card never covers what a step points at: on wide screens it stands beside the ringed part
// (or in the band above the dock); on phones it sits at the top and the page starts below it.
// No microphone, and no voice unless the visitor opts in on the card.
// Controls: Back / Next / Exit, and →, ←, Esc while the tour runs. Back replays the script from
// the start without pauses up to the step before (the steps are deterministic).
import script from './tour.json' with { type: 'json' };

const STEPS = script.steps;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = () => matchMedia('(max-width: 600px)').matches;
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
/** One frame, then a little: enough for a render and a rail update. */
const settle = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)));
const GAP = 16;
const EDGE = 12;

/**
 * What a step points at, as a box on screen. A part without a box of its own (display: contents,
 * as #speedo is) is the union of what it lays out; null when nothing of it shows.
 */
export function boxOf(el) {
  if (!el) return null;
  const own = el.getBoundingClientRect();
  if (own.width && own.height) return own;
  let box = null;
  for (const child of el.children) {
    const r = boxOf(child);
    if (!r) continue;
    box = box
      ? {
          left: Math.min(box.left, r.left),
          top: Math.min(box.top, r.top),
          right: Math.max(box.right, r.right),
          bottom: Math.max(box.bottom, r.bottom),
        }
      : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  return box && { ...box, width: box.right - box.left, height: box.bottom - box.top };
}
/** Pixels of overlap between two boxes ({ left, top, right, bottom }). */
const overlap = (a, b) =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));

const TEXT_MAX = 400; // text nodes read for a part's words (textBoxes): a whole rail has fewer
/** The boxes of the words a part shows, line by line (hidden text has none). */
function textBoxes(el) {
  if (!el) return [];
  const boxes = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walker.nextNode(), k = 0; n && k < TEXT_MAX; n = walker.nextNode()) {
    if (!n.data.trim()) continue;
    k += 1;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (r.width && r.height) boxes.push(r);
  }
  return boxes;
}

// A ring keeps at most this much empty room between a part's edge and what the part shows;
// past it, that side of the ring comes in to the content (a rail centred in its column, r10 V-5).
export const SPOT_SLACK = 24;
const SHOWN_PARTS =
  'button, input, select, textarea, a[href], img, svg, canvas, [role="button"], [role="img"]';
/**
 * The box a ring goes round: the part's own box (boxOf), each side brought in to what the part
 * shows (its words and controls) where it runs more than SPOT_SLACK px past them.
 */
export function spotBox(el) {
  const own = boxOf(el);
  // A drawing (an SVG part) shows itself whole.
  if (!own || !(el instanceof HTMLElement)) return own;
  const shown = [
    ...textBoxes(el),
    ...[...el.querySelectorAll(SHOWN_PARTS)]
      .filter((x) => !x.closest('[hidden]') && !x.parentElement?.closest('svg'))
      .map((x) => x.getBoundingClientRect()),
  ].filter((r) => r.width > 1 && r.height > 1);
  if (!shown.length) return own;
  const left = Math.min(...shown.map((r) => r.left));
  const top = Math.min(...shown.map((r) => r.top));
  const right = Math.max(...shown.map((r) => r.right));
  const bottom = Math.max(...shown.map((r) => r.bottom));
  // A side comes in only past the slack, and then stays a little outside what shows.
  const box = {
    left: left - own.left > SPOT_SLACK ? left - 8 : own.left,
    top: top - own.top > SPOT_SLACK ? top - 8 : own.top,
    right: own.right - right > SPOT_SLACK ? right + 8 : own.right,
    bottom: own.bottom - bottom > SPOT_SLACK ? bottom + 8 : own.bottom,
  };
  return { ...box, width: box.right - box.left, height: box.bottom - box.top };
}

/**
 * @param {object} hooks
 * @param {(action: string) => void} hooks.act commit a click action (app.js onClick)
 * @param {(quiet: boolean) => void} hooks.quiet keep the voice silent for tour replies
 * @param {() => boolean} hooks.voice whether the demo has a voice at all
 * @param {(mode?: string) => string|boolean} hooks.mode with a mode ('simple' | 'advanced'),
 *   switch to it; without, the mode in use
 * @param {() => void} hooks.onRoom the page's room changed (the card's height, on phones taken
 *   out of the page): what fits its room measures again
 * @param {{ save: () => unknown, restore: (saved: unknown) => void }} [hooks.keep] the
 *   visitor's build: saved when the tour starts and put back when it closes (it plays a build of
 *   its own)
 */
export function createTour({
  act,
  quiet,
  voice,
  mode = () => 'simple',
  onRoom = () => {},
  keep = null,
}) {
  const button = document.getElementById('tour-start');
  let bar = null;
  let at = -1; // the step on screen; STEPS.length = the end card
  let run = 0; // bumped to cancel the step that is playing
  let busy = false; // the step on screen is still clicking its controls
  let hurry = false; // Next was pressed meanwhile: finish them at once, then go on
  let voiceOptIn = false;
  let spots = [];
  let skipped = [];
  let modeBefore = null; // the visitor's mode, put back when the tour ends
  let buildBefore = null; // the visitor's build (hooks.build), put back when the tour ends

  /** Wait `ms`; false when the step was cancelled meanwhile; ends at once when Next was pressed. */
  async function sleep(ms, id) {
    for (let left = ms; left > 0; left -= 100) {
      if (id !== run) return false;
      if (hurry) return true;
      await new Promise((r) => setTimeout(r, Math.min(100, left)));
    }
    return id === run;
  }
  /** The first element a selector (or list of them) finds, waiting up to `ms` for it. */
  async function find(sel, ms, id) {
    const list = Array.isArray(sel) ? sel : [sel];
    const end = performance.now() + ms;
    for (;;) {
      for (const s of list) {
        const el = document.querySelector(s);
        if (el && !el.closest('[hidden], [inert]')) return el;
      }
      if (performance.now() > end || id !== run) return null;
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  /** One op of a step: its control on screen if there is one, else the click action. */
  async function perform(op, fast, id) {
    if (op.wait != null) return fast ? settle() : sleep(op.wait, id);
    if (op.mode) {
      if (mode() !== op.mode) mode(op.mode);
      return settle();
    }
    const wait = fast ? 600 : 1500;
    let el = null;
    if (op.bay) el = await find(`#bench .bench-bay[data-slot="${op.bay}"]`, wait, id);
    else if (op.click) el = await find(op.click, wait, id);
    else if (op.action) el = await find(`[data-action="${CSS.escape(op.action)}"]`, wait, id);
    if (id !== run) return;
    // The focus stays on the tour's own controls while it drives the page (S-6): a panel the
    // click opens takes it (Run it's ×), and Enter must still press Next.
    const held = bar?.contains(document.activeElement) ? document.activeElement : null;
    const holdFocus = () => {
      if (held?.isConnected && !bar.contains(document.activeElement))
        held.focus({ preventScroll: true });
    };
    if (el) {
      if (typeof el.click === 'function') el.click();
      else
        el.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
        );
    } else if (op.action) act(op.action);
    else if (!op.optional) skipped.push(op.click ?? op.bay);
    holdFocus();
    await settle();
    if (id === run) holdFocus();
  }

  // ---------- steps ----------
  async function play(index, { fast = false } = {}) {
    const id = ++run;
    unspot();
    at = index;
    if (index >= STEPS.length) return showEnd();
    const step = STEPS[index];
    skipped = [];
    busy = true;
    if (!fast) {
      caption(step, index);
      // The part is ringed while the step works on it (the figure as its parts arrive), and
      // again once it is done.
      if (step.do?.length) spot(step.spot);
    }
    for (const op of step.do ?? []) {
      await perform(op, fast || hurry, id);
      if (id !== run) return;
    }
    busy = false;
    if (fast) return;
    if (skipped.length)
      note('Part of this step is not available in this build, so it was skipped.');
    spot(step.spot);
    // Next while the step was still clicking: it is done now, on to the next one.
    if (hurry) {
      hurry = false;
      play(index + 1);
    }
  }

  /** Back (or a jump): replay from the start without pauses, then play `index` as usual. */
  async function jump(index) {
    const id = ++run;
    hurry = false;
    index = Math.max(0, Math.min(index, STEPS.length));
    unspot();
    tidy();
    showBusy(index);
    for (let i = 0; i < index; i++) {
      await play(i, { fast: true });
      if (run !== id + i + 1) return; // a newer jump took over
    }
    play(index);
  }

  /** Close what a step may have left open (the Run it panel, a source), before a replay. */
  function tidy() {
    document.querySelector('.src-pop:not([hidden]) .src-x')?.click();
    document.querySelector('#lab:not([hidden]) .lab-x')?.click();
  }

  // ---------- the card ----------
  function build() {
    bar = document.createElement('section');
    bar.className = 'tour';
    bar.setAttribute('aria-label', 'Guided tour');
    bar.tabIndex = -1;
    bar.innerHTML =
      `<p class="tour-n"></p>` +
      `<div class="tour-live" aria-live="polite" aria-atomic="true">` +
      `<h2 class="tour-t"></h2><p class="tour-c"></p><p class="tour-say" hidden></p>` +
      `<p class="tour-note" hidden></p></div>` +
      `<div class="tour-ctl">` +
      `<button type="button" data-t="back" aria-keyshortcuts="ArrowLeft">Back</button>` +
      `<button type="button" class="tour-bar-next" data-t="next" aria-keyshortcuts="ArrowRight">Next</button>` +
      // The end card's own button: Next never restarts the tour.
      `<button type="button" class="tour-restart" data-t="restart" hidden>Start again</button>` +
      `<label class="tour-voice" hidden><input type="checkbox" data-t="voice" /> Read aloud</label>` +
      `<button type="button" data-t="exit" aria-keyshortcuts="Escape">Close tour</button>` +
      `</div>`;
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-t]');
      if (!b) return;
      ({ back, next, exit, restart: () => jump(0) })[b.dataset.t]?.();
    });
    bar.querySelector('[data-t="voice"]').addEventListener('change', (e) => {
      voiceOptIn = e.target.checked;
      quiet(!voiceOptIn);
    });
    ring = document.createElement('div');
    ring.className = 'tour-ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.hidden = true;
    document.body.append(ring, bar);
  }
  const syncHeight = () => {
    if (!bar) return;
    document.documentElement.style.setProperty('--tour-h', `${Math.ceil(bar.offsetHeight)}px`);
    onRoom();
    place();
  };
  const ro = new ResizeObserver(syncHeight);
  let replyWatch = null; // the reply (#orb) changing re-places the card (start)

  /**
   * Wide screens: the card stands where it covers nothing the step points at, nor the speed
   * gauge's reading, the words of the part pointed at or the reply. First choice is the band
   * above the dock, left of the reply; then beside the ringed part (left, right: tops level, then
   * bottoms level, so a card taller than a low part such as the gauge rises away from the reply
   * under it), above and below it, beside the gauge, then the page's other corners. When none is
   * clear (a part as wide as the page), the place that hides fewest words, then covers least of
   * the part. Phones: tour.css keeps it at the top of the page.
   */
  function place() {
    if (!bar) return;
    const dock = document.querySelector('.dock')?.getBoundingClientRect().height ?? 0;
    document.documentElement.style.setProperty('--tour-dock', `${Math.ceil(dock)}px`);
    if (narrow()) {
      bar.style.removeProperty('left');
      bar.style.removeProperty('top');
      return;
    }
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    const floor = innerHeight - dock - EDGE;
    const band = { left: 24, top: floor - h };
    const t = ringBox();
    const gauge = boxOf(document.getElementById('speedo'));
    const clampY = (y) => Math.max(EDGE, Math.min(y, floor - h));
    const clampX = (x) => Math.max(EDGE, Math.min(x, innerWidth - w - EDGE));
    const options = [
      band,
      ...(t
        ? [
            { left: t.left - w - GAP * 2, top: clampY(t.top) },
            { left: t.right + GAP * 2, top: clampY(t.top) },
            { left: t.right + GAP * 2, top: clampY(t.bottom - h) },
            { left: t.left - w - GAP * 2, top: clampY(t.bottom - h) },
            { left: clampX(t.left), top: t.top - h - GAP * 2 },
            { left: clampX(t.left), top: t.bottom + GAP * 2 },
          ]
        : []),
      ...(gauge
        ? [
            { left: gauge.right + GAP * 2, top: floor - h },
            { left: clampX(gauge.left), top: gauge.top - h - GAP * 2 },
          ]
        : []),
      { left: 24, top: EDGE },
      { left: innerWidth - w - 24, top: floor - h },
      { left: innerWidth - w - 24, top: EDGE },
    ];
    const inside = (o) =>
      o.left >= EDGE && o.top >= EDGE && o.left + w <= innerWidth - EDGE && o.top + h <= floor;
    const cardAt = (o) => ({ left: o.left, top: o.top, right: o.left + w, bottom: o.top + h });
    // The ring sits 4-9 px outside the part (tour.css): keep clear of it too.
    const ringed = t && {
      left: t.left - GAP,
      top: t.top - GAP,
      right: t.right + GAP,
      bottom: t.bottom + GAP,
    };
    const covers = (o) => (ringed ? overlap(cardAt(o), ringed) : 0);
    // What stays readable wherever the card goes: the gauge (its reading), the words of the part
    // pointed at, the reply (#orb) and the rail's live question (its step chips, the question, its
    // options and its way on: V-2). The gauge, the reply and the rail keep a margin: the reply
    // slides a few px as it arrives, and the card is placed while it does.
    const pad = (r) => ({
      left: r.left - GAP / 2,
      top: r.top - GAP / 2,
      right: r.right + GAP / 2,
      bottom: r.bottom + GAP / 2,
    });
    // A part with no words (the way-on bar when there is none) has nothing to keep readable.
    const rail = [
      ...document.querySelectorAll(
        '#rail .rail-steps, #rail .rg:not(.leaving):not([hidden]), #rail .rail-next',
      ),
    ]
      .filter((el) => el.textContent.trim())
      .map(boxOf)
      .filter(Boolean);
    const words = [
      ...(gauge ? [pad(gauge)] : []),
      ...textBoxes(spots[0]),
      ...textBoxes(document.getElementById('orb')).map(pad),
      ...rail.map(pad),
    ];
    const hides = (o) => words.reduce((n, r) => n + overlap(cardAt(o), r), 0);
    const fits = options.filter(inside);
    const pick =
      fits.find((o) => !covers(o) && !hides(o)) ??
      fits.reduce((best, o) => {
        const d = hides(o) - hides(best);
        return d < 0 || (d === 0 && covers(o) < covers(best)) ? o : best;
      }, fits[0] ?? band);
    bar.style.left = `${Math.round(pick.left)}px`;
    bar.style.top = `${Math.round(Math.max(EDGE, pick.top))}px`;
  }
  const onResize = () => place();

  function caption(step, index) {
    bar.querySelector('.tour-n').textContent = `Step ${index + 1} of ${STEPS.length}`;
    bar.querySelector('.tour-t').textContent = step.title;
    bar.querySelector('.tour-c').textContent = step.caption ?? '';
    const say = bar.querySelector('.tour-say');
    say.hidden = !step.say;
    say.innerHTML = step.say ? `<span class="tour-sl">Or say:</span> “${esc(step.say)}”` : '';
    note('');
    bar.querySelector('[data-t="back"]').disabled = index === 0;
    // The last step's button ends the tour (its closing card), so it says so.
    const next = bar.querySelector('.tour-bar-next');
    next.hidden = false;
    next.textContent = index === STEPS.length - 1 ? 'Finish' : 'Next';
    bar.querySelector('.tour-restart').hidden = true;
    bar.classList.remove('is-end');
  }
  function note(text) {
    const n = bar.querySelector('.tour-note');
    n.textContent = text;
    n.hidden = !text;
  }
  function showBusy(index) {
    bar.querySelector('.tour-n').textContent = `Step ${index + 1} of ${STEPS.length}`;
    bar.querySelector('.tour-t').textContent = 'One moment…';
    bar.querySelector('.tour-say').hidden = true;
    bar.querySelector('.tour-c').textContent = 'Setting up the earlier steps again.';
  }
  function showEnd() {
    unspot();
    at = STEPS.length;
    busy = false;
    bar.classList.add('is-end');
    bar.querySelector('.tour-n').textContent = 'Done';
    bar.querySelector('.tour-t').textContent = script.end.title;
    bar.querySelector('.tour-say').hidden = true;
    bar.querySelector('.tour-c').textContent = script.end.caption;
    note('');
    // The tour stops here: Next has nothing further; Start again is its own button, and the
    // focus Next had moves to it.
    const next = bar.querySelector('.tour-bar-next');
    const restart = bar.querySelector('.tour-restart');
    const had = document.activeElement === next;
    next.hidden = true;
    restart.hidden = false;
    bar.querySelector('[data-t="back"]').disabled = false;
    if (had) restart.focus({ preventScroll: true });
    place();
  }

  // ---------- spotlight ----------
  // A ring drawn over the page around the part (an element of its own, so a part of the drawing,
  // an SVG group, can be ringed too). It follows the part while it moves or is redrawn.
  let ring = null;
  let spotSel = null;
  let frame = 0;
  let last = '';
  /** The box the ring goes round: fitted to what the part shows; the phone's figure card whole. */
  const ringBox = () => (spotSel === PHONE_FIGURE ? boxOf(spots[0]) : spotBox(spots[0]));
  function track() {
    frame = 0;
    if (!bar || !spotSel) return;
    if (!spots[0]?.isConnected) {
      const el = document.querySelector(spotSel);
      spots = el ? [el] : [];
    }
    const r = ringBox();
    const key = r ? [r.left, r.top, r.width, r.height].map(Math.round).join() : '';
    if (key !== last) {
      last = key;
      ring.hidden = !r;
      if (r) {
        ring.style.left = `${Math.round(r.left) - 6}px`;
        ring.style.top = `${Math.round(r.top) - 6}px`;
        ring.style.width = `${Math.round(r.width) + 12}px`;
        ring.style.height = `${Math.round(r.height) + 12}px`;
      }
      place();
    }
    frame = requestAnimationFrame(track);
  }
  // A part still being drawn (the figure is drawn in slices after a pick): wait for it, up to 3 s,
  // so the ring always lands on what the step points at.
  let spotWait = 0;
  // On a phone the figure is a card a little taller than a chip row: a part of its drawing is ringed
  // as the card itself, whose edge clips the drawing (r9 V-2: a ring around the camera's box ran
  // over the chips and the title below it).
  const PHONE_FIGURE = '#bench > .bench-plate';
  function spot(selectors, tries = 0) {
    unspot();
    for (const asked of selectors ?? []) {
      const s = narrow() && asked.startsWith('#bench ') ? PHONE_FIGURE : asked;
      const el = document.querySelector(s);
      const box = boxOf(el);
      if (!box || el.closest('[hidden]')) continue;
      spots.push(el);
      spotSel = s;
      // On a phone the page scrolls: bring the part into view (a no-op when it already is),
      // clear of the card above and of the reply and dock that stick to the bottom. A part taller
      // than the room between them shows its top, where its heading and first controls are.
      if (narrow()) {
        const foot = document.querySelector('.dock')?.parentElement;
        const footH = foot ? Math.ceil(foot.getBoundingClientRect().height) : 0;
        document.documentElement.style.setProperty('--tour-foot', `${footH}px`);
        const room = innerHeight - (bar?.offsetHeight ?? 0) - footH;
        // A part without a box of its own (display: contents) scrolls by its first laid-out part.
        const shown = el.getClientRects().length
          ? el
          : [...el.querySelectorAll('*')].find((x) => x.getClientRects().length && boxOf(x));
        shown?.scrollIntoView({
          block: box.height > room ? 'start' : 'nearest',
          behavior: reduced() ? 'auto' : 'smooth',
        });
      }
      break;
    }
    if (spotSel) track();
    else if (selectors?.length && tries < 36) {
      spotWait = setTimeout(() => spot(selectors, tries + 1), 80);
      place();
    } else place();
  }
  function unspot() {
    cancelAnimationFrame(frame);
    clearTimeout(spotWait);
    frame = 0;
    spots = [];
    spotSel = null;
    last = '';
    if (ring) ring.hidden = true;
  }

  // ---------- controls ----------
  /** Next: the step on screen finishes its clicks at once, then the next one plays. */
  function next() {
    if (at >= STEPS.length) return;
    if (busy) hurry = true;
    else play(at + 1);
  }
  function back() {
    jump(at - 1);
  }

  // Window, capture phase: the tour's keys win over the page's (history arrows, push to talk)
  // while it runs. Typing fields keep theirs.
  function onKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"]'))
      return;
    const own = t instanceof Element && t.closest('.tour button');
    // Space presses a focused tour button; elsewhere it must not start push to talk.
    if (e.key === ' ') {
      if (!own) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      return;
    }
    const handled = {
      ArrowRight: next,
      ArrowLeft: () => at > 0 && back(),
      Escape: exit,
    }[e.key];
    if (!handled) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) handled();
  }
  // The keyup of Space must not reach push to talk either.
  const onKeyUp = (e) => {
    if (
      e.key === ' ' &&
      bar &&
      !(e.target instanceof Element && e.target.closest('input, textarea, .tour button'))
    )
      e.stopImmediatePropagation();
  };

  function start() {
    if (bar) return jump(0);
    modeBefore = mode();
    buildBefore = keep?.save() ?? null;
    quiet(!voiceOptIn);
    build();
    ro.observe(bar);
    // The reply changes after the step is placed (its spoken result line arrives): the card moves
    // clear of its words, once a frame.
    const orb = document.getElementById('orb');
    if (orb) {
      let queued = 0;
      replyWatch = new MutationObserver(() => {
        queued ||= requestAnimationFrame(() => {
          queued = 0;
          place();
        });
      });
      replyWatch.observe(orb, { childList: true, subtree: true, characterData: true });
    }
    bar.querySelector('.tour-voice').hidden = !voice();
    document.documentElement.classList.add('touring');
    addEventListener('keydown', onKey, true);
    addEventListener('keyup', onKeyUp, true);
    addEventListener('resize', onResize, { passive: true });
    button?.setAttribute('aria-expanded', 'true');
    bar.focus({ preventScroll: true });
    play(0);
  }
  function exit() {
    if (!bar) return;
    run += 1;
    busy = false;
    hurry = false;
    unspot();
    // What the tour opened (the Run it panel, a source) closes with it.
    tidy();
    ro.disconnect();
    replyWatch?.disconnect();
    replyWatch = null;
    bar.remove();
    ring.remove();
    ring = null;
    bar = null;
    at = -1;
    quiet(false);
    // The visitor's own mode comes back.
    if (modeBefore && mode() !== modeBefore) mode(modeBefore);
    modeBefore = null;
    // And the visitor's own build, as it was before the tour (S-5).
    if (buildBefore) keep.restore(buildBefore);
    buildBefore = null;
    document.documentElement.classList.remove('touring');
    document.documentElement.style.removeProperty('--tour-h');
    document.documentElement.style.removeProperty('--tour-dock');
    document.documentElement.style.removeProperty('--tour-foot');
    onRoom();
    removeEventListener('keydown', onKey, true);
    removeEventListener('keyup', onKeyUp, true);
    removeEventListener('resize', onResize);
    button?.setAttribute('aria-expanded', 'false');
    // Focus goes back to what started it: the opening's tour link (drawn again with the
    // visitor's build), else the More menu's button.
    const link = fromLink && document.querySelector('a[data-tour]');
    const back =
      link && !link.closest('[hidden], .leaving')
        ? link
        : button?.offsetParent
          ? button
          : document.getElementById('more-tools');
    fromLink = false;
    back?.focus({ preventScroll: true });
  }

  button?.addEventListener('click', start);
  // "Take the 1-minute tour" under the opening's first line (rail.js, r9 S-7): a link to ?tour=1,
  // played here instead once this is in.
  let fromLink = false;
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[data-tour]');
    if (!link || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!bar) fromLink = true;
    start();
  });
  if (new URLSearchParams(location.search).get('tour') === '1') start();
  return { start, exit };
}
