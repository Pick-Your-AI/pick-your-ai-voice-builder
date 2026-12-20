# Vocabulary & Architecture Index — `pick-your-ai-voice-builder`

Repository-local index mapping where domain terms, schemas, rules, runtime code, deployment infrastructure, and documentation live on `main`.

> **State note:** Earlier vocabulary extraction notes (`Knowledge-Base#5#issuecomment-7499807866`) reflected a 3-file placeholder repository prior to the prototype import (`#3`) and deployment wiring (`#6`). `main` now includes vendored research contracts (`contracts/v1/`), architecture and calibration docs (`docs/`), the static prototype and offline check suites (`app/`), the Cloudflare Worker API proxy (`worker/`), Apache origin configuration (`deploy/`), build/verification scripts (`scripts/`), and CI/CD workflows (`.github/workflows/`).

## 1. Governance, Vocabulary & Entry Points

| Path                                     | Role                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [INDEX.md](INDEX.md)                     | Repository-local file inventory pointing to authoritative definitions and schemas                        |
| [GLOSSARY.md](GLOSSARY.md)               | Draft Voice Builder domain glossary mapped to `Knowledge-Base` `upper.*` and `term.*` IDs                |
| [ROADMAP.md](ROADMAP.md)                 | Local delivery milestones (`M1`–`M5`) grounded in open issues (`#2`, `#5`, `#8`, `#9`–`#13`)             |
| [llms.txt](llms.txt)                     | Curated AI-reader entry point citing pinned `Knowledge-Base` dictionary and `data-quality#9` rules       |
| [AGENTS.md](AGENTS.md)                   | Contributor/agent non-negotiables, CI commands, privacy rules, and prompt-injection inoculation          |
| [.github/CODEOWNERS](.github/CODEOWNERS) | Scoped review ownership (`@Pick-Your-AI/lead-maintainers-voice-builder`) for governance files            |
| [README.md](README.md)                   | Human overview, local runbook, script table, and repository layout (maintained separately; open PR `#8`) |

## 2. Vendored Research Contract (`contracts/`)

Read-only verbatim vendor of `Pick-Your-AI/pick-your-ai-research` `contracts/v1` at SHA `d4bdca479f78439b3b98e7418b37acbaccbaa63c` (`v1.0.0`). Verified byte-for-byte by `npm run contracts:verify`.

| Path                                                                                                               | What it defines                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [contracts/PROVENANCE.json](contracts/PROVENANCE.json)                                                             | Upstream repo, pinned commit SHA (`d4bdca479f78439b3b98e7418b37acbaccbaa63c`), and 46 file SHA-256 hashes                                                          |
| [contracts/v1/README.md](contracts/v1/README.md)                                                                   | Contract overview, tier mapping (T0–T6), layered data model, and critical evaluation invariants                                                                    |
| [contracts/v1/ADOPTION.md](contracts/v1/ADOPTION.md)                                                               | Research adoption boundaries, outcome vs. severity distinctions, and freeze rules                                                                                  |
| [contracts/v1/IMPORT_MANIFEST.json](contracts/v1/IMPORT_MANIFEST.json)                                             | 43-file baseline manifest mapping upstream source paths to vendored SHA-256 digests                                                                                |
| [contracts/v1/UPSTREAM_SHA256SUMS](contracts/v1/UPSTREAM_SHA256SUMS)                                               | Original frozen baseline checksum list                                                                                                                             |
| [contracts/v1/schemas/component-registry.json](contracts/v1/schemas/component-registry.json)                       | Canonical registry of **29 component kinds** across T0–T6 with tier, cardinality, and activation rules                                                             |
| [contracts/v1/schemas/common.schema.json](contracts/v1/schemas/common.schema.json)                                 | Shared contract primitives (IDs, provenance status, units, money, timestamps, rule expressions)                                                                    |
| [contracts/v1/schemas/catalog-item.schema.json](contracts/v1/schemas/catalog-item.schema.json)                     | Discriminated catalog item schema (`spec` variants per component kind, billing class, provenance)                                                                  |
| [contracts/v1/schemas/catalog-snapshot.schema.json](contracts/v1/schemas/catalog-snapshot.schema.json)             | Reproducible immutable catalog snapshot envelope                                                                                                                   |
| [contracts/v1/schemas/selection.schema.json](contracts/v1/schemas/selection.schema.json)                           | Typed user selection (`id`, `kind`, `catalog_item_id`, `catalog_item_version`, `role`, `settings`)                                                                 |
| [contracts/v1/schemas/build.schema.json](contracts/v1/schemas/build.schema.json)                                   | Revisioned `BuildSnapshot` schema (`revision`, `locks`, `objectives`, `selections`, `links`)                                                                       |
| [contracts/v1/schemas/dependency-graph.schema.json](contracts/v1/schemas/dependency-graph.schema.json)             | Schema for typed bidirectional change-invalidation dependency edges                                                                                                |
| [contracts/v1/schemas/ruleset.schema.json](contracts/v1/schemas/ruleset.schema.json)                               | Declarative compatibility rule DSL schema (`applies_when`, `assert`, `on_unknown`, `severity`)                                                                     |
| [contracts/v1/schemas/evaluation-report.schema.json](contracts/v1/schemas/evaluation-report.schema.json)           | Compatibility evaluation output (`pass` / `fail` / `unknown` / `skipped`) per rule and build revision                                                              |
| [contracts/v1/schemas/resource-estimate.schema.json](contracts/v1/schemas/resource-estimate.schema.json)           | Calibrated/estimated capacity schema (`estimator_id`, `confidence`, VRAM/tok/s metrics, `assumptions`)                                                             |
| [contracts/v1/schemas/quality-evaluation-run.schema.json](contracts/v1/schemas/quality-evaluation-run.schema.json) | Measured benchmark/quality/safety run evidence kept separate from compatibility verdicts                                                                           |
| [contracts/v1/schemas/pricebook.schema.json](contracts/v1/schemas/pricebook.schema.json)                           | Metered vendor rate card schema (`seat_month`, `license_month`, `gpu_hour`, token/request meters, currency, region)                                                |
| [contracts/v1/schemas/cost-estimate.schema.json](contracts/v1/schemas/cost-estimate.schema.json)                   | Revision-pinned cost line items, quantities, currency, taxes, and coverage                                                                                         |
| [contracts/v1/schemas/deployment-manifest.schema.json](contracts/v1/schemas/deployment-manifest.schema.json)       | Revision-pinned predeployment approvals and evidence manifest                                                                                                      |
| [contracts/v1/schemas/event.schema.json](contracts/v1/schemas/event.schema.json)                                   | Idempotent, secret-free cross-agent event schema                                                                                                                   |
| [contracts/v1/baseline/core-ruleset.json](contracts/v1/baseline/core-ruleset.json)                                 | 45 starter compatibility rules (`rule.engine.model.format`, `rule.engine.accelerator.backend`, etc.)                                                               |
| [contracts/v1/baseline/core-dependency-graph.json](contracts/v1/baseline/core-dependency-graph.json)               | 59 starter cross-tier dependency edges                                                                                                                             |
| [contracts/v1/api/openapi.yaml](contracts/v1/api/openapi.yaml)                                                     | Reference OpenAPI 3.1.0 HTTP resource contract                                                                                                                     |
| [contracts/v1/sql/postgres_reference.sql](contracts/v1/sql/postgres_reference.sql)                                 | Optional PostgreSQL 15+ immutable-snapshot persistence DDL (`ai_builder` schema)                                                                                   |
| [contracts/v1/docs/](contracts/v1/docs/)                                                                           | Contract reference docs (`COMPONENTS.md`, `DEPENDENCIES.md`, `AGENT_PROTOCOL.md`, `PRICING_AND_GATES.md`, `IMPLEMENTATION_AGENTS.md`, `IMPLEMENTATION_HANDOFF.md`) |
| [contracts/v1/reference/](contracts/v1/reference/)                                                                 | Reference Python tools (`evaluate.py`, `validate_payload.py`, `generate_schemas.py`, `create_examples.py`, `generate_component_docs.py`)                           |
| [contracts/v1/examples/](contracts/v1/examples/)                                                                   | 12 synthetic fictional JSON test fixtures (`build.json`, `catalog.json`, `ruleset.json`, etc.)                                                                     |
| [contracts/v1/tests/test_contract.py](contracts/v1/tests/test_contract.py)                                         | Contract structural, referential, pricing, and negative compatibility tests                                                                                        |

## 3. Design, Calibration & Operations Docs (`docs/`)

| Path                                                               | Contents                                                                                                                                            |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| [docs/CONCEPT.md](docs/CONCEPT.md)                                 | Product concept, storyboard walkthrough, Jev decision model, and AI-literacy rubric                                                                 |
| [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md)         | Browser/server/external-service split, spoken-turn pipeline, storage, privacy, and latency benchmarks                                               |
| [docs/PICKER_ARCHITECTURE.md](docs/PICKER_ARCHITECTURE.md)         | Data model, decision graph, slot rules, capacity model (`capacity.js`), and multi-route recommendation architecture                                 |
| [docs/INTERACTION_MODEL.md](docs/INTERACTION_MODEL.md)             | Generic schema-driven slot model, hearing layer, 31 generic resolution rules, and conversation loop                                                 |
| [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md)                       | Upstream data sources, NC-rights policy (`rights: "nc"`), join keys, KV-cache/placement/speed formulas, and plausibility checks                     |
| [docs/LOAD_MODEL.md](docs/LOAD_MODEL.md)                           | Multi-model closed-population queueing (`load.js`), placement bandwidth/link formulas, engine KV allocation, and calibration                        |
| [docs/AUDIENCES.md](docs/AUDIENCES.md)                             | Decision-first routing across `assistant_app`, `model_api`, `hosted_weights`, `own_device`, `own_server`, `rented_gpu`, `buy_or_colo`, and `hybrid` |
| [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)                         | Scripted tour walkthrough and demo flows                                                                                                            |
| [docs/CONTRACT_PROPOSAL_DRAFT.md](docs/CONTRACT_PROPOSAL_DRAFT.md) | Draft `P1`–`P10` contract extension proposals for local hardware capacity and artifact modeling                                                     |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)                           | Production deployment runbook for `voicedemo.pickyour.ai` (GoDaddy static origin + public API Worker, Access optional)                              |
| [docs/PRIVACY.md](docs/PRIVACY.md)                                 | Privacy notice of the hosted demo: opt-in recording for training, what is stored, 12-month retention, processors, withdrawal and deletion           |
| [docs/calibration/README.md](docs/calibration/README.md)           | Calibration fit workflow (`calib.mjs`, `fit.mjs`) reading external `BENCHMARKS_DIR` stores                                                          |
| [docs/calibration/calib.mjs](docs/calibration/calib.mjs)           | Runs shipped estimator against benchmark store rows                                                                                                 |
| [docs/calibration/fit.mjs](docs/calibration/fit.mjs)               | Ridge-regularized per-class and per-engine efficiency/overhead fitter                                                                               |
| [docs/storyboard.html](docs/storyboard.html)                       | Interactive storyboard viewer                                                                                                                       |
| [docs/storyboard.svg](docs/storyboard.svg)                         | Four-frame spoken session diagram (built from `docs/diagrams/`)                                                                                     |
| [docs/brand/](docs/brand/)                                         | Vendored brand kit fonts and logo files used by the storyboard viewer and the diagrams                                                              |
| [docs/diagrams/](docs/diagrams/)                                   | Editable sources of the three diagrams (live text); `scripts/diagrams.py` builds `docs/*.svg` from them with the text outlined                      |
| [docs/system-architecture.svg](docs/system-architecture.svg)       | System boundary and data-flow diagram (built from `docs/diagrams/`)                                                                                 |
| [docs/turn-pipeline.svg](docs/turn-pipeline.svg)                   | Single-turn speech-to-answer pipeline diagram (built from `docs/diagrams/`)                                                                         |
| [docs/images/](docs/images/)                                       | Showcase banner, card SVG, and `.showcase.json` metadata                                                                                            |

## 4. Hosted API Proxy & Origin Config (`worker/`, `deploy/`)

| Path                                                       | Contents                                                                                                                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker/cloudflare.config.ts](worker/cloudflare.config.ts) | Cloudflare Worker config (`pickyour-voicedemo-api`, route `voicedemo.pickyour.ai/api/*`, daily retention cron, D1 `TRAINING_DB`, `workersDev: false`, `previewUrls: false`) |
| [worker/src/index.js](worker/src/index.js)                 | Hosted `/api/*` proxy (`/api/health`, `/api/config`, `/api/dictionary`, `/api/stt-token`, `/api/decide`, `/api/tts`; `POST /api/dictionary` returns `405`) and cron         |
| [worker/src/training.js](worker/src/training.js)           | Opt-in recording routes (`/api/consent`, `/api/trace`, `DELETE /api/session/:id`) and the 12-month purge, on D1                                                             |
| [worker/migrations/](worker/migrations/)                   | D1 schema of the training database (`sessions`, `turns`), applied with `cf d1 migrations apply`                                                                             |
| [worker/src/access.js](worker/src/access.js)               | Zero-dependency RS256 JWKS verifier for `Cf-Access-Jwt-Assertion` (`iss`, `aud`, `exp`, `nbf`)                                                                              |
| [worker/package.json](worker/package.json)                 | Worker scripts (`dev`, `build`, `deploy`, `deploy:dry-run`) using `cf` and `@cloudflare/vite-plugin`                                                                        |
| [worker/vite.config.ts](worker/vite.config.ts)             | Worker Vite configuration                                                                                                                                                   |
| [deploy/.htaccess](deploy/.htaccess)                       | GoDaddy Apache rules: HTTPS redirect, dotfile blocking, `no-cache` revalidation, CSP, and security headers                                                                  |

## 5. Build, Verification & Deployment Scripts (`scripts/`)

| Path                                                                 | Contents                                                                                                                       |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [scripts/check.mjs](scripts/check.mjs)                               | Offline test runner executing all `app/*.check.mjs` verification suites                                                        |
| [scripts/contracts.mjs](scripts/contracts.mjs)                       | Contract provenance checker (`verify [--upstream]`) and upstream vendorer (`update [--ref]`)                                   |
| [scripts/worker.check.mjs](scripts/worker.check.mjs)                 | Offline Cloudflare Worker proxy and RS256 Access JWT verification suite                                                        |
| [scripts/deploy.check.mjs](scripts/deploy.check.mjs)                 | Offline deployment script and release-wiring verification suite                                                                |
| [scripts/build-dist.mjs](scripts/build-dist.mjs)                     | Static `dist/` bundler (copies public `app/` browser assets, `contracts/v1/baseline/`, `deploy/.htaccess`, and `version.json`) |
| [scripts/consistency.mjs](scripts/consistency.mjs)                   | Cross-file catalog, schema, and offer consistency checker                                                                      |
| [scripts/flow-check.mjs](scripts/flow-check.mjs)                     | Headless UI conversation-flow verification script                                                                              |
| [scripts/perf.mjs](scripts/perf.mjs)                                 | Local latency and rendering performance benchmark harness                                                                      |
| [scripts/rail-counts.mjs](scripts/rail-counts.mjs)                   | Rail slot-count audit helper                                                                                                   |
| [scripts/recording.browser.mjs](scripts/recording.browser.mjs)       | Headless Chrome opt-in recording verification (no `/api/trace` before consent)                                                 |
| [scripts/refs-check.mjs](scripts/refs-check.mjs)                     | Reference-link and citation audit helper                                                                                       |
| [scripts/tour-check.mjs](scripts/tour-check.mjs)                     | Headless scripted-tour verification script                                                                                     |
| [scripts/ui-lib.mjs](scripts/ui-lib.mjs)                             | Shared headless browser helpers for UI walk/flow/tour checks                                                                   |
| [scripts/ui-walk.mjs](scripts/ui-walk.mjs)                           | Headless UI visual and layout walk script                                                                                      |
| [scripts/hub-stats.py](scripts/hub-stats.py)                         | DuckDB HTTP-range query against `cfahlgren1/hub-stats` parquet snapshots                                                       |
| [scripts/diagrams.py](scripts/diagrams.py)                           | Builds `docs/*.svg` from `docs/diagrams/`, outlining text in the brand kit fonts (`--check` reports stale files)               |
| [scripts/deploy/setup-ssh.sh](scripts/deploy/setup-ssh.sh)           | CI SSH key and pinned `known_hosts` setup for GoDaddy releases                                                                 |
| [scripts/deploy/remote-release.sh](scripts/deploy/remote-release.sh) | Atomic GoDaddy release staging, validation, activation, rollback, and pruning                                                  |
| [scripts/deploy/verify-live.sh](scripts/deploy/verify-live.sh)       | Post-deploy live verification against `version.json` and Worker `/api/health`                                                  |

## 6. CI/CD Workflows & Repo Tooling (`.github/`, root)

| Path                                                                               | Contents                                                                                                                                             |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| [.github/workflows/ci.yml](.github/workflows/ci.yml)                               | Required PR/main CI (`lint`, `format:check`, `contracts:verify -- --upstream`, `check`, `check:worker`, `build:dist`, `worker-build`, `ci-required`) |
| [.github/workflows/brand-check.yml](.github/workflows/brand-check.yml)             | Brand-name and visual-identity check workflow                                                                                                        |
| [.github/workflows/deploy-production.yml](.github/workflows/deploy-production.yml) | Production static GoDaddy + Cloudflare Worker deployment and manual SHA rollback                                                                     |
| [.github/workflows/pullfrog.yml](.github/workflows/pullfrog.yml)                   | Pullfrog automated PR/issue review workflow                                                                                                          |
| [.github/showcase.yml](.github/showcase.yml)                                       | Repository showcase metadata for Pick Your AI directory listings                                                                                     |
| [package.json](package.json)                                                       | Root Node (`>=22`, ESM) scripts and `eslint`/`prettier` devDependencies                                                                              |
| [.prettierrc.json](.prettierrc.json)                                               | Prettier formatting rules (`singleQuote`, `semi`, `trailingComma: all`, `printWidth: 100`)                                                           |
| [.prettierignore](.prettierignore)                                                 | Prettier exclusions (`contracts/v1/`, `dist/`, lockfiles, `pullfrog.yml`, `worker/` artifacts)                                                       |
| [eslint.config.js](eslint.config.js)                                               | ESLint flat config covering Node, browser ES2025 JSON imports, AudioWorklet, and Worker service-worker globals                                       |
| [.env.example](.env.example)                                                       | Empty template of local environment variable names (`ELEVENLABS_*`, `TYPESAFE_API_KEY`, `JEV_MODEL`, `VOICE_*`)                                      |
| [.nvmrc](.nvmrc)                                                                   | Pinned Node.js version for CI and local setup                                                                                                        |
| [.editorconfig](.editorconfig)                                                     | Editor indentation and line-ending defaults                                                                                                          |
| [LICENSE](LICENSE)                                                                 | MIT license                                                                                                                                          |

## 7. Frontend & Local Runtime Inventory (`app/`)

> **Inventory note:** `app/` holds the browser application, domain data files, local proxy server, import scripts, and offline test suites. (Documented here for vocabulary traceability.)

- **Decision & catalog data (`app/*.json`, `app/offers/*.json`):**
  - `app/schema.json` — declarative decision slots, rule-expression conditions, repeatable `deployments` group, `budget`, `hearing.keyterms`, and `conversation` policies.
  - `app/catalog.json` — models, quantized artifacts, hardware machines, hosts, engines, usage profiles, and sourced assumptions.
  - `app/dictionary.json` — reviewed seed keyterms and `"heard" -> "meant"` speech corrections (`app/dictionary.local.json` is gitignored).
  - `app/phrasebook.json` — templated assistant replies and formatting variants.
  - `app/knowledge.json` — 80 explainable concepts (`short` / `detail` / `technical`) with dated sources.
  - `app/compare.json`, `app/electricity.json`, `app/epoch-hardware.json`, `app/hub-stats.json`, `app/measured.json`, `app/parts.buildcores.json`, `app/quality.json`, `app/tour.json`, `app/LICENSE-buildcores.md`.
  - `app/offers/*.json` (`api.json`, `checklists.json`, `colo.json`, `compliance.json`, `endpoints.json`, `facility.json`, `models-dev.json`, `onprem.json`, `plans.json`, `price-history.json`, `rentals.json`, `team-admin.json`) plus `app/offers/SPOTCHECK.md`.
- **Core engine, contract bridge & runtime modules (`app/*.js`, `app/server.mjs`):**
  - `app/canonical.js` (evaluates `contracts/v1/baseline/core-ruleset.json`), `app/expressions.js`, `app/domain.js`, `app/engine.js`, `app/providers.js`, `app/estimator.js`, `app/capacity.js`, `app/load.js`, `app/group.js`, `app/hearing.js`, `app/offers.js`, `app/quality.js`, `app/rights.js`, `app/parts.js`, `app/measured.js`, `app/knowledge.js`, `app/template.js`, `app/stt.js`, `app/tts.js`, `app/tts-upstream.mjs`, `app/voice-locale.mjs`, `app/loudness.js`, `app/limiter-worklet.js`, `app/mic-worklet.js`, `app/server.mjs`, `app/eval.mjs`, `app/timings.mjs`, `app/app.js`, `app/index.html`, and visualization/UI modules (`bench.js`, `rail.js`, `orb.js`, `cloud.js`, `gauge.js`, `capacity-map.js`, `lab.js`, `datasheet.js`, `pareto.js`, `compare.js`, `candidate-view.js`, `tour.js`, `lifecycle.js`, `metrics.js`, `icons.js`, `electricity.js`, `epoch.js`, `hub-stats.js`, `live-prices.js`, `rail-words.js`, `theme-init.js`).
- **Opt-in recording ([docs/PRIVACY.md](docs/PRIVACY.md)):** `app/recording-policy.js` (consent version, limits, retention, PII scrubber; shared by page, local server and Worker), `app/recording.js` + `app/recording.css` (the consent question and More → Recording and privacy), `app/recording-store.mjs` (local file store), `app/recording.check.mjs`, `scripts/recording.browser.mjs` (headless Chrome: no `/api/trace` before consent).
- **Offline checks (`app/*.check.mjs`):** `npm run check` runs the app suites, including the voice locale, limiter, opt-in recording, `llms.txt` (`app/llms.check.mjs`), and vocabulary/index (`app/vocab.check.mjs`) checks.
- **Gitignored private runtime paths:** `app/sessions/*.jsonl`, `app/dictionary.local.json`, and root `.env`.
