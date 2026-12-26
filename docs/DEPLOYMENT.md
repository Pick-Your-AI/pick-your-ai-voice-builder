# Deploying `voicedemo.pickyour.ai`

**Branded copies:** [PDF, Word and web page](https://github.com/Pick-Your-AI/Knowledge-Base/tree/main/documents/operations/voice-builder-deployment)

Production deployment runbook for the Pick Your AI Voice Builder at **`https://voicedemo.pickyour.ai`**.

## Architecture

```
Browser (https://voicedemo.pickyour.ai)
  │
  ▼
Cloudflare Edge (zone: pickyour.ai · SSL: Full (strict))
  ├─ No login: the demo is public (Cloudflare Access optional, off)
  │
  ├── /*  ──────────────────► GoDaddy cPanel Origin (107.180.118.46)
  │                           ~/public_html/voicedemo.pickyour.ai/
  │                           (bundled app.js/app.css + hashed chunks, .br/.gz copies,
  │                            JSON data, contracts/v1/baseline, .htaccess)
  │
  └── /api/*  ──────────────► Cloudflare Worker (pickyour-voicedemo-api)
                              worker/src/index.js + access.js + training.js
                              ├─ Same-origin check (+ Access RS256 JWT if REQUIRE_ACCESS)
                              ├─ GET  /api/config, /api/dictionary, /api/health
                              ├─ POST /api/stt-token → ElevenLabs single-use realtime token
                              ├─ POST /api/decide    → TypeSafe Jev (/v1/systemone, gzip)
                              ├─ POST /api/tts       → ElevenLabs streamed audio/mpeg (voice by visitor country)
                              ├─ POST /api/consent, /api/trace, DELETE /api/session/:id
                              │    → D1 voicedemo-training (opt-in, text only, docs/PRIVACY.md)
                              ├─ cron 17 3 * * * → delete recorded text older than 365 days
                              └─ POST /api/dictionary → 405 (disabled publicly)
```

### Why this split?

- GoDaddy shared cPanel hosting (`ofufzq652wn5` @ `107.180.118.46`) has Apache + PHP + Python, **no Node.js**, so `app/server.mjs` stays local-only.
- Hosting static files on GoDaddy reuses the same hardened SSH/rsync release & rollback model as `pickyour.ai`, while mounting the Cloudflare Worker solely on `voicedemo.pickyour.ai/api/*` keeps `ELEVENLABS_API_KEY` and `TYPESAFE_API_KEY` in Cloudflare Worker secrets with streaming MP3 support. Conversations are stored only with the visitor's consent, as scrubbed text in D1 ([PRIVACY.md](PRIVACY.md)); never audio.
- `workersDev: false` and `previewUrls: false` in `worker/cloudflare.config.ts` keep the API Worker off every hostname but `voicedemo.pickyour.ai/api/*`, where its same-origin check runs.

### Public access

The demo is public by the owner's decision (2026-12-08): no Cloudflare Access login and no rate limits, accepting the ElevenLabs and TypeSafe Jev cost of anonymous use. `REQUIRE_ACCESS` is `false`; see [step 3](#3-cloudflare-access-optional-off) to turn a login back on.

| Endpoint                         | What an anonymous caller can do                                                                                 |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`, `/api/config` | Read `{ ok, mode }` and capability flags and model names; no keys                                               |
| `GET /api/dictionary`            | Read the seed dictionary shipped in the bundle (`app/dictionary.json`)                                          |
| `POST /api/stt-token`            | Get one single-use ElevenLabs realtime STT token per call (costs ElevenLabs usage); the key stays in the Worker |
| `POST /api/decide`               | Send up to 1 MB of `{ state, questions }` to Jev on the demo's key (costs TypeSafe usage)                       |
| `POST /api/tts`                  | Get up to 1000 characters spoken per call (costs ElevenLabs characters)                                         |
| `POST /api/consent`              | Record a yes or no for a random session ID (2 KB cap); stores the country code and device class, never the IP   |
| `POST /api/trace`                | Store one scrubbed turn (256 KB cap) for a session ID that said yes; anything else gets `403`                   |
| `DELETE /api/session/:id`        | Delete everything stored under that session ID (the ID is the capability: 122 random bits)                      |
| `POST /api/dictionary`           | Nothing: `405`                                                                                                  |

Every `POST` or `DELETE` from a browser page on another origin (including `Origin: null`) gets `403` before any upstream call, and no response carries CORS headers, so other sites cannot call or read the API from a visitor's browser. The recording routes also refuse requests without an `Origin` header or with `Sec-Fetch-Site` other than `same-origin`. Scripts outside a browser can still call the proxy routes directly; that is the accepted cost.

---

## One-time setup

### 1. GoDaddy cPanel (origin docroot + AutoSSL)

In GoDaddy cPanel (`ofufzq652wn5` @ `107.180.118.46`):

1. **Domains → Create A New Domain**: add `voicedemo.pickyour.ai` with document root `/home/ofufzq652wn5/public_html/voicedemo.pickyour.ai` (uncheck "Share document root").
2. Ensure permissions on `/home/ofufzq652wn5/public_html/voicedemo.pickyour.ai` are `755` (`drwxr-xr-x`).
3. Once DNS record step #2 below is live, run **SSL/TLS Status → Run AutoSSL** so Let's Encrypt issues a valid origin certificate for `voicedemo.pickyour.ai` (required because Cloudflare zone SSL mode is **Full (strict)**).
   - `deploy/.htaccess` preserves `/.well-known/` and `cgi-bin/`, and `scripts/deploy/remote-release.sh` never modifies or deletes them.

### 2. Cloudflare DNS (`pickyour.ai` zone)

Create a single proxied A record in the Cloudflare account that holds the `pickyour.ai` zone (account ID `2d219e249eddeb8773b78112fcc96eab`, also `accountId` in `worker/cloudflare.config.ts`):

| Name        | Type | Content          | Proxy                  |
| ----------- | ---- | ---------------- | ---------------------- |
| `voicedemo` | `A`  | `107.180.118.46` | Proxied (orange cloud) |

With `cf` CLI (authenticated via `cf auth login` or `CLOUDFLARE_API_TOKEN`):

```sh
cf dns records create -z pickyour.ai \
  --body '{"type":"A","name":"voicedemo","content":"107.180.118.46","proxied":true}'
```

Cloudflare Universal SSL already covers `*.pickyour.ai` and `pickyour.ai`. Leave zone SSL mode on **Full (strict)**.

### 3. Cloudflare Access (optional, off)

The demo runs without Access. To require a login again, protect `voicedemo.pickyour.ai` in Cloudflare Zero Trust (**Access → Applications**) and turn the Worker's JWT check on:

1. Ensure the **One-time PIN** login method is enabled under **Settings → Authentication**.
2. Create a **Reusable Policy** under **Access → Policies** (do not use legacy app-scoped inline policies):
   - Name: `Voice Demo — Email OTP`
   - Action: `Allow`
   - Include rule: approved email addresses or domain (e.g., `@pickyour.ai` and invited testers)
3. _(Recommended for automated CI verification)_ Create a **Service Token** under **Access → Service Auth → Service Tokens** and a second **Reusable Policy**:
   - Name: `Voice Demo — Deploy Verify Service Auth`
   - Action: `Service Auth`
   - Include rule: that Service Token
4. Create a **Self-hosted** Access Application:
   - Application domain: `voicedemo.pickyour.ai` (all paths)
   - Session duration: `24 hours`
   - Policies: attach both reusable policies above
5. Copy the Application Audience (**AUD**) tag and your Access Team Domain (`https://<team>.cloudflareaccess.com`) — set them as GitHub Actions variables `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN`, and set the variable `REQUIRE_ACCESS` to `true`, so `worker/src/access.js` verifies the `Cf-Access-Jwt-Assertion` RS256 signature. The deploy refuses `REQUIRE_ACCESS=true` without the other two.

### 4. GitHub Actions secrets and variables

#### API Worker: three repository secrets

The Worker deploy needs only these, in **Settings → Secrets and variables → Actions → Repository secrets** (a repository Maintainer can set them; a `production` environment secret of the same name would take precedence, and there is none):

| Name                   | Purpose                                                                          |
| ---------------------- | -------------------------------------------------------------------------------- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token for `cf deploy` (below). Unset: the deploy skips the Worker |
| `ELEVENLABS_API_KEY`   | ElevenLabs API key, uploaded as a Worker secret on every deploy                  |
| `TYPESAFE_API_KEY`     | TypeSafe Jev API key, uploaded as a Worker secret on every deploy                |

Create the token in the Cloudflare dashboard (**My Profile → API Tokens → Create Token**) from the **Edit Cloudflare Workers** template:

- **Account Resources:** Include → the `pickyour.ai` account (`2d219e249eddeb8773b78112fcc96eab`).
- **Zone Resources:** Include → Specific zone → `pickyour.ai`.
- **Permissions:** `cf deploy` uses **Account › Workers Scripts › Edit** (uploads the version with its secrets, observability settings, the D1 binding and the cron trigger, then deploys it) and **Zone › Workers Routes › Edit** (the `voicedemo.pickyour.ai/api/*` route). Keep the template's Account Settings › Read, User Details › Read and Memberships › Read; Workers KV Storage, Workers R2 Storage and Workers Tail are not used by this Worker and can be removed. **No D1 permission is needed:** the `TRAINING_DB` binding carries the database id, so `cf deploy` binds it without looking it up or provisioning it (see [step 5](#5-training-database-d1)).

No account variable is needed: the account is `accountId` in `worker/cloudflare.config.ts`, and the workflow does not pass `CLOUDFLARE_ACCOUNT_ID` (cf would prefer it), so the stale `production` value `a3abcd…` is ignored.

#### `production` environment secrets

In `Pick-Your-AI/pick-your-ai-voice-builder` → **Settings → Environments → `production`** (deployment branch policy: `main` only):

| Name                      | Purpose                                                                         |
| ------------------------- | ------------------------------------------------------------------------------- |
| `GODADDY_SSH_PRIVATE_KEY` | Same GoDaddy deploy SSH key used by `pick-your-ai-website`                      |
| `GODADDY_SSH_KNOWN_HOSTS` | Same pinned `known_hosts` lines for `107.180.118.46`                            |
| `CF_ACCESS_CLIENT_ID`     | _(Optional, only with Access)_ Service Token Client ID for `verify-live.sh`     |
| `CF_ACCESS_CLIENT_SECRET` | _(Optional, only with Access)_ Service Token Client Secret for `verify-live.sh` |

#### Variables (`production` environment, or repository for the Access ones)

| Name                    | Value                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `PRODUCTION_URL`        | `https://voicedemo.pickyour.ai`                                                               |
| `GODADDY_HOST`          | `107.180.118.46`                                                                              |
| `GODADDY_PORT`          | `22`                                                                                          |
| `GODADDY_USERNAME`      | `ofufzq652wn5`                                                                                |
| `CLOUDFLARE_ACCOUNT_ID` | _(Unused, stale `a3abcd…`)_ The deploy takes `accountId` from `worker/cloudflare.config.ts`   |
| `REQUIRE_ACCESS`        | _(Optional, default `false`)_ `true` turns the Worker's Access JWT check on                   |
| `ACCESS_TEAM_DOMAIN`    | _(Only with `REQUIRE_ACCESS=true`)_ `https://<team>.cloudflareaccess.com`                     |
| `ACCESS_AUD`            | _(Only with `REQUIRE_ACCESS=true`)_ `<Access Application AUD tag>`                            |
| `DEPLOY_DISPATCHERS`    | _(Repository variable)_ Comma-separated GitHub logins allowed to run manual deploys/rollbacks |
| `ELEVENLABS_VOICE_MAP`  | _(Optional)_ JSON object of locale → voice id over `app/voices.json` (see below)              |

### 5. Training database (D1)

Opt-in recording ([PRIVACY.md](PRIVACY.md)) stores text in the D1 database **`voicedemo-training`** (id `d3c38117-6a0e-438f-bdd2-f964c4a72c44`, EU jurisdiction), bound as `TRAINING_DB` in `worker/cloudflare.config.ts`. It was created once, and migrations are applied by hand with a token that has **Account › D1 › Edit** on the account (the deploy token does not need it):

```sh
cd worker
export CLOUDFLARE_ACCOUNT_ID=2d219e249eddeb8773b78112fcc96eab
# once (done 2026-12-09): prints the id that goes into cloudflare.config.ts
npx cf d1 create --name voicedemo-training --jurisdiction eu
# every new file in worker/migrations/, before the merge that needs it
npx cf d1 migrations list d3c38117-6a0e-438f-bdd2-f964c4a72c44
npx cf d1 migrations apply d3c38117-6a0e-438f-bdd2-f964c4a72c44
```

`cf deploy` never runs migrations. The daily cron trigger (`17 3 * * *` UTC) deletes sessions and their turns 365 days after first consent. The Worker refuses new turns once consent expires. Purge runs appear in Workers Logs as `training_purge` with counts only.

---

## Deploying & Rolling Back

- **Automatic deploy:** Every merge to `main` runs `CI` (lint, format, contracts, every offline app check, Worker unit tests, deploy script checks, the recording consent browser check, static `dist/` build, and Worker `cf deploy --dry-run`), then deploys GoDaddy static files and the Cloudflare Worker.
- **GoDaddy SSH reuse & shared host lock:** `scripts/deploy/setup-ssh.sh` configures OpenSSH multiplexing (`ControlMaster auto`, `ControlPath ~/.ssh/pyai-voicedemo-%C`, `ControlPersist 600`) so the entire static deploy or rollback job reuses one SSH connection and closes it via `ssh -O exit pyai-voicedemo` during teardown (and skips the `Summary` SSH status probe when a job fails or skips activation). On the host, `scripts/deploy/remote-release.sh` acquires the shared cPanel deploy lock (`~/.deploy.lock`) before `~/voicedemo-releases/.lock` on release operations, while keeping `status` lock-free.
- **Order:** Jobs start when a runner is free, not in commit order. Static deploys check that their commit is still the newest on `main` (`scripts/deploy/newest-commit.sh`) before uploading and again after staging, right before finalizing and activating; Worker deploys check right before running `cf deploy`. If `main` has moved, the job skips without touching the live site, discards any staged upload without finalizing or pruning retained releases (so skipped runs stay out of the 5-release retention count and cannot delete a queued rollback target), and notes in the run summary that it skipped because `main` moved. Check the newer run for its deployment status: if the newer run fails CI, production stays on the previously deployed version. If GitHub can't be read in three tries, the job fails and the live site stays as it is. Waiting jobs queue up (`queue: max`, up to 100) and don't cancel each other, so a rollback also waits for the deploys ahead of it. Re-running an older run doesn't bring it back, unless that run is from before this check: use one of the rollbacks below, which skip it.
- **Manual static rollback:** Run **Actions → Deploy production → Run workflow** with `rollback_to=<full 40-char sha>` of a retained release on GoDaddy (the last 5 releases plus current/previous are retained in `~/voicedemo-releases/`).
- **Worker rollback:** Use `cf workers deployments list` / `cf workers versions` (or Cloudflare Dashboard → Workers → `pickyour-voicedemo-api` → Deployments → Rollback).

## Voice locale and models

`POST /api/tts` picks the voice and model in [`app/voice-locale.mjs`](../app/voice-locale.mjs), the same module in the Worker and in `app/server.mjs`.

### Which voice

1. **Country.** The Worker reads the visitor's country from `request.cf.country`, Cloudflare's own IP geolocation (the `CF-IPCountry` header as a fallback). TTS uses it to choose the voice for one request and sends ElevenLabs the selected voice ID. The recording system saves country only with consent, as described in [the privacy notice](PRIVACY.md). `XX` (unknown) and `T1` (Tor) count as no country. The local server accepts `VOICE_DEBUG_COUNTRY` or an `X-Debug-Country` request header as a substitute.
2. **Locale.** The candidates, best first: `en-<country>`, then each `Accept-Language` language as spoken in that country, in its own region, and on its own. The first one in the voice map wins; none → the fallback voice.
3. **Voice.** [`app/voices.json`](../app/voices.json) holds one English voice per accent. The app's text is English, so every visitor hears English; a German visitor hears the fallback (Elowen) unless their browser prefers `en-GB` (Helen) or another mapped accent.

Voice map, all ids from the live API on 2026-12-08 (`GET /v1/shared-voices?owner_id=<ElevenLabs>&language=en` for Infinity voices, `GET /v1/voices` for the account, `GET /v1/shared-voices?language=en&accent=…` for the community Voice Library). Every voice is verified for `eleven_v4` in its locale.

| Locale   | Voice                                 | Voice id               | Accent        | Source                                 | Notice   |
| -------- | ------------------------------------- | ---------------------- | ------------- | -------------------------------------- | -------- |
| fallback | Elowen - Upbeat Modern Narrator       | `dvbL7qkNGZY1IqPGZAjM` | american      | Infinity (ElevenLabs' River successor) | Infinity |
| `en-US`  | Elowen - Upbeat Modern Narrator       | `dvbL7qkNGZY1IqPGZAjM` | american      | Infinity                               | Infinity |
| `en-GB`  | Helen - Warm, Balanced and Articulate | `ImnfuV8oxhB7ya99oJfc` | british       | Infinity                               | Infinity |
| `en-AU`  | Brenna                                | `L4bD71zGAYHMT7a6MLwc` | australian    | Infinity                               | Infinity |
| `en-CA`  | Robert - Conversational and Helpful   | `A41HRDgOrF1mgUtjuSGM` | canadian      | Infinity                               | Infinity |
| `en-IN`  | Kavya - Clear and Articulate          | `O0HDGZKCNpSHnOXD6aq6` | indian        | Infinity                               | Infinity |
| `en-ZA`  | Sim - Warm South African English      | `Sy7d8PNbkbjIJxf1li2K` | south african | account (Voice Library copy)           | 365 days |
| `en-IE`  | Jessica Gallagher - Clear and Neutral | `DbwWo4rVEd5NrejHYUnm` | irish         | community Voice Library                | 730 days |
| `en-NZ`  | Jessie - Friendly Educator            | `7ceZgj78jCCeAW93ItNk` | new zealand   | community Voice Library                | 730 days |
| `en-NG`  | Dayo - Clear, Direct and Natural      | `zwbf3iHXH6YGoTCPStfx` | nigerian      | community Voice Library                | 730 days |
| `en-SG`  | Mun - Friendly, Clear, and Polished   | `owsLoyJNU4K7ctU6NF7F` | singaporean   | community Voice Library                | 730 days |
| `en-PH`  | Rachel - Inviting, Warm, and Friendly | `6AUOG2nbfr0yFEeI0784` | filipino      | community Voice Library                | 730 days |

- **No Default voices.** ElevenLabs retires every Default (premade) voice, River included, on 2026-12-31 ([help centre](https://elevenlabs.io/docs/help-center/product/voices/my-voices/what-are-default-voices)); `app/voice-locale.check.mjs` refuses them in `voices.json`. A local `.env` must not set `ELEVENLABS_VOICE_ID` to River either.
- **Order of preference.** ElevenLabs Infinity voices first: made by ElevenLabs from licensed recordings, with no expiry (the API reports a 4015-day notice period). There are none for ZA, IE, NZ, NG, SG or PH. For those, the account's own voice (Sim), else a community Voice Library voice with no custom rate (no credit multiplier), free users allowed, no live moderation, the longest notice period (730 days) and high usage. If a community voice's owner stops sharing it, users who used it keep it for the notice period (`noticeDays` in `voices.json`).
- Voice Library voices, Infinity ones included, work by id without adding them to My Voices (checked with a community voice), but not on the free tier ([docs](https://elevenlabs.io/docs/eleven-creative/voices/voice-library)).
- The first request with a Voice Library voice not used before took 5.7 s to the first byte (one sample), against 0.85 s for an account voice.
- No voice in the Voice Library's top 100 conversational voices for de, fr, es, it, pt, nl or ja is verified for English as well, so non-English countries get the fallback.

**Override** without a code change with the `production` variable `ELEVENLABS_VOICE_MAP` (bound at deploy by `worker/cloudflare.config.ts`; locally in `.env`): a JSON object of locale → voice id or `{ "voiceId", "name" }`. `null` removes a locale so it falls back; a language-only key (`de`) serves every visitor whose browser prefers that language. A malformed value fails the request (Worker) or the start (`server.mjs`). `ELEVENLABS_VOICE_ID` replaces the fallback voice.

```json
{ "en-GB": "fnYMz3F5gMEDGMWcH1ex", "en-PH": null }
```

### Which model

`ELEVENLABS_TTS_MODEL` defaults to **`eleven_v4`**, the model ElevenLabs lists as its highest quality ([models](https://elevenlabs.io/docs/overview/models), [Eleven v4](https://elevenlabs.io/docs/overview/capabilities/text-to-speech/eleven-v4); available since 2026-09-28). `ELEVENLABS_TTS_MODEL_FAST` (default `eleven_v4_turbo`) is used when a `/api/tts` request sends `"fast": true`; the page does not send it yet.

| Model                     | Credits per character | Median latency (ElevenLabs)           | First byte here (one call)                |
| ------------------------- | --------------------- | ------------------------------------- | ----------------------------------------- |
| `eleven_v4` (default)     | 1.0                   | not published: "designed for quality" | 0.85 s (River), 5.7 s (first library use) |
| `eleven_v4_turbo` (fast)  | 0.5                   | ~100 ms                               | 0.29 s (Alice)                            |
| `eleven_flash_v2_5` (was) | 0.5                   | ~100 ms                               | not measured                              |
| `eleven_multilingual_v2`  | 1.0                   | not published                         | not measured                              |

Credits from `GET /v1/models` (`model_rates.character_cost_multiplier`, 2026-12-08), confirmed by the `character-cost` response header (24 for a 24-character line on v4, 12 on v4 Turbo); latency from [How latency is measured](https://elevenlabs.io/docs/eleven-api/concepts/latency-methodology). The first-byte times are one request each from a workstation, network included: indicative only. So the default doubles the text to speech cost of the old `eleven_flash_v2_5` and starts speaking later; `ELEVENLABS_TTS_MODEL=eleven_v4_turbo` keeps the old cost and latency with the v4 voice quality family.

The timings were taken with River and Alice, Default voices since replaced (see above).

Both v4 models return `audio/mpeg` from `POST /v1/text-to-speech/{voice}/stream?output_format=mp3_44100_64`, the endpoint and format the page streams, so nothing else changed. Eleven v4 has no SSML, style or speed settings; the app sends none.

Speech to text: `ELEVENLABS_STT_MODEL` now defaults to **`scribe_v3_live`**, which ElevenLabs calls its most accurate realtime model (44% lower semantic WER than Scribe v2 Realtime on FLEURS; [models](https://elevenlabs.io/docs/overview/models#scribe-v3-live)). It uses the same WebSocket and the same single-use token; the parameters the page sends (`commit_strategy=vad`, `language_code`, `keyterms`, `filter_background_audio`) are in its kept feature set.

## Local Checks

```sh
npm run lint
npm run format:check
npm run contracts:verify
npm run check
npm run check:worker
npm run check:deploy
npm i --no-save playwright-core && npm run check:recording-browser
npm run build:dist
cd worker && npm run deploy:dry-run
```
