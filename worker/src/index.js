// Cloudflare Worker API proxy for voicedemo.pickyour.ai/api/*.
// Keeps ELEVENLABS_API_KEY and TYPESAFE_API_KEY off the browser while GoDaddy serves the static
// front end. Enforces same-origin checks (and Access JWTs when REQUIRE_ACCESS) before touching
// any paid upstream service. Conversations are recorded only with the visitor's consent, as
// scrubbed text in D1 (training.js); dictionary writes stay disabled.
// TTS uses Cloudflare's country to pick a voice for each request.
import seedDictionary from '../../app/dictionary.json' with { type: 'json' };
import { requestSpeech, ttsFormat } from '../../app/tts-upstream.mjs';
import { DEFAULT_STT_MODEL, ttsModel, ttsSelection } from '../../app/voice-locale.mjs';
import { verifyAccessRequest } from './access.js';
import { handleTraining, isTrainingRoute, purgeExpired, routeName } from './training.js';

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

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readBoundedJson(request, limit = MAX_BODY_BYTES) {
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > limit) {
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
    if (total > limit) {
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
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw Object.assign(new Error('Request body is not valid JSON'), { status: 400 });
  }
  if (!isPlainObject(parsed)) {
    throw Object.assign(new Error('Request body must be a JSON object'), { status: 400 });
  }
  return parsed;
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
  if (state === undefined || !isPlainObject(questions) || Object.keys(questions).length === 0) {
    throw Object.assign(
      new Error('Expected { state, questions } with a non-empty questions object'),
      { status: 400 },
    );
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
  const { text, fast } = await readBoundedJson(request);
  if (typeof text !== 'string' || !text.trim() || text.length > TTS_MAX_CHARS) {
    throw Object.assign(new Error(`Expected { text } with 1 to ${TTS_MAX_CHARS} characters`), {
      status: 400,
    });
  }
  const { voice, model } = ttsSelection(
    {
      fast: fast === true,
      country: request.cf?.country ?? request.headers.get('cf-ipcountry'),
      acceptLanguage: request.headers.get('accept-language'),
    },
    env,
  );
  const upstream = await requestSpeech(fetchImpl, {
    apiKey,
    voiceId: voice.voiceId,
    model,
    format: ttsFormat(env.ELEVENLABS_TTS_FORMAT),
    text,
  });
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
      const route = routeName(pathname);
      const requireAccess = String(env.REQUIRE_ACCESS ?? 'true').toLowerCase() !== 'false';

      try {
        if (request.method === 'GET' && pathname === '/api/health') {
          return json({ ok: true, mode: 'hosted' });
        }

        if (request.method === 'GET' && pathname === '/api/config') {
          return json({
            mode: 'hosted',
            recording: env.TRAINING_DB ? 'opt-in' : false,
            dictionaryWritable: false,
            stt: Boolean(env.ELEVENLABS_API_KEY),
            tts: Boolean(env.ELEVENLABS_API_KEY),
            jev: Boolean(env.TYPESAFE_API_KEY),
            sttModel: env.ELEVENLABS_STT_MODEL || DEFAULT_STT_MODEL,
            ttsModel: ttsModel(env),
            jevModel: env.JEV_MODEL || DEFAULT_JEV_MODEL,
          });
        }

        if (request.method === 'GET' && pathname === '/api/dictionary') {
          return json(seedDictionary);
        }

        if (request.method === 'POST' && pathname === '/api/dictionary') {
          return json({ error: 'Disabled on hosted demo' }, 405);
        }

        if (
          (request.method === 'POST' || request.method === 'DELETE') &&
          pathname.startsWith('/api/')
        ) {
          if (!isSameOrigin(request, env)) {
            logEvent('error', { event: 'cross_origin_refused', path: route });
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
            logEvent('error', { event: 'access_denied', path: route, status: access.status });
            return json({ error: access.error }, access.status);
          }

          logEvent('info', {
            event: 'api_request',
            path: route,
            authMode: access.mode,
          });

          if (isTrainingRoute(request.method, pathname))
            return await handleTraining(request, env, pathname, { json, readBoundedJson });
          if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
          if (pathname === '/api/stt-token') return await createSttToken(env, fetchImpl);
          if (pathname === '/api/decide') return await decide(request, env, fetchImpl);
          if (pathname === '/api/tts') return await speak(request, env, fetchImpl);
          return json({ error: 'Unknown endpoint' }, 404);
        }

        return json({ error: 'Method not allowed' }, 405);
      } catch (error) {
        const status = error?.status || 500;
        const message = error instanceof Error ? error.message : 'Internal server error';
        logEvent('error', { event: 'unhandled_error', path: route, status, error: message });
        return json({ error: status >= 500 ? 'Internal server error' : message }, status);
      }
    },
    // The 12-month retention: the daily cron trigger (cloudflare.config.ts) deletes older text.
    async scheduled(controller, env, ctx) {
      if (!env.TRAINING_DB) return;
      ctx.waitUntil(
        purgeExpired(env.TRAINING_DB, controller.scheduledTime).then((deleted) =>
          logEvent('info', { event: 'training_purge', ...deleted }),
        ),
      );
    },
  };
}

export default createWorkerHandler();
