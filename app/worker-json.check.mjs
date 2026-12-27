// Offline validation checks for JSON request bodies in the hosted Cloudflare Worker proxy
// (worker/src/index.js): non-object JSON payloads must return HTTP 400 instead of HTTP 500,
// and /api/decide must reject non-object or empty questions before calling paid upstream APIs.
// Run: node app/worker-json.check.mjs
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../worker/src/index.js';

const site = 'https://voicedemo.pickyour.ai';
const upstreamCalls = [];
const mockFetch = async (url, init = {}) => {
  upstreamCalls.push({ url: String(url), init });
  if (String(url) === 'https://api.typesafe.ai/v1/systemone') {
    return new Response(
      JSON.stringify({
        model: 'jev-latest',
        answers: { route: { type: 'choice', choice: 'local' } },
      }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
  }
  if (String(url).startsWith('https://api.elevenlabs.io/v1/text-to-speech/')) {
    return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  }
  throw new Error(`Unexpected upstream URL: ${url}`);
};

let dbCalls = 0;
const spyDb = {
  prepare() {
    dbCalls += 1;
    throw new Error('Database must not be queried for non-object JSON bodies');
  },
  batch() {
    dbCalls += 1;
    throw new Error('Database must not be queried for non-object JSON bodies');
  },
};

const worker = createWorkerHandler({ fetchImpl: mockFetch, cache: null });
const env = {
  ELEVENLABS_API_KEY: 'el-test-key',
  TYPESAFE_API_KEY: 'ts-test-key',
  ALLOWED_ORIGIN: site,
  REQUIRE_ACCESS: 'false',
  TRAINING_DB: spyDb,
};

function postRaw(path, rawBody) {
  return worker.fetch(
    new Request(`${site}${path}`, {
      method: 'POST',
      headers: {
        origin: site,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: rawBody,
    }),
    env,
  );
}

// 1. Non-object JSON payloads return HTTP 400 (never 500) on every JSON POST endpoint, with zero
// upstream fetches, zero database calls, and no status-500 error logs.
const nonObjectBodies = ['null', '[]', '[1,2]', '"hello"', '123', 'true', 'false'];
const logged = [];
const { log, error } = console;
console.log = (...args) => logged.push(args.join(' '));
console.error = (...args) => logged.push(args.join(' '));
try {
  for (const path of ['/api/tts', '/api/decide', '/api/consent', '/api/trace']) {
    for (const rawBody of nonObjectBodies) {
      const beforeUpstream = upstreamCalls.length;
      const beforeDb = dbCalls;
      const res = await postRaw(path, rawBody);
      const body = await res.json();
      assert.equal(res.status, 400, `${path} with ${rawBody} must return 400`);
      assert.equal(body.error, 'Request body must be a JSON object');
      assert.equal(upstreamCalls.length, beforeUpstream, `${path} with ${rawBody} called upstream`);
      assert.equal(dbCalls, beforeDb, `${path} with ${rawBody} touched TRAINING_DB`);
    }
  }
} finally {
  console.log = log;
  console.error = error;
}
assert.ok(
  logged.every((line) => !line.includes('"status":500') && !line.includes('Cannot destructure')),
  'non-object JSON bodies must never log a 500 or destructuring TypeError',
);
console.log(
  'ok   non-object JSON bodies return 400 on /api/tts, /api/decide, /api/consent, /api/trace',
);

// 2. Empty or invalid JSON bodies return HTTP 400 with zero upstream fetches.
for (const path of ['/api/tts', '/api/decide']) {
  const before = upstreamCalls.length;
  const emptyRes = await postRaw(path, undefined);
  assert.equal(emptyRes.status, 400, `${path} without body must return 400`);
  const blankRes = await postRaw(path, '');
  assert.equal(blankRes.status, 400, `${path} with empty string must return 400`);
  const invalidRes = await postRaw(path, '{bad-json');
  assert.equal(invalidRes.status, 400, `${path} with malformed JSON must return 400`);
  assert.equal(upstreamCalls.length, before, `${path} invalid JSON must not call upstream`);
}
console.log('ok   empty and malformed JSON bodies return 400 without upstream calls');

// 3. /api/decide rejects missing state and non-object, array, or empty questions before calling
// paid api.typesafe.ai.
const badDecidePayloads = [
  {},
  { questions: { route: ['local'] } },
  { state: {} },
  { state: {}, questions: null },
  { state: {}, questions: [] },
  { state: {}, questions: ['route'] },
  { state: {}, questions: {} },
  { state: {}, questions: 'route' },
  { state: {}, questions: 123 },
  { state: {}, questions: true },
];
for (const payload of badDecidePayloads) {
  const before = upstreamCalls.length;
  const res = await postRaw('/api/decide', JSON.stringify(payload));
  const body = await res.json();
  assert.equal(res.status, 400, `/api/decide with ${JSON.stringify(payload)} must return 400`);
  assert.match(body.error, /Expected \{ state, questions \}/);
  assert.equal(
    upstreamCalls.length,
    before,
    `/api/decide with ${JSON.stringify(payload)} must not call api.typesafe.ai`,
  );
}
console.log(
  'ok   /api/decide rejects empty, array, or non-object questions with zero upstream calls',
);

// 4. Valid /api/decide and /api/tts object payloads still proxy to upstream as expected.
{
  const before = upstreamCalls.length;
  const decRes = await postRaw(
    '/api/decide',
    JSON.stringify({ state: { speaker_said: 'local' }, questions: { route: ['local', 'api'] } }),
  );
  assert.equal(decRes.status, 200);
  const decBody = await decRes.json();
  assert.equal(decBody.answers.route.choice, 'local');
  assert.equal(upstreamCalls.length, before + 1);
  assert.equal(upstreamCalls.at(-1).url, 'https://api.typesafe.ai/v1/systemone');

  const ttsRes = await postRaw('/api/tts', JSON.stringify({ text: 'Hello from Pick Your AI.' }));
  assert.equal(ttsRes.status, 200);
  assert.equal(ttsRes.headers.get('content-type'), 'audio/mpeg');
  await ttsRes.arrayBuffer();
  assert.equal(upstreamCalls.length, before + 2);
  assert.ok(upstreamCalls.at(-1).url.startsWith('https://api.elevenlabs.io/v1/text-to-speech/'));
}
console.log('ok   valid /api/decide and /api/tts object payloads proxy cleanly');
