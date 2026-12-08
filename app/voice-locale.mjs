// Which ElevenLabs voice and model speak a reply. The visitor's country (and browser languages)
// pick a voice from voices.json: an English voice with that country's accent where one exists,
// else the fallback. The app's text is English, so the spoken language stays English everywhere.
// Pure and shared: app/server.mjs (local) and worker/src/index.js (hosted) both build their
// upstream text to speech request here. The country is only an input; nothing here keeps it.
import voices from './voices.json' with { type: 'json' };

// Eleven v4: ElevenLabs' highest-quality model (1 credit per character, no published latency).
export const DEFAULT_TTS_MODEL = 'eleven_v4';
// Eleven v4 Turbo: the real-time variant (0.5 credits per character, ~100 ms median).
export const DEFAULT_TTS_MODEL_FAST = 'eleven_v4_turbo';
// Scribe v3 Live: same realtime WebSocket and parameters as scribe_v2_realtime, fewer errors.
export const DEFAULT_STT_MODEL = 'scribe_v3_live';
// tts.js streams this through MediaSource and estimates playback from its 64 kbit/s.
const OUTPUT_FORMAT = 'mp3_44100_64';
const VOICE_ID = /^[A-Za-z0-9]{10,40}$/;
// Cloudflare's codes for "no country": unknown and Tor.
const NOT_A_COUNTRY = new Set(['XX', 'T1']);

/** An ISO 3166-1 alpha-2 code in upper case, or null (missing, malformed, unknown, Tor). */
export function normalizeCountry(value) {
  const cc = String(value ?? '')
    .trim()
    .toUpperCase();
  return /^[A-Z]{2}$/.test(cc) && !NOT_A_COUNTRY.has(cc) ? cc : null;
}

/** An Accept-Language header as [{ lang, region }], most preferred first (q=0 and * dropped). */
export function parseAcceptLanguage(header) {
  return String(header ?? '')
    .split(',')
    .slice(0, 16)
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const [lang, ...subtags] = tag.trim().toLowerCase().split('-');
      const region = subtags.find((s) => /^[a-z]{2}$/.test(s)); // past a script (zh-Hant-TW)
      return { lang, region: region?.toUpperCase() ?? null, q: q ? Number(q.slice(2)) : 1, i };
    })
    .filter((t) => /^[a-z]{2,3}$/.test(t.lang) && t.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)
    .map(({ lang, region }) => ({ lang, region }));
}

/**
 * The locales to look up for a visitor, best first: English as spoken in their country, then
 * each browser language as spoken in their country, in its own region, and on its own.
 */
export function localeCandidates({ country, acceptLanguage } = {}) {
  const cc = normalizeCountry(country);
  const out = cc ? [`en-${cc}`] : [];
  for (const { lang, region } of parseAcceptLanguage(acceptLanguage)) {
    if (cc) out.push(`${lang}-${cc}`);
    if (region) out.push(`${lang}-${region}`);
    out.push(lang);
  }
  return [...new Set(out)];
}

/** 'EN-gb' → 'en-GB', 'DE' → 'de'; throws on anything that is not a language[-region] tag. */
function normalizeLocale(key) {
  const m = /^([a-z]{2,3})(?:[-_]([a-z]{2}))?$/i.exec(key);
  if (!m) throw new Error(`ELEVENLABS_VOICE_MAP: "${key}" is not a locale like en-GB or de`);
  return m[2] ? `${m[1].toLowerCase()}-${m[2].toUpperCase()}` : m[1].toLowerCase();
}

function checkVoice(entry, where) {
  if (!VOICE_ID.test(entry?.voiceId ?? '')) throw new Error(`Invalid ElevenLabs voice id ${where}`);
  return entry;
}

/**
 * voices.json with the environment on top: ELEVENLABS_VOICE_MAP (JSON object of locale → voice
 * id or { voiceId, name }; null removes a locale) and ELEVENLABS_VOICE_ID (the fallback voice).
 */
export function buildVoiceMap(env = {}, base = voices) {
  const locales = { ...base.locales };
  if (env.ELEVENLABS_VOICE_MAP) {
    let overrides;
    try {
      overrides = JSON.parse(env.ELEVENLABS_VOICE_MAP);
    } catch {
      throw new Error('ELEVENLABS_VOICE_MAP is not valid JSON');
    }
    if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
      throw new Error('ELEVENLABS_VOICE_MAP must be a JSON object of locale → voice id');
    for (const [key, value] of Object.entries(overrides)) {
      const locale = normalizeLocale(key);
      if (value === null || value === '') delete locales[locale];
      else
        locales[locale] = {
          ...(typeof value === 'string' ? { voiceId: value } : value),
          source: 'ELEVENLABS_VOICE_MAP',
        };
    }
  }
  for (const [locale, entry] of Object.entries(locales)) checkVoice(entry, `for ${locale}`);
  const voiceId = env.ELEVENLABS_VOICE_ID;
  const fallback =
    voiceId && voiceId !== base.fallback.voiceId
      ? { voiceId, source: 'ELEVENLABS_VOICE_ID' }
      : base.fallback;
  checkVoice(fallback, 'for the fallback');
  return { fallback, locales };
}

const built = new WeakMap();

/** buildVoiceMap(env), built once per environment object (process.env, a Worker's env). */
export function voiceMap(env) {
  let map = built.get(env);
  if (!map) built.set(env, (map = buildVoiceMap(env)));
  return map;
}

/** The voice for a visitor: their first locale candidate in the map, else the fallback. */
export function pickVoice(visitor, map) {
  const locale = localeCandidates(visitor).find((l) => Object.hasOwn(map.locales, l));
  return locale ? { ...map.locales[locale], locale } : { ...map.fallback, locale: null };
}

/** The text to speech model: ELEVENLABS_TTS_MODEL, or ELEVENLABS_TTS_MODEL_FAST when `fast`. */
export function ttsModel(env, fast = false) {
  return fast
    ? env.ELEVENLABS_TTS_MODEL_FAST || DEFAULT_TTS_MODEL_FAST
    : env.ELEVENLABS_TTS_MODEL || DEFAULT_TTS_MODEL;
}

/**
 * The upstream ElevenLabs request for one reply part: the visitor's voice, the quality model
 * (the fast one when asked), streamed as the mp3 tts.js plays.
 */
export function ttsRequest({ text, fast = false, country, acceptLanguage }, env) {
  const voice = pickVoice({ country, acceptLanguage }, voiceMap(env));
  const model = ttsModel(env, fast);
  return {
    url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice.voiceId)}/stream?output_format=${OUTPUT_FORMAT}`,
    body: JSON.stringify({ text, model_id: model }),
    voice,
    model,
  };
}
