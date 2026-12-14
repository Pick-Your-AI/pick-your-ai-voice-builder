# Domain Glossary — `pick-your-ai-voice-builder`

**Branded copies:** [PDF, Word and web page](https://github.com/Pick-Your-AI/Knowledge-Base/tree/c6cd5f81e179522db2175c6f0fab26e8d67bb80c/documents/glossaries/voice-builder)

**Status:** `draft` (repo-local glossary aligned to `Pick-Your-AI/Knowledge-Base` pinned commit `2927363c509d91bd800086ca124be5f181ae9a02`).

Terms below are grounded in `contracts/v1/`, `docs/`, `worker/`, and `app/`. Canonical definitions from `Pick-Your-AI/Knowledge-Base` (`dictionary/terms.json`) are reused wherever the meaning matches; repo-specific terms use `term.voice_builder.*` IDs attached to `upper.*` classes from `dictionary/upper.json`.

---

## 1. Reused Canonical Concepts (`Pick-Your-AI/Knowledge-Base`)

| ID                                    | Label                   | Upper Class            | Voice Builder Grounding                                                                                                              |
| ------------------------------------- | ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `term.context.window_tokens`          | context window          | `upper.Measurement`    | Max context tokens on catalog model (`contracts/v1/docs/COMPONENTS.md:10`, `docs/DATA_SOURCES.md:13`)                                |
| `term.context.requested_tokens`       | requested tokens        | `upper.Measurement`    | Requested context + output reservation (`contracts/v1/docs/COMPONENTS.md:11`)                                                        |
| `term.context.reserved_output_tokens` | reserved output tokens  | `upper.Measurement`    | Output token reservation in `context_policy` (`contracts/v1/docs/COMPONENTS.md:11`)                                                  |
| `term.context.policy_max_tokens`      | context policy limit    | `upper.Rule`           | Operator context ceiling in `context_policy` (`contracts/v1/schemas/component-registry.json:30-34`)                                  |
| `term.model.family`                   | model family            | `upper.Classification` | Catalog `families[]` grouping (`app/catalog.json:3`, `docs/PICKER_ARCHITECTURE.md:46`)                                               |
| `term.model.release`                  | model release           | `upper.Artifact`       | Catalog `model` entry with total/active parameters and `kv` layout (`docs/PICKER_ARCHITECTURE.md:47`)                                |
| `term.model.artifact`                 | model artifact          | `upper.Artifact`       | Quantized file set (format, quantization, byte size, HF repo) (`docs/DATA_SOURCES.md:13,92`, `docs/PICKER_ARCHITECTURE.md:48`)       |
| `term.model.format`                   | model format            | `upper.Classification` | Weight serialization (`gguf`, `mlx`, `safetensors`, etc.) (`contracts/v1/schemas/component-registry.json:54`, `app/canonical.js:28`) |
| `term.model.parameters`               | parameter count         | `upper.Measurement`    | Total trainable model weights (`docs/DATA_SOURCES.md:13`, `docs/PICKER_ARCHITECTURE.md:60`)                                          |
| `term.model.active_parameters`        | active parameters       | `upper.Measurement`    | Per-token active weights in MoE releases (`docs/DATA_SOURCES.md:13,109`)                                                             |
| `term.precision.weight`               | weight precision        | `upper.Classification` | Named weight storage scheme (`fp16`, `fp8`, `q4_k_m`, `nvfp4`) (`docs/DATA_SOURCES.md:111`)                                          |
| `term.precision.bits_per_weight`      | bits per weight         | `upper.Measurement`    | Effective stored bits per parameter for an artifact (`docs/PICKER_ARCHITECTURE.md:80`)                                               |
| `term.memory.device_vram_gb`          | device VRAM             | `upper.Measurement`    | Dedicated accelerator memory (`vram_gb`) (`contracts/v1/docs/COMPONENTS.md:13,48`)                                                   |
| `term.memory.total_selected_vram_gb`  | total selected VRAM     | `upper.Measurement`    | Aggregate VRAM across selected accelerators (`docs/PICKER_ARCHITECTURE.md:156`)                                                      |
| `term.memory.unified_gb`              | unified memory          | `upper.Measurement`    | Shared CPU/GPU memory pool with per-machine GPU-usable share (`docs/DATA_SOURCES.md:103`)                                            |
| `term.memory.system_ram_gb`           | system RAM              | `upper.Measurement`    | Host DRAM used for layer/MoE expert offload (`docs/LOAD_MODEL.md:59-60`)                                                             |
| `term.memory.kv_cache_bytes`          | KV cache                | `upper.Measurement`    | Attention key/value cache bytes per sequence/context (`docs/DATA_SOURCES.md:93-96`)                                                  |
| `term.memory.required_vram_gb`        | estimated required VRAM | `upper.Measurement`    | Weights + KV cache + engine overhead estimate (`docs/DATA_SOURCES.md:90`)                                                            |
| `term.compute.backend`                | compute backend         | `upper.Classification` | Accelerator execution interface (`cuda`, `metal`, `rocm`, `vulkan`, `cpu`) (`app/canonical.js:36`, `docs/DATA_SOURCES.md:17`)        |
| `term.compute.accelerator`            | accelerator             | `upper.Artifact`       | Physical GPU or unified-memory compute device (`contracts/v1/docs/COMPONENTS.md:13`)                                                 |
| `term.compute.sku`                    | compute SKU             | `upper.Offering`       | Provisionable host/instance SKU (`compute_profile`) (`contracts/v1/docs/COMPONENTS.md:14`, `docs/AUDIENCES.md:39`)                   |
| `term.compute.tensor_parallel_size`   | tensor parallel size    | `upper.Configuration`  | GPUs sharing one model's layers via tensor parallelism (`docs/LOAD_MODEL.md:63`)                                                     |
| `term.compute.device_count`           | device count            | `upper.Configuration`  | Selected physical/logical devices (`device_count`) (`contracts/v1/docs/COMPONENTS.md:13`)                                            |
| `term.engine.inference_engine`        | inference engine        | `upper.Artifact`       | Serving runtime (`llama.cpp`, `Ollama`, `LM Studio`, `MLX`, `vLLM`) (`app/canonical.js:29-34`, `docs/LOAD_MODEL.md:78-96`)           |
| `term.deployment.serving_mode`        | serving mode            | `upper.Configuration`  | Deployment execution mode (`api`, `managed`, `self_hosted`, `hybrid`) (`contracts/v1/docs/COMPONENTS.md:8`, `docs/AUDIENCES.md:43`)  |
| `term.cost.monthly_budget`            | monthly budget          | `upper.Rule`           | User spend cap in `BuildSnapshot.objectives` (`docs/AUDIENCES.md:98`)                                                                |
| `term.cost.monthly_total`             | estimated monthly cost  | `upper.Measurement`    | Estimated monthly spend for a route or build (`docs/AUDIENCES.md:51-59`)                                                             |
| `term.meta.index`                     | index                   | `upper.Document`       | Repo location index ([INDEX.md](INDEX.md))                                                                                           |
| `term.meta.glossary`                  | glossary                | `upper.Document`       | Repo-local glossary ([GLOSSARY.md](GLOSSARY.md))                                                                                     |
| `term.meta.dictionary`                | dictionary              | `upper.Document`       | Consolidated Knowledge-Base dictionary (`Knowledge-Base/dictionary/`)                                                                |
| `term.meta.codeowners`                | CODEOWNERS              | `upper.Rule`           | Path ownership rules ([.github/CODEOWNERS](.github/CODEOWNERS))                                                                      |
| `term.meta.llms_txt`                  | llms.txt                | `upper.Document`       | Static AI-reader entry point ([llms.txt](llms.txt))                                                                                  |
| `term.meta.roadmap`                   | roadmap                 | `upper.Document`       | Local milestone roadmap ([ROADMAP.md](ROADMAP.md))                                                                                   |
| `term.meta.agents_md`                 | AGENTS.md               | `upper.Document`       | Repository agent rules ([AGENTS.md](AGENTS.md))                                                                                      |

---

## 2. Voice Builder Domain Concepts (`term.voice_builder.*`, `status: draft`)

### `term.voice_builder.build_snapshot`

- **Label:** `build snapshot` (alt: `AI build snapshot`)
- **Upper class:** `upper.Configuration`
- **Definition:** An immutable `BuildSnapshot` revision with typed `selections`, explicit `links`, and `objectives`. Its `locks` pin a catalog snapshot (`catalog_snapshot_id`), a ruleset (`ruleset_id` and `ruleset_version`), and a dependency graph (`dependency_graph_id` and `dependency_graph_revision`). The `pricebook_id` lock is optional. An update increments `revision` and invalidates related evaluations and quotes.
- **Datatype:** `object`
- **Cite:** `contracts/v1/schemas/build.schema.json`, `contracts/v1/README.md:13,23`
- **Not to confuse with:** `term.voice_builder.selection`

### `term.voice_builder.selection`

- **Label:** `build selection` (alt: `component selection`)
- **Upper class:** `upper.Configuration`
- **Definition:** Typed, version-pinned entry inside a `BuildSnapshot` binding `id`, `kind`, `catalog_item_id`, `catalog_item_version`, `role`, `enabled`, and kind-specific `settings`.
- **Datatype:** `object`
- **Cite:** `contracts/v1/docs/COMPONENTS.md:41-43`, `contracts/v1/schemas/selection.schema.json`
- **Not to confuse with:** `term.voice_builder.build_snapshot`, `term.voice_builder.component_kind`

### `term.voice_builder.component_kind`

- **Label:** `component kind` (alt: `contract component kind`)
- **Upper class:** `upper.Classification`
- **Definition:** One of the 29 canonical component types across tiers T0–T6 (`workload` through `cost_policy`) registered in `component-registry.json` with fixed cardinality and activation rules.
- **Datatype:** `enum`
- **Cite:** `contracts/v1/schemas/component-registry.json:3-180`, `contracts/v1/docs/COMPONENTS.md:3-35`

### `term.voice_builder.rule_outcome`

- **Label:** `rule outcome` (alt: `compatibility outcome`)
- **Upper class:** `upper.Status`
- **Definition:** A per-rule `outcome` in `EvaluationReport.findings`. A false `applies_when` yields `skipped`. If applicability or the assertion of an applicable rule is unresolved, the outcome is `unknown`. A true or false assertion for an applicable rule yields `pass` or `fail`, respectively. The overall report `result` uses `valid`, `invalid`, or `indeterminate`.
- **Datatype:** `enum`
- **Cite:** `contracts/v1/schemas/evaluation-report.schema.json`, `contracts/v1/docs/DEPENDENCIES.md:60`, `app/canonical.js:43-53`

### `term.voice_builder.resource_estimate`

- **Label:** `resource estimate` (alt: `capacity estimate`)
- **Upper class:** `upper.Measurement`
- **Definition:** A `ResourceEstimate` groups compute and model-capacity estimates for a specific `build_id` and `build_revision`. Each entry in `estimates` records its `metric`, `value`, and `unit`, the associated `selection_ids`, `estimator_id` and `estimator_version`, and `assumptions`. Each entry's `confidence` is `verified`, `calibrated`, `estimated`, or `unverified`.
- **Datatype:** `object`
- **Cite:** `contracts/v1/schemas/resource-estimate.schema.json`, `contracts/v1/README.md:29`
- **Not to confuse with:** `term.voice_builder.rule_outcome`

### `term.voice_builder.ui_route`

- **Label:** `UI route` (alt: `picker route`)
- **Upper class:** `upper.Configuration`
- **Definition:** Interactive decision path (`assistant_app`, `model_api`, `hosted_weights`, `own_device`, `own_server`, `rented_gpu`, `buy_or_colo`, `hybrid`) that controls which decision slots are active on screen while parking answers from inactive routes without discarding them; distinct from contract `deployment_mode`.
- **Datatype:** `enum`
- **Cite:** `docs/AUDIENCES.md:30-43`, `docs/PICKER_ARCHITECTURE.md:70-82`
- **Not to confuse with:** `term.deployment.serving_mode`

### `term.voice_builder.decision_slot`

- **Label:** `decision slot` (alt: `schema slot`)
- **Upper class:** `upper.Configuration`
- **Definition:** Declarative decision unit in `app/schema.json` combining `relevant`/`required` contract expressions, catalog-backed option queries, Jev choice prompt metadata, and UI/voice rendering templates.
- **Datatype:** `object`
- **Cite:** `docs/INTERACTION_MODEL.md:41-62`, `app/schema.json:1-2`

### `term.voice_builder.deployment_member`

- **Label:** `deployment member` (alt: `co-resident deployment`)
- **Upper class:** `upper.Configuration`
- **Definition:** Repeatable per-model slot projection (`d0`, `d1`, up to 4 models sharing one machine's hardware and host settings) used by `load.js` to model concurrent multi-model memory, swapping, and bandwidth contention.
- **Datatype:** `object`
- **Cite:** `docs/SYSTEM_ARCHITECTURE.md:63`, `docs/LOAD_MODEL.md:10-29`, `app/schema.json:42-64`

### `term.voice_builder.hearing_layer`

- **Label:** `hearing layer` (alt: `transcript cleaner`)
- **Upper class:** `upper.Activity`
- **Definition:** Pure deterministic transcript normalization stage (`app/hearing.js`) that removes assistant playback echo, strips filler words, and applies "heard -> meant" corrections before Jev interpretation.
- **Datatype:** `concept`
- **Cite:** `docs/SYSTEM_ARCHITECTURE.md:25,43`, `app/hearing.js:1-60`

### `term.voice_builder.heard_meant_dictionary`

- **Label:** `speech dictionary` (alt: `heard-meant dictionary`, `ASR correction seed`)
- **Upper class:** `upper.Document`
- **Definition:** Recognizer `keyterms` hints and `"heard" -> "meant"` replacement rules split between the reviewed git-tracked seed (`app/dictionary.json`) and gitignored machine-local corrections (`app/dictionary.local.json`).
- **Datatype:** `object`
- **Cite:** `docs/SYSTEM_ARCHITECTURE.md:80,103-104`, `app/dictionary.json:1-33`, `app/server.mjs:34-39`
- **Not to confuse with:** `term.meta.dictionary`, `term.meta.glossary`

### `term.voice_builder.speech_act`

- **Label:** `speech act` (alt: `turn intent`)
- **Upper class:** `upper.Classification`
- **Definition:** Jev-scored utterance intent (`decide`, `ask`, `compare`, `navigate`, `social`, `other`) used by generic resolution rules to keep questions or comparisons from mutating build selections.
- **Datatype:** `enum`
- **Cite:** `docs/INTERACTION_MODEL.md:86`, `docs/CONCEPT.md:83`

### `term.voice_builder.session_recording`

- **Label:** `session recording` (alt: `turn trace`)
- **Upper class:** `upper.Evidence`
- **Definition:** Per-turn text record (transcript or typed text, written and spoken reply, step, choices, latency timings) kept only with the visitor's opt-in consent and scrubbed of PII: locally as gitignored JSONL (`app/sessions/<id>.jsonl`) for replay evaluation (`npm run eval`), on the hosted demo as rows in the D1 database `voicedemo-training` for 12 months.
- **Datatype:** `object`
- **Cite:** `docs/PRIVACY.md`, `app/recording-policy.js`, `worker/src/training.js`, `worker/migrations/0001_training.sql`

### `term.voice_builder.decode_efficiency`

- **Label:** `decode efficiency` (alt: `bandwidth efficiency factor`)
- **Upper class:** `upper.Measurement`
- **Definition:** Dimensionless fraction (0–1) of vendor-stated peak memory bandwidth achieved by an inference engine on a hardware class during single- or multi-stream autoregressive decode, calibrated from held-out benchmarks.
- **Datatype:** `number`
- **Unit:** `ratio (0-1)`
- **Cite:** `docs/DATA_SOURCES.md:109`, `docs/LOAD_MODEL.md:54,128-135`, `docs/PICKER_ARCHITECTURE.md:151`

### `term.voice_builder.moe_layer_overhead_us`

- **Label:** `MoE layer overhead` (alt: `moeLayerUs`)
- **Upper class:** `upper.Measurement`
- **Definition:** Calibrated per-layer routing and kernel dispatch latency in microseconds (`moeLayerUs`) multiplied by MoE block count (`moeBlocks`) per decode step in `app/estimator.js` (superseding the older flat `moeStepMs` description in `docs/DATA_SOURCES.md:109`).
- **Datatype:** `number`
- **Unit:** `us/layer`
- **Cite:** `app/estimator.js:560-600`, `docs/calibration/README.md:6`

### `term.voice_builder.headroom_reserve`

- **Label:** `headroom reserve` (alt: `memory headroom`)
- **Upper class:** `upper.Scope`
- **Definition:** Memory and thread reservation withheld from model placement so the host remains usable for other apps; currently toggled via the `reserve` boolean slot (`app/schema.json:3617-3622`) applying a catalog-assumed `reserveGb`, with numeric per-resource GB settings proposed in `docs/CONTRACT_PROPOSAL_DRAFT.md:20,34`.
- **Datatype:** `boolean` (runtime toggle) / `number` (proposed GB settings)
- **Cite:** `app/schema.json:3617-3622`, `docs/LOAD_MODEL.md:41`, `docs/CONTRACT_PROPOSAL_DRAFT.md:20,34`

### `term.voice_builder.kv_cache_quantization`

- **Label:** `KV cache quantization` (alt: `kvCache dtype`)
- **Upper class:** `upper.Configuration`
- **Definition:** Engine-documented numeric representation for stored KV-cache tensors (`f16`, `fp8`, `q8_0`, `q4_0`, etc.) and any unquantized prefix rules, determining cache memory and decode bandwidth reads.
- **Datatype:** `enum`
- **Cite:** `docs/DATA_SOURCES.md:111`, `docs/PICKER_ARCHITECTURE.md:153`
- **Not to confuse with:** `term.precision.weight`, `term.memory.kv_cache_bytes`

### `term.voice_builder.route_offer`

- **Label:** `route offer` (alt: `shopping offer record`)
- **Upper class:** `upper.Offering`
- **Definition:** Dated demo-only shopping record (`app/offers/*.json`) for non-local routes (assistant plans, API sheets, endpoints, GPU rentals, on-prem/colo, facilities) carrying source URL, `checked_at` date, and evidence status (`sourced`, `inferred`, `unknown`, `vendor_states`, `community`).
- **Datatype:** `object`
- **Cite:** `app/offers.js:1-11`, `docs/SYSTEM_ARCHITECTURE.md:47,102`, `docs/AUDIENCES.md:85-96`

### `term.voice_builder.non_commercial_rights_flag`

- **Label:** `non-commercial rights flag` (alt: `NC data flag`)
- **Upper class:** `upper.Rule`
- **Definition:** Record-level `rights: "nc"` license gate enforced by `app/rights.js` (`NC_ALLOWED`) keeping CC-BY-NC-4.0 / CC-BY-NC-SA-4.0 records (`app/quality.json` SWE-bench entries and `app/parts.buildcores.json`) isolatable and visibly labelled.
- **Datatype:** `enum`
- **Cite:** `docs/DATA_SOURCES.md:23-38`, `app/rights.js:1-9`

### `term.voice_builder.access_jwt_gate`

- **Label:** `Access JWT gate` (alt: `Cloudflare Access verification`)
- **Upper class:** `upper.Rule`
- **Definition:** Optional Worker authentication check (`worker/src/access.js`), on when `REQUIRE_ACCESS` is not `false` (off for the public demo), then fail-closed: verifies `Cf-Access-Jwt-Assertion` RS256 JWKS signatures (`iss`, `aud`, `exp`, `nbf`) alongside same-origin checks before proxying paid ElevenLabs STT/TTS or TypeSafe Jev calls.
- **Datatype:** `concept`
- **Cite:** `worker/src/access.js:71-182`, `worker/src/index.js:204-220`, `docs/DEPLOYMENT.md:19-26,80-97`

### `term.voice_builder.provenance_manifest`

- **Label:** `contract provenance manifest` (alt: `PROVENANCE.json`)
- **Upper class:** `upper.Document`
- **Definition:** SHA-256 integrity manifest (`contracts/PROVENANCE.json`) pinning `contracts/v1/` byte-identically to `Pick-Your-AI/pick-your-ai-research` at commit `d4bdca479f78439b3b98e7418b37acbaccbaa63c` and verified by `npm run contracts:verify`.
- **Datatype:** `object`
- **Cite:** `contracts/PROVENANCE.json:1-7`, `scripts/contracts.mjs:10-14`
