// Offline verification of the hosted Cloudflare Worker API proxy and Access JWT validation.
// Runs in Node 22+ with zero external network calls or real API keys.
// Run: node scripts/worker.check.mjs
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createWorkerHandler } from '../worker/src/index.js';
import { normalizeTeamDomain, verifyAccessRequest } from '../worker/src/access.js';
import { CONSENT_VERSION, LIMITS, RETENTION_MS, newSessionId } from '../app/recording-policy.js';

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
let refusedTts = null;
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
    if (format === refusedTts?.format) return new Response(refusedTts.body, { status: 403 });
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
  assert.equal(body.recording, false, 'no TRAINING_DB bound: nothing is recorded');
  assert.equal(body.dictionaryWritable, false);
  assert.equal(body.stt, true);
  assert.equal(body.tts, true);
  assert.equal(body.jev, true);
  assert.ok(!JSON.stringify(body).includes('el-test-key'));
  assert.ok(!JSON.stringify(body).includes('ts-test-key'));
}
console.log('ok   GET /api/config reports hosted flags without secrets');

// 2. GET /api/dictionary serves bundled seed; POST /api/dictionary is disabled.
{
  const dictRes = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/dictionary'),
    env,
  );
  assert.equal(dictRes.status, 200);
  const dict = await dictRes.json();
  assert.ok(Array.isArray(dict.replacements));

  for (const path of ['/api/dictionary']) {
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
console.log('ok   GET /api/dictionary serves seed and dictionary writes stay disabled');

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

  assert.equal((await post('/api/dictionary', site, {})).status, 405, 'dictionary stays read-only');
  assert.equal((await post('/api/trace', site, {})).status, 503, 'no TRAINING_DB: refused');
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

// 5b. normalizeTeamDomain() lowercases HTTPS team domains and rejects non-HTTPS or malformed values.
{
  assert.equal(
    normalizeTeamDomain('https://pickyourai.cloudflareaccess.com'),
    'https://pickyourai.cloudflareaccess.com',
  );
  assert.equal(
    normalizeTeamDomain('https://PickYourAI.CloudflareAccess.COM/'),
    'https://pickyourai.cloudflareaccess.com',
  );
  assert.equal(
    normalizeTeamDomain('  PickYourAI.CloudflareAccess.com///  '),
    'https://pickyourai.cloudflareaccess.com',
  );
  assert.equal(
    normalizeTeamDomain('https://pickyourai.cloudflareaccess.com:443'),
    'https://pickyourai.cloudflareaccess.com',
  );

  for (const invalid of [
    '',
    '   ',
    null,
    undefined,
    123,
    'http://pickyourai.cloudflareaccess.com',
    'HTTP://PickYourAI.CloudflareAccess.com',
    'http:pickyourai.cloudflareaccess.com',
    'https:pickyourai.cloudflareaccess.com',
    'https:///pickyourai.cloudflareaccess.com',
    '//pickyourai.cloudflareaccess.com',
    'javascript:alert(1)',
    'javascript:80',
    'ftp://pickyourai.cloudflareaccess.com',
    'data:text/plain,pickyourai',
    'https://user:pass@pickyourai.cloudflareaccess.com',
    'https://@pickyourai.cloudflareaccess.com',
    'user@pickyourai.cloudflareaccess.com',
    'https://pickyourai.cloudflareaccess.com/cdn-cgi/access/certs',
    'https://pickyourai.cloudflareaccess.com/.',
    'https://pickyourai.cloudflareaccess.com/a/..',
    'pickyourai.cloudflareaccess.com/path',
    'https://pickyourai.cloudflareaccess.com?foo=bar',
    'https://pickyourai.cloudflareaccess.com?',
    'https://pickyourai.cloudflareaccess.com#frag',
    'https://pickyourai.cloudflareaccess.com#',
    'https://pick yourai.cloudflareaccess.com',
    'https://pick\tyourai.cloudflareaccess.com',
    'https://pickyourai.cloudflareaccess.com\\evil',
  ]) {
    assert.equal(normalizeTeamDomain(invalid), '', `expected rejected domain: ${String(invalid)}`);
  }

  // Mixed-case teamDomain (with or without scheme) and mixed-case iss verify cleanly.
  const mixedIssJwt = await makeSignedJwt({
    privateKey: keyPair.privateKey,
    kid: 'test-kid-1',
    payload: {
      iss: 'https://PickYourAI.CloudflareAccess.com/',
      aud: [aud],
      exp: now + 300,
      nbf: now - 10,
      email: 'demo@pickyour.ai',
    },
  });
  for (const [configuredDomain, token] of [
    ['https://PickYourAI.CloudflareAccess.COM/', validJwt],
    ['PickYourAI.CloudflareAccess.com', validJwt],
    ['https://pickyourai.cloudflareaccess.com', mixedIssJwt],
  ]) {
    const before = calls.length;
    const res = await worker.fetch(
      new Request('https://voicedemo.pickyour.ai/api/stt-token', {
        method: 'POST',
        headers: {
          origin: 'https://voicedemo.pickyour.ai',
          'cf-access-jwt-assertion': token,
        },
      }),
      { ...env, ACCESS_TEAM_DOMAIN: configuredDomain },
    );
    assert.equal(res.status, 200, configuredDomain);
    const certCall = calls.slice(before).find((c) => c.url.includes('/cdn-cgi/access/certs'));
    assert.equal(certCall?.url, 'https://pickyourai.cloudflareaccess.com/cdn-cgi/access/certs');
  }

  // Plaintext http:// or otherwise invalid team domains fail closed with 503 before fetching certs.
  const httpJwt = await makeSignedJwt({
    privateKey: keyPair.privateKey,
    kid: 'test-kid-1',
    payload: {
      iss: 'http://pickyourai.cloudflareaccess.com',
      aud: [aud],
      exp: now + 300,
      nbf: now - 10,
      email: 'demo@pickyour.ai',
    },
  });
  const beforeInvalidDomain = calls.length;
  for (const [badDomain, token] of [
    ['http://pickyourai.cloudflareaccess.com', httpJwt],
    ['javascript:alert(1)', validJwt],
    ['https://user:pass@pickyourai.cloudflareaccess.com', validJwt],
    ['https://pickyourai.cloudflareaccess.com/extra', validJwt],
  ]) {
    const res = await worker.fetch(
      new Request('https://voicedemo.pickyour.ai/api/stt-token', {
        method: 'POST',
        headers: {
          origin: 'https://voicedemo.pickyour.ai',
          'cf-access-jwt-assertion': token,
        },
      }),
      { ...env, ACCESS_TEAM_DOMAIN: badDomain },
    );
    assert.equal(res.status, 503, `bad ACCESS_TEAM_DOMAIN must fail closed: ${badDomain}`);
  }
  const httpIssRes = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      method: 'POST',
      headers: {
        origin: 'https://voicedemo.pickyour.ai',
        'cf-access-jwt-assertion': httpJwt,
      },
    }),
    env,
  );
  assert.equal(httpIssRes.status, 403, 'http:// JWT iss must fail issuer validation');
  assert.equal(
    calls.length,
    beforeInvalidDomain,
    'invalid team domain or http:// issuer must never trigger upstream fetches',
  );
}
console.log('ok   Access team domain normalizes case and rejects non-HTTPS or malformed values');

// 5c. JWKS key rotation refreshes the cache instead of storming upstream, while unknown kids and
// failed refreshes never poison the cache or loop.
{
  const rotatedKeyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const rotatedJwk = {
    ...(await crypto.subtle.exportKey('jwk', rotatedKeyPair.publicKey)),
    kid: 'test-kid-2',
  };
  const rotatedJwt = await makeSignedJwt({
    privateKey: rotatedKeyPair.privateKey,
    kid: 'test-kid-2',
    payload: {
      iss: teamDomain,
      aud: [aud],
      exp: now + 300,
      nbf: now - 10,
      email: 'demo@pickyour.ai',
    },
  });
  const bogusKidJwt = await makeSignedJwt({
    privateKey: rotatedKeyPair.privateKey,
    kid: 'bogus-kid-999',
    payload: {
      iss: teamDomain,
      aud: [aud],
      exp: now + 300,
      nbf: now - 10,
      email: 'demo@pickyour.ai',
    },
  });

  function makeMemoryCache() {
    const store = new Map();
    const puts = [];
    return {
      puts,
      async match(req) {
        const entry = store.get(req.url);
        return entry ? entry.clone() : undefined;
      },
      async put(req, res) {
        puts.push({ url: req.url, cacheControl: res.headers.get('cache-control') });
        store.set(req.url, res.clone());
      },
    };
  }

  let activeKeys = [publicJwk];
  let failCerts = false;
  let jwksFetches = 0;
  const cachedFetch = async (url, init = {}) => {
    if (String(url) === `${teamDomain}/cdn-cgi/access/certs`) {
      jwksFetches += 1;
      if (failCerts) return new Response('upstream error', { status: 500 });
      return new Response(JSON.stringify({ keys: activeKeys }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return mockFetch(url, init);
  };

  const cache = makeMemoryCache();
  const cachedWorker = createWorkerHandler({ fetchImpl: cachedFetch, cache });
  const postStt = (token) =>
    cachedWorker.fetch(
      new Request('https://voicedemo.pickyour.ai/api/stt-token', {
        method: 'POST',
        headers: {
          origin: 'https://voicedemo.pickyour.ai',
          'cf-access-jwt-assertion': token,
        },
      }),
      env,
    );

  // Initial request warms the cache; second request with same kid hits cache.
  assert.equal((await postStt(validJwt)).status, 200);
  assert.equal((await postStt(validJwt)).status, 200);
  assert.equal(jwksFetches, 1);
  assert.equal(cache.puts.length, 1);
  assert.equal(cache.puts[0].cacheControl, 'public, max-age=600');

  // Rotate keys and send 5 requests signed with the new kid: only 1 refresh fetch occurs (2 total).
  activeKeys = [rotatedJwk];
  for (let i = 0; i < 5; i += 1) {
    assert.equal((await postStt(rotatedJwt)).status, 200, `rotated request ${i + 1}`);
  }
  assert.equal(jwksFetches, 2, '1 initial + 5 rotated requests must trigger only 2 JWKS fetches');
  assert.equal(cache.puts.length, 2, 'rotation refresh must write fresh JWKS back into cache');
  assert.equal(cache.puts[1].cacheControl, 'public, max-age=600');

  // Unknown kid triggers one refresh check, rejects with 403, and does not poison cached keys.
  const bogusRes = await postStt(bogusKidJwt);
  assert.equal(bogusRes.status, 403);
  assert.equal(jwksFetches, 3);
  assert.equal((await postStt(rotatedJwt)).status, 200);
  assert.equal(jwksFetches, 3, 'valid rotated JWT stays served from cache after unknown kid');

  // Failed refresh returns 503 and leaves existing cached JWKS intact.
  const putsBeforeFailure = cache.puts.length;
  failCerts = true;
  const failedRefresh = await postStt(bogusKidJwt);
  assert.equal(failedRefresh.status, 503);
  assert.equal(jwksFetches, 4);
  assert.equal(cache.puts.length, putsBeforeFailure, 'failed refresh must not overwrite cache');
  assert.equal((await postStt(rotatedJwt)).status, 200);
  assert.equal(jwksFetches, 4, 'cached JWKS keeps serving valid tokens during upstream outage');

  // Empty keyset response during refresh rejects with 403 without overwriting warm cache.
  failCerts = false;
  activeKeys = [];
  const emptyRefresh = await postStt(bogusKidJwt);
  assert.equal(emptyRefresh.status, 403);
  assert.equal(jwksFetches, 5);
  assert.equal(cache.puts.length, putsBeforeFailure, 'empty JWKS must not overwrite warm cache');
  assert.equal((await postStt(rotatedJwt)).status, 200);
  assert.equal(jwksFetches, 5);

  // Cold cache + unknown kid makes only 1 upstream fetch (no immediate back-to-back retry).
  activeKeys = [rotatedJwk];
  let coldFetches = 0;
  const coldCache = makeMemoryCache();
  const coldResult = await verifyAccessRequest(
    new Request('https://voicedemo.pickyour.ai/api/stt-token', {
      headers: { 'cf-access-jwt-assertion': bogusKidJwt },
    }),
    {
      teamDomain,
      aud,
      cache: coldCache,
      fetchImpl: async () => {
        coldFetches += 1;
        return new Response(JSON.stringify({ keys: [rotatedJwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  );
  assert.equal(coldResult.ok, false);
  assert.equal(coldResult.status, 403);
  assert.equal(coldFetches, 1, 'cold cache miss should not retry live fetch immediately');
}
console.log('ok   JWKS rotation updates cache without storming or poisoning on failure');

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

// 7. The TTS voice follows Cloudflare's country (request.cf.country / CF-IPCountry), the model is
// Eleven v4 (v4 Turbo on `fast`), env overrides apply, and the country never reaches the logs.
{
  const tts = async (headers = {}, body = {}, workerEnv = env) => {
    const before = calls.length;
    const res = await worker.fetch(
      new Request('https://voicedemo.pickyour.ai/api/tts', {
        method: 'POST',
        headers: {
          origin: 'https://voicedemo.pickyour.ai',
          'cf-access-jwt-assertion': validJwt,
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify({ text: 'Hello.', ...body }),
      }),
      workerEnv,
    );
    assert.equal(res.status, 200);
    await res.arrayBuffer();
    const upstream = calls.slice(before).find((c) => c.url.includes('/v1/text-to-speech/'));
    return {
      voiceId: upstream.url.split('/text-to-speech/')[1].split('/')[0],
      model: JSON.parse(upstream.init.body).model_id,
    };
  };
  const logged = [];
  const { log, error } = console;
  console.log = (line) => logged.push(String(line));
  console.error = (line) => logged.push(String(line));
  let results;
  try {
    results = {
      none: await tts(),
      us: await tts({ 'cf-ipcountry': 'US' }),
      gb: await tts({ 'cf-ipcountry': 'GB' }),
      au: await tts({ 'cf-ipcountry': 'AU' }),
      de: await tts({ 'cf-ipcountry': 'DE', 'accept-language': 'de-DE,de;q=0.9' }),
      deEnGb: await tts({ 'cf-ipcountry': 'DE', 'accept-language': 'de-DE,en-GB;q=0.8' }),
      tor: await tts({ 'cf-ipcountry': 'T1' }),
      debugHeader: await tts({ 'x-debug-country': 'GB' }),
      fast: await tts({ 'cf-ipcountry': 'IN' }, { fast: true }),
      mapped: await tts(
        { 'cf-ipcountry': 'GB' },
        {},
        {
          ...env,
          ELEVENLABS_VOICE_MAP: '{"en-GB":"aaaaaaaaaaaaaaaaaaaa"}',
          ELEVENLABS_VOICE_ID: 'cccccccccccccccccccc',
          ELEVENLABS_TTS_MODEL: 'eleven_multilingual_v2',
        },
      ),
      fallbackOverride: await tts(
        { 'cf-ipcountry': 'FR' },
        {},
        {
          ...env,
          ELEVENLABS_VOICE_ID: 'cccccccccccccccccccc',
        },
      ),
    };
  } finally {
    console.log = log;
    console.error = error;
  }
  // app/voices.json: Elowen (fallback, en-US), Helen (en-GB), Brenna (en-AU), Kavya (en-IN).
  const fallback = 'dvbL7qkNGZY1IqPGZAjM';
  const helen = 'ImnfuV8oxhB7ya99oJfc';
  assert.deepEqual(results.none, { voiceId: fallback, model: 'eleven_v4' });
  assert.equal(results.us.voiceId, fallback);
  assert.equal(results.gb.voiceId, helen);
  assert.equal(results.au.voiceId, 'L4bD71zGAYHMT7a6MLwc');
  assert.equal(results.de.voiceId, fallback);
  assert.equal(results.deEnGb.voiceId, helen);
  assert.equal(results.tor.voiceId, fallback);
  assert.equal(results.debugHeader.voiceId, fallback, 'X-Debug-Country is local-only');
  assert.deepEqual(results.fast, { voiceId: 'O0HDGZKCNpSHnOXD6aq6', model: 'eleven_v4_turbo' });
  assert.deepEqual(results.mapped, {
    voiceId: 'aaaaaaaaaaaaaaaaaaaa',
    model: 'eleven_multilingual_v2',
  });
  assert.equal(results.fallbackOverride.voiceId, 'cccccccccccccccccccc');
  assert.ok(logged.length > 0);
  for (const line of logged) {
    assert.ok(!/country|"(US|GB|AU|DE|IN|FR|T1)"|en-GB|en-AU/i.test(line), `logged: ${line}`);
  }

  const config = await worker.fetch(new Request('https://voicedemo.pickyour.ai/api/config'), env);
  const body = await config.json();
  assert.equal(body.ttsModel, 'eleven_v4');
  assert.equal(body.sttModel, 'scribe_v3_live');
}
console.log('ok   TTS voice follows Cloudflare country; v4 default, v4 Turbo on fast; not logged');

// 8. A format retry keeps the selected voice and model, even if the refused body cannot be canceled.
const refusalWithBodyError = new ReadableStream({
  start(controller) {
    controller.error(new Error('Synthetic upstream stream error'));
  },
});
for (const [configured, expected, refusalBody] of [
  ['mp3_44100_192', ['mp3_44100_192']],
  ['mp3_44100_192', ['mp3_44100_192', 'mp3_44100_128'], '{"detail":"plan"}'],
  ['mp3_44100_192', ['mp3_44100_192', 'mp3_44100_128'], refusalWithBodyError],
  ['pcm_44100', ['mp3_44100_128']],
  ['mp3_44100_128&enable_logging=false', ['mp3_44100_128']],
]) {
  ttsFormats.length = 0;
  const before = calls.length;
  refusedTts = refusalBody ? { format: configured, body: refusalBody } : null;
  const res = await worker.fetch(
    new Request('https://voicedemo.pickyour.ai/api/tts', {
      method: 'POST',
      headers: {
        origin: 'https://voicedemo.pickyour.ai',
        'cf-access-jwt-assertion': validJwt,
        'cf-ipcountry': 'GB',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ text: 'Hello.', fast: true }),
    }),
    { ...env, ELEVENLABS_TTS_FORMAT: configured },
  );
  assert.equal(res.status, 200, configured);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [0x49, 0x44, 0x33]);
  assert.deepEqual(ttsFormats, expected, configured);
  const upstream = calls.slice(before).filter((call) => call.url.includes('/v1/text-to-speech/'));
  assert.equal(upstream.length, expected.length, configured);
  for (const { url, init } of upstream) {
    assert.ok(url.includes('/text-to-speech/ImnfuV8oxhB7ya99oJfc/stream'));
    assert.deepEqual(JSON.parse(init.body), { text: 'Hello.', model_id: 'eleven_v4_turbo' });
  }
}
console.log('ok   MP3 format falls back on refusal, including a body stream error');

// ---------- opt-in recording (worker/src/training.js) on a real SQLite with the D1 migration ----------
// node:sqlite stands in for D1: the same SQL, the same migration file, foreign keys on as in D1.
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(
    readFileSync(new URL('../worker/migrations/0001_training.sql', import.meta.url), 'utf8'),
  );
  const statement = (sql, params = []) => ({
    bind: (...p) => statement(sql, p),
    run: async () => {
      const r = sqlite.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(r.changes) } };
    },
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
  });
  return {
    sqlite,
    rows: (sql, ...p) => sqlite.prepare(sql).all(...p),
    prepare: (sql) => statement(sql),
    async batch(list) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

{
  const site = 'https://voicedemo.pickyour.ai';
  const db = fakeD1();
  const recEnv = { ...env, REQUIRE_ACCESS: 'false', TRAINING_DB: db };
  const sid = newSessionId();
  // `cf` stands in for Cloudflare's request.cf (the visitor's country).
  const call = (method, path, body, headers = {}, cf = undefined) => {
    const request = new Request(`${site}${path}`, {
      method,
      headers: {
        origin: site,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148',
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    if (cf) Object.defineProperty(request, 'cf', { value: cf });
    return worker.fetch(request, recEnv);
  };
  const count = (table) => db.rows(`SELECT COUNT(*) AS n FROM ${table}`)[0].n;
  const turn = (seq, extra = {}) => ({
    session: '2026-12-08T10-00-00-000Z',
    sid,
    seq,
    type: 'turn',
    turn: seq,
    step: 'route',
    input: { kind: 'speech', text: 'Mail me at jane@example.com or call +31 6 1234 5678' },
    reply: 'Okay. Local it is.',
    spoken: 'Okay. Local it is.',
    actions: [{ type: 'set', slot: 'route', value: 'local' }],
    events: [{ type: 'set', slot: 'route' }],
    before: { values: {} },
    after: { values: { route: 'local' }, literacy: 'plain' },
    ...extra,
  });

  // /api/config advertises opt-in recording only when the database is bound.
  const cfg = await (await worker.fetch(new Request(`${site}/api/config`), recEnv)).json();
  assert.equal(cfg.recording, 'opt-in');

  // No consent, no write: an unknown session is refused and nothing is stored.
  let res = await call('POST', '/api/trace', turn(1));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).consent, false);
  assert.equal(count('turns'), 0, 'no consent: no row');
  console.log('ok   recording: a trace without consent is refused and stores nothing');

  // Same-origin only: no Origin, a foreign Origin, or a cross-site fetch is refused.
  for (const headers of [
    { origin: '' },
    { origin: 'https://evil.example' },
    { 'sec-fetch-site': 'cross-site' },
  ]) {
    for (const [method, path, body] of [
      ['POST', '/api/consent', { session: sid, granted: true, version: CONSENT_VERSION }],
      ['POST', '/api/trace', turn(1)],
      ['DELETE', `/api/session/${sid}`],
    ]) {
      const h = { ...headers };
      if (h.origin === '') {
        // A Request without an Origin header at all.
        const r = await worker.fetch(
          new Request(`${site}${path}`, {
            method,
            headers: { 'content-type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
          }),
          recEnv,
        );
        assert.equal(r.status, 403, `${method} ${path} without Origin`);
      } else {
        assert.equal((await call(method, path, body, h)).status, 403, `${method} ${path}`);
      }
    }
  }
  assert.equal(count('sessions'), 0);
  console.log('ok   recording: consent, trace and delete accept same-origin page requests only');

  // Consent: bad bodies, an outdated notice version, then a grant.
  assert.equal(
    (await call('POST', '/api/consent', { session: 'nope', granted: true })).status,
    400,
  );
  assert.equal(
    (await call('POST', '/api/consent', { session: sid, granted: true, version: 'old' })).status,
    409,
  );
  res = await call(
    'POST',
    '/api/consent',
    { session: sid, granted: true, version: CONSENT_VERSION },
    {},
    { country: 'NL' },
  );
  assert.equal(res.status, 200);
  const [session] = db.rows('SELECT * FROM sessions');
  assert.equal(session.id, sid);
  assert.equal(session.consent_version, CONSENT_VERSION);
  assert.equal(session.device, 'phone');
  assert.equal(session.country, 'NL');
  assert.equal(session.withdrawn_at, null);
  assert.ok(
    !Object.values(session).some((v) => String(v).includes('iPhone')),
    'the User-Agent string is not stored',
  );

  // A consenting session's turn is stored, scrubbed, with what was shown and spoken.
  const logs = [];
  const { log, error } = console;
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));
  try {
    res = await call('POST', '/api/trace', turn(1));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).stored, true);
    res = await call('POST', '/api/trace', {
      session: '2026-12-08T10-00-00-000Z',
      sid,
      seq: 2,
      ref: 1,
      type: 'timing',
      turn: 1,
      total: 812,
      jev: 301,
      endOfSpeech: 'mic level',
    });
    assert.equal((await res.json()).stored, true);
    res = await call('POST', '/api/trace', { ...turn(3), type: 'history', at: 0 });
    assert.equal((await res.json()).stored, false, 'history steps are not stored');
  } finally {
    console.log = log;
    console.error = error;
  }
  assert.ok(
    logs.every((l) => !/jane|1234 5678|Local it is/.test(l) && !l.includes(sid)),
    'logs never carry what was said, nor the session ID',
  );
  const [row] = db.rows('SELECT * FROM turns');
  assert.equal(row.session_id, sid);
  assert.equal(row.seq, 1);
  assert.equal(row.step, 'route');
  assert.equal(row.input_mode, 'speech');
  assert.equal(row.input_text, 'Mail me at [email] or call [phone]');
  assert.equal(row.reply_text, 'Okay. Local it is.');
  assert.equal(row.spoken_text, 'Okay. Local it is.');
  assert.deepEqual(JSON.parse(row.choices_json).after, { route: 'local' });
  assert.deepEqual(JSON.parse(row.timings_json), {
    total: 812,
    jev: 301,
    endOfSpeech: 'mic level',
  });
  assert.ok(Math.abs(row.ts - Date.now()) < 60_000, 'ts is the server clock');
  // A repeated ID preserves the existing turn and reports the collision.
  const duplicate = await call('POST', '/api/trace', turn(1));
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).stored, false);
  console.log(
    'ok   recording: a consenting turn is stored scrubbed, with reply, spoken line and timings',
  );

  // Size caps: oversized trace, consent and delete bodies are refused with 413.
  const big = turn(4, { reply: 'x'.repeat(LIMITS.traceBytes) });
  assert.equal((await call('POST', '/api/trace', big)).status, 413);
  assert.equal(
    (
      await call('POST', '/api/consent', {
        session: sid,
        granted: true,
        version: CONSENT_VERSION,
        pad: 'x'.repeat(LIMITS.consentBytes),
      })
    ).status,
    413,
  );
  assert.equal(
    (await call('DELETE', `/api/session/${sid}`, 'x'.repeat(LIMITS.removeBytes + 1))).status,
    413,
  );
  assert.equal(count('turns'), 1, 'refused bodies store nothing');
  // Long fields are capped, not refused.
  await call('POST', '/api/trace', turn(5, { reply: 'y'.repeat(10_000) }));
  assert.equal(db.rows('SELECT reply_text FROM turns WHERE seq = 5')[0].reply_text.length, 4000);
  console.log('ok   recording: body size caps (413) and column caps hold');

  // Withdrawing stops recording at once; granting again resumes under the same ID.
  res = await call('POST', '/api/consent', { session: sid, granted: false });
  assert.equal(res.status, 200);
  const [withdrawn] = db.rows('SELECT withdrawn_at, country, device FROM sessions');
  assert.notEqual(withdrawn.withdrawn_at, null);
  assert.equal(withdrawn.country, null);
  assert.equal(withdrawn.device, null);
  assert.equal((await call('POST', '/api/trace', turn(6))).status, 403);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM turns WHERE seq = 6')[0].n, 0);
  const renewed = await call('POST', '/api/consent', {
    session: sid,
    granted: true,
    version: CONSENT_VERSION,
  });
  assert.equal((await renewed.json()).expiresAt, session.created + RETENTION_MS);
  assert.equal((await call('POST', '/api/trace', turn(6))).status, 200);
  console.log('ok   recording: withdrawing consent stops writes immediately');

  // Delete: everything under the ID goes, nothing of another session; then traces are refused.
  const other = newSessionId();
  await call('POST', '/api/consent', { session: other, granted: true, version: CONSENT_VERSION });
  await call('POST', '/api/trace', { ...turn(1), sid: other });
  assert.equal((await call('DELETE', '/api/session/not-a-uuid')).status, 400);
  res = await call('DELETE', `/api/session/${sid}`);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).deleted, { turns: 3, session: 1 });
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM turns WHERE session_id = ?', sid)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM sessions WHERE id = ?', sid)[0].n, 0);
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM turns WHERE session_id = ?', other)[0].n, 1);
  assert.equal((await call('POST', '/api/trace', turn(7))).status, 403);
  console.log('ok   recording: DELETE /api/session/:id removes that session and nothing else');

  // Retention starts at first consent, including turns written just before expiry.
  const now = Date.now();
  const old = newSessionId();
  db.sqlite
    .prepare('INSERT INTO sessions (id, created, consent_version) VALUES (?, ?, ?)')
    .run(old, now - RETENTION_MS, 'previous notice');
  db.sqlite
    .prepare('INSERT INTO turns (session_id, seq, ts) VALUES (?, 1, ?), (?, 2, ?)')
    .run(old, now - RETENTION_MS - 1000, old, now - 60_000);
  const realNow = Date.now;
  const grant = { session: old, granted: true, version: CONSENT_VERSION };
  let clock = now - 1;
  Date.now = () => clock;
  try {
    assert.equal((await call('POST', '/api/trace', turn(3, { sid: old }))).status, 403);
    const justBeforeExpiry = await call('POST', '/api/consent', grant);
    assert.equal(justBeforeExpiry.status, 200);
    assert.equal(
      (await justBeforeExpiry.json()).expiresAt,
      now,
      're-consenting to a new notice preserves first consent',
    );
    assert.equal((await call('POST', '/api/trace', turn(3, { sid: old }))).status, 200);
    assert.equal(
      db.rows('SELECT ts FROM turns WHERE session_id = ? AND seq = 3', old)[0].ts,
      now - 1,
    );
    clock = now;
    const expiredGrant = await call('POST', '/api/consent', grant);
    assert.equal(expiredGrant.status, 409);
    assert.equal((await expiredGrant.json()).expired, true);
    assert.equal((await call('POST', '/api/trace', turn(4, { sid: old }))).status, 403);
    assert.equal(
      (await call('POST', '/api/trace', turn(5, { sid: old, type: 'timing', ref: 3 }))).status,
      403,
    );
  } finally {
    Date.now = realNow;
  }
  db.sqlite
    .prepare('INSERT INTO turns (session_id, seq, ts) VALUES (?, 9, ?)')
    .run(other, now - RETENTION_MS - 5);
  const waits = [];
  await worker.scheduled({ scheduledTime: now, cron: '17 3 * * *' }, recEnv, {
    waitUntil: (p) => waits.push(p),
  });
  await Promise.all(waits);
  assert.deepEqual(
    db
      .rows('SELECT session_id, seq FROM turns ORDER BY session_id, seq')
      .map((r) => [r.session_id, r.seq]),
    [[other, 1]],
    'the purge removes every turn under the expired session, including the last millisecond',
  );
  assert.equal(
    db.rows('SELECT COUNT(*) AS n FROM sessions WHERE id = ?', old)[0].n,
    0,
    'the expired session is deleted even when it had a recent turn',
  );
  assert.equal(db.rows('SELECT COUNT(*) AS n FROM sessions WHERE id = ?', other)[0].n, 1);
  // Without the database the cron does nothing.
  await worker.scheduled(
    { scheduledTime: now },
    { ...recEnv, TRAINING_DB: undefined },
    {
      waitUntil: () => assert.fail('no database: nothing to purge'),
    },
  );
  console.log('ok   recording: expired sessions refuse traces and are purged with their turns');
}
