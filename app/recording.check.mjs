// Opt-in recording: the PII scrubber, the consent and trace rules every side shares
// (recording-policy.js), and the local server's file store (recording-store.mjs): no consent, no
// line; the local-dev override; delete; scrubbing before the write.
// Run: node app/recording.check.mjs
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CONSENT_VERSION,
  LIMITS,
  RETENTION_DAYS,
  RETENTION_MS,
  countryCode,
  deviceClass,
  isSessionId,
  newSessionId,
  parseConsent,
  scrubDeep,
  scrubText,
  storedRecord,
  traceKey,
} from './recording-policy.js';
import { createRecordingStore } from './recording-store.mjs';

// ---------- scrubber: what must go ----------
const scrubbed = [
  ['mail me at jane.doe+x@example.co.uk please', 'mail me at [email] please'],
  ['JANE@EXAMPLE.COM', '[email]'],
  ['it is lars at pickyour dot ai', 'it is [email]'],
  ['j.doe at mail dot example dot com', '[email]'],
  ['call +31 6 1234 5678 tomorrow', 'call [phone] tomorrow'],
  ['+44 (0)20 7946 0958', '[phone]'],
  ['+1-415-555-0123', '[phone]'],
  ['(415) 555-0123 or 415.555.0123', '[phone] or [phone]'],
  ['bel 06 12345678 of 020 123 4567', 'bel [phone] of [phone]'],
  ['0612345678', '[phone]'],
  ['card 4111 1111 1111 1111 exp', 'card [card] exp'],
  ['4111-1111-1111-1111', '[card]'],
  ['378282246310005', '[card]'],
  ['NL91 ABNA 0417 1643 00 thanks', '[iban] thanks'],
  ['DE89 3704 0044 0532 0130 00', '[iban]'],
  ['iban nl91abna0417164300', 'iban [iban]'],
  ['GB29NWBK60161331926819', '[iban]'],
  ['I live at 221B Baker Street, London', 'I live at [address], London'],
  ['1600 Pennsylvania Ave.', '[address]'],
  ['12 main street', '[address]'],
  ['Hauptstraße 5, Berlin', '[address], Berlin'],
  ['Keizersgracht 123', '[address]'],
  ['Am Lindenweg 12a', 'Am [address]'],
  ['12 rue de Rivoli', '[address]'],
  ['Via Roma 10', '[address]'],
];
for (const [input, expected] of scrubbed) assert.equal(scrubText(input), expected, input);
console.log(`ok   scrubber removes ${scrubbed.length} emails, phones, cards, IBANs and addresses`);

// ---------- scrubber: what must stay (the demo's own vocabulary) ----------
const kept = [
  'run Qwen3-235B-A22B on 2 RTX 4090 cards for $1,299',
  'on 2026-12-08 at 08:30, 128 GB, 0.5 tokens per second',
  'a 70B model on a 2 TB solid state drive',
  'connect 2 GPUs via NVLink 4',
  'budget 10000 dollars, 1234567 tokens per day',
  'version 1.2.3.4 on port 8080',
  'send 0 100 200 300 users',
  '64 users at 30 tokens per second',
  'the M5 Max with 128 GB, about 3500 euros',
  'llama-3.1-8b-instruct q4_k_m at 32k context',
  'set:hw:m5max',
  '2026-12-08T10-00-00-000Z',
  'I want it the cheap way',
];
for (const text of kept) assert.equal(scrubText(text), text, text);
console.log(`ok   scrubber keeps ${kept.length} ordinary demo sentences unchanged`);

// Deep, non-strings untouched, long input bounded, no catastrophic backtracking.
assert.deepEqual(
  scrubDeep({ a: ['x@y.io', 3, null, true], b: { c: '+31 6 1234 5678' }, n: 4111111111111111 }),
  { a: ['[email]', 3, null, true], b: { c: '[phone]' }, n: 4111111111111111 },
);
assert.equal(scrubDeep({ a: { b: { c: 'deep' } } }, 2).a.b, null, 'deeper than the limit: dropped');
assert.equal(scrubText(''), '');
assert.equal(scrubText(null), null);
{
  const started = performance.now();
  const hostile = [
    '1 '.repeat(5000),
    'a'.repeat(9000),
    '0'.repeat(9000),
    'x at '.repeat(2000),
    '12 A B C D E F '.repeat(800),
    '+1 '.repeat(3000),
  ];
  for (const s of hostile) assert.ok(scrubText(s).length <= 8000);
  assert.ok(performance.now() - started < 2000, 'scrubbing hostile input stays fast');
}
console.log('ok   scrubber walks JSON, bounds input and stays fast on hostile strings');

// ---------- consent and trace rules ----------
assert.equal(RETENTION_DAYS, 365);
assert.equal(RETENTION_MS, 365 * 86_400_000);
const ids = new Set(Array.from({ length: 200 }, newSessionId));
assert.equal(ids.size, 200);
for (const id of ids) assert.ok(isSessionId(id), id);
for (const bad of ['', 'abc', '2026-12-08T10-00-00-000Z', `${newSessionId()}x`, 42, null])
  assert.equal(isSessionId(bad), false, String(bad));

// A valid session key whose last group looks like a phone number to the text scrubber.
const sid = 'abcdefab-cdef-4321-a123-061234567890';
const status = (fn) => {
  try {
    fn();
    return 200;
  } catch (error) {
    return error.status;
  }
};
assert.deepEqual(parseConsent({ session: sid, granted: true, version: CONSENT_VERSION }), {
  session: sid,
  granted: true,
  version: CONSENT_VERSION,
});
assert.equal(
  parseConsent({ session: sid, granted: false }).granted,
  false,
  'withdrawing needs no version',
);
assert.equal(
  status(() => parseConsent({ session: sid, granted: true })),
  409,
);
assert.equal(
  status(() => parseConsent({ session: sid, granted: 'yes' })),
  400,
);
assert.equal(
  status(() => parseConsent({ session: 'x', granted: true })),
  400,
);
assert.equal(
  status(() => parseConsent(null)),
  400,
);
assert.deepEqual(traceKey({ sid, seq: 3 }), { session: sid, seq: 3 });
assert.deepEqual(traceKey({ sid, seq: Number.MAX_SAFE_INTEGER }), {
  session: sid,
  seq: Number.MAX_SAFE_INTEGER,
});
for (const bad of [
  { seq: 1 },
  { sid, seq: 0 },
  { sid, seq: 1.5 },
  { sid, seq: '2' },
  { sid, seq: Number.MAX_SAFE_INTEGER + 1 },
  null,
])
  assert.equal(
    status(() => traceKey(bad)),
    400,
    JSON.stringify(bad),
  );

assert.equal(deviceClass('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'), 'phone');
assert.equal(deviceClass('Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari'), 'phone');
assert.equal(deviceClass('Mozilla/5.0 (Linux; Android 15; SM-X910) Safari'), 'tablet');
assert.equal(deviceClass('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'), 'tablet');
assert.equal(deviceClass('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140'), 'desktop');
assert.equal(deviceClass(''), null);
assert.equal(countryCode('NL'), 'NL');
assert.equal(countryCode('T1'), 'T1');
assert.equal(countryCode('Netherlands'), null);
assert.equal(countryCode(undefined), null);
console.log('ok   consent, trace key, session ID, device and country rules');

// ---------- what a record becomes ----------
{
  const turn = storedRecord({
    type: 'turn',
    step: 'route',
    input: { kind: 'typed', text: 'my number is 06 12345678' },
    reply: 'r'.repeat(LIMITS.replyText + 50),
    spoken: null,
    actions: [{ type: 'set', slot: 'route', value: 'local', note: 'jane@example.com' }],
    events: [],
    before: { values: {}, notes: ['ignored'] },
    after: { values: { route: 'local' }, literacy: 'plain' },
  });
  assert.equal(turn.kind, 'turn');
  assert.equal(turn.row.input_text, 'my number is [phone]');
  assert.equal(turn.row.input_mode, 'typed');
  assert.equal(turn.row.reply_text.length, LIMITS.replyText);
  assert.equal(turn.row.spoken_text, null);
  const choices = JSON.parse(turn.row.choices_json);
  assert.equal(choices.actions[0].note, '[email]', 'choices are scrubbed too');
  assert.deepEqual(choices.after, { route: 'local' });
  assert.equal(choices.before.notes, undefined, 'only the values of a state are kept');

  const click = storedRecord({ type: 'turn', input: { kind: 'click', action: 'set:route:local' } });
  assert.equal(click.row.input_text, 'set:route:local');
  assert.equal(click.row.input_mode, 'click');
  assert.equal(storedRecord({ type: 'turn', input: { kind: 'hacked' } }).row.input_mode, null);
  const ignored = storedRecord({
    type: 'ignored',
    reason: 'not addressed',
    step: 'route',
    input: { kind: 'speech', text: 'hello there' },
  });
  assert.equal(ignored.row.error, 'ignored: not addressed');
  assert.equal(ignored.row.step, 'route');
  assert.equal(ignored.row.input_mode, 'speech');
  const error = storedRecord({
    type: 'error',
    message: 'Jev failed',
    step: 'route',
    input: { kind: 'typed', text: 'hello there' },
  });
  assert.equal(error.row.error, 'Jev failed');
  assert.equal(error.row.step, 'route');
  assert.equal(error.row.input_mode, 'typed');
  assert.equal(error.row.input_text, 'hello there');
  const correction = storedRecord({
    type: 'correction',
    ref: 4,
    note: 'meant the 4-bit one',
    expected: { values: { model: 'q35b' } },
  });
  assert.equal(correction.row.input_mode, 'correction');
  assert.deepEqual(JSON.parse(correction.row.choices_json), {
    turn: 4,
    expected: { model: 'q35b' },
  });
  assert.equal(
    storedRecord({ type: 'flag', ref: 2, via: 'voice', said: 'wrong' }).row.input_mode,
    'flag',
  );
  const timing = storedRecord({
    type: 'timing',
    ref: 7,
    turn: 7,
    sid,
    seq: 8,
    total: 900,
    endOfSpeech: 'mic level',
    nested: { no: 1 },
    long: 'x'.repeat(40),
  });
  assert.deepEqual(timing, {
    kind: 'timing',
    ref: 7,
    timings: JSON.stringify({ total: 900, endOfSpeech: 'mic level' }),
  });
  assert.deepEqual(
    storedRecord({ type: 'timing', total: 1 }),
    { kind: 'skip' },
    'no turn to attach to',
  );
  assert.deepEqual(storedRecord({ type: 'history', at: 1 }), { kind: 'skip' });
  const huge = storedRecord({
    type: 'turn',
    input: { kind: 'typed', text: 'hi' },
    events: Array.from({ length: 2000 }, (_, i) => ({ type: 'note', text: `event ${i}` })),
  });
  assert.equal(huge.row.choices_json, null, 'choices over the cap are dropped, the turn is kept');
}
console.log('ok   records become capped, scrubbed rows; timings attach to their turn');

// ---------- the local server's store ----------
const dir = await mkdtemp(join(tmpdir(), 'vb-recording-'));
try {
  const store = createRecordingStore({ dir });
  assert.equal(store.recording, 'opt-in');
  const record = (extra) => ({
    session: '2026-12-08T10-00-00-000Z',
    sid,
    seq: 1,
    type: 'turn',
    turn: 1,
    input: { kind: 'speech', text: 'reach me at jane@example.com' },
    ...extra,
  });
  const lines = async (name = '2026-12-08T10-00-00-000Z') => {
    try {
      return (await readFile(join(dir, `${name}.jsonl`), 'utf8')).split('\n').filter(Boolean);
    } catch {
      return [];
    }
  };
  const refusedError = async (p) => {
    try {
      await p;
      return null;
    } catch (error) {
      return error;
    }
  };
  const refused = async (p) => (await refusedError(p))?.status ?? 200;

  // No consent: refused with consent: false, nothing written.
  const noConsent = await refusedError(store.trace(record()));
  assert.equal(noConsent?.status, 403);
  assert.equal(noConsent?.consent, false);
  assert.deepEqual(noConsent?.body, {
    error: 'No recording consent for this session',
    consent: false,
  });
  assert.equal(await refused(store.trace(record({ sid: undefined }))), 400);
  assert.deepEqual(await lines(), []);

  // Consent: the line is written, scrubbed; expiresAt is created + RETENTION_MS.
  const granted = await store.consent(
    { session: sid, granted: true, version: CONSENT_VERSION },
    { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
  );
  await store.trace(record({ nested: { sid: '020 123 4567' } }));
  const [line] = await lines();
  const saved = JSON.parse(line);
  assert.equal(saved.sid, sid);
  assert.equal(saved.nested.sid, '[phone]');
  assert.equal(saved.input.text, 'reach me at [email]');
  assert.ok(saved.savedAt);
  const consents = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'));
  assert.equal(consents[sid].device, 'desktop');
  assert.equal(granted.expiresAt, consents[sid].created + RETENTION_MS);

  // Withdraw: refused at once; re-granting within retention preserves the original created time.
  const withdrawnRes = await store.consent({ session: sid, granted: false });
  assert.deepEqual(withdrawnRes, { ok: true, recording: false, version: CONSENT_VERSION });
  const withdrawn = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[sid];
  assert.equal(withdrawn.device, null);
  assert.ok(withdrawn.withdrawnAt);
  assert.equal(await refused(store.trace(record({ seq: 2 }))), 403);
  assert.equal((await lines()).length, 1);

  // Delete: this ID's lines and consent go; other lines stay.
  const renewed = await store.consent({ session: sid, granted: true, version: CONSENT_VERSION });
  assert.equal(renewed.expiresAt, consents[sid].created + RETENTION_MS);
  assert.equal(
    JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[sid].created,
    consents[sid].created,
    're-granting consent preserves the first consent timestamp',
  );
  const other = newSessionId();
  await store.consent({ session: other, granted: true, version: CONSENT_VERSION });
  await store.trace(record({ sid: other, seq: 1 }));
  await store.trace(record({ session: 'second', seq: 3 }));
  assert.equal(await refused(store.remove('nope')), 400);
  assert.deepEqual(await store.remove(sid), { ok: true, deleted: { turns: 2, session: 1 } });
  assert.deepEqual(
    (await lines()).map((l) => JSON.parse(l).sid),
    [other],
  );
  assert.ok(!(await readdir(dir)).includes('second.jsonl'), 'an emptied file is removed');
  assert.equal(JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[sid], undefined);
  assert.equal(await refused(store.trace(record({ seq: 4 }))), 403);

  // The local-dev override records without asking, still scrubbed.
  const dev = createRecordingStore({ dir, withoutConsent: true });
  assert.equal(dev.recording, true);
  const conversation = newSessionId();
  await dev.trace({
    session: conversation,
    sid: 'jane@example.com',
    type: 'turn',
    input: { text: 'call 020 123 4567' },
  });
  const local = JSON.parse((await lines(conversation))[0]);
  assert.equal(local.sid, '[email]');
  assert.equal(local.input.text, 'call [phone]');
  await store.trace(record({ session: conversation, sid: other }));
  await dev.trace({ session: '2026-12-08T10-00-01-000Z', type: 'turn' });
  assert.equal(await refused(store.removeConversation(conversation)), 403);
  assert.deepEqual(await dev.removeConversation(conversation), {
    ok: true,
    deleted: { turns: 2, session: 0 },
  });
  assert.deepEqual(await lines(conversation), []);
  assert.equal((await lines()).length, 1, 'a separate conversation is kept');
  assert.equal(
    JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[other].version,
    CONSENT_VERSION,
  );
  assert.deepEqual(await dev.removeConversation('2026-12-08T10-00-01-000Z'), {
    ok: true,
    deleted: { turns: 1, session: 0 },
  });
  assert.equal(await refused(dev.removeConversation('review-labels')), 400);

  // Retention: 12-month boundary (just before vs at expiry), 409 on expired re-grant,
  // revocation and deletion on expired sessions, and malformed created timestamps.
  const now = Date.now();
  const expiring = newSessionId();
  const expiredCreated = now - RETENTION_MS;
  const allConsents = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'));
  allConsents[expiring] = {
    version: 'previous notice',
    created: expiredCreated,
    device: 'phone',
    withdrawnAt: null,
  };
  await writeFile(join(dir, 'consent.json'), `${JSON.stringify(allConsents, null, 2)}\n`);

  const realNow = Date.now;
  let clock = now - 1;
  Date.now = () => clock;
  try {
    // Outdated notice version is refused before re-consenting.
    const outdatedTrace = await refusedError(store.trace(record({ sid: expiring, seq: 1 })));
    assert.equal(outdatedTrace?.status, 403);
    assert.equal(outdatedTrace?.consent, false);

    // 1 ms before expiry: re-consenting succeeds and preserves original created timestamp.
    const justBefore = await store.consent(
      { session: expiring, granted: true, version: CONSENT_VERSION },
      { userAgent: 'Mozilla/5.0 (Windows NT 10.0)' },
    );
    assert.deepEqual(justBefore, {
      ok: true,
      recording: true,
      version: CONSENT_VERSION,
      expiresAt: now,
    });
    const beforeExpiryConsents = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'));
    assert.equal(beforeExpiryConsents[expiring].created, expiredCreated);

    // 1 ms before expiry: traces are still accepted and stamped with the active clock.
    const beforeTurn = await store.trace(
      record({ session: 'expiry-boundary', sid: expiring, seq: 1 }),
    );
    assert.deepEqual(beforeTurn, { ok: true, stored: true });
    const [storedBefore] = await lines('expiry-boundary');
    assert.equal(JSON.parse(storedBefore).savedAt, new Date(now - 1).toISOString());

    // Exact expiry boundary (created === now - RETENTION_MS): traces refused, re-grant returns 409.
    clock = now;
    const atExpiryTrace = await refusedError(
      store.trace(record({ session: 'expiry-boundary', sid: expiring, seq: 2 })),
    );
    assert.equal(atExpiryTrace?.status, 403);
    assert.equal(atExpiryTrace?.consent, false);
    assert.equal((await lines('expiry-boundary')).length, 1, 'expired trace writes nothing');

    const atExpiryGrant = await refusedError(
      store.consent({ session: expiring, granted: true, version: CONSENT_VERSION }),
    );
    assert.equal(atExpiryGrant?.status, 409);
    assert.equal(atExpiryGrant?.expired, true);
    assert.deepEqual(atExpiryGrant?.body, { error: 'Recording consent expired', expired: true });
    assert.equal(
      JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[expiring].created,
      expiredCreated,
      'expired re-grant does not overwrite created',
    );

    // Wrong notice version on an expired session still reports notice mismatch (not expired).
    const wrongVersionExpired = await refusedError(
      store.consent({ session: expiring, granted: true, version: 'old' }),
    );
    assert.equal(wrongVersionExpired?.status, 409);
    assert.equal(wrongVersionExpired?.expired, undefined);

    // Well past expiry (12 months + 1 day): still refused with 403 / 409.
    clock = now + 86_400_000;
    assert.equal(
      await refused(store.trace(record({ session: 'expiry-boundary', sid: expiring, seq: 3 }))),
      403,
    );
    const pastExpiryGrant = await refusedError(
      store.consent({ session: expiring, granted: true, version: CONSENT_VERSION }),
    );
    assert.equal(pastExpiryGrant?.status, 409);
    assert.equal(pastExpiryGrant?.expired, true);

    // Revocation on an expired session succeeds, clears device, and stamps withdrawnAt once.
    const revokeExpired = await store.consent({ session: expiring, granted: false });
    assert.deepEqual(revokeExpired, { ok: true, recording: false, version: CONSENT_VERSION });
    const revokedEntry = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[expiring];
    assert.equal(revokedEntry.device, null);
    assert.equal(revokedEntry.withdrawnAt, clock);
    assert.equal(revokedEntry.created, expiredCreated);

    clock += 5000;
    await store.consent({ session: expiring, granted: false });
    assert.equal(
      JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[expiring].withdrawnAt,
      now + 86_400_000,
      'repeated withdrawal keeps the original withdrawnAt timestamp',
    );

    // Deleting an expired session removes its turns and consent entry without touching others.
    assert.deepEqual(await store.remove(expiring), { ok: true, deleted: { turns: 1, session: 1 } });
    assert.ok(!(await readdir(dir)).includes('expiry-boundary.jsonl'));
    assert.equal(
      JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[expiring],
      undefined,
    );
    assert.equal((await lines()).length, 1, 'other sessions stay intact');
  } finally {
    Date.now = realNow;
  }

  // Missing or malformed created values in consent.json fail closed (403 on trace, 409 on re-grant)
  // and still allow withdrawal and deletion.
  const malformedCases = [
    ['missing', { version: CONSENT_VERSION, device: 'desktop', withdrawnAt: null }],
    ['null', { version: CONSENT_VERSION, created: null, device: 'desktop', withdrawnAt: null }],
    [
      'string',
      { version: CONSENT_VERSION, created: String(now), device: 'desktop', withdrawnAt: null },
    ],
    ['boolean', { version: CONSENT_VERSION, created: true, device: 'desktop', withdrawnAt: null }],
    ['object', { version: CONSENT_VERSION, created: {}, device: 'desktop', withdrawnAt: null }],
    ['zero', { version: CONSENT_VERSION, created: 0, device: 'desktop', withdrawnAt: null }],
    ['negative', { version: CONSENT_VERSION, created: -1, device: 'desktop', withdrawnAt: null }],
    ['null-entry', null],
    ['array-entry', []],
  ];
  for (const [label, entry] of malformedCases) {
    const badSid = newSessionId();
    const current = JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'));
    current[badSid] = entry;
    await writeFile(join(dir, 'consent.json'), `${JSON.stringify(current, null, 2)}\n`);

    const traceErr = await refusedError(store.trace(record({ sid: badSid, seq: 1 })));
    assert.equal(traceErr?.status, 403, `malformed created (${label}) refuses trace`);
    assert.equal(traceErr?.consent, false, `malformed created (${label}) reports consent: false`);

    const grantErr = await refusedError(
      store.consent({ session: badSid, granted: true, version: CONSENT_VERSION }),
    );
    assert.equal(grantErr?.status, 409, `malformed created (${label}) refuses re-grant`);
    assert.equal(grantErr?.expired, true, `malformed created (${label}) reports expired: true`);
    assert.deepEqual(
      JSON.parse(await readFile(join(dir, 'consent.json'), 'utf8'))[badSid],
      entry,
      `malformed created (${label}) leaves consent.json unchanged on 409`,
    );

    assert.deepEqual(await store.consent({ session: badSid, granted: false }), {
      ok: true,
      recording: false,
      version: CONSENT_VERSION,
    });
    assert.deepEqual(await store.remove(badSid), { ok: true, deleted: { turns: 0, session: 1 } });
  }

  // Non-finite numbers parsed from JSON overflow (Infinity / -Infinity) also fail closed.
  for (const [label, rawCreated] of [
    ['infinity', '1e309'],
    ['neg-infinity', '-1e309'],
  ]) {
    const infSid = newSessionId();
    const raw = `{"${infSid}":{"version":"${CONSENT_VERSION}","created":${rawCreated},"device":"desktop","withdrawnAt":null}}\n`;
    const beforeAll = await readFile(join(dir, 'consent.json'), 'utf8');
    await writeFile(join(dir, 'consent.json'), raw);
    try {
      const traceErr = await refusedError(store.trace(record({ sid: infSid, seq: 1 })));
      assert.equal(traceErr?.status, 403, `non-finite created (${label}) refuses trace`);
      assert.equal(traceErr?.consent, false);

      const grantErr = await refusedError(
        store.consent({ session: infSid, granted: true, version: CONSENT_VERSION }),
      );
      assert.equal(grantErr?.status, 409, `non-finite created (${label}) refuses re-grant`);
      assert.equal(grantErr?.expired, true);
      assert.equal(
        await readFile(join(dir, 'consent.json'), 'utf8'),
        raw,
        `non-finite created (${label}) leaves consent.json unchanged on 409`,
      );

      assert.deepEqual(await store.remove(infSid), { ok: true, deleted: { turns: 0, session: 1 } });
    } finally {
      await writeFile(join(dir, 'consent.json'), beforeAll);
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(
  'ok   local store: no consent no line, retention expiry, withdraw, delete, override, scrubbed writes',
);
