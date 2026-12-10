// Session recording's two switches: the server's VOICE_DEMO_RECORD and the visitor's "Record this
// session". Off sends nothing; a failed save is reported to its caller, never thrown; the notice
// comes once. Run: node app/session-log.check.mjs
import assert from 'node:assert/strict';
import {
  createRecorder,
  recordFlag,
  recordNotice,
  records,
  recordStatus,
  visitorRecords,
} from './session-log.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('VOICE_DEMO_RECORD is on unless it says off', () => {
  for (const v of [undefined, '', '1', 'true', 'on', 'yes']) assert.equal(recordFlag(v), true, v);
  for (const v of ['0', 'false', 'FALSE', 'off', ' no ']) assert.equal(recordFlag(v), false, v);
});

check("the visitor's switch is on until they turn it off", () => {
  assert.equal(visitorRecords(null), true);
  assert.equal(visitorRecords('1'), true);
  assert.equal(visitorRecords('0'), false);
});

check('a turn is sent only when the server and the visitor both record', () => {
  assert.equal(records(true, true), true);
  assert.equal(records(true, false), false);
  assert.equal(records(false, true), false);
  assert.equal(records(undefined, true), false); // config not loaded yet
});

/** A recorder over a fake /api/trace: what it sent, what it reported. */
function harness({ fail = false } = {}) {
  const t = { sent: [], failed: [], notices: [], server: true, visitor: true };
  t.record = createRecorder({
    post: (entry) => {
      t.sent.push(entry);
      return fail ? Promise.reject(new Error('503 stubbed')) : Promise.resolve({ ok: true });
    },
    on: () => records(t.server, t.visitor),
    onFailed: (error) => t.failed.push(error.message),
    onFirstTurn: (entry) => t.notices.push(entry.turn),
  });
  return t;
}

check('switched off by the visitor or the server, nothing is sent', async () => {
  const t = harness();
  t.visitor = false;
  assert.equal(await t.record({ type: 'turn', turn: 1 }), null);
  t.visitor = true;
  t.server = false;
  assert.equal(await t.record({ type: 'turn', turn: 2 }), null);
  assert.equal(await t.record({ type: 'correction', turn: 2 }), null);
  assert.deepEqual(t.sent, []);
  assert.deepEqual(t.notices, []);
});

check('the notice comes once, after the first stored turn', async () => {
  const t = harness();
  assert.equal(await t.record({ type: 'timing', turn: 1 }), true);
  assert.deepEqual(t.notices, []);
  assert.equal(await t.record({ type: 'turn', turn: 1 }), true);
  assert.equal(await t.record({ type: 'turn', turn: 2 }), true);
  assert.deepEqual(t.notices, [1]);
});

check('a failed save resolves false and reports the error; no notice', async () => {
  const t = harness({ fail: true });
  assert.equal(await t.record({ type: 'turn', turn: 1 }), false);
  assert.deepEqual(t.failed, ['503 stubbed']);
  assert.deepEqual(t.notices, []);
});

check('the notice and the status name what is stored and where', () => {
  const s = '2026-12-07T10-00-00-000Z';
  assert.match(recordNotice(s), /what you say, type or tap/);
  assert.match(recordNotice(s), /build before and after/);
  assert.ok(recordNotice(s).includes(`app/sessions/${s}.jsonl`));
  assert.ok(recordStatus({ server: true, visitor: true, session: s }).includes(`${s}.jsonl`));
  assert.match(recordStatus({ server: true, visitor: true, session: s, failed: 'x' }), /failed: x/);
  assert.match(recordStatus({ server: true, visitor: false, session: s }), /nothing is saved/);
  assert.match(recordStatus({ server: false, visitor: true, session: s }), /VOICE_DEMO_RECORD/);
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.stack.split('\n').slice(0, 4).join('\n     ')}`);
  }
}
process.exit(failed ? 1 : 0);
