// Voice builder demo: live mic → ElevenLabs realtime STT → hearing (echo + dictionary) → Jev → slot
// engine → build figure, option rail and voice band + spoken reply. Speech and clicks produce the same engine actions. With the
// visitor's consent (recording.js) every turn is recorded (raw and cleaned transcript, Jev answers,
// what the UI did) so wrong turns can be corrected by demonstration and replayed by eval.mjs.
import { SLOT, hearingTerms, phrases } from './domain.js';
import { CATALOG, catalogChecked, coverage } from './providers.js';
import { capacityOf } from './capacity.js';
import {
  BOUND_LABEL,
  NB,
  createSpeedometer,
  fmtTokens,
  mixGauge,
  neededText,
  roomText,
} from './gauge.js';
import { fmtTps } from './units.js';
import {
  applyTurn,
  openBuild,
  shareOf,
  buildContext,
  context,
  planContext,
  historyReply,
  initialState,
  frontier,
  interpret,
  momentOf,
  narrate,
  parseAction,
  questionOf,
  viewModel,
  visibleOptions,
} from './engine.js';
import { DEFAULTED, screenOf, withDefaults } from './turns.js';
import { clean, keyterms, learnCorrection, mergeDictionaries } from './hearing.js';
import { levelOf, startStt } from './stt.js';
import { createVoice } from './tts.js';
import { DEFAULT_VOLUME } from './loudness.js';
import { chunksOf, spokenLine, voiceOfText } from './speech.js';
import { createRail } from './rail.js';
import { createOrb } from './orb.js';
import { installTips, paintIcons, setIcon } from './icons.js';
import { createMic, createPushToTalk, postJson } from './lifecycle.js';
import { createLivePrices } from './live-prices.js';
import { lateIn } from './late-data.js';
import { installTerms } from './terms.js';
import { modeOf, withMode } from './mode.js';
import {
  localActions,
  matchChoice,
  nearestChoices,
  readInPart,
  readLocally,
  sayExample,
  screenChoices,
  stepsOf,
} from './nav-words.js';
import { peakHtml, peakView } from './peak.js';
import { routeGauge } from './route-gauge.js';
import * as estimator from './estimator.js';
import {
  buildFiguresOf,
  buildSpeedSpanOf,
  capacityBaseOf,
  figuresOf,
  solveAhead,
} from './providers.js';
import { loadPartsLines, popoverLines } from './popover-facts.js';
import { offerChartable } from './candidate-view.js';
import { createRecording } from './recording.js';
import { newSessionId } from './recording-policy.js';

const $ = (id) => document.getElementById(id);
// Developer tools only with ?debug: turn corrections ("That's wrong") and Diagnostics (backend
// status, the dictionary, the session file). The visitor's menu keeps the visitor's items, the
// recording switch included; said without it, "that's wrong" undoes the last turn.
const DEBUG = new URLSearchParams(location.search).has('debug');
for (const id of ['flag', 'diag-toggle', 'diagnostics']) $(id).hidden = !DEBUG;
// Asked for now, while the views are made; the first render waits for them (end of this module).
// The hosted demo may answer neither (a static host): the page then runs as hosted, with the
// seed dictionary.
async function loadJsonOrNull(url) {
  try {
    const res = await fetch(url, { redirect: 'manual' });
    if (res.type === 'opaqueredirect' || !res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
const settings = Promise.all([
  loadJsonOrNull('/api/config'),
  loadJsonOrNull('/api/dictionary').then((d) => d ?? loadJsonOrNull('./dictionary.json')),
]);
// The decision engine's worker (speculation, below) is made as soon as the first view's data is
// in: its download and its set-up run while this page lays out the first view (the network is
// free by then), so the first question's options are worked out before a visitor can reach them.
// Its messages wait in `engineInbox` until the code that reads them is in (onEngine).
let engineWorker = null;
let engineOpen = false;
const engineInbox = [];
Promise.resolve(globalThis.__vbFirst?.text)
  .then((text) => (text != null ? { spans: globalThis.__vbFirst.spans, text } : null))
  .catch(() => null)
  .then(startEngine);
function startEngine(first) {
  if (typeof Worker !== 'function') return;
  try {
    engineWorker = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
  } catch {
    return;
  }
  const take = (data) => (engineOpen ? onEngine(data) : engineInbox.push(data));
  engineWorker.onmessage = ({ data }) => take(data);
  engineWorker.onerror = (e) => {
    e.preventDefault();
    take({ type: 'error' });
  };
  // The first view's data, as downloaded already (bundle.mjs): the worker does not fetch it again;
  // the late file's text follows once the page has it (loadLate).
  engineWorker.postMessage({ type: 'init', first, late: globalThis.__vbLateFile ?? null });
}
// Start-up runs as short tasks (bundle.mjs yields between modules): a yield between its heavy
// steps here too. Only where nothing made so far can call into what is made after it.
const nextTask = () => globalThis.scheduler?.yield?.() ?? new Promise((r) => setTimeout(r));
// After a click, work runs in this order (scheduler.postTask priorities; plain tasks without it):
// the rail, in the click itself; once its frame is on screen, the side views' start (renderSide:
// the band's mode, the next clicks sent to the worker; background, after what that frame brings);
// the next clicks worked out and the screen the first brings laid out out of sight (warm:
// user-visible); the figure and the readouts of the screen on view (background), which the next
// click replaces if it comes first.
const postTask = (fn, priority) =>
  globalThis.scheduler?.postTask ? scheduler.postTask(fn, { priority }) : setTimeout(fn);
// The figure and the opening cloud, the comparison, the model chart, the capacity map, the lab and
// the tour are not drawn on a first visit's first screen (the page comes with the cloud's poster,
// bundle.mjs): their code loads once that screen is drawn (end of this module), outside the first
// download, and the figure and the cloud are made first. `later(load, make)` stands in for one:
// until it is made it reads as closed (`mode` null) and keeps the calls made to it, in order, for
// the view once it is made.
const lateViews = [];
let firstViews = 0;
function later(load, make, { first = false } = {}) {
  let real = null;
  const calls = [];
  lateViews.splice(first ? firstViews++ : lateViews.length, 0, [
    load,
    (module) => {
      real = make(module);
      for (const [key, args] of calls.splice(0)) real[key](...args);
    },
  ]);
  return new Proxy(
    {},
    {
      get: (_, key) => {
        if (!real) return key === 'mode' ? null : (...args) => void calls.push([key, args]);
        const v = real[key];
        return typeof v === 'function' ? v.bind(real) : v;
      },
    },
  );
}
// Icon buttons draw their icons from icons.js; one tooltip serves all of them.
paintIcons();
installTips();
// Live rental and colocation prices land after the first render and re-render the rail (one that
// lands sooner is in the first render).
let started = false;
const livePrices = createLivePrices({ onUpdate: () => started && render() });
// One recording file per conversation, renewed on page load and after each start over.
let session = newSessionId();
// Opt-in recording (recording.js): asked the first time the visitor talks or types.
const recording = createRecording({
  config: () => config,
  conversationId: () => session,
  onChange: () => showSession(),
  onError: (message) => showError(message),
});

// The profile (e.g. "read the options out loud") is about the person, so it survives reloads.
const PROFILE_KEY = 'voice-builder.profile';
// One mode, two states (index.html sets <html data-mode> before first paint): simple is the
// engine's plainest detail level, advanced its fullest. The Advanced switch and "advanced" /
// "simpler" said aloud move the engine's detail level there; a spoken "be more technical" or
// "simpler" that Jev reads moves the mode the same way ("more detail" alone is "tell me more").
// Remembered in localStorage `vb.mode`.
let uiMode = document.documentElement.dataset.mode === 'advanced' ? 'advanced' : 'simple';
let state = {
  ...initialState(),
  profile: { ...initialState().profile, ...JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}') },
};
if (uiMode === 'advanced') state = withMode(state, uiMode);
await nextTask();
// The derived context (most of the first view's work) in a task of its own; the view model then
// reads it from the context cache.
context(state);
await nextTask();
let vm = viewModel(state);
await nextTask();
// Picks a change made invalid (the engine drops them, `dropped` events): their step chips say
// "needs a new pick" until chosen again (rail.js step bar). Each history frame keeps its own.
let needsPick = [];
// A warning or note from the last turn ("Server builds are not in this demo yet") is shown for a
// few seconds, fading in and out (rail.css uses --note-life), then the options are back on their own.
// { text, info }: info when every note of the turn is information, not a warning (engine.js).
let note = null;
const NOTE_MS = 7000;
let noteTimer = null;
document.documentElement.style.setProperty('--note-life', `${NOTE_MS}ms`);
function showNote(next) {
  note = next;
  clearTimeout(noteTimer);
  if (next)
    noteTimer = setTimeout(() => {
      note = null;
      render();
    }, NOTE_MS);
}
let turnNo = 0;
// Bumped by every change to the conversation that does not come from the turn being interpreted
// (a click, start over, undo, a correction): an interpretation that started before it is stale.
let revision = 0;
let lastTurn = null; // { turn, before, conversation, stored }
// The last turn's reply: its text on screen and its voice (speech.js voiceOf).
let lastReply = { text: '', voice: null };
// A click's turn waits to be narrated until its next question is on screen (commit, flushTurn).
let pendingTurn = null;
// What a turn finished in its click starts that the screen does not show (the voice, the
// recording) follows that click's frame (afterFrame).
let painting = false;
let afterQueue = [];
let afterDue = false;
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
// What the voice said last ("say that again"), the reply "tell me more" and "what was the tip"
// go on with (speech.js voiceOf), their pieces still to say, and the cues said once a session.
let lastSaid = '';
let lastVoice = null;
let moreChunks = null;
let tipChunks = null;
const cued = [];
// The cue the last line said ("Ask me for more." → 'more'): its bare word ("more") answers it
// (nav-words.js navCommand), ahead of a list's next page.
let lastCue = null;
const cueIn = (line) =>
  ['more', 'tip'].find((k) => line.includes(phrases.say(`voice.cue.${k}`))) ?? null;
let shownText = ''; // the written reply in the voice band
// While the guided tour plays, its replies are shown but not spoken unless the visitor opted in.
let tourQuiet = false;

// ---------- timings ----------
// Per spoken turn, in performance.now() ms: when speech was heard (first and last partial
// transcript), the final transcript, the Jev round trips, local work, and the reply starting to
// play. Shown under the Jev line and recorded as a `timing` line next to the turn.
// `voice`: the last microphone chunk above the voice level (stt.js); `last`: the last partial.
const speech = { first: null, last: null, voice: null };
let spoken = null; // promise of the reply's playback timings, set by reply()

function timeTurn(t, calls, { turn, conversation, stored }) {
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
  playing.then(async (v) => {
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
    if (await stored) record({ type: 'timing', session: conversation, turn, ...out });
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

/**
 * Send one record when recording is on; resolves true once the server stored it, false when it is
 * off (nothing is sent) or the save failed.
 */
function record(entry) {
  return recording.send({ session, at: new Date().toISOString(), ...entry }).catch((error) => {
    showError(`Could not save the recording: ${error.message}`);
    return false;
  });
}

// ---------- view: build figure (centre), option rail (right), voice band (bottom) ----------
// A part picked in the rail flies from its tile into the figure: `arrivals` carries the tile's rect
// to the next render.
let arrivals = null;
// The views render() leaves to the next frame (renderSide): the frame asked.
let sideFrame = null;
let readoutsTask = null;
let readoutsAt = 0; // the next of READOUTS to draw (renderSide starts them again)
let modePending = false; // a voice state the band shows with the reply (renderSide)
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
// What the rail draws for the state on view besides its view model (turns.js screenOf): the click's
// own, worked out by the engine worker, else worked out here when the state is drawn.
let screenNow = null;
// A screen laid out out of sight (warm) while it is built: its rows read their own fields.
let screenFor = null;
/** An option row's own fields for the rail's badges: the screen's, else worked out here. */
function railItemOf(slotId, value) {
  const items = (screenFor ?? screenNow)?.items;
  const key = `${slotId}|${value}`;
  return items && key in items ? items[key] : optionItemOf(slotId, value);
}
/** An option's details popover lines: the screen's, else worked out here. */
function railTipOf(tip) {
  const tips = (screenFor ?? screenNow)?.tips;
  return tips && tip in tips ? tips[tip] : popoverLines(tip, context(state), optionItemOf);
}
// A panel that is no step (rail.js panelsHtml), brought in front by its link: its title and the
// sentences that sum it up (domain.js phase3Words).
const PANEL_WORDS = new Map([
  ['p3-evidence', ['evidenceLine']],
  ['p3-legs', ['legsLine', 'totalLine']],
  ['p3-capacity', ['loadLine', 'facilityLine']],
]);
function panelWords({ key, title }) {
  const info = context(state).shortlistInfo ?? {};
  const words = (PANEL_WORDS.get(key) ?? [])
    .map((k) => info[k])
    .filter(Boolean)
    .join(' ');
  return phrases.say(words ? 'lead.panel' : 'lead.panel_only', { title, words });
}
const rail = createRail($('rail'), {
  onAction: (action, fromRect) => onClick(action, fromRect),
  // Overview: one tile per decided part; selecting one moves the figure to that part.
  onOverview: () => {
    overviewOpen = true;
    if (partsOf) rail.showOverview(partsOf(buildContext(state)));
  },
  onOverviewClose: () => {
    overviewOpen = false;
    bench.focusPart(null);
  },
  onFocusPart: (slot) => bench.focusPart(slot),
  // Details popovers (popover-facts.js): memory, speed (est.), price and fit first; the full
  // sheet (catalog facts, quality scores, BuildCores parts) as advanced lines.
  tipLines: railTipOf,
  optionItem: railItemOf,
  onRoom: measureRoom,
  onShown: () => sayShown(),
  // A panel brought in front by its Next or Back link, with no turn: the reply says what it is
  // (its question; the shortlist, what is on it and why; a panel that is no step, its summary);
  // the plan says its last reply again.
  onLead: (slot, panel) => {
    if (panel) return reply(panelWords(panel));
    if (slot === 'complete') return reply(lastReply.text, { voice: lastReply.voice });
    // Past the question being asked to a later one (S-3): the steps before it are skipped, a turn
    // of its own, so the voice, the step bar and the example to say follow the screen.
    if (frontier(context(state)).findIndex((s) => s.id === slot) > 0)
      return onClick(`skip:${slot}`);
    const asked = questionOf(state, slot, { turn: turnNo });
    if (asked.text) reply(asked.text, { voice: asked.voice });
  },
});
// The figure (bench.js) and its parts in words for the overview (partsOf), once loaded.
let partsOf = null;
const bench = later(
  () => import('./bench.js'),
  ({ createBench, partDescriptions }) => {
    partsOf = partDescriptions;
    if (overviewOpen) rail.showOverview(partsOf(buildContext(state)));
    // A part reopens its question, and the keyboard focus goes with it (S-7).
    return createBench($('bench'), {
      onAction: (action) => {
        onClick(action);
        if (action.startsWith('focus:')) focusQuestion(action.slice(6).split('@')[0]);
      },
    });
  },
  { first: true },
);
await nextTask();

// Speedometer (always, once a model and a machine are known) and the capacity map (on demand):
// both read capacity.js with the decided values; everything shown there is an estimate.
const speedo = createSpeedometer($('speedo'));
// The speed card's height, for the rules that keep room for it (gauges.css and bench.css on
// phones, index.html --readout-h on wide screens). They all sit on the stage and hold while the
// card shows, so it is set on the stage, not <html>, and only when it changes: a change restyles
// the stage alone. A card not drawn keeps the last height, as no rule reads it then: the
// speedometer hidden, or its column hidden (0) while a list asks (bench.css vb-list, which sets
// the figure's padding itself) or a chart stands in for the figure (pareto.css has-pareto). The
// height seen while the speedometer was hidden is set as it shows again (renderGauges).
const stageEl = document.querySelector('.stage');
// What the stage shows, as classes on it for the rules keyed on that (gauges.css, lab.css,
// bench.css, cloud.css, rail.css, index.html): spd-on the speed card, map-on the capacity map,
// fit-on the fit count (lab.js sets lab-on and lab-share). A `:has()` over the stage would be
// asked again at every change under it (the rail's fitting hides and shows rows many times a
// click). Written only when it changes.
function flag(el, name, on) {
  if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
}
function showMap(open) {
  $('capmap').hidden = !open;
  flag(stageEl, 'map-on', open);
}
const spdCard = { seen: 0, set: 0 };
function syncSpdCard() {
  if ($('speedo').hidden || !spdCard.seen || spdCard.seen === spdCard.set) return;
  spdCard.set = spdCard.seen;
  stageEl.style.setProperty('--spd-card-h', `${spdCard.set}px`);
}
new ResizeObserver(([e]) => {
  spdCard.seen = Math.ceil(e.borderBoxSize[0].blockSize);
  syncSpdCard();
}).observe(document.querySelector('.gauges-col'));
const capmap = later(
  () => import('./capacity-map.js'),
  ({ createCapacityMap }) =>
    createCapacityMap($('capmap'), {
      // A cell picked on the map sets the context, and the session count where that step has the value.
      onPick: ({ contextTokens, concurrency }) => {
        const actions = parseAction(state, `set:ctx:${contextTokens}`);
        const sessions = SLOT('concurrency');
        if (sessions?.options(context(state)).some((o) => Number(o.value) === concurrency))
          actions.push(...parseAction(state, `set:concurrency:${concurrency}`));
        commit({ kind: 'click', action: `pick:${contextTokens}:${concurrency}` }, actions, null);
      },
    }),
);
// Comparison view: your build beside builds made from click actions ("set:hw:m5max") applied
// to it through the pure engine: no turn, no Jev, no voice, and the history stays where it is.
// It takes the whole screen above the dock: the figure flies into its first column and the
// options and speedometer move aside (made inert) until it closes.
// "Switch to this build" commits the same actions as a click turn.
const clickActions = (actions) => actions.flatMap((a) => parseAction(state, a));
const compare = later(
  () => import('./compare.js'),
  ({ createCompare }) =>
    createCompare($('compare'), {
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
      // Everything the view covers or fades, the reply line included: nothing behind it takes
      // focus.
      aside: [
        $('rail'),
        document.querySelector('.stage .gauges'),
        $('notes-box'),
        $('pareto'),
        $('pp-offers'),
        $('orb'),
      ],
      dock: document.querySelector('.dock'),
    }),
);
await nextTask();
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
// The chart closes with a pick: keyboard focus goes on to the next question's options.
function focusRailSoon() {
  requestAnimationFrame(() => {
    const live = (sel) =>
      [...$('rail').querySelectorAll(sel)].find((el) => !el.closest('.leaving'));
    (live('.rt[tabindex="0"]') ?? live('.rt') ?? live('.rg .ra'))?.focus();
  });
}
const pareto = later(
  () => import('./pareto.js'),
  ({ createPareto }) =>
    createPareto($('pareto'), {
      onPick: (actions) => {
        const hadFocus = $('pareto').contains(document.activeElement);
        if (actions.length === 1) onClick(actions[0]);
        else commit({ kind: 'click', action: actions.join(' ') }, clickActions(actions), null);
        if (hadFocus && $('pareto').hidden) focusRailSoon();
      },
    }),
);
// The shortlist of an API, a hosted open model or a rented GPU as a chart (pareto.js): cost at
// your use against the task score. Opt-in in advanced mode ("Compare on a chart") like the model
// chart, for this page only; a point chooses its offer with the rail's own click action.
let offerView = 'list';
function setOfferView(mode) {
  offerView = mode === 'chart' ? 'chart' : 'list';
  render();
}
const offerChart = later(
  () => import('./pareto.js'),
  ({ createOfferChart }) =>
    createOfferChart($('pp-offers'), {
      onPick: (action) => {
        const hadFocus = $('pp-offers').contains(document.activeElement);
        onClick(action);
        if (hadFocus && $('pp-offers').hidden) focusRailSoon();
      },
    }),
);
// The view replaces the page: the capacity map and the overview close as it opens. `candidate`:
// a shortlist option's key ("cmpc:<key>"); otherwise click actions that make a variant build.
function openCompare(actions, candidate = null) {
  showMap(false);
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
/** The rail's route panels (turns.js routeOf) with the live prices beside the snapshot's. */
const routeView = (raw) =>
  raw && {
    ...raw,
    shortlist: livePrices.decorate(raw.shortlist),
    more: livePrices.decorate(raw.more),
    notConfirmed: livePrices.decorate(raw.notConfirmed),
    facility: livePrices.facility(raw.facility),
  };
/**
 * What the speedometer shows for a state: the model in view (with several on the machine, as the
 * load model sees it), its figures (providers.js buildFiguresOf, as every screen reads them) and
 * the gauge's label; on a route that sizes no machine, `route`, the option's own speed and cost
 * (route-gauge.js). The what-if preview passes its own state; everything else passes the build.
 * `base` and `current` are the figures' capacityOf() input: the build, and the context and the
 * sessions it is sized for (in a hybrid, its leg's share). The figures are the plan's (`plan`,
 * engine.js planContext): while the version or the engine is open, the one its step suggests, so
 * the gauge never shows a build the plan will not be (D4). `c` is the build as answered.
 */
function gaugeOf(s) {
  const c = context(s);
  const plan = planContext(s);
  const base = capacityBaseOf(plan.values);
  const current = {
    // Unanswered: the context the build is sized for (a phone's own default, else the catalog's).
    contextTokens: Number(
      plan.opts?.contextTokens ?? plan.values.ctx ?? CATALOG.assumptions.defaultContextTokens,
    ),
    concurrency: Number(plan.concurrency ?? plan.values.concurrency ?? 1),
  };
  const mix = base ? mixGauge(plan) : null;
  const label = base
    ? [
        base.count > 1 ? `${base.count}${NB}×${NB}${plan.hw?.short}` : plan.hw?.short,
        plan.engine?.name,
        `${Math.round(current.contextTokens / 1024)}K${NB}×${NB}${current.concurrency}`,
      ]
        .filter(Boolean)
        .join(`${NB}· `)
    : '';
  const result = mix ? mix.result : base ? buildFiguresOf(plan) : null;
  // Routes that size no machine here: the option's own speed and cost (route-gauge.js).
  const route = base ? null : routeGauge(c);
  return { c, plan, base, current, mix, result, label: mix ? mix.label : label, route };
}
// Phones: the sheets (gauges.css) stand where the rail shows its options.
const PHONE = matchMedia('(max-width: 700px)');
function renderGauges(s = preview?.state ?? state) {
  // The model in view: with several on the machine, the one the conversation is about.
  const { c, plan, base, current, mix, result, label, route } = gaugeOf(s);
  speedo.update(result ?? route, {
    label: route ? route.label : label,
    concurrency: route ? route.concurrency : mix ? null : current.concurrency,
    ttft: route ? null : plan.ttft,
    // One build, one speed: the machine's card range while the engine or RAM is open (DEP-5).
    span: base && !mix ? buildSpeedSpanOf(c) : null,
  });
  // The rail's result panel and its "Words used here" line read whether the dial shows: a change
  // fits the rail again, whatever else (a resize) does or does not follow.
  const shown = Boolean(base || route);
  const dialFlip = $('speedo').hidden !== !shown;
  $('speedo').hidden = !shown;
  flag(stageEl, 'spd-on', shown);
  if (dialFlip && shown) syncSpdCard();
  // The map, the physics and the what-if need a build to work on; Run it also needs an engine,
  // the last thing a command is made of. Until then the column shows the speed and the fit.
  $('lab-tools').hidden = !base;
  document.querySelector('#lab-tools .lab-run').hidden = !(base && c.values.engine);
  // A question still open: phones show the speed and the fit on one line (gauges.css).
  $('speedo').dataset.question = String(!vm?.complete);
  // There it also hides the buttons that open and close the capacity map, the formula, the
  // what-if and Run it, and its options stand where their sheet does: they close as it opens, so
  // none covers the question (r10 S-5). Share is a sheet over the figure: it stays.
  if (!vm?.complete && PHONE.matches) {
    if (lab.mode && lab.mode !== 'share') lab.close();
    if (!$('capmap').hidden) {
      showMap(false);
      syncMapToggle();
    }
  }
  // A what-if is on the gauge: say so beside it, never let it pass for the build.
  $('speedo').dataset.preview = String(Boolean(preview));
  $('whatif-badge').hidden = !preview;
  if (!base) {
    showMap(false);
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
  if (dialFlip) rail.fit();
}
// Panels that need room push the figure out of the way (it moves and turns to stay whole): Share,
// a sheet over the figure's top. The other panels take the figure's place (lab.css).
let avoiding = '';
let overviewOpen = false;
function syncAvoid(force = false) {
  // The peak-load card floats over the stage on wide screens; the drawn server stands clear of it.
  const peak = document.querySelector('.bench-peak');
  const floating = peak && peak.offsetParent && getComputedStyle(peak).position === 'absolute';
  const panels = [$('lab')].filter((p) => !p.hidden && p.dataset.mode === 'share');
  if (floating) panels.push(peak);
  const key = panels
    .map((p) => (p === peak ? `${p.id}:${p.offsetWidth}x${p.offsetHeight}@${p.offsetTop}` : p.id))
    .join(' ');
  if (key === avoiding && !force) return;
  avoiding = key;
  requestAnimationFrame(() => bench.avoid(panels.map((p) => p.getBoundingClientRect())));
}
addEventListener('resize', () => avoiding && syncAvoid(true), { passive: true });
// Phones and tablets: the option rail keeps to the room between what stands above it and the
// reply band pinned to the bottom, and pages its options inside it (rail.js); it never scrolls.
// Wide screens size it in CSS.
const band = document.querySelector('.bottom');
/**
 * The rail's room, measured (reads only); the function it returns sets it (writes only), so the
 * rail measures it in the layout it measures its own parts in (rail.js render).
 */
function measureRoom() {
  const rail = $('rail');
  const top = rail.getBoundingClientRect().top + scrollY;
  // What the stage shows under the rail (gauges, notes) shares the room, so the page need not scroll.
  // An empty block there (the phones' gauges while a question is asked) takes none.
  const railBottom = rail.getBoundingClientRect().bottom;
  const below = Math.max(
    0,
    ...[...document.querySelectorAll('.stage > :is(.gauges, #notes-box, #pareto, #pp-offers)')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.height > 0)
      .map((r) => r.bottom + 8 - railBottom),
  );
  // Whole pixels, rounded down: a fraction over would scroll the page by a pixel.
  const room = Math.floor(innerHeight - band.getBoundingClientRect().height - top - 8 - below);
  // The page never scrolls: the rail takes the room there is and shows one page in it. With its
  // room it is sized from outside, so it can contain its own layout (rail.css has-room).
  return () => {
    rail.style.setProperty('--rail-room', `${Math.max(0, room)}px`);
    flag(rail, 'has-room', true);
  };
}
function fitRail() {
  measureRoom()();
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
  showMap($('capmap').hidden);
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
  // The build as every screen shows it (figuresOf); the rows below are the split/link variants.
  const r = g.base ? figuresOf({ ...g.base, ...g.current }) : null;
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
            ? `limited by ${BOUND_LABEL[x.bound] ?? x.bound ?? '?'}${x.terms?.linkSeconds ? `; links ${(x.terms.linkSeconds * 1000).toFixed(2)} ms per token` : ''}`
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
          ? `limited by ${BOUND_LABEL[x.bound] ?? x.bound ?? '?'}${x.terms?.linkSeconds ? `; links ${(x.terms.linkSeconds * 1000).toFixed(2)} ms per token` : ''}`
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
  if (!Object.keys(values).length) return null;
  // Steps as the history counter (‹ n / m ›) counts them: the frames up to the one shown. A build
  // opened from a link, with no step taken here, counts its answers (the counter is hidden then).
  const count = history.frames.length > 1 ? history.at + 1 : Object.keys(values).length;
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
const SHARED_DAMAGED_ERROR = 'That build link is damaged: starting with an empty build.';
const SHARED_LATE_WAIT_MS = 4000;
const SHARED_LATE_ERROR =
  'Some price and benchmark data did not load: missing figures are shown as unknown until it arrives.';
const SHARED_OPEN_REPLY =
  'Opened a shared build. Estimates are marked est.; every price shows its source. Change anything.';
const SHARED_FALLBACK_REPLY =
  'Opened a shared build while some price and benchmark data is still unavailable: missing figures stay unknown. Change anything.';

/**
 * Parses and validates `#b=…` before waiting for late data. Returns null for non-shared visits,
 * `{ damaged: true }` for malformed, unsupported-version, or empty payloads (rejected immediately),
 * or `{ damaged: false, data }` when the hash carries a build payload with at least one known slot.
 */
function parseSharedHash() {
  if (!location.hash.startsWith(`#${SHARE_KEY}=`)) return null;
  const raw = location.hash.slice(SHARE_KEY.length + 2);
  if (!/^[\w-]+$/.test(raw)) return { damaged: true };
  let data;
  try {
    data = JSON.parse(fromB64(raw));
  } catch {
    return { damaged: true };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { damaged: true };
  if (data.v !== undefined && data.v !== 1) return { damaged: true };
  const values = data.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return { damaged: true };
  const keys = Object.keys(values);
  if (!keys.length || !keys.some((k) => SLOT(k.split('@')[0]))) return { damaged: true };
  return { damaged: false, data };
}

/**
 * A build from a shared link: its values through the engine's own checks, as a new turn. The hash
 * and its values are validated first so damaged or unsupported links fail immediately without
 * waiting. For valid links, the wait for late data is bounded (waitForLate): if late data fails or
 * times out, the build still opens with unknown late-data figures and an error notice while
 * background retries continue.
 */
async function openShared() {
  const parsed = parseSharedHash();
  if (!parsed) return false;
  const hadLate = lateIn();
  const preOpen = parsed.damaged ? null : openBuild(state, parsed.data);
  // Only a link whose sole validatable answer is a late-loaded US state code needs late data to
  // tell a valid state from a damaged payload; every other invalid link fails immediately.
  const stateVal = parsed.damaged ? null : parsed.data.values.state;
  const needsLateToValidate =
    !hadLate &&
    !parsed.damaged &&
    !preOpen &&
    typeof stateVal === 'string' &&
    /^[A-Z]{2}$/i.test(stateVal);
  if (parsed.damaged || (!preOpen && !needsLateToValidate)) {
    // `history` in this module is the undo history; the browser's is window.history.
    window.history.replaceState(null, '', location.pathname + location.search);
    showError(SHARED_DAMAGED_ERROR);
    return false;
  }
  renderGauges();
  const lateReady = await waitForLate(SHARED_LATE_WAIT_MS);
  // `history` in this module is the undo history; the browser's is window.history.
  window.history.replaceState(null, '', location.pathname + location.search);
  const next = lateReady && !hadLate ? openBuild(state, parsed.data) : preOpen;
  if (!next) {
    showError(SHARED_DAMAGED_ERROR);
    return false;
  }
  state = next;
  if (!lateReady) {
    sharedFallback = true;
    pendingShared = parsed.data;
    showLateNotice();
  }
  return true;
}
function labView() {
  const s = preview?.state ?? state;
  const g = gaugeOf(s);
  // The figures every screen shows (figuresOf): with several models on the machine, this one alone
  // on it at the build's context and sessions.
  const alone = g.base ? (g.mix ? figuresOf({ ...g.base, ...g.current }) : g.result) : null;
  // A rented GPU has no build of its own: Run it starts the chosen rental's sized file.
  const run = alone ? null : (g.c.candidate?.run ?? null);
  return {
    label: g.mix
      ? `${g.c.model?.name ?? 'This model'} alone on the machine`
      : (run?.label ?? g.label),
    r: alone ?? run,
    values: run ? {} : g.c.values,
    whatif: {
      controls: whatifControls(),
      moved: Boolean(preview),
      effect: effectText(),
      multi: multiOf(g),
    },
    share: shareView(),
  };
}
const lab = later(
  () => import('./lab.js'),
  ({ createLab }) =>
    createLab($('lab'), {
      onPreview: previewMove,
      onApply: () => endPreview(true),
      onReset: () => endPreview(false),
      onJson: downloadJson,
      onClose: () => {
        endPreview(false);
        syncLabTools();
        syncAvoid();
      },
    }),
);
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
  showMap(false);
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
  if (!e.target.closest('a, button') && e.target.closest('.spd[data-kind="build"]'))
    openLab('physics');
});
// The dock's More menu opens Share (and any other lab panel) by event.
addEventListener('vb:lab', (e) => openLab(e.detail.mode));
// Back to simple mode: the capacity map and the advanced-only panels close.
addEventListener('vb:mode', (e) => {
  if (e.detail.mode === 'advanced') return;
  if (lab.mode === 'physics' || lab.mode === 'whatif') lab.close();
  if (!$('capmap').hidden) {
    showMap(false);
    syncMapToggle();
    syncAvoid();
  }
});

// Peak load on the bench: teams and several users, at the stated peak and with one node down.
const peakEl = Object.assign(document.createElement('aside'), { className: 'bench-peak' });
peakEl.setAttribute('aria-label', 'Peak load');
peakEl.hidden = true;
$('bench').append(peakEl);
function renderPeak(c) {
  // The one-node-down row: the same build with one machine fewer.
  const p = peakView(c, () =>
    buildContext(
      applyTurn(state, parseAction(state, `set:count:${Number(c.values.count) - 1}`)).state,
    ),
  );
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
  onChoice: (action) => onClick(action),
});

// The opening cloud (cloud.js): behind the first question, in the band's mode. The first answer
// that puts a part on the bench condenses it into the figure; starting over brings it back. Made
// with the figure once the first question is drawn; the page's served poster stands in until then.
const cloud = later(
  () => Promise.all([import('./cloud.js'), import('./cloud-census.js')]),
  ([{ createCloud }, { cloudCaption, cloudCensus, cloudFocus, cloudWords, fitCloud }]) => {
    fitWords = (values) => cloudCaption(values).head;
    fitDots = fitCloud;
    return createCloud($('cloud'), {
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
        [$('rail'), $('pareto'), $('pp-offers'), document.querySelector('.bottom')]
          .filter((el) => !el.hidden)
          .map((el) => el.getBoundingClientRect()),
      // Nothing could draw it after all: the empty bench is the opening, as before.
      onFail: () => {
        document.querySelector('.stage').classList.remove('cloud-open');
        fitRail();
      },
      // Its points are the catalog's entries; what no longer fits the answers (or the option
      // pointed at) dims.
      census: cloudCensus,
      focus: (action) => cloudFocus(state.values, action),
      describe: () => cloudWords(state.values),
      caption: (action, label) => cloudCaption(state.values, action, label),
    });
  },
  { first: true },
);
function syncCloud() {
  const stage = document.querySelector('.stage');
  // The opening gives the question less room (cloud.css: the caption's): the rail measures again.
  const setOpen = (on) => {
    if (stage.classList.contains('cloud-open') === on) return;
    stage.classList.toggle('cloud-open', on);
    fitRail();
  };
  // open() is false when nothing can draw the cloud (and onFail says so if that comes later).
  if (bench.bare()) setOpen(cloud.open() !== false);
  else if (stage.classList.contains('cloud-open')) {
    // The drawing comes with the answer that put its first part there: it fades in at once,
    // under the points as they gather and flow onto its outline.
    setOpen(false);
    cloud.condense(() => bench.outline());
  }
  cloud.relayout();
  cloud.refocus();
  syncFitCount();
}
// What the cloud counted stays beside the figure once it has condensed into it: how many of its
// options still fit the answers, in the caption's own words (cloud-census.js), on the figure's
// corner line (cloud.css .fit-count), with the cloud in small after them, thinning as the answers
// narrow (r10 N-1). Counted with the cloud's census, once that is in.
const fitCount = document.createElement('p');
fitCount.className = 'fit-count';
fitCount.hidden = true;
$('rail').before(fitCount);
let fitWords = null;
let fitDots = null;
function syncFitCount() {
  fitCount.hidden = !fitWords || bench.bare();
  flag(stageEl, 'fit-on', !fitCount.hidden);
  if (fitCount.hidden) return;
  const words = fitWords(state.values);
  if (fitCount.dataset.words === words) return;
  fitCount.dataset.words = words;
  fitCount.textContent = words;
  // The dots in a background task of their own, after the words (none for words gone since).
  const { values } = state;
  postTask(() => {
    if (fitCount.dataset.words === words)
      fitCount.insertAdjacentHTML('beforeend', ` ${fitDots(values)}`);
  }, 'background');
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
  syncBand();
}
// The band's swells: while the microphone listens or a voice speaks, and from the first reply
// heard on unless the voice is muted or has failed since. Before any voice, or with none to be had,
// the band is a thin line (orb.js setVoice).
let voiceHeard = false;
function syncBand() {
  orb.setVoice(mode.mic || mode.voice === 'speaking' || (voiceHeard && !state.muted));
}
syncBand();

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
  flushClick();
  flushTurn();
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
const needsNow = () =>
  needsPick.filter((s) => state.values[s] == null && screenNow.relevant.includes(s));
/**
 * A short utterance read on this page (nav-words.js readLocally): the mode and a page of options,
 * Undo / Redo / Start over as their buttons do, or a step, a term or an option on screen as its tap
 * would (the turn is recorded as typed or spoken, read here). False when it has nothing to act on
 * (Jev reads it then).
 */
function runLocal(local, input) {
  const ran = runLocalNow(local, { ...input, local: local.type });
  if (ran) {
    const keepLate = lateNotice && !lateIn();
    showError('');
    if (keepLate) showLateNotice();
  }
  return ran;
}
function runLocalNow(local, input) {
  // "Tell me more", "what was the tip", "say that again": said from the last reply, on this page.
  if (local.type === 'speech') {
    sayMore(local.say);
    return true;
  }
  // "How do I start it?": Run it, once the build can give the steps; else what comes first.
  if (local.type === 'run') {
    const run = document.querySelector('#lab-tools .lab-run');
    if (run && !run.hidden) {
      if (lab.mode !== 'launch') openLab('launch');
    } else reply(phrases.say('local.run_later'));
    return true;
  }
  if (local.type === 'mode') return setMode(local.mode);
  if (local.type === 'page') return rail.page(local.delta);
  if (local.type === 'undo') {
    if (!undo()) showReply(phrases.say('local.nothing_to_undo'));
    return true;
  }
  if (local.type === 'redo') {
    if (!redo()) showReply(phrases.say('local.nothing_to_redo'));
    return true;
  }
  // "No" to what the last reply offered: nothing changes; the question in front is asked again.
  if (local.type === 'decline') {
    const now = vm.displayed[0];
    const asked = now ? questionOf(state, now, { turn: turnNo }).text : '';
    reply(`${phrases.say('local.declined')} ${asked}`.trim());
    return true;
  }
  if (local.type === 'reset') return startOver(input);
  // A comparison opens beside the build as its tap does; nothing is committed.
  if (/^(compare|cmpc):/.test(local.action ?? '')) return onClick(local.action) ?? true;
  // "Go on" turns the voice on again; while it talks, the words are Jev's to read.
  if (local.type === 'voice' && !state.muted) return false;
  const actions = localActions(local, state, vm);
  if (!actions) return false;
  commit(input, actions, null);
  return true;
}
/**
 * Jev could not read `text` (unreachable, or not set up): apply what is read here (the names a
 * sentence holds: "rent a GPU for Gemma 4 31B" takes the rented GPU and the model, "Qwen on my
 * gaming PC" the Qwen models), else say plainly what works without it, once, never as the
 * visitor's fault: in the band, with the options on screen nearest to the words one tap away
 * (r10 S-4), and in the voice. What was taken in part is said by its reply; the rest is a muted
 * status line.
 */
function readWithoutJev(text, input, error) {
  const part = readInPart(text, state, vm);
  if (part) {
    commit({ ...input, local: 'partial' }, part.actions, null);
    return showTrouble('understand_partial', error, {
      label: phrases.list(part.labels),
      rest: part.rest,
    });
  }
  const choices = screenChoices(state, vm);
  const m = matchChoice(text, choices);
  const near = m?.ambiguous
    ? choices.filter((c) => m.ambiguous.includes(c.label)).slice(0, 4)
    : nearestChoices(text, choices);
  const [kind, words] = m?.ambiguous
    ? ['understand_ambiguous', { text, labels: m.ambiguous.slice(0, 4) }]
    : [near.length ? 'understand_near' : 'understand', {}];
  const line = showTrouble(kind, error, words, true);
  showReply(
    line,
    line,
    near.map(({ action, label }) => ({ action, label })),
  );
  speak(line);
}

/**
 * What the rail draws for a state besides its view model: the routes, and which of the model
 * question and the shortlist show as a chart in the stage instead of a list. `sc`: the state's
 * screen (turns.js screenOf).
 */
function railCharts(st, v, sc) {
  const mode = modeOf(st);
  // The model question as a chart in the stage (pareto.js) while it is the question on screen,
  // unless the list view is chosen; the rail then keeps only the question and the switch.
  // The chart is an advanced view: simple mode keeps the list.
  const picker =
    PICKER_SLOTS.has(v.displayed[0]) && !st.inspect
      ? mode === 'advanced'
        ? pickerView
        : 'list'
      : null;
  const routes = routeView(sc.routes);
  // The shortlist drawn as a chart (pareto.js) while its question is on screen, in advanced mode
  // once "Compare on a chart" is chosen; the rail then keeps the question and the switch.
  const offers =
    mode === 'advanced' &&
    !st.inspect &&
    v.displayed[0] != null &&
    v.displayed[0] === sc.chosenSlot &&
    offerChartable(routes)
      ? offerView
      : null;
  return { picker, routes, offers };
}
function render() {
  // Its copy being laid out out of sight (warm) is for the screen being replaced.
  dropWarm();
  uiMode = modeOf(state);
  // A click's turn worked out ahead (the engine worker) comes with its view model and the rest of
  // its screen; anything else is worked out here.
  const ready = view?.state === state ? view : null;
  view = null;
  vm = ready?.vm ?? viewModel(state);
  // Worked out here, the rows' own fields and popovers wait until the rail asks for them.
  screenNow = ready?.screen ?? screenOf(state, vm, { rows: false });
  const { picker, routes, offers } = railCharts(state, vm, screenNow);
  syncAdvanced();
  // A question or a shortlist on screen: phones shrink the figure to a strip so the options get
  // the room. Set before the rail draws, so it fits the room it will have.
  flag(
    stageEl,
    'is-asking',
    vm.displayed.length > 0 || Boolean(state.explain) || Boolean(routes?.shortlist?.length),
  );
  // A chart in front: on phones the page is the screen's height (pareto.css).
  const chart = picker === 'chart' || offers === 'chart';
  flag(stageEl, 'has-pareto', chart);
  flag(stageEl.parentElement, 'has-pareto', chart);
  // The figure's motion (bench.js) skips the frame that brings this screen: the question first.
  bench.holdMotion();
  rail.update({
    ...vm,
    note,
    routes,
    picker,
    offerChart: offers,
    needsPick: needsNow(),
    kept: screenNow.kept,
    // The question to come back to while an earlier step is reopened (the step bar's "Up next").
    openStep: screenNow.openStep,
  });
  pareto.update({ c: picker === 'chart' ? context(state) : null, show: picker === 'chart' });
  offerChart.update({ routes, model: screenNow.model, show: offers === 'chart' });
  if (overviewOpen && partsOf) rail.showOverview(partsOf(buildContext(state)));
  // The figure, the gauges, the comparison, the peak card and the next clicks worked out ahead
  // follow once the rail's frame is on screen, after what that frame brings, so the next question
  // shows first; several renders before then draw them once.
  sideFrame ??= requestAnimationFrame(() => postTask(renderSide, 'background'));
  $('notes').replaceChildren(
    ...(state.notes ?? []).map((n) =>
      Object.assign(document.createElement('li'), { textContent: n }),
    ),
  );
  $('notes-box').hidden = !state.notes?.length;
}
function renderSide() {
  sideFrame = null;
  flushTurn();
  drawReply();
  speculate();
  if (modePending) {
    modePending = false;
    syncMode();
  }
  // The figure (drawn in slices, bench.js) and the readouts, each in a background task of its
  // own: a click waits for one at most. What reads the figure follows once it is in.
  const from = arrivals;
  arrivals = null;
  READOUTS[0] = () => bench.update(buildContext(state), { from, done: figureDrawn });
  readoutsAt = 0;
  readoutsTask ??= postTask(stepReadouts, 'background');
}
function figureDrawn() {
  // Phones: what only the figure's bays offered goes to the rail (bench.actions).
  rail.figureActions(bench.actions());
  syncCloud();
}
const READOUTS = [
  null, // the figure (renderSide)
  () => renderGauges(),
  () => compare.update(state.compare),
  () => renderPeak(buildContext(state)),
  () => syncSayExample(),
  () => workAhead(),
];
// One short thing to say on the step in front, that this page reads itself (nav-words.js): the
// typing field's placeholder, so every step invites speech without a line of its own. It shows
// whole: an example too wide for the field (a phone's) gives way to a shorter one.
let sayFor = null;
// The field's room (its content box, from a ResizeObserver: no layout read of its own) and its
// placeholder's font, read once per size; the words are measured on a canvas.
const sayField = { width: 0, font: '', ctx: null };
function sayFits(text) {
  if (!(sayField.width > 0)) return true;
  const input = $('type-input');
  sayField.font ||= getComputedStyle(input, '::placeholder').font || getComputedStyle(input).font;
  sayField.ctx ??= document.createElement('canvas').getContext('2d');
  sayField.ctx.font = sayField.font;
  const words = phrases.say('ui.say.example', { text });
  return sayField.ctx.measureText(words).width <= sayField.width;
}
new ResizeObserver(([e]) => {
  // The text's room: the field's inner width less its padding (an input's contentRect does not
  // give it); read here, where the layout is fresh.
  const s = getComputedStyle(e.target);
  const width = e.target.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
  if (Math.abs(width - sayField.width) < 1) return;
  sayField.width = width;
  sayField.font = '';
  // Until the first turn's readouts the page is still starting: the served placeholder stands
  // (index.html, short enough for a phone's field).
  if (sayFor === null) return;
  sayFor = null;
  syncSayExample();
}).observe($('type-input'));
function syncSayExample() {
  if (sayFor === vm) return;
  sayFor = vm;
  const say = sayExample(state, vm, {
    skip: [...DEFAULTED.keys()],
    fits: sayFits,
    shown: rail.shownActions(),
  });
  const input = $('type-input');
  input.placeholder = phrases.say(say ? 'ui.say.example' : 'ui.say.any', { text: say?.text });
  // The option it names (ui-walk placeholder: an option on screen).
  input.dataset.sayAction = say?.action ?? '';
}
// The options on screen changed with no turn (a price band, a kind tab, a page turned): the
// example follows, once this screen's has been worked out (stepReadouts).
function sayShown() {
  if (sayFor !== vm) return;
  sayFor = null;
  syncSayExample();
}
function stepReadouts() {
  readoutsTask = null;
  // The readouts after the figure read the late data (the say example's routes and their price
  // history, the comparison's scores, the setups search): they wait for it (onLateLoaded).
  if (readoutsAt > 1 && !lateIn()) return;
  READOUTS[readoutsAt++]();
  if (readoutsAt < READOUTS.length) readoutsTask = postTask(stepReadouts, 'background');
}
function resumeReadouts() {
  if (readoutsAt < READOUTS.length) readoutsTask ??= postTask(stepReadouts, 'background');
}

// Work a later question needs, done while the page is idle a step at a time: the setups search
// behind the shortlist (providers.js solveAhead), so the click that opens it does not wait.
let ahead = null;
let aheadTask = null;
const whenIdle = (fn) =>
  globalThis.requestIdleCallback ? requestIdleCallback(fn) : setTimeout(() => fn(null), 50);
function workAhead() {
  ahead = solveAhead(context(state));
  if (ahead) aheadTask ??= whenIdle(stepAhead);
}
function stepAhead(deadline) {
  aheadTask = null;
  do {
    if (!ahead?.()) ahead = null;
  } while (ahead && deadline && deadline.timeRemaining() > 8);
  if (ahead) aheadTask = whenIdle(stepAhead);
}

// ---------- speculation: the turn of each option on screen, worked out ahead ----------
// Once the question is drawn, the turn a click on each option would make is worked out ahead by
// the engine worker (engine.worker.js, turns.js speculation: the engine's turn, the defaults it
// opens, the machine ratings, the view model, the rest of the screen and the reply), off this
// thread; the option under the pointer or in focus goes first. A click on a worked-out option
// only commits and draws it; a click on one still being worked out waits for it, the screen as it
// is (busy only past BUSY_MS), and the worker takes it next. The words are those of the turn it
// would be, so speculating never changes what is said; a result stands only for the state, turn
// and mode it came from. Without the worker (none, not loaded yet, or failed) a click works its
// turn out here, as the same code.
const SPEC_MAX = 8; // options worked out per screen, in screen order
const BUSY_MS = 100;
let spec = null; // { id, state, turn, mode, queue: [action], done: Map(action → result | null) }
let specId = 0;
let view = null; // { state, vm, screen? }: a view model worked out ahead, for the render that commits it
const OPTION_TILE = '.rt[data-action^="set:"]';
// The routes' own buttons ("Use it in an app" …) after the options: a tap on one is a turn too.
const ROUTE_BUTTON = '.ra-route[data-action^="set:"]';
const ROUTES_MAX = 4;
const SPECULATED = `${OPTION_TILE}, ${ROUTE_BUTTON}`;
const onScreen = (el) => !el.disabled && !el.closest('[hidden], .leaving');

let engineReady = false;
/** The worker's messages, once the code below that reads them is in (engineOpen). */
function onEngine(data) {
  if (data.type === 'ready') {
    engineReady = true;
    if (spec) postScreen();
  } else if (data.type === 'done') onSpeculated(data);
  else if (data.type === 'error') stopEngine();
}
/** The worker failed: every click works its turn out here from now on. */
function stopEngine() {
  engineWorker?.terminate();
  engineWorker = null;
  engineReady = false;
  flushClick();
}
function postScreen() {
  if (!engineReady || !spec.queue.length) return;
  const { id, state: s, turn, mode, queue } = spec;
  engineWorker.postMessage({ type: 'screen', id, state: s, turn, mode, queue });
}

/** The screen on view's options, sent to the worker (again only when they change). */
function speculate() {
  const turn = turnNo + 1;
  const queue = [];
  const add = (selector, max) => {
    let n = 0;
    for (const el of $('rail').querySelectorAll(selector)) {
      if (n >= max) break;
      const action = el.dataset.action;
      if (!onScreen(el) || queue.includes(action)) continue;
      queue.push(action);
      n += 1;
    }
  };
  add(OPTION_TILE, SPEC_MAX);
  add(ROUTE_BUTTON, ROUTES_MAX);
  const same = spec?.state === state && spec.turn === turn && spec.mode === uiMode;
  if (same && queue.join('\n') === spec.queue.join('\n')) return;
  if (same) spec.queue = queue;
  else spec = { id: ++specId, state, turn, mode: uiMode, queue, done: new Map() };
  postScreen();
}
/** The option under the pointer or in focus is worked out next. */
function speculateFirst(e) {
  const action = e.target.closest?.(SPECULATED)?.dataset.action;
  if (!spec || !action || spec.done.has(action) || spec.queue[0] === action) return;
  spec.queue = [action, ...spec.queue.filter((a) => a !== action)];
  if (engineReady) engineWorker.postMessage({ type: 'first', id: spec.id, action });
}
$('rail').addEventListener('pointerover', speculateFirst, { passive: true });
$('rail').addEventListener('pointerdown', speculateFirst, { passive: true });
$('rail').addEventListener('focusin', speculateFirst);

/**
 * A worked-out turn as the worker sent it ({ head, more }: JSON text, engine.worker.js), parsed
 * when first read and kept: `whole` adds its screen's long list of offers (`routes.more`), which
 * only the turn a click commits needs (a copy laid out ahead does without).
 */
function readAhead(ahead, whole = true) {
  if (!ahead) return null;
  ahead.value ??= JSON.parse(ahead.head);
  if (whole && ahead.more != null) {
    ahead.value.screen.routes.more = JSON.parse(ahead.more);
    ahead.more = null;
  }
  return ahead.value;
}
function onSpeculated({ id, action, result, more }) {
  const s = spec;
  if (!s || s.id !== id) return;
  const ahead = result == null ? null : { head: result, more, value: null };
  s.done.set(action, ahead);
  if (clickWait?.input.action === action) settleClick();
  else if (ahead && s.state === state) warmAhead(s, ahead);
}

/**
 * A click's worked-out turn, if it was speculated for the state, turn and mode now and makes the
 * same actions.
 */
function speculated(input, actions) {
  const s = spec;
  if (input.kind !== 'click' || !s) return null;
  if (s.state !== state || s.turn !== turnNo + 1 || s.mode !== uiMode) return null;
  const ahead = readAhead(s.done.get(input.action));
  return ahead && JSON.stringify(ahead.actions) === JSON.stringify(actions) ? ahead : null;
}

// A click whose turn the worker is still working out: { input, busy: timer }.
let clickWait = null;
/**
 * A click's turn from the worker for this screen: its result, null when the click works it out
 * here (no worker, another screen, or no turn to commit), undefined while it waits for the worker
 * (it commits when the turn is in, settleClick).
 */
function clickAhead(input) {
  const s = spec;
  if (!s || s.state !== state || s.turn !== turnNo + 1 || s.mode !== uiMode) return null;
  if (s.done.has(input.action)) return readAhead(s.done.get(input.action));
  if (!engineReady) return null;
  clickWait = {
    input,
    busy: setTimeout(() => $('rail').setAttribute('aria-busy', 'true'), BUSY_MS),
  };
  // Next in the worker (with the screen, should it have none yet).
  s.queue = [input.action, ...s.queue.filter((a) => a !== input.action)];
  postScreen();
  return undefined;
}
/** The waiting click commits: with its worked-out turn when it is in, else worked out here. */
function settleClick() {
  const w = clickWait;
  if (!w) return;
  clickWait = null;
  clearTimeout(w.busy);
  $('rail').removeAttribute('aria-busy');
  const ahead = spec?.state === state ? readAhead(spec.done.get(w.input.action)) : null;
  commit(w.input, ahead?.actions ?? parseAction(state, w.input.action), null, state, ahead);
}
/** Anything else that changes the conversation commits a waiting click first, as it was made. */
function flushClick() {
  if (clickWait) settleClick();
}

// ---------- warming: the screens clicks would bring, laid out out of sight ahead of them ----------
// The first layout of text the browser has not laid out yet is most of a click that brings a new
// kind of screen (the plan, after the last pick; a route's first question). Each option worked
// out for the screen on view has its screen drawn out of sight, in slices (rail.js warm), and
// dropped: its click then lays out text the browser has shaped already. A screen asking a
// question none queued before asks goes first (the eight model families bring one kind of list,
// the route buttons a question each), the rest after them, in the order they come in; the first
// one whole, the others their fonts only. Once the page has been touched, the first one's slices
// run as soon as it is in, ahead of the figure and readouts (user-visible); the others, and all
// of them until then, only while the page is idle, so the load is left as it is. A new screen
// drops them (render).
const SLICE_MS = 8;
const whenTouched = (fn) =>
  globalThis.scheduler?.postTask
    ? scheduler.postTask(() => fn(null), { priority: 'user-visible' })
    : setTimeout(() => fn(null));
let touched = false;
for (const type of ['pointerdown', 'keydown'])
  addEventListener(type, () => (touched = true), { capture: true, once: true, passive: true });
// { spec, asks: questions queued, queue: [ahead] (a question new to it), later: [ahead],
//   ahead: the one being laid out, run: rail.warm's, warmed: how many }
let warming = null;
// The slice due next, by number: a slice called off before it runs (a press, a new screen) does
// nothing when its callback comes. 0: none due.
let warmTask = 0;
let warmDue = 0;
// A press holds the slices until it is let go: the click it may bring runs with no slice of a
// copy in its way (the screen it brings drops the copy, render).
let warmHeld = false;
const warmSlice = (fn) => (touched && !warming?.warmed ? whenTouched(fn) : whenIdle(fn));
// A slice's budget where no idle deadline gives one.
const WARM_BUDGET = { timeRemaining: () => SLICE_MS };
/** The next slice; the first of a run never ahead of the frame a click brings. */
function warmNext(first = true) {
  if (warmTask || warmHeld) return;
  const task = (warmTask = ++warmDue);
  const slice = () => warmSlice((deadline) => warmTask === task && stepWarm(deadline));
  if (first) requestAnimationFrame(() => setTimeout(() => warmTask === task && slice()));
  else slice();
}
addEventListener(
  'pointerdown',
  () => {
    warmHeld = true;
    warmTask = 0;
  },
  { capture: true, passive: true },
);
for (const type of ['pointerup', 'pointercancel'])
  addEventListener(
    type,
    () => {
      warmHeld = false;
      if (warming) warmNext();
    },
    { capture: true, passive: true },
  );
function warmAhead(s, ahead) {
  if (warming?.spec !== s) {
    dropWarm();
    warming = { spec: s, asks: new Set(), queue: [], later: [], ahead: null, run: null, warmed: 0 };
  }
  const { vm: v } = readAhead(ahead, false);
  const asks = v.displayed[0] ?? v.sections[0]?.key ?? '';
  (warming.asks.has(asks) ? warming.later : warming.queue).push(ahead);
  warming.asks.add(asks);
  warmNext();
}
function stepWarm(deadline) {
  warmTask = 0;
  const w = warming;
  if (!w || w.spec !== spec) return;
  w.ahead ??= w.queue.shift() ?? w.later.shift() ?? null;
  if (!w.ahead) return;
  const ahead = readAhead(w.ahead, false);
  // The copy's rows read their own fields and popovers, not those of the screen on view.
  screenFor = ahead.screen;
  let more;
  try {
    if (!w.run) {
      const st = ahead.turn.state;
      const v = ahead.vm;
      const { picker, routes, offers } = railCharts(st, v, ahead.screen);
      w.run = rail.warm(
        { ...v, note: null, picker, routes, offerChart: offers },
        { fontsOnly: w.warmed > 0 },
      );
    }
    more = w.run.step(deadline ?? WARM_BUDGET);
  } finally {
    screenFor = null;
  }
  if (!more) {
    w.ahead = w.run = null;
    w.warmed += 1;
  }
  if (w.ahead || w.queue.length || w.later.length) warmNext(false);
}
function dropWarm() {
  warming?.run?.drop();
  warming = null;
  warmTask = 0;
}
// From here on the engine worker's messages are read as they come; those that came while this
// module was still being run, in order, now.
engineOpen = true;
for (const data of engineInbox.splice(0)) onEngine(data);

// The dock's trouble line: one message per service, so a later voice failure does not hide what
// was understood without Jev. A new answer (tap, typed, or read here) clears them all.
const troubles = new Map();
function showError(message) {
  lateNotice = false;
  troubles.clear();
  if (message) troubles.set('', message);
  $('error').textContent = message;
  // The one-time voice notice goes with the next answer; the More menu keeps saying it. So does
  // the reader's status line.
  if (!message) $('voice-note').textContent = $('reader-note').textContent = '';
}
/**
 * A service that failed (voice, understanding, the microphone, the dictionary): the dock says it
 * in plain words with what still works (phrasebook `trouble.*`); the raw detail is for the
 * Diagnostics drawer only. The reader being down (`understand*`) is no error of the visitor's: a
 * muted status line (#reader-note), one at a time, not the alert; or nothing there when the band
 * says it (`inBand`). Returns the line.
 */
function showTrouble(kind, error, words = {}, inBand = false) {
  const line = phrases.say(`trouble.${kind}`, words);
  if (kind.startsWith('understand')) $('reader-note').textContent = inBand ? '' : line;
  else {
    troubles.delete('');
    troubles.set(kind.split('_')[0], line);
    $('error').textContent = [...troubles.values()].join(' ');
  }
  $('trouble-detail').textContent = phrases.say('trouble.detail', {
    kind,
    detail: String(error?.message ?? error ?? ''),
  });
  return line;
}

function showHeard(message) {
  $('heard').textContent = message;
}

// ---------- voice ----------
// The voice could not be reached (no key, the service down): said once, as a plain status line,
// and the More menu's Voice row says "Voice unavailable" (pressing it tries again). Replies stay
// on screen and the voice is not asked again until then.
let voiceDown = false;
function voiceUnavailable(error) {
  voiceHeard = false;
  syncBand();
  $('trouble-detail').textContent = phrases.say('trouble.detail', {
    kind: 'voice',
    detail: String(error?.message ?? error ?? ''),
  });
  if (voiceDown) return;
  voiceDown = true;
  $('voice-note').textContent = phrases.say('trouble.voice');
  syncVoiceButton();
}
const voice = createVoice({
  onError: voiceUnavailable,
  onState: (s) => {
    $('voice-status').textContent = {
      idle: '',
      thinking: 'Voice: preparing…',
      speaking: 'Voice: speaking',
    }[s];
    mode.voice = s;
    if (s === 'speaking') voiceHeard = true;
    // A turn's voice starts preparing while its rail waits for the frame: the band shows it with
    // the reply's words (renderSide), so the band and the rail's room under it change once, after
    // the next question is on screen.
    if (sideFrame != null) modePending = true;
    else syncMode();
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
  const word = [...button.childNodes].find((n) => n.nodeType === 3 && n.data.trim());
  if (word) word.data = voiceDown ? 'Voice unavailable' : 'Voice';
  if (voiceDown) button.removeAttribute('aria-pressed');
  else button.setAttribute('aria-pressed', String(!state.muted));
  button.dataset.state = voiceDown ? 'down' : '';
  button.dataset.tip = voiceDown ? 'Voice unavailable' : state.muted ? 'Voice off' : 'Voice on';
  setIcon(button, voiceDown || state.muted ? 'voice-off' : 'voice-on');
  syncBand();
}

// The voice band's words follow the rail's frame, as the side views do, so the next question
// shows first; the latest words win. renderSide draws them first when it runs.
let pendingReply = null;
let shownLead = ''; // what the band shows of shownText before "Read more"
function drawReply() {
  if (pendingReply == null) return;
  const { text, lead, choices } = pendingReply;
  pendingReply = null;
  orb.setReply(text, lead, choices);
}
/**
 * `text` in the voice band: `lead` (what the voice says of it) before "Read more", if given, and
 * `choices` ({ action, label }) to tap under it until the next reply.
 */
function showReply(text, lead = '', choices = []) {
  pendingReply = { text: text ?? '', lead, choices };
  shownText = text ?? '';
  shownLead = lead;
  requestAnimationFrame(() => setTimeout(drawReply));
}
/** What the voice says of a reply's `words` (speech.js voiceOf), cues already said left out. */
function lineOf(words) {
  return spokenLine(words, cued);
}

/**
 * A reply: `text` on screen, and what the voice says of it (speech.js): from `words` (narrate's
 * voice) or worked out from the text, or `said` word for word ("go on"). The band shows the
 * spoken words, "Read more" the whole text, with the voice on or off, and `choices` to tap. Returns
 * the line it says (`null` when there is nothing to say), which the recording keeps as `spoken`.
 */
function reply(text, { quietTurn = false, words = null, said = null, choices = [] } = {}) {
  if (!text) {
    showReply(text);
    syncVoiceButton();
    return null;
  }
  lastVoice = words ?? voiceOfText(text);
  moreChunks = null;
  tipChunks = null;
  const line = said ?? lineOf(lastVoice);
  if (!said && lastVoice.cue && !cued.includes(lastVoice.cue)) cued.push(lastVoice.cue);
  showReply(text, line, choices);
  syncVoiceButton();
  afterFrame(() => speak(line, { quietTurn }));
  return config.tts && !tourQuiet && !voiceDown && !state.muted ? line : null;
}
/** Says `line`, or keeps it for "go on" while the assistant is told to be quiet. */
function speak(line, { quietTurn = false } = {}) {
  if (!line) return;
  lastSaid = line;
  lastCue = cueIn(line);
  if (!config.tts || tourQuiet || voiceDown) return;
  if (state.muted) {
    if (!quietTurn) unheard = line; // "Okay, I'll be quiet" itself is not worth saying later
    return;
  }
  spoken = voice.say(phrases.speakable(line)).catch((error) => {
    voiceUnavailable(error);
    return null;
  });
}
/**
 * "Tell me more" / "what was the tip" / "say that again" (nav-words.js): the next piece of the
 * last reply's rest or its tips, "That's all." after the last, or the last words again; the band
 * shows the words said.
 */
function sayMore(kind) {
  let line = lastSaid;
  if (kind !== 'again') {
    if (kind === 'tip') tipChunks ??= chunksOf(lastVoice?.tips ?? []);
    else moreChunks ??= chunksOf(lastVoice?.more ?? []);
    const none = kind === 'tip' && !lastVoice?.tips.length;
    line =
      (kind === 'tip' ? tipChunks : moreChunks).shift() ??
      phrases.say(none ? 'voice.more.no_tip' : 'voice.more.end');
  }
  if (!line) return;
  showReply(shownText, line);
  speak(line);
}

// ---------- the late data ----------
// The data the first question does without (late-data.js, bundle.mjs LATE_DATA) is fetched once
// that question is usable (end of this module) and handed to the engine worker. Until it is in, a
// turn waits for it (commit), as do the readouts that read it (stepReadouts). Once it is in, the
// caches made without it are emptied (the modules' onLateData) and the screen on view is drawn
// again from it (its steps' ⓘ concepts, its options' own fields).
const afterLate = new Set();
let lateLoop = null;
let lateFailed = false;
let sharedFallback = false;
let lateNotice = false;
let pendingShared = null;
let resolveFirstLate = null;
const firstLate = new Promise((r) => {
  resolveFirstLate = r;
});
// After startup finishes, turns run once late data is in, or in fallback after a late-data fetch
// actually failed or a shared link already fell back past its bounded wait. A slow non-shared
// visit whose late-data fetch is still in flight keeps waiting so it never resolves against
// incomplete data.
const canRunTurns = () => started && (lateIn() || lateFailed || sharedFallback);
function showLateNotice() {
  showError(SHARED_LATE_ERROR);
  lateNotice = true;
}
function syncLateNotice() {
  if (lateIn() || !Object.keys(state.values).length) {
    if (lateNotice) showError('');
  } else if (lateFailed || sharedFallback) showLateNotice();
}
// Words typed or said before the page can read them (its settings and the late data are still
// coming in, S-1): held, with "One moment…" on the band, and read in order once it can.
const held = { inputs: [], reply: null };
function holdInput(raw, kind) {
  held.inputs.push([raw, kind]);
  held.reply ??= shownText;
  orb.setTranscript(raw, '');
  showReply(phrases.say('local.wait'));
}
function readHeld() {
  if (!canRunTurns() || !held.inputs.length) return;
  showReply(held.reply ?? '');
  held.reply = null;
  for (const [raw, kind] of held.inputs.splice(0)) onFinal(raw, kind);
}
/** The turns, then the words, that waited for startup or the late data. */
function runWaiting() {
  if (!canRunTurns()) return;
  const waiting = [...afterLate];
  afterLate.clear();
  for (const fn of waiting) fn();
  readHeld();
}
function reconcileLate() {
  if (!started || !lateIn()) return;
  if (pendingShared && history.frames.length === 1 && history.at === 0 && turnNo === 0) {
    const refreshed = openBuild(initialState(), pendingShared);
    pendingShared = null;
    if (refreshed) {
      state = {
        ...refreshed,
        profile: state.profile,
        muted: state.muted,
        detailOverride: state.detailOverride,
      };
      history.frames[0] = { ...history.frames[0], state, reply: 'Opened a shared build.' };
      showReply(SHARED_OPEN_REPLY);
    }
  }
  syncLateNotice();
  render();
  resumeReadouts();
  runWaiting();
}
function onLateLoaded(text) {
  lateFailed = false;
  sharedFallback = false;
  resolveFirstLate?.();
  engineWorker?.postMessage({ type: 'late', text });
  optionCache = { state: null, lists: new Map() };
  // Before the first screen (openShared): nothing to draw again, and no build to answer yet.
  if (!started) return;
  reconcileLate();
}
function loadLate() {
  if (lateIn()) return Promise.resolve();
  return (lateLoop ??= (function retry() {
    if (lateIn()) return Promise.resolve();
    return globalThis.__vbLate.load().then(onLateLoaded, () => {
      lateFailed = true;
      resolveFirstLate?.();
      if (started) runWaiting();
      return new Promise((r) => setTimeout(r, 2000)).then(retry);
    });
  })());
}
/**
 * Used only by openShared(): waits at most `timeoutMs` for the first late-data attempt while
 * background retries continue via loadLate(). Resolves false on fetch failure or timeout without
 * unblocking slow non-shared visits whose late-data fetch is still in flight.
 */
async function waitForLate(timeoutMs) {
  if (lateIn()) return true;
  // Attach loadLate's onLateLoaded handler before racing this attempt so tables and worker state
  // are updated before the caller resumes on success.
  loadLate();
  const attempt = globalThis.__vbLate.load().then(
    () => true,
    () => {
      lateFailed = true;
      resolveFirstLate?.();
      return false;
    },
  );
  let timer;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const ok = await Promise.race([attempt, timedOut]);
  clearTimeout(timer);
  return ok && lateIn();
}

// ---------- turns ----------
// Simple mode's defaults (turns.js DEFAULTED, withDefaults) come in the same turn as the answer
// that opened them.
/**
 * Commit a turn. `ahead`: the click's turn worked out ahead (the engine worker) for this state,
 * turn and mode; else it is looked up, or worked out here.
 */
function commit(input, actions, jev, before = state, ahead = null) {
  // Wait for startup and (on slow non-shared visits) for late data; once late data is in, has
  // failed, or a shared link opened in fallback, turns apply immediately (unknown figures flagged).
  if (!canRunTurns()) return void afterLate.add(() => commit(input, actions, jev));
  pendingShared = null;
  flushClick();
  flushTurn();
  // The question the turn was taken at, kept before the new one is applied: spoken and typed turns
  // can render the next question before the turn is finished (the deferred trace).
  const step = vm.displayed[0] ?? null;
  // Worked out ahead for this state and turn (speculation), else now.
  ahead ??= speculated(input, actions);
  // The words of this turn (template.js): the question it answers and its number.
  phrases.at(ahead?.at ?? momentOf(state, turnNo + 1));
  revision += 1;
  // A what-if never outlives a turn: the new build is what the gauge shows.
  preview = null;
  let turn = ahead?.turn;
  if (!turn) {
    const own = applyTurn(state, actions);
    turn = withDefaults(state, actions, own, uiMode) ?? own;
  }
  const { state: next, events } = turn;
  if (events.some((e) => e.type === 'flag')) {
    if (DEBUG) return startCorrection('voice', input.text);
    if (!undo()) showReply(phrases.say('local.nothing_to_undo'));
    return;
  }
  if (ahead) view = { state: next, vm: ahead.vm, screen: ahead.screen };
  const replayOnly = events.length > 0 && events.every((e) => e.type === 'repeat');
  state = next;
  // Dropped picks wait for a new one; start over clears them.
  if (events.some((e) => e.type === 'reset')) needsPick = [];
  syncLateNotice();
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
  // The reply says every note but a screen note (engine.js narrate): the rail repeats warnings
  // beside the options, and shows the information the reply leaves out.
  const notes = events.filter((e) => e.type === 'note' && (!e.info || e.screen));
  showNote(
    notes.length
      ? { text: notes.map((e) => e.text).join(' '), info: notes.every((e) => e.info) }
      : null,
  );
  // The reply, the history frame and the recording follow once the next question is on screen (a
  // click's: renderSide runs them first); anything that reads or changes the turn runs them before
  // (flushTurn). Spoken and typed turns run them now. A click worked out ahead has its reply
  // already: it is on the band before the rail is drawn, so the rail fits the room the band
  // leaves once, not again when the reply comes.
  const shown = state;
  const picks = needsPick;
  pendingTurn = () =>
    finishTurn(input, actions, jev, before, shown, picks, events, replayOnly, ahead?.reply, step);
  if (ahead) {
    // Finished in the click itself: the voice starting and the recording wait for its frame.
    painting = true;
    try {
      flushTurn();
    } finally {
      painting = false;
    }
    drawReply();
  }
  render();
  if (input.kind !== 'click') flushTurn();
}

function flushTurn() {
  flushAfter();
  const finish = pendingTurn;
  pendingTurn = null;
  finish?.();
}

// A turn finished in the click that brings its next question (commit, `painting`): what it starts
// that the screen does not show (the voice, the recording) follows the frame that paints the
// question. Anything that reads or changes the turn runs it first (flushTurn), in order.
function afterFrame(fn) {
  if (!painting) return fn();
  afterQueue.push(fn);
  if (afterDue) return;
  afterDue = true;
  requestAnimationFrame(() => setTimeout(flushAfter));
}
function flushAfter() {
  afterDue = false;
  const run = afterQueue;
  afterQueue = [];
  for (const fn of run) fn();
}

function finishTurn(
  input,
  actions,
  jev,
  before,
  shown,
  picks,
  events,
  replayOnly,
  aheadReply,
  step,
) {
  // A confirmed mishearing ("chatter up" → "Chat app"): pre-fill the dictionary form, the user decides.
  const learned = events.find((e) => e.type === 'learn');
  if (learned) {
    $('dictionary-heard').value = learned.heard.replace(/[.,!?]+$/, '');
    $('dictionary-meant').value = learned.label;
    showHeard(
      phrases.say('app.learn', { heard: $('dictionary-heard').value, meant: learned.label }),
    );
  }
  const voiceEvent = events.find((e) => e.type === 'voice');
  let text;
  let words = null;
  let said = null;
  let choices;
  if (replayOnly) ({ text, voice: words } = lastReply);
  // The answer already given, tapped again: its reply stays on screen.
  else if (
    input.kind === 'click' &&
    actions.length &&
    actions.every((a) => a.type === 'set' && String(before.values[a.slot]) === String(a.value))
  )
    text = null;
  // Anything else, a click that decides nothing included (Next from the must-haves, "Keep …"),
  // says what is now in front: its question, the shortlist or the plan. The line is never blank.
  else {
    // A click worked out ahead brings its reply (the engine worker's narrate), else now.
    const narrated =
      aheadReply ??
      narrate(before, shown, events, {
        turn: turnNo + 1,
        heard: input.kind !== 'click',
      });
    ({ text, voice: words, choices } = narrated);
  }
  // "Go on": what was missed (it already ends with the open question), word for word; "tell me
  // more" goes on from the reply it was part of. Anything else said in the same breath gets its
  // own, fresh reply instead.
  if (voiceEvent?.on) {
    if (unheard && events.every((e) => e.type === 'voice')) {
      text = said = `${phrases.say('reply.voice.on')} ${unheard}`;
      words = lastVoice;
    }
    unheard = '';
  }
  if (!replayOnly && text) lastReply = { text, voice: words };
  // What the voice says of it (null when muted, or no voice): the recording keeps that line.
  const spoken =
    text != null
      ? reply(text, { quietTurn: voiceEvent?.on === false, words, said, choices })
      : null;
  // Only a changed decision is a step to undo: help, a term, a crumb opened or the same answer
  // again leave the history as it was.
  if (decisionOf(shown) !== decisionOf(before)) pushFrame(input.text ?? '', text, shown, picks);
  turnNo += 1;
  const after = snap(shown);
  const turn = turnNo;
  const corrected = correcting?.turn ?? null;
  const conversation = session;
  // Sent once the frame that shows the reply is on screen, so it carries what the UI did.
  const stored = new Promise((resolve) =>
    afterFrame(() =>
      resolve(
        record({
          type: 'turn',
          session: conversation,
          turn,
          input,
          before: snap(before),
          jev,
          actions,
          events,
          after,
          reply: text,
          spoken,
          step,
          correcting: corrected,
        }),
      ),
    ),
  );
  lastTurn = { turn, before, conversation, stored };
  // Correcting: starting over drops the correction; an answer that changes the build re-answers
  // the corrected turn, so it is saved as the correction and the mode ends (QA 51).
  if (correcting && events.some((e) => e.type === 'reset')) endCorrection(false);
  else if (correcting && JSON.stringify(after) !== JSON.stringify(snap(before)))
    endCorrection(true, { shown: text });
  if (events.some((e) => e.type === 'reset')) {
    session = newSessionId();
    turnNo = 0;
    lastTurn = null;
    showSession();
  }
}

function onClick(action, fromRect) {
  flushClick();
  flushTurn();
  const keepLate = lateNotice && !lateIn() && action !== 'reset';
  showError('');
  if (keepLate) showLateNotice();
  const [verb, slot] = action.split(':');
  // "compare:hw:m5max": show that build beside yours; nothing is committed.
  if (verb === 'compare') return openCompare([`set:${action.slice(verb.length + 1)}`]);
  // "cmpc:<key>": a shortlist option beside your build or your choice; nothing is committed.
  if (verb === 'cmpc') return openCompare([], action.slice(verb.length + 1));
  // "pareto:chart" / "pareto:list": how the model question is shown; nothing is committed.
  if (verb === 'pareto') return setPickerView(slot);
  // "offers:chart" / "offers:list": how the shortlist is shown; nothing is committed.
  if (verb === 'offers') return setOfferView(slot);
  if (verb === 'set' && fromRect) arrivals = { [slot]: fromRect };
  const input = { kind: 'click', action };
  // Worked out ahead: its actions too. Still being worked out: it commits when it is in.
  const ahead = clickAhead(input);
  if (ahead === undefined) return;
  commit(input, ahead?.actions ?? parseAction(state, action), null, state, ahead);
}

/**
 * Move the keyboard focus to the question of step `slot` once the rail shows it (S-7: a figure
 * part reopens its question; the focus goes there, not to the page). Its heading takes the focus,
 * so a screen reader says the question first.
 */
function focusQuestion(slot, frames = 30) {
  const heading = [
    ...$('rail').querySelectorAll(`[data-slot="${CSS.escape(slot)}"]:not(.leaving) .rg-q`),
  ].find((h) => h.offsetParent && !h.closest('[hidden], .leaving'));
  if (!heading) {
    if (frames) requestAnimationFrame(() => focusQuestion(slot, frames - 1));
    return;
  }
  if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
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
  // A proxy or a stub may answer in plain text: the status still says what failed.
  const data = res.ok ? await res.json() : await res.json().catch(() => ({}));
  if (!res.ok)
    throw new Error(
      `${data.error ?? `Understanding failed (${res.status})`}${data.detail ? `: ${JSON.stringify(data.detail).slice(0, 300)}` : ''}`,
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
    showTrouble('understand', error);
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
  // Read once turns can run; the final words are held till then (onFinal, S-1).
  if (!canRunTurns()) return;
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
  if (!canRunTurns()) return holdInput(raw, kind);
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
  // Keep the original question and conversation even if the visitor moves on during interpretation.
  const attempted = { session, step: vm.displayed[0] ?? null, input, before: snap(state) };
  if (!heard.text) {
    showHeard(`Ignored (my own voice): "${raw}"`);
    record({ ...attempted, type: 'ignored', reason: 'echo' });
    return orb.setTranscript(transcript.committed, '');
  }
  transcript.committed = heard.text;
  orb.setTranscript(heard.text, '');
  showHeard(heard.echo || heard.replaced.length ? `Heard "${raw}" → "${heard.text}"` : '');
  // Short answers are read here, without Jev: navigation (a step, a page of options, the mode),
  // Undo, Redo, Start over, a term to explain, the name of an option on screen or of any model,
  // "compare them", and a yes or no to what the last reply offered. Only the rest goes to Jev,
  // the paid service.
  const local = readLocally(heard.text, {
    steps: stepsOf(vm),
    choices: screenChoices(state, vm),
    lastReply: `${shownText} ${lastSaid ?? ''}`,
    cue: lastCue,
    pending: state.pending,
    state,
  });
  if (local && runLocal(local, input)) return;
  const asked = revision;
  finalQueue = finalQueue.then(async () => {
    if (!config.jev)
      return readWithoutJev(
        heard.text,
        input,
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
        record({ ...attempted, type: 'discarded', reason: 'state changed' });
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
        record({ ...attempted, type: 'ignored', reason: 'not addressed', jev });
        return;
      }
      const turnBefore = turnNo;
      spoken = null;
      commit(input, actions, jev);
      state = { ...state, hints };
      render();
      t.done = performance.now();
      if (turnNo > turnBefore) timeTurn(t, calls, lastTurn);
    } catch (error) {
      mode.jev = false;
      syncMode();
      // The build changed meanwhile: what this sentence names may no longer be on screen.
      if (revision === asked) readWithoutJev(heard.text, input, error);
      else showTrouble('understand', error);
      record({ ...attempted, type: 'error', message: error.message });
    }
  });
}

// ---------- corrections ----------
function startCorrection(via, said) {
  flushTurn();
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
  flushTurn();
  const current = correcting;
  if (!current || current.saving) return;
  if (save && recording.allowed()) {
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
    // Only a stored correction is acknowledged. A failed save keeps the form, its note and the
    // turn so it can be saved again (the Diagnostics drawer says why); with recording off nothing
    // was sent, which the reply says, and the form closes.
    if (saved === false || correcting !== current) return;
    const thanks = phrases.say(saved ? 'reply.correction_saved' : 'reply.correction_unsaved');
    if (shown == null) reply(thanks);
    else showReply(shown ? `${shown} ${thanks}` : thanks);
  } else if (save) {
    const applied = 'Updated your build. Recording is off, so the correction was not saved.';
    if (shown == null) reply(applied);
    else showReply(shown ? `${shown} ${applied}` : applied);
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
  const hints = keyterms(dictionary, derivedTerms());
  $('dictionary-terms').textContent = `Recognizer hints (${hints.length}/50): ${hints.join(', ')}`;
}
// The diagnostics note's check date, from the catalog entries themselves (never typed in).
$('catalog-checked').textContent = catalogChecked().text;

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
    return showTrouble('dictionary', error);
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

// The talk button carries the microphone's state itself (S-8): no second word beside it that
// reads like another control. #mic-status says the same to screen readers alone.
const MIC_WORDS = {
  listening: 'Listening',
  gated: 'Hold Space to talk',
  connecting: 'Connecting…',
  stopped: 'Mic off',
};
function setMicStatus(status) {
  $('mic-status').textContent = MIC_WORDS[status] ?? status;
  mode.mic = status === 'listening';
  syncMode();
  syncMicButton(status);
}
/**
 * The talk button: a mic and "Start talking" ("Talk" on phones) while the mic is off; once on,
 * "Stop" with what the mic is doing ("Connecting…", "Hold Space") in front of it.
 */
function syncMicButton(status) {
  const on = status !== 'stopped';
  const now = { connecting: 'Connecting…', gated: 'Hold Space' }[status];
  micBtn.setAttribute('aria-pressed', String(on));
  micBtn.innerHTML = on
    ? `${now ? `<span class="mic-now">${now}</span>` : ''}<span>Stop</span>`
    : '<span class="mic-long">Start talking</span><span class="mic-short">Talk</span>';
  setIcon(micBtn, on ? 'mic-off' : 'mic');
}

// One capture at a time: "Stop" also cancels one that is still starting (lifecycle.js).
const mic = createMic({
  start: startStt,
  onStatus: setMicStatus,
  onError: (error) => showTrouble('mic', error),
});
micBtn.addEventListener('click', async () => {
  showError('');
  // The first time: the recording question comes before anything is heard (recording.js).
  if (micBtn.getAttribute('aria-pressed') !== 'true') await recording.ready();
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

$('type-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('type-input');
  const text = input.value;
  input.value = '';
  showError('');
  syncLateNotice();
  if (text.trim()) await recording.ready();
  onFinal(text, 'typed');
});

$('voice-toggle').addEventListener('click', () => {
  // "Voice unavailable": try again, with the last words.
  if (voiceDown) {
    voiceDown = false;
    $('voice-note').textContent = '';
    syncVoiceButton();
    speak(lastSaid);
    return;
  }
  state = { ...state, muted: !state.muted };
  if (state.muted) {
    voice.stop();
    unheard = voice.unplayed() || unheard;
  }
  syncVoiceButton();
});
// ---------- history ----------
// Every turn that changes an answer leaves a frame: the state, what was said and the reply.
// ‹ Undo and Redo › (also ← / → and Ctrl+Z / Ctrl+Shift+Z) step through the frames and put the
// screen and the reply text back as they were, without asking Jev or the voice again. A new
// answer taken from an earlier frame drops the frames after it.
const history = { frames: [], at: -1 };
/** What a frame stands for: the answers and how each was given (assumed, a file refused). */
const decisionOf = (s) => JSON.stringify([s.values, s.assumed ?? {}, s.declined ?? {}]);
function pushFrame(said, replyText, at = state, picks = needsPick) {
  history.frames = history.frames.slice(0, history.at + 1);
  history.frames.push({ state: at, said, reply: replyText, needsPick: picks });
  history.at = history.frames.length - 1;
  syncHistory();
}
function goTo(index) {
  flushClick();
  flushTurn();
  if (index < 0 || index >= history.frames.length || index === history.at) return;
  voice.stop();
  history.at = index;
  revision += 1;
  const frame = history.frames[index];
  // The person's preferences (read options aloud, voice off) are not part of the build's history.
  state = { ...frame.state, profile: state.profile, muted: state.muted, hints: {} };
  needsPick = frame.needsPick ?? [];
  showNote(null);
  syncLateNotice();
  render();
  showReply(frame.reply);
  orb.setTranscript(frame.said, '');
  syncHistory();
  record({ type: 'history', at: index, of: history.frames.length });
}
/** The build as it stands, with its history and reply: what the tour puts back (S-5). */
function saveBuild() {
  flushClick();
  flushTurn();
  return {
    state,
    needsPick,
    frames: history.frames.slice(),
    at: history.at,
    reply: shownText,
    lead: shownLead,
    lastReply,
    said: transcript.committed,
  };
}
/** Put back a build saveBuild kept: its answers, its history and its reply, without a turn. */
function restoreBuild(saved) {
  flushClick();
  flushTurn();
  voice.stop();
  revision += 1;
  history.frames = saved.frames;
  history.at = saved.at;
  state = { ...saved.state, profile: state.profile, muted: state.muted, hints: {} };
  needsPick = saved.needsPick;
  lastReply = saved.lastReply;
  showNote(null);
  render();
  showReply(saved.reply, saved.lead);
  orb.setTranscript(saved.said, '');
  syncHistory();
}
function syncHistory() {
  $('undo').disabled = history.at <= 0;
  $('redo').disabled = history.at >= history.frames.length - 1;
  $('history-pos').textContent =
    history.frames.length > 1 ? `${history.at + 1} / ${history.frames.length}` : '';
}
/** What is open over the build (a reopened step, details, a comparison, Explain): not a pick. */
const viewOf = (s) => JSON.stringify([s.focus, s.inspect, s.compare, s.explain]);
/**
 * Undo: a view opened since the last pick (a reopened answer) closes first, as "Back to my build"
 * does; then the picks step back. False with nothing to undo.
 */
function undo() {
  const open = state.focus || state.inspect || state.compare || state.explain;
  const frame = history.frames[history.at];
  if (open && frame && viewOf(state) !== viewOf(frame.state)) {
    onClick('close');
    return true;
  }
  if (history.at <= 0) return false;
  const from = state;
  goTo(history.at - 1);
  sayHistory(from, false);
  return true;
}
/** Redo: the next frame again, said as Undo's is. False with nothing to redo. */
function redo() {
  if (history.at + 1 >= history.frames.length) return false;
  const from = state;
  goTo(history.at + 1);
  sayHistory(from, true);
  return true;
}
/** What Undo or Redo changed, said and shown (engine.js historyReply), then the question. */
function sayHistory(from, isRedo) {
  const { text, voice: words } = historyReply(from, state, { redo: isRedo, turn: turnNo });
  reply(text, { words });
}
$('undo').addEventListener('click', () => undo());
$('redo').addEventListener('click', () => redo());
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
  if (back) undo();
  else redo();
});
/** Start over (the button, or said): ends a correction that was never saved, too. */
function startOver(input = null) {
  transcript.committed = '';
  orb.setTranscript('', '');
  // Starting over ends a correction that was never saved: there is nothing left to correct.
  endCorrection(false);
  if (input) commit(input, parseAction(state, 'reset'), null);
  else onClick('reset');
  return true;
}
$('reset').addEventListener('click', () => startOver());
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
// the volume stay. It closes first (capture), with the focus on More: the item is hidden at once,
// so what it opens returns the focus there when it closes (lab.js, the tour), and so does Escape
// (below).
let menuOpened = false;
morePanel.addEventListener(
  'click',
  (e) => {
    const item = e.target.closest('.mi');
    if (!item || item.hasAttribute('aria-pressed') || item.matches('.ptt, .vol')) return;
    setMore(false);
    moreBtn.focus({ preventScroll: true });
    menuOpened = true;
  },
  true,
);
document.addEventListener('pointerdown', (e) => {
  if (!morePanel.hidden && !e.target.closest('.more')) setMore(false);
});
// Focus that leaves the menu (Tab past its last item) closes it: nothing it covers takes the focus
// while it is open.
document.querySelector('.more').addEventListener('focusout', (e) => {
  if (!morePanel.hidden && !e.currentTarget.contains(e.relatedTarget)) setMore(false);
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
// The terms' index opens in the rail; the focus goes to its first term once it shows: after the
// rail's fade in (rail.js paint, two frames, then rail.css's transition), never while invisible.
$('explain-index').addEventListener('click', () => {
  onClick('explain:index');
  requestAnimationFrame(() =>
    requestAnimationFrame(async () => {
      const chip = $('rail').querySelector('.rg:not(.leaving) .kx-chip');
      if (!chip) return;
      const fades = [];
      for (let el = chip; el && el !== document.body; el = el.parentElement)
        fades.push(...el.getAnimations().filter((a) => a instanceof CSSTransition));
      await Promise.allSettled(fades.map((a) => a.finished));
      if (chip.isConnected) chip.focus({ preventScroll: true });
    }),
  );
});
// Escape closes what the menu opened (the Explain panel, Diagnostics) when nothing in it took the
// key; the focus goes back to More. A panel that dropped the focus on closing (its button gone)
// hands it back there too, never to the page.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented || typing(e)) return;
  if (menuOpened && $('diagnostics').open) {
    $('diagnostics').open = false;
    moreBtn.focus();
    return;
  }
  if (menuOpened && state.explain && (e.target === document.body || $('rail').contains(e.target))) {
    e.preventDefault();
    onClick('close');
    moreBtn.focus();
    menuOpened = false;
    return;
  }
  requestAnimationFrame(() => {
    const at = document.activeElement;
    if (menuOpened && (!at || at === document.body) && moreBtn.offsetParent) moreBtn.focus();
  });
});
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

const [loadedConfig, loadedDictionary] = await settings;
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
if (!config.stt) {
  micBtn.disabled = true;
  $('mic-status').textContent = phrases.say('trouble.mic_off');
  micBtn.innerHTML = `<span>${phrases.say('trouble.mic_off')}</span>`;
  setIcon(micBtn, 'mic-off');
  $('trouble-detail').textContent = phrases.say('trouble.detail', {
    kind: 'mic',
    detail:
      config.mode === 'hosted'
        ? 'Mic unavailable on the hosted demo (clicks and the tour still work)'
        : 'Mic disabled: add ELEVENLABS_API_KEY to .env and restart',
  });
}
$('jev-status').textContent = config.jev
  ? `Jev ready (${config.jevModel})`
  : config.mode === 'hosted'
    ? 'Voice interpretation unavailable (clicks and tour still work)'
    : 'Jev disabled: add TYPESAFE_API_KEY to .env and restart (clicks still work)';
/** Show recording status and hosted voice selection in Diagnostics. */
function showSession() {
  const voiceNotice =
    config.mode === 'hosted' && config.tts
      ? ' Cloudflare supplies your country to help choose the voice’s accent.'
      : '';
  $('session').textContent = recording.status(session) + voiceNotice;
}
showSession();
// A shared build link (#b=…): its decided values become the first frame of the history.
const shared = await openShared();
// The first screen's view model in a task of its own: drawing the rail is the next one.
view = { state, vm: viewModel(state) };
await nextTask();
render();
pushFrame('', shared ? 'Opened a shared build.' : '');
started = true;
if (shared) showReply(lateIn() ? SHARED_OPEN_REPLY : SHARED_FALLBACK_REPLY);
if (lateIn() && (pendingShared || lateNotice)) reconcileLate();
else runWaiting();
// Jargon on screen (terms.js): a tap opens its plain explanation; "More about …" opens the full
// Explain panel, the same as asking for it: focus goes to its heading, and back to the term when
// it closes (rail.js explainFrom, S2).
installTerms({
  onMore: (id, term) => {
    rail.explainFrom(term);
    onClick(`explain:${id}`);
  },
});
// Guided tour (tour.js, "Take the tour" or ?tour=1): its steps click the real controls, or commit
// the same click action where a step has no control on screen.
later(
  () => import('./tour.js'),
  ({ createTour }) =>
    createTour({
      act: (action) => onClick(action),
      quiet: (on) => {
        tourQuiet = on;
        if (on) voice.stop();
      },
      voice: () => Boolean(config.tts),
      // The first step sets simple mode; the tour puts the visitor's mode back at the end.
      mode: (m) => (m ? setMode(m) : uiMode),
      // The card's room comes out of the page on phones: the rail measures its room again.
      onRoom: fitRail,
      // It plays a build of its own: the visitor's is kept and put back when it closes (S-5).
      keep: { save: saveBuild, restore: restoreBuild },
    }),
);
// Once the first question is on screen (the frame after the rail's first fit, rail.js): the late
// data (loadLate), the views that wait for it (later()), the figure and the cloud first, each made
// as soon as it, those before it and the late data are in, and the hardware popovers' BuildCores
// rows (popover-facts.js).
requestAnimationFrame(() =>
  requestAnimationFrame(() =>
    setTimeout(async () => {
      loadLate();
      loadPartsLines();
      const modules = lateViews.map(([load]) => load());
      if (!lateIn() && !sharedFallback && !lateFailed) await firstLate;
      for (const [i, [, made]] of lateViews.entries()) {
        made(await modules[i]);
        await nextTask();
      }
    }),
  ),
);
// The Diagnostics drawer's dictionary lines (recognizer hints walk every option): after the first
// question is on screen.
await nextTask();
renderDictionary();
