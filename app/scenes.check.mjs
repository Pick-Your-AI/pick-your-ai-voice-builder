// Every route's figure reflects the parts chosen (bench/build.js): the nodes drawn are the nodes
// chosen (your own machines as counted, the nodes the load needs for servers to buy, a hybrid's
// own leg), the spare is the one faded, nothing is drawn before a setup is picked, a rented
// server draws every GPU it rents, and a picked offer is the one the scene names. The opening's
// count (cloud-census.js) narrows with every route, the help-me-choose path included.
// Run: node app/scenes.check.mjs
import assert from 'node:assert/strict';
import { buildBench, rackTag, sceneOf, sceneTag } from './bench/build.js';
import { cloudCaption, cloudLeft, cloudFocus } from './cloud-census.js';
import { makeContext } from './domain.js';
import { COLLECTIONS } from './providers.js';

const svgOf = (c) =>
  buildBench(c, {})
    .parts.map((p) => p.svg)
    .join('');
const count = (svg, re) => (svg.match(re) ?? []).length;
const nodesDrawn = (svg) => count(svg, /data-node="/g);
const spareDrawn = (svg) => count(svg, /data-node="\d+" class="bench-spare-unit"/g);
let checks = 0;
const ok = (name) => {
  checks += 1;
  console.log(`ok   ${name}`);
};

// Your own servers: every setup the list offers, drawn with its own machine count.
for (const concurrency of [16, 64, 256]) {
  const base = { route: 'own_server', org: 'company', model: 'q35b', concurrency };
  const open = makeContext(base);
  assert.equal(nodesDrawn(svgOf(open)), 0, 'no setup picked: no node is drawn as the pick');
  assert.equal(rackTag(sceneOf(open))[0], 'server count not known yet');
  const seen = new Set();
  for (const s of COLLECTIONS.solutions(open)) {
    const key = `${s.hwId}x${s.count}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const c = makeContext({
      ...base,
      hw: s.hwId,
      count: s.count,
      recipe: s.recipe,
      engine: s.engineId,
    });
    const scene = sceneOf(c);
    const want = c.hw.countUnit === 'gpu' ? 1 : s.count;
    assert.equal(nodesDrawn(svgOf(c)), want, `${key}: ${want} machines chosen`);
    assert.equal(scene.machine.nodes.n, want, `${key}: the scene counts ${want}`);
    assert.match(
      rackTag(scene)[0],
      new RegExp(`^${want} servers?\\b`),
      `${key}: the tag says ${want}`,
    );
  }
}
ok('own servers: every setup draws as many machines as it has, none before one is picked');

// Servers to buy: every system on the list, with and without a spare node.
for (const concurrency of [16, 64, 256])
  for (const nodesSpare of [0, 1]) {
    const base = { route: 'buy_or_colo', org: 'company', model: 'q35b', concurrency, nodesSpare };
    const open = makeContext(base);
    assert.equal(nodesDrawn(svgOf(open)), 0, 'no system picked: an empty rack');
    for (const x of open.shortlist ?? []) {
      if (x.route !== 'buy_or_colo') continue;
      const c = makeContext({ ...base, system: x.id });
      const nodes = c.candidate?.load?.nodes;
      if (!nodes || !sceneOf(c).machine?.hw) continue; // a system known by name only: an outline
      const svg = svgOf(c);
      const machines = sceneOf(c).machine.nodes.n;
      assert.equal(machines % nodes, 0, `${x.id}: ${machines} machines for ${nodes} nodes`);
      assert.equal(nodesDrawn(svg), machines, `${x.id} at ${concurrency}: every node drawn`);
      assert.equal(spareDrawn(svg), nodesSpare && machines > 1 ? 1 : 0, `${x.id}: the spare`);
      assert.match(rackTag(sceneOf(c))[0], new RegExp(`^${machines} servers?\\b`));
    }
  }
ok('servers to buy: every node the load needs is drawn, the spare faded, the tag agrees');

// A hybrid's own-server leg: its machines, every one.
for (const n of [1, 2, 6]) {
  const c = makeContext({
    org: 'company',
    family: 'qwen',
    model: 'q35b',
    concurrency: 64,
    route: 'hybrid',
    legs: 'own_server.restricted.50+model_api.public.50',
    hw: 'studiom5u',
    count: n,
  });
  if (!c.hw) continue;
  const leg = sceneOf(c).legs.find((l) => l.local);
  assert.equal(nodesDrawn(svgOf(c)), leg.machine.nodes.n, `hybrid leg of ${n} machines`);
}
ok("a hybrid's own leg draws all its machines");

// Offers: the scene names the picked one (never the first on the list), a rental every GPU.
const offers = [
  ['assistant_app', 'hostedPlan', {}],
  ['model_api', 'apiModel', { fromCode: true }],
  ['hosted_weights', 'endpoint', { model: 'q35b', family: 'qwen' }],
  ['rented_gpu', 'rental', { model: 'q35b', family: 'qwen', hours: 200 }],
];
for (const [route, slot, extra] of offers) {
  const open = makeContext({ route, ...extra });
  assert.equal(sceneOf(open).cand, null, `${route}: nothing picked, nothing drawn as the pick`);
  for (const x of (open.shortlist ?? []).slice(0, 12)) {
    const id = /^set:[^:]+:(.+)$/.exec(x.action ?? '')?.[1];
    if (!id) continue;
    const c = makeContext({ route, ...extra, [slot]: id });
    const s = sceneOf(c);
    if (!c.candidate) continue;
    assert.equal(s.cand?.title, c.candidate.title, `${route}: the scene is the picked ${id}`);
    assert.ok(
      sceneTag(s).join(' ').includes(c.candidate.title) || s.rental,
      `${route}: tag names it`,
    );
    if (s.rental) assert.equal(count(svgOf(c), /data-gpu="/g), s.rental.gpus, `${id}: every GPU`);
  }
}
ok('offers: the picked one is drawn and named; a rented server draws every GPU it rents');

// The opening's count narrows on every route, and on the help-me-choose path.
const total = cloudLeft(cloudFocus({})).total;
for (const route of ['own_device', 'assistant_app', 'model_api', 'hosted_weights', 'rented_gpu'])
  assert.ok(cloudLeft(cloudFocus({ route })).left < total, `${route} narrows the count`);
for (const route of ['own_server', 'buy_or_colo'])
  assert.ok(cloudLeft(cloudFocus({ route, org: 'company' })).left < total, `${route} narrows`);
const advice = [
  { advice: true, needs: 'private', dataBoundary: 'device_only' },
  {
    advice: true,
    needs: 'private',
    dataBoundary: 'device_only',
    device: 'windows',
    hw: 'winlaptop16',
  },
  {
    advice: true,
    needs: 'private',
    dataBoundary: 'device_only',
    device: 'windows',
    hw: 'winlaptop16',
    family: 'gemma',
    model: 'gemmae2',
  },
];
let last = total;
for (const v of advice) {
  const { left } = cloudLeft(cloudFocus(v));
  assert.ok(left < last, `help me choose narrows: ${left} after ${last}`);
  assert.ok(left > 0, 'never 0: an unknown narrows nothing');
  assert.match(cloudCaption(v).head, / of .* fit your answers$/);
  last = left;
}
ok('the opening count narrows on every route and down the help-me-choose path');

console.log(`\n${checks} scene checks passed.`);
