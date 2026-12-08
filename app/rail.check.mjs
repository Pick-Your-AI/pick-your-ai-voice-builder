// The simple rail's questions: the routes as pills on the first question, the phones first when
// "Which phone is it?" is asked, machines that carry their kind for Show all's tabs, and step
// chips that show the distinguishing part of a pick.
// Run: node app/rail.check.mjs
import assert from 'node:assert/strict';
import { applyTurn, initialState, parseAction, viewModel } from './engine.js';
import { phrases } from './domain.js';
import { chipText, machineName } from './rail-words.js';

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
    ['set:route:assistant_app', 'set:fromCode:true', 'focus:org'],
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
  assert.equal(chipText('MacBook Pro · M5 Max', 'Machine'), 'MacBook Pro M5 Max');
  assert.equal(chipText('Engine: llama.cpp', 'Engine'), 'llama.cpp');
  assert.equal(chipText('Context 32K', 'Context'), '32K');
  assert.deepEqual(machineName('Workstation · RTX PRO 6000'), {
    name: 'RTX PRO 6000',
    kind: 'Workstation',
  });
});

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
