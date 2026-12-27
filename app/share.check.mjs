// What undo, share and open keep of a build beyond its values: a refused file per model, the
// assumed marks, saved answers whose step is only relevant because it was answered, and the
// model numbering. And that a link gives the same build whether the late data (late-data.js) is in
// before it or comes later. Run: node app/share.check.mjs
import assert from 'node:assert/strict';
import { LATE_DATA } from './bundle.mjs';
import { membersOf } from './group.js';

// The late data starts out missing, as in the page: its modules are empty until `arrive`.
const late = {};
for (const file of LATE_DATA) {
  const { default: module } = await import(`./${file}`, { with: { type: 'json' } });
  late[file] = { module, data: { ...module } };
  for (const key of Object.keys(module)) delete module[key];
}
const waiting = [];
let isIn = false;
globalThis.__vbLate = {
  isIn: () => isIn,
  pending: (module) => !isIn && Object.values(late).some((x) => x.module === module),
  after: (fn) => waiting.push(fn),
};
function arrive() {
  isIn = true;
  for (const { module, data } of Object.values(late)) Object.assign(module, data);
  for (const fn of waiting) fn();
}
const {
  LATE_STEPS,
  applyTurn,
  context,
  initialState,
  openBuild,
  optionsOf,
  parseAction,
  shareOf,
  validShared,
  withLate,
} = await import('./engine.js');
const { SLOT, SLOTS } = await import('./domain.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

const play = (state, ...actions) =>
  actions.reduce(
    (s, a) => applyTurn(s, typeof a === 'string' ? parseAction(s, a) : [a]).state,
    state,
  );
const roundTrip = (state) => openBuild(initialState(), JSON.parse(JSON.stringify(shareOf(state))));
/** "I want the four-bit MLX file" on an NVIDIA card: the preference, and the file named. */
const refuseMlx = (s) =>
  applyTurn(s, [
    { type: 'set', slot: 'precision', value: 'bits_4' },
    { type: 'set', slot: 'recipe', value: '4bit', formatNamed: true },
  ]).state;
const nvidia = () =>
  play(initialState(), 'set:route:own_device', 'set:model:q36', 'set:hw:desktop5090', 'set:ram:64');

// ---------- links and the late data ----------
const open = (values) => openBuild(initialState(), { v: 1, values });
/** The answers a step offers in this build (none if it does not apply). */
const offers = (state, slot) => {
  const c = context(state);
  if (slot.kind === 'boolean' || !(slot.static || slot.relevant(c))) return [];
  return optionsOf(slot, c).flatMap((o) => (o.disabled || o.transient ? [] : String(o.value)));
};
const community = late['offers/models-dev.json'].data;
const host = community.endpoints.endpoints.find((e) => e.model.catalogId);
// Each holds an answer that only the late data can judge. There is no state ZZ.
const LINKS = [
  { state: 'TX' },
  { org: 'company', route: 'buy_or_colo', model: 'q36', concurrency: 256, state: 'TX' },
  {
    route: 'assistant_app',
    seats: 10,
    hostedPlan: late['offers/team-admin.json'].data.plans[0].planIds[0],
  },
  { route: 'model_api', apiModel: community.api.models[0].id },
  { route: 'hosted_weights', model: host.model.catalogId, endpoint: host.id },
  { state: 'ZZ' },
];
const DAMAGED = [
  { v: 0, values: { route: 'assistant_app' } },
  { v: 2, values: { state: 'TX' } },
  { v: 1, values: { route: 'not-a-route' } },
  { v: 1, values: { needs: 'not-a-need' } },
  { v: 1, values: { state: 7 } },
  { v: 1 },
  null,
];
/** Builds, less what they hold for a step of the late data: what do their other steps offer? */
const BUILDS = [
  ...LINKS.map((values) =>
    Object.fromEntries(Object.entries(values).filter(([id]) => !LATE_STEPS.includes(id))),
  ),
  { route: 'own_device', model: 'q36', hw: 'desktop5090', ram: 64 },
  { route: 'rented_gpu', model: 'q36', hoursPerMonth: 100 },
];
/** What the page makes of them with the data it has. */
const look = () => ({
  shared: LINKS.map((values) => open(values) && shareOf(open(values)).values),
  damaged: DAMAGED.map((data) => openBuild(initialState(), data)),
  offered: BUILDS.map((values) => SLOTS.map((slot) => offers({ ...initialState(), values }, slot))),
});
// A visitor's turns before the late data comes, and those after it.
const STRICT = ['set:org:company', 'set:route:model_api', 'set:requirements:fedramp_moderate'];
const VISITS = [
  ...LINKS.flatMap((values) => [
    [values, [], []],
    [values, ['set:state:US'], []],
    [values, ['reset', 'set:route:assistant_app'], []],
    [values, ['set:route:own_device'], [`set:route:${values.route ?? 'own_server'}`]],
    [values, ['set:route:own_device'], [{ type: 'undo' }]],
  ]),
  // No link: offered without the late data, and some of them no longer with it.
  ...offers(play(initialState(), ...STRICT), SLOT('apiModel')).map((id) => [
    {},
    [...STRICT, `set:apiModel:${id}`],
    [],
  ]),
];
const start = (values) => open(values) ?? initialState();
const without = look();
const visited = VISITS.map(([values, before]) => play(start(values), ...before));
arrive();
const full = look();

check('a link opens without the late data, and is shared on with every answer it holds', () => {
  assert.deepEqual(without.shared, LINKS);
});

check('a damaged link is known without the late data, a state that does not exist with it', () => {
  assert.deepEqual([...without.damaged, ...full.damaged].filter(Boolean), []);
  assert.equal(open({ state: 'ZZ' }), null);
});

check('the late data and the visitor give the same build, whichever comes first', () => {
  for (const [i, [values, before, after]] of VISITS.entries())
    assert.deepEqual(
      play(withLate(visited[i]), ...after).values,
      play(start(values), ...before, ...after).values,
      JSON.stringify(VISITS[i]),
    );
});

check(
  'only the steps a link can wait for (LATE_STEPS) take their answers from the late data',
  () => {
    const differ = SLOTS.filter((_, i) =>
      BUILDS.some((_, b) => String(without.offered[b][i]) !== String(full.offered[b][i])),
    );
    assert.deepEqual(differ.map((slot) => slot.id).sort(), [...LATE_STEPS].sort());
  },
);

check('a refused file stays refused for its own model through members, share and open', () => {
  const refused = refuseMlx(nvidia());
  assert.equal(refused.values.recipe, undefined);
  assert.ok(Object.keys(refused.declined).length);
  // Another model is added, chosen, and the first one comes back into view.
  const back = play(refused, 'add', 'set:model:gemma26', 'dep:d0');
  assert.equal(back.values.recipe, undefined, 'the refused model gets no file installed');
  assert.equal(back.values['recipe@1'], undefined);
  // The refusal is part of the share, and opening keeps it.
  const shared = shareOf(refused);
  assert.deepEqual(shared.declined, refused.declined);
  const opened = roundTrip(refused);
  assert.equal(opened.values.recipe, undefined, 'opening does not install the refused file');
  // A different model's refusal does not clear or take this one's.
  assert.deepEqual(shareOf(back).declined, refused.declined);
});

check('undoing the pick of the offered file restores the refusal, not only the values', () => {
  const refused = refuseMlx(nvidia());
  const picked = play(refused, 'set:recipe:UD-Q4_K_M');
  assert.equal(picked.values.recipe, 'UD-Q4_K_M');
  assert.deepEqual(picked.declined, {});
  const undone = play(picked, { type: 'undo' });
  assert.equal(undone.values.recipe, undefined, 'the offered file is not left selected');
  assert.deepEqual(undone.declined, refused.declined);
  // And the refusal itself undoes to a build without it.
  const before = play(undone, { type: 'undo' });
  assert.deepEqual(before.declined, {});
});

check('dropping a model moves its refusal with the models that follow', () => {
  const s = play(refuseMlx(nvidia()), 'add', 'set:model:gemma26');
  const moved = play(s, 'drop:d0');
  assert.deepEqual(moved.declined, {}, 'the dropped model takes its refusal with it');
  const other = play(nvidia(), 'add', 'set:model:gemma26');
  const second = refuseMlx(other);
  assert.deepEqual(Object.keys(second.declined), ['recipe@1']);
  const kept = play(second, 'drop:d0');
  assert.deepEqual(kept.declined, { recipe: 'bits_4' }, 'the refusal follows its model');
  assert.equal(kept.values.recipe, undefined, 'and no file is installed for it');
});

check('confirming the assumed machine and undoing restores it as assumed', () => {
  const s = play(initialState(), 'set:route:own_device');
  const assumed = applyTurn(s, [
    { type: 'set', slot: 'hw', value: 'm5max', assumed: 'hw.assumed_macbook' },
  ]).state;
  assert.equal(assumed.assumed.hw, 'm5max');
  const confirmed = play(assumed, 'set:hw:m5max');
  assert.equal(confirmed.assumed.hw, undefined);
  const undone = play(confirmed, { type: 'undo' });
  assert.equal(undone.values.hw, 'm5max', 'the machine is still there');
  assert.equal(undone.assumed.hw, 'm5max', 'and still only assumed');
});

check('saved answers need no replay of the interview: needs survives share and open', () => {
  const s = play(
    initialState(),
    'set:org:me',
    'set:needs:documents',
    'set:org:company',
    'set:route:assistant_app',
    'set:seats:5',
  );
  assert.equal(s.values.needs, 'documents');
  const shared = shareOf(s);
  assert.equal(shared.values.needs, 'documents');
  const opened = roundTrip(s);
  assert.equal(opened.values.needs, 'documents');
  assert.equal(opened.values.org, 'company');
  // What team eligibility reads is the same after opening: Workspace is still "not confirmed".
  const buckets = (st) => {
    const c = context(st);
    return [c.shortlist, c.notConfirmed].map((l) => l.map((x) => x.id));
  };
  assert.ok(buckets(s)[1].includes('workspace-business-starter'));
  assert.deepEqual(buckets(opened), buckets(s));
});

check('a model added twice keeps its answers; an unknown member key makes no gap', () => {
  const s = play(nvidia(), 'add', 'add', 'set:model:gemma26');
  assert.equal(s.values['model@2'], 'gemma26');
  const shared = shareOf(s).values;
  assert.equal(shared['model@1'], 'gemma26', 'the answered model is kept, without a gap');
  assert.equal(shared['model@2'], undefined);
  const garbage = shareOf({
    ...nvidia(),
    values: { ...nvidia().values, 'garbage@1': 'x', 'model@2': 'gemma26' },
  }).values;
  assert.equal(garbage['model@2'], undefined, 'no gapped model@2 survives');
  assert.equal(garbage['model@1'], 'gemma26');
  assert.deepEqual(membersOf({ 'garbage@1': 'x', 'model@2': 'a' }), [0, 2]);
});

check('an unknown saved value is rejected before anything is rendered with it', () => {
  const bad = { org: 'company', route: 'hybrid', legs: 'own_server.secret.50+model_api.public.50' };
  assert.equal(validShared(bad).legs, undefined);
  assert.doesNotThrow(() => openBuild(initialState(), { values: bad }));
  assert.equal(validShared({ org: 'company', needs: 'not-a-need' }).needs, undefined);
});

check('a link shared from a renumbered member reopens on that member', () => {
  const s = play(nvidia(), 'add', 'add', 'set:model:gemma26', 'dep:d2');
  assert.equal(s.dep, 2);
  const shared = shareOf(s);
  assert.equal(shared.dep, 1, 'the gapped member 2 is member 1 in the link');
  const opened = openBuild(initialState(), JSON.parse(JSON.stringify(shared)));
  assert.equal(opened.dep, 1);
  assert.equal(opened.values['model@1'], 'gemma26');
  assert.equal(context(opened).values.model, 'gemma26', 'the view is the renumbered Gemma');
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.stack.split('\n').slice(0, 4).join('\n     ')}`);
  }
}
process.exit(failed ? 1 : 0);
