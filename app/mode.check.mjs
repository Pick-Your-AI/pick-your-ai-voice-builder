// The Advanced switch is a pure view setting: the engine's detail level follows it, and nothing
// else about the state changes (no turn, no reply, no undo entry).
// Run: node app/mode.check.mjs
import assert from 'node:assert/strict';
import { DETAIL, modeOf, withMode } from './mode.js';
import { applyTurn, detailOf, initialState } from './engine.js';

const s0 = initialState();
const adv = withMode(s0, 'advanced');
assert.equal(detailOf(adv), DETAIL.advanced, 'advanced is the fullest detail level');
assert.equal(modeOf(adv), 'advanced');
const back = withMode(adv, 'simple');
assert.equal(detailOf(back), DETAIL.simple, 'simple is the plainest detail level');
assert.equal(modeOf(back), 'simple');
assert.deepEqual(
  { ...adv, detailOverride: s0.detailOverride },
  s0,
  'only the detail level moves with the switch',
);
// An undone or redone turn that changed the detail level still updates the switch.
const turn = applyTurn(s0, [{ type: 'detail', delta: 4 }]);
assert.equal(modeOf(turn.state), 'advanced');
console.log('ok   the Advanced switch moves only the detail level');
