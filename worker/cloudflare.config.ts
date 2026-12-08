import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'pickyour-voicedemo-api',
    entrypoint: './src/index.js',
    compatibilityDate: '2026-12-07',
    compatibilityFlags: ['nodejs_compat'],
    // Keep workers.dev and preview URLs off so traffic only enters via voicedemo.pickyour.ai
    // behind Cloudflare Access.
    workersDev: false,
    previewUrls: false,
    triggers: [
      triggers.fetch({
        pattern: 'voicedemo.pickyour.ai/api/*',
        zone: 'pickyour.ai',
      }),
    ],
    observability: {
      enabled: true,
      logs: {
        enabled: true,
        headSamplingRate: 1,
      },
      traces: {
        enabled: true,
        headSamplingRate: 0.1,
      },
    },
    env: {
      // Secrets uploaded via `cf deploy --secrets-file ...` or `npx wrangler secret put ...`
      ELEVENLABS_API_KEY: bindings.secret(),
      TYPESAFE_API_KEY: bindings.secret(),
      // Non-secret runtime configuration
      ALLOWED_ORIGIN: bindings.text('https://voicedemo.pickyour.ai'),
      REQUIRE_ACCESS: bindings.text('true'),
      // Set via environment variables (or GitHub Actions production vars) to enable cryptographic
      // RS256 JWKS verification of Cloudflare Access JWTs in addition to edge Access enforcement.
      ACCESS_TEAM_DOMAIN: bindings.text(process.env.ACCESS_TEAM_DOMAIN ?? ''),
      ACCESS_AUD: bindings.text(process.env.ACCESS_AUD ?? ''),
      ELEVENLABS_STT_MODEL: bindings.text('scribe_v3_live'),
      // Global fallback voice ("Elowen", an ElevenLabs Infinity voice; the Default voice River it
      // replaces retires on 2026-12-31). Per-locale voices come from app/voices.json.
      ELEVENLABS_VOICE_ID: bindings.text('dvbL7qkNGZY1IqPGZAjM'),
      // Optional JSON object of locale → voice id over app/voices.json (GitHub `production` var).
      ELEVENLABS_VOICE_MAP: bindings.text(process.env.ELEVENLABS_VOICE_MAP ?? ''),
      ELEVENLABS_TTS_MODEL: bindings.text('eleven_v4'),
      ELEVENLABS_TTS_MODEL_FAST: bindings.text('eleven_v4_turbo'),
      JEV_MODEL: bindings.text('jev-latest'),
    },
  },
});
