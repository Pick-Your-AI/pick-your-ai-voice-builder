// The decision engine's worker (app.js): the click turns of the options on screen worked out off
// the page's main thread (turns.js speculation: the engine's turn, the defaults simple mode
// decides, the machine ratings, the view model, the rest of the screen and the reply), so the
// page only draws what a click brings. It keeps working while it has anything to do: the options
// on screen first (the one under the pointer or asked for by a click ahead of the rest), then the
// screens the first of them would bring, a level ahead.
//
//   page → worker  { type: 'init', first: { spans, text } | null,    the first view's data and
//                    late: { spans, url } | null }                    the late file (bundle.mjs)
//                  { type: 'late', text }                            the late file's text
//                  { type: 'screen', id, state, turn, mode, queue }   a new screen and its options
//                  { type: 'first', id, action }                      this option next
//   worker → page  { type: 'ready' }                                  the engine is loaded
//                  { type: 'done', id, action, result, more }         one option worked out, as
//                                                                     JSON text (null: the click
//                                                                     works it out itself); its
//                                                                     screen's `routes.more` apart
//                                                                     (JSON text, or null)
//
// Text, not objects: a string crosses to the page as one copy, where a turn's objects (a model
// API's hundred-odd offers: over a megabyte) cost the page's thread tens of milliseconds each to
// clone, for every option on screen. The page parses only the turns it uses (the one clicked,
// those laid out ahead), and the long list of offers only for the turn it commits.
//
// The engine's data modules read `globalThis.__vbData` (bundle.mjs): the page hands over the text
// it already downloaded, so the worker fetches only data outside it. The late data (late-data.js)
// comes the same way, once the page has it ({ type: 'late', text }); the worker is ready only then.
import { lateData } from './late-data.js';

let turns = null;
let engine = null;
let domain = null;
let modes = null;
let offers = null;
let lateText = null; // the late data's text, should it come before the init has made its holders
const lateIn = new Promise((resolve) => {
  self.addEventListener('message', ({ data }) => {
    if (data.type !== 'late') return;
    lateText = data.text;
    globalThis.__vbLate?.fill(data.text);
    resolve();
  });
});
const loaded = new Promise((resolve) => {
  self.onmessage = ({ data }) => {
    if (data.type !== 'init') return;
    const first = data.first;
    if (first)
      globalThis.__vbData = (p) =>
        Object.hasOwn(first.spans, p)
          ? Promise.resolve(JSON.parse(first.text.slice(first.spans[p][0], first.spans[p][1])))
          : undefined;
    if (data.late) {
      globalThis.__vbLate = lateData(data.late.spans, data.late.url);
      if (lateText != null) globalThis.__vbLate.fill(lateText);
    }
    resolve(Boolean(data.late));
  };
});
const late = await loaded;
// The hardware popovers' BuildCores rows (popover-facts.js), as the page shows them: fetched
// beside the engine's modules, not after them.
[turns, engine, domain, modes, offers] = await Promise.all([
  import('./turns.js'),
  import('./engine.js'),
  import('./domain.js'),
  import('./mode.js'),
  import('./offers.js'),
  // parts.js and its data asked for now, beside the engine: not once popover-facts.js is in, and
  // its data not once parts.js is (asked for by the same rights, it is the module parts.js then
  // imports). Without them the popovers show the rest of their sheet.
  Promise.all([
    import('./popover-facts.js'),
    import('./parts.js').catch(() => null),
    import('./rights.js')
      .then(
        ({ NC_ALLOWED }) =>
          NC_ALLOWED && import('./parts.buildcores.json', { with: { type: 'json' } }),
      )
      .catch(() => null),
  ]).then(([facts]) => facts.loadPartsLines()),
]);

// Its turns read the late data: none is worked out before it is in.
if (late) await lateIn;

// Results by the turn they are for: the UTC day, state they start from, its number, mode and action.
const MAX_RESULTS = 200;
// key → { head, more, state, reset, options } | null: the message's two texts, and what planAhead
// reads (the turn's state, whether it starts over, the options its screen offers first).
const results = new Map();
const jobs = new Map(); // key → { gen, at }
let resultsDay = offers.quoteDay();
let screen = null; // { id, state, base, turn, mode, queue: [action], sent: Set }
let ahead = []; // [{ state, base, turn, mode, action }]: the screens a level ahead
const LOOKAHEAD_OPTIONS = 3; // options of the next screen worked out, per screen a level ahead
const LOOKAHEAD_SCREENS = 2; // screens a level ahead: those the first options on screen bring

function syncDay() {
  const day = offers.quoteDay();
  if (day === resultsDay) return;
  resultsDay = day;
  results.clear();
  jobs.clear();
  ahead = [];
  if (screen) screen.sent = new Set();
}
const keyOf = (base, turn, mode, action) => `${resultsDay}|${turn}|${mode}|${action}|${base}`;
function remember(key, value) {
  if (results.size >= MAX_RESULTS) results.delete(results.keys().next().value);
  results.set(key, value);
}

/** The next unit of work: an option on screen, else one a level ahead. */
function nextTask() {
  syncDay();
  if (screen)
    for (const action of screen.queue) {
      const key = keyOf(screen.base, screen.turn, screen.mode, action);
      if (results.has(key)) {
        send(action, key);
        continue;
      }
      return { key, state: screen.state, turn: screen.turn, mode: screen.mode, action };
    }
  while (ahead.length) {
    const t = ahead[0];
    const key = keyOf(t.base, t.turn, t.mode, t.action);
    if (!results.has(key)) return { key, ...t };
    ahead.shift();
  }
  return null;
}
function send(action, key) {
  if (screen.sent.has(action)) return;
  screen.sent.add(action);
  const r = results.get(key);
  self.postMessage({
    type: 'done',
    id: screen.id,
    action,
    result: r?.head ?? null,
    more: r?.more ?? null,
  });
}
/** A worked-out turn as the page reads it (send): JSON text, its screen's `routes.more` apart. */
function packed(value) {
  const routes = value.screen?.routes;
  const more = routes?.more?.length ? routes.more : null;
  return {
    head: JSON.stringify(
      more ? { ...value, screen: { ...value.screen, routes: { ...routes, more: [] } } } : value,
    ),
    more: more && JSON.stringify(more),
    state: value.turn.state,
    reset: value.turn.events.some((e) => e.type === 'reset'),
    options: optionsOf(value.vm),
  };
}

/** The options a screen offers first, from its view model: those of the question in front. */
function optionsOf(vm) {
  const front = vm.displayed?.[0];
  const out = [];
  for (const sec of vm.sections ?? []) {
    if (front && !String(sec.key).startsWith(`${front}-`)) continue;
    for (const item of sec.items ?? [])
      if (typeof item.action === 'string' && item.action.startsWith('set:') && !item.disabled) {
        if (!out.includes(item.action)) out.push(item.action);
        if (out.length >= LOOKAHEAD_OPTIONS) return out;
      }
  }
  return out;
}
/** The screens the first options on screen bring, worked out next once the screen is done. */
function planAhead() {
  if (!screen) return;
  const next = [];
  for (const action of screen.queue.slice(0, LOOKAHEAD_SCREENS)) {
    const r = results.get(keyOf(screen.base, screen.turn, screen.mode, action));
    if (!r || r.reset) continue;
    const state = r.state;
    const base = JSON.stringify(state);
    const mode = modes.modeOf(state);
    for (const a of r.options) next.push({ state, base, turn: screen.turn + 1, mode, action: a });
  }
  ahead = next;
}

let running = false;
// A unit of work at a time, and the messages that came in between: a new screen or an option
// asked for first changes what goes next.
const yieldToMessages = () =>
  new Promise((r) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => r();
    c.port2.postMessage(0);
  });
async function run() {
  if (running) return;
  running = true;
  try {
    for (let task = nextTask(); task; task = nextTask()) {
      let job = jobs.get(task.key);
      if (!job) {
        const at = engine.momentOf(task.state, task.turn);
        job = {
          at,
          gen: domain.phrases.within(at, () =>
            turns.speculation(task.state, task.action, { turn: task.turn, mode: task.mode }),
          ),
        };
        jobs.set(task.key, job);
      }
      let step;
      try {
        step = domain.phrases.within(job.at, () => job.gen.next());
      } catch (error) {
        // A turn the engine cannot work out here is left to the click (and says why once).
        console.error(error);
        step = { done: true, value: null };
      }
      if (step.done) {
        jobs.delete(task.key);
        // With the moment its words were chosen for: the page says the turn's words with it.
        remember(task.key, step.value ? packed({ ...step.value, at: job.at }) : null);
        if (screen && task.state === screen.state) {
          send(task.action, task.key);
          if (screen.queue.every((a) => screen.sent.has(a))) planAhead();
        }
      }
      await yieldToMessages();
    }
  } finally {
    running = false;
  }
}

self.onmessage = ({ data }) => {
  syncDay();
  if (data.type === 'screen') {
    const base = JSON.stringify(data.state);
    // The same screen again (a render with nothing new): what is worked out is sent again under
    // its new id.
    if (screen && screen.base === base && screen.turn === data.turn && screen.mode === data.mode) {
      screen.id = data.id;
      screen.sent = new Set();
      screen.queue = data.queue;
    } else {
      // Work a level ahead stays while it is for the screen now on view (its options).
      ahead = ahead.filter((t) => t.base === base);
      screen = {
        id: data.id,
        state: data.state,
        base,
        turn: data.turn,
        mode: data.mode,
        queue: data.queue,
        sent: new Set(),
      };
      // Half-done work for screens no longer in view or ahead of it goes.
      for (const k of jobs.keys()) if (k.slice(k.indexOf('|{') + 1) !== base) jobs.delete(k);
    }
    run();
  } else if (data.type === 'first') {
    if (!screen || screen.id !== data.id) return;
    screen.queue = [data.action, ...screen.queue.filter((a) => a !== data.action)];
    run();
  }
};
self.postMessage({ type: 'ready' });
