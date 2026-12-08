// Cloudflare Worker API proxy for voicedemo.pickyour.ai/api/*.
// Keeps ELEVENLABS_API_KEY and TYPESAFE_API_KEY off the browser while GoDaddy serves the static
// front end. Enforces same-origin checks and Cloudflare Access JWT verification before touching
// any paid upstream service, and disables server-side session recording and dictionary writes.
import seedDictionary from '../../app/dictionary.json' with { type: 'json' };
import { verifyAccessRequest } from './access.js';

const DEFAULT_STT_MODEL = 'scribe_v2_realtime';
const DEFAULT_VOICE_ID = 'SAz9YHcvj6GT2YYXdXww';
const DEFAULT_TTS_MODEL = 'eleven_flash_v2_5';
const DEFAULT_TTS_FORMAT = 'mp3_44100_128'; // mp3 only: the page plays audio/mpeg
const DEFAULT_JEV_MODEL = 'jev-latest';
const MAX_BODY_BYTES = 1_000_000;
const TTS_MAX_CHARS = 1000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function logEvent(level, event) {
  const line = JSON.stringify({ service: 'pickyour-voicedemo-api', ...event });
  if (level === 'error') console.error(line);
  else console.log(line);
}

function isSameOrigin(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const reqOrigin = new URL(request.url).origin;
  const allowed = new Set([reqOrigin]);
  if (env.ALLOWED_ORIGIN) allowed.add(String(env.ALLOWED_ORIGIN).replace(/\/+$/, ''));
  return allowed.has(origin.replace(/\/+$/, ''));
}

async function readBoundedJson(request) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    throw Object.assign(new Error('Request body too large'), { status: 413 });
  }
  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error('Request body is empty'), { status: 400 });
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      throw Object.assign(new Error('Request body too large'), { status: 413 });
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw Object.assign(new Error('Request body is not valid JSON'), { status: 400 });
  }
}

async function gzipString(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function createSttToken(env, fetchImpl) {
  const apiKey = env.ELEVENLABS_API_KEY || '';
  if (!apiKey) return json({ error: 'Speech-to-text is not configured on this deployment' }, 503);
  const sttModel = env.ELEVENLABS_STT_MODEL || DEFAULT_STT_MODEL;
  const upstream = await fetchImpl(
    'https://api.elevenlabs.io/v1/single-use-token/realtime_scribe',
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
    },
  );
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    return json(
      {
        error: `ElevenLabs token request failed (${upstream.status})`,
        detail: body,
      },
      502,
    );
  }
  return json({ token: body.token, model: sttModel }, 200);
}

async function decide(request, env, fetchImpl) {
  const apiKey = env.TYPESAFE_API_KEY || '';
  if (!apiKey)
    return json({ error: 'Jev interpretation is not configured on this deployment' }, 503);
  const { state, questions } = await readBoundedJson(request);
  if (state === undefined || !questions || typeof questions !== 'object') {
    throw Object.assign(new Error('Expected { state, questions }'), { status: 400 });
  }
  const jevModel = env.JEV_MODEL || DEFAULT_JEV_MODEL;
  const payload = await gzipString(JSON.stringify({ model: jevModel, state, questions }));
  const started = performance.now();
  const upstream = await fetchImpl('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      'content-encoding': 'gzip',
    },
    body: payload,
  });
  const body = await upstream.json().catch(() => ({}));
  const ms = Math.round(performance.now() - started);
  if (!upstream.ok) {
    return json({ error: `Jev request failed (${upstream.status})`, detail: body, ms }, 502);
  }
  return json({ ...body, ms }, 200);
}

async function speak(request, env, fetchImpl) {
  const apiKey = env.ELEVENLABS_API_KEY || '';
  if (!apiKey) return json({ error: 'Text-to-speech is not configured on this deployment' }, 503);
  const { text } = await readBoundedJson(request);
  if (typeof text !== 'string' || !text.trim() || text.length > TTS_MAX_CHARS) {
    throw Object.assign(new Error(`Expected { text } with 1 to ${TTS_MAX_CHARS} characters`), {
      status: 400,
    });
  }
  const voiceId = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
  const ttsModel = env.ELEVENLABS_TTS_MODEL || DEFAULT_TTS_MODEL;
  const ttsFormat = env.ELEVENLABS_TTS_FORMAT || DEFAULT_TTS_FORMAT;
  const upstream = await fetchImpl(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=${ttsFormat}`,
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: ttsModel }),
    },
  );
  if (!upstream.ok) {
    const detail = (await upstream.text().catch(() => '')).slice(0, 500);
    return json({ error: `ElevenLabs text to speech failed (${upstream.status})`, detail }, 502);
  }
  // Stream audio bytes directly to the browser without buffering the full MP3 in Worker memory.
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'content-type': 'audio/mpeg',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function createWorkerHandler({
  fetchImpl = fetch,
  cache = globalThis.caches?.default,
} = {}) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const { pathname } = url;
      const requireAccess = String(env.REQUIRE_ACCESS ?? 'true').toLowerCase() !== 'false';

      try {
        if (request.method === 'GET' && pathname === '/api/health') {
          return json({ ok: true, mode: 'hosted' });
        }

        if (request.method === 'GET' && pathname === '/api/config') {
          return json({
            mode: 'hosted',
            recording: false,
            dictionaryWritable: false,
            stt: Boolean(env.ELEVENLABS_API_KEY),
            tts: Boolean(env.ELEVENLABS_API_KEY),
            jev: Boolean(env.TYPESAFE_API_KEY),
            sttModel: env.ELEVENLABS_STT_MODEL || DEFAULT_STT_MODEL,
            ttsModel: env.ELEVENLABS_TTS_MODEL || DEFAULT_TTS_MODEL,
            jevModel: env.JEV_MODEL || DEFAULT_JEV_MODEL,
          });
        }

        if (request.method === 'GET' && pathname === '/api/dictionary') {
          return json(seedDictionary);
        }

        if (
          request.method === 'POST' &&
          (pathname === '/api/trace' || pathname === '/api/dictionary')
        ) {
          return json({ error: 'Disabled on hosted demo' }, 405);
        }

        if (request.method === 'POST' && pathname.startsWith('/api/')) {
          if (!isSameOrigin(request, env)) {
            logEvent('error', { event: 'cross_origin_refused', path: pathname });
            return json({ error: 'Cross-origin request refused' }, 403);
          }

          const access = await verifyAccessRequest(request, {
            requireAccess,
            teamDomain: env.ACCESS_TEAM_DOMAIN || '',
            aud: env.ACCESS_AUD || '',
            fetchImpl,
            cache,
          });
          if (!access.ok) {
            logEvent('error', { event: 'access_denied', path: pathname, status: access.status });
            return json({ error: access.error }, access.status);
          }

          logEvent('info', {
            event: 'api_request',
            path: pathname,
            authMode: access.mode,
          });

          if (pathname === '/api/stt-token') return await createSttToken(env, fetchImpl);
          if (pathname === '/api/decide') return await decide(request, env, fetchImpl);
          if (pathname === '/api/tts') return await speak(request, env, fetchImpl);
          return json({ error: 'Unknown endpoint' }, 404);
        }

        return json({ error: 'Method not allowed' }, 405);
      } catch (error) {
        const status = error?.status || 500;
        const message = error instanceof Error ? error.message : 'Internal server error';
        logEvent('error', { event: 'unhandled_error', path: pathname, status, error: message });
        return json({ error: status >= 500 ? 'Internal server error' : message }, status);
      }
    },
  };
}

export default createWorkerHandler();
