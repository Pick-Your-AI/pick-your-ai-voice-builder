// What the voice says per route (N-1, N-2, N-3, S-2), walked through the engine to each route's plan:
// - each route's finished plan has its own spoken summary (an app: its price, whether chats train
//   its models and its limits; an API: its cost at your use and its score; a hosted model: cost at
//   your use and speed; a rented GPU: hourly and monthly price and speed; a server to buy: speed
//   with every session busy and its price up front), never one template for all;
// - "compare them" at a shortlist of options compares those options (compareActions), and the rail
//   keeps its shortlist (the comparison view shows them, compare.js follows state.compare);
// - another route is offered at most once per conversation, and never inside a split;
// - in a split, a question every part shares says it is for both parts.
// Run: node app/routevoice.check.mjs
import assert from 'node:assert/strict';
import { applyTurn, context, initialState, narrate, parseAction, viewModel } from './engine.js';
import { withMode } from './mode.js';
import { localActions, readLocally } from './nav-words.js';
import { faultsOf, spokenLine } from './speech.js';
import { ROUTES } from '../scripts/ui-lib.mjs';

let failed = 0;
const check = (label, fn) => {
  try {
    fn();
    console.log(`ok   ${label}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${label}\n     ${error.message}`);
  }
};

/** Walk `steps` ("set:x:" takes the first option the shortlist offers); every spoken line. */
function walk(steps, mode = 'simple') {
  let s = withMode(initialState(), mode);
  const lines = [];
  for (let a of steps) {
    if (/^set:\w+:$/.test(a))
      a = (context(s).shortlist ?? []).map((x) => x.action).find((x) => x?.startsWith(a)) ?? a;
    const out = applyTurn(s, parseAction(s, a));
    const { voice } = narrate(s, out.state, out.events, { turn: lines.length + 1 });
    lines.push({ line: spokenLine(voice), voice });
    s = out.state;
  }
  return { s, lines };
}
const finish = (steps) => {
  const { s, lines } = walk(steps);
  const first = context(s).shortlist?.[0]?.action;
  return first && !context(s).candidate ? walk([...steps, first]) : { s, lines };
};

// Each route's plan, in the words of its kind.
const KINDS = {
  // A free plan whose sourced limits cover the use can lead (D-2): "no fee", and its "unlimited".
  app: [/a month|\bno fee\b/, /train its models/, /limits?\b|unlimited/],
  api: [/a month at your use/, /scores|reports|no .*score/],
  hosted: [/ on /, /a month at your use/, /tokens a second/],
  rent: [/an hour/, /a month at your hours/, /tokens a second/],
  colo: [/up front/, /every session busy/],
};
const said = new Set();
for (const [route, words] of Object.entries(KINDS))
  check(`the ${route} plan has its own spoken summary`, () => {
    const { lines } = finish(ROUTES[route]);
    const last = lines.at(-1);
    assert.ok(last.voice.result, `no result line: ${last.line}`);
    for (const re of words) assert.match(last.line, re, last.line);
    assert.deepEqual(faultsOf(last.voice), [], last.line);
    const template = last.line.replace(/^[^:]*:/, '').replace(/[\d$,.]+/g, '#');
    assert.ok(!said.has(template), `the same template as another route: ${last.line}`);
    said.add(template);
  });

// "Compare them" at each shortlist of options compares those options, not an empty table.
for (const route of ['app', 'api', 'hosted', 'rent'])
  check(`"compare them" compares the ${route} shortlist`, () => {
    const steps = ROUTES[route].filter((a) => !/^set:\w+:$/.test(a));
    let { s } = walk(steps);
    const vm = viewModel(s);
    const actions = localActions(readLocally('compare them', { steps: vm.displayed }), s, vm);
    assert.ok(actions?.[0]?.type === 'compare', 'no comparison');
    const listed = new Set((context(s).shortlist ?? []).map((x) => x.action));
    for (const v of actions[0].values)
      assert.ok(listed.has(`set:${actions[0].slot}:${v}`), `${v} is not on the shortlist`);
    s = applyTurn(s, actions).state;
    assert.ok(s.compare?.n > 0, 'the comparison is not numbered for the view');
    assert.ok(!viewModel(s).sections.some((x) => x.type === 'table'), 'an empty table on the rail');
  });

// Another route is offered once per conversation, and never inside a split.
const OFFER = /\binstead\?/;
check('another route is offered at most once per conversation', () => {
  for (const mode of ['simple', 'advanced']) {
    let s = withMode(initialState(), mode);
    let offers = 0;
    for (const a of [...ROUTES.api, 'reset', ...ROUTES.hosted, 'set:route:rented_gpu']) {
      const acts = a === 'reset' ? parseAction(s, 'set:fromCode:true') : parseAction(s, a);
      const out = applyTurn(s, acts);
      const { text } = narrate(s, out.state, out.events, { turn: 1 });
      if (OFFER.test(text) && !/None|No /.test(text)) offers += 1;
      s = out.state;
    }
    assert.ok(offers <= 1, `${offers} offers in ${mode} mode`);
  }
});

// A split's shared question says it is for both parts.
check('a split asks its shared usage question for both parts', () => {
  const { lines } = walk([
    'set:forTeam:true',
    'set:org:company',
    'set:route:hybrid',
    'set:legs:own_server.restricted.50+model_api.public.50',
  ]);
  const line = lines.at(-1).line;
  if (/How much will it be used\?/.test(line)) assert.match(line, /for both parts/, line);
  assert.doesNotMatch(line, /restricted data on your own server\. How much/, line);
});

console.log(`${failed ? 'FAIL' : 'ok  '} route voice: ${failed} failing`);
if (failed) process.exitCode = 1;
