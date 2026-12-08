// The text to speech voice per visitor: country and browser languages → locale → voice in
// voices.json, the fallbacks, and the environment overrides; the model choice. No network.
// Run: node app/voice-locale.check.mjs
import assert from 'node:assert/strict';
import voices from './voices.json' with { type: 'json' };
import {
  DEFAULT_TTS_MODEL,
  DEFAULT_TTS_MODEL_FAST,
  buildVoiceMap,
  localeCandidates,
  normalizeCountry,
  parseAcceptLanguage,
  pickVoice,
  ttsModel,
  ttsRequest,
} from './voice-locale.mjs';

const FALLBACK = voices.fallback.voiceId;
const GB = voices.locales['en-GB'].voiceId;
// The account's Default (premade) voices, GET /v1/voices on 2026-12-08. ElevenLabs retires every
// Default voice on 2026-12-31 (help centre: "What are Default voices?").
const RETIRED_DEFAULTS = new Set(
  [
    'CwhRBWXzGAHq8TQ4Fs17 EXAVITQu4vr4xnSDxMaL FGY2WhTYpPnrIDTdsKH5 IKne3meq5aSn9XLyUdCD',
    'JBFqnCBsd6RMkjVDRZzb N2lVS1w4EtoT3dr4eOWO SAz9YHcvj6GT2YYXdXww SOYHLrjzK2X1ezoPC6cr',
    'TX3LPaxmHKxFdv7VOQHJ Xb7hH8MSUJpSbSDYk0k2 XrExE9yKIg1WjnnlVkGX bIHbv24MWmeRgasZH58o',
    'cgSgspJ2msm6clMCkdW9 cjVigY5qzO86Huf0OWal iP95p4xoKVk53GoZ742B nPczCjzI2devNBz1zQrb',
    'onwK4e9ZLuTAKqWW03F9 pFZP5JQG7iQjIQuC4Bku pqHfZKP75CvOlQylNhV4 hpp4J3VqNfWAUOO0d1Us',
    'pNInz6obpgDQGcFmaJgB',
  ]
    .join(' ')
    .split(' '),
);
const map = buildVoiceMap({});
const voiceOf = (visitor, m = map) => pickVoice(visitor, m);

// Every entry is a sourced, dated voice that outlives Default voices; the English accents are keyed
// by their country.
for (const [locale, v] of [...Object.entries(voices.locales), ['fallback', voices.fallback]]) {
  assert.match(v.voiceId, /^[A-Za-z0-9]{20}$/, `${locale} voice id`);
  for (const field of ['name', 'accent', 'source']) assert.ok(v[field], `${locale} ${field}`);
  assert.match(v.checked, /^\d{4}-\d{2}-\d{2}$/, `${locale} checked date`);
  assert.ok(Number.isInteger(v.noticeDays) && v.noticeDays >= 365, `${locale} notice period`);
  assert.ok(!RETIRED_DEFAULTS.has(v.voiceId), `${locale} is a Default voice retired 2026-12-31`);
  if (locale !== 'fallback')
    assert.match(locale, /^en-[A-Z]{2}$/, `${locale} is an English accent`);
}
assert.equal(voices.fallback.voiceId, voices.locales['en-US'].voiceId);
console.log(
  'ok   voices.json entries are sourced, dated, lasting English accents; fallback = en-US',
);

assert.equal(normalizeCountry('gb'), 'GB');
assert.equal(normalizeCountry(' us '), 'US');
for (const none of [undefined, null, '', 'XX', 'T1', 'GBR', '1A']) {
  assert.equal(normalizeCountry(none), null, `${none} is no country`);
}
assert.deepEqual(parseAcceptLanguage('de-DE,de;q=0.9,en-GB;q=0.8,en;q=0.7,*;q=0.5'), [
  { lang: 'de', region: 'DE' },
  { lang: 'de', region: null },
  { lang: 'en', region: 'GB' },
  { lang: 'en', region: null },
]);
assert.deepEqual(parseAcceptLanguage('en;q=0.5, fr-CA, zh-Hant-TW;q=0.7, xx-YY;q=0'), [
  { lang: 'fr', region: 'CA' },
  { lang: 'zh', region: 'TW' },
  { lang: 'en', region: null },
]);
assert.deepEqual(parseAcceptLanguage(undefined), []);
console.log('ok   country codes and Accept-Language parse (unknown, Tor, q=0 and * dropped)');

// The country's English accent wins; browser languages come after it.
for (const [country, locale] of [
  ['US', 'en-US'],
  ['GB', 'en-GB'],
  ['AU', 'en-AU'],
  ['IE', 'en-IE'],
  ['IN', 'en-IN'],
  ['ZA', 'en-ZA'],
  ['CA', 'en-CA'],
  ['NZ', 'en-NZ'],
]) {
  const v = voiceOf({ country, acceptLanguage: 'fr-FR' });
  assert.equal(v.locale, locale, country);
  assert.equal(v.voiceId, voices.locales[locale].voiceId, country);
}
assert.equal(voiceOf({ country: 'gb' }).name, 'Helen - Warm, Balanced and Articulate');
assert.equal(voiceOf({ country: 'AU' }).accent, 'australian');
console.log('ok   English-speaking countries get their own accent');

// Elsewhere: an English browser language with a region picks that accent, else the fallback.
assert.equal(voiceOf({ country: 'DE', acceptLanguage: 'de-DE,de;q=0.9' }).locale, null);
assert.equal(voiceOf({ country: 'DE', acceptLanguage: 'de-DE,de;q=0.9' }).voiceId, FALLBACK);
assert.equal(voiceOf({ country: 'DE', acceptLanguage: 'de-DE,en-GB;q=0.8' }).locale, 'en-GB');
assert.equal(voiceOf({ country: 'JP', acceptLanguage: 'ja' }).voiceId, FALLBACK);
assert.equal(voiceOf({ country: 'XX', acceptLanguage: 'en-AU' }).locale, 'en-AU');
assert.equal(voiceOf({ acceptLanguage: 'en-IE,en;q=0.9' }).locale, 'en-IE');
assert.equal(voiceOf({}).voiceId, FALLBACK);
assert.deepEqual(localeCandidates({ country: 'DE', acceptLanguage: 'de-AT,en;q=0.5' }), [
  'en-DE',
  'de-DE',
  'de-AT',
  'de',
  'en',
]);
console.log('ok   other countries: English browser accent, else the fallback');

// ELEVENLABS_VOICE_MAP: ids or objects per locale (keys normalized), null removes a locale, a
// language-only key serves every country speaking it; ELEVENLABS_VOICE_ID is the fallback.
{
  const env = {
    ELEVENLABS_VOICE_MAP: JSON.stringify({
      'EN-gb': 'aaaaaaaaaaaaaaaaaaaa',
      de: { voiceId: 'bbbbbbbbbbbbbbbbbbbb', name: 'German voice' },
      'en-AU': null,
    }),
    ELEVENLABS_VOICE_ID: 'cccccccccccccccccccc',
  };
  const m = buildVoiceMap(env);
  assert.equal(voiceOf({ country: 'GB' }, m).voiceId, 'aaaaaaaaaaaaaaaaaaaa');
  assert.equal(voiceOf({ country: 'GB' }, m).source, 'ELEVENLABS_VOICE_MAP');
  assert.equal(voiceOf({ country: 'AT', acceptLanguage: 'de-AT' }, m).name, 'German voice');
  assert.equal(voiceOf({ country: 'AU' }, m).voiceId, 'cccccccccccccccccccc');
  assert.equal(voiceOf({ country: 'US' }, m).voiceId, FALLBACK, 'en-US keeps its entry');
  assert.equal(voiceOf({ country: 'FR' }, m).source, 'ELEVENLABS_VOICE_ID');
  assert.equal(voices.locales['en-GB'].voiceId, GB, 'voices.json left as it was');
}
assert.throws(() => buildVoiceMap({ ELEVENLABS_VOICE_MAP: '{not json' }), /not valid JSON/);
assert.throws(() => buildVoiceMap({ ELEVENLABS_VOICE_MAP: '["x"]' }), /JSON object/);
assert.throws(() => buildVoiceMap({ ELEVENLABS_VOICE_MAP: '{"english":"x"}' }), /not a locale/);
assert.throws(
  () => buildVoiceMap({ ELEVENLABS_VOICE_MAP: '{"en-GB":"../../v1/user"}' }),
  /Invalid ElevenLabs voice id for en-GB/,
);
assert.throws(() => buildVoiceMap({ ELEVENLABS_VOICE_ID: 'a b' }), /for the fallback/);
console.log('ok   ELEVENLABS_VOICE_MAP and ELEVENLABS_VOICE_ID override, bad values refused');

// Models: Eleven v4 by default, v4 Turbo when a request asks for speed, both overridable.
assert.equal(DEFAULT_TTS_MODEL, 'eleven_v4');
assert.equal(DEFAULT_TTS_MODEL_FAST, 'eleven_v4_turbo');
assert.equal(ttsModel({}), 'eleven_v4');
assert.equal(ttsModel({}, true), 'eleven_v4_turbo');
assert.equal(
  ttsModel({ ELEVENLABS_TTS_MODEL: 'eleven_multilingual_v2' }),
  'eleven_multilingual_v2',
);
assert.equal(
  ttsModel({ ELEVENLABS_TTS_MODEL_FAST: 'eleven_flash_v2_5' }, true),
  'eleven_flash_v2_5',
);
{
  const plan = ttsRequest({ text: 'Hi.', country: 'GB' }, {});
  assert.equal(
    plan.url,
    `https://api.elevenlabs.io/v1/text-to-speech/${GB}/stream?output_format=mp3_44100_64`,
  );
  assert.deepEqual(JSON.parse(plan.body), { text: 'Hi.', model_id: 'eleven_v4' });
  const fast = ttsRequest({ text: 'Hi.', fast: true }, {});
  assert.equal(JSON.parse(fast.body).model_id, 'eleven_v4_turbo');
  assert.ok(fast.url.includes(`/text-to-speech/${FALLBACK}/stream`));
}
console.log('ok   eleven_v4 by default, eleven_v4_turbo on request, streamed mp3_44100_64');
