// Voice builder demo: live mic → ElevenLabs realtime STT → hearing (echo + dictionary) → Jev → slot
// engine → build figure, option rail and voice band + spoken reply. Speech and clicks produce the same engine actions. Every turn is
// recorded (raw and cleaned transcript, Jev answers, what the UI did) so wrong turns can be corrected
// by demonstration and replayed by eval.mjs.
import { SLOT, SLOTS, hearingTerms, phrases } from './domain.js';
import { CATALOG, coverage } from './providers.js';
import { capacityOf } from './capacity.js';
import {
  NB,
  createSpeedometer,
  fmtTokens,
  fmtTps,
  mixGauge,
  withStartSpeed,
  neededText,
  roomText,
} from './gauge.js';
import { createCapacityMap } from './capacity-map.js';
import { createCompare } from './compare.js';
import {
  applyTurn,
  frontier,
  openBuild,
  shareOf,
  buildContext,
  context,
  initialState,
  interpret,
  narrate,
  parseAction,
  viewModel,
  visibleOptions,
} from './engine.js';
import { clean, keyterms, learnCorrection, mergeDictionaries } from './hearing.js';
import { levelOf, startStt } from './stt.js';
import { createVoice } from './tts.js';
import { DEFAULT_VOLUME } from './loudness.js';
import { createBench, partDescriptions } from './bench.js';
import { createRail } from './rail.js';
import { createPareto } from './pareto.js';
import { createOrb } from './orb.js';
import { createCloud } from './cloud.js';
import { installTips, paintIcons, setIcon } from './icons.js';
import { createMic, createPushToTalk, postJson } from './lifecycle.js';
import { createLivePrices } from './live-prices.js';
import { createTour } from './tour.js';
import { modeOf, withMode } from './mode.js';
import { navCommand, previousStep } from './nav-words.js';
import { createLab, peakHtml } from './lab.js';
import * as estimator from './estimator.js';
import { gpuChoiceOf } from './providers.js';
import { popoverLines } from './popover-facts.js';

const $ = (id) => document.getElementById(id);
// Icon buttons draw their icons from icons.js; one tooltip serves all of them.
paintIcons();
installTips();
// Live rental and colocation prices land after the first render and re-render the rail.
const livePrices = createLivePrices({ onUpdate: () => render() });
// One recording file per conversation: a new id on page load and after every "start over".
const newSession = () => new Date().toISOString().replace(/[:.]/g, '-');
let session = newSession();

// The profile (e.g. "read the options out loud") is about the person, so it survives reloads.
const PROFILE_KEY = 'voice-builder.profile';
// One mode, two states (index.html sets <html data-mode> before first paint): simple is the
// engine's plainest detail level, advanced its fullest. The Advanced switch and "advanced" /
// "simpler" said aloud move the engine's detail level there; a spoken "more detail" or "simpler"
// that Jev reads moves the mode the same way. Remembered in localStorage `vb.mode`.
let uiMode = document.documentElement.dataset.mode === 'advanced' ? 'advanced' : 'simple';
let state = {
  ...initialState(),
  profile: { ...initialState().profile, ...JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}') },
};
if (uiMode === 'advanced') state = withMode(state, uiMode);
let vm = viewModel(state);
// Picks a change made invalid (the engine drops them, `dropped` events): their step chips say
// "needs a new pick" until chosen again (rail.js step bar). Each history frame keeps its own.
let needsPick = [];
// A warning or note from the last turn ("Server builds are not in this demo yet") is shown for a
// few seconds, fading in and out (rail.css uses --note-life), then the options are back on their own.
let note = null;
const NOTE_MS = 7000;
let noteTimer = null;
document.documentElement.style.setProperty('--note-life', `${NOTE_MS}ms`);
function showNote(text) {
  note = text;
  clearTimeout(noteTimer);
  if (text)
    noteTimer = setTimeout(() => {
      note = null;
      render();
    }, NOTE_MS);
}
let turnNo = 0;
// Bumped by every change to the conversation that does not come from the turn being interpreted
// (a click, start over, undo, a correction): an interpretation that started before it is stale.
let revision = 0;
let lastTurn = null; // { turn, before }
let lastReply = '';
let correcting = null; // { turn } while the user demonstrates what should have happened
const LOCAL_DICTIONARY_KEY = 'voice-builder.dictionary.v1';
let config = {
  mode: 'hosted',
  recording: false,
  dictionaryWritable: false,
  stt: false,
  tts: false,
  jev: false,
};
let seedDictionary = { keyterms: [], replacements: [] };
let dictionary = { keyterms: [], replacements: [] };

function readLocalDictionary() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_DICTIONARY_KEY) ?? 'null');
  } catch {
    return null;
  }
}

function writeLocalDictionary(local) {
  try {
    localStorage.setItem(LOCAL_DICTIONARY_KEY, JSON.stringify(local));
  } catch {
    // Storage unavailable (private mode or quota): keep the in-memory dictionary for this tab.
  }
}
// A reply (or the rest of one) not spoken because the assistant was told to be quiet; "go on" says it.
let unheard = '';
// While the guided tour plays, its replies are shown but not spoken unless the visitor opted in.
let tourQuiet = false;

// ---------- timings ----------
// Per spoken turn, in performance.now() ms: when speech was heard (first and last partial
// transcript), the final transcript, the Jev round trips, local work, and the reply starting to
// play. Shown under the Jev line and recorded as a `timing` line next to the turn.
// `voice`: the last microphone chunk above the voice level (stt.js); `last`: the last partial.
const speech = { first: null, last: null, voice: null };
let spoken = null; // promise of the reply's playback timings, set by reply()

function timeTurn(t, calls, turn) {
  const sum = (k) => calls.reduce((a, c) => a + c[k], 0);
  const jev = sum('ms');
  const out = {
    kind: t.kind,
    // The end of speech is the last loud microphone chunk; without it, the last partial transcript,
    // which arrives 0.7–1.2 s after the words were said (so the gaps below read too short).
    endOfSpeech: t.voiceLast != null ? 'mic level' : t.heardLast != null ? 'last partial' : null,
    speechMs: t.heardFirst != null ? t.heardLast - t.heardFirst : null,
    finalTranscript: t.heardLast != null ? t.final - t.heardLast : null,
    partialLag: t.voiceLast != null && t.partialLast != null ? t.partialLast - t.voiceLast : null,
    queued: t.start - t.final,
    jev,
    jevUpstream: sum('upstream'),
    jevCalls: calls.length,
    local: t.done - t.start - jev,
  };
  const playing = spoken ?? Promise.resolve(null);
  spoken = null;
  playing.then((v) => {
    if (v)
      Object.assign(out, {
        ttsFirstByte: v.firstByte,
        ttsDownloaded: v.downloaded,
        ttsStreamed: v.streamed,
        voice: v.playing,
      });
    out.total = (v ? v.at : t.done) - (t.heardLast ?? t.final);
    for (const [k, x] of Object.entries(out)) if (typeof x === 'number') out[k] = Math.round(x);
    const parts = [
      out.finalTranscript != null && `final transcript ${out.finalTranscript}`,
      `Jev ${out.jev} (${out.jevUpstream} at TypeSafe${out.jevCalls > 1 ? `, ${out.jevCalls} calls` : ''})`,
      `local ${out.local}`,
      v &&
        `voice ${out.voice} (${v.streamed ? `streamed, first byte ${out.ttsFirstByte}` : `mp3 ready ${out.ttsDownloaded}`})`,
    ].filter(Boolean);
    $('latency').textContent =
      `Last turn: ${out.total} ms from ${t.heardLast != null ? 'end of speech' : 'sending'} to ${v ? 'voice' : 'reply'} · ${parts.join(' · ')} (ms)`;
    record({ type: 'timing', turn, ...out });
  });
}

// ---------- recording ----------
// Everything that shapes how the next utterance is read, so eval.mjs can replay it exactly:
// a pending "did you mean …?" decides whether "Yes." confirms something.
const snap = (s) => ({
  values: s.values,
  focus: s.focus,
  inspect: s.inspect,
  compare: s.compare,
  pending: s.pending,
  notes: s.notes,
  offTopic: s.offTopic,
  stalled: s.stalled,
  told: s.told,
  assumed: s.assumed,
  profile: s.profile,
  muted: s.muted,
  literacy: s.literacy,
  detailOverride: s.detailOverride,
  past: s.past,
  pastAssumed: s.pastAssumed,
  pastDeclined: s.pastDeclined,
  declined: s.declined,
  dep: s.dep ?? 0,
});

/** Append one record to the session file; resolves true once the server stored it. */
function record(entry) {
  if (!config.recording) return Promise.resolve(false);
  return postJson('/api/trace', { session, at: new Date().toISOString(), ...entry }).then(
    () => true,
    (error) => {
      showError(`Could not save the recording: ${error.message}`);
      return false;
    },
  );
}

// ---------- view: build figure (centre), option rail (right), voice band (bottom) ----------
// A part picked in the rail flies from its tile into the figure: `arrivals` carries the tile's rect
// to the next render.
let arrivals = null;
// The views render() leaves to the next frame (renderSide): the context they draw, the frame asked.
let sideContext = null;
let sideFrame = null;
let optionCache = { state: null, lists: new Map() };
// An option's own fields (speed, fit, measured run) for the rail's per-row badges and the details
// popovers: each step's options listed once per state, as the rail asks for every row.
function optionItemOf(slotId, value) {
  if (optionCache.state !== state) optionCache = { state, lists: new Map() };
  let list = optionCache.lists.get(slotId);
  if (!list) {
    const slot = SLOT(slotId);
    list = slot?.kind === 'choice' ? slot.options(context(state)) : [];
    optionCache.lists.set(slotId, list);
  }
  return list.find((o) => String(o.value) === String(value))?.item ?? null;
}
const rail = createRail($('rail'), {
  onAction: (action, fromRect) => onClick(action, fromRect),
  // Overview: one tile per decided part; selecting one moves the figure to that part.
  onOverview: () => {
    overviewOpen = true;
    rail.showOverview(partDescriptions(buildContext(state)));
  },
  onOverviewClose: () => {
    overviewOpen = false;
    bench.focusPart(null);
  },
  onFocusPart: (slot) => bench.focusPart(slot),
  // Details popovers (popover-facts.js): memory, speed (est.), price and fit first; the full
  // sheet (catalog facts, quality scores, BuildCores parts) as advanced lines.
  tipLines: (tip) => popoverLines(tip, context(state), optionItemOf),
  optionItem: optionItemOf,
});
const bench = createBench($('bench'), { onAction: (action) => onClick(action) });

// Speedometer (always, once a model and a machine are known) and the capacity map (on demand):
// both read capacity.js with the decided values; everything shown there is an estimate.
const speedo = createSpeedometer($('speedo'));
const capmap = createCapacityMap($('capmap'), {
  // A cell picked on the map sets the context, and the session count where that step has the value.
  onPick: ({ contextTokens, concurrency }) => {
    const actions = parseAction(state, `set:ctx:${contextTokens}`);
    const sessions = SLOT('concurrency');
    if (sessions?.options(context(state)).some((o) => Number(o.value) === concurrency))
      actions.push(...parseAction(state, `set:concurrency:${concurrency}`));
    commit({ kind: 'click', action: `pick:${contextTokens}:${concurrency}` }, actions, null);
  },
});
// Comparison view: your build beside builds made from click actions ("set:hw:m5max") applied
// to it through the pure engine: no turn, no Jev, no voice, and the history stays where it is.
// It takes the whole screen above the dock: the figure flies into its first column and the
// options and speedometer move aside (made inert) until it closes.
// "Switch to this build" commits the same actions as a click turn.
const clickActions = (actions) => actions.flatMap((a) => parseAction(state, a));
const compare = createCompare($('compare'), {
  current: () => buildContext(state),
  build: (actions) => buildContext(applyTurn(state, clickActions(actions)).state),
  onSwitch: (actions) => {
    compare.close();
    if (actions.length === 1) onClick(actions[0]);
    else commit({ kind: 'click', action: actions.join(' ') }, clickActions(actions), null);
  },
  // A choice made in your own column (its RAM size): a click turn, the view stays open.
  onCommit: (actions) =>
    commit({ kind: 'click', action: actions.join(' ') }, clickActions(actions), null),
  figure: $('bench'),
  aside: [$('rail'), document.querySelector('.stage .gauges'), $('notes-box')],
  dock: document.querySelector('.dock'),
});
// The model chart (pareto.js): picking a point commits the rail's own click actions in one turn
// (the family, then the model; or the API route and that API).
const PICKER_SLOTS = new Set(['family', 'model']);
// The tiles come first; the chart is opt-in ("Compare on a chart") and lasts for this page only,
// so every visit starts with the simple picker.
let pickerView = 'list';
function setPickerView(mode) {
  pickerView = mode === 'chart' ? 'chart' : 'list';
  render();
}
const pareto = createPareto($('pareto'), {
  onPick: (actions) => {
    const hadFocus = $('pareto').contains(document.activeElement);
    if (actions.length === 1) onClick(actions[0]);
    else commit({ kind: 'click', action: actions.join(' ') }, clickActions(actions), null);
    // The chart closes with the pick: keyboard focus goes on to the next question's options.
    if (hadFocus && $('pareto').hidden)
      requestAnimationFrame(() => {
        const live = (sel) =>
          [...$('rail').querySelectorAll(sel)].find((el) => !el.closest('.leaving'));
        (live('.rt[tabindex="0"]') ?? live('.rt') ?? live('.rg .ra'))?.focus();
      });
  },
});
// The view replaces the page: the capacity map and the overview close as it opens. `candidate`:
// a shortlist option's key ("cmpc:<key>"); otherwise click actions that make a variant build.
function openCompare(actions, candidate = null) {
  $('capmap').hidden = true;
  lab.close();
  syncMapToggle();
  syncAvoid();
  if (overviewOpen) {
    rail.showOverview(null);
    overviewOpen = false;
    bench.focusPart(null);
  }
  if (candidate) compare.addCandidate(candidate);
  else compare.add(actions);
}
/**
 * What the rail's route panels need from the build: the candidates of the route (or a mixed
 * list), those listed apart or left out, the chosen one, the market and the stated use; for teams,
 * regulated data, on-prem and hybrid also the requirements, data class, evidence, load, facility
 * and legs. null when there is none of these.
 */
const routeView = (c) =>
  c.shortlist?.length ||
  c.notConfirmed?.length ||
  c.excluded?.length ||
  c.legs?.length ||
  c.load ||
  c.facility ||
  c.evidence
    ? {
        route: c.route ?? null,
        market: c.market ?? null,
        scenario: c.scenario ?? null,
        shortlist: livePrices.decorate(c.shortlist ?? []),
        notConfirmed: livePrices.decorate(c.notConfirmed ?? []),
        // A record without words of its own says why through its code (phrasebook excluded.*).
        excluded: (c.excluded ?? []).map((e) =>
          e.why || !e.whyCode ? e : { ...e, why: phrases.say(`excluded.${e.whyCode}`) },
        ),
        candidate: c.candidate ?? null,
        device: c.values?.device ?? null,
        info: c.shortlistInfo ?? null,
        org: c.org ?? null,
        requirements: c.requirements ?? [],
        dataClass: c.dataClass ?? null,
        evidence: c.evidence ?? null,
        license: c.license ?? null,
        load: c.load ?? null,
        facility: livePrices.facility(c.facility ?? null),
        legs: c.legs ?? [],
        legsDeviceOnly: Boolean(c.legsDeviceOnly),
        hybridTotal: c.hybridTotal ?? null,
        values: { nodesSpare: c.values?.nodesSpare ?? null },
      }
    : null;
function capacityBase(values) {
  if (!values.model || !values.hw) return null;
  return {
    modelId: values.model,
    recipe: values.recipe ?? null,
    hwId: values.hw,
    ram: values.ram ?? null,
    count: values.count != null ? Number(values.count) : 1,
    engineId: values.engine ?? null,
    reserve: Boolean(values.reserve),
    kvCache: values.kv ?? null,
    ...gpuChoiceOf(values),
  };
}
/**
 * What the speedometer shows for a state: the model in view (with several on the machine, as the
 * load model sees it), its capacity result and the gauge's label. The what-if preview passes its
 * own state; everything else passes the build.
 */
function gaugeOf(s) {
  const c = context(s);
  const base = capacityBase(c.values);
  const current = {
    // Unanswered: the context the build is sized for (a phone's own default, else the catalog's).
    contextTokens: Number(
      c.values.ctx ?? c.opts?.contextTokens ?? CATALOG.assumptions.defaultContextTokens,
    ),
    concurrency: Number(c.values.concurrency ?? 1),
  };
  const mix = base ? mixGauge(c) : null;
  const label = base
    ? [
        base.count > 1 ? `${base.count}${NB}×${NB}${c.hw?.short}` : c.hw?.short,
        c.engine?.name,
        `${Math.round(current.contextTokens / 1024)}K${NB}×${NB}${current.concurrency}`,
      ]
        .filter(Boolean)
        .join(`${NB}· `)
    : '';
  const result = mix
    ? mix.result
    : base
      ? withStartSpeed(capacityOf({ ...base, ...current }), { ...base, ...current })
      : null;
  return { c, base, current, mix, result, label: mix ? mix.label : label };
}
function renderGauges(s = preview?.state ?? state) {
  // The model in view: with several on the machine, the one the conversation is about.
  const { c, base, current, mix, result, label } = gaugeOf(s);
  speedo.update(result, { label, concurrency: mix ? null : current.concurrency, ttft: c.ttft });
  $('speedo').hidden = !base;
  // The map, the physics and the what-if need a build to work on; Run it also needs an engine,
  // the last thing a command is made of. Until then the column shows the speed and the fit.
  $('lab-tools').hidden = !base;
  document.querySelector('#lab-tools .lab-run').hidden = !(base && c.values.engine);
  // A question still open: phones show the speed and the fit on one line (gauges.css).
  $('speedo').dataset.question = String(!vm?.complete);
  // A what-if is on the gauge: say so beside it, never let it pass for the build.
  $('speedo').dataset.preview = String(Boolean(preview));
  $('whatif-badge').hidden = !preview;
  if (!base) {
    $('capmap').hidden = true;
    syncMapToggle();
  } else if (!$('capmap').hidden) {
    // Rows are the session counts the conversation offers, so a picked cell is always a valid choice.
    // With several models it maps the one in view, alone on the machine (its name heads the map).
    const sessions = SLOT('concurrency')?.options(c) ?? [];
    // Columns likewise: the context lengths the context step offers for this model.
    const contexts = (SLOT('ctx')?.options(c) ?? []).filter((o) => !o.disabled);
    // Several models or users: the map's row is the streams busy at once at the percentile
    // (load.js), not one session per user.
    const busy = mix?.result.busyStreams;
    capmap.update(
      base,
      busy != null
        ? {
            ...current,
            concurrency: Math.max(1, busy),
            users: mix.result.users,
            percentile: mix.result.percentile,
          }
        : current,
      {
        concurrencies: sessions.map((o) => Number(o.value)),
        contexts: contexts.map((o) => Number(o.value)),
      },
    );
  }
  syncAvoid();
  syncLab();
}
// Panels that need room push the figure out of the way (it moves and turns to stay whole).
let avoiding = '';
let overviewOpen = false;
function syncAvoid(force = false) {
  // The peak-load card floats over the stage on wide screens; the drawn server stands clear of it.
  const peak = document.querySelector('.bench-peak');
  const floating = peak && peak.offsetParent && getComputedStyle(peak).position === 'absolute';
  const panels = [$('capmap'), $('lab')].filter((p) => !p.hidden);
  if (floating) panels.push(peak);
  const key = panels
    .map((p) => (p === peak ? `${p.id}:${p.offsetWidth}x${p.offsetHeight}@${p.offsetTop}` : p.id))
    .join(' ');
  if (key === avoiding && !force) return;
  avoiding = key;
  requestAnimationFrame(() => bench.avoid(panels.map((p) => p.getBoundingClientRect())));
}
addEventListener('resize', () => avoiding && syncAvoid(true), { passive: true });
// The tour bar moves the peak-load card down (tour.css): the figure steps clear of it again.
new MutationObserver(() => syncAvoid()).observe(document.documentElement, {
  attributes: true,
  attributeFilter: ['style', 'class'],
});
// Phones and tablets: the option rail keeps to the room between what stands above it and the
// reply band pinned to the bottom, and pages its options inside it (rail.js); it never scrolls.
// Wide screens size it in CSS.
const band = document.querySelector('.bottom');
function fitRail() {
  const rail = $('rail');
  const top = rail.getBoundingClientRect().top + scrollY;
  // What the stage shows under the rail (gauges, notes) shares the room, so the page need not scroll.
  const railBottom = rail.getBoundingClientRect().bottom;
  const below = Math.max(
    0,
    ...[...document.querySelectorAll('.stage > :is(.gauges, #notes-box, #pareto)')]
      .filter((el) => el.getClientRects().length)
      .map((el) => el.getBoundingClientRect().bottom + 8 - railBottom),
  );
  const room = Math.round(innerHeight - band.offsetHeight - top - 8 - below);
  // The page never scrolls: the rail takes the room there is and shows one page in it.
  rail.style.setProperty('--rail-room', `${Math.max(0, room)}px`);
}
const railRoom = new ResizeObserver(fitRail);
railRoom.observe(band);
railRoom.observe($('bench'));
addEventListener('resize', fitRail, { passive: true });
addEventListener('scroll', fitRail, { passive: true });
function syncMapToggle() {
  const open = !$('capmap').hidden;
  $('capmap-toggle').setAttribute('aria-expanded', String(open));
  $('capmap-toggle').dataset.tip = open
    ? 'Hide the capacity map'
    : 'What can it handle? The capacity map';
}
$('capmap-toggle').addEventListener('click', () => {
  $('capmap').hidden = !$('capmap').hidden;
  if (!$('capmap').hidden) lab.close();
  syncMapToggle();
  renderGauges();
  syncAvoid();
});

// ---------- the lab: physics, what if, run it, share (lab.js) ----------
// A what-if preview: slider moves applied to the build through the pure engine and shown on the
// speedometer and the capacity map only: no turn, no voice, the history stays. Apply commits them
// as one click turn; any other turn, closing the panel or "Back to my build" drops them.
let preview = null; // { moves: Map(control key → action), state }
const USER_STOPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
// The what-if controls in the panel's order (a moved slider keeps its place).
const WHATIF_ORDER = ['ctx', 'users', 'concurrency', 'recipe', 'kv', 'count', 'split', 'link'];
/**
 * The what-if sliders: built from the build itself, so a stop the preview cannot hold (a context
 * that leaves no version fitting) never takes its slider, or the focus on it, away (QA 53). Each
 * moved slider stands at its preview stop; a control only the preview offers (more GPUs: the
 * split and the link) joins them.
 */
function whatifControls() {
  const own = controlsOf(state);
  if (!preview) return own;
  const keys = new Set(own.map((x) => x.key));
  return [...own, ...controlsOf(preview.state).filter((x) => !keys.has(x.key))]
    .sort((a, b) => WHATIF_ORDER.indexOf(a.key) - WHATIF_ORDER.indexOf(b.key))
    .map((ctl) => {
      const action = preview.moves.get(ctl.key);
      const at = action ? ctl.stops.findIndex((x) => x.action === action) : -1;
      return at < 0 ? ctl : { ...ctl, at };
    });
}
function controlsOf(s) {
  const c = context(s);
  if (!c.values.model || !c.values.hw) return [];
  const opts = (id) => {
    const slot = SLOT(id);
    return slot?.relevant(c) ? slot.options(c).filter((o) => !o.disabled) : [];
  };
  // An unanswered step shows what the estimate assumes for it (1 machine, the engine's default
  // cache), never the first option as if it were chosen.
  const fallbackOf = (slotId, stops) =>
    ({
      ctx: [CATALOG.assumptions.defaultContextTokens],
      users: [1],
      concurrency: [1, '1 at once'],
      count: [1, c.hw?.countUnit === 'gpu' ? '1 GPU' : '1 machine'],
      recipe: [c.chosen?.key, c.chosen ? `${c.chosen.key} (now)` : 'not chosen'],
      kv: [stops.find((x) => /default/i.test(x.label))?.value],
      // Several GPUs: the engine's default split and the host's first slot layout that seats them.
      split: [c.gpuOptions?.splits.find((x) => x.isDefault)?.id],
      link: [c.gpuOptions?.links.find((x) => x.current && x.available)?.id],
    })[slotId] ?? [];
  const control = (key, label, slotId, stops) => {
    if (!stops.length) return null;
    const [fallback, fallbackLabel] = fallbackOf(slotId, stops);
    const cur = c.values[slotId] ?? fallback;
    let at = stops.findIndex((x) => String(x.value) === String(cur ?? ''));
    if (at < 0) {
      stops = [
        { value: cur, label: fallbackLabel ?? `${cur ?? 'not set'} (now)`, action: null },
        ...stops,
      ];
      at = 0;
    }
    return { key, label, slot: slotId, stops, at, moved: Boolean(preview?.moves.has(key)) };
  };
  const plain = (o) => String(o.label ?? o.value).split(' · ')[0];
  const users = SLOT('users')?.relevant(c)
    ? control(
        'users',
        'Users of this model',
        'users',
        USER_STOPS.map((n) => ({
          value: n,
          label: `${n} user${n === 1 ? '' : 's'}`,
          action: `set:users:${n}`,
        })),
      )
    : null;
  return [
    control(
      'ctx',
      'Context per conversation',
      'ctx',
      opts('ctx').map((o) => ({
        value: o.value,
        label: `${fmtTokens(Number(o.value))} tokens`,
        action: `set:ctx:${o.value}`,
      })),
    ),
    users ??
      control(
        'concurrency',
        'Sessions at once',
        'concurrency',
        opts('concurrency').map((o) => ({
          value: o.value,
          label: `${o.value} at once`,
          action: `set:concurrency:${o.value}`,
        })),
      ),
    control(
      'recipe',
      'Version (quantization)',
      'recipe',
      opts('recipe').map((o) => ({
        value: o.value,
        label: plain(o),
        action: `set:recipe:${o.value}`,
      })),
    ),
    control(
      'kv',
      'KV cache precision',
      'kv',
      opts('kv').map((o) => ({ value: o.value, label: plain(o), action: `set:kv:${o.value}` })),
    ),
    control(
      'count',
      c.hw?.countUnit === 'gpu' ? 'GPUs in the machine' : 'Machines',
      'count',
      opts('count').map((o) => ({
        value: o.value,
        // The count the count step suggests (QA 47), marked as it is there.
        label: `${plain(o)}${o.recommended ? ' (suggested)' : ''}`,
        action: `set:count:${o.value}`,
      })),
    ),
    control(
      'split',
      'Multi-GPU split',
      'split',
      opts('split').map((o) => ({
        value: o.value,
        label: `${plain(o)}${o.item?.isDefault ? ' (default)' : ''}`,
        action: `set:split:${o.value}`,
      })),
    ),
    control(
      'link',
      'Link between the GPUs',
      'link',
      opts('link').map((o) => ({ value: o.value, label: plain(o), action: `set:link:${o.value}` })),
    ),
  ].filter(Boolean);
}
function previewMove(key, index) {
  const ctl = whatifControls().find((x) => x.key === key);
  const stop = ctl?.stops[index];
  if (!stop) return;
  const moves = new Map(preview?.moves ?? []);
  // Back to the build's own value: that slider is no longer a move.
  const own = controlsOf(state).find((x) => x.key === key);
  const home = own?.stops[own.at];
  if (stop.action && !(home && String(home.value) === String(stop.value)))
    moves.set(key, stop.action);
  else moves.delete(key);
  preview = moves.size
    ? { moves, state: applyTurn(state, clickActions([...moves.values()])).state }
    : null;
  renderGauges();
}
function endPreview(apply) {
  if (!preview) return;
  const actions = [...preview.moves.values()];
  preview = null;
  if (apply) commit({ kind: 'click', action: actions.join(' ') }, clickActions(actions), null);
  else renderGauges();
}
/** The preview against the build, in words: speed, memory and fit, before → after. */
function effectText() {
  if (!preview) return null;
  const a = gaugeOf(state).result;
  const b = gaugeOf(preview.state).result;
  if (!a || !b) return null;
  const speed = (r) =>
    r.fits && r.perStreamTps != null
      ? `${fmtTps(r.perStreamTps)} tok/s per stream`
      : r.fits
        ? 'speed unknown'
        : "doesn't fit";
  // What each needs, not a placement clamped at what is available (QA 54).
  const mem = (r) => neededText(r.memory) ?? '? GB';
  const room = roomText(b.memory);
  return `What if: ${speed(a)} → ${speed(b)} · memory ${mem(a)} → ${mem(b)}${room ? ` (${room})` : ''} (estimates; not applied yet).`;
}
/**
 * Several GPUs in one machine: how the engines split the model (tensor or layer) and over which
 * link, each with its speed for this build. The estimator's own options when it offers them
 * (multiGpuOptions), else one row per engine that splits (the split follows the engine).
 */
function multiOf(g) {
  const r = g.base ? capacityOf({ ...g.base, ...g.current }) : null;
  if (!r || (r.gpus ?? 1) < 2) return null;
  const pathWord = (p) =>
    p?.kind === 'nvlink' ? 'NVLink' : p?.kind === 'staged' ? 'PCIe, staged through RAM' : 'PCIe';
  const links = (r.links ?? []).map((l) => `PCIe ${l.gen}.0 ×${l.lanes}`);
  const linkText = links.length
    ? `${[...new Set(links)].join(', ')}${r.terms?.gpuPath ? ` (path: ${pathWord(r.terms.gpuPath)})` : ''}`
    : 'link speed unknown';
  const rows = [];
  const opts = estimator.multiGpuOptions?.(g.base.hwId, g.base.count, g.base.engineId);
  if (opts) {
    for (const sp of opts.splits ?? [])
      for (const ln of opts.links ?? []) {
        if (!sp.supported || !ln.available) {
          rows.push({
            label: `${sp.label} · ${ln.label}`,
            tps: null,
            why: sp.supported
              ? phrases.say(`link.why.${ln.why}`, { item: { ...ln, card: g.c.hw?.short } })
              : `${sp.label}: not offered by this engine`,
            source: sp.source,
          });
          continue;
        }
        const x = capacityOf({ ...g.base, ...g.current, split: sp.id, link: ln.id });
        rows.push({
          label: `${sp.label} · ${ln.label}`,
          tps: x.fits ? x.perStreamTps : null,
          why: x.fits
            ? `limited by ${x.bound ?? '?'}${x.terms?.linkSeconds ? `; links ${(x.terms.linkSeconds * 1000).toFixed(2)} ms per token` : ''}`
            : x.reason,
          // The link the build runs on: the one chosen, else the host's first that seats them.
          current:
            x.split === r.split &&
            ln.id === (g.base.link ?? opts.links.find((l) => l.current && l.available)?.id),
          source: sp.source,
        });
      }
  } else
    for (const e of CATALOG.engines ?? []) {
      if (!e.multiGpu?.split) continue;
      const x = capacityOf({ ...g.base, ...g.current, engineId: e.id });
      if (x.reasonCode === 'engine_incompatible' || x.reasonCode === 'multi_gpu_unsupported')
        continue;
      rows.push({
        label: `${e.multiGpu.split === 'tensor' ? 'Tensor split' : 'Layer split'} (${e.name})`,
        tps: x.fits ? x.perStreamTps : null,
        why: x.fits
          ? `limited by ${x.bound ?? '?'}${x.terms?.linkSeconds ? `; links ${(x.terms.linkSeconds * 1000).toFixed(2)} ms per token` : ''}`
          : x.reason,
        current: e.id === g.base.engineId,
        source: e.multiGpu.source,
      });
    }
  return {
    title: `${r.gpus} GPUs in one machine: split and link`,
    rows,
    note: `Link: ${linkText}. A tensor split reads 1/${r.gpus} of the weights per GPU but adds two all-reduces per layer; a layer split runs the GPUs one after another, so one stream is no faster than one GPU.`,
  };
}
const SHARE_KEY = 'b';
const toB64 = (s) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromB64 = (s) =>
  new TextDecoder().decode(
    Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)),
  );
function shareView() {
  const { values, assumed, declined, dep } = shareOf(state);
  const count = Object.keys(values).length;
  if (!count) return null;
  const url = `${location.origin}${location.pathname}#${SHARE_KEY}=${toB64(JSON.stringify({ v: 1, values, assumed, declined, dep }))}`;
  const g = gaugeOf(state);
  const r = g.result;
  const round = (x, d = 1) =>
    x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d;
  const json = JSON.stringify(
    {
      format: 'pickyour.ai voice builder build',
      version: 1,
      exported: new Date().toISOString(),
      link: url,
      values,
      assumed,
      declined,
      estimate: r
        ? {
            basis:
              'estimate (est.) from the demo formulas (capacity.js, estimator.js); not a measurement',
            label: g.label,
            fits: r.fits,
            perStreamTokensPerSecond: round(r.perStreamTps),
            aggregateTokensPerSecond: round(r.aggregateTps),
            // Load-model scope of the aggregate: percentile, busy streams and the
            // busy-conditional rate (0 there means idle at that percentile, not no capacity).
            percentile: r.percentile ?? null,
            busyStreams: r.busyStreams ?? null,
            aggregateTokensPerSecondWhenBusy: round(r.aggregateTpsBusy),
            memoryUsedGb: round(r.memory?.usedGb),
            memoryCapacityGb: round(r.memory?.capacityGb),
            limitedBy: r.bound ?? null,
            reason: r.fits ? null : (r.reason ?? null),
            measured: r.measured
              ? {
                  tokensPerSecond: r.measured.tps,
                  match: r.measured.match,
                  differs: r.measured.differs ?? [],
                  source: r.measured.url,
                  date: r.measured.date ?? null,
                }
              : null,
          }
        : null,
    },
    null,
    2,
  );
  return { url, json, count };
}
function downloadJson() {
  const s = shareView();
  if (!s) return;
  const url = URL.createObjectURL(new Blob([s.json], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), {
    href: url,
    download: 'pickyour-ai-build.json',
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
/** A build from a shared link: its values through the engine's own checks, as a new turn. */
function openShared() {
  const m = new RegExp(`^#${SHARE_KEY}=([\\w-]+)$`).exec(location.hash);
  if (!m) return false;
  // `history` in this module is the undo history; the browser's is window.history.
  window.history.replaceState(null, '', location.pathname + location.search);
  let data;
  try {
    data = JSON.parse(fromB64(m[1]));
  } catch {
    showError('That build link is damaged: starting with an empty build.');
    return false;
  }
  const next = openBuild(state, data);
  if (!next) return false;
  state = next;
  return true;
}
function labView() {
  const s = preview?.state ?? state;
  const g = gaugeOf(s);
  const alone = g.base ? capacityOf({ ...g.base, ...g.current }) : null;
  return {
    label: g.mix ? `${g.c.model?.name ?? 'This model'} alone on the machine` : g.label,
    r: alone,
    values: g.c.values,
    whatif: {
      controls: whatifControls(),
      moved: Boolean(preview),
      effect: effectText(),
      multi: multiOf(g),
    },
    share: shareView(),
  };
}
const lab = createLab($('lab'), {
  onPreview: previewMove,
  onApply: () => endPreview(true),
  onReset: () => endPreview(false),
  onJson: downloadJson,
  onClose: () => {
    endPreview(false);
    syncLabTools();
    syncAvoid();
  },
});
function syncLab() {
  if (lab.mode) lab.update(labView());
  syncLabTools();
}
function syncLabTools() {
  for (const b of document.querySelectorAll('#lab-tools [data-lab]'))
    b.setAttribute('aria-expanded', String(lab.mode === b.dataset.lab));
}
function openLab(mode) {
  if (lab.mode === mode) return lab.close();
  if (lab.mode) lab.close();
  $('capmap').hidden = true;
  syncMapToggle();
  lab.open(mode, labView());
  syncLabTools();
  syncAvoid();
}
$('lab-tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-lab]');
  if (b) openLab(b.dataset.lab);
});
// Advanced: the dial itself opens the physics too (the button under it is the keyboard's way).
$('speedo').addEventListener('click', (e) => {
  if (document.documentElement.dataset.mode !== 'advanced') return;
  if (!e.target.closest('a, button') && e.target.closest('.spd')) openLab('physics');
});
// The dock's More menu opens Share (and any other lab panel) by event.
addEventListener('vb:lab', (e) => openLab(e.detail.mode));
// Back to simple mode: the capacity map and the advanced-only panels close.
addEventListener('vb:mode', (e) => {
  if (e.detail.mode === 'advanced') return;
  if (lab.mode === 'physics' || lab.mode === 'whatif') lab.close();
  if (!$('capmap').hidden) {
    $('capmap').hidden = true;
    syncMapToggle();
    syncAvoid();
  }
});

// Peak load on the bench: teams and several users, at the stated peak and with one node down.
const peakEl = Object.assign(document.createElement('aside'), { className: 'bench-peak' });
peakEl.setAttribute('aria-label', 'Peak load');
peakEl.hidden = true;
$('bench').append(peakEl);
const CHAT = CATALOG.usageProfiles.find((u) => u.id === 'chat');
function peakView(c) {
  if (c.load && !c.load.vendorRun && c.load.atTarget) {
    const row = (x) =>
      x && {
        tps: x.tps,
        ttft: x.ttftSeconds ?? (x.ttftMs != null ? x.ttftMs / 1000 : null),
        pWait: x.pQueued ?? null,
        waitText:
          x.pQueued == null && x.capacityStreams != null && x.peakStreams != null
            ? `${Math.max(0, x.peakStreams - x.capacityStreams)} of ${x.peakStreams}`
            : null,
        fits: x.fits,
        outputTokens: CHAT.outputTokens,
      };
    return {
      title: `${c.load.peakStreams} at once on ${c.load.nodes} node${c.load.nodes === 1 ? '' : 's'}${c.load.spare ? ' (one spare)' : ''}`,
      peak: row(c.load.atTarget),
      down: row(c.load.withNodeDown),
      note: `Waits: requests beyond what the nodes serve at a usable speed. Reply: time to first token + a ${CHAT.outputTokens}-token reply (chat average, Azure trace).`,
    };
  }
  const d = c.deployments?.find((m) => m.focused);
  const res = d?.result;
  if (!c.mix || !res || !(Number(d.users) > 1)) return null;
  const out = d.profile?.outputTokens ?? CHAT.outputTokens;
  const row = (x) =>
    x && {
      tps: x.perStreamTps?.pq ?? null,
      ttft: x.ttftSeconds ?? null,
      pWait: x.pQueued ?? null,
      outputTokens: out,
    };
  const machines = c.mix.machine?.machines ?? 1;
  let down;
  if (machines > 1 && c.values.count != null) {
    const fewer = buildContext(
      applyTurn(state, parseAction(state, `set:count:${Number(c.values.count) - 1}`)).state,
    );
    down = row(fewer.deployments?.find((m) => m.focused)?.result) ?? null;
  }
  return {
    title: `${d.name}: ${d.users} users, ${d.profile?.label ?? 'chat'}; ${res.streams?.p95 ?? '?'} stream${res.streams?.p95 === 1 ? '' : 's'} at busy moments${machines > 1 ? ` across ${machines} machines (${res.streams?.perMachine?.p95 ?? '?'} on the busiest)` : ''}${res.slots ? ` for ${res.slots} slot${res.slots === 1 ? '' : 's'}${machines > 1 ? ' per machine' : ''}` : ''}`,
    peak: row(res),
    down,
    note: `Busy moments: the 95th percentile of streams (load.js). Waits: the chance a request queues for a free slot. Reply: time to first token + a ${out}-token reply.${machines > 1 ? '' : ' One machine: no node to lose.'}`,
  };
}
function renderPeak(c) {
  const p = peakView(c);
  peakEl.hidden = !p;
  peakEl.innerHTML = p ? peakHtml(p) : '';
  syncAvoid();
}
// Calm mode hides the typing box and most tool buttons; remembered across reloads. Pause motion
// stays visible in calm mode (WCAG 2.2.2), so hiding the controls never stops the cloud by itself.
function setCalm(on, moveFocus) {
  document.querySelector('.shell').classList.toggle('calm', on);
  localStorage.setItem('vb.calm', on ? '1' : '');
  syncMotion();
  // Leaving calm mode: back to More, where "Hide controls" was.
  if (moveFocus) $(on ? 'calm-exit' : 'more-tools').focus();
}
$('calm').addEventListener('click', () => setCalm(true, true));
$('calm-exit').addEventListener('click', () => setCalm(false, true));
// Theme: dark or light paper. The <head> script applied it before first paint (the stored choice,
// else the system's); without a stored choice it keeps following the system. Only colours
// change: nothing is re-rendered and no turn re-runs (the orb's canvas watches data-theme).
const themeButton = $('theme');
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  themeButton.setAttribute('aria-pressed', String(theme === 'light'));
  setIcon(themeButton, theme === 'light' ? 'sun' : 'moon');
}
setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
themeButton.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  localStorage.setItem('vb.theme', next);
  setTheme(next);
});
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (!localStorage.getItem('vb.theme')) setTheme(e.matches ? 'light' : 'dark');
});
let micRaw = 0;
const orb = createOrb($('orb'), {
  micLevel: () => levelOf(micRaw),
  voiceLevel: () => voice.level(),
});
// Phones and short screens: the reply shows two lines (orb.css); a tap, Enter or Space shows all
// of it, and a new reply folds it again (reply()).
const replyBox = $('orb').querySelector('.orb-text');
const phone = matchMedia('(max-width: 600px), (max-height: 760px)');
function syncReplyBox() {
  if (phone.matches) {
    replyBox.tabIndex = 0;
    replyBox.setAttribute('aria-expanded', String($('orb').classList.contains('is-open')));
  } else {
    replyBox.removeAttribute('tabindex');
    replyBox.removeAttribute('aria-expanded');
  }
}
function toggleReply() {
  if (!phone.matches) return;
  $('orb').classList.toggle('is-open');
  syncReplyBox();
}
replyBox.addEventListener('click', toggleReply);
replyBox.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  toggleReply();
});
phone.addEventListener('change', syncReplyBox);
syncReplyBox();

// The opening cloud (cloud.js): behind the first question, in the band's mode. The first answer
// that puts a part on the bench condenses it into the figure; starting over brings it back.
const cloud = createCloud($('cloud'), {
  micLevel: () => levelOf(micRaw),
  voiceLevel: () => voice.level(),
  anchor: () => bench.area(),
  // One centre with the reply below it (the conversation band is centred on the page).
  centerX: () => {
    const r = $('orb').getBoundingClientRect();
    return r.width > 0 ? r.left + r.width / 2 : null;
  },
  // The cloud thins out behind text: the question and options, the chart, the voice band.
  keepOut: () =>
    [$('rail'), $('pareto'), document.querySelector('.bottom')]
      .filter((el) => !el.hidden)
      .map((el) => el.getBoundingClientRect()),
  // Nothing could draw it after all: the empty bench is the opening, as before.
  onFail: () => document.querySelector('.stage').classList.remove('cloud-open'),
});
function syncCloud() {
  const stage = document.querySelector('.stage');
  if (bench.bare()) stage.classList.toggle('cloud-open', cloud.open());
  else if (stage.classList.contains('cloud-open'))
    cloud.condense(
      () => bench.outline(),
      () => stage.classList.remove('cloud-open'),
    );
  cloud.relayout();
}

// Pause motion: the cloud and the voice band's swells hold still (WCAG 2.2.2); remembered.
const motionButton = $('motion');
function syncMotion() {
  const paused = localStorage.getItem('vb.paused') === '1';
  motionButton.setAttribute('aria-pressed', String(paused));
  motionButton.dataset.tip = paused ? 'Motion paused' : 'Pause motion';
  setIcon(motionButton, paused ? 'play' : 'pause');
  orb.setPaused(paused);
  cloud.setPaused(paused);
  // Its twin in the More menu says the same.
  $('motion-menu').setAttribute('aria-pressed', String(paused));
  setIcon($('motion-menu'), paused ? 'play' : 'pause');
}
motionButton.addEventListener('click', () => {
  const paused = motionButton.getAttribute('aria-pressed') === 'true';
  localStorage.setItem('vb.paused', paused ? '' : '1');
  syncMotion();
});
setCalm(localStorage.getItem('vb.calm') === '1', false);

// The band's mode: the voice speaking or preparing, Jev thinking, the mic listening, else idle.
// The cloud follows it too.
const mode = { voice: 'idle', jev: false, mic: false };
function syncMode() {
  const now =
    mode.voice === 'speaking'
      ? 'speaking'
      : mode.jev || mode.voice === 'thinking'
        ? 'thinking'
        : mode.mic
          ? 'listening'
          : 'idle';
  orb.setMode(now);
  cloud.setMode(now);
}

// ---------- the mode: simple or advanced ----------
/** Put the mode on the page (CSS reads :root[data-mode]) and tell the panels (`vb:mode`). */
function syncAdvanced() {
  $('advanced').setAttribute('aria-checked', String(uiMode === 'advanced'));
  const root = document.documentElement;
  if (root.dataset.mode === uiMode) return;
  root.dataset.mode = uiMode;
  localStorage.setItem('vb.mode', uiMode);
  window.dispatchEvent(new CustomEvent('vb:mode', { detail: { mode: uiMode } }));
}
/**
 * Switch the mode. A view setting, not a turn: the engine's detail level follows it silently (no
 * turn, reply, undo entry or speech), in the history frames too so undo keeps the switch put.
 */
function setMode(next) {
  const want = next === 'advanced' ? 'advanced' : 'simple';
  if (want !== uiMode) {
    for (const f of history.frames)
      if (modeOf(f.state) === uiMode) f.state = withMode(f.state, want);
    state = withMode(state, want);
  }
  render();
  return true;
}

// ---------- the step bar's steps ----------
/** Picks waiting for a new choice that still apply. */
const needsNow = () => {
  const c = context(state);
  return needsPick.filter((s) => state.values[s] == null && SLOT(s)?.relevant(c));
};
/**
 * Picks the engine keeps while their step does not apply for now (an earlier step is being
 * answered again): the step bar shows them dimmed as "kept". Another route's answers are parked,
 * not kept.
 */
const keptNow = (c) =>
  SLOTS.filter(
    (s) =>
      state.values[s.id] != null &&
      state.values[s.id] !== false &&
      s.inRoute(c) &&
      !s.relevant(c) &&
      !vm.left.some((p) => p.key === s.id),
  )
    .map((s) => ({ key: s.id, label: s.pill(c)?.label }))
    .filter((p) => p.label);
/** The step bar's slots in order: the decisions so far, then the question on screen. */
const stepIds = () => {
  const ids = vm.left.map((p) => p.key);
  const now = vm.displayed[0];
  return now && !ids.includes(now) ? [...ids, now] : ids;
};
/** Navigation read by nav-words.js; false when it has nothing to act on (Jev reads it then). */
function runNav(nav, input) {
  if (nav.type === 'mode') return setMode(nav.mode);
  if (nav.type === 'page') return rail.page(nav.delta);
  const slot =
    nav.type === 'back'
      ? previousStep(
          vm.left.map((p) => p.key),
          vm.displayed[0],
        )
      : nav.slot;
  if (!slot) return false;
  commit(input, parseAction(state, `focus:${slot}`), null);
  return true;
}

function render() {
  uiMode = modeOf(state);
  vm = viewModel(state);
  const c = buildContext(state);
  // The model question as a chart in the stage (pareto.js) while it is the question on screen,
  // unless the list view is chosen; the rail then keeps only the question and the switch.
  // The chart is an advanced view: simple mode keeps the list.
  const picker =
    PICKER_SLOTS.has(vm.displayed[0]) && !state.inspect
      ? uiMode === 'advanced'
        ? pickerView
        : 'list'
      : null;
  syncAdvanced();
  // The question to come back to while an earlier step is reopened (the step bar's "Up next").
  const openStep = frontier(context(state))[0]?.id ?? null;
  const routes = routeView(c);
  // A question or a shortlist on screen: phones shrink the figure to a strip so the options get
  // the room. Set before the rail draws, so it fits the room it will have.
  document
    .querySelector('.stage')
    .classList.toggle(
      'is-asking',
      vm.displayed.length > 0 || Boolean(state.explain) || Boolean(routes?.shortlist?.length),
    );
  document.querySelector('.stage').classList.toggle('has-pareto', picker === 'chart');
  fitRail();
  rail.update({
    ...vm,
    note,
    routes,
    picker,
    needsPick: needsNow(),
    kept: keptNow(c),
    openStep,
  });
  pareto.update({ c: context(state), show: picker === 'chart' });
  if (overviewOpen) rail.showOverview(partDescriptions(c));
  // The figure, the gauges, the comparison and the peak card follow once the rail's frame is on
  // screen, so the next question shows first; several renders before then draw them once.
  sideContext = c;
  sideFrame ??= requestAnimationFrame(() => setTimeout(renderSide));
  $('notes').replaceChildren(
    ...(state.notes ?? []).map((n) =>
      Object.assign(document.createElement('li'), { textContent: n }),
    ),
  );
  $('notes-box').hidden = !state.notes?.length;
}
function renderSide() {
  sideFrame = null;
  bench.update(sideContext, arrivals ? { from: arrivals } : undefined);
  syncCloud();
  arrivals = null;
  renderGauges();
  compare.update();
  renderPeak(sideContext);
}

function showError(message) {
  $('error').textContent = message;
}

function showHeard(message) {
  $('heard').textContent = message;
}

// ---------- voice ----------
const voice = createVoice({
  onError: (error) => showError(error.message),
  onState: (s) => {
    $('voice-status').textContent = {
      idle: '',
      thinking: 'Voice: preparing…',
      speaking: 'Voice: speaking',
    }[s];
    mode.voice = s;
    syncMode();
  },
});

// Voice volume 0..100 (loudness.js: louder than the default compresses, never clips), remembered
// in localStorage `vb.volume`.
const volumeInput = $('voice-volume');
function setVolume(value) {
  volumeInput.value = value;
  const shown = `${volumeInput.value}%`;
  volumeInput.setAttribute('aria-valuetext', shown);
  $('voice-volume-value').textContent = shown;
  voice.setVolume(volumeInput.value / 100);
}
// A stored value that is not a whole number (corrupt, an older format) is the default; the slider
// itself clamps the rest to 0..100 in its steps of 5.
const storedVolume = localStorage.getItem('vb.volume');
setVolume(/^\d+$/.test(storedVolume) ? storedVolume : DEFAULT_VOLUME * 100);
volumeInput.addEventListener('input', () => {
  setVolume(volumeInput.value);
  localStorage.setItem('vb.volume', volumeInput.value);
});

function syncVoiceButton() {
  const button = $('voice-toggle');
  button.setAttribute('aria-pressed', String(!state.muted));
  button.dataset.tip = state.muted ? 'Voice off' : 'Voice on';
  setIcon(button, state.muted ? 'voice-off' : 'voice-on');
}

function reply(text, { quietTurn = false } = {}) {
  $('orb').classList.remove('is-open');
  syncReplyBox();
  orb.setReply(text);
  syncVoiceButton();
  if (!config.tts || !text || tourQuiet) return;
  if (state.muted) {
    if (!quietTurn) unheard = text; // "Okay, I'll be quiet" itself is not worth saying later
    return;
  }
  spoken = voice.say(text).catch((error) => {
    showError(error.message);
    return null;
  });
}

// ---------- turns ----------
function commit(input, actions, jev, before = state) {
  revision += 1;
  // A what-if never outlives a turn: the new build is what the gauge shows.
  preview = null;
  const { state: next, events } = applyTurn(state, actions);
  if (events.some((e) => e.type === 'flag')) return startCorrection('voice', input.text);
  const replayOnly = events.length > 0 && events.every((e) => e.type === 'repeat');
  state = next;
  // Dropped picks wait for a new one; start over clears them.
  if (events.some((e) => e.type === 'reset')) needsPick = [];
  needsPick = [
    ...new Set([...needsPick, ...events.filter((e) => e.type === 'dropped').map((e) => e.slot)]),
  ].filter((s) => state.values[s] == null);
  if (correcting) {
    correcting.steps += 1;
    syncCorrection();
  }
  // "Stop.": cut the voice now and keep what was not heard yet for "go on".
  const voiceEvent = events.find((e) => e.type === 'voice');
  if (voiceEvent && !voiceEvent.on) {
    voice.stop();
    unheard = voice.unplayed() || unheard;
  }
  localStorage.setItem(PROFILE_KEY, JSON.stringify(state.profile ?? {}));
  showNote(
    events
      .filter((e) => e.type === 'note')
      .map((e) => e.text)
      .join(' ') || null,
  );
  render();
  // A confirmed mishearing ("chatter up" → "Chat app"): pre-fill the dictionary form, the user decides.
  const learned = events.find((e) => e.type === 'learn');
  if (learned) {
    $('dictionary-heard').value = learned.heard.replace(/[.,!?]+$/, '');
    $('dictionary-meant').value = learned.label;
    showHeard(
      phrases.say('app.learn', { heard: $('dictionary-heard').value, meant: learned.label }),
    );
  }
  let text;
  if (replayOnly) text = lastReply;
  else if (!events.length && input.kind === 'click')
    text = ''; // e.g. "Close": nothing to say
  else text = narrate(before, state, events, { seed: `${session}:${turnNo + 1}` });
  // "Go on": what was missed (it already ends with the open question). Anything else said in the
  // same breath gets its own, fresh reply instead.
  if (voiceEvent?.on) {
    if (unheard && events.every((e) => e.type === 'voice'))
      text = `${phrases.say('reply.voice.on')} ${unheard}`;
    unheard = '';
  }
  if (!replayOnly && text) lastReply = text;
  reply(text, { quietTurn: voiceEvent?.on === false });
  pushFrame(input.text ?? '', text);
  turnNo += 1;
  const after = snap(state);
  record({
    type: 'turn',
    turn: turnNo,
    input,
    before: snap(before),
    jev,
    actions,
    events,
    after,
    reply: text,
    correcting: correcting?.turn ?? null,
  });
  lastTurn = { turn: turnNo, before };
  // Correcting: starting over drops the correction; an answer that changes the build re-answers
  // the corrected turn, so it is saved as the correction and the mode ends (QA 51).
  if (correcting && events.some((e) => e.type === 'reset')) endCorrection(false);
  else if (correcting && JSON.stringify(after) !== JSON.stringify(snap(before)))
    endCorrection(true, { shown: text });
  if (events.some((e) => e.type === 'reset')) {
    session = newSession();
    turnNo = 0;
    lastTurn = null;
    showSession();
  }
}

function onClick(action, fromRect) {
  showError('');
  const [verb, slot] = action.split(':');
  // "compare:hw:m5max": show that build beside yours; nothing is committed.
  if (verb === 'compare') return openCompare([`set:${action.slice(verb.length + 1)}`]);
  // "cmpc:<key>": a shortlist option beside your build or your choice; nothing is committed.
  if (verb === 'cmpc') return openCompare([], action.slice(verb.length + 1));
  // "pareto:chart" / "pareto:list": how the model question is shown; nothing is committed.
  if (verb === 'pareto') return setPickerView(slot);
  if (verb === 'set' && fromRect) arrivals = { [slot]: fromRect };
  commit({ kind: 'click', action }, parseAction(state, action), null);
}

async function decide(body) {
  const res = await fetch('/api/decide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'manual',
  });
  if (res.type === 'opaqueredirect' || res.status === 401)
    throw new Error('Session expired — reload the page to sign in again.');
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(
      `${data.error || `Request failed (${res.status})`}${data.detail ? `: ${JSON.stringify(data.detail).slice(0, 300)}` : ''}`,
    );
  return data;
}

function showJev(data, text, partial, request, routed) {
  $('jev-status').textContent =
    `Jev ${data.model ?? ''} · ${data.ms ?? '?'} ms · ~${request.tokens} tokens${routed ? ` · routed to ${routed.join(', ')}` : ''}`;
  const lines = Object.entries(data.answers ?? {})
    .filter(([, a]) =>
      a.type === 'choice' ? a.choice !== 'none' : a.type === 'noul' ? a.noul >= 0.3 : true,
    )
    .map(([name, a]) => {
      if (a.type === 'choice')
        return `${name.padEnd(22)} ${a.choice} (${Math.round((a.probabilities?.[a.choice] ?? 0) * 100)}%)`;
      if (a.type === 'noul') return `${name.padEnd(22)} yes ${Math.round(a.noul * 100)}%`;
      return `${name.padEnd(22)} ${a.score?.toFixed(2)}`;
    });
  $('jev-log').textContent = `${partial ? 'partial' : 'final'}: "${text}"\n${lines.join('\n')}`;
}

// ---------- hearing ----------
// Echo sources are taken once, when a speech segment starts: if the assistant was not talking then
// (or had stopped more than half a second earlier), nothing in the segment is treated as echo.
let segmentSources = null;
const transcript = { committed: '', partial: '' };

function hear(raw, kind) {
  if (kind !== 'speech') return { ...clean(raw, { dictionary }), raw, echoSources: [] };
  segmentSources ??= voice.echoSources();
  return {
    ...clean(raw, { echoSources: segmentSources, dictionary }),
    raw,
    echoSources: segmentSources,
  };
}

// Partial transcripts only preview: confident readings highlight options while you speak. Only
// the final transcript changes the build, read once by the full rules (asking is not choosing).
// A partial reading that returns after its utterance has ended is dropped.
let utterance = 0;
let partialBusy = false;
let partialNext = null;
let finalQueue = Promise.resolve();

async function runPartial(text) {
  if (partialBusy) {
    partialNext = text;
    return;
  }
  partialBusy = true;
  const current = utterance;
  const rev = revision;
  try {
    const { actions, hints, addressed, data, request, routed } = await interpret(
      state,
      text,
      vm,
      decide,
      { partial: true },
    );
    if (current !== utterance || rev !== revision) return;
    showJev(data, text, true, request, routed);
    if (!addressed) return;
    const preview = Object.fromEntries(
      actions
        .filter((a) => a.type === 'set' && a.value !== undefined)
        .map((a) => [a.slot, a.value]),
    );
    state = { ...state, hints: { ...state.hints, ...hints, ...preview } };
    render();
  } catch (error) {
    showError(error.message);
  } finally {
    partialBusy = false;
    const next = partialNext;
    partialNext = null;
    if (next && next === transcript.partial && current === utterance) runPartial(next);
  }
}

// Instant highlight with no model: a word that names exactly one visible option.
function lexicalHints(text) {
  const heard = new Set(text.toLowerCase().split(/[^a-z0-9.]+/));
  const options = visibleOptions(state, vm);
  const tokensOf = (o) =>
    o.label
      .toLowerCase()
      .split(/[^a-z0-9.]+/)
      .filter((t) => t.length >= 4 || /\d/.test(t));
  const counts = new Map();
  for (const o of options)
    for (const t of new Set(tokensOf(o))) counts.set(t, (counts.get(t) ?? 0) + 1);
  const hints = {};
  for (const o of options)
    if (tokensOf(o).some((t) => counts.get(t) === 1 && heard.has(t))) hints[o.slot] = o.value;
  if (Object.keys(hints).length) {
    state = { ...state, hints: { ...state.hints, ...hints } };
    render();
  }
}

function onPartial(raw) {
  if (!raw.trim()) return;
  const heard = hear(raw, 'speech');
  if (!heard.text) return; // only our own voice (or filler) so far: no barge-in
  const now = performance.now();
  speech.first ??= now;
  speech.last = now;
  if (heard.text.split(/\s+/).length >= 2) voice.stop(); // barge-in: the user is talking
  transcript.partial = heard.text;
  orb.setTranscript(transcript.committed, heard.text);
  lexicalHints(heard.text);
  if (config.jev && heard.text.split(/\s+/).length >= 3) runPartial(heard.text);
}

function onFinal(raw, kind) {
  const heardLast = speech.voice ?? speech.last;
  const t = {
    kind,
    heardFirst: speech.first,
    heardLast,
    voiceLast: speech.voice,
    partialLast: speech.last,
    final: performance.now(),
  };
  speech.first = speech.last = speech.voice = null;
  transcript.partial = '';
  utterance += 1;
  if (!raw.trim()) return;
  const heard = hear(raw, kind);
  segmentSources = null;
  const input = {
    kind,
    text: heard.text,
    raw,
    echo: heard.echo || null,
    replaced: heard.replaced,
    echoSources: heard.echoSources,
  };
  if (!heard.text) {
    showHeard(`Ignored (my own voice): "${raw}"`);
    record({ type: 'ignored', reason: 'echo', input, before: snap(state) });
    return orb.setTranscript(transcript.committed, '');
  }
  transcript.committed = heard.text;
  orb.setTranscript(heard.text, '');
  showHeard(heard.echo || heard.replaced.length ? `Heard "${raw}" → "${heard.text}"` : '');
  // A few words of navigation (a step, a page of options, the mode) need no Jev.
  const nav = navCommand(heard.text, stepIds());
  if (nav && runNav(nav, input)) return;
  finalQueue = finalQueue.then(async () => {
    if (!config.jev)
      return showError(
        config.mode === 'hosted'
          ? 'Voice interpretation is currently unavailable (clicks and the guided tour still work).'
          : 'Jev is disabled: add TYPESAFE_API_KEY to .env and restart the demo server.',
      );
    try {
      t.start = performance.now();
      const rev = revision;
      mode.jev = true;
      syncMode();
      const calls = [];
      const timedDecide = async (body) => {
        const sent = performance.now();
        const data = await decide(body);
        calls.push({ ms: performance.now() - sent, upstream: data.ms ?? 0 });
        return data;
      };
      const { actions, hints, addressed, data, request, routed } = await interpret(
        state,
        heard.text,
        vm,
        timedDecide,
      );
      mode.jev = false;
      syncMode();
      if (rev !== revision) {
        // The build changed while Jev read this (a click, start over, undo): its answer was read
        // against a conversation that is gone, so it is dropped rather than applied to the new one.
        showHeard(`Not applied: "${heard.text}" (the build changed while I was reading it)`);
        record({ type: 'discarded', reason: 'state changed', input, before: snap(state) });
        return;
      }
      showJev(data, heard.text, false, request, routed);
      const jev = {
        model: data.model,
        ms: data.ms,
        answers: data.answers,
        tokens: request.tokens,
        routed,
      };
      if (!addressed) {
        // Side talk, greetings, filler: stay silent rather than "Sorry, I didn't catch that".
        state = { ...state, hints: {} };
        render();
        showHeard(`Not for me: "${heard.text}"`);
        record({ type: 'ignored', reason: 'not addressed', input, jev, before: snap(state) });
        return;
      }
      const turnBefore = turnNo;
      spoken = null;
      commit(input, actions, jev);
      state = { ...state, hints };
      render();
      t.done = performance.now();
      if (turnNo > turnBefore) timeTurn(t, calls, turnNo);
    } catch (error) {
      mode.jev = false;
      syncMode();
      showError(error.message);
    }
  });
}

// ---------- corrections ----------
function startCorrection(via, said) {
  if (!lastTurn) {
    reply(phrases.say('reply.nothing_to_correct'));
    return;
  }
  correcting = { turn: lastTurn.turn, steps: 0 };
  revision += 1;
  record({ type: 'flag', turn: lastTurn.turn, via, said: said ?? null });
  state = { ...lastTurn.before, literacy: state.literacy, hints: {} };
  showNote(null);
  render();
  $('correction').hidden = false;
  $('correction-turn').textContent = String(lastTurn.turn);
  syncCorrection();
  reply(phrases.say('reply.flag'));
}
/** The banner counts what was shown since "That's wrong", so a correction left unsaved stands out. */
function syncCorrection() {
  if (!correcting) return;
  $('correction-steps').textContent = correcting.steps
    ? ` ${correcting.steps} change${correcting.steps === 1 ? '' : 's'} shown so far: Done correcting saves them; Esc cancels.`
    : ' Esc cancels.';
  $('correction').dataset.steps = String(correcting.steps);
}

/**
 * Save (or drop) the correction and leave correction mode. `shown`: the reply to the answer that
 * re-answered the corrected turn; the saved correction is confirmed after it on screen, not
 * spoken over it.
 */
async function endCorrection(save, { shown = null } = {}) {
  const current = correcting;
  if (!current || current.saving) return;
  if (save && config.recording) {
    const button = $('correction-save');
    button.disabled = true;
    current.saving = true;
    const saved = await record({
      type: 'correction',
      turn: current.turn,
      expected: snap(state),
      note: $('correction-note').value.trim() || null,
    });
    current.saving = false;
    button.disabled = false;
    // Only a stored correction is acknowledged; otherwise the form, its note and the turn stay
    // so it can be saved again (record() showed why it failed).
    if (!saved || correcting !== current) return;
    const thanks = phrases.say('reply.correction_saved');
    if (shown == null) reply(thanks);
    else orb.setReply(shown ? `${shown} ${thanks}` : thanks);
  } else if (save) {
    const applied = 'Updated your build. Recordings are off on the hosted demo.';
    if (shown == null) reply(applied);
    else orb.setReply(shown ? `${shown} ${applied}` : applied);
  }
  correcting = null;
  $('correction-note').value = '';
  $('correction').hidden = true;
}

// ---------- dictionary ----------
const derivedTerms = () => hearingTerms();

function renderDictionary() {
  const list = $('dictionary-list');
  list.replaceChildren(
    ...dictionary.replacements.map((r) => {
      const li = document.createElement('li');
      li.textContent = `${r.heard.join(', ')} → ${r.meant}`;
      return li;
    }),
  );
  $('dictionary-terms').textContent =
    `Recognizer hints (${keyterms(dictionary, derivedTerms()).length}/50): ${keyterms(dictionary, derivedTerms()).join(', ')}`;
}

$('dictionary-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const heard = $('dictionary-heard').value;
  const meant = $('dictionary-meant').value;
  if (!config.dictionaryWritable) {
    const h = heard.trim().toLowerCase();
    const m = meant.trim();
    if (!m || m.length > 40 || h.length > 40)
      return showError('Expected { meant, heard? } of at most 40 characters');
    const local = learnCorrection(readLocalDictionary() ?? { keyterms: [], replacements: [] }, {
      heard: h,
      meant: m,
    });
    writeLocalDictionary(local);
    dictionary = mergeDictionaries(seedDictionary, local);
    $('dictionary-heard').value = '';
    $('dictionary-meant').value = '';
    renderDictionary();
    showHeard(
      'Saved in this browser. Corrections apply now; recognizer hints apply the next time you press Start talking.',
    );
    return;
  }
  let data;
  try {
    data = await postJson('/api/dictionary', { heard, meant });
  } catch (error) {
    return showError(error.message);
  }
  dictionary = data;
  $('dictionary-heard').value = '';
  $('dictionary-meant').value = '';
  renderDictionary();
  showHeard(
    `Saved on this computer (dictionary.local.json). Corrections apply now; recognizer hints apply the next time you press Start talking.`,
  );
});

// ---------- controls ----------
const micBtn = $('mic');
const pushToTalk = () => $('ptt').checked;

function setMicStatus(status) {
  $('mic-status').textContent =
    {
      listening: 'Listening',
      gated: 'Hold Space to talk',
      connecting: 'Connecting…',
      stopped: 'Mic off',
    }[status] ?? status;
  mode.mic = status === 'listening';
  syncMode();
  syncMicButton(status !== 'stopped');
}
/** The talk button: a mic and "Start talking" ("Talk" on phones), or "Stop" while it listens. */
function syncMicButton(on) {
  micBtn.setAttribute('aria-pressed', String(on));
  micBtn.innerHTML = on
    ? '<span>Stop</span>'
    : '<span class="mic-long">Start talking</span><span class="mic-short">Talk</span>';
  setIcon(micBtn, on ? 'mic-off' : 'mic');
}

// One capture at a time: "Stop" also cancels one that is still starting (lifecycle.js).
const mic = createMic({ start: startStt, onStatus: setMicStatus, onError: showError });
micBtn.addEventListener('click', () => {
  showError('');
  mic.toggle({
    onPartial,
    onCommitted: (t) => onFinal(t, 'speech'),
    keyterms: keyterms(dictionary, derivedTerms()),
    gated: pushToTalk(),
    onVoice: (at) => (speech.voice = at),
    onLevel: (rms) => (micRaw = rms),
  });
});

// Push to talk: hold Space (outside text fields) to open the microphone; the release closes it
// wherever focus went, and so does leaving the window.
const typing = (e) =>
  e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
const ptt = createPushToTalk({
  enabled: pushToTalk,
  handle: mic.handle,
  onOpen: () => voice.stop(),
});
$('ptt').addEventListener('change', () => ptt.reset());
document.addEventListener('keydown', (e) => ptt.keydown(e, typing(e)) && e.preventDefault());
document.addEventListener('keyup', (e) => ptt.keyup(e) && e.preventDefault());
addEventListener('blur', () => ptt.blur());

$('type-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $('type-input');
  const text = input.value;
  input.value = '';
  showError('');
  onFinal(text, 'typed');
});

$('voice-toggle').addEventListener('click', () => {
  state = { ...state, muted: !state.muted };
  if (state.muted) {
    voice.stop();
    unheard = voice.unplayed() || unheard;
  }
  syncVoiceButton();
});
// ---------- history ----------
// Every committed turn leaves a frame: the state, what was said and the reply. ‹ Undo and Redo ›
// (also ← / → and Ctrl+Z / Ctrl+Shift+Z) step through the frames and put the screen and the reply
// text back as they were, without asking Jev or the voice again. A new turn taken from an earlier
// frame drops the frames after it.
const history = { frames: [], at: -1 };
function pushFrame(said, replyText) {
  history.frames = history.frames.slice(0, history.at + 1);
  history.frames.push({ state, said, reply: replyText, needsPick });
  history.at = history.frames.length - 1;
  syncHistory();
}
function goTo(index) {
  if (index < 0 || index >= history.frames.length || index === history.at) return;
  voice.stop();
  history.at = index;
  revision += 1;
  const frame = history.frames[index];
  // The person's preferences (read options aloud, voice off) are not part of the build's history.
  state = { ...frame.state, profile: state.profile, muted: state.muted, hints: {} };
  needsPick = frame.needsPick ?? [];
  showNote(null);
  render();
  orb.setReply(frame.reply);
  orb.setTranscript(frame.said, '');
  syncHistory();
  record({ type: 'history', at: index, of: history.frames.length });
}
function syncHistory() {
  $('undo').disabled = history.at <= 0;
  $('redo').disabled = history.at >= history.frames.length - 1;
  $('history-pos').textContent =
    history.frames.length > 1 ? `${history.at + 1} / ${history.frames.length}` : '';
}
$('undo').addEventListener('click', () => goTo(history.at - 1));
$('redo').addEventListener('click', () => goTo(history.at + 1));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && correcting && !typing(e) && !e.defaultPrevented) {
    e.preventDefault();
    endCorrection(false);
    return;
  }
  if (typing(e) || e.altKey || e.metaKey) return;
  // Arrow keys only when nothing else on the page uses them (the option tiles and the map do).
  const free = e.target === document.body || e.target.closest?.('.history');
  const back =
    (e.key === 'ArrowLeft' && free && !e.ctrlKey) ||
    (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'z');
  const forward =
    (e.key === 'ArrowRight' && free && !e.ctrlKey) ||
    (e.ctrlKey && ((e.shiftKey && e.key.toLowerCase() === 'z') || e.key.toLowerCase() === 'y'));
  if (!back && !forward) return;
  e.preventDefault();
  goTo(history.at + (back ? -1 : 1));
});
$('reset').addEventListener('click', () => {
  transcript.committed = '';
  orb.setTranscript('', '');
  // Starting over ends a correction that was never saved: there is nothing left to correct.
  endCorrection(false);
  onClick('reset');
});
// ---------- Advanced switch and the More menu ----------
$('advanced').addEventListener('click', () =>
  setMode(uiMode === 'advanced' ? 'simple' : 'advanced'),
);
const moreBtn = $('more-tools');
const morePanel = $('more-panel');
function setMore(open, focus = false) {
  morePanel.hidden = !open;
  moreBtn.setAttribute('aria-expanded', String(open));
  if (open && focus) morePanel.querySelector('.mi')?.focus();
}
moreBtn.addEventListener('click', (e) => setMore(morePanel.hidden, e.detail === 0));
// A tool that opens something closes the menu; toggles (voice, push to talk, motion, theme) and
// the volume stay.
morePanel.addEventListener('click', (e) => {
  const item = e.target.closest('.mi');
  if (item && !item.hasAttribute('aria-pressed') && !item.matches('.ptt, .vol')) setMore(false);
});
document.addEventListener('pointerdown', (e) => {
  if (!morePanel.hidden && !e.target.closest('.more')) setMore(false);
});
// Escape closes the menu before anything else hears it (a correction in progress stays open).
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape' || morePanel.hidden) return;
    e.preventDefault();
    setMore(false);
    moreBtn.focus();
  },
  true,
);
$('motion-menu').addEventListener('click', () => motionButton.click());
$('explain-index').addEventListener('click', () => onClick('explain:index'));
// The lab's Share panel (lab.js) opens on this event.
$('share-build').addEventListener('click', () =>
  window.dispatchEvent(new CustomEvent('vb:lab', { detail: { mode: 'share' } })),
);
const drawer = $('diagnostics');
$('diag-toggle').addEventListener('click', () => {
  drawer.open = !drawer.open;
});
// The coverage line walks every build the catalog describes (about a second of work): counted the
// first time the drawer opens, not at load.
drawer.addEventListener('toggle', () => {
  $('diag-toggle').setAttribute('aria-expanded', String(drawer.open));
  const line = $('coverage');
  if (drawer.open && !line.textContent) line.textContent = phrases.say('ui.coverage', coverage());
});
$('flag').addEventListener('click', () => startCorrection('button'));
$('correction-save').addEventListener('click', () => endCorrection(true));
$('correction-cancel').addEventListener('click', () => endCorrection(false));

async function loadJsonOrNull(url) {
  try {
    const res = await fetch(url, { redirect: 'manual' });
    if (res.type === 'opaqueredirect' || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

const [loadedConfig, loadedDictionary] = await Promise.all([
  loadJsonOrNull('/api/config'),
  loadJsonOrNull('/api/dictionary').then((d) => d ?? loadJsonOrNull('./dictionary.json')),
]);
config = {
  ...config,
  ...(loadedConfig ?? {}),
  // Older local servers without capability flags default to local recording & dictionary writes.
  recording: loadedConfig ? (loadedConfig.recording ?? true) : false,
  dictionaryWritable: loadedConfig ? (loadedConfig.dictionaryWritable ?? true) : false,
  mode: loadedConfig ? (loadedConfig.mode ?? 'local') : 'hosted',
};
seedDictionary = loadedDictionary ?? { keyterms: [], replacements: [] };
dictionary = config.dictionaryWritable
  ? seedDictionary
  : mergeDictionaries(seedDictionary, readLocalDictionary());
renderDictionary();
if (!config.stt) {
  micBtn.disabled = true;
  $('mic-status').textContent =
    config.mode === 'hosted'
      ? 'Mic unavailable (clicks and tour still work)'
      : 'Mic disabled: add ELEVENLABS_API_KEY to .env and restart';
}
$('jev-status').textContent = config.jev
  ? `Jev ready (${config.jevModel})`
  : config.mode === 'hosted'
    ? 'Voice interpretation unavailable (clicks and tour still work)'
    : 'Jev disabled: add TYPESAFE_API_KEY to .env and restart (clicks still work)';
function showSession() {
  $('session').textContent = config.recording
    ? `Recording this conversation to app/sessions/${session}.jsonl`
    : 'Hosted demo: conversations are not recorded on the server.';
}
showSession();
// A shared build link (#b=…): its decided values become the first frame of the history.
const shared = openShared();
render();
pushFrame('', shared ? 'Opened a shared build.' : '');
if (shared)
  orb.setReply(
    'Opened a shared build. Estimates are marked est.; every price shows its source. Change anything.',
  );
// Guided tour (tour.js, "Take the tour" or ?tour=1): its steps click the real controls, or commit
// the same click action where a step has no control on screen.
createTour({
  act: (action) => onClick(action),
  quiet: (on) => {
    tourQuiet = on;
    if (on) voice.stop();
  },
  voice: () => Boolean(config.tts),
  values: () => buildContext(state).values,
  // Steps that show advanced tools switch the mode first; the tour puts it back at the end.
  mode: (m) => (m ? setMode(m) : uiMode),
});
