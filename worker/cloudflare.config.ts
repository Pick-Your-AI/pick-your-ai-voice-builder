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
      ELEVENLABS_STT_MODEL: bindings.text('scribe_v2_realtime'),
      ELEVENLABS_VOICE_ID: bindings.text('SAz9YHcvj6GT2YYXdXww'),
      ELEVENLABS_TTS_MODEL: bindings.text('eleven_flash_v2_5'),
      // 192 kbps needs the ElevenLabs Creator plan or above (the production account has it).
      ELEVENLABS_TTS_FORMAT: bindings.text('mp3_44100_192'),
      JEV_MODEL: bindings.text('jev-latest'),
    },
  },
});
