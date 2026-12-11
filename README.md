# Pick Your AI: Voice Builder

A local, voice-driven AI build picker. Say what you need and it compares the ways to run it: apps, APIs, hosted models, rented GPUs and local hardware, with speed, memory and running-cost estimates.

**Lead maintainer:** lars | dagon.so (@lmvdz)

## Status

Prototype, local only (not deployed). It was developed in [pick-your-ai-website#365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365) under `demo/voice-builder/` and `docs/design/voice-builder/`, and now lives here with its full commit history: `demo/voice-builder/` became `app/` and `docs/design/voice-builder/` became `docs/`. Older commit messages still mention the website paths.

**Open draft [#2](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/2) (catalog import):** `catalog_import/source.json` points at `demo/voice-builder/catalog.json` and `demo/voice-builder/electricity.json` in the website. After this import those files are `app/catalog.json` and `app/electricity.json` in this repository; its source paths (and pinned commit and hashes) need updating.

## Run it

Needs Node 22 or later and, for speech and interpretation, ElevenLabs and TypeSafe (Jev) keys.

```sh
npm ci
cp .env.example .env   # then fill in ELEVENLABS_API_KEY and TYPESAFE_API_KEY; .env is gitignored
npm start              # http://127.0.0.1:5180 (VOICE_DEMO_PORT to change)
```

Recording is opt-in, as on the hosted demo: the first time you talk or type, the page asks whether it may save the conversation for training (text only, 12 months), and only after Yes are scrubbed turns written to `app/sessions/<session>.jsonl` (gitignored) for evals and timings. **More › Recording and privacy** changes the answer and deletes what was saved; `VOICE_RECORD_WITHOUT_CONSENT=1` is the local-dev override that records without asking ([docs/PRIVACY.md](docs/PRIVACY.md)).

Open the page in Chrome or Edge and allow the microphone, or click and type. **Take the tour** (or `?tour=1`) runs the scripted demo; see [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) and [docs/CONCEPT.md §13](docs/CONCEPT.md#13-local-live-demo).

| Script                      | What it does                                                                                                                                                                                                         |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`                 | Local server on 127.0.0.1 (`npm run voice` is the same). Keys stay server-side.                                                                                                                                      |
| `npm run eval`              | Replays recorded turns through the hearing layer, engine and Jev (**paid**; see Evals below).                                                                                                                        |
| `npm run prices`            | Refreshes the keyless live price snapshots in `app/offers/` (`-- --dry-run` writes nothing).                                                                                                                         |
| `npm run prices:models-dev` | Rebuilds `app/offers/models-dev.json`, the labelled models.dev community data (MIT) the vendor files lack.                                                                                                           |
| `npm run prices:diff`       | Writes `app/offers/models-dev-diff.md`: our prices vs models.dev and AICostBudget; edits no vendor price.                                                                                                            |
| `npm run prices:history`    | Rebuilds `app/offers/price-history.json` from LiteLLM's git history (MIT); see DATA_SOURCES §9.                                                                                                                      |
| `npm run offers:refresh`    | Re-reads the Hugging Face router's speeds and prices into `app/offers/endpoints.json`.                                                                                                                               |
| `npm run catalog:refresh`   | Hub metadata for catalog repos from hub-stats (Apache-2.0), Hub API fallback; changes no catalog value.                                                                                                              |
| `npm run hardware:epoch`    | Fills catalog GPU gaps from Epoch AI hardware data (CC BY 4.0), labelled; never overwrites vendor values.                                                                                                            |
| `npm run timings`           | p50/p90/max per stage of spoken turns from local recordings.                                                                                                                                                         |
| `npm run check`             | Runs every offline check script (`app/*.check.mjs`); fails if any fails. No keys, no network.                                                                                                                        |
| `npm run check:worker`      | Runs offline tests for the Cloudflare Worker API proxy and Access JWT validation (`scripts/worker.check.mjs`).                                                                                                       |
| `npm run build:dist`        | Builds the static GoDaddy web bundle (`dist/`): the page as `npm start` serves it (esbuild bundles, hashed chunks, modulepreload links, `.br`/`.gz` copies) with `.htaccess`, `version.json`, and contract baseline. |
| `npm run lint`              | ESLint, zero warnings.                                                                                                                                                                                               |
| `npm run format:check`      | Prettier.                                                                                                                                                                                                            |
| `npm run contracts:verify`  | Checks `contracts/v1` against `contracts/PROVENANCE.json` (`-- --upstream` also compares with upstream).                                                                                                             |

## Voice

Replies are spoken by ElevenLabs **Eleven v4** (`eleven_v4`), its highest-quality model, in an English voice with the visitor's accent where one exists ([app/voices.json](app/voices.json), logic in [app/voice-locale.mjs](app/voice-locale.mjs), shared by `server.mjs` and the Worker):

- Hosted, the country comes from Cloudflare's geolocation (`request.cf.country`) and helps select the voice for each request. Recording saves country only with consent ([privacy notice](docs/PRIVACY.md)). Locally, `VOICE_DEBUG_COUNTRY` or an `X-Debug-Country` request header stands in for Cloudflare, with the browser's `Accept-Language` as a fallback.
- Countries with their own English accent (US, GB, AU, NZ, IE, IN, ZA, CA, NG, SG, PH) get that voice. Elsewhere an English browser language with a region (`en-GB`) picks its accent, else the fallback voice Elowen. The spoken language is English everywhere. No voice is an ElevenLabs Default voice: those (River, the old default, included) stop working on 2026-12-31.
- Overrides: `ELEVENLABS_VOICE_MAP` (JSON, locale → voice id, `null` removes one; a language-only key such as `de` serves every visitor whose browser prefers that language), `ELEVENLABS_VOICE_ID` (the fallback), `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_TTS_MODEL_FAST` (used when a `/api/tts` request sends `"fast": true`), and `ELEVENLABS_TTS_FORMAT`. `VOICE_DEBUG_TTS=1` logs the selected voice, model, and format locally.
- Cost: Eleven v4 costs 1 credit per character, twice the 0.5 of the previous `eleven_flash_v2_5` and of `eleven_v4_turbo`. ElevenLabs publishes no latency for v4 (Flash v2.5 and v4 Turbo: about 100 ms). For the fastest replies set `ELEVENLABS_TTS_MODEL=eleven_v4_turbo`. Details and sources: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#voice-locale-and-models).

## Layout

| Path                | Contents                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/`              | The prototype: static front end (`index.html`, `app.js`, engine, views, CSS), domain data (`catalog.json`, `schema.json`, `phrasebook.json`, `knowledge.json`, `offers/*.json`, …), the local server `server.mjs`, `eval.mjs`, `timings.mjs` and the `*.check.mjs` scripts.                                                                                                                                                            |
| `docs/`             | Design documents: [CONCEPT](docs/CONCEPT.md), [INTERACTION_MODEL](docs/INTERACTION_MODEL.md), [SYSTEM_ARCHITECTURE](docs/SYSTEM_ARCHITECTURE.md), [PICKER_ARCHITECTURE](docs/PICKER_ARCHITECTURE.md), [DATA_SOURCES](docs/DATA_SOURCES.md), [LOAD_MODEL](docs/LOAD_MODEL.md), [AUDIENCES](docs/AUDIENCES.md), [DEMO_SCRIPT](docs/DEMO_SCRIPT.md), [CONTRACT_PROPOSAL_DRAFT](docs/CONTRACT_PROPOSAL_DRAFT.md), storyboard and diagrams. |
| `docs/calibration/` | Estimator calibration scripts (`calib.mjs`, `fit.mjs`); they read a research benchmark store from `BENCHMARKS_DIR`. See [docs/calibration/README.md](docs/calibration/README.md).                                                                                                                                                                                                                                                      |
| `contracts/v1/`     | The research data contract, vendored byte-identical from [pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research) at the SHA in `contracts/PROVENANCE.json`. The engine rules come from `contracts/v1/baseline/core-ruleset.json`. Never edit it; re-vendor with `npm run contracts:update -- --ref <sha>`.                                                                                                      |
| `scripts/`          | `check.mjs` (runs the checks) and `contracts.mjs` (vendor and verify the contract).                                                                                                                                                                                                                                                                                                                                                    |

## Checks

CI (`.github/workflows/ci.yml`) runs `npm ci`, `lint`, `format:check`, `contracts:verify -- --upstream` and `check` on every pull request and on pushes to `main`. It uses no secrets and calls no paid API. Run the same before opening a PR; see [AGENTS.md](AGENTS.md) for the rules (no fabricated facts, unknown is not pass, WCAG 2.2 AA, no secrets, recordings stay private).

## Evals and recordings

With the visitor's consent (asked the first time they talk or type; see [docs/PRIVACY.md](docs/PRIVACY.md)), every turn, clicked or spoken, is recorded as scrubbed text to `app/sessions/<id>.jsonl`; `VOICE_RECORD_WITHOUT_CONSENT=1` in `.env` records without asking, for development on your own speech. Learned dictionary corrections go to `app/dictionary.local.json`. Both are gitignored and never served: they hold real people's speech. `npm run eval` writes its report next to the recordings, in `app/sessions/`. The hosted demo stores consenting conversations in Cloudflare D1 for 12 months.

`npm run eval` calls the paid Jev API for every turn it replays. Keep labelled recordings in a **private** evals directory outside this public repository and point the eval at it with `npm run eval -- --evals <dir>` or `VOICE_EVALS_DIR` (it reads `<dir>/sessions/*.jsonl`).

## Catalog import

[`catalog_import/`](catalog_import/) converts the prototype's `catalog.json` and `electricity.json`
(pinned to PR #365 commit `c920729b`) into contract v1 records, with a proposed next-version sidecar for
everything v1 cannot hold yet. See [catalog_import/README.md](catalog_import/README.md) and
[catalog_import/MAPPING.md](catalog_import/MAPPING.md).

## Related

- History: [pick-your-ai-website#365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365), where the prototype was developed.
- Catalog data from this prototype is being brought into the shared contract in [internal-discussion#44](https://github.com/Pick-Your-AI/internal-discussion/issues/44) and draft [#2](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/2) here.
- Shared data contracts: [pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research) (`contracts/v1`).
- The website: [pick-your-ai-website](https://github.com/Pick-Your-AI/pick-your-ai-website).
- Production deployment (`voicedemo.pickyour.ai`, GoDaddy + Cloudflare Worker + Access): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
