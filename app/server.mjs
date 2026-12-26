// Local-only server for the voice builder demo.
// Serves the page and keeps API keys on this machine: the browser asks this server for a
// single-use ElevenLabs realtime token and sends Jev questions through /api/decide.
// Run: npm start   (keys in the repository's gitignored .env)
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzipSync } from 'node:zlib';
import { compressBest, createBundler, pageOf } from './bundle.mjs';
import { encodingFor } from './encoding.mjs';
import { learnCorrection, mergeDictionaries } from './hearing.js';
import { LIMITS } from './recording-policy.js';
import { createRecordingStore } from './recording-store.mjs';
import { requestSpeech, ttsFormat } from './tts-upstream.mjs';
import { TTS_MAX_CHARS } from './tts.js';
import {
  DEFAULT_STT_MODEL,
  normalizeCountry,
  ttsModel,
  ttsSelection,
  voiceMap,
} from './voice-locale.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
try {
  process.loadEnvFile(join(repoRoot, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const HOST = '127.0.0.1';
const PORT = Number(process.env.VOICE_DEMO_PORT || 5180);
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const TYPESAFE_API_KEY = process.env.TYPESAFE_API_KEY || '';
const STT_MODEL = process.env.ELEVENLABS_STT_MODEL || DEFAULT_STT_MODEL;
const JEV_MODEL = process.env.JEV_MODEL || 'jev-latest';
const MAX_BODY_BYTES = 1_000_000;
// The voice follows the visitor's locale (voice-locale.mjs, voices.json; Elowen is the fallback).
// Locally there is no Cloudflare country: an X-Debug-Country header or VOICE_DEBUG_COUNTRY stands
// in for it, else the browser's Accept-Language decides. Built now so a bad override fails here.
voiceMap(process.env);
const TTS_MODEL = ttsModel(process.env);
// VOICE_DEBUG_TTS=1 logs the voice, model and format chosen for the reply.
const DEBUG_TTS = Boolean(process.env.VOICE_DEBUG_TTS);
// mp3 only (tts-upstream.mjs): anything else falls back to the default, mp3_44100_128.
const TTS_FORMAT = ttsFormat(process.env.ELEVENLABS_TTS_FORMAT);
if (process.env.ELEVENLABS_TTS_FORMAT && process.env.ELEVENLABS_TTS_FORMAT !== TTS_FORMAT)
  console.warn(`ELEVENLABS_TTS_FORMAT is not an mp3 format; using ${TTS_FORMAT}`);
const SESSIONS_DIR = join(here, 'sessions');
// Recording is opt-in, as on the hosted demo (recording-store.mjs); VOICE_RECORD_WITHOUT_CONSENT=1
// is the local-dev override that keeps every turn without asking.
const recordings = createRecordingStore({
  dir: SESSIONS_DIR,
  withoutConsent: process.env.VOICE_RECORD_WITHOUT_CONSENT === '1',
});
// The dictionary: the reviewed seed is tracked in git and only read here; what the page learns
// goes to a gitignored local file (corrections may hold personal speech). Promoting an entry into
// the seed is a reviewed edit of dictionary.json by hand.
const DICTIONARY_FILE = join(here, 'dictionary.json');
const LOCAL_DICTIONARY_FILE =
  process.env.VOICE_DICTIONARY_LOCAL || join(here, 'dictionary.local.json');
// The research contract's baseline rules (canonical.js reads them as a JSON module).
const CONTRACT_BASELINE = join(repoRoot, 'contracts', 'v1', 'baseline');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  // The data files: the page's as /data/… (bundle.mjs dataModules), the sources as they are.
  '.json': 'application/json; charset=utf-8',
  // The first view's data, JSON texts back to back (bundle.mjs firstData).
  '.txt': 'text/plain; charset=utf-8',
  // The bundles' source maps (only the browser's developer tools ask for them).
  '.map': 'application/json; charset=utf-8',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function readJson(req, limit = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw httpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw httpError(400, 'Request body is not valid JSON');
  }
}

// Browsers send Origin on POST; refuse other sites driving this local proxy. Behind an HTTPS
// proxy on the same machine (`tailscale serve`), the page's host arrives as X-Forwarded-Host.
function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const hosts = [req.headers.host, req.headers['x-forwarded-host']].filter(Boolean);
  try {
    return hosts.includes(new URL(origin).host);
  } catch {
    return false;
  }
}

async function createSttToken(res) {
  if (!ELEVENLABS_API_KEY) return send(res, 503, { error: 'ELEVENLABS_API_KEY is empty in .env' });
  const upstream = await fetch('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe', {
    method: 'POST',
    headers: { 'xi-api-key': ELEVENLABS_API_KEY },
  });
  const body = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    return send(res, 502, {
      error: `ElevenLabs token request failed (${upstream.status})`,
      detail: body,
    });
  }
  send(res, 200, { token: body.token, model: STT_MODEL });
}

async function decide(req, res) {
  if (!TYPESAFE_API_KEY) return send(res, 503, { error: 'TYPESAFE_API_KEY is empty in .env' });
  const { state, questions } = await readJson(req);
  if (state === undefined || !questions || typeof questions !== 'object') {
    throw httpError(400, 'Expected { state, questions }');
  }
  // Jev accepts a gzip body: about a sixth of the bytes on the way up.
  const payload = gzipSync(JSON.stringify({ model: JEV_MODEL, state, questions }));
  const started = performance.now();
  const upstream = await fetch('https://api.typesafe.ai/v1/systemone', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${TYPESAFE_API_KEY}`,
      'content-type': 'application/json',
      'content-encoding': 'gzip',
    },
    body: payload,
  });
  const body = await upstream.json().catch(() => ({}));
  const ms = Math.round(performance.now() - started);
  if (!upstream.ok)
    return send(res, 502, { error: `Jev request failed (${upstream.status})`, detail: body, ms });
  send(res, 200, { ...body, ms });
}

async function speak(req, res) {
  if (!ELEVENLABS_API_KEY) return send(res, 503, { error: 'ELEVENLABS_API_KEY is empty in .env' });
  const { text, fast } = await readJson(req);
  if (typeof text !== 'string' || !text.trim() || text.length > TTS_MAX_CHARS) {
    throw httpError(400, `Expected { text } with 1 to ${TTS_MAX_CHARS} characters`);
  }
  const country = req.headers['x-debug-country'] || process.env.VOICE_DEBUG_COUNTRY;
  const { voice, model } = ttsSelection(
    { fast: fast === true, country, acceptLanguage: req.headers['accept-language'] },
    process.env,
  );
  if (DEBUG_TTS) {
    const { voiceId, name = '', locale } = voice;
    console.log(
      `tts → model=${model} format=${TTS_FORMAT} voice=${voiceId} "${name}" ` +
        `locale=${locale ?? 'fallback'} country=${normalizeCountry(country) ?? '-'} chars=${text.length}`,
    );
  }
  const upstream = await requestSpeech(fetch, {
    apiKey: ELEVENLABS_API_KEY,
    voiceId: voice.voiceId,
    model,
    format: TTS_FORMAT,
    text,
  });
  if (!upstream.ok) {
    const detail = (await upstream.text()).slice(0, 500);
    return send(res, 502, {
      error: `ElevenLabs text to speech failed (${upstream.status})`,
      detail,
    });
  }
  res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store' });
  // The upstream can fail after the headers were sent: end this response, keep the server up.
  await pipeline(Readable.fromWeb(upstream.body), res).catch((error) => {
    console.warn(`Text to speech stream ended early: ${error.message}`);
  });
}

async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

/** The dictionary in use: the tracked seed with this machine's learned entries on top. */
async function readDictionary() {
  const seed = JSON.parse(await readFile(DICTIONARY_FILE, 'utf8'));
  return mergeDictionaries(seed, await readJsonFile(LOCAL_DICTIONARY_FILE, null));
}

async function addToDictionary(req, res) {
  const { heard, meant } = await readJson(req);
  const trim = (s) => (typeof s === 'string' ? s.trim() : '');
  const h = trim(heard).toLowerCase();
  const m = trim(meant);
  if (!m || m.length > 40 || h.length > 40)
    throw httpError(400, 'Expected { meant, heard? } of at most 40 characters');
  const local = learnCorrection(
    await readJsonFile(LOCAL_DICTIONARY_FILE, { keyterms: [], replacements: [] }),
    { heard: h, meant: m },
  );
  await writeFile(LOCAL_DICTIONARY_FILE, `${JSON.stringify(local, null, 2)}\n`);
  send(res, 200, await readDictionary());
}

// One scrubbed JSON line per turn or correction, in a gitignored folder (sessions/<session>.jsonl),
// only for a session that said yes (or with the local-dev override).
async function saveTrace(req, res) {
  send(res, 200, await recordings.trace(await readJson(req, LIMITS.traceBytes)));
}

const fold = (p) => (sep === '\\' ? resolve(p).toLowerCase() : resolve(p));
const isInside = (dir, file) => {
  const rel = relative(fold(dir), fold(file));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};
const isPrivate = (file) =>
  fold(file) === fold(SESSIONS_DIR) ||
  isInside(SESSIONS_DIR, file) ||
  fold(file) === fold(LOCAL_DICTIONARY_FILE);

// ---------- static files: compressed, revalidated ----------
// Text goes out brotli- or gzip-compressed (the data files shrink about tenfold), with an ETag so a
// reload only revalidates. Hashed bundle chunks never change under their name: cached for good.
const brotli = promisify(brotliCompress);
const BROTLI_FAST = { params: { [zlib.BROTLI_PARAM_QUALITY]: 5 } };
// Large bodies are answered at once at a fast setting while the best one is made for next time.
const COMPRESS_NOW_MAX = 64 * 1024;
const compressed = new Map(); // `${encoding} ${path}` → { etag, best, fast }

const etagOf = (body) => `"${createHash('sha1').update(body).digest('base64url')}"`;

/** The compressed body for `path` at `etag`, made once per version and encoding. */
function compress(path, etag, body, encoding) {
  const key = `${encoding} ${path}`;
  let entry = compressed.get(key);
  if (entry?.etag !== etag) {
    entry = { etag, best: compressBest(body, encoding) };
    entry.best.then((buf) => (entry.done = buf));
    compressed.set(key, entry);
  }
  if (entry.done) return entry.done;
  if (encoding === 'br' && body.length > COMPRESS_NOW_MAX)
    return (entry.fast ??= brotli(body, BROTLI_FAST));
  return entry.best;
}

async function sendStatic(req, res, path, body, type, immutable = false) {
  const etag = etagOf(body);
  const headers = {
    'content-type': type,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    etag,
    vary: 'accept-encoding',
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const encoding = body.length > 1024 ? encodingFor(req.headers['accept-encoding']) : null;
  if (encoding) {
    body = await compress(path, etag, body, encoding);
    headers['content-encoding'] = encoding;
  }
  res.writeHead(200, { ...headers, 'content-length': body.length });
  res.end(body);
}

// The page's bundles (bundle.mjs), compressed ahead of the first request after every build.
const bundler = await createBundler(here, {
  onBuild: (outputs) => {
    for (const [path, { body }] of outputs)
      if (!path.endsWith('.map')) compress(path, etagOf(body), body, 'br');
  },
});

// index.html as bundle.mjs pageOf makes it from the latest build: its data and boot script first,
// the chunks app.js imports named so they load beside it, and the cloud's opening painted.
const servedPage = (html) => Buffer.from(pageOf(html.toString('utf8'), bundler.page()));

async function serveStatic(req, res, pathname) {
  const built = bundler.get(pathname);
  if (built?.error) return send(res, 500, built.error, 'text/plain; charset=utf-8');
  if (built)
    return sendStatic(
      req,
      res,
      pathname,
      built.body,
      CONTENT_TYPES[extname(pathname)],
      built.hashed,
    );
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  // canonical.js imports ../contracts/v1/baseline/*.json: served read-only from the repository.
  const contract = normalize(join(repoRoot, relative));
  const isContract = contract.startsWith(CONTRACT_BASELINE + sep);
  const file = isContract ? contract : normalize(join(here, relative));
  const type = CONTENT_TYPES[extname(file)];
  // Recordings, eval reports and learned corrections stay private to the machine: never served.
  // Windows paths are case-insensitive, so compare folded paths; a file outside the app folder (or
  // the contract baseline) is never served either. Source maps exist only as bundle outputs.
  const servable = type && extname(file) !== '.map' && (isContract || isInside(here, file));
  if (!servable || isPrivate(file)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  let body;
  try {
    body = await readFile(file);
  } catch {
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
  if (extname(file) === '.html') body = servedPage(body);
  return sendStatic(req, res, pathname, body, type);
}

createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && pathname === '/api/dictionary')
      return send(res, 200, await readDictionary());
    if (req.method === 'GET' && pathname === '/api/config') {
      return send(res, 200, {
        mode: 'local',
        recording: recordings.recording,
        dictionaryWritable: true,
        stt: Boolean(ELEVENLABS_API_KEY),
        tts: Boolean(ELEVENLABS_API_KEY),
        jev: Boolean(TYPESAFE_API_KEY),
        sttModel: STT_MODEL,
        ttsModel: TTS_MODEL,
        jevModel: JEV_MODEL,
      });
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/session/')) {
      if (!req.headers.origin || !isSameOrigin(req))
        return send(res, 403, { error: 'Same-origin requests only' });
      const id = pathname.slice('/api/session/'.length);
      const result =
        searchParams.get('conversation') === '1'
          ? await recordings.removeConversation(id)
          : await recordings.remove(id);
      return send(res, 200, result);
    }
    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      if (!isSameOrigin(req)) return send(res, 403, { error: 'Cross-origin request refused' });
      if (pathname === '/api/stt-token') return await createSttToken(res);
      if (pathname === '/api/decide') return await decide(req, res);
      if (pathname === '/api/tts') return await speak(req, res);
      if (pathname === '/api/trace') return await saveTrace(req, res);
      if (pathname === '/api/consent')
        return send(
          res,
          200,
          await recordings.consent(await readJson(req, LIMITS.consentBytes), {
            userAgent: req.headers['user-agent'],
          }),
        );
      if (pathname === '/api/dictionary') return await addToDictionary(req, res);
      return send(res, 404, { error: 'Unknown endpoint' });
    }
    if (req.method === 'GET') return await serveStatic(req, res, pathname);
    send(res, 405, { error: 'Method not allowed' });
  } catch (error) {
    send(
      res,
      error.status || 500,
      error.status && error.body ? error.body : { error: error.message },
    );
  }
}).listen(PORT, HOST, () => {
  console.log(`Voice builder demo: http://${HOST}:${PORT}`);
  console.log(
    recordings.recording === true
      ? `  Recording every conversation to ${SESSIONS_DIR} (VOICE_RECORD_WITHOUT_CONSENT=1)`
      : `  Recording is opt-in, kept in ${SESSIONS_DIR}`,
  );
  if (!ELEVENLABS_API_KEY)
    console.warn('  ELEVENLABS_API_KEY is empty in .env: live microphone disabled');
  if (!TYPESAFE_API_KEY)
    console.warn('  TYPESAFE_API_KEY is empty in .env: Jev decisions disabled');
});
