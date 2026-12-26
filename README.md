<!-- showcase:banner:start -->
<p align="center">
  <img src="docs/images/banner.png" alt="pick-your-ai-voice-builder by Pick Your AI" width="100%">
</p>
<!-- showcase:banner:end -->

<!-- showcase:nav:start -->

**Pick Your AI** · [All repositories](https://github.com/Pick-Your-AI) · [Docs](docs/) · [Contributing](https://github.com/Pick-Your-AI/.github/blob/main/CONTRIBUTING.md) · [Security](https://github.com/Pick-Your-AI/.github/blob/main/SECURITY.md)
<!-- showcase:nav:end -->

<div align="center">

# Pick Your AI: Voice Builder

<!-- showcase:badges:start -->

![Node 22+](https://img.shields.io/badge/node-22%2B-115E59?logo=nodedotjs&logoColor=white)
![Type Workspace](https://img.shields.io/badge/type-Workspace-0F766E)
![License MIT](https://img.shields.io/badge/license-MIT-115E59)
[![CI](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/actions/workflows/ci.yml)
<!-- showcase:badges:end -->

<!-- prettier-ignore-start -->
<!-- showcase:tagline:start -->
<!-- showcase:tagline:generated sha256=ac845c1915613234899259f987330f1010e79b88d7f84c6015923ef6a829ee33 -->
**Build and compare AI stacks by voice or click across apps, APIs, hosted models, and hardware for Pick Your AI.**
<!-- showcase:tagline:end -->
<!-- prettier-ignore-end -->

</div>

---

## About

A voice- and click-driven AI build picker for Pick Your AI. Say or click what you need and it compares the ways to run it — apps, APIs, hosted models, rented GPUs, and local hardware — with estimated speed, memory, and running costs evaluated from vendored Pick Your AI v1 compatibility rules (`contracts/v1/baseline/core-ruleset.json`) and sourced catalog/offer snapshots. Every compatibility verdict uses tri-state logic (`pass`, `fail`, `unknown`, `skipped`); missing or uncalibrated evidence stays `unknown` and is never treated as compatible.

**Lead maintainer:** `@lmvdz`

> [!NOTE]
> **Prototype status:** `app/` runs locally via Node (`http://127.0.0.1:5180`) with ElevenLabs and TypeSafe Jev API keys. `voicedemo.pickyour.ai` hosts the static GoDaddy click/tour bundle while the Cloudflare Worker API proxy (`worker/src/index.js`) and optional Cloudflare Access rollout remain planned/tracked in [#5](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/issues/5) (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [ROADMAP.md](ROADMAP.md)). This repository was split from [pick-your-ai-website#365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365) with full commit history (`demo/voice-builder/` became `app/` and `docs/design/voice-builder/` became `docs/`).

## Install

Requires Node 22 or later (`.nvmrc`: `22`) and, for live speech and interpretation, ElevenLabs and TypeSafe (Jev) API keys.

```sh
git clone https://github.com/Pick-Your-AI/pick-your-ai-voice-builder.git
cd pick-your-ai-voice-builder
npm ci
cp .env.example .env   # fill in ELEVENLABS_API_KEY and TYPESAFE_API_KEY; .env is gitignored
```

## Quick Start

Start the local voice server (`VOICE_DEMO_PORT` overrides the default port):

```sh
npm start              # http://127.0.0.1:5180
```

Open the page in Chrome or Edge and allow the microphone, or click and type without keys. **Take the tour** (or `?tour=1`) runs the scripted walkthrough; see [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) and [docs/CONCEPT.md §13](docs/CONCEPT.md#13-local-live-demo).

Run the offline verification suite (no API keys, no network calls):

```sh
npm run lint
npm run format:check
npm run contracts:verify
npm run check
npm run check:worker
npm run build:dist
```

## Usage

### Architecture Diagrams

The three brand-styled diagrams in `docs/` are generated from editable sources in `docs/diagrams/` via `python3 scripts/diagrams.py`:

- [System Architecture Diagram](docs/system-architecture.svg) — browser, local server, local disk, external services, and offline data sources ([docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md))
- [Turn Pipeline Diagram](docs/turn-pipeline.svg) — single spoken turn (`speak -> hear -> clean -> ask -> interpret -> resolve -> apply -> answer`)
- [Session Storyboard](docs/storyboard.svg) — four-frame spoken session walkthrough ([docs/storyboard.html](docs/storyboard.html))

### Scripts

| Script                        | What it does                                                                                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start` / `npm run voice` | Starts `app/server.mjs` at `http://127.0.0.1:5180`                                                                                                                          |
| `npm run eval`                | Replays recorded turns through the hearing layer, engine, and Jev (**paid**; see Evals and recordings below)                                                                |
| `npm run prices`              | Refreshes the keyless live price snapshots in `app/offers/` (`-- --dry-run` writes nothing)                                                                                 |
| `npm run prices:models-dev`   | Rebuilds `app/offers/models-dev.json`, the labelled models.dev community data (MIT) the vendor files lack                                                                   |
| `npm run prices:diff`         | Writes `app/offers/models-dev-diff.md`: local prices vs models.dev and AICostBudget; edits no vendor price                                                                  |
| `npm run prices:history`      | Rebuilds `app/offers/price-history.json` from LiteLLM's git history (MIT); see [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md)                                                 |
| `npm run offers:refresh`      | Re-reads the Hugging Face router's speeds and prices into `app/offers/endpoints.json`                                                                                       |
| `npm run catalog:refresh`     | Hub metadata for catalog repos from hub-stats (Apache-2.0), Hub API fallback; changes no catalog value                                                                      |
| `npm run hardware:epoch`      | Fills catalog GPU gaps from Epoch AI hardware data (CC BY 4.0), labelled; never overwrites vendor values                                                                    |
| `npm run timings`             | p50/p90/max per stage of spoken turns from local recordings                                                                                                                 |
| `npm run check`               | Runs every offline check script (`app/*.check.mjs`, including `app/injection.check.mjs` and `app/llms.check.mjs`); no keys, no network                                      |
| `npm run check:worker`        | Runs offline tests for the Cloudflare Worker API proxy and Access JWT validation (`scripts/worker.check.mjs`)                                                               |
| `npm run build:dist`          | Builds the static GoDaddy web bundle (`dist/`): esbuild bundles, hashed chunks, modulepreload links, `.br`/`.gz` copies, `.htaccess`, `version.json`, and contract baseline |
| `npm run lint`                | ESLint, zero warnings                                                                                                                                                       |
| `npm run format:check`        | Prettier check (`npm run format` writes)                                                                                                                                    |
| `npm run contracts:verify`    | Checks `contracts/v1` against `contracts/PROVENANCE.json` (`-- --upstream` also compares with upstream)                                                                     |

### Voice and Locale Selection

Replies are spoken by ElevenLabs **Eleven v4** (`eleven_v4`), its highest-quality model, in an English voice matching the visitor's accent where available ([app/voices.json](app/voices.json), [app/voice-locale.mjs](app/voice-locale.mjs), shared by `server.mjs` and the Worker).

- Hosted, the country comes from Cloudflare geolocation (`request.cf.country`) and selects the voice for each request; recording saves country only with consent ([docs/PRIVACY.md](docs/PRIVACY.md)). Locally, `VOICE_DEBUG_COUNTRY` or `X-Debug-Country` (2-letter ISO code) exercises the same selection.
- Countries with a dedicated English accent (`US`, `GB`, `AU`, `NZ`, `IE`, `IN`, `ZA`, `CA`, `NG`, `SG`, `PH`) receive that voice. Elsewhere an English browser language with a region (`en-GB`) selects its accent, falling back to Elowen. Spoken language is English everywhere.
- Environment overrides: `ELEVENLABS_VOICE_MAP` (JSON locale-to-voice-id map; `null` disables an entry; a language-only key such as `de` matches every visitor preferring that language), `ELEVENLABS_VOICE_ID` (fallback), `ELEVENLABS_TTS_MODEL`, `ELEVENLABS_TTS_MODEL_FALLBACK`.
- Cost note: `eleven_v4` costs 1 credit per character (vs 0.5 for `eleven_flash_v2_5` and `eleven_v4_fast`). Voice replies are capped at 240 characters per turn (`app/narrate.js`); the UI shows a text reply if TTS fails.

### Repository Layout

| Path                    | Contents                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/`                  | Static front end (`index.html`, `app.js`, engine, views, CSS), domain data (`catalog.json`, `schema.json`, `phrasebook.json`, `knowledge.json`, `offers/*.json`), local server `server.mjs`, `eval.mjs`, `timings.mjs`, and offline `*.check.mjs` scripts (including `injection.check.mjs` and `llms.check.mjs`)                                                                                                                                                                                                                                                                                                                                |
| `worker/`               | Cloudflare Worker API proxy (`pickyour-voicedemo-api`, `worker/src/{index.js,access.js,training.js}`, `worker/cloudflare.config.ts`, D1 `TRAINING_DB` migrations)                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `docs/`                 | Design and ops docs ([CONCEPT](docs/CONCEPT.md), [INTERACTION_MODEL](docs/INTERACTION_MODEL.md), [SYSTEM_ARCHITECTURE](docs/SYSTEM_ARCHITECTURE.md), [PICKER_ARCHITECTURE](docs/PICKER_ARCHITECTURE.md), [DATA_SOURCES](docs/DATA_SOURCES.md), [LOAD_MODEL](docs/LOAD_MODEL.md), [AUDIENCES](docs/AUDIENCES.md), [DEMO_SCRIPT](docs/DEMO_SCRIPT.md), [DEPLOYMENT](docs/DEPLOYMENT.md), [PRIVACY](docs/PRIVACY.md), [CONTRACT_PROPOSAL_DRAFT](docs/CONTRACT_PROPOSAL_DRAFT.md)), brand-kit v1.0.1 assets (`docs/brand/`), calibration scripts (`docs/calibration/`), storyboard, and editable/rendered diagrams (`docs/diagrams/`, `docs/*.svg`) |
| `contracts/v1/`         | Research data contract vendored byte-identically from [pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research) at the SHA in `contracts/PROVENANCE.json` (re-vendor with `npm run contracts:update -- --ref <sha>`; never hand-edit)                                                                                                                                                                                                                                                                                                                                                                                      |
| `catalog_import/`       | Python 3.10+ importer (`voice_import.py`, `validate_v1.py`, `source.json`, `MAPPING.md`, `out/v1/*`, `out/vnext/*`) projecting prototype catalog and electricity data into `contracts/v1` + vNext sidecar (see [catalog_import/README.md](catalog_import/README.md); `source.json` still tracks pin update from website PR #365 to `app/catalog.json` / `app/electricity.json` in [#2](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/2))                                                                                                                                                                                      |
| `deploy/` & `scripts/`  | GoDaddy static bundle config, deployment scripts (`scripts/deploy/`), offline check runners (`check.mjs`, `worker.check.mjs`, `contracts.mjs`), UI/tour/perf checks, and `scripts/diagrams.py`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Vocabulary & governance | [INDEX.md](INDEX.md), [GLOSSARY.md](GLOSSARY.md), [ROADMAP.md](ROADMAP.md), [llms.txt](llms.txt), [AGENTS.md](AGENTS.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## Development

CI (`.github/workflows/ci.yml`) runs directly on pull requests. On pushes to `main`, `deploy-production.yml` calls the same workflow once before deployment.

CI runs `npm ci`, `npm run lint`, `npm run format:check`, `npm run contracts:verify -- --upstream`, `npm run check`, `npm run check:worker`, `npm run check:recording-browser`, `npm run check:share-browser`, `npm run build:dist`, and Worker `npm run deploy:dry-run`. It uses no secrets and calls no paid API. `.github/workflows/brand-check.yml` runs the Pick Your AI brand kit check in `warn` mode.

See [AGENTS.md](AGENTS.md) for contributor rules (no fabricated facts, unknown is not pass, WCAG 2.2 AA, no secrets, recordings stay private, and untrusted external text inoculation).

## Notes

### Evals and Recordings

Recording is opt-in, matching the hosted demo: the first time a visitor talks or types, the page asks whether it may save the conversation for training (scrubbed text only, 12 months; [docs/PRIVACY.md](docs/PRIVACY.md)). Only after **Yes** are scrubbed turns written to `app/sessions/<session>.jsonl` (gitignored). **More › Recording and privacy** changes the answer and deletes saved records; `VOICE_RECORD_WITHOUT_CONSENT=1` in `.env` is the local-dev override for your own speech. Learned dictionary corrections go to `app/dictionary.local.json`. Both paths are gitignored and never served. Hosted consenting conversations are stored in Cloudflare D1 for 12 months with a daily retention cron.

`npm run eval` calls the paid Jev API for every turn it replays and writes its report next to the recordings in `app/sessions/`. Keep labelled recordings in a **private** evals directory outside this public repository and point eval at it with `npm run eval -- --evals <dir>` or `VOICE_EVALS_DIR` (`<dir>/sessions/*.jsonl`).

### Related Repositories

- History: [pick-your-ai-website#365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365), where the prototype originated
- Shared data contracts (`contracts/v1`): [pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research)
- Main website: [pick-your-ai-website](https://github.com/Pick-Your-AI/pick-your-ai-website)
- Brand kit: [pick-your-ai-brand-kit](https://github.com/Pick-Your-AI/pick-your-ai-brand-kit)
- Catalog import tracking: draft PR [#2](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/2) and [ROADMAP.md](ROADMAP.md)
- Production deployment runbook (`voicedemo.pickyour.ai`): [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## License

MIT License. See [LICENSE](LICENSE).
