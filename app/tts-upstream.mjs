// ElevenLabs streaming text to speech, as app/server.mjs and the Cloudflare Worker ask for it.
// Only mp3 formats: the page plays what comes back as audio/mpeg. DEFAULT_TTS_FORMAT works on every
// plan; mp3_44100_192 needs the Creator plan or above, so a refused format is asked again in the
// default rather than failing the reply.

export const DEFAULT_TTS_FORMAT = 'mp3_44100_128';
// The mp3 values of output_format (https://elevenlabs.io/docs/api-reference/text-to-speech/stream).
const MP3_FORMATS = new Set([
  'mp3_22050_32',
  'mp3_24000_48',
  'mp3_44100_32',
  'mp3_44100_64',
  'mp3_44100_96',
  'mp3_44100_128',
  'mp3_44100_192',
]);
// What a plan without the format answers (a bad key, 401, or the rate limit, 429, would fail
// again in any format).
const REFUSED = new Set([400, 403, 422]);

/** The configured output format if it is one of the mp3 formats, else (unset too) the default. */
export function ttsFormat(configured) {
  return MP3_FORMATS.has(configured) ? configured : DEFAULT_TTS_FORMAT;
}

/**
 * Asks ElevenLabs for `text` as speech in `format` (ttsFormat), and once more in the default if
 * that format is refused. Resolves to the upstream Response.
 */
export async function requestSpeech(fetchImpl, { apiKey, voiceId, model, format, text }) {
  const ask = (outputFormat) =>
    fetchImpl(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=${outputFormat}`,
      {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ text, model_id: model }),
      },
    );
  const upstream = await ask(format);
  if (upstream.ok || format === DEFAULT_TTS_FORMAT || !REFUSED.has(upstream.status))
    return upstream;
  // Dropping the refused reply is best effort: a body that will not cancel must not cost the retry.
  await upstream.body?.cancel().catch(() => {});
  return ask(DEFAULT_TTS_FORMAT);
}
