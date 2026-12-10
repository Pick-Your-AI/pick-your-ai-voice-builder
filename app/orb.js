// Voice band: the agent's reply and the user's live transcript floating over soft rainbow swells.
// Overlapping elliptical glows (one element each, a radial gradient) lie in rows, like ocean swells
// stacked toward the horizon, mixed with `screen` on the dark theme and `multiply` on the light one
// (<html data-theme>). Each glow's colour is set once per theme; it then only moves, stretches and
// fades (transform and opacity), so the browser's compositor draws every frame and the page's own
// thread writes a few numbers. Modes ease into each other:
//   idle       slow, calm drift, low glow
//   listening  the swells are pulled in and rise with the microphone; rings travel inward (received)
//   thinking   a gentle shimmer: glows flicker softly, a glint sweeps across
//   speaking   faint rings ripple outward from behind the text with the voice's loudness
// Levels come from `micLevel()` / `voiceLevel()` (0..1) and are smoothed with attack/decay envelopes;
// louder voices brighten the glows. Animated only while on screen and the tab is visible. With
// reduced motion: one still frame per mode and a stepped, non-animated level meter; the mode is
// always written out as text. Paused (the page's Pause motion control): the swells hold where they
// are and the stepped meter shows.
//
// createOrb(root, { micLevel, voiceLevel, onChoice }) →
//   { setMode, setReply, setTranscript, setPaused, setVoice, destroy }
// setReply(text, lead, choices): `choices` ({ action, label }) show as buttons under the reply until
// the next one; a tap calls onChoice(action).
// setVoice(false): no voice can be heard or is listening (muted, unavailable): the swells fold
// into a thin line and the band keeps only the room its words need (orb.css data-voice).

import { termify } from './terms.js';

const MODES = ['idle', 'listening', 'thinking', 'speaking'];
const LABELS = { idle: '', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
// Per mode: drift speed, glow, and how much of each mode's own motion applies.
const PARAMS = {
  idle: { speed: 0.3, glow: 0.62, pull: 0, shimmer: 0, push: 0 },
  listening: { speed: 0.55, glow: 0.8, pull: 1, shimmer: 0, push: 0 },
  thinking: { speed: 0.7, glow: 0.74, pull: 0, shimmer: 1, push: 0 },
  speaking: { speed: 0.5, glow: 0.8, pull: 0, shimmer: 0, push: 1 },
};
const KEYS = Object.keys(PARAMS.idle);
const MODE_TAU = 0.6; // s, mode cross-fade
const MAX_RINGS = 8;
// A ring's glow peaks this far out in its element (closest-side units), this wide either way; the
// element is scaled so the peak lies where the ring has travelled to.
const RING_PEAK = 0.9;
const RING_W = 0.07;
const METER_BARS = 5;
const METER_MS = 200;

// Rows of swells, far (high, small, faint) to near (low, wide, bright).
const ROWS = [
  { y: 0.42, rx: 0.2, ry: 0.34, alpha: 0.42, count: 5, speed: 0.7 },
  { y: 0.7, rx: 0.27, ry: 0.5, alpha: 0.5, count: 4, speed: 1 },
  { y: 1.02, rx: 0.36, ry: 0.72, alpha: 0.58, count: 3, speed: 1.35 },
];
const SWELLS = ROWS.reduce((n, row) => n + row.count, 0);
// Palette: a muted teal-to-indigo band; brightness rises with the voices, so it stays calm when
// nobody talks and still answers sound.
const HUE_FROM = 175;
const HUE_SPAN = 85;
const SAT = 36; // %
// Per page theme: how the glows mix (CSS mix-blend-mode) and how light they are. On dark paper
// they add light (`screen`); on light paper they tint it (`multiply`), darker where the voices are
// louder.
const THEMES = {
  dark: { wash: 'screen', rings: 'plus-lighter', dim: 0.74, lights: [52, 48, 44], ring: 70 },
  light: { wash: 'multiply', rings: 'multiply', dim: 0.9, lights: [62, 58, 54], ring: 56 },
};
const themeOf = () => THEMES[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
// Triangle wave folding any t into 0..1, so a drifting hue sweeps back and forth inside the band.
const fold = (t) => 1 - Math.abs((((t % 2) + 2) % 2) - 1);

// Smooth pseudo-noise in about -1..1: incommensurate sines never repeat visibly.
const wave = (x) =>
  (Math.sin(x) + 0.6 * Math.sin(1.618 * x + 1.3) + 0.35 * Math.sin(2.718 * x + 4.1)) / 1.95;

// Seeded so the composition is the same on every load.
function makeBlobs() {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const blobs = [];
  ROWS.forEach((row, r) => {
    for (let i = 0; i < row.count; i += 1) {
      const x0 = (i + 0.5) / row.count + (rand() - 0.5) * (0.5 / row.count);
      blobs.push({
        row,
        r,
        x0,
        hue: x0 + r * 0.07 + rand() * 0.08, // position in the palette band, left to right
        p1: rand() * 100,
        p2: rand() * 100,
        f1: 0.35 + rand() * 0.3,
        f2: 0.25 + rand() * 0.3,
      });
    }
  });
  return blobs;
}

// Attack/decay envelope: fast up, slow down.
function follow(value, target, dt, attack, decay) {
  const tau = target > value ? attack : decay;
  return value + (target - value) * (1 - Math.exp(-dt / tau));
}

const clampLevel = (fn) => {
  const v = Number(fn?.());
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
};

// ---------- the caption: a short lead, the rest one tap away ----------
// A reply shows what the voice says of it (speech.js, the `lead` given to setReply), so what is
// heard and what is read match; without one, at most two sentences that say something (a short
// "Okay: a chat app." or "That's everything." does not count) within a length budget. Anything
// further waits behind "Read more", which opens the whole written reply unclipped. Screen
// readers always hear all of it.
const FILLER = 24; // chars: an acknowledgement this short is not one of the two sentences
const LEAD_SENTENCES = 2;
const LEAD_CHARS = { wide: 170, narrow: 110 };
const PHONE = '(max-width: 600px), (max-height: 760px)';
const ABBR = /(?:^|[\s(])(?:e\.g|i\.e|vs|approx|est|etc|incl|no)\.$/i;

/** Split a reply into sentences: after . ! ? or … and a space, never inside "e.g." or "3.8". */
export function sentencesOf(text) {
  const out = [];
  const re = /[.!?…]["”’)]?\s+(?=\S)/g;
  let start = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].trimEnd().length;
    if (ABBR.test(text.slice(start, end))) continue;
    out.push(text.slice(start, end).trim());
    start = m.index + m[0].length;
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/** The lead a reply shows: whole sentences only, never cut mid-sentence; at least the first. */
export function leadOf(text, budget = LEAD_CHARS.wide) {
  let lead = '';
  let counted = 0;
  for (const s of sentencesOf(String(text ?? '').trim())) {
    const next = lead ? `${lead} ${s}` : s;
    // Only once a sentence that says something is in: a lone "Okay: a company." is no lead.
    if (counted && (counted >= LEAD_SENTENCES || next.length > budget)) break;
    lead = next;
    if (s.length > FILLER) counted += 1;
  }
  return lead;
}

export function createOrb(
  root,
  { micLevel = () => 0, voiceLevel = () => 0, onChoice = () => {} } = {},
) {
  root.classList.add('orb');
  root.dataset.mode = 'idle';
  const rid = `${root.id || 'orb'}-reply`;
  root.innerHTML = `
    <div class="orb-swells" aria-hidden="true">${'<i class="orb-swell"></i>'.repeat(SWELLS)}<i class="orb-glint"></i>${'<i class="orb-ring"></i>'.repeat(MAX_RINGS)}</div>
    <div class="orb-text" data-empty="true">
      <p class="orb-mode"><span class="orb-meter" aria-hidden="true" hidden>${'<i></i>'.repeat(METER_BARS)}</span><span class="orb-mode-label"></span></p>
      <p class="orb-reply" id="${rid}"><span class="orb-shown" aria-hidden="true"></span> <button type="button" class="orb-more" aria-expanded="false" aria-controls="${rid}" hidden>Read more</button></p>
      <p class="orb-sr orb-said" aria-live="polite"></p>
      <p class="orb-choices" role="group" hidden></p>
      <p class="orb-heard" hidden><span class="orb-sr">You said: </span><span class="orb-committed"></span> <span class="orb-partial"></span></p>
    </div>`;
  const layer = root.querySelector('.orb-swells');
  const swellEls = [...layer.querySelectorAll('.orb-swell')];
  const glintEl = layer.querySelector('.orb-glint');
  const spareRings = [...layer.querySelectorAll('.orb-ring')]; // ring elements not in use
  const box = root.querySelector('.orb-text');
  const modeLabel = root.querySelector('.orb-mode-label');
  const meterEl = root.querySelector('.orb-meter');
  const bars = [...meterEl.children];
  const replyEl = root.querySelector('.orb-reply');
  const shownEl = root.querySelector('.orb-shown');
  const moreEl = root.querySelector('.orb-more');
  const saidEl = root.querySelector('.orb-said');
  const heardEl = root.querySelector('.orb-heard');
  const committedEl = root.querySelector('.orb-committed');
  const partialEl = root.querySelector('.orb-partial');
  const choicesEl = root.querySelector('.orb-choices');
  const phoneQuery = globalThis.matchMedia?.(PHONE);
  let replyText = '';
  let replyLead = ''; // the spoken words shown before "Read more"; '' shows leadOf the text
  let open = false;

  const blobs = makeBlobs();
  const weights = { idle: 1, listening: 0, thinking: 0, speaking: 0 };
  const p = { ...PARAMS.idle };
  let mode = 'idle';
  let phase = 0; // drift clock, advances with the mode's speed
  let time = 0; // real seconds
  let last = 0;
  let frame = 0;
  let width = 0;
  let height = 0;
  // Envelopes: `slow` is the body of the sound, `fast` follows syllables; rings start on onsets.
  const env = {
    mic: { slow: 0, fast: 0, since: 0 },
    voice: { slow: 0, fast: 0, since: 0 },
  };
  let rings = [];

  const reducedQuery = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  let reduced = Boolean(reducedQuery?.matches);
  let paused = false;
  let onScreen = true;
  let meterTimer = 0;
  let theme = themeOf();

  // ---------- drawing ----------
  // The band's size, from the ResizeObserver (no layout read of its own). Each glow's element is
  // sized to its row's resting ellipse; a frame moves and stretches it from there.
  function resize(w, h) {
    width = w;
    height = h;
    blobs.forEach(({ row }, i) => {
      const s = swellEls[i].style;
      s.width = `${2 * width * row.rx}px`;
      s.height = `${2 * height * row.ry}px`;
    });
    glintEl.style.width = `${2 * width * 0.12}px`;
    glintEl.style.height = `${2 * height * 0.32}px`;
    for (const el of layer.querySelectorAll('.orb-ring')) {
      el.style.width = `${2 * width * 0.56}px`;
      el.style.height = `${2 * height * 0.9}px`;
    }
    if (reduced || !frame) draw();
  }

  function blend() {
    let total = 0;
    for (const m of MODES) total += weights[m];
    for (const k of KEYS) {
      let v = 0;
      for (const m of MODES) v += weights[m] * PARAMS[m][k];
      p[k] = v / (total || 1);
    }
  }

  // The glows' colours, once per theme (a paint); their hue is the one they rest at.
  function paintColors() {
    const [l0, l1, l2] = theme.lights;
    blobs.forEach((b, i) => {
      const h = HUE_FROM + HUE_SPAN * fold(b.hue + 0.04 * wave(b.p1));
      const s = swellEls[i].style;
      s.background = `radial-gradient(closest-side, hsl(${h} ${SAT}% ${l0}%), hsl(${h} ${SAT}% ${l1}% / 0.42) 45%, hsl(${h} ${SAT}% ${l2}% / 0))`;
      s.mixBlendMode = theme.wash;
    });
    const gh = HUE_FROM + HUE_SPAN / 2;
    glintEl.style.background = `radial-gradient(closest-side, hsl(${gh} 30% 78%), hsl(${gh} 30% 76% / 0))`;
    for (const ring of rings) ringColor(ring);
  }
  function ringColor(ring) {
    const color = (alpha) => `hsl(${ring.hue} 40% ${theme.ring}% / ${alpha})`;
    const s = ring.el.style;
    s.background = `radial-gradient(closest-side, ${color(0)} ${(RING_PEAK - RING_W) * 100}%, ${color(1)} ${RING_PEAK * 100}%, ${color(0)} ${(RING_PEAK + RING_W) * 100}%)`;
    s.mixBlendMode = theme.rings;
  }
  /** An element `w`×`h` (css px) centred at x, y, stretched sx, sy, at opacity a. */
  function place(el, x, y, w, h, sx, sy, a) {
    el.style.transform = `translate(${x - w / 2}px, ${y - h / 2}px) scale(${sx}, ${sy})`;
    el.style.opacity = String(a);
  }

  function draw() {
    const W = width;
    const H = height;
    if (!W || !H) return;
    const cx = W / 2;
    const mic = env.mic.slow * p.pull;
    const voice = env.voice.slow * p.push;
    for (let i = 0; i < blobs.length; i += 1) {
      const b = blobs[i];
      const { row } = b;
      const n1 = wave(phase * b.f1 + b.p1);
      const n2 = wave(phase * b.f2 + b.p2);
      // The swell travels across each row; rows move at their own pace, so they slide over each other.
      const swell = Math.sin(b.x0 * 8.2 - phase * row.speed * 1.6 + b.r * 2.1);
      let x = W * (b.x0 + 0.07 * n1);
      x = cx + (x - cx) * (1 - p.pull * (0.1 + 0.22 * mic) + 0.07 * voice);
      const lift = 0.55 + 0.45 * b.r; // near swells rise most
      const y =
        H * (row.y + 0.06 * swell + 0.04 * n2) -
        H * lift * (0.24 * mic + 0.07 * voice) -
        H * 0.03 * p.pull;
      const sx = 1 + 0.14 * n2 + 0.1 * voice;
      const sy = 1 + 0.55 * mic + 0.22 * voice + 0.06 * swell;
      const flicker = 1 + p.shimmer * 0.28 * Math.sin(time * 4.6 + i * 2.3);
      const a = Math.min(
        0.75,
        theme.dim * row.alpha * p.glow * (1 + 1.1 * mic + 0.7 * voice) * flicker,
      );
      place(swellEls[i], x, y, 2 * W * row.rx, 2 * H * row.ry, sx, sy, a);
    }
    // Thinking: a soft glint sweeps along the water.
    place(
      glintEl,
      cx + W * 0.36 * Math.sin(time * 1.3),
      H * 0.6,
      2 * W * 0.12,
      2 * H * 0.32,
      1,
      1,
      p.shimmer > 0.01 ? 0.16 * p.shimmer : 0,
    );
    // Rings: received (inward) while listening, let out (outward) while speaking.
    for (const ring of rings) {
      const at = ring.r;
      const progress = ring.dir > 0 ? (at - 0.12) / 0.88 : (1 - at) / 0.92;
      const fade = Math.sin(Math.PI * Math.min(1, Math.max(0, progress)));
      const a = ring.strength * fade * (ring.dir > 0 ? 0.15 : 0.26 * (0.45 + 0.55 * progress));
      const k = at / RING_PEAK;
      place(ring.el, cx, H * 0.6, 2 * W * 0.56, 2 * H * 0.9, k, k, a < 0.004 ? 0 : a);
    }
  }

  // ---------- motion ----------
  function listen(e, level, dt, dir) {
    e.fast = follow(e.fast, level, dt, 0.03, 0.14);
    e.slow = follow(e.slow, level, dt, 0.12, 0.6);
    e.since += dt;
    const weight = dir > 0 ? p.push : p.pull;
    if (weight < 0.3) return;
    // An onset (fast above slow) or a long steady sound sends a ring.
    const onset = e.fast - e.slow > 0.08 && e.since > 0.2;
    const steady = e.fast > 0.18 && e.since > 0.7;
    if ((onset || steady) && spareRings.length) {
      e.since = 0;
      const ring = {
        dir,
        r: dir > 0 ? 0.12 : 1,
        strength: Math.min(1, 0.35 + e.fast) * weight,
        hue: HUE_FROM + HUE_SPAN * fold(time * 0.1 + (dir > 0 ? 0 : 0.5)),
        el: spareRings.pop(),
      };
      ringColor(ring);
      rings.push(ring);
    }
  }

  function step(now) {
    frame = requestAnimationFrame(step);
    const dt = Math.min(0.1, last ? (now - last) / 1000 : 1 / 60);
    last = now;
    time += dt;
    for (const m of MODES)
      weights[m] = follow(weights[m], m === mode ? 1 : 0, dt, MODE_TAU, MODE_TAU);
    blend();
    phase += dt * p.speed;
    listen(env.mic, clampLevel(micLevel), dt, -1);
    listen(env.voice, clampLevel(voiceLevel), dt, 1);
    for (const ring of rings) ring.r += ring.dir * dt * (ring.dir > 0 ? 0.32 : 0.55);
    rings = rings.filter((ring) => {
      if (ring.dir > 0 ? ring.r < 1 : ring.r > 0.08) return true;
      ring.el.style.opacity = '0';
      spareRings.push(ring.el);
      return false;
    });
    draw();
    // Back at rest: the band holds this frame until a voice is active again (sync()).
    if (!running()) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }

  // The swells move only while a voice is active (listening, thinking, speaking) and while they
  // ease back to rest afterwards; at rest the band is a still frame.
  function settling() {
    return weights.idle < 0.995 || rings.length > 0;
  }
  function running() {
    return onScreen && !document.hidden && !reduced && !paused && (mode !== 'idle' || settling());
  }

  function sync() {
    if (running()) {
      if (!frame) {
        last = 0;
        frame = requestAnimationFrame(step);
      }
    } else if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    syncMeter();
  }

  // Reduced motion: the mode's own still frame, no drift, no rings.
  function still() {
    for (const m of MODES) weights[m] = m === mode ? 1 : 0;
    blend();
    for (const ring of rings) {
      ring.el.style.opacity = '0';
      spareRings.push(ring.el);
    }
    rings = [];
    env.mic.slow = env.voice.slow = 0;
    phase = 4;
    time = 0;
    draw();
  }

  // A stepped level meter for reduced motion, beside the mode label; updated a few times a second.
  function syncMeter() {
    const show =
      (reduced || paused) &&
      onScreen &&
      !document.hidden &&
      (mode === 'listening' || mode === 'speaking');
    meterEl.hidden = !show;
    if (show && !meterTimer) {
      meterTimer = setInterval(() => {
        const level = clampLevel(mode === 'speaking' ? voiceLevel : micLevel);
        const lit = Math.round(level * METER_BARS);
        bars.forEach((bar, i) => bar.classList.toggle('on', i < lit));
      }, METER_MS);
    } else if (!show && meterTimer) {
      clearInterval(meterTimer);
      meterTimer = 0;
    }
  }

  // ---------- text ----------
  function syncBox() {
    const empty = !replyText && heardEl.hidden && !modeLabel.textContent;
    box.dataset.empty = String(empty);
  }

  function setMode(next) {
    if (!MODES.includes(next) || next === mode) return;
    mode = next;
    root.dataset.mode = mode;
    modeLabel.textContent = LABELS[mode];
    if (reduced) still();
    sync();
    syncBox();
  }

  /** Voice on (the swells) or off (a thin line; the words stay). */
  function setVoice(on) {
    root.dataset.voice = on ? 'on' : 'off';
  }

  /** The reply as shown: its lead, or all of it once "Read more" is open. */
  function syncReply() {
    const lead =
      replyLead || leadOf(replyText, phoneQuery?.matches ? LEAD_CHARS.narrow : LEAD_CHARS.wide);
    const more = lead !== replyText;
    if (!more) open = false;
    // Jargon in the reply is a term: a tap explains it (terms.js). The caption is hidden from
    // screen readers: they hear the same words from the live line, the short spoken one, and the
    // whole reply once "Read more" opens it (its terms stay out of the tab order; the same words
    // are terms on the rail too).
    const shown = open ? replyText : lead;
    shownEl.innerHTML = termify(shown);
    for (const t of shownEl.querySelectorAll('.term')) t.tabIndex = -1;
    if (saidEl.textContent !== shown) saidEl.textContent = shown;
    moreEl.hidden = !more;
    moreEl.textContent = open ? 'Show less' : 'Read more';
    moreEl.setAttribute('aria-expanded', String(open));
    root.classList.toggle('is-open', open);
  }

  // The reply fades in afresh with each new one: a Web Animation, so starting it again reads no
  // layout (the turn that sets the reply is drawing the next question too).
  let fade = null;
  /**
   * `text`: the written reply; `lead`: what the voice says of it, shown until "Read more";
   * `choices`: options to tap under it ({ action, label }; the reader's nearest ones, r10 S-4).
   */
  function setReply(text, lead = '', choices = []) {
    const value = String(text ?? '').trim();
    const said = String(lead ?? '').trim();
    const taps = choices.map((c) => `${c.action}\n${c.label}`).join('\n');
    if (value === replyText && said === replyLead && taps === choicesEl.dataset.drawn) return;
    choicesEl.dataset.drawn = taps;
    choicesEl.replaceChildren(
      ...choices.map((c) =>
        Object.assign(document.createElement('button'), {
          type: 'button',
          className: 'orb-choice',
          textContent: c.label,
          onclick: () => onChoice(c.action),
        }),
      ),
    );
    choicesEl.hidden = !choices.length;
    choicesEl.setAttribute('aria-label', value);
    replyText = value;
    replyLead = said;
    open = false;
    syncReply();
    fade?.cancel();
    fade =
      value && !reduced && replyEl.animate
        ? replyEl.animate([{ opacity: 0, transform: 'translateY(4px)' }], {
            duration: 360,
            easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
          })
        : null;
    syncBox();
  }

  function setOpen(on) {
    if (on === open) return;
    open = on;
    syncReply();
  }
  moreEl.addEventListener('click', () => setOpen(!open));
  // Escape folds an opened reply back to its lead; focus stays on the button.
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !open) return;
    e.stopPropagation();
    setOpen(false);
    moreEl.focus();
  });
  phoneQuery?.addEventListener?.('change', syncReply);

  function setTranscript(committed = '', partial = '') {
    committedEl.textContent = String(committed ?? '').trim();
    partialEl.textContent = String(partial ?? '').trim();
    heardEl.hidden = !committedEl.textContent && !partialEl.textContent;
    syncBox();
  }

  // ---------- lifecycle ----------
  // The size as laid out (no layout read here); the band is drawn at its first.
  const resizer = new ResizeObserver((entries) => {
    const [size] = entries[entries.length - 1].borderBoxSize;
    resize(size.inlineSize, size.blockSize);
    syncBox();
  });
  resizer.observe(root);
  const seen = new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1].isIntersecting;
    sync();
  });
  seen.observe(root);
  const onVisibility = () => sync();
  document.addEventListener('visibilitychange', onVisibility);
  const onReduced = () => {
    reduced = reducedQuery.matches;
    root.classList.toggle('orb-still', reduced);
    if (reduced) still();
    sync();
  };
  reducedQuery?.addEventListener?.('change', onReduced);
  // The page theme is read here, not per frame; a still frame takes its colours and glow.
  const themer = new MutationObserver(() => {
    theme = themeOf();
    paintColors();
    if (!frame) draw();
  });
  themer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  root.classList.toggle('orb-still', reduced);
  paintColors();
  if (reduced) still();
  sync();
  // The band's frosted backdrop (.orb-text, backdrop-filter) is first drawn with the first reply,
  // and the GPU prepares its blur then, in that click's frame. Drawn once beforehand, unseen
  // (orb.css is-warm), while the page is idle after it loaded, that work is done before any click.
  const warmBackdrop = () => {
    if (box.dataset.empty !== 'true' || !root.isConnected) return;
    box.classList.add('is-warm');
    requestAnimationFrame(() => requestAnimationFrame(() => box.classList.remove('is-warm')));
  };
  const idle = globalThis.requestIdleCallback ?? setTimeout;
  if (document.readyState === 'complete') idle(warmBackdrop);
  else addEventListener('load', () => idle(warmBackdrop), { once: true });

  function destroy() {
    cancelAnimationFrame(frame);
    frame = 0;
    clearInterval(meterTimer);
    resizer.disconnect();
    seen.disconnect();
    themer.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    reducedQuery?.removeEventListener?.('change', onReduced);
    root.classList.remove('orb', 'orb-still');
    root.replaceChildren();
  }

  function setPaused(on) {
    paused = Boolean(on);
    sync();
  }

  return { setMode, setReply, setTranscript, setPaused, setVoice, destroy };
}
