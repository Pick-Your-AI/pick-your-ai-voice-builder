// Generic conversation engine over the declarative schema (schema.json via domain.js). Pure
// functions, no DOM, so the browser app and the offline evaluator (eval.mjs) run the same logic.
// No user-facing words live here: every sentence comes from phrasebook.json.
//
//   state ──viewModel──▶ screen        (which open questions fit on screen, re-planned every turn)
//   state ──jevRequest─▶ Jev questions (one per slot + conversation intents, generated from the schema)
//   answers ──resolveAnswers──▶ actions ──applyTurn──▶ state' + events ──narrate──▶ spoken reply
import {
  BUDGET,
  CONVERSATION,
  PROMPTS,
  SLOT,
  SLOTS,
  completeSay,
  completeView,
  consequences,
  machineView,
  makeContext,
  membersView,
  onceDue,
  onceSay,
  explainSay,
  explainView,
  phrases,
  prompt,
  activeRoutes,
  inRouteOf,
  routedOf,
} from './domain.js';
import {
  MAX_MEMBERS,
  keyFor,
  embed,
  isMemberSlot,
  memberIndex,
  membersOf,
  project,
  removeMember,
  splitKey,
} from './group.js';
import { RIGHT_BOTTOM, RIGHT_TOP, sectionHeight } from './metrics.js';
import catalog from './catalog.json' with { type: 'json' };
import { entryOf, explainCriteria, stepTopics } from './knowledge.js';
import {
  MAX_LIST_ITEMS,
  MAX_RESULT_NUMBERS,
  capFaults,
  echoes,
  numbersIn,
  voiceOf,
} from './speech.js';
import { modeOf } from './mode.js';
import { narrowNext, narrowSay, narrowView, narrowsOffers } from './narrow.js';

/** The kinds of device a visitor can say they have, each with the example machine it stands for. */
const CATALOG_DEVICES = new Map((catalog.devices ?? []).map((d) => [d.id, d]));

// take: apply a slot answer; asked: same, for the step whose question is on screen (the speaker is
// most likely answering it, e.g. a bare "Best quality."); hint: highlight only; yes: yes/no intents.
export const THRESHOLDS = {
  // early: a step that does not apply yet (answered ahead of time) needs stronger evidence, since
  // words meant for the step on screen ("most headroom") can match it ("the maximum").
  final: { take: 0.6, asked: 0.45, early: 0.7, hint: 0.35, yes: 0.7, member: 0.15, sounds: 0.5 },
  partial: { take: 0.8, asked: 0.7, early: 0.9, hint: 0.5, yes: 0.85 },
};

// Events that answer the speaker even when no decision changes (a fact, a list, a view, a
// setting, small talk): a turn with one of them is not a stalled turn.
const PROGRESS = new Set([
  'focus',
  'inspect',
  'compare',
  'clear',
  'undo',
  'reset',
  'fact',
  'list',
  'explain',
  'detail',
  'profile',
  'voice',
  'clarify',
  'addMember',
  'member',
  'dropMember',
  'social',
  'goal',
  'narrow',
]);

export const initialState = () => ({
  values: {}, // slot id → value
  past: [], // earlier values, for undo
  pastAssumed: [], // the assumed marks of each earlier value set, same length as past
  pastDeclined: [], // the refused files of each earlier value set, same length as past
  pastSteps: [], // suggestions and skipped steps before each change, in memory only
  focus: null, // slot the user asked to revisit
  inspect: null, // { slot, value } for "tell me more"
  explain: null, // { id } of the concept in the Explain panel; { id: null } is the index of concepts
  compare: null, // { slot, values } for side-by-side
  hints: {}, // tentative highlights: slot id → value
  literacy: 1, // smoothed Jev score 0..4
  detailOverride: null, // set when the user asks for more or less detail
  offTopic: 0, // consecutive off-topic turns (conversation leeway)
  notes: [], // things the speaker said that no slot captures
  pending: null, // { slot, values } the assistant asked about ("Did you mean …?")
  // About the person, not the build: kept across "start over" (and by the app across reloads).
  // The assistant was told to be quiet: replies are shown, not spoken, until asked to talk again.
  muted: false,
  stalled: 0, // consecutive turns that changed nothing (the loop breaker, conversation.stall)
  told: [], // lines said once per conversation (conversation.once)
  assumed: {}, // slot id → the value chosen as an example for a bare name ("a MacBook"), not stated
  declined: {}, // slot id of a member (`recipe@1`) → the preference whose named file was refused there
  // slot id of a member (`recipe@1`) → the value simple mode filled in as the suggestion (turns.js
  // defaulting), not chosen by the visitor: re-picked for a new machine (D-7)
  suggested: {},
  // steps of a member (`dataClass`, `recipe@1`) the visitor skipped with the rail's Next link
  // (S-3): not asked, and marked skipped on the step bar, until their chip brings them back
  skipped: [],
});

export const detailOf = (state) =>
  state.detailOverride ?? Math.max(1, Math.min(5, Math.round(state.literacy) + 1));

// ---------- repeatable groups (group.js) ----------
// `values` holds every member's answers; `dep` is the member the conversation is about. The engine
// works on that member's projection (its answers under the plain slot ids), so every rule below is
// the same for one model or several. A lensed state carries the projection in `values` and the
// full answers in `full`; the states the engine hands out are never lensed.
export const memberOf = (state) => state.dep ?? 0;
const lens = (state) =>
  state.full
    ? state
    : { ...state, full: state.values, values: project(state.values, memberOf(state)) };
const fullValues = (state) =>
  state.full ? embed(state.full, memberOf(state), state.values) : state.values;

/**
 * What conditions may know about the conversation: a newcomer (few technical words so far), how
 * many turns in a row changed nothing (`stuck`: ask differently; `restart`: offer to start over),
 * and whether the Advanced view is on (`advanced`: the detailed steps instead of presets).
 */
const talkOf = (state) => {
  const stalled = state.stalled ?? 0;
  return {
    literacy: state.literacy,
    newcomer: state.literacy < CONVERSATION.newcomer.literacyBelow,
    expert: state.literacy >= CONVERSATION.newcomer.expertFrom,
    stalled,
    stuck: stalled >= CONVERSATION.stall.rephrase,
    restart: stalled >= CONVERSATION.stall.restart,
    assumed: state.assumed ?? {},
    // The steps of the member in view still holding simple mode's suggestion (D-7): the machine
    // list rates each machine with its own suggested version, not this one.
    suggested: suggestedOf(state),
    skipped: skippedOf(state),
    advanced: modeOf(state) === 'advanced',
    // The route switch this turn's shortlist offers (applyTurn: once per conversation), or null.
    routeOffer: state.offerNow ?? null,
    // Whether a "nothing found" reply may offer another route for the whole build: never inside
    // a split, where a yes would drop the split (phrasebook ask.*.none: {talk.whole|as:offer…}).
    whole: fullValues(state).route === 'hybrid' ? null : true,
  };
};

// The shortlists that offer another route (phrasebook offer.set.route.<offer>), and the `told`
// entry that says one was offered.
const ROUTE_OFFERS = { apiModel: 'rented_gpu', endpoint: 'rented_gpu.it', rental: 'model_api' };
const ROUTE_OFFER = 'route_offer';

/** The context of the member the conversation is about: what every step and phrase sees. */
export const context = (state) =>
  makeContext(fullValues(state), detailOf(state), memberOf(state), memberOf(state), talkOf(state));
/**
 * The build as a whole, seen from its first member (c.model, c.chosen, c.engine are member 0's),
 * with every member in c.members / c.deployments and the focused one named by c.focusDep: what
 * the figure draws.
 */
export const buildContext = (state) =>
  makeContext(fullValues(state), detailOf(state), memberOf(state), 0, talkOf(state));
/**
 * The context of the build the plan will be (D4): while the version or the engine of the member
 * in view is still open, the one its step suggests (what simple mode fills in, turns.js DEFAULTED),
 * the version first, as the engine's suggestion depends on it. The gauge reads this, so it never
 * shows a version or an engine that neither the step's suggestion nor the plan has.
 */
export function planContext(state) {
  let c = context(state);
  let values = fullValues(state);
  for (const id of REPICKED) {
    const slot = SLOT(id);
    if ((c.values[id] != null && c.values[id] !== '') || !slot.inRoute(c)) continue;
    const pick = optionsOf(slot, c).find((o) => o.recommended && !o.disabled);
    if (!pick) break;
    const k = memberOf(state);
    values = embed(values, k, { ...project(values, k), [id]: pick.value });
    c = makeContext(values, detailOf(state), k, k, talkOf(state));
  }
  return c;
}

const keyOf = (slotId, value) => `${slotId}_${String(value)}`.replace(/[^A-Za-z0-9_]/g, '_');

export function optionsOf(slot, c) {
  if (slot.kind === 'boolean') {
    const spoken = slot.spoken?.(c) ?? slot.label;
    return [
      { value: true, label: 'yes', spoken },
      { value: false, label: 'no', spoken },
    ];
  }
  return slot.options(c);
}

const findOption = (slot, c, value) =>
  optionsOf(slot, c).find((o) => String(o.value) === String(value)) ?? slot.option?.(c, value);

/**
 * Open questions: relevant, required, not settled (unanswered, or `openUntil` does not hold yet);
 * higher `priority` first, then schema order.
 */
export function frontier(c) {
  const skipped = c.talk?.skipped ?? [];
  return SLOTS.filter(
    (s) => s.relevant(c) && s.required(c) && s.open(c) && !skipped.includes(s.id),
  ).sort((a, b) => b.priority - a.priority);
}

// ---------- screen planning ----------
function renderHelpers(state, focused) {
  return {
    focused,
    act: (slotId, value) => `set:${slotId}:${value}`,
    hl: (slotId, value) =>
      String(state.values[slotId]) === String(value) ||
      String(state.hints[slotId]) === String(value),
  };
}

/**
 * The shortlist's options (apps, APIs, hosted models, rentals, servers) that `values` of step
 * `slot` name, or null when any is not one: those are compared in the comparison view's offers
 * columns (compare.js), not in a table on the rail (N-2).
 */
function offersOf(c, slot, values) {
  const all = [...(c.shortlist ?? []), ...(c.more ?? [])];
  const xs = values.map((v) => all.find((x) => x.action === `set:${slot.id}:${v}`));
  return xs.length && xs.every(Boolean) ? xs : null;
}
// An offer's rows for the spoken comparison: its cost at your use and where your data goes.
const offerFacts = (x) =>
  [
    [phrases.say('compare.offer.cost'), x.cost],
    [phrases.say('compare.offer.data'), x.privacyText],
  ]
    .filter(([, v]) => v)
    .map(([label, v]) => [label, v, v]);

function factsTable(c, slot, values) {
  const options = values.map((v) => findOption(slot, c, v));
  const cols = options.map((o, i) => o?.label ?? String(values[i]));
  const offers = offersOf(c, slot, values);
  const facts = offers ? offers.map(offerFacts) : values.map((v) => slot.facts(c, v));
  const labels = [...new Set(facts.flatMap((f) => f.map((r) => r[0])))];
  const cell = (f, l, i) => f.find((r) => r[0] === l)?.[i];
  return {
    cols,
    names: options.map((o, i) => o?.spoken ?? cols[i]),
    rows: labels.map((l) => [l, ...facts.map((f) => cell(f, l, 1) ?? '—')]),
    spoken: labels.map((l) => [l, ...facts.map((f) => cell(f, l, 2))]),
  };
}

export function viewModel(state) {
  state = lens(state);
  const c = context(state);
  const left = [];
  for (const slot of SLOTS) {
    if (c.values[slot.id] == null || c.values[slot.id] === false || !slot.relevant(c)) continue;
    const pill = slot.pill(c);
    if (pill)
      left.push({
        key: slot.id,
        ...pill,
        ...(String(state.assumed?.[slot.id]) === String(c.values[slot.id])
          ? { assumed: true }
          : {}),
        // No question of its own to reopen ("Help me choose", "From my code"): words only (S1).
        ...(slot.reopens ? {} : { fixed: true }),
        action: `clear:${slot.id}`,
      });
  }

  const sections = [];
  const displayed = [];
  let used = 0;
  const budget = RIGHT_BOTTOM - RIGHT_TOP;
  const push = (secs) => {
    sections.push(...secs);
    used += secs.reduce((h, s) => h + sectionHeight(s), 0);
  };

  if (state.inspect) {
    const slot = SLOT(state.inspect.slot);
    const opt = findOption(slot, c, state.inspect.value);
    const rows = slot.facts(c, state.inspect.value).slice(0, 7);
    push([
      {
        type: 'summary',
        key: `inspect-${state.inspect.slot}-${state.inspect.value}`,
        lines: [
          ['t b', opt?.label ?? String(state.inspect.value), 16],
          ...rows.map(([k, v]) => ['t', `${k}: ${v}`, 12]),
        ],
      },
      {
        type: 'chips',
        items: [
          {
            key: 'i-pick',
            label: phrases.say('ui.pick', { label: opt?.label ?? String(state.inspect.value) }),
            action: `set:${slot.id}:${state.inspect.value}`,
            w: 220,
            solid: true,
          },
          { key: 'i-close', label: phrases.say('ui.close'), action: 'close', w: 90 },
        ],
      },
    ]);
  }
  // Offers are compared in the comparison view (compare.js follows state.compare), so the rail
  // keeps its shortlist under it.
  if (state.compare && !offersOf(c, SLOT(state.compare.slot), state.compare.values)) {
    const slot = SLOT(state.compare.slot);
    const table = factsTable(c, slot, state.compare.values);
    push([
      {
        type: 'table',
        key: `compare-${state.compare.values.join('-')}`,
        cols: table.cols,
        rows: table.rows,
      },
      {
        type: 'chips',
        items: [
          ...state.compare.values.map((v, i) => ({
            key: `cmp-pick-${v}`,
            label: phrases.say('ui.pick', { label: table.cols[i] }),
            action: `set:${slot.id}:${v}`,
            w: 170,
          })),
          { key: 'cmp-close', label: phrases.say('ui.close'), action: 'close', w: 90 },
        ],
      },
    ]);
  }

  const open = frontier(c);
  // The models on this machine: with the finished build, and whenever there are several. While
  // one of them has no model yet (just added), the list comes first, so the new row is in view
  // above its first question.
  const members =
    state.inspect || state.compare ? [] : membersView(c, !open.length && !state.focus);
  if (c.mixPending) push(members);
  const order = [...new Set([state.focus, ...open.map((s) => s.id)].filter(Boolean))];
  // Simple mode (the rail's rows and one page, rail.js group.simple).
  const simple = detailOf(state) < 3;
  let narrowRows = null;
  // A question asked always shows its options: a step whose simple view leaves its options to
  // another step (the family under the needs path's suggestion, which some routes do not have) is
  // drawn as the detailed view draws it when it is the one asked ("What model?") or nothing else
  // is, never an empty screen under its question.
  const k = memberOf(state);
  const detailed = (slot) =>
    slot.render(
      makeContext(fullValues(state), Math.max(2, detailOf(state)), k, k, talkOf(state)),
      renderHelpers(state, slot.id === state.focus),
    );
  for (const id of order) {
    const slot = SLOT(id);
    if (!slot.relevant(c)) continue;
    let secs = slot.render(c, renderHelpers(state, id === state.focus));
    if (!secs.length && id === state.focus) secs = detailed(slot);
    // Simple mode: a long list narrows instead of paging (narrow.js, S-1).
    const narrowed = simple
      ? narrowView(slot, secs, c, state.narrow, id === state.focus && c.values[id] != null)
      : null;
    if (narrowed) secs = narrowed.secs;
    if (!secs.length) continue;
    const h = secs.reduce((acc, s) => acc + sectionHeight(s), 0);
    if (displayed.length && used + h > budget) break;
    if (!displayed.length && used + h > budget && (state.inspect || state.compare)) break;
    push(secs);
    displayed.push(id);
    narrowRows ??= narrowed?.rows ?? null;
  }
  if (!displayed.length && open.length && !state.inspect && !state.compare) {
    for (const slot of open) {
      const secs = detailed(slot);
      if (!secs.length) continue;
      push(secs);
      displayed.push(slot.id);
      break;
    }
  }
  if (!open.length && !state.focus && !state.inspect && !state.compare) push(completeView(c));
  if (!c.mixPending) push(members);

  return {
    detail: detailOf(state),
    left,
    machine: machineView(c),
    sections,
    displayed,
    complete: !open.length,
    // The Explain panel (rail.js): a concept at the speaker's detail level with what it means for
    // this build, or the index of concepts; and which steps have a concept behind their ⓘ.
    explain: state.explain ? explainView(state.explain.id, c, { step: open[0]?.id }) : null,
    topics: stepTopicView(),
    explainOpen: phrases.say('ui.explain.open'),
    // Simple mode's shortlist rows on screen, when its step narrows them: { slot, keys }.
    narrow: narrowRows,
    // Steps skipped with a Next link and still unanswered (S-3): the step bar marks them skipped,
    // and their chip brings them back.
    skipped: (c.talk.skipped ?? []).filter((id) => {
      const s = SLOT(id);
      return s && s.relevant(c) && s.required(c) && s.open(c);
    }),
  };
}

// The ⓘ concept of each step with its title; none until knowledge.json is in (late-data.js).
let topicView = null;
function stepTopicView() {
  const topics = stepTopics();
  if (topicView?.of !== topics)
    topicView = {
      of: topics,
      view: Object.fromEntries(
        Object.entries(topics).map(([slot, id]) => [slot, { id, title: entryOf(id).title }]),
      ),
    };
  return topicView.view;
}

/**
 * Options the speaker can refer to right now: those of the displayed slots, every option of a
 * decided slot (so "compare it with the 8-bit" works after the 4-bit was chosen), and options of
 * any other step that the utterance names ("tell me about vLLM" before the engine step is open).
 */
export function visibleOptions(state, vm, text = '') {
  state = lens(state);
  const c = context(state);
  const out = [];
  const seen = new Set();
  const said = new Set(wordsOf(text).filter((w) => w.length > 2 || /\d/.test(w)));
  const names = (o) =>
    said.size > 0 &&
    wordsOf(`${o.label} ${o.spoken} ${o.item?.spoken ?? ''}`).some((w) => said.has(w));
  const named = new Set(); // keys of the options the utterance names
  // `marked`: options on screen or of an answered step, which the utterance may name (those go
  // first when the list is cut); options of other steps it names are appended as extras.
  const add = (slot, o, marked = true) => {
    const k = keyOf(slot.id, o.value);
    if (!slot.facts) return;
    if (marked && names(o)) named.add(k);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({
      slot: slot.id,
      value: o.value,
      label: o.label,
      key: k,
      text: o.describe ? `${o.label} (${o.describe})` : o.label,
    });
  };
  const onScreen = [...vm.displayed, state.inspect?.slot, state.compare?.slot].filter(Boolean);
  for (const id of onScreen) for (const o of optionsOf(SLOT(id), c)) add(SLOT(id), o);
  for (const slot of SLOTS) {
    if (c.values[slot.id] == null || !slot.relevant(c)) continue;
    for (const o of optionsOf(slot, c)) add(slot, o);
  }
  if (said.size) {
    for (const slot of SLOTS) {
      if (!slot.facts || slot.kind !== 'choice' || !(slot.relevant(c) || slot.isStatic(c)))
        continue;
      for (const o of slot.options(c)) if (names(o)) add(slot, o, false);
    }
  }
  // When the list is cut, the options the utterance names go first ("compare llama.cpp with
  // vLLM" after a finished build keeps both engines), then the chosen ones ("compare with a
  // MacBook" compares against the computer chosen); the rest keep their order.
  const max = BUDGET.maxVisibleOptions;
  if (out.length <= max) return out;
  const chosen = (o) =>
    String(c.values[o.slot]) === String(o.value) ||
    (state.inspect?.slot === o.slot && String(state.inspect.value) === String(o.value)) ||
    (state.compare?.slot === o.slot && state.compare.values.map(String).includes(String(o.value)));
  const rank = (o) => (named.has(o.key) ? 0 : chosen(o) ? 1 : 2);
  const kept = new Set([...out].sort((a, b) => rank(a) - rank(b)).slice(0, max));
  return out.filter((o) => kept.has(o));
}

// ---------- Jev questions ----------
const choice = (instructions, criteria) => ({ type: 'choice', instructions, criteria });
const noul = (instructions) => ({ type: 'noul', instructions });
const estimateTokens = (body) => Math.ceil(JSON.stringify(body).length / 4);
const wordsOf = (s) =>
  (
    String(s)
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((w) => w.length > 1);

/**
 * Large option sets are cut to the candidates the utterance plausibly refers to, so one question
 * stays far inside Jev's per-question budget: word overlap with label and description, plus the
 * decided value and current highlight, which are always kept.
 */
function candidates(slot, options, text, state) {
  const max = Math.min(slot.maxOptions ?? Infinity, BUDGET.maxOptionsPerQuestion);
  if (options.length <= max) return options;
  const said = new Set(wordsOf(text));
  const keep = new Set(
    [state.values[slot.id], state.hints[slot.id]].filter((v) => v != null).map(String),
  );
  const score = (o) =>
    (keep.has(String(o.value)) ? 1000 : 0) +
    wordsOf(`${o.label} ${o.describe}`).filter((w) => said.has(w)).length;
  return options
    .map((o, i) => ({ o, i, s: score(o) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .sort((a, b) => a.i - b.i)
    .map((x) => x.o);
}

/** One Jev request for an utterance. `only` limits slot questions (second pass of routing). */
export function jevRequest(state, text, vm, { only = null } = {}) {
  state = lens(state);
  const c = context(state);
  const visible = visibleOptions(state, vm, text);
  const questions = {};
  const keys = {}; // question → { criterion key → value }
  const P = PROMPTS;
  // Static slots (options independent of other answers) are asked every turn, so the speaker can
  // answer them in any order; the value waits until the slot becomes relevant. Before a route is
  // chosen, the steps answered so far may already rule routes out (a computer and a model leave
  // the own computer or server): steps of those routes are not asked ahead of time.
  const answered = (s) => c.values[s.id] != null && c.values[s.id] !== false;
  const open = c.routes.length
    ? []
    : SLOT('route')
        .options(c)
        .map((o) => o.value)
        .filter((r) => SLOTS.every((s) => !answered(s) || inRouteOf(s.id, [r])));
  const asked = (slot) =>
    slot.relevant(c) ||
    (slot.isStatic(c) && (!open.length || open.some((r) => inRouteOf(slot.id, [r]))));
  // Questions only a list or a comparison can answer are asked only when the utterance has a word
  // that joins or weighs several things ("and", "or", "compare", "better"): "I pay for ChatGPT and
  // Claude", "compare with a MacBook". Most turns name one thing and skip them.
  const said = new Set(wordsOf(text));
  const cued = (list) => list.some((w) => said.has(w));
  const listing = /[,&]/.test(text) || cued(BUDGET.listWords);
  const comparing = cued(BUDGET.compareWords);

  for (const slot of SLOTS) {
    const name = `slot_${slot.id}`;
    if (only && !only.has(slot.id)) continue;
    if (!asked(slot)) continue;
    if (slot.kind === 'boolean') {
      questions[name] = noul(`${slot.jev}${P.scope}`);
      continue;
    }
    const options = candidates(
      slot,
      slot.options(c).filter((o) => o.describe),
      text,
      state,
    );
    if (!options.length) continue;
    const criteria = {};
    keys[name] = {};
    for (const o of options) {
      const k = keyOf(slot.id, o.value);
      criteria[k] = o.describe;
      keys[name][k] = { value: o.value };
    }
    for (const a of slot.aliases(c)) {
      const k = keyOf(slot.id, a.value);
      criteria[k] = a.describe;
      keys[name][k] = { alias: a.value };
    }
    if (slot.unsupported) {
      criteria.other = slot.unsupported.describe;
      keys[name].other = { unsupported: true };
    }
    criteria.none = P.none;
    questions[name] = choice(
      `${slot.jev}${slot.mentionSelects ? '' : P.decides}${P.scope}`,
      criteria,
    );
    // Typed follow-ups: a second answer for a step that takes several ("I pay for two"), how the
    // step was spoken of (chosen, compared or only mentioned), and a must versus a preference.
    if (slot.multi && listing) {
      questions[`${name}_also`] = choice(`${slot.jev}${P.also}${P.scope}`, criteria);
      keys[`${name}_also`] = keys[name];
    }
    if (slot.stance)
      questions[`stance_${slot.id}`] = choice(`${slot.stance.instructions}${P.scope}`, {
        ...slot.stance.criteria,
        none: P.noneShort,
      });
    if (slot.strength)
      questions[`strength_${slot.id}`] = choice(`${slot.strength.instructions}${P.scope}`, {
        ...slot.strength.criteria,
        none: P.noneShort,
      });
  }
  // One number, two possible meanings ("my team of 10": people with an account, or people at the
  // same moment?): a typed question decides which step it answers.
  for (const split of CONVERSATION.splits ?? []) {
    const steps = split.slots.map(SLOT).filter(asked);
    if (steps.length < 2) continue;
    questions[`split_${split.id}`] = choice(`${split.instructions}${P.scope}`, {
      ...split.criteria,
      none: P.noneShort,
    });
  }

  const decided = SLOTS.filter(
    (s) => c.values[s.id] != null && c.values[s.id] !== false && s.relevant(c),
  );
  const the = (s) => prompt(P.the, s);
  // Speech not meant for the assistant (side talk, filler) is ignored silently.
  questions.intent_addressed = noul(P.addressed);
  questions.intent_undo = noul(P.undo);
  questions.intent_reset = noul(P.reset);
  questions.intent_flag = noul(P.flag);
  questions.intent_repeat = noul(P.repeat);
  questions.intent_quiet = noul(P.quiet);
  // Asked only while quiet: otherwise "go on" is just "go ahead".
  if (state.muted) questions.intent_resume = noul(P.resume);
  questions.intent_list = noul(P.listOptions);
  // Asked only when it would change the setting: reading the options out, or stopping that.
  if (state.profile?.listOptions) questions.intent_can_see = noul(P.canSee);
  else questions.intent_cannot_see = noul(P.cannotSee);
  questions.intent_more_detail = noul(P.moreDetail);
  questions.intent_less_detail = noul(P.lessDetail);
  // Several models on one machine: add one, single one out, remove one.
  const members = c.members ?? [];
  if (c.values.model != null && c.canAddMember)
    questions.intent_add_member = noul(`${P.addMember}${P.scope}`);
  if (members.length > 1) {
    questions.intent_member = choice(`${P.member}${P.scope}`, {
      ...Object.fromEntries(
        members.map((m) => [m.key, prompt(m.name ? P.memberOption : P.memberNew, m)]),
      ),
      none: P.noneShort,
    });
    questions.intent_drop_member = noul(`${P.dropMember}${P.scope}`);
  }
  // The speech act gates every navigation intent: mentioning an option while stating a choice
  // ("I have an RTX 5090") is deciding, not asking about it.
  questions.intent_act = choice(`${P.act.instructions}${P.scope}`, P.act.criteria);
  questions.intent_focus = choice(`${P.focus}${P.scope}`, {
    ...Object.fromEntries(
      SLOTS.filter((s) => s.relevant(c) && s.render(c, renderHelpers(state, false)).length).map(
        (s) => [s.id, the(s)],
      ),
    ),
    none: P.noneShort,
  });
  if (decided.length) {
    questions.intent_clear = choice(`${P.clear}${P.scope}`, {
      ...Object.fromEntries(decided.map((s) => [s.id, the(s)])),
      none: P.noneShort,
    });
  }
  if (visible.length) {
    questions.intent_inspect = choice(`${P.inspect}${P.scope}`, {
      ...Object.fromEntries(visible.map((o) => [o.key, o.text])),
      none: P.noneShort,
    });
  }
  const comparable = SLOTS.filter((s) => s.facts && s.relevant(c) && optionsOf(s, c).length >= 2);
  if (comparing && comparable.length) {
    questions.compare_slot = choice(P.compareSlot, {
      ...Object.fromEntries(comparable.map((s) => [s.id, s.plural])),
      none: P.noneShort,
    });
  }
  // "What hardware can I pick from?", "Which computer should I get?": which step's options to read
  // out, or which step a suggestion is asked for (intent_list and the suggestion step say which).
  const listable = SLOTS.filter((s) => s.kind === 'choice' && asked(s));
  questions.named_slot = choice(P.namedSlot, {
    ...Object.fromEntries(listable.map((s) => [s.id, s.plural])),
    none: P.noneShort,
  });
  if (visible.length >= 2) {
    // Two relative questions (first- and last-named option) instead of a yes/no per option:
    // relative choices are more reliable than independent absolute judgments.
    const criteria = {
      ...Object.fromEntries(visible.map((o) => [o.key, o.text])),
      none: P.noneShort,
    };
    questions.compare_first = choice(`${P.compareFirst}${P.scope}`, criteria);
    // The first-named option also corroborates a choice (rule 4c), so only the last waits for a
    // comparison.
    if (comparing) questions.compare_last = choice(`${P.compareLast}${P.scope}`, criteria);
  }
  if (CONVERSATION.goals?.length)
    questions.intent_goal = choice(P.goal, {
      ...Object.fromEntries(CONVERSATION.goals.map((g) => [g.id, g.describe])),
      none: P.noneShort,
    });
  questions.intent_social = choice(P.social, {
    ...Object.fromEntries(CONVERSATION.social.map((s) => [s.id, s.describe])),
    none: P.noneShort,
  });
  // Typed questions about the turn itself (conversation.guards): actual records being shared.
  for (const g of CONVERSATION.guards ?? []) questions[`guard_${g.id}`] = noul(g.instructions);
  // "What's a KV cache?", "Why llama.cpp?": which concept (knowledge.json), by its aliases only, and
  // whether the speaker asks why it is in (or suggested for) this build.
  questions.intent_explain = choice(P.explain, { ...explainCriteria(), none: P.noneShort });
  questions.intent_explain_why = noul(P.explainWhy);
  questions.intent_uncaptured = noul(
    prompt(P.uncaptured, { topics: SLOTS.map((s) => s.label).join(', ') }),
  );
  // Questions about one fact of the build ("how many tokens per second?"), answered from facts.
  const facts = {};
  for (const slot of decided.filter((s) => s.facts)) {
    const option = findOption(slot, c, c.values[slot.id]);
    slot.facts(c, c.values[slot.id]).forEach((row, i) => {
      facts[`fact_${slot.id}_${i}`] = {
        slot: slot.id,
        label: row[0],
        value: row[2] ?? row[1],
        of: option?.spoken,
      };
    });
  }
  if (Object.keys(facts).length) {
    questions.intent_fact = choice(`${P.fact}${P.scope}`, {
      ...Object.fromEntries(Object.entries(facts).map(([k, f]) => [k, prompt(P.factOption, f)])),
      none: P.noneShort,
    });
  }
  // Short utterances may be mishearings of an option on screen ("chatter up" for "Chat app").
  const words = text.split(/\s+/).filter(Boolean).length;
  const sounds = {};
  if (words <= BUDGET.soundsLikeMaxWords) {
    for (const id of vm.displayed) {
      if (SLOT(id).kind !== 'choice') continue;
      for (const o of SLOT(id)
        .options(c)
        .filter((x) => !x.disabled))
        sounds[keyOf(id, o.value)] = { slot: id, value: o.value, label: o.label };
    }
  }
  if (Object.keys(sounds).length) {
    questions.sounds_like = choice(P.soundsLike, {
      ...Object.fromEntries(Object.entries(sounds).map(([k, s]) => [k, s.label])),
      none: P.noneOfThese,
    });
  }
  if (state.pending) questions.intent_confirm = noul(P.confirm);
  questions.literacy = { type: 'score', ...P.literacy };

  const body = {
    state: {
      speaker_said: text,
      options_on_screen: vm.sections.flatMap(sectionLabels),
      already_decided: vm.left.map((p) => p.label),
      // Only with several models, so that "the second one" can be resolved.
      ...(members.length > 1
        ? {
            models_on_this_machine: members.map((m) =>
              prompt(m.name ? P.memberOption : P.memberNew, m),
            ),
          }
        : {}),
    },
    questions,
  };
  // The step whose question is on screen first (a revisited step, else the first open question).
  return {
    body,
    keys,
    members: members.map((m) => m.key),
    visible,
    facts,
    sounds,
    text,
    asked: vm.displayed[0] ?? null,
    // Steps that do not apply yet: answering them ahead of time needs stronger evidence.
    early: new Set(SLOTS.filter((s) => !s.relevant(c)).map((s) => s.id)),
    tokens: estimateTokens(body),
  };
}

/** First pass when one request would be too large: which slots does the utterance touch at all? */
export function routeRequest(state, text) {
  const c = context(state);
  const questions = {};
  for (const slot of SLOTS) {
    if (!slot.relevant(c) && !slot.isStatic(c)) continue;
    const examples = optionsOf(slot, c)
      .slice(0, 3)
      .map((o) => o.label)
      .join(', ');
    questions[`route_${slot.id}`] = noul(prompt(PROMPTS.route, { label: slot.label, examples }));
  }
  return { state: { speaker_said: text }, questions };
}

function sectionLabels(sec) {
  if (sec.type === 'heading' || sec.type === 'text') return [sec.text];
  if (sec.type === 'models')
    return sec.items.map((m) => `${m.l1} ${m.l2}${m.status ? ` (${m.status[1]})` : ''}`);
  if (sec.type === 'cards') return sec.items.map((x) => `${x.l1}: ${x.l2}`);
  if (sec.type === 'recipes') return sec.items.map((r) => `${r.tag}: ${r.title}, ${r.sub}`);
  if (sec.type === 'options') return sec.items.map((o) => `${o.big}: ${o.status[1]}`);
  if (sec.type === 'chips') return sec.items.map((x) => x.label);
  if (sec.type === 'summary') return sec.lines.map((l) => l[1]);
  if (sec.type === 'table') return [sec.cols.join(' / ')];
  if (sec.type === 'members')
    return sec.items.map((m) =>
      [m.ordinalText, m.title ?? m.placeholder, m.engine, m.profileLabel]
        .filter(Boolean)
        .join(', '),
    );
  if (sec.type === 'membersFit') return sec.items.map((x) => x.fitText);
  return [];
}

// ---------- answers → actions ----------
// Spelled-out numbers as digits ("thirty-seven users" → "37 users", "a hundred" → "100"): a run of
// number words starting with a unit or tens word, or "a"/"an" before a hundred/thousand/million.
const UNITS = Object.fromEntries(
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
    .split(' ')
    .map((w, i) => [w, i]),
);
const TENS = Object.fromEntries(
  'twenty thirty forty fifty sixty seventy eighty ninety'
    .split(' ')
    .map((w, i) => [w, 20 + 10 * i]),
);
const MULTIPLIERS = { hundred: 100, thousand: 1e3, million: 1e6 };
const NUMBER_WORDS = (() => {
  const lead = [...Object.keys(UNITS), ...Object.keys(TENS)].join('|');
  const any = `${lead}|${Object.keys(MULTIPLIERS).join('|')}`;
  return new RegExp(
    `(?<![\\w.])(?:an?[\\s-]+(?=(?:hundred|thousand|million)\\b)|(?:${lead})\\b)(?:[\\s-]*(?:and[\\s-]+)?(?:${any})\\b)*`,
    'gi',
  );
})();
function spelledAsDigits(text) {
  return String(text).replace(NUMBER_WORDS, (phrase) => {
    let total = 0;
    let current = 0;
    for (const w of phrase.toLowerCase().split(/[\s-]+/)) {
      if (w === 'and' || !w) continue;
      if (w === 'a' || w === 'an') current = 1;
      else if (w in UNITS) current += UNITS[w];
      else if (w in TENS) current += TENS[w];
      else if (w === 'hundred') current = (current || 1) * 100;
      else {
        total += (current || 1) * MULTIPLIERS[w];
        current = 0;
      }
    }
    return String(total + current);
  });
}

/**
 * The number the speaker said for a number step: Jev picks the nearest listed option ("about 50"),
 * and a number in the words (digits or spelled out) within a factor of 1.75 of it (or the range's
 * own `tolerance`, for steps whose listed options are far apart), in range, is taken as said ("for
 * 37 users", "for thirty-seven users"). Numbers glued to letters ("27B", "128K") are sizes, not
 * counts, except for a step whose range says it takes units (`units`: "20k requests", "1.5
 * thousand tokens").
 */
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6 };
function statedNumber(range, picked, words) {
  const text = spelledAsDigits(words);
  const said = range.units
    ? [
        ...String(text).matchAll(/(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(k|m|thousand|million)?\b/gi),
      ].map(([, n, unit]) =>
        Math.round(Number(n.replace(/,/g, '')) * (SCALE[unit?.toLowerCase()] ?? 1)),
      )
    : (String(text).match(/(?<![\w.])\d[\d,]*(?!\w|\.\d)/g) ?? []).map((s) =>
        Number(s.replace(/,/g, '')),
      );
  const factor = range.tolerance ?? 1.75;
  const near = said
    .filter((n) => Number.isInteger(n) && n >= range.min && n <= range.max)
    .filter((n) => n / picked <= factor && picked / n <= factor)
    .sort((a, b) => Math.abs(Math.log(a / picked)) - Math.abs(Math.log(b / picked)));
  return near[0] ?? picked;
}

/**
 * What a concept (knowledge.json) shows besides its explanation: its own option's card ("Why
 * llama.cpp?" → the llama.cpp card) or its options side by side ("M5 Max or M5 Ultra?"), where
 * the build has them.
 */
function conceptView(concept, state, request) {
  const c = context(state);
  const optionOf = (slotId, value) => {
    const slot = SLOT(slotId);
    if (!slot?.facts || !(slot.relevant(c) || slot.isStatic(c))) return null;
    const seen = request.visible.find(
      (o) => o.slot === slotId && String(o.value) === String(value),
    );
    if (seen) return seen;
    const o = findOption(slot, c, value);
    return o ? { slot: slotId, value: o.value, label: o.label, key: keyOf(slotId, o.value) } : null;
  };
  const option = concept.option ? optionOf(concept.option.slot, concept.option.value) : null;
  const values = concept.compare
    ? concept.compare.values
        .map((v) => optionOf(concept.compare.slot, v)?.value)
        .filter((v) => v != null)
        .slice(0, BUDGET.maxCompared)
    : [];
  return {
    option,
    compare: values.length >= 2 ? { slot: concept.compare.slot, values } : null,
  };
}

/** Whether words speak of how much detail is given ("more detail", "less jargon", "simpler"). */
export function speaksOfDetail(text) {
  const said = new Set(wordsOf(text));
  return phrases
    .say('conversation.detail_words')
    .toLowerCase()
    .split('|')
    .some((w) => said.has(w.trim()));
}

export function resolveAnswers(state, answers, request, partial) {
  state = lens(state);
  const T = partial ? THRESHOLDS.partial : THRESHOLDS.final;
  const p = (a) =>
    a?.type === 'choice' && a.choice !== 'none' ? (a.probabilities?.[a.choice] ?? 0) : 0;
  const yes = (name) => (answers[name]?.noul ?? 0) >= T.yes;
  const actions = [];
  const hints = {};
  // An unaddressed utterance changes nothing; the app stays silent instead of "Sorry, I didn't catch that".
  // A borderline reading counts when the speaker clearly states a choice for the build ("They're
  // coding agents." reads like a remark, but answers a step with certainty).
  const addressedP = answers.intent_addressed?.noul ?? 1;
  const decisive =
    answers.intent_act?.choice === 'decide' &&
    p(answers.intent_act) >= T.take &&
    SLOTS.some((s) => p(answers[`slot_${s.id}`]) >= 0.95);
  const addressed = addressedP >= 0.5 || (!partial && addressedP >= 0.4 && decisive);
  if (!addressed) return { actions, hints, addressed };

  if (!partial) {
    if (yes('intent_reset')) return { actions: [{ type: 'reset' }], hints, addressed };
    if (yes('intent_undo')) return { actions: [{ type: 'undo' }], hints, addressed };
    if (yes('intent_flag')) return { actions: [{ type: 'flag' }], hints, addressed };
    // "Stop." / "Quiet please": only that; nothing else is read into the same words.
    if (yes('intent_quiet') && !yes('intent_resume'))
      return { actions: [{ type: 'voice', on: false }], hints, addressed };
    if (yes('intent_resume')) actions.push({ type: 'voice', on: true });
    if (yes('intent_repeat')) actions.push({ type: 'repeat' });
    if (yes('intent_list')) {
      const named = answers.named_slot;
      // Only a clearly named step is listed; otherwise the options of the current question.
      const slot = named?.type === 'choice' && p(named) >= T.take ? named.choice : null;
      actions.push(slot ? { type: 'list', slot } : { type: 'list' });
    }
    // Only a change of the profile is an action ("Stop." when nothing is being read out is not).
    const listing = Boolean(state.profile?.listOptions);
    if (yes('intent_cannot_see') && !listing)
      actions.push({ type: 'profile', profile: { listOptions: true } });
    else if (yes('intent_can_see') && listing)
      actions.push({ type: 'profile', profile: { listOptions: false } });
  }

  // Several models on one machine: which one this utterance is about. Adding a model ("also run
  // Qwen 27B for 50 users") or singling one out ("switch the second one to vLLM") points the
  // turn's answers at that model; removing one ("drop the second model") changes nothing else.
  let view = state;
  let asked = request.asked;
  if (!partial) {
    const act = p(answers.intent_act) >= T.take ? answers.intent_act.choice : 'decide';
    const deciding = act !== 'ask' && act !== 'compare';
    const named =
      p(answers.intent_member) >= T.take ? memberIndex(answers.intent_member.choice) : null;
    const current = memberOf(state);
    const retarget = (k) => {
      view = { ...state, dep: k, values: project(state.full, k) };
      asked = null; // the step on screen belongs to the other model
    };
    if (deciding && named != null && yes('intent_drop_member'))
      actions.push({ type: 'dropMember', member: named });
    else if (deciding && yes('intent_add_member')) {
      actions.push({ type: 'addMember' });
      retarget(Math.max(current, ...membersOf(state.full)) + 1);
    } else if (named != null && named !== current) {
      actions.push({ type: 'member', member: named });
      retarget(named);
    }
  }
  const setSlots = new Set();
  // Steps that do not apply yet are read last: a step that this utterance's other answers make
  // relevant ("the new Qwen model" opens the Qwen models) is read with the normal threshold.
  const early = (slot) => request.early?.has(slot.id);
  const ordered = [...SLOTS.filter((s) => !early(s)), ...SLOTS.filter(early)];
  let opened = null;
  for (const slot of ordered) {
    const name = `slot_${slot.id}`;
    const a = answers[name];
    if (!a) continue;
    if (slot.kind === 'boolean') {
      // A request for a suggestion counts every time it is made, not only the first time.
      if (yes(name) && (!view.values[slot.id] || slot.requestsSuggestion)) {
        actions.push({ type: 'set', slot: slot.id, value: true });
        setSlots.add(slot.id);
        const named = answers.named_slot;
        if (
          slot.requestsSuggestion &&
          named?.type === 'choice' &&
          p(named) >= T.take &&
          SLOT(named.choice)
        )
          actions.push({ type: 'suggest', slot: named.choice });
      }
      continue;
    }
    const prob = p(a);
    const mapped = request.keys[name]?.[a.choice];
    if (!mapped) continue;
    if (early(slot) && !opened) {
      const values = { ...view.values };
      for (const x of actions)
        if (x.type === 'set' && x.value !== undefined) values[x.slot] = x.value;
      opened = makeContext(values);
    }
    const threshold =
      slot.id === asked ? T.asked : early(slot) && !slot.relevant(opened) ? T.early : T.take;
    if (prob >= threshold) {
      if (mapped.unsupported) {
        if (!partial) actions.push({ type: 'unsupported', slot: slot.id });
      } else if (mapped.alias) {
        // Resolved when the turn is applied, after the other answers ("the newest one that fits").
        actions.push({ type: 'set', slot: slot.id, alias: mapped.alias });
        setSlots.add(slot.id);
      } else {
        // A number step takes the number said ("37 users"), not only the nearest listed one.
        const value = slot.range
          ? statedNumber(slot.range, mapped.value, request.text)
          : mapped.value;
        const bare = slot.assumedWhenBare?.find(
          (x) =>
            String(x.value) === String(value) &&
            x.named.test(request.text) &&
            !x.unless.test(request.text),
        );
        // Saying the machine again outright confirms an assumed one: a decision, not a no-op.
        const confirms =
          !bare &&
          view.assumed?.[slot.id] != null &&
          String(view.assumed[slot.id]) === String(value);
        if (String(value) !== String(view.values[slot.id]) || confirms) {
          // A file format said outright ("the four-bit MLX file") is a request for that file, not
          // only for its precision: refused where it cannot run, never swapped for another.
          const format = slot.derive ? findOption(slot, context(view), value)?.item?.format : null;
          const formatNamed =
            format != null && new RegExp(`\\b${format}\\b`, 'i').test(request.text);
          actions.push({
            type: 'set',
            slot: slot.id,
            value,
            ...(bare ? { assumed: bare.say } : {}),
            ...(formatNamed ? { formatNamed: true } : {}),
          });
          setSlots.add(slot.id);
        }
      }
    } else if (prob >= T.hint && !mapped.unsupported) {
      hints[slot.id] = mapped.value;
    }
  }
  // A step yields to another answered in the same utterance ("50 users" is not also 50 sessions),
  // and to the step on screen whenever that step was answered, even with an option it cannot take
  // ("Chat app." on the usage step is how to reach the local engine, not the app route).
  const answeredOnScreen = (id) =>
    id === asked &&
    (p(answers[`slot_${id}`]) >= T.asked || (answers[`slot_${id}`]?.noul ?? 0) >= T.asked);
  const yielded = new Set();
  for (const slot of SLOTS)
    if (
      setSlots.has(slot.id) &&
      slot.yieldsTo.some((id) => setSlots.has(id) || answeredOnScreen(id))
    ) {
      setSlots.delete(slot.id);
      yielded.add(slot.id);
      actions.splice(
        actions.findIndex((x) => x.type === 'set' && x.slot === slot.id),
        1,
      );
    }
  // Typed answers about how a step was spoken of (schema.json): a second answer for a step that
  // takes several, a preference rather than a must, a route compared or only mentioned rather than
  // chosen, one number heard by two steps (a split, or twin steps of different routes).
  const setOf = (id) =>
    actions.find((x) => x.type === 'set' && x.slot === id && x.value !== undefined);
  const unset = (id) => {
    const i = actions.findIndex((x) => x.type === 'set' && x.slot === id);
    if (i >= 0) actions.splice(i, 1);
    setSlots.delete(id);
  };
  const typed = (name) => (p(answers[name]) >= T.take ? answers[name].choice : null);
  let typedCompare = null;
  for (const slot of SLOTS) {
    const name = `slot_${slot.id}`;
    if (slot.multi) {
      const also = answers[`${name}_also`];
      const mapped =
        also?.type === 'choice' && p(also) >= T.take ? request.keys[name]?.[also.choice] : null;
      const first = setOf(slot.id);
      if (mapped?.value !== undefined) {
        if (first && !String(first.value).split(',').includes(String(mapped.value)))
          first.value = `${first.value},${mapped.value}`;
        else if (!first && String(mapped.value) !== String(view.values[slot.id])) {
          actions.push({ type: 'set', slot: slot.id, value: mapped.value });
          setSlots.add(slot.id);
        }
      }
    }
    if (slot.strength) {
      const a = setOf(slot.id);
      const prefer = typed(`strength_${slot.id}`) === 'prefer';
      const soft = a && slot.strength.soften?.[a.value];
      // A preference softens the answer, or moves it to the step that holds preferences
      // ("SSO would be nice" is not a requirement that excludes plans).
      if (a && prefer && slot.strength.preferSlot) {
        unset(slot.id);
        actions.push({ type: 'set', slot: slot.strength.preferSlot, value: a.value });
        setSlots.add(slot.strength.preferSlot);
      } else if (soft && prefer) a.value = soft;
    }
    const stance = slot.stance && !partial ? typed(`stance_${slot.id}`) : null;
    if (stance === 'compared' || stance === 'mentioned') {
      const said = Object.entries(answers[name]?.probabilities ?? {})
        .map(([k, prob]) => ({ prob, mapped: request.keys[name]?.[k] }))
        .filter((x) => x.mapped?.value !== undefined && x.prob >= T.hint)
        .sort((x, y) => y.prob - x.prob)
        .map((x) => String(x.mapped.value));
      unset(slot.id);
      const current = view.values[slot.id];
      const values = [...new Set([...said, ...(current != null ? [String(current)] : [])])];
      if (stance === 'compared' && values.length >= 2)
        typedCompare = { slot: slot.id, values: values.slice(0, BUDGET.maxCompared) };
    }
  }
  for (const split of CONVERSATION.splits ?? []) {
    const named = typed(`split_${split.id}`);
    const winner = split.slots.includes(named) ? named : named === 'unclear' ? split.unclear : null;
    const sets = split.slots.map(setOf).filter(Boolean);
    if (!winner || !sets.length) continue;
    const n = (sets.find((a) => a.slot === winner) ?? sets[0]).value;
    for (const a of sets) if (a.slot !== winner && Number(a.value) === Number(n)) unset(a.slot);
    if (!setOf(winner) && SLOT(winner).option(context(view), n)) {
      actions.push({ type: 'set', slot: winner, value: n });
      setSlots.add(winner);
    }
  }
  const routeNow = setOf('route')?.value ?? view.values.route;
  const routesNow = activeRoutes({
    ...view.values,
    route: routeNow,
    legs: setOf('legs')?.value ?? view.values.legs,
  });
  if (routeNow)
    for (const slot of SLOTS)
      if (slot.twin && setSlots.has(slot.id) && setSlots.has(slot.twin))
        for (const id of [slot.id, slot.twin]) if (!inRouteOf(id, routesNow)) unset(id);
  // Below-threshold readings per slot, best first: evidence for rules 4c and 11 below.
  const unsure = (slot) => {
    const a = answers[`slot_${slot.id}`];
    if (a?.type !== 'choice' || setSlots.has(slot.id) || yielded.has(slot.id)) return [];
    return (
      Object.entries(a.probabilities ?? {})
        .map(([k, prob]) => ({ k, prob, mapped: request.keys[`slot_${slot.id}`]?.[k] }))
        .filter((x) => x.mapped?.value !== undefined && x.prob >= T.hint)
        // An option that cannot be chosen (it was already explained why) is not worth asking about.
        .filter((x) => !findOption(slot, context(view), x.mapped.value)?.disabled)
        .filter((x) => String(x.mapped.value) !== String(view.values[slot.id]))
        .sort((x, y) => y.prob - x.prob)
    );
  };

  if (!partial) {
    // Conflict rules between slot answers and navigation intents. They are generic: they say how to
    // read an utterance, not what a particular phrase means.
    const top = (name) =>
      p(answers[name]) >= T.take ? { value: answers[name].choice, p: p(answers[name]) } : null;
    const act = top('intent_act')?.value ?? 'decide';
    let focus = act === 'navigate' ? top('intent_focus') : null;
    // A concept the question fits better ("What's quantization?") wins over inspecting an option;
    // a concept that is an option ("Why llama.cpp?") opens that option's card as well, unless the
    // speaker is deciding.
    const explainAnswer = top('intent_explain');
    const concept = explainAnswer ? entryOf(explainAnswer.value) : null;
    const shows =
      concept && act !== 'decide' ? conceptView(concept, state, request) : { option: null };
    const inspectCandidate = act === 'ask' ? top('intent_inspect') : null;
    const inspectAnswer =
      inspectCandidate && !(explainAnswer && explainAnswer.p > inspectCandidate.p)
        ? inspectCandidate
        : null;
    let inspected = inspectAnswer
      ? request.visible.find((o) => o.key === inspectAnswer.value)
      : (shows.option ?? null);
    let compare = null;
    if (act === 'compare') {
      const named = ['compare_first', 'compare_last']
        .map((q) => answers[q])
        .filter((a) => a?.type === 'choice' && a.choice !== 'none' && p(a) >= T.member)
        .map((a) => request.visible.find((o) => o.key === a.choice))
        .filter(Boolean);
      const first = named[0];
      if (first) {
        const values = [
          ...new Set(named.filter((o) => o.slot === first.slot).map((o) => String(o.value))),
        ];
        // "Compare it with the 8-bit": one option named, the other is what is open or decided now.
        const current =
          state.inspect?.slot === first.slot ? state.inspect.value : state.values[first.slot];
        if (values.length < 2 && current != null && String(current) !== values[0])
          values.unshift(String(current));
        const slot = SLOT(first.slot);
        const c = context(state);
        if (values.length >= 2)
          compare = {
            slot: first.slot,
            values: values.map((v) => findOption(slot, c, v)?.value ?? v),
          };
      }
      // "Compare the two machines": nothing named, so compare the options of the step meant.
      // Asked only to place a confident "compare" act, so a lower threshold (hint) applies.
      // A request for a suggestion ("which one is fastest?") is not a request to compare everything.
      const advised = actions.some((a) => a.type === 'set' && SLOT(a.slot)?.requestsSuggestion);
      const meant =
        !first && !advised && p(answers.compare_slot) >= T.hint
          ? { value: answers.compare_slot.choice }
          : null;
      if (meant) {
        const c = context(state);
        const values = optionsOf(SLOT(meant.value), c)
          .filter((o) => !o.disabled)
          .slice(0, BUDGET.maxCompared)
          .map((o) => o.value);
        if (values.length >= 2) compare = { slot: meant.value, values };
      }
    }
    // A route (or other step with a stance) said to be compared, without naming two options in a
    // way the generic compare questions caught ("an app or my own computer?").
    if (!compare && typedCompare) compare = typedCompare;
    // A concept that compares options ("Q4_K_M vs Q8?") shows them side by side.
    if (!compare && shows.compare && !inspectAnswer) compare = shows.compare;
    // 0. Navigation only counts when the speech act is navigation (see intent_act above).
    // 1. Comparing names two or more options, so it outranks inspecting one or revisiting a step.
    if (compare) inspected = focus = null;
    // 2. Inspecting and revisiting the same step: keep the more probable reading.
    if (focus && inspected && inspected.slot === focus.value) {
      if ((inspectAnswer ?? explainAnswer).p >= focus.p) focus = null;
      else inspected = null;
    }
    // 11. A topic step (`mentionSelects`) that is still open is chosen when one of its options is
    //     asked about: "What Qwen models are there?" opens the Qwen models, not the family's card.
    //     Once the step is answered, or hidden by a later choice, asking about an option opens it.
    if (inspected && SLOT(inspected.slot).mentionSelects) {
      const slot = SLOT(inspected.slot);
      if (slot.relevant(context(view)) && view.values[slot.id] == null) {
        if (!setSlots.has(slot.id)) {
          actions.push({ type: 'set', slot: slot.id, value: inspected.value });
          setSlots.add(slot.id);
        }
        inspected = null;
      }
    }
    // 3. Asking about an option, or comparing it, is not choosing it.
    const askedAbout = (a) =>
      (inspected && a.slot === inspected.slot && String(a.value) === String(inspected.value)) ||
      (compare &&
        a.slot === compare.slot &&
        compare.values.some((v) => String(v) === String(a.value)));
    for (let i = actions.length - 1; i >= 0; i--) {
      if (actions[i].type === 'set' && askedAbout(actions[i]))
        setSlots.delete(actions.splice(i, 1)[0].slot);
    }
    // 4. Revisiting a step while naming the new value is just choosing it.
    if (focus && setSlots.has(focus.value)) focus = null;
    // 4b. Revisiting or removing a decided step while naming another of its options is a
    //     replacement ("what about the 5090 instead?"), unless the speaker is asking or comparing.
    const target = top('intent_focus') ?? top('intent_clear');
    const namedAnswer = top('intent_inspect') ?? top('compare_first');
    const named = namedAnswer && request.visible.find((o) => o.key === namedAnswer.value);
    if (
      act !== 'ask' &&
      act !== 'compare' &&
      target &&
      named &&
      named.slot === target.value &&
      state.values[named.slot] != null &&
      String(state.values[named.slot]) !== String(named.value) &&
      !setSlots.has(named.slot)
    ) {
      actions.push({ type: 'set', slot: named.slot, value: named.value });
      setSlots.add(named.slot);
      focus = inspected = null;
    }
    // 5. Prefer the non-destructive reading: no clear when the same turn navigates or sets that
    //    step, and none while asking or comparing ("What engine?" is not "remove the model").
    const cleared = act === 'ask' || act === 'compare' ? null : top('intent_clear');
    // Removing one model of several is not also removing a step of the model in view.
    const dropping = actions.some((a) => a.type === 'dropMember');
    if (cleared && !dropping && !setSlots.has(cleared.value) && !focus && !inspected && !compare)
      actions.push({ type: 'clear', slot: cleared.value });
    if (focus) actions.push({ type: 'focus', slot: focus.value });
    if (inspected) actions.push({ type: 'inspect', slot: inspected.slot, value: inspected.value });
    if (compare) actions.push({ type: 'compare', ...compare });
    // 4c. Corroboration: a choice below threshold counts when the speaker is deciding and another
    //     question independently names the same option ("Qwen Next on a MacBook" → Qwen3-Next).
    if (act === 'decide') {
      const named = [top('intent_inspect'), top('compare_first')]
        .filter(Boolean)
        .map((x) => x.value);
      for (const slot of SLOTS) {
        const best = unsure(slot)[0];
        if (best && named.includes(best.k)) {
          actions.push({ type: 'set', slot: slot.id, value: best.mapped.value });
          setSlots.add(slot.id);
        }
      }
    }
    // A question about one fact of the build is answered from that fact (rules 6 and 7 yield to
    // it); a concept that fits the question better ("Why llama.cpp?") wins over the fact.
    const factAnswer = act === 'ask' ? top('intent_fact') : null;
    const fact =
      factAnswer && !(explainAnswer && explainAnswer.p > factAnswer.p)
        ? request.facts[factAnswer.value]
        : null;
    if (fact) {
      actions.push({ type: 'fact', ...fact });
      inspected = null;
      for (let i = actions.length - 1; i >= 0; i--)
        if (actions[i].type === 'inspect') actions.splice(i, 1);
    }
    // 6. A general detail request yields to a question about one specific option, fact or term,
    //    and to "go on" after being quiet (carry on talking, not "tell me more").
    const resumed = actions.some((a) => a.type === 'voice' && a.on);
    //    Only words that speak of the detail level make it one (conversation.detailWords): "I want
    //    the CPU model only" or "Well, what model?" are about the build, never "simpler" or "more".
    if (!inspected && !compare && !fact && !resumed && !concept && speaksOfDetail(request.text)) {
      if (yes('intent_more_detail')) actions.push({ type: 'detail', delta: 1 });
      else if (yes('intent_less_detail')) actions.push({ type: 'detail', delta: -1 });
    }
    // 7. Conversation: a glossary question outranks small talk. Small talk counts when it is the
    //    speech act, or when nothing in the build was chosen or navigated ("What can you do?").
    //    Chatting back is only worth it when the speaker clearly talks to the assistant; a remark
    //    to someone else in the room must not get an answer.
    const addressedP = answers.intent_addressed?.noul ?? 1;
    const actP = p(answers.intent_act);
    const social = top('intent_social');
    // A remark or question about the assistant itself ("So why did you even offer it?") counts as
    // talking to it when the speech act is clearly social, or clearly a question with recognised
    // small talk in it.
    const aimedAtAssistant =
      (act === 'social' || (act === 'ask' && social)) &&
      actP >= CONVERSATION.confidentlyAddressed &&
      addressedP >= 0.5;
    // A technical statement about the domain is talk to the assistant even when only probably
    // addressed ("I'm looking to do some inference engine hill climbing" right after "Hey").
    const onTopic =
      addressedP >= 0.5 &&
      (answers.literacy?.score ?? 0) >= CONVERSATION.onTopic.literacyFrom &&
      (act === 'decide' || act === 'ask');
    const chatty = addressedP >= CONVERSATION.confidentlyAddressed || aimedAtAssistant || onTopic;
    // The concept is explained beside the card or comparison it opened, never beside another one.
    const ownView =
      (!inspected || inspected === shows.option) && (!compare || compare === shows.compare);
    const building = actions.some((a) =>
      [
        'set',
        'unsupported',
        'clear',
        'focus',
        'inspect',
        'compare',
        'fact',
        'list',
        'addMember',
        'member',
        'dropMember',
      ].includes(a.type),
    );
    if (concept && ownView && !fact)
      actions.push({ type: 'explain', term: concept.id, why: yes('intent_explain_why') });
    // Recognised small talk is answered whether the act reads as social, a question or "other"
    // ("Can you help me with that?"); the off-topic reply is for remarks nothing recognises.
    else if (chatty && social && !building && ['social', 'ask', 'other'].includes(act))
      actions.push({ type: 'social', kind: social.value });
    // A goal the builder serves with several steps ("inference engine hill climbing") gets its own
    // answer: what the tool offers for it, and where to start.
    // Guards (conversation.guards): a typed question about the turn itself, such as actual records
    // being pasted or read out, answered with the guard's line. Nothing in it is asked for.
    for (const g of CONVERSATION.guards ?? [])
      if (yes(`guard_${g.id}`)) actions.push({ type: 'guard', id: g.id });
    const goal = top('intent_goal');
    if (goal && CONVERSATION.goals?.some((g) => g.id === goal.value))
      actions.push({ type: 'goal', kind: goal.value });
    // 8. Something said about the situation that no step captures is kept as a note.
    if (
      act === 'decide' &&
      !goal &&
      yes('intent_uncaptured') &&
      !actions.some((a) => a.type === 'profile')
    )
      actions.push({ type: 'noted', text: request.text });
    // 11. Confirmation of what the assistant just asked ("Did you mean a chat app?" "Yes.").
    if (
      state.pending?.values.length === 1 &&
      yes('intent_confirm') &&
      !setSlots.has(state.pending.slot)
    ) {
      // A confirmed mishearing is offered to the dictionary ("chatter up" → "Chat app").
      actions.push({
        type: 'set',
        slot: state.pending.slot,
        value: state.pending.values[0],
        ...(state.pending.heard ? { learn: state.pending.heard } : {}),
      });
      setSlots.add(state.pending.slot);
    }
    // 12. Unsure instead of silent: ask about the likeliest readings of a step that was not decided —
    //     two close options, or one option of the step on screen — even when other steps were
    //     decided in the same turn; failing that, an option on screen that the words sound like.
    const substantive = () => actions.some((a) => !['repeat', 'noted'].includes(a.type));
    const navigating = actions.some((a) =>
      ['focus', 'inspect', 'compare', 'fact', 'clear', 'dropMember'].includes(a.type),
    );
    if (!navigating && (act === 'decide' || act === 'other' || act === 'social')) {
      const candidates = SLOTS.map((slot) => ({ slot, top: unsure(slot) }))
        .filter((x) => x.top.length >= 2 || (x.top.length === 1 && x.slot.id === asked))
        .sort((x, y) => y.top[0].prob - x.top[0].prob)[0];
      if (candidates)
        actions.push({
          type: 'clarify',
          slot: candidates.slot.id,
          values: candidates.top.slice(0, 2).map((x) => x.mapped.value),
        });
      else if (
        !substantive() &&
        answers.sounds_like?.type === 'choice' &&
        p(answers.sounds_like) >= T.sounds
      ) {
        // Clearly the same words ("API." for "API from my code"): take it; otherwise ask.
        const heardAs = request.sounds[answers.sounds_like.choice];
        if (heardAs && p(answers.sounds_like) >= T.yes)
          actions.push({ type: 'set', slot: heardAs.slot, value: heardAs.value });
        else if (heardAs)
          actions.push({
            type: 'clarify',
            slot: heardAs.slot,
            values: [heardAs.value],
            heard: request.text,
          });
      }
    }
    // A clarifying question replaces small talk read into the same words ("Chat up." is not "hi").
    if (actions.some((a) => a.type === 'clarify'))
      for (let i = actions.length - 1; i >= 0; i--)
        if (actions[i].type === 'social') actions.splice(i, 1);
    // 9. Clearly addressed, but neither a choice, a command, nor recognised small talk: off topic.
    if (chatty && !substantive() && (act === 'other' || act === 'social'))
      actions.push({ type: 'offtopic' });
    // 10. Nothing to act on and only probably addressed: stay silent instead of "Sorry, I missed that".
    if (!actions.length && !chatty) return { actions, hints, addressed: false };
    if (answers.literacy?.type === 'score')
      actions.push({ type: 'literacy', score: answers.literacy.score });
  }
  return { actions, hints, addressed };
}

/**
 * Interpret one utterance with Jev. `ask(body)` posts a request and returns Jev's JSON. When the
 * full request would exceed the token budget, a first pass asks which slots the utterance touches
 * and the second pass only asks those (plus the step on screen).
 */
export async function interpret(state, text, vm, ask, { partial = false } = {}) {
  let request = jevRequest(state, text, vm);
  let routed = null;
  if (request.tokens > BUDGET.requestTokens) {
    const first = await ask(routeRequest(state, text));
    routed = new Set(
      SLOTS.filter(
        (s) => (first.answers?.[`route_${s.id}`]?.noul ?? 0) >= BUDGET.routeThreshold,
      ).map((s) => s.id),
    );
    if (request.asked) routed.add(request.asked);
    request = jevRequest(state, text, vm, { only: routed });
  }
  const data = await ask(request.body);
  const resolved = resolveAnswers(state, data.answers ?? {}, request, partial);
  return { ...resolved, data, request, routed: routed ? [...routed] : null };
}

/**
 * Click actions: "set:slot:value", "clear:slot", "focus:slot", "close", "reset", "undo". A step of
 * another model on the machine is named `slot@d1` ("set:users@d1:50", "focus:model@d1"): that
 * model comes into view first. "dep:d1" brings a model into view, "add" adds one, "drop:d1"
 * removes one.
 */
export function parseAction(state, action) {
  // A value may itself hold colons (an offer id such as "runpod:h100-80gb:…").
  const [verb, target, ...rest] = action.split(':');
  const raw = rest.join(':');
  const [slotId, memberName] = String(target ?? '').split('@');
  const member = memberName != null ? memberIndex(memberName) : null;
  const into = member != null && member !== memberOf(state) ? [{ type: 'member', member }] : [];
  // A tap on a step that holds several answers (must-haves, its nice-to-haves) toggles one: that
  // step stays on screen until its Next (Done), so a second answer is one more tap.
  const held = () => {
    if (!SLOT(slotId)?.multi) return [];
    const c = context({ ...state, dep: member ?? memberOf(state) });
    const id = state.focus ?? frontier(c)[0]?.id;
    return id && SLOT(id)?.multi ? [{ type: 'focus', slot: id }] : [];
  };
  if (verb === 'set') {
    const slot = SLOT(slotId);
    const opt = findOption(slot, context({ ...state, dep: member ?? memberOf(state) }), raw);
    // A way on that opens another step ("Another computer": the machine step) does what its card
    // does, said or tapped; one that answers its own step is set as any answer.
    if (opt?.transient && typeof opt.go === 'string' && !opt.go.startsWith(`set:${slotId}:`))
      return parseAction(state, opt.go);
    return [...into, { type: 'set', slot: slotId, value: opt ? opt.value : raw }, ...held()];
  }
  if (verb === 'clear') return [...into, { type: 'clear', slot: slotId }, ...held()];
  if (verb === 'focus') return [...into, { type: 'focus', slot: slotId }];
  // "skip:hostedPlan": the rail's Next link to a later step; the open steps before it are skipped.
  if (verb === 'skip') return [...into, { type: 'skip', slot: slotId }];
  // "Other … (n)" and the narrowing cards of simple mode's long lists (narrow.js).
  if (verb === 'narrow') return [{ type: 'narrow', slot: slotId, by: raw || null }];
  if (verb === 'detail') return [{ type: 'detail', delta: Number(slotId) }];
  // "explain:kv_cache" opens a concept in the Explain panel; "explain:index" lists them all.
  if (verb === 'explain')
    return [{ type: 'explain', term: target && target !== 'index' ? target : null, via: 'click' }];
  if (verb === 'dep') return [{ type: 'member', member: memberIndex(target) }];
  if (verb === 'add') return [{ type: 'addMember' }];
  if (verb === 'drop') return [{ type: 'dropMember', member: memberIndex(target) }];
  return [{ type: verb }];
}

// ---------- actions → state ----------
// The machine's answers, and the steps simple mode suggests for a machine (turns.js DEFAULTED):
// a suggestion is re-picked when the machine changes, a choice is kept (D-7).
const MACHINE_SLOTS = ['hw', 'count', 'ram'];
const REPICKED = ['recipe', 'engine'];

/** The member in view's steps that still hold the suggestion they were filled with: id → value. */
function suggestedOf(state) {
  const out = {};
  const values = lens(state).values;
  for (const id of REPICKED) {
    const v = state.suggested?.[keyFor(id, memberOf(state))];
    if (v != null && String(v) === String(values[id])) out[id] = v;
  }
  return out;
}

/** The member in view's steps the visitor skipped with a Next link (S-3): their ids. */
function skippedOf(state) {
  const k = memberOf(state);
  return (state.skipped ?? [])
    .filter((key) => keyFor(splitKey(key).id, k) === key)
    .map((key) => splitKey(key).id);
}

/**
 * The suggestions simple mode made (suggestedOf) that stand in the way of `value` for `slot`: the
 * fewest of them whose clearing lets it be chosen, or null when it is refused anyway. The visitor
 * never chose those, so a change they block switches them (S-2: "Chat app" with an engine simple
 * mode picked that has none) rather than being refused. `state` is lensed.
 */
function blockersOf(state, slot, value) {
  const ids = Object.keys(suggestedOf(state));
  for (const tried of [...ids.map((id) => [id]), ...(ids.length > 1 ? [ids] : [])]) {
    const values = { ...state.values };
    for (const id of tried) delete values[id];
    const opt = findOption(slot, context({ ...state, values }), value);
    if (opt && !opt.disabled) return tried;
  }
  return null;
}

/**
 * Whether a tap or a saying of `action` is taken on this screen: a pick whose option is not
 * refused, or is refused only for a suggestion simple mode made (blockersOf). What the page
 * suggests saying is always one of these (nav-words.js sayExample).
 */
export function accepts(state, action) {
  const set = parseAction(state, action).find((a) => a.type === 'set');
  if (!set) return true;
  const s = lens(state);
  const slot = SLOT(set.slot);
  const opt = slot && findOption(slot, context(s), set.value);
  return Boolean(opt) && (!opt.disabled || blockersOf(s, slot, set.value) != null);
}

/** The machine's answer this turn changed for the same member (its slot id), or null. */
function machineChanged(state, next, touched) {
  if (memberOf(state) !== memberOf(next)) return null;
  return (
    MACHINE_SLOTS.find(
      (id) => touched.has(id) && String(state.values[id]) !== String(next.values[id]),
    ) ?? null
  );
}

/**
 * The machine changed this turn: a version or engine simple mode suggested for the old machine is
 * cleared, so the new machine gets its own suggestion (turns.js defaulting fills it in the same
 * turn, as on the first visit) and its row, Compare, the gauge and the plan show one version. A
 * version or engine the visitor chose stays (invalidate drops it only if it no longer runs). The
 * engine suggested before comes back where it still runs (applyTurn, D-11).
 */
function repickForMachine(state, next, touched) {
  if (!machineChanged(state, next, touched)) return;
  for (const id of REPICKED) {
    const k = keyFor(id, memberOf(next));
    const v = next.suggested?.[k];
    if (touched.has(id) || v == null || String(v) !== String(next.values[id])) continue;
    delete next.values[id];
    next.suggested = { ...next.suggested };
    delete next.suggested[k];
  }
}

function invalidate(next, events) {
  for (let pass = 0; pass < 5; pass++) {
    const c = context(next);
    let dropped = false;
    for (const slot of SLOTS) {
      const v = next.values[slot.id];
      // Answers to steps of another route are parked, not dropped: switching back restores them.
      if (v == null || !slot.inRoute(c)) continue;
      // Only whether the answer is still offered: a step listed from a collection checks its ids
      // without rating every row (domain.js `offers`).
      const valid =
        (slot.relevant(c) || slot.static) && (slot.kind === 'boolean' || slot.offers(c, v));
      if (!valid) {
        delete next.values[slot.id];
        events.push({ type: 'dropped', slot: slot.id, value: v });
        dropped = true;
      }
    }
    if (!dropped) return;
  }
}

const matches = (option, match) =>
  Object.entries(match ?? {}).every(([k, v]) => String(option.item?.[k]) === String(v));

/** The owner an answer belongs to (a model's family), per the step's `belongsTo`; null if none. */
const ownerOf = (slot, c, value) =>
  slot.belongsTo ? (findOption(slot, c, value)?.item?.[slot.belongsTo.field] ?? null) : null;

/**
 * Stated preferences fill later steps ("full precision" before any version is on screen): a slot
 * with `derive` takes an enabled option matching the preference option's `match` fields, the one
 * its `derive.prefer` conditions favour (domain.js derivePick).
 * The speaker hears why when the preference was just stated or the step just became relevant.
 */
function derive(prev, next, events, explicit) {
  const setNow = new Set(events.filter((e) => e.type === 'set').map((e) => e.slot));
  for (const slot of SLOTS) {
    // A step with exactly one possible answer is answered ("only one engine runs this version").
    if (slot.autoSingle) {
      const c = context(next);
      if (!slot.relevant(c) || next.values[slot.id] != null) continue;
      const enabled = slot.options(c).filter((o) => !o.disabled);
      if (enabled.length === 1) {
        next.values[slot.id] = enabled[0].value;
        events.push({ type: 'derived', slot: slot.id, value: enabled[0].value, single: true });
      }
      continue;
    }
    if (!slot.derive) continue;
    const c = context(next);
    const prefSlot = SLOT(slot.derive.preference);
    const pref = next.values[prefSlot.id];
    // A file the speaker named that cannot run here stays refused (`declined`) until another
    // answer replaces the preference or the step is decided: no later turn swaps in another file.
    const dk = keyFor(slot.id, memberOf(next));
    const declinedFor = next.declined?.[dk];
    const named = events.find((e) => e.refused === slot.id && e.formatNamed);
    if (
      declinedFor !== undefined &&
      !named &&
      (pref == null || String(declinedFor) !== String(pref) || next.values[slot.id] != null)
    ) {
      next.declined = { ...next.declined };
      delete next.declined[dk];
    }
    if (pref == null || !slot.relevant(c)) continue;
    if (named) next.declined = { ...next.declined, [dk]: String(pref) };
    const prefOption = findOption(prefSlot, c, pref);
    const match = prefOption?.[slot.derive.match];
    const current = next.values[slot.id];
    // Choosing the step directly replaces a preference it contradicts.
    if (explicit.has(slot.id)) {
      const chosen = findOption(slot, c, current);
      if (chosen && !matches(chosen, match)) delete next.values[prefSlot.id];
      continue;
    }
    const prefChanged = setNow.has(prefSlot.id);
    if (current != null && !prefChanged) continue;
    const notify = prefChanged || !slot.relevant(context(prev));
    const candidates = slot.options(c).filter((o) => matches(o, match));
    const pick = slot.derivePick(
      c,
      candidates.filter((o) => !o.disabled),
    );
    if (!named && next.declined?.[dk] !== undefined) continue;
    if (pick && named) {
      // The file asked for cannot run here: say so (the refusal stays) and offer the other.
      events.push({
        type: 'note',
        text: phrases.say('reply.format_alternative', {
          ...c,
          because: prefOption.spoken,
          alternative: pick.spoken ?? pick.label,
        }),
      });
    } else if (pick) {
      if (String(pick.value) === String(current)) continue;
      next.values[slot.id] = pick.value;
      // The preference answers the step: a reading of it refused this turn ("the 4-bit MLX one"
      // on an NVIDIA card, for "the 4-bit version") is moot, so its note is not said.
      const refused = events.findIndex((e) => e.refused === slot.id);
      if (refused >= 0) events.splice(refused, 1);
      events.push({
        type: 'derived',
        slot: slot.id,
        value: pick.value,
        because: prefOption.spoken,
      });
    } else if (notify) {
      if (candidates.length) events.push({ type: 'note', text: candidates[0].disabled });
      else
        events.push({
          type: 'note',
          text: phrases.say('reply.derive_missing', { ...c, because: prefOption.spoken }),
        });
    }
  }
}

/**
 * The answers of a shared or imported build that the steps actually accept: each value must be
 * one of its step's options for the answers kept so far (a version only where its machine and
 * engine allow it, a number inside its range), the step must be relevant, and the option enabled.
 * Passes repeat until nothing more is accepted, so a step is judged after the answers it depends
 * on whatever their order. Answers of every member model are checked in their own projection.
 * Anything else (unknown steps, free text, values the catalog does not offer) is dropped.
 */
export function sharedBuild(full) {
  const input = full ?? {};
  let out = {};
  const map = {}; // member index in the input → index in the result
  let last = 0;
  for (const k of membersOf(input)) {
    if (k !== 0 && last + 1 >= MAX_MEMBERS) break; // at most the group's maximum
    const wanted = project(input, k);
    const kept = {};
    const banned = new Set();
    for (let changed = true; changed;) {
      changed = false;
      for (let progress = true; progress;) {
        progress = false;
        for (const slot of SLOTS) {
          const v = wanted[slot.id];
          if (kept[slot.id] !== undefined || banned.has(slot.id) || v == null || v === false)
            continue;
          if (!(typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string')) continue;
          if (typeof v === 'string' && v.length > 160) continue;
          // An answer is judged with itself present, as it is in a live build: a step that is
          // relevant because it was answered (`needs`) needs no replay of the interview. Only a
          // value the step offers is ever put into a context: an unknown one is rejected first.
          const base = makeContext({ ...kept });
          let value = sharedValue(slot, base, v);
          if (value === undefined && !slot.finalValue) {
            const known = findOption(slot, base, v);
            if (known && !known.disabled && known.value !== false && known.value != null)
              value = sharedValue(
                slot,
                makeContext({ ...kept, [slot.id]: known.value }),
                known.value,
              );
          }
          if (value === undefined) continue;
          kept[slot.id] = value;
          progress = true;
        }
      }
      // Dependent rules, judged against the final projection: an answer accepted early stays only
      // if its step still takes it once every other answer is in place (a model of another family).
      const c = makeContext({ ...kept });
      for (const slot of SLOTS) {
        if (kept[slot.id] === undefined) continue;
        const owner = ownerOf(slot, c, kept[slot.id]);
        const link = slot.belongsTo;
        const foreign =
          link &&
          kept[link.slot] != null &&
          owner != null &&
          String(owner) !== String(kept[link.slot]);
        if (foreign || sharedValue(slot, c, kept[slot.id]) === undefined) {
          delete kept[slot.id];
          banned.add(slot.id);
          changed = true;
        }
      }
    }
    // Members that hold no answer of their own (a model added and never answered) leave no gap.
    if (k !== 0 && !Object.keys(kept).some(isMemberSlot)) continue;
    const target = k === 0 ? 0 : ++last;
    map[k] = target;
    out = embed(out, target, kept);
  }
  return { values: out, map };
}

export const validShared = (full) => sharedBuild(full).values;

/** The canonical value a step takes for `v` (never the raw string), or undefined. */
function sharedValue(slot, c, v) {
  if (slot.finalValue) {
    const value = slot.finalValue(v);
    return value !== undefined && c.values.route === 'hybrid' ? value : undefined;
  }
  if (!slot.static && !slot.relevant(c)) return undefined;
  const opt = findOption(slot, c, v);
  if (!opt || opt.disabled) return undefined;
  if (opt.value === false || opt.value == null) return undefined;
  return opt.value;
}

/**
 * The assumed-hardware marks of a build that still describe its answers: the step's value is the
 * one a bare name stands for, or the example the stated kind of device brings (a gaming PC's card
 * and RAM). Anything else is a stated answer.
 */
export function validAssumed(assumed, values) {
  const out = {};
  const device = values?.device != null ? CATALOG_DEVICES.get(String(values.device)) : null;
  for (const [id, v] of Object.entries(assumed ?? {})) {
    const slot = SLOT(id);
    const example =
      slot?.assumedWhenBare?.some((x) => String(x.value) === String(v)) ||
      (device?.[id] != null && String(device[id]) === String(v));
    if (example && String(values?.[id]) === String(v)) out[id] = values[id];
  }
  return out;
}

/**
 * The refused files of a build that still hold: the step belongs to a model that is kept, it is
 * still undecided there, and the preference it was refused for is still that model's answer.
 * `map` carries the model numbers of the input to those of `values`.
 */
export function validDeclined(declined, values, map = { 0: 0 }) {
  const out = {};
  for (const [key, v] of Object.entries(declined ?? {})) {
    const { id, k } = splitKey(key);
    const slot = SLOT(id);
    const target = map[k];
    if (!slot?.derive || target === undefined || typeof v !== 'string') continue;
    const view = project(values, target);
    if (view[id] == null && String(view[slot.derive.preference]) === v) out[keyFor(id, target)] = v;
  }
  return out;
}

/** What a share link and the exported JSON carry: accepted answers, assumed ones, refused files. */
export function shareOf(state) {
  const { values, map } = sharedBuild(state.values);
  return {
    values,
    assumed: validAssumed(state.assumed, values),
    declined: validDeclined(state.declined, values, map),
    // The member in view, under the numbers `values` now carries (members are renumbered).
    dep: map[memberOf(state)] ?? 0,
  };
}

/** A shared build opened as a new turn through the engine's own checks; null when nothing holds. */
export function openBuild(state, data) {
  const { values, map } = sharedBuild(data?.values);
  if (!Object.keys(values).length) return null;
  const assumed = validAssumed(data?.assumed, values);
  const declined = validDeclined(data?.declined, values, map);
  const dep = Number.isInteger(data?.dep) ? (map[data.dep] ?? 0) : 0;
  return applyTurn({ ...state, values, assumed, declined, dep }, []).state;
}

export function applyTurn(state, actions) {
  state = lens(state);
  let next = {
    ...state,
    values: { ...state.values },
    past: state.past,
    hints: {},
    notes: state.notes ?? [],
    pending: null, // a "Did you mean …?" only stays open for the next turn
    offerNow: null, // the route switch offered with this turn's shortlist (ROUTE_OFFERS)
  };
  const events = [];
  // The same action can arrive more than once in a turn (each partial transcript re-reads the
  // utterance; the final pass reads it again): apply it once.
  const queue = [...new Map(actions.map((a) => [JSON.stringify(a), a])).values()];
  const before = JSON.stringify(state.full);
  /** Bring member k (another model on the machine) into view; the one in view is written back. */
  const switchTo = (k) => {
    next.full = embed(next.full, memberOf(next), next.values);
    next.dep = k;
    next.values = project(next.full, k);
  };
  let navigated = false;
  const explicit = new Set(); // slots the speaker set directly this turn
  const touched = new Set(); // slots set this turn, directly or by a side effect
  const deferredClears = [];
  const deferredAliases = []; // "the newest one that fits": resolved once this turn's other answers apply
  // Steps skipped with the rail's Next link, by member key (S-3); answering one or going back to it
  // brings it back. A step with answers another answer locked on (health data's BAA among the
  // must-haves) is not skipped: those answers are its answer, set and acknowledged by name (D3).
  const skip = (ids) => {
    const c = context(next);
    const locked = ids.filter((id) => SLOT(id)?.locked(c).length);
    queue.unshift(
      ...locked.map((id) => ({ type: 'set', slot: id, value: SLOT(id).locked(c).join(',') })),
    );
    const rest = ids.filter((id) => !locked.includes(id));
    if (!rest.length) return;
    const keys = rest.map((id) => keyFor(id, memberOf(next)));
    next.skipped = [...new Set([...(next.skipped ?? []), ...keys])];
    events.push({ type: 'skip', slots: rest });
  };
  const unskip = (id) => {
    const key = keyFor(id, memberOf(next));
    if (next.skipped?.includes(key)) next.skipped = next.skipped.filter((k) => k !== key);
  };

  const drain = () => {
    while (queue.length) {
      const a = queue.shift();
      const c = context(next);
      if (a.type === 'reset') {
        // Start over lands on the same first screen as a fresh visit (QA 33): the literacy guess
        // from clicks starts again too; what the person set themselves (detail, mute) stays.
        next = {
          ...initialState(),
          full: {},
          detailOverride: state.detailOverride,
          profile: state.profile ?? initialState().profile,
          muted: state.muted,
        };
        events.push(a);
      } else if (a.type === 'undo') {
        if (next.past.length) {
          // The model in view stays in view if it still exists after undoing.
          const full = { ...next.past.at(-1) };
          const k = membersOf(full).includes(memberOf(next)) ? memberOf(next) : 0;
          next.full = full;
          next.dep = k;
          next.values = project(full, k);
          next.past = next.past.slice(0, -1);
          const pa = next.pastAssumed ?? [];
          const pd = next.pastDeclined ?? [];
          const parallel = pa.length === next.past.length + 1 && pd.length === next.past.length + 1;
          next.assumed = parallel ? pa.at(-1) : {};
          next.declined = parallel ? pd.at(-1) : {};
          next.pastAssumed = parallel ? pa.slice(0, -1) : [];
          next.pastDeclined = parallel ? pd.slice(0, -1) : [];
          const steps = next.pastSteps?.at(-1);
          next.suggested = steps?.suggested ?? {};
          next.skipped = steps?.skipped ?? [];
          next.pastSteps = next.pastSteps?.slice(0, -1) ?? [];
          events.push(a);
        } else events.push({ type: 'note', text: phrases.say('reply.nothing_to_undo') });
        next.focus = next.inspect = next.compare = next.narrow = null;
        navigated = true;
      } else if (a.type === 'set') {
        const slot = SLOT(a.slot);
        // An option's side effect never overrides what the speaker said explicitly in the same turn;
        // a transient option's effect on its own step is that answer (RAM "Not sure": a typical amount).
        if (a.fromEffect && explicit.has(a.slot) && a.cause !== a.slot) continue;
        if (a.alias !== undefined) {
          deferredAliases.push(a);
          continue;
        }
        // A step that depends on other answers can only be set once it applies.
        if (!slot.static && !slot.relevant(c)) {
          events.push({ type: 'invalid', slot: a.slot, value: a.value });
          continue;
        }
        // The machine changed and simple mode picks the engine again (D-11): the engine the build
        // had (suggested, the only one, or chosen) stays where it still runs this version here;
        // where it doesn't, the switch is said, with why.
        const machine = a.defaulted && a.slot === 'engine' && machineChanged(state, next, touched);
        const was = machine ? state.values.engine : null;
        if (was != null && String(was) !== String(a.value)) {
          const old = findOption(slot, c, was);
          if (old && !old.disabled) {
            queue.unshift({ ...a, value: was });
            continue;
          }
          events.push({ type: 'repick', slot: a.slot, was, for: machine, why: old?.disabled });
        }
        const opt = findOption(slot, c, a.value);
        // An earlier answer's side effects still waiting in the queue (a pick's model and version)
        // decide what this answer may be: judge it again once they apply, so an engine picked for
        // the new version is not refused against the version it replaces.
        if ((!opt || opt.disabled) && !a.fromEffect && queue.some((x) => x.fromEffect)) {
          queue.push(a);
          continue;
        }
        if (!opt) {
          events.push({ type: 'invalid', slot: a.slot, value: a.value });
          continue;
        }
        if (opt.disabled) {
          // Refused only for a step simple mode filled in itself: that step is cleared, said so,
          // and picked again for the new answer (turns.js defaulting), never a dead end (S-2).
          const blockers = a.fromEffect ? null : blockersOf(next, slot, a.value);
          if (blockers) {
            for (const id of blockers) {
              events.push({ type: 'repick', slot: id, was: next.values[id], for: a.slot });
              delete next.values[id];
              next.suggested = { ...next.suggested };
              delete next.suggested[keyFor(id, memberOf(next))];
            }
            queue.unshift(a);
            continue;
          }
          events.push({
            type: 'note',
            text: opt.disabled,
            refused: a.slot,
            ...(a.formatNamed ? { formatNamed: true } : {}),
          });
          continue;
        }
        // Already set to this value in this turn (e.g. an alias resolving to the value just set).
        if (touched.has(a.slot) && String(next.values[a.slot]) === String(opt.value)) continue;
        if (!a.fromEffect) explicit.add(a.slot);
        if (!a.fromEffect && slot.literacy != null)
          next.literacy = 0.5 * next.literacy + 0.5 * slot.literacy;
        if (slot.kind === 'choice')
          queue.push(
            ...slot.effects(c, opt).map((x) => ({ ...x, fromEffect: true, cause: a.slot })),
          );
        // An option's note is information (the rail marks it so).
        if (opt.note) events.push({ type: 'note', text: opt.note, info: true });
        if (opt.screenNote)
          events.push({ type: 'note', text: opt.screenNote, screen: true, info: true });
        if (!opt.transient) {
          next.values[a.slot] = opt.value;
          // A default is the suggestion for this machine; any other answer is the visitor's (D-7).
          const sk = keyFor(a.slot, memberOf(next));
          if (a.defaulted) next.suggested = { ...next.suggested, [sk]: opt.value };
          else if (next.suggested?.[sk] != null) {
            next.suggested = { ...next.suggested };
            delete next.suggested[sk];
          }
          touched.add(a.slot);
          unskip(a.slot);
          // A bare name ("a MacBook") picks an example machine, said so and marked until stated;
          // so does a kind of device (a gaming PC's card and RAM), whose own note says it.
          if (a.assumed) {
            next.assumed = { ...next.assumed, [a.slot]: opt.value };
            if (typeof a.assumed === 'string')
              events.push({ type: 'note', text: phrases.say(a.assumed), info: true });
          } else if (next.assumed?.[a.slot] != null) {
            next.assumed = { ...next.assumed };
            delete next.assumed[a.slot];
          }
          events.push({
            type: 'set',
            slot: a.slot,
            value: opt.value,
            ...(a.cause ? { cause: a.cause } : {}),
          });
          if (a.learn)
            events.push({
              type: 'learn',
              heard: a.learn,
              slot: a.slot,
              value: opt.value,
              label: opt.label,
            });
          queue.push(
            ...slot
              .onSet(c, opt.value)
              .filter((x) => next.values[x.slot] == null)
              .map((x) => ({ ...x, fromEffect: true })),
          );
        }
        if (next.focus === a.slot) next.focus = null;
      } else if (a.type === 'clear') {
        deferredClears.push(a); // applied after every set and side effect of this turn
      } else if (a.type === 'focus') {
        next.focus = a.slot;
        unskip(a.slot);
        next.inspect = next.compare = null;
        events.push(a);
        navigated = true;
      } else if (a.type === 'inspect') {
        next.inspect = { slot: a.slot, value: a.value };
        next.compare = null;
        events.push(a);
        navigated = true;
      } else if (a.type === 'compare') {
        // Numbered, so the comparison view opens again when the same options are asked again.
        next.compared = (state.compared ?? 0) + 1;
        next.compare = { slot: a.slot, values: a.values, n: next.compared };
        next.inspect = null;
        events.push(a);
        navigated = true;
      } else if (a.type === 'narrow') {
        next.narrow = narrowNext(next.narrow, a.slot, a.by, narrowsOffers(SLOT(a.slot), c));
        events.push(a);
        navigated = true;
      } else if (a.type === 'close') {
        // Done on a step that takes several answers with none taken (its Next link, "done"): it is
        // skipped, not asked again (S-3); with answers taken, they are acknowledged.
        const now = next.focus ?? frontier(c)[0]?.id;
        const done = !next.inspect && !next.compare && !next.explain && SLOT(now)?.multi;
        next.narrow = null;
        next.inspect = next.compare = next.focus = next.explain = null;
        if (done && frontier(context(next)).some((s) => s.id === now)) skip([now]);
        else if (done && c.values[now] != null && c.values[now] !== '')
          events.push({ type: 'finished', slot: now });
        navigated = true;
      } else if (a.type === 'skip') {
        // The rail's Next link past the question on screen to a later one (S-3): the open steps
        // before it are skipped, so the voice, the step bar and the examples follow the screen.
        const open = frontier(c).map((s) => s.id);
        const at = open.indexOf(a.slot);
        if (at > 0) skip(open.slice(0, at));
        next.narrow = null;
        next.inspect = next.compare = next.focus = null;
        navigated = true;
      } else if (a.type === 'explain') {
        // The Explain panel shows the concept (or the index of concepts) until closed.
        next.explain = { id: a.term ?? null };
        events.push(a);
        navigated = true;
      } else if (a.type === 'guard') {
        events.push({
          type: 'note',
          text: prompt(CONVERSATION.guards.find((g) => g.id === a.id).say, context(next)),
        });
      } else if (a.type === 'unsupported') {
        events.push({ type: 'note', text: SLOT(a.slot).unsupported.say(c) });
      } else if (a.type === 'literacy') {
        next.literacy = 0.5 * next.literacy + 0.5 * a.score;
      } else if (a.type === 'detail') {
        next.detailOverride = Math.max(1, Math.min(5, detailOf(next) + a.delta));
        events.push(a);
      } else if (a.type === 'profile') {
        next.profile = { ...(next.profile ?? initialState().profile), ...a.profile };
        events.push(a);
      } else if (a.type === 'voice') {
        next.muted = !a.on;
        events.push(a);
      } else if (a.type === 'noted') {
        next.notes = [...next.notes, a.text].slice(-CONVERSATION.maxNotes);
        events.push(a);
      } else if (a.type === 'clarify') {
        next.pending = { slot: a.slot, values: a.values, heard: a.heard ?? null };
        next.focus = a.slot; // its options on screen, and the lower on-screen threshold applies
        events.push(a);
        navigated = true;
      } else if (a.type === 'addMember') {
        // Another model on the same machine: a new member comes into view, its steps open.
        const ks = membersOf(fullValues(next));
        if (ks.length >= MAX_MEMBERS) {
          events.push({
            type: 'note',
            text: phrases.say('reply.member.full', { max: MAX_MEMBERS }),
          });
          continue;
        }
        const k = Math.max(memberOf(next), ...ks) + 1;
        switchTo(k);
        next.focus = next.inspect = next.compare = null;
        events.push({ type: 'addMember', member: k });
        navigated = true;
      } else if (a.type === 'member') {
        if (a.member === memberOf(next) || !membersOf(fullValues(next)).includes(a.member))
          continue;
        switchTo(a.member);
        next.focus = next.inspect = next.compare = null;
        events.push(a);
        navigated = true;
      } else if (a.type === 'dropMember') {
        const full = fullValues(next);
        const cur = memberOf(next);
        const ks = [...new Set([...membersOf(full), cur])];
        if (!ks.includes(a.member)) continue;
        if (ks.length < 2) {
          events.push({ type: 'note', text: phrases.say('reply.member.only') });
          continue;
        }
        const name = c.members.find((m) => m.index === a.member)?.name ?? null;
        const k = cur === a.member ? Math.max(0, cur - 1) : cur > a.member ? cur - 1 : cur;
        next.full = removeMember(full, a.member);
        // Keep each model's refusals, suggestions and skipped steps with its answers.
        next.declined = removeMember(next.declined ?? {}, a.member);
        next.suggested = removeMember(next.suggested ?? {}, a.member);
        const skipped = Object.fromEntries((next.skipped ?? []).map((key) => [key, true]));
        next.skipped = Object.keys(removeMember(skipped, a.member));
        next.dep = k;
        next.values = project(next.full, k);
        next.focus = next.inspect = next.compare = null;
        events.push({ type: 'dropMember', member: a.member, name });
        navigated = true;
      } else {
        events.push(a); // flag, repeat: handled by the app; social, explain, offtopic: narration
      }
    }
  };
  drain();
  for (const a of deferredAliases) {
    const alias = SLOT(a.slot)
      .aliases(context(next))
      .find((x) => x.value === a.alias);
    if (alias?.resolve == null) continue;
    queue.push({ type: 'set', slot: a.slot, value: alias.resolve });
    // An alias that corrects the speaker (a MacBook Pro "with an Ultra chip") says so once.
    const once = `alias:${a.slot}:${a.alias}`;
    if (alias.say && !(next.told ?? []).includes(once)) {
      events.push({ type: 'note', text: alias.say, info: true });
      next.told = [...(next.told ?? []), once];
    }
  }
  drain();
  repickForMachine(state, next, touched);
  // Prefer the non-destructive reading: never remove a step that this same turn set.
  for (const a of deferredClears) {
    if (touched.has(a.slot) || next.values[a.slot] == null) continue;
    delete next.values[a.slot];
    events.push(a);
  }

  // An answer that belongs to another step's answer (a model to its family): a family set this
  // turn drops a model of another family, unless this turn chose that model, which then sets it.
  for (const slot of SLOTS) {
    const link = slot.belongsTo;
    const v = next.values[slot.id];
    const owner = link && next.values[link.slot];
    if (!link || v == null || owner == null || !touched.has(link.slot)) continue;
    const own = ownerOf(slot, context(next), v);
    if (own == null || String(own) === String(owner)) continue;
    if (explicit.has(slot.id)) next.values[link.slot] = own;
    else {
      delete next.values[slot.id];
      events.push({ type: 'dropped', slot: slot.id, value: v });
    }
  }

  // A change to the shared steps (another machine) can leave another model's answers invalid.
  const cur = memberOf(next);
  for (const k of membersOf(fullValues(next)))
    if (k !== cur) {
      switchTo(k);
      invalidate(next, events);
    }
  if (memberOf(next) !== cur) switchTo(cur);
  invalidate(next, events);
  derive(state, next, events, explicit);
  invalidate(next, events);
  // "Best quality." both set the preference (which derived the version) and half-matched a version:
  // the step is decided now, so asking about it again is moot.
  const moot = events.findIndex(
    (e) => e.type === 'clarify' && events.some((d) => d.type === 'derived' && d.slot === e.slot),
  );
  if (moot >= 0) {
    const [dropped] = events.splice(moot, 1);
    next.pending = null;
    if (next.focus === dropped.slot) next.focus = null;
    navigated = actions.some((a) =>
      [
        'undo',
        'focus',
        'inspect',
        'compare',
        'close',
        'addMember',
        'member',
        'dropMember',
      ].includes(a.type),
    );
  }
  // Leeway: count consecutive off-topic turns; anything on topic resets the count.
  const onTopic = events.some(
    (e) => !['offtopic', 'repeat', 'dropped', 'invalid'].includes(e.type),
  );
  if (events.some((e) => e.type === 'offtopic')) next.offTopic = (state.offTopic ?? 0) + 1;
  else if (onTopic) next.offTopic = 0;
  next.values = fullValues(next);
  delete next.full;
  if (!next.dep) delete next.dep;
  const changed = JSON.stringify(next.values) !== before;
  // A decision is more than values: which answers were only assumed and which files were refused.
  const provenance = (s) => JSON.stringify([s.assumed ?? {}, s.declined ?? {}]);
  if (
    (changed || provenance(next) !== provenance(state)) &&
    !events.some((e) => e.type === 'undo' || e.type === 'reset')
  ) {
    next.past = [...state.past, JSON.parse(before)].slice(-20);
    // Provenance travels with the values it describes, so undo restores both.
    next.pastAssumed = [...(state.pastAssumed ?? []), state.assumed ?? {}].slice(-20);
    next.pastDeclined = [...(state.pastDeclined ?? []), state.declined ?? {}].slice(-20);
    const steps = { suggested: state.suggested, skipped: state.skipped };
    next.pastSteps = [...(state.pastSteps ?? []), steps].slice(-20);
  }
  // Revisit / inspect / compare views are transient: any decision that changes the build closes them.
  if (changed && !navigated)
    next.focus = next.inspect = next.compare = next.explain = next.narrow = null;
  // Loop breaker: turns in a row that changed nothing (no decision, no view, no answer to a
  // question) count up, so the next question can be asked differently (conversation.stall).
  // "Say that again" neither helps nor stalls.
  const answered = events.some((e) => PROGRESS.has(e.type));
  if (!events.length || !events.every((e) => e.type === 'repeat'))
    next.stalled = changed || navigated || answered ? 0 : (state.stalled ?? 0) + 1;
  // Lines said once per conversation (the honest scope line), when their condition first holds.
  for (const id of onceDue(context(next), next.told ?? [])) {
    events.push({ type: 'once', id });
    next.told = [...(next.told ?? []), id];
  }
  // Another route is offered once per conversation (N-3), with the first shortlist that has an
  // offer (ROUTE_OFFERS), never inside a split; "say that again" says it again.
  if (events.length && events.every((e) => e.type === 'repeat'))
    next.offerNow = state.offerNow ?? null;
  else if (!(next.told ?? []).includes(ROUTE_OFFER)) {
    const nc = context(next);
    const offer = nc.route === 'hybrid' ? null : ROUTE_OFFERS[frontier(nc)[0]?.id];
    if (offer) {
      next.offerNow = offer;
      next.told = [...(next.told ?? []), ROUTE_OFFER];
    }
  }
  return { state: next, events, changed };
}

// ---------- narration ----------
/**
 * The turn the words are for (template.js picks a phrase's wording by it): the question on screen
 * when the turn starts, and the turn's number. Every word of a turn is keyed to it, so what else
 * was said or worked out first (another render, a speculated turn) never changes the wording.
 */
export const momentOf = (state, turn) => ({
  question: frontier(context(state))[0]?.id ?? '',
  turn,
});

/**
 * The reply for a turn, composed from phrase templates: { text, voice, choices }. `text` is the
 * reply on screen; `voice` what the voice says of it (speech.js voiceOf: an acknowledgement, one
 * fact, the question, and the rest kept for "tell me more"); `choices` what it offers to tap. `turn`
 * is the turn's number (momentOf): the same turn always says the same words. `heard`: the turn was
 * words to understand; a click that decides nothing (Next) is never "Sorry, I missed that", only
 * what is now in front.
 */
export function narrate(prev, next, events, { turn = 0, heard = true } = {}) {
  return replying(momentOf(prev, turn), () => replyOf(prev, next, events, heard));
}

/** `fn`'s reply worded for the turn `at`, a list naming at most MAX_LIST_ITEMS items. */
const replying = (at, fn) => phrases.within(at, () => phrases.replying(MAX_LIST_ITEMS, fn));

/**
 * What a panel brought in front with no turn (its Next or Back link) says: its own question, as
 * narrate's { text, voice }.
 */
export function questionOf(state, slot, { turn = 0 } = {}) {
  return replying(momentOf(state, turn), () => {
    const ask = () => (SLOT(slot) ? askOf(SLOT(slot), context(state)) : '');
    const parts = [
      { role: 'question', text: ask(), voice: () => phrases.voiced(ask), multi: multiOf(slot) },
    ];
    return { text: parts[0].text, voice: voiceOf(parts) };
  });
}

/**
 * What Undo or Redo says (`redo`): the answers it took back or put back, by their spoken names
 * (at most three), then the question now in front, as narrate's { text, voice }. `from` is the
 * build before, `to` after.
 */
export function historyReply(from, to, { redo = false, turn = 0 } = {}) {
  return replying(momentOf(to, turn), () => {
    const a = context(from);
    const b = context(to);
    // Undo names what `from` had and `to` lacks; Redo what `to` has that `from` lacked.
    const [had, has] = redo ? [b, a] : [a, b];
    const items = SLOTS.filter(
      (s) =>
        had.values[s.id] != null &&
        had.values[s.id] !== false &&
        String(had.values[s.id]) !== String(has.values[s.id]) &&
        s.relevant(had),
    )
      .map((s) => findOption(s, had, had.values[s.id])?.spoken)
      .filter(Boolean);
    const say = (key) => phrases.say(key, { items: items.slice(0, 3) }, { detail: b.detail });
    const lead = () =>
      items.length ? say(redo ? 'reply.redone' : 'reply.undone') : say('reply.undo');
    const open = frontier(b)[0];
    const ask = () => (open ? askOf(open, b) : '');
    const parts = [{ role: 'lead', text: lead(), voice: () => phrases.voiced(lead) }];
    if (open)
      parts.push({
        role: 'question',
        text: ask(),
        voice: () => phrases.voiced(ask),
        multi: multiOf(open.id),
      });
    return { text: parts.map((p) => p.text).join(' '), voice: voiceOf(parts) };
  });
}

/**
 * A step's question as asked: in a split between two ways, a question for one part says which
 * part it is for (S-4: "This is for restricted data on your own server. Which model …?"), and one
 * that every part shares says so (S-2: "This is for both parts. How much will it be used?").
 */
function askOf(slot, c) {
  const question = slot.question?.(c) ?? '';
  const leg = question ? legOf(slot, c) : null;
  if (!leg) return question;
  if (leg.shared)
    return phrases.say(leg.shared === 2 ? 'ask.leg.both' : 'ask.leg.all', {
      n: leg.shared,
      question,
    });
  return phrases.say('ask.leg', { item: leg, question }, { detail: c.detail });
}

// The hosted parts of a split pick their own option (schema `routes`); the local build's steps
// (the models on the machine, the setups that serve them) are the own-equipment part's.
const OWN_LEG_ROUTES = new Set(['own_server', 'own_device']);
const ownLegStep = (id) => isMemberSlot(id) || id === 'solutions';
/**
 * The part of a split (context `legs`) step `slot` is asked for, { shared: n } for a step of
 * n parts' routes at once (the use preset sets each part's numbers), or null.
 */
function legOf(slot, c) {
  if (c.route !== 'hybrid' || !(c.legs?.length >= 2)) return null;
  const routes = routedOf(slot.id);
  const parts = routes ? c.legs.filter((l) => routes.includes(l.route)) : [];
  if (parts.length > 1 && !ownLegStep(slot.id)) return { shared: parts.length };
  if (parts.length) return parts[0];
  return ownLegStep(slot.id) ? (c.legs.find((l) => OWN_LEG_ROUTES.has(l.route)) ?? null) : null;
}

/**
 * The finished plan in one line for the voice: a summary of its own kind (N-1), within the voice's
 * caps (speech.js capFaults) and MAX_RESULT_NUMBERS numbers. An app plan says its price, whether chats train
 * its models and its limits; an API its cost at your use and its score; a hosted model its cost at
 * your use and its speed; a rented GPU its hourly and monthly price and its speed; a server to buy
 * or your own server its speed each with every session busy and its price; a machine of yours its
 * speed, fit and price. The price is the plan's headline (c.headline, as the band and the plan say
 * it) when there is one. Each wording that fits is one line, longest first (the voice takes the
 * longest that leaves room for a cue it owes, speech.js voiceOf); '' when the plan has no such
 * line (it won't work as asked). The screen keeps the whole written reply.
 */
function resultOf(c) {
  if (c.capacityFailure) return '';
  const say = (key, scope = {}) => phrases.say(`voice.result.${key}`, { ...c, ...scope });
  const x = c.candidate;
  // The option's name as said ("NVIDIA DGX Spark": the voice never says "(128GB)").
  const name = (x?.spoken ?? x?.title ?? '').replace(/\s*\([^()]*\)/g, '');
  const own = c.chosen?.tps != null;
  const headline = c.headline?.spoken || null;
  const tpsFact = x?.facts?.find((f) => f.key === 'tps' && Number.isFinite(f.value));
  const tps = x?.figures?.perStreamTps ?? x?.throughput?.perStreamTps ?? tpsFact?.value;
  const speed = tpsFact
    ? say(tpsFact.status === 'estimated' ? 'speed.est' : 'speed.measured', { tps })
    : say('speed.none');
  const amount = x?.monthlyCost?.amount ?? null;
  // A cost that depends on the stated use (requests a day): said as at your use.
  const atUse = () =>
    headline ??
    (amount === 0
      ? say('cost.free')
      : amount != null
        ? say('cost.at_use', { usd: amount })
        : say('cost.unknown'));
  let wordings;
  if (c.route === 'hybrid') {
    const total = c.hybridTotal;
    const price =
      headline ??
      (total?.amount != null
        ? say(total.partial ? 'price.known' : 'price.together', { usd: total.amount })
        : '');
    wordings = [[say('what.hybrid'), price]];
  } else if (x?.kind === 'plan') {
    const price =
      headline ??
      (amount === 0
        ? say('cost.free')
        : amount != null
          ? say('cost.list', { usd: amount })
          : say('cost.unknown'));
    const p = x.privacy;
    const training =
      p?.businessNoTraining === true
        ? 'off'
        : ['on', 'off', 'user_choice'].includes(p?.trainingDefault)
          ? p.trainingDefault
          : 'unknown';
    // A published "unlimited" (ChatGPT's text chats) is said as the plan page says it, never as
    // "a numeric limit" (D-2).
    const caps = x.limits?.caps?.value;
    const limits =
      caps != null
        ? /^unlimited\b/i.test(String(caps))
          ? 'unlimited'
          : 'caps'
        : x.limits?.said?.value
          ? 'words'
          : 'none';
    wordings = [
      [name, price, say(`training.${training}`), say(`limits.${limits}`, { caps })],
      [name, price, say(`training.${training}`)],
      [name, price],
    ];
  } else if (x?.kind === 'api') {
    const s = x.quality?.score;
    const task = x.quality?.task?.label?.toLowerCase() ?? '';
    const score = s
      ? say(s.vendor ? 'score.vendor' : 'score.independent', {
          score: s.text,
          // A benchmark as a sentence names it ("LMArena's text leaderboard", N-3).
          bench: phrases.has(`bench.said.${s.name}`)
            ? phrases.say(`bench.said.${s.name}`, {})
            : s.name,
        })
      : say(task ? 'score.none' : 'score.none_any', { task });
    wordings = [
      [name, atUse(), score],
      [name, atUse()],
    ];
  } else if (x?.kind === 'endpoint') {
    wordings = [
      [say('what.endpoint', { provider: x.spoken }), atUse(), speed],
      [x.spoken, atUse(), speed],
      [x.spoken, atUse()],
    ];
  } else if (x?.kind === 'rental') {
    const [, n, gpu] = /(\d+)\s*×\s*(.+)$/.exec(x.title) ?? [];
    const what = gpu
      ? say(Number(n) === 1 ? 'what.rental_one' : 'what.rental', { n, gpu, vendor: x.vendor })
      : x.spoken;
    const monthly = headline ?? (amount != null ? say('cost.at_hours', { usd: amount }) : '');
    // Its hourly price, then the month at your hours (the headline's words when there is one).
    const hourly =
      x.hourly?.amount != null && monthly
        ? `${say('cost.hour', { hourly: x.hourly.amount })}, ${monthly}`
        : monthly;
    wordings = [
      [what, hourly, speed],
      [what, monthly, speed],
      [what, monthly],
    ];
  } else if (x?.kind === 'system') {
    const price =
      headline ??
      (x.upfront?.amount != null && amount != null
        ? say('cost.upfront_month', { upfront: x.upfront.amount, usd: amount })
        : x.upfront?.amount != null
          ? say('cost.upfront', { usd: x.upfront.amount })
          : amount != null
            ? say('cost.month', { usd: amount })
            : say('cost.unknown'));
    const each = Number.isFinite(tps) ? say('speed.each', { tps }) : speed;
    wordings = [
      [name, each, price],
      [name, price],
    ];
  } else if (x) {
    wordings = [[name, speed, atUse()]];
  } else {
    if (!own) return '';
    const what = [say('what.local'), say('what.local_short')];
    const fit = say(`fit.${c.chosen.fit}`);
    const own1 = say(c.serverRoute ? 'speed.each' : 'speed.est', { tps: c.chosen.tps });
    const p = c.hwPrice;
    const price =
      headline ??
      (p?.priceUsd != null ? say(`price.${p.priceScope}`, { usd: p.priceUsd }) : say('price.none'));
    wordings = [
      [what[0], own1, fit, price],
      [what[1], own1, fit, price],
      [what[1], own1, price],
      // A server's price says two figures (up front, energy): its speed said shorter, else none.
      [what[1], say('speed.short', { tps: c.chosen.tps }), price],
      [what[1], price],
    ];
  }
  return wordings
    .map(([w, ...rest]) => `${w}: ${rest.filter(Boolean).join('; ')}.`)
    .filter((l) => !capFaults(l).length && numbersIn(l) <= MAX_RESULT_NUMBERS)
    .join('\n');
}

/** Whether step `id` takes several answers (the voice then says how to finish, speech.js). */
const multiOf = (id) => Boolean(SLOT(id)?.multi);

function replyOf(prev, next, events, heard = true) {
  const pc = context(prev);
  const c = context(next);
  const say = (key, scope = {}) => phrases.say(key, { ...c, ...scope }, { detail: c.detail });
  // The reply's parts in order, each with its role in what the voice says (speech.js voiceOf) and
  // its words: `make` works them out for the screen now, and `said` for the voice (by default
  // `make` again, with the voice.* phrases).
  const parts = [];
  // `own`: more about the part (`multi`: a question that takes several answers).
  const put = (role, make, said = () => phrases.voiced(make), own = {}) => {
    const text = make();
    if (text) parts.push({ role, text, voice: said, ...own });
  };
  // A concept explained is said in plain words whatever the screen's level: its spoken wording
  // (voice.explain.<id>), else its short text; asked why, the build's own reasons first. The
  // written reply keeps to the short text too: the Explain panel on screen shows the level's.
  const plain = c.detail > 2 ? { ...c, detail: 2 } : c;
  const explainPart = (id, opts) =>
    put(
      'answer',
      () => explainSay(id, plain, opts),
      opts.why
        ? undefined
        : () =>
            phrases.has(`voice.explain.${id}`)
              ? phrases.voiced(() => say(`voice.explain.${id}`))
              : (entryOf(id)?.short ?? ''),
    );
  // Which model on the machine this turn is about, before what was decided for it.
  for (const e of events) {
    const member = (k) => c.members.find((m) => m.index === k);
    if (e.type === 'addMember')
      put('lead', () => say('reply.member.added', { ordinal: e.member + 1 }));
    if (e.type === 'member' && member(e.member)?.name)
      put('lead', () =>
        say('reply.member.focus', { ordinal: e.member + 1, name: member(e.member).name }),
      );
    if (e.type === 'dropMember')
      put('lead', () => say('reply.member.removed', { name: e.name ?? say('members.new') }));
  }
  // Acknowledge what was decided, except steps that another answer in this turn made moot, and a
  // preference whose step was chosen in the same turn (the chosen version already says it).
  const setNow = new Set(events.filter((e) => e.type === 'set').map((e) => e.slot));
  const covered = new Set(
    SLOTS.filter((s) => s.derive && setNow.has(s.id)).map((s) => s.derive.preference),
  );
  // One acknowledgement per step: its final value this turn. An answer's side effects are not
  // acknowledged again: an acknowledged answer speaks for them ("writing and emails" also sets what
  // it is for), and an answer that is not kept (a suggested build) is acknowledged by its first.
  const lastSet = new Map(events.filter((e) => e.type === 'set').map((e) => [e.slot, e]));
  // A step simple mode picked itself, switched for this answer (S-2): said with the answer, in
  // place of its acknowledgement ("For a chat app, I switched MLX to LM Studio."), and not again
  // as the only option left.
  const repicks = events.filter((e) => e.type === 'repick');
  const repicked = new Set(repicks.map((e) => e.slot));
  const spoke = new Set(repicks.map((e) => e.for));
  // Every pick is acknowledged (N-1): an answer that stands for a value of its own step ("not
  // sure": 32 GB assumed) by its note, below; a step is moot only when another answer of the
  // same turn made it so, never the one picked alone (a context size that reopens the version).
  const sets = [...lastSet.values()].filter((e) => {
    const keep =
      SLOT(e.slot).ack &&
      !repicks.some((r) => r.for === e.slot) &&
      !repicked.has(e.slot) &&
      !(e.cause && SLOT(e.cause).ack && lastSet.has(e.cause)) &&
      !(e.cause && spoke.has(e.cause)) &&
      String(c.values[e.slot]) === String(e.value) &&
      !covered.has(e.slot) &&
      !(lastSet.size > 1 && SLOT(e.slot).relevant(pc) && !SLOT(e.slot).relevant(c));
    if (keep && e.cause) spoke.add(e.cause);
    return keep;
  });
  // A step of several answers acknowledges what this turn added ("Okay: audit logs."), not every
  // answer so far again (its value: the answers, comma-separated).
  const answersOf = (v) => (v == null || v === '' ? [] : String(v).split(','));
  const spokenSet = (e) => {
    const slot = SLOT(e.slot);
    const was = new Set(answersOf(pc.values[e.slot]));
    const added = slot.multi && was.size ? answersOf(e.value).filter((v) => !was.has(v)) : [];
    const value = added.length ? added.join(',') : e.value;
    return findOption(slot, c, value)?.spoken ?? String(value);
  };
  for (const e of repicks)
    put(
      'lead',
      () => {
        const slot = SLOT(e.slot);
        const answer = findOption(SLOT(e.for), c, c.values[e.for])?.spoken ?? '';
        const was = findOption(slot, pc, e.was)?.spoken ?? String(e.was);
        const now = findOption(slot, c, c.values[e.slot])?.spoken;
        // A machine change that left the suggested engine behind says why (D-11).
        return now
          ? [say('reply.repick', { answer, was, now }), e.why].filter(Boolean).join(' ')
          : say('reply.repick_open', { answer, was, label: slot.label });
      },
      undefined,
      { must: true },
    );
  // An answer whose words alone would be a fragment is said as a clause ("Okay, you'd like a
  // recommendation.", not "Okay: a recommendation."): ack.said.<step>.<value>, else ack.said.<step>.
  const acks = sets.map((e) => ({
    spoken: spokenSet(e),
    said: [`ack.said.${e.slot}.${e.value}`, `ack.said.${e.slot}`].find((k) => phrases.has(k)),
  }));
  const ackSay = () => {
    const items = acks.filter((a) => !a.said).map((a) => a.spoken);
    const said = acks.filter((a) => a.said).map((a) => say(a.said));
    if (!said.length) return say('reply.ack', { items });
    return items.length ? say('reply.ack.mixed', { items, said }) : say('reply.ack.said', { said });
  };
  if (acks.length) put('lead', ackSay, undefined, { ack: true });
  // An open model its maker's app is easily taken for ("the big OpenAI model": gpt-oss, not
  // ChatGPT), first picked before any way to use it was: the reply says so, with the app one tap
  // away (r10 S-6). reply.not_the_app.<family> says it; the app is the maker's first among the apps.
  const choices = [];
  const fam = c.values.family;
  const familyOf = (ctx) => findOption(SLOT('model'), ctx, ctx.values.model)?.item?.family;
  if (
    fam != null &&
    c.values.model != null &&
    String(pc.values.model) !== String(c.values.model) &&
    familyOf(pc) !== fam &&
    c.values.route == null &&
    !c.values.fromCode &&
    SLOT('products') &&
    phrases.has(`reply.not_the_app.${fam}`)
  ) {
    const maker = catalog.families.find((f) => f.id === fam)?.maker;
    const app = optionsOf(SLOT('products'), c).find((o) => o.item?.vendor === maker);
    if (app) {
      put('answer', () => say(`reply.not_the_app.${fam}`, { app: app.label }));
      choices.push({
        action: `set:products:${app.value}`,
        label: say('reply.app_instead', { app: app.label }),
      });
    }
  }
  // Order: what the speaker did, what it caused, what could not be done, then the next question.
  const say1 = (type, fn) => events.filter((e) => e.type === type).forEach(fn);
  for (const e of events) {
    if (e.type === 'undo') put('lead', () => say('reply.undo'));
    if (e.type === 'reset') put('lead', () => say('reply.reset'));
    if (e.type === 'clear') put('lead', () => say('reply.clear', { label: SLOT(e.slot).label }));
    // "Done" on a step of several answers: what was taken, acknowledged (S-3).
    if (e.type === 'finished')
      put('lead', () =>
        say('reply.finished', {
          items: answersOf(c.values[e.slot]).map(
            (v) => findOption(SLOT(e.slot), c, v)?.spoken ?? v,
          ),
        }),
      );
    // Skipped with a Next link (S-3): said once, with how to come back to it.
    if (e.type === 'skip')
      put('lead', () =>
        say('reply.skip', {
          // The step bar's names, as words in a sentence ("data", "must-haves"; "RAM" stays).
          names: e.slots.map((id) =>
            phrases.say(`step.name.${id}`).replace(/^\p{Lu}(?=\p{Ll})/u, (x) => x.toLowerCase()),
          ),
        }),
      );
    if (e.type === 'detail') {
      put('lead', () => say(e.delta > 0 ? 'reply.detail.more' : 'reply.detail.less'));
      // The concept in the Explain panel, said again at the new level.
      if (next.explain?.id && !events.some((x) => x.type === 'explain'))
        explainPart(next.explain.id, { step: frontier(c)[0]?.id });
    }
    if (e.type === 'goal')
      put('answer', () =>
        phrases.render(CONVERSATION.goals.find((g) => g.id === e.kind).say, c, {
          detail: c.detail,
        }),
      );
    if (e.type === 'social')
      put('lead', () =>
        phrases.render(CONVERSATION.social.find((s) => s.id === e.kind).say, c, {
          detail: c.detail,
        }),
      );
    if (e.type === 'profile')
      put('lead', () =>
        say(e.profile.listOptions ? 'reply.profile.list_on' : 'reply.profile.list_off'),
      );
    if (e.type === 'voice') put('lead', () => say(e.on ? 'reply.voice.on' : 'reply.voice.off'));
    if (e.type === 'fact')
      put('answer', () => say('reply.fact', { label: e.label, value: e.value, of: e.of }));
    if (e.type === 'explain') {
      if (e.term) explainPart(e.term, { why: e.why, step: frontier(c)[0]?.id });
      else put('answer', () => say('explain.index'));
    }
  }
  // Steps with one workable option, picked together: one sentence, not one each (QA 67).
  const singles = events.filter((e) => e.type === 'derived' && e.single && !repicked.has(e.slot));
  const spokenOf = (e) => findOption(SLOT(e.slot), c, e.value)?.spoken;
  if (singles.length > 1)
    put('fact', () => say('reply.only_options', { items: singles.map(spokenOf).filter(Boolean) }));
  say1('derived', (e) => {
    if ((e.single && singles.length > 1) || repicked.has(e.slot)) return;
    put('fact', () =>
      e.single
        ? say('reply.only_option', { spoken: spokenOf(e) })
        : say('reply.derived', { because: e.because, spoken: spokenOf(e) }),
    );
  });
  // What changed: for the model in view (as with one model; after switching to another model, only
  // the shared steps and what this turn set for it), and for any model on the machine
  // ("users@1" counts as "users").
  const before = fullValues(prev);
  const after = fullValues(next);
  const changedAny = new Set(
    [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter((k) => String(before[k]) !== String(after[k]))
      .map((k) => splitKey(k).id),
  );
  const sameMember = memberOf(prev) === memberOf(next);
  const changedSlots = new Set(
    SLOTS.filter((s) =>
      sameMember || !isMemberSlot(s.id) || setNow.has(s.id)
        ? String(pc.values[s.id]) !== String(c.values[s.id])
        : false,
    ).map((s) => s.id),
  );
  for (const line of consequences(c, changedSlots, changedAny)) put('fact', line);
  // Notes meant for the screen only (a caveat such as "you can change that later") are not said.
  // The note of an answer that stands for a value of its own step ("not sure": "I'll assume
  // 32 GB …") is that answer's acknowledgement.
  const selfSet = (e) => e?.type === 'set' && e.cause === e.slot;
  const selfNote = new Set(
    sets.length
      ? []
      : events
          .filter((e, i) => e.type === 'note' && e.info && selfSet(events[i + 1]))
          .map((e) => e.text),
  );
  for (const note of new Set(
    events.filter((e) => e.type === 'note' && !e.screen).map((e) => e.text),
  ))
    put(selfNote.has(note) ? 'lead' : 'fact', () => note, undefined, {
      confirms: selfNote.has(note),
    });
  say1('noted', () => put('lead', () => say('reply.noted')));
  say1('once', (e) => put('fact', () => onceSay(e.id, c)));

  const inspect = events.find((e) => e.type === 'inspect');
  const compare = events.find((e) => e.type === 'compare');
  const narrow = events.find((e) => e.type === 'narrow');
  const focus = events.find((e) => e.type === 'focus');
  const offtopic = events.find((e) => e.type === 'offtopic');
  const clarify = events.find((e) => e.type === 'clarify');
  const open = frontier(c);
  const ask = () => (open.length ? askOf(open[0], c) : '');
  const question = ask();
  // A card a concept opened ("Why llama.cpp?") is said by the explanation, not read out again.
  const explained = events.find((e) => e.type === 'explain' && e.term);
  const cardSaid = explained && entryOf(explained.term)?.option?.slot === inspect?.slot;
  if (inspect) {
    const slot = SLOT(inspect.slot);
    if (!cardSaid)
      put('answer', () =>
        slot.say
          ? slot.say(c, inspect.value)
          : slot
              .facts(c, inspect.value)
              .slice(0, 4)
              .map(([k, v]) => `${k}: ${v}.`)
              .join(' '),
      );
  } else if (compare) {
    const slot = SLOT(compare.slot);
    const table = factsTable(c, slot, compare.values);
    const diffs = table.spoken
      .filter(([, ...vals]) => vals.every(Boolean) && new Set(vals).size > 1)
      .slice(0, 3);
    put('answer', () => say('reply.compare', { names: table.names }));
    for (const [label, ...vals] of diffs)
      put('answer', () =>
        say('reply.compare_row', {
          label,
          pairs: vals.map((value, i) => say('reply.compare_pair', { value, name: table.names[i] })),
        }),
      );
  } else if (narrow) {
    put('question', () => narrowSay(SLOT(narrow.slot), c, next.narrow, narrow.by));
  } else if (focus) {
    put(
      'question',
      () => askOf(SLOT(focus.slot), c) || say('reply.revisit', { label: SLOT(focus.slot).label }),
      undefined,
      { multi: multiOf(focus.slot) },
    );
  } else if (clarify) {
    const slot = SLOT(clarify.slot);
    put('question', () =>
      say('reply.clarify', { options: clarify.values.map((v) => findOption(slot, c, v)?.spoken) }),
    );
  } else if (offtopic) {
    // Leeway: the first off-topic turns get a friendly reply only; after that, steer back.
    if (next.offTopic < CONVERSATION.leeway) put('lead', () => say('offtopic.1'));
    else if (next.offTopic === CONVERSATION.leeway) {
      put('lead', () => say('offtopic.2'));
      put('question', ask, undefined, { multi: multiOf(open[0]?.id) });
    } else if (question) put('question', () => say('reply.steer', { question: ask() }));
    else put('lead', () => say('offtopic.2'));
  } else {
    // After several facts at once, say what is still missing before asking the next question.
    const filled = sets.length + events.filter((e) => e.type === 'derived').length;
    // Alternatives offered instead of a step (suggested builds) are not "still open" steps.
    const steps = open.filter((s) => s.summary);
    if (filled >= 2 && steps.length >= 2)
      put('fact', () => say('reply.still_open', { topics: steps.map((s) => s.topic) }));
    // A goal's own answer ends with where to start ("Which model and machine are you tuning?").
    const goalAsks = events.some(
      (e) => e.type === 'goal' && CONVERSATION.goals.find((g) => g.id === e.kind)?.replacesQuestion,
    );
    // A concept opened by a click on the Explain panel is read without the open question again.
    const panelOnly = events.some((e) => e.type === 'explain' && e.via === 'click');
    if (question && !goalAsks && !panelOnly)
      put('question', ask, undefined, { multi: multiOf(open[0].id) });
    // The finished build is summarised when it changed, not after every remark, and not for a
    // figure that only tunes the load (a number of users). The voice says it as one result line
    // (resultOf: what, speed, fit, price) when the plan has one.
    else if (completeSay(c) && [...changedSlots].some((id) => SLOT(id)?.summarize !== false)) {
      const result = resultOf(c);
      if (result)
        put(
          'result',
          () => completeSay(c),
          () => result,
        );
      else put('answer', () => completeSay(c));
    }
  }
  // A suggestion when a step opens, and the options read aloud only when asked for or for someone
  // who cannot see the screen (reading every option by default is tiring).
  // Options read out are the ones on screen when the step shows a subset ("what DeepSeek models
  // are there?" lists the DeepSeek models, not every model); otherwise every enabled option.
  const shown = viewModel(next)
    .sections.flatMap((s) => s.items ?? [])
    .map((i) => i.action)
    .filter(Boolean);
  const enabledOf = (slot) => {
    const all = optionsOf(slot, c).filter((o) => !o.disabled);
    const onScreen = all.filter((o) => shown.includes(`set:${slot.id}:${o.value}`));
    return onScreen.length ? onScreen : all;
  };
  const listedSlot = events.find((e) => e.type === 'list' && e.slot)?.slot;
  if (listedSlot) {
    const options = enabledOf(SLOT(listedSlot));
    put('answer', () =>
      say('reply.options_for', {
        topic: SLOT(listedSlot).plural,
        options: options.map((o) => o.spoken),
      }),
    );
  }
  const asking = focus || (!inspect && !compare && !clarify && !offtopic && question);
  const target = focus ? SLOT(focus.slot) : open[0];
  // A suggestion when a step opens, or on request ("I don't know which one", "which computer
  // should I get?"): for the step named, else the current one; failing that, what it needs.
  const advised = events.some((e) => e.type === 'set' && SLOT(e.slot)?.requestsSuggestion);
  // A suggestion for a step this turn just decided ("I want the fastest") is moot.
  const decidedNow = (slot) =>
    events.some((x) => (x.type === 'set' || x.type === 'derived') && x.slot === slot);
  const named = events.find((e) => e.type === 'suggest' && !decidedNow(e.slot))?.slot;
  const suggestFor = named ? SLOT(named) : asking && target?.kind === 'choice' ? target : null;
  if (suggestFor) {
    const suggested = optionsOf(suggestFor, c).find((o) => o.recommended && !o.disabled);
    const opened = !named && (frontier(pc)[0]?.id !== suggestFor.id || focus);
    // A question that already names the suggestion ("For emails on your laptop, I'd pick …")
    // is not followed by it again. Asked for, it is the answer.
    if (suggested && (opened || advised) && !question.includes(suggested.spoken))
      put(named || advised ? 'answer' : 'suggest', () =>
        say('reply.suggest', { spoken: suggested.spoken, because: suggested.because }),
      );
    else if (advised) put('answer', () => suggestFor.noSuggestion(c));
  }
  if (asking && target?.kind === 'choice') {
    const options = enabledOf(target);
    const listAll = events.some((e) => e.type === 'list' && !e.slot) || next.profile?.listOptions;
    if (listAll && !listedSlot)
      put('answer', () =>
        say('reply.options', { count: options.length, options: options.map((o) => o.spoken) }),
      );
  } else if (events.some((e) => e.type === 'list' && !e.slot) && !open.length) {
    put('answer', () => say('reply.nothing_to_list'));
  }
  // Nothing understood: after a few such turns, say so differently (the question changes too).
  if (heard && !sets.length && !events.length) {
    const miss = () => say(c.talk.stuck ? 'reply.miss_again' : 'reply.miss');
    parts.unshift({ role: 'lead', text: miss(), voice: () => phrases.voiced(miss) });
  }
  // An answer the question says again, on screen and aloud, is not named again before it: "Okay.
  // How do you want to use it from your code?", not "Okay: from your own code. How …". The pick
  // is still acknowledged.
  const ackPart = parts.find((p) => p.ack);
  const askPart = parts.findLast((p) => p.role === 'question');
  if (ackPart && askPart) {
    const aloud = askPart.voice();
    const kept = acks.filter((a) => !(echoes(askPart.text, a.spoken) && echoes(aloud, a.spoken)));
    if (kept.length < acks.length) {
      acks.splice(0, acks.length, ...kept);
      const bare = () => say('reply.ack.bare');
      ackPart.text = acks.length ? ackSay() : bare();
      if (!acks.length) ackPart.voice = () => phrases.voiced(bare);
    }
  }
  return {
    text: parts
      .map((p) => p.text)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim(),
    voice: voiceOf(parts),
    // Options the reply offers to tap ({ action, label }), shown under it in the band.
    choices,
  };
}
