import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  // The pickyour.ai zone's account. cf prefers a CLOUDFLARE_ACCOUNT_ID environment variable over
  // this, so the deploy workflow does not pass one.
  accountId: '2d219e249eddeb8773b78112fcc96eab',
  worker: {
    name: 'pickyour-voicedemo-api',
    entrypoint: './src/index.js',
    compatibilityDate: '2026-12-07',
    compatibilityFlags: ['nodejs_compat'],
    // Keep workers.dev and preview URLs off so traffic only enters via voicedemo.pickyour.ai,
    // where the Worker's same-origin check (and Cloudflare Access, when turned on) applies.
    workersDev: false,
    previewUrls: false,
    triggers: [
      triggers.fetch({
        pattern: 'voicedemo.pickyour.ai/api/*',
        zone: 'pickyour.ai',
      }),
      // The 12-month retention of recorded conversations (docs/PRIVACY.md): every day at 03:17
      // UTC, scheduled() in src/index.js deletes text older than 365 days.
      triggers.scheduled({ schedule: '17 3 * * *' }),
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
      // Opt-in conversation recording for training (docs/PRIVACY.md): text only, in the EU
      // jurisdiction. Created once with `cf d1 create --name voicedemo-training --jurisdiction eu`,
      // schema in migrations/ (`cf d1 migrations apply <id>`). The id makes `cf deploy` bind it
      // without provisioning, so the deploy token needs no D1 permission.
      TRAINING_DB: bindings.d1({
        name: 'voicedemo-training',
        id: 'd3c38117-6a0e-438f-bdd2-f964c4a72c44',
      }),
      // Secrets uploaded via `cf deploy --secrets-file ...` or `npx wrangler secret put ...`
      ELEVENLABS_API_KEY: bindings.secret(),
      TYPESAFE_API_KEY: bindings.secret(),
      // Non-secret runtime configuration
      ALLOWED_ORIGIN: bindings.text('https://voicedemo.pickyour.ai'),
      // The demo is public: 'false' serves every /api/* route without a Cloudflare Access login.
      // The deploy workflow sets it from the REQUIRE_ACCESS Actions variable; 'true' needs
      // ACCESS_TEAM_DOMAIN and ACCESS_AUD below and an Access application on the hostname.
      REQUIRE_ACCESS: bindings.text(process.env.REQUIRE_ACCESS || 'false'),
      // Set via environment variables (or GitHub Actions production vars) to enable cryptographic
      // RS256 JWKS verification of Cloudflare Access JWTs in addition to edge Access enforcement.
      ACCESS_TEAM_DOMAIN: bindings.text(process.env.ACCESS_TEAM_DOMAIN ?? ''),
      ACCESS_AUD: bindings.text(process.env.ACCESS_AUD ?? ''),
      ELEVENLABS_STT_MODEL: bindings.text('scribe_v2_realtime'),
      ELEVENLABS_VOICE_ID: bindings.text('SAz9YHcvj6GT2YYXdXww'),
      ELEVENLABS_TTS_MODEL: bindings.text('eleven_flash_v2_5'),
      JEV_MODEL: bindings.text('jev-latest'),
    },
  },
});
