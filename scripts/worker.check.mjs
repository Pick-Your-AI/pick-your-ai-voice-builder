// Offline verification of the hosted Cloudflare Worker API proxy and Access JWT validation.
// Runs in Node 22+ with zero external network calls or real API keys.
// Run: node scripts/worker.check.mjs
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createWorkerHandler } from '../worker/src/index.js';

if (!globalThis.crypto?.subtle) globalThis.crypto = webcrypto;

function b64url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function makeSignedJwt({ privateKey, kid, payload }) {
  const header = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const input = `${header}.${body}`;
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

const keyPair = await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
);
const publicJwk = {
  ...(await crypto.subtle.exportKey('jwk', keyPair.publicKey)),
  kid: 'test-kid-1',
};
const teamDomain = 'https://pickyourai.cloudflareaccess.com';
const aud = 'test-aud-tag-123';
const now = Math.floor(Date.now() / 1000);

const validJwt = await makeSignedJwt({
  privateKey: keyPair.privateKey,
  kid: 'test-kid-1',
  payload: {
    iss: teamDomain,
    aud: [aud],
    exp: now + 300,
    nbf: now - 10,
    email: 'demo@pickyour.ai',
  },
});
const expiredJwt = await makeSignedJwt({
  privateKey: keyPair.privateKey,
  kid: 'test-kid-1',
  payload: { iss: teamDomain, aud: [aud], exp: now - 120, email: 'demo@pickyour.ai' },
});
const wrongAudJwt = await makeSignedJwt({
  privateKey: keyPair.privateKey,
  kid: 'test-kid-1',
  payload: { iss: teamDomain, aud: ['other-aud'], exp: now + 300, email: 'demo@pickyour.ai' },
});

const calls = [];
const ttsFormats = []; // output_format of every text-to-speech request, in order
let refusedFormat = null;
const mockFetch = async (url, init = {}) => {
  calls.push({ url: String(url), init });
  if (String(url) === `${teamDomain}/cdn-cgi/access/certs`) {
    return new Response(JSON.stringify({ keys: [publicJwk] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (String(url) === 'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe') {
    return new Response(JSON.stringify({ token: 'single-use-tok-xyz' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (String(url) === 'https://api.typesafe.ai/v1/systemone') {
    assert.equal(init.headers['content-encoding'], 'gzip');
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
    const format = new URL(url).searchParams.get('output_format');
    ttsFormats.push(format);
    // A plan without 192 kbps refuses it.
    if (format === refusedFormat) return new Response('{"detail":"plan"}', { status: 403 });
    return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  }
  throw new Error(`Unexpected upstream URL: ${url}`);
};

const worker = createWorkerHandler({ fetchImpl: mockFetch, cache: null });
const env = {
  ELEVENLABS_API_KEY: 'el-test-key',
  TYPESAFE_API_KEY: 'ts-test-key',
  ALLOWED_ORIGIN: 'https://voicedemo.pickyour.ai',
  REQUIRE_ACCESS: 'true',
  ACCESS_TEAM_DOMAIN: teamDomain,
  ACCESS_AUD: aud,
};

// 1. GET /api/config reports hosted capabilities without exposing secrets.
{
  const res = await worker.fetch(new Request('https://voicedemo.pickyour.ai/api/config'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, 'hosted');
  assert.equal(body.recording, false);
  assert.equal(body.dictionaryWritable, false);
  assert.equal(body.stt, true);
  assert.equal(body.tts, true);
  assert.equal(body.jev, true);
  assert.ok(!JSON.stringify(body).includes('el-test-key'));
  assert.ok(!JSON.stringify(body).includes('ts-test-key'));
}
console.log('ok   GET /api/config reports hosted flags without secrets');

// 2. GET /api/dictionary serves bundled seed; POST /api/trace & /api/dictionary are disabled.
{
  const dictRes = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/dictionary'),
    env,
  );
  assert.equal(dictRes.status, 200);
  const dict = await dictRes.json();
  assert.ok(Array.isArray(dict.replacements));

  for (const path of ['/api/trace', '/api/dictionary']) {
    const res = await worker.fetch(
      new Request(`https://voicedemo.pickyour.ai${path}`, {
        method: 'POST',
        headers: { origin: 'https://voicedemo.pickyour.ai', 'content-type': 'application/json' },
        body: '{}',
      }),
      env,
    );
    assert.equal(res.status, 405, `${path} POST must be disabled`);
  }
}
console.log('ok   GET /api/dictionary serves seed and write endpoints stay disabled');

// 3. Cross-origin POSTs are refused even with a valid Access JWT.
{
  const res = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'cf-access-jwt-assertion': validJwt,
      },
    }),
    env,
  );
  assert.equal(res.status, 403);
}
console.log('ok   cross-origin POST refused');

// 3b. Public demo (REQUIRE_ACCESS 'false', what production deploys): every /api/* route answers
// without an Access JWT or Access configuration, writes stay disabled, and cross-origin POSTs are
// refused before any upstream call. An unset REQUIRE_ACCESS still fails closed.
{
  const publicEnv = { ...env, REQUIRE_ACCESS: 'false', ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' };
  const site = 'https://voicedemo.pickyour.ai';
  const post = (path, origin, body) =>
    worker.fetch(
      new Request(`${site}${path}`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      publicEnv,
    );
  const before = calls.length;

  for (const path of ['/api/health', '/api/config', '/api/dictionary']) {
    const res = await worker.fetch(new Request(`${site}${path}`), publicEnv);
    assert.equal(res.status, 200, `GET ${path}`);
  }

  const stt = await post('/api/stt-token', site);
  assert.equal(stt.status, 200);
  assert.equal((await stt.json()).token, 'single-use-tok-xyz');
  const dec = await post('/api/decide', site, { state: {}, questions: { route: ['local'] } });
  assert.equal(dec.status, 200);
  const tts = await post('/api/tts', site, { text: 'Hello from Pick Your AI.' });
  assert.equal(tts.status, 200);
  assert.equal(tts.headers.get('content-type'), 'audio/mpeg');
  await tts.arrayBuffer();
  assert.ok(
    calls.slice(before).every((c) => !c.url.includes('cloudflareaccess.com')),
    'public mode must not fetch Access certs',
  );

  for (const path of ['/api/trace', '/api/dictionary']) {
    assert.equal((await post(path, site, {})).status, 405, `${path} POST must stay disabled`);
  }
  assert.equal((await post('/api/unknown', site, {})).status, 404);

  const upstreamCalls = calls.length;
  for (const origin of [
    'https://evil.example',
    'https://voicedemo.pickyour.ai.evil.example',
    'null',
  ]) {
    for (const path of ['/api/stt-token', '/api/decide', '/api/tts']) {
      const res = await post(path, origin, { text: 'hi', state: {}, questions: {} });
      assert.equal(res.status, 403, `${origin} → ${path} must be refused`);
    }
  }
  assert.equal(calls.length, upstreamCalls, 'refused cross-origin POSTs never reach upstream');

  const unset = await worker.fetch(
    new Request(`${site}/api/stt-token`, { method: 'POST', headers: { origin: site } }),
    { ...publicEnv, REQUIRE_ACCESS: undefined },
  );
  assert.equal(unset.status, 503, 'unset REQUIRE_ACCESS without Access config fails closed');
}
console.log('ok   public mode serves /api/* without Access; cross-origin POSTs still refused');

// 4. Missing, expired, and wrong-audience Access JWTs are refused before any upstream call.
{
  const before = calls.length;
  const noJwt = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: { origin: 'https://voicedemo.pickyour.ai' },
    }),
    env,
  );
  assert.equal(noJwt.status, 401);
  assert.equal(calls.length, before);

  const expRes = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: { origin: 'https://voicedemo.pickyour.ai', 'cf-access-jwt-assertion': expiredJwt },
    }),
    env,
  );
  assert.equal(expRes.status, 401);

  const audRes = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: { origin: 'https://voicedemo.pickyour.ai', 'cf-access-jwt-assertion': wrongAudJwt },
    }),
    env,
  );
  assert.equal(audRes.status, 403);

  // Missing ACCESS_TEAM_DOMAIN or ACCESS_AUD must fail closed with 503 even with a JWT header.
  const unconfigured = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: { origin: 'https://voicedemo.pickyour.ai', 'cf-access-jwt-assertion': validJwt },
    }),
    { ...env, ACCESS_AUD: '' },
  );
  assert.equal(unconfigured.status, 503);
}
console.log('ok   missing, expired, wrong-audience, and unconfigured Access JWTs rejected');

// 5. Valid Access JWT unlocks /api/stt-token, /api/decide (gzip), and /api/tts (streamed mp3).
{
  const headers = {
    origin: 'https://voicedemo.pickyour.ai',
    'cf-access-jwt-assertion': validJwt,
    'content-type': 'application/json',
  };

  const stt = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', { method: 'POST', headers }),
    env,
  );
  assert.equal(stt.status, 200);
  const sttBody = await stt.json();
  assert.equal(sttBody.token, 'single-use-tok-xyz');

  const dec = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/decide', {
      method: 'POST',
      headers,
      body: JSON.stringify({ state: {}, questions: { route: ['local', 'api'] } }),
    }),
    env,
  );
  assert.equal(dec.status, 200);
  const decBody = await dec.json();
  assert.equal(decBody.answers.route.choice, 'local');
  assert.equal(typeof decBody.ms, 'number');

  const tts = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/tts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Hello from Pick Your AI.' }),
    }),
    env,
  );
  assert.equal(tts.status, 200);
  assert.equal(tts.headers.get('content-type'), 'audio/mpeg');
  const audio = new Uint8Array(await tts.arrayBuffer());
  assert.deepEqual([...audio], [0x49, 0x44, 0x33]);
}
console.log('ok   valid Access JWT proxies /api/stt-token, /api/decide, and /api/tts');

// 6. Oversized TTS text is rejected with 400.
{
  const res = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/tts', {
      method: 'POST',
      headers: {
        origin: 'https://voicedemo.pickyour.ai',
        'cf-access-jwt-assertion': validJwt,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text: 'a'.repeat(1001) }),
    }),
    env,
  );
  assert.equal(res.status, 400);
}
console.log('ok   oversized TTS payload rejected');

// 7. The TTS format: mp3 only, and a format the plan refuses is asked again in the default.
for (const [configured, refuse, expected] of [
  ['mp3_44100_192', false, ['mp3_44100_192']],
  ['mp3_44100_192', true, ['mp3_44100_192', 'mp3_44100_128']],
  ['pcm_44100', false, ['mp3_44100_128']],
  ['mp3_44100_128&enable_logging=false', false, ['mp3_44100_128']],
]) {
  ttsFormats.length = 0;
  refusedFormat = refuse ? configured : null;
  const res = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/tts', {
      method: 'POST',
      headers: {
        origin: 'https://voicedemo.pickyour.ai',
        'cf-access-jwt-assertion': validJwt,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text: 'Hello.' }),
    }),
    { ...env, ELEVENLABS_TTS_FORMAT: configured },
  );
  assert.equal(res.status, 200, configured);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(ttsFormats, expected, configured);
}
console.log('ok   TTS format is mp3 only; a refused format falls back to mp3_44100_128');

// 8. A refused format still falls back when cancelling the refused reply's body rejects, as it can
// for a Response whose body is not a stream (the worker passes the platform fetch).
{
  const speak = async (fetchImpl, format) =>
    createWorkerHandler({ fetchImpl, cache: null }).fetch(
      new Request('https://voicedemo.pickyour.ai/api/tts', {
        method: 'POST',
        headers: {
          origin: 'https://voicedemo.pickyour.ai',
          'cf-access-jwt-assertion': validJwt,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ text: 'Hello.' }),
      }),
      { ...env, ELEVENLABS_TTS_FORMAT: format },
    );
  const formats = [];
  // Access is verified first, then the refused reply, then the default format.
  const refusingFetch = async (url) => {
    if (String(url) === `${teamDomain}/cdn-cgi/access/certs`) {
      return new Response(JSON.stringify({ keys: [publicJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const format = new URL(url).searchParams.get('output_format');
    formats.push(format);
    if (format === 'mp3_44100_192') {
      const refused = new Response('{"detail":"plan"}', { status: 403 });
      Object.defineProperty(refused, 'body', {
        value: { cancel: () => Promise.reject(new TypeError('This ReadableStream is locked')) },
      });
      return refused;
    }
    return new Response(new Uint8Array([0x49, 0x44, 0x33]), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    });
  };
  const res = await speak(refusingFetch, 'mp3_44100_192');
  assert.equal(res.status, 200, 'a rejected body.cancel() must not turn the retry into a 502');
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0x49, 0x44, 0x33]);
  assert.deepEqual(formats, ['mp3_44100_192', 'mp3_44100_128']);
}
console.log('ok   refused format falls back when the refused body will not cancel');
