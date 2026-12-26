// Opt-in conversation recording for training (docs/PRIVACY.md): the rules every side shares. The
// hosted Worker (worker/src/training.js), the local server (recording-store.mjs) and the page
// (recording.js) import this one module, so consent, limits and the PII scrubber cannot drift.
// Pure: no DOM, no Node, no I/O.

/** Bump when the notice changes what is stored or why: every visitor is asked again. */
export const CONSENT_VERSION = '2026-12-08';
/** Maximum lifetime of a hosted recording session. */
export const RETENTION_DAYS = 365;
export const RETENTION_MS = RETENTION_DAYS * 86_400_000;

/** Request body caps (bytes) and stored column caps (characters). */
export const LIMITS = {
  traceBytes: 256 * 1024,
  consentBytes: 2 * 1024,
  removeBytes: 1024,
  inputText: 2000,
  replyText: 4000,
  spokenText: 1000,
  step: 64,
  error: 500,
  choicesJson: 16_000,
  timingsJson: 2000,
};

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A recording session ID: a random (version 4) UUID, nothing derived from the visitor. */
export const isSessionId = (id) => typeof id === 'string' && SESSION_ID.test(id);

/** A fresh random session ID; getRandomValues also works outside secure contexts. */
export function newSessionId() {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** phone, tablet or desktop from a User-Agent; the string itself is never stored. */
export function deviceClass(userAgent) {
  const ua = String(userAgent ?? '');
  if (!ua) return null;
  if (/iPad|Tablet|PlayBook|Silk|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone/i.test(ua)) return 'phone';
  return 'desktop';
}

/** Cloudflare's two-letter country code (request.cf.country), or null. */
export const countryCode = (value) =>
  typeof value === 'string' && /^[A-Z][A-Z0-9]$/.test(value) ? value : null;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

/** `{ session, granted, version }` from a POST /api/consent body, or a 400/409 error. */
export function parseConsent(body) {
  if (!body || typeof body !== 'object') throw httpError(400, 'Expected { session, granted }');
  const { session, granted, version } = body;
  if (!isSessionId(session)) throw httpError(400, 'Invalid session id');
  if (typeof granted !== 'boolean') throw httpError(400, 'Expected { session, granted }');
  if (granted && version !== CONSENT_VERSION)
    throw httpError(409, 'The privacy notice changed: ask again');
  return { session, granted, version: CONSENT_VERSION };
}

/** `{ session, seq }` of a POST /api/trace body (`sid`, `seq`), or a 400 error. */
export function traceKey(body) {
  if (!body || typeof body !== 'object') throw httpError(400, 'Expected a trace record');
  if (!isSessionId(body.sid)) throw httpError(400, 'Invalid session id');
  if (!Number.isSafeInteger(body.seq) || body.seq < 1) throw httpError(400, 'Invalid seq');
  return { session: body.sid, seq: body.seq };
}

/** A random turn identifier in the upper half of the safe integer range, above older counters. */
export function newTraceSequence() {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return (2 ** 20 + (high >>> 12)) * 2 ** 32 + low;
}

// ---------- PII scrubber ----------
// Before anything is stored: emails (also spoken: "lars at example dot com"), IBANs, card-like
// numbers, phone numbers and street addresses become a [tag]. Tuned to keep the demo's own
// vocabulary (model names like Qwen3-235B-A22B, prices, dates, "2 TB drive") intact.

const SCRUB_INPUT_MAX = 8000; // longer strings are cut before scrubbing (columns are shorter)

const digits = (s) => s.replace(/\D/g, '').length;

const RULES = [
  // IBAN, grouped as printed (upper case) or in one run (any case, digit heavy).
  [/\b[A-Z]{2}\d{2}(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?\b/g, '[iban]'],
  [/\b[a-z]{2}\d{2}[a-z0-9]{11,30}\b/gi, (m) => (digits(m) >= 10 ? '[iban]' : m)],
  // Card-like: 13 to 19 digits, optionally grouped by spaces or dashes.
  [/(?<![\w.,])\d(?:[ -]?\d){12,18}(?![\w.,]?\d)/g, (m) => (digits(m) >= 13 ? '[card]' : m)],
  // Email, written and spoken.
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu, '[email]'],
  [
    /(?<![\p{L}\p{N}])[\p{L}\p{N}._-]+\s+(?:at|@)\s+[\p{L}\p{N}-]+(?:\s+dot\s+[\p{L}\p{N}-]+)*\s+dot\s+(?:com|net|org|ai|io|co|de|nl|be|fr|uk|eu|es|it|ch|at|se|edu|gov|info|me|app|dev)(?![\p{L}\p{N}])/giu,
    '[email]',
  ],
  // Phone: international (+31 6 1234 5678), North American ((415) 555-0123), trunk prefix
  // (06 12345678, 020 123 4567).
  [
    /(?<![\w+])\+\d{1,3}(?:[ .-]?\(?\d{1,5}\)?){1,6}(?![\w])/g,
    (m) => (digits(m) >= 8 && digits(m) <= 15 ? '[phone]' : m),
  ],
  [/(?<![\w.,])(?:\(\d{3}\)\s?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w])/g, '[phone]'],
  [
    /(?<![\w.,])0\d{1,4}(?:[ ./-]?\d{2,4}){1,4}(?![\w])/g,
    (m) => (digits(m) >= 9 && digits(m) <= 12 && !/^\d{4}-\d{2}-\d{2}/.test(m) ? '[phone]' : m),
  ],
  // Street addresses: "221B Baker Street", "12 main street", "Hauptstraße 5", "Keizersgracht 123",
  // "12 rue de Rivoli", "Via Roma 10".
  [
    /\b\d{1,5}[A-Za-z]?\s+(?:[\p{Lu}][\p{L}'.-]*\s+){1,3}(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Terrace|Square|Sq|Parkway|Pkwy|Highway|Hwy|Close|Crescent)\b\.?/gu,
    '[address]',
  ],
  [/\b\d{1,5}[a-z]?\s+(?:[\p{L}'-]+\s+){1,3}(?:street|avenue|boulevard)\b/giu, '[address]'],
  [
    /(?<![\p{L}])[\p{L}-]*(?:straße|strasse|str\.|weg|gasse|platz|allee|damm|ufer|straat|laan|gracht|plein|kade|singel|dreef|steeg)\s+\d{1,4}\s?[a-zA-Z]?(?![\p{L}\p{N}])/giu,
    (m) => (/^[\p{Lu}]/u.test(m) ? '[address]' : m),
  ],
  [
    /(?:\b\d{1,4},?\s+)?\b(?:[Rr]ue|[Aa]venue|[Bb]oulevard|[Cc]hemin|Via|Viale|Piazza|[Cc]alle|[Aa]venida|[Cc]arrer|[Rr]ua)\s+(?:(?:de|du|des|del|della|la|le|da|do|dos)\s+)?[\p{Lu}][\p{L}'-]+(?:\s+[\p{Lu}][\p{L}'-]+){0,3}(?:,?\s+\d{1,4}[a-z]?\b)?/gu,
    (m) => (/\d/.test(m) ? '[address]' : m),
  ],
];

/** The text with personal data replaced by [email], [phone], [card], [iban] or [address]. */
export function scrubText(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text.length > SCRUB_INPUT_MAX ? text.slice(0, SCRUB_INPUT_MAX) : text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

/** scrubText over every string in a JSON-like value; deeper than `depth` levels is dropped. */
export function scrubDeep(value, depth = 12) {
  if (typeof value === 'string') return scrubText(value);
  if (!value || typeof value !== 'object') return value;
  if (depth <= 0) return null;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth - 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = scrubDeep(v, depth - 1);
  return out;
}

// ---------- what a trace record becomes in storage ----------

const clip = (s, max) =>
  typeof s === 'string' && s ? (s.length > max ? s.slice(0, max) : s) : null;
const text = (s, max) => clip(scrubText(typeof s === 'string' ? s.slice(0, max * 2) : null), max);

function jsonCapped(value, max) {
  if (value == null) return null;
  const s = JSON.stringify(scrubDeep(value));
  return s.length <= max ? s : null;
}

const NOT_TIMINGS = new Set(['type', 'turn', 'ref', 'session', 'sid', 'seq', 'at']);
function timingsOf(record) {
  const out = {};
  for (const [k, v] of Object.entries(record)) {
    if (NOT_TIMINGS.has(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean' || v === null) out[k] = v;
    else if (typeof v === 'string' && v.length <= 32) out[k] = v;
  }
  return out;
}

const values = (snap) => (snap && typeof snap === 'object' ? (snap.values ?? null) : null);
const MODES = new Set(['speech', 'typed', 'click', 'correction', 'flag']);
const mode = (m) => (MODES.has(m) ? m : null);

/**
 * What one trace record (app.js record()) stores, already scrubbed and capped:
 *   { kind: 'turn', row }            a new `turns` row (seq from the record)
 *   { kind: 'timing', ref, timings } the timings of the turn stored as seq `ref`
 *   { kind: 'skip' }                 nothing worth keeping (history steps, unknown types)
 */
export function storedRecord(record) {
  const input = record.input && typeof record.input === 'object' ? record.input : {};
  const said = input.kind === 'click' ? input.action : input.text || input.raw;
  const base = {
    step: clip(typeof record.step === 'string' ? record.step : null, LIMITS.step),
    input_text: text(said, LIMITS.inputText),
    input_mode: mode(input.kind),
    reply_text: null,
    spoken_text: null,
    choices_json: null,
    timings_json: null,
    error: null,
  };
  const ref = Number.isSafeInteger(record.ref) ? record.ref : null;
  switch (record.type) {
    case 'turn':
      return {
        kind: 'turn',
        row: {
          ...base,
          reply_text: text(record.reply, LIMITS.replyText),
          spoken_text: text(record.spoken, LIMITS.spokenText),
          choices_json: jsonCapped(
            {
              actions: record.actions ?? null,
              events: record.events ?? null,
              before: values(record.before),
              after: values(record.after),
              literacy: record.after?.literacy ?? null,
            },
            LIMITS.choicesJson,
          ),
        },
      };
    // Speech on topic that the reader did not take as meant for the assistant: asked again, with
    // the question in front and its nearest choices (nav-words.js retryReply), never silence.
    case 'retry':
      return {
        kind: 'turn',
        row: {
          ...base,
          reply_text: text(record.reply, LIMITS.replyText),
          spoken_text: text(record.spoken, LIMITS.spokenText),
          choices_json: jsonCapped({ offered: record.choices ?? null }, LIMITS.choicesJson),
          error: text(`retry: ${record.reason ?? ''}`, LIMITS.error),
        },
      };
    case 'ignored':
    case 'discarded':
      return {
        kind: 'turn',
        row: { ...base, error: text(`${record.type}: ${record.reason ?? ''}`, LIMITS.error) },
      };
    case 'error':
      return { kind: 'turn', row: { ...base, error: text(record.message, LIMITS.error) } };
    case 'correction':
      return {
        kind: 'turn',
        row: {
          ...base,
          input_mode: 'correction',
          input_text: text(record.note, LIMITS.inputText),
          choices_json: jsonCapped(
            { turn: ref, expected: values(record.expected) },
            LIMITS.choicesJson,
          ),
        },
      };
    case 'flag':
      return {
        kind: 'turn',
        row: {
          ...base,
          input_mode: 'flag',
          input_text: text(record.said, LIMITS.inputText),
          choices_json: jsonCapped({ turn: ref, via: record.via ?? null }, LIMITS.choicesJson),
        },
      };
    case 'timing':
      if (ref == null) return { kind: 'skip' };
      return {
        kind: 'timing',
        ref,
        timings: jsonCapped(timingsOf(record), LIMITS.timingsJson),
      };
    default:
      return { kind: 'skip' };
  }
}
