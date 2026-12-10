// The simple rail's questions: the routes as pills on the first question, the phones first when
// "Which phone is it?" is asked, machines that carry their kind for Show all's tabs, and step
// chips that show the distinguishing part of a pick.
// Run: node app/rail.check.mjs
import assert from 'node:assert/strict';
import { applyTurn, initialState, parseAction, viewModel } from './engine.js';
import { phrases } from './domain.js';
import { chipText, machineName } from './rail-words.js';
import catalog from './catalog.json' with { type: 'json' };
import plans from './offers/plans.json' with { type: 'json' };
import api from './offers/api.json' with { type: 'json' };
import endpoints from './offers/endpoints.json' with { type: 'json' };

let failed = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
const play = (...actions) =>
  actions.reduce((s, a) => applyTurn(s, parseAction(s, a)).state, initialState());
const items = (vm) =>
  vm.sections.filter((s) => s.items).flatMap((s) => [...s.items, ...(s.more ?? [])]);

check('the first question offers the app, code and team routes as short pills', () => {
  const routes = items(viewModel(initialState())).filter((it) => it.route);
  assert.deepEqual(
    routes.map((it) => it.action),
    ['set:route:assistant_app', 'set:fromCode:true', 'set:forTeam:true'],
  );
  for (const it of routes) {
    assert.ok(it.short && it.short.length < it.label.length, `${it.key} has a shorter label`);
    assert.ok(!it.short.includes('{'), `${it.key}'s short label is a phrase`);
  }
});

check('"Which phone is it?" puts the phones before the other devices', () => {
  const vm = viewModel(
    play('set:advice:true', 'set:needs:everyday', 'set:device:phone', 'set:route:own_device'),
  );
  assert.equal(vm.displayed[0], 'device');
  const heading = vm.sections.find((s) => s.type === 'heading');
  assert.equal(heading.text, phrases.say('heading.device.phone'));
  const lists = vm.sections.filter((s) => s.items?.length);
  assert.match(lists[0].items[0].action, /^set:hw:/, 'the first rows are phones');
  assert.equal(lists[0].items[0].kind, 'phone');
});

check('machines carry their kind and drawing for Show all', () => {
  const vm = viewModel(play('set:family:qwen', 'set:model:qflash'));
  const hw = items(vm).filter((it) => /^set:hw:/.test(it.action ?? ''));
  assert.ok(hw.length > 5, `${hw.length} machines listed`);
  for (const it of hw) assert.ok(it.kind && it.shape, `${it.action} has kind and shape`);
});

check('step chips keep the part that tells picks apart', () => {
  assert.equal(chipText('Desktop · RTX 5090', 'Machine'), 'RTX 5090');
  assert.equal(chipText('MacBook Pro · M5 Max', 'Machine'), 'MacBook Pro · M5 Max');
  assert.equal(chipText('Lium · 1 × A100 PCIe 80GB', 'Rental'), 'Lium · 1 × A100 PCIe 80GB');
  assert.equal(chipText('Engine: llama.cpp', 'Engine'), 'llama.cpp');
  assert.equal(chipText('single sign-on', 'Must have'), 'Single sign-on');
  assert.equal(chipText('gpt-oss-120b', 'Model'), 'gpt-oss-120b');
  assert.equal(chipText('Context 32K', 'Context'), '32K');
  assert.deepEqual(machineName('Workstation · RTX PRO 6000'), {
    name: 'RTX PRO 6000',
    kind: 'Workstation',
  });
});

check('step chips show every catalog name with its catalog casing (V-4: no "Gpt-oss 120b")', () => {
  const names = [
    ...catalog.models.flatMap((m) => [`${m.l1} ${m.l2}`, m.l1]),
    ...catalog.hardware.map((h) => h.label),
    ...catalog.engines.map((e) => e.name),
    ...catalog.families.map((f) => f.name),
    ...plans.plans.map((p) => p.title),
    ...api.providers.map((p) => p.name),
    ...endpoints.endpoints.map((e) => e.name),
  ].filter(Boolean);
  assert.ok(names.length > 150, `${names.length} names`);
  // A chip may drop a generic kind in front ("Desktop · "), never change a letter's case.
  const bad = names.filter((n) => !n.endsWith(chipText(n, 'Model')));
  assert.deepEqual(bad, []);
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
