// A click's turn worked out whole, ahead of the click: the engine's turn (with the defaults simple
// mode decides in the same breath), its view model, everything the rail draws besides it and the
// reply. Pure (no DOM): engine.worker.js runs it off the page's main thread, and app.js runs the
// same code itself where the worker has no answer (no worker, or a turn it did not work out), so
// both give the same screen. Every result is plain data (structured-cloneable).
import { SLOT, SLOTS, phrases } from './domain.js';
import {
  applyTurn,
  buildContext,
  context,
  frontier,
  narrate,
  optionsOf,
  parseAction,
  viewModel,
} from './engine.js';
import { rateAhead } from './providers.js';
import { popoverLines } from './popover-facts.js';

// Simple mode decides the steps a newcomer cannot judge (the model's version, the engine and the
// context) in the same turn as the answer that opened them: the suggested option, or for context
// the first one offered (the smallest). How it will be used is asked before them, so the version
// and the engine follow it; a need said on the newcomer path (writing, notes…) answers it as a
// chat app. The step bar shows each as a chip, one tap from its question. Advanced asks them.
export const DEFAULTED = new Map([
  ['recipe', false],
  ['engine', false],
  ['ctx', true],
]);

// A split between two ways (the hybrid route) defaults its own-equipment part from the answers
// before it (S-4): the model family of the model the hosted part picked ("Qwen3.7 Flash": Qwen
// models), and how it is used from that part (a model API or hosted model: your own code; an
// app: a chat app). Each is a chip, one tap from its question.
const LEG_USAGE = {
  model_api: 'api',
  hosted_weights: 'api',
  rented_gpu: 'api',
  assistant_app: 'chat',
};
function legDefault(open, c, offered) {
  if (c.route !== 'hybrid') return null;
  const hosted = (c.legs ?? []).find((l) => l.candidate && l.route in LEG_USAGE);
  if (!hosted) return null;
  if (open.id === 'family') {
    const title = String(hosted.candidate.title ?? '').toLowerCase();
    return (
      offered.find((o) => {
        const name = String(o.label ?? '')
          .split(' ')[0]
          .toLowerCase();
        return name.length >= 3 && title.startsWith(name);
      }) ?? null
    );
  }
  if (open.id === 'usage') return offered.find((o) => o.value === LEG_USAGE[hosted.route]) ?? null;
  return null;
}
/** The option simple mode picks for step `open` itself, or null to ask it. */
function defaultOf(open, c) {
  const offered = optionsOf(open, c).filter((o) => !o.disabled);
  if (!DEFAULTED.has(open.id)) return legDefault(open, c, offered);
  return offered.find((o) => o.recommended) ?? (DEFAULTED.get(open.id) ? offered[0] : null);
}
// The most defaults one answer opens: the hybrid's two, then the version, engine and context.
const MAX_DEFAULTS = DEFAULTED.size + 2;
/**
 * The turn with the defaults the answer opens, or null when it opens none. `turn` is the answer's
 * own turn from `from`; the turn with every default is worked out once, not again by the caller.
 * A step per default (speculation works out one per unit of work); withDefaults runs them all.
 */
export function* defaulting(from, actions, turn, mode) {
  if (mode === 'advanced' || !actions.some((a) => a.type === 'set')) return null;
  const all = [...actions];
  let at = turn;
  let atCount = all.length; // the actions `at` is the turn of
  for (let i = 0; i < MAX_DEFAULTS; i++) {
    if (i) {
      yield;
      at = applyTurn(from, all);
      atCount = all.length;
    }
    const c = context(at.state);
    const open = frontier(c)[0];
    const pick = open ? defaultOf(open, c) : null;
    if (!pick) break;
    // Marked as defaults: the engine re-picks them when the machine changes (D-7), never a tap.
    all.push(
      ...parseAction(at.state, `set:${open.id}:${pick.value}`).map((a) => ({
        ...a,
        defaulted: true,
      })),
    );
  }
  if (all.length === actions.length) return null;
  if (atCount === all.length) return at;
  yield;
  return applyTurn(from, all);
}
export function withDefaults(from, actions, turn, mode) {
  const steps = defaulting(from, actions, turn, mode);
  let step;
  while (!(step = steps.next()).done);
  return step.value;
}

/**
 * What the rail's route panels need from the build (app.js routeView adds the live prices): the
 * candidates of the route (or a mixed list), those listed apart or left out, the chosen one, the
 * market and the stated use; for teams, regulated data, on-prem and hybrid also the requirements,
 * data class, evidence, load, facility and legs. null when there is none of these.
 */
export const routeOf = (c) =>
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
        shortlist: c.shortlist ?? [],
        more: c.more ?? [],
        notConfirmed: c.notConfirmed ?? [],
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
        facility: c.facility ?? null,
        legs: c.legs ?? [],
        legsDeviceOnly: Boolean(c.legsDeviceOnly),
        hybridTotal: c.hybridTotal ?? null,
        // Share presets for the split and each hosted leg's shortlist (by the step that picks it).
        legSplits: c.legSplits ?? [],
        legChosen: c.legChosen ?? null,
        legPickIndex: c.legPickIndex ?? null,
        // The quality task the API and hosted cards are scored on.
        task: c.task ?? null,
        values: { nodesSpare: c.values?.nodesSpare ?? null },
      }
    : null;

// The option fields the rail's rows read (rail.js badgeOf and the version rows' memory): a row's
// option is sent with these only, not its whole catalog entry.
const ITEM_FIELDS = [
  'modelFit',
  'modelTps',
  'modelTpsLow',
  'modelTpsHigh',
  'modelMeasured',
  'fastestForModel',
  'compatible',
  'engineTps',
  'engineMeasured',
  'othersGb',
  'fits',
  'fitBasis',
  'tps',
  'tpsFull',
  'measured',
  'fitWithOthers',
  'fit',
  'legs',
  'code',
  'fastest',
  'gb',
  'ramGb',
];
const rowItem = (item) => {
  if (!item || typeof item !== 'object') return item ?? null;
  const out = {};
  for (const k of ITEM_FIELDS) if (k in item) out[k] = item[k];
  return out;
};
/**
 * The option rows anywhere in a view model, in order: their `set:<slot>:<value>` actions and the
 * details popovers they open (rail.js tipOf: an item's own `tip`, else its action's "slot:value").
 */
function rowsOf(vm) {
  const actions = [];
  const tips = new Set();
  const walk = (x) => {
    if (Array.isArray(x)) for (const y of x) walk(y);
    else if (x && typeof x === 'object') {
      const set = typeof x.action === 'string' && x.action.startsWith('set:');
      if (set) actions.push(x.action);
      if (typeof x.tip === 'string') tips.add(x.tip);
      else if (set) tips.add(x.action.slice(4));
      for (const v of Object.values(x)) if (v && typeof v === 'object') walk(v);
    }
  };
  walk(vm.sections);
  return { actions, tips };
}

/**
 * Everything the rail draws for a state besides its view model, as plain data: the route panels
 * (before live prices), the step the shortlist chooses, the build's model, the picks kept while
 * their step does not apply, the step to come back to ("Up next"), the steps that apply, the own
 * their details popovers (`tips`: "slot:value" → popover-facts.js popoverLines). With `rows`
 * false, the rows' fields and popovers are left to whoever asks for them (null): the page itself
 * works out only the rows it draws.
 */
export function screenOf(state, vm, { rows = true } = {}) {
  const c = buildContext(state);
  const own = context(state);
  let items = null;
  let tips = null;
  if (rows) {
    const lists = new Map();
    const listOf = (slotId) => {
      let list = lists.get(slotId);
      if (!list) {
        const slot = SLOT(slotId);
        list = slot?.kind === 'choice' ? slot.options(own) : [];
        lists.set(slotId, list);
      }
      return list;
    };
    const itemOf = (slotId, value) =>
      listOf(slotId).find((o) => String(o.value) === String(value))?.item ?? null;
    const found = rowsOf(vm);
    items = {};
    for (const action of found.actions) {
      const [, slotKey, ...rest] = action.split(':');
      const slotId = slotKey.split('@')[0];
      const value = rest.join(':');
      const key = `${slotId}|${value}`;
      if (!(key in items)) items[key] = rowItem(itemOf(slotId, value));
    }
    tips = {};
    for (const tip of found.tips) tips[tip] = popoverLines(tip, own, itemOf);
  }
  return {
    routes: routeOf(c),
    chosenSlot: c.chosenSlot ?? null,
    model: c.values?.model ?? null,
    kept: keptOf(state, c, vm),
    openStep: frontier(own)[0]?.id ?? null,
    relevant: SLOTS.filter((s) => s.relevant(own)).map((s) => s.id),
    items,
    tips,
  };
}

/**
 * Picks the engine keeps while their step does not apply for now (an earlier step is being
 * answered again): the step bar shows them dimmed as "kept". Another route's answers are parked,
 * not kept.
 */
function keptOf(state, c, vm) {
  return SLOTS.filter(
    (s) =>
      state.values[s.id] != null &&
      state.values[s.id] !== false &&
      s.inRoute(c) &&
      !s.relevant(c) &&
      !vm.left.some((p) => p.key === s.id),
  )
    .map((s) => {
      const pill = s.pill(c);
      return { key: s.id, label: pill?.label, chip: pill?.chip };
    })
    .filter((p) => p.label);
}

/**
 * One option's click turn from `from` (turn number `turn`, the page in `mode`), a unit of work per
 * step: its actions, the engine's turn with the defaults it opens, the view model, the rest of
 * the screen (screenOf) and the reply a click says (narrate). null for a turn that does not
 * commit (a flag starts a correction): the click works that out itself. Run inside
 * phrases.within(momentOf(from, turn)), so the words are those of the turn it would be.
 */
export function* speculation(from, action, { turn, mode }) {
  const actions = parseAction(from, action);
  const own = applyTurn(from, actions);
  yield;
  const defaults = defaulting(from, actions, own, mode);
  let step;
  while (!(step = defaults.next()).done) yield;
  const done = step.value ?? own;
  if (done.events.some((e) => e.type === 'flag')) return null;
  yield;
  const c = context(done.state);
  buildContext(done.state);
  const rate = rateAhead(c);
  if (rate) while (rate()) yield;
  yield;
  const vm = viewModel(done.state);
  yield;
  const screen = screenOf(done.state, vm);
  yield;
  return {
    actions,
    turn: { state: done.state, events: done.events },
    vm,
    screen,
    reply: narrate(from, done.state, done.events, { turn, heard: false }),
  };
}
