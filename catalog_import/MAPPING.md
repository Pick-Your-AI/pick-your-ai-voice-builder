# Voice-builder catalog → contract v1 mapping

Source: [website PR #365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365) at commit
`c920729b48b5c2c664f97e90a70829f09976bc5e`. Files: `demo/voice-builder/catalog.json` (blob `e955ad9a`) and
`demo/voice-builder/electricity.json` (blob `2b3e89cf`). Target: frozen contract `1.0.0` in
[pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research/tree/01608126652bd67bafd61763039a2e2d9ffaf8e1/contracts/v1)
at `01608126`. Contract v1 is not changed. Everything without a v1 home is a proposed next-version record,
marked `contract_status: proposed`, and listed under [proposals](#next-version-proposals).

## Rules used

1. **A v1 record only when every v1 required field is in the source.** Required values are never filled in
   just to pass validation. This follows research `contracts/v1/ADOPTION.md` and T1 `ai-model.md`. Records that fall short
   get a `v1_projection` with the fields that do map, plus `missing_required`. `validate_v1.py` checks that the
   v1 schema fails each projection on exactly those fields and nothing else.
2. **Three kinds of number stay separate.** Every value outside the v1 core fields is a *fact* with a
   `metric_class` and a `basis`:
   - `metric_class`: `spec` (vendor-stated attribute), `theoretical_peak` (vendor peak bandwidth or tensor rate,
     an upper bound), `observed` (file sizes, trace means, store prices), `measured` (benchmark rows),
     `calibrated_fit` (fitted to measurements), `assumption` (the demo's `[assumption]`), `product_setting`
     (demo choices such as speed classes or use tags).
   - `basis` (what the cited source says): `published`, `inferred`, `assumed`, `unknown`. These are hardware PR #2's
     values plus `assumed`.

   A note that *starts* with `[assumption]` makes the value an assumption. A marker later in a note becomes
   `partial_assumption`, kept next to an otherwise measured or published value. Example: the engine fits are
   measured, but whether they extrapolate across batch sizes is assumed.
3. **Record classes.** `real_record` is a specific, sourced product, model, engine, publisher, host board or
   tariff. `reference_class` is real but not one product: a partner-built server, a "mini PC with this chip", or
   a demo desktop around a real GPU. `placeholder` is an anonymized stand-in with assumed figures: the "Windows
   laptop · 16 GB" and the five "what computer do you have" answers. `ui_vocabulary` holds picker options with
   no factual claim. `estimator_parameters` holds formula inputs. `workload_profile` holds usage profiles. Only
   `real_record` and `workload_profile` reach v1. Theoretical peaks stay in `x_` extensions, never in v1 core
   fields.
4. **Sources and dates are kept.** Each record carries `x_source` / `source` with the repository, PR, commit,
   path and JSON pointer, plus the demo's short id, and tests resolve every pointer back to the original
   object. Provenance lists one import entry (the pinned blob URL, `checked_at` = commit time) and every vendor
   URL the record cites, with its own check date. v1 needs RFC 3339 date-times but the source records dates only, so
   `checked_at`, `updated_at` and `valid_from` use `YYYY-MM-DDT00:00:00Z`, with the original date kept in
   `x_source_checked` or `checked`. That fixed time is a convention, not an observation (decision D1).
5. **Identity reuse.** Rows in the `voice_import.py` crosswalk tables are hand-reviewed and never matched by name
   at run time. The four GPU cards reuse the research accelerator ids as a newer dated version (`2026-12-02`), and
   `validate_v1.py --research` checks that shared spec fields agree. They do: VRAM, power, backends and
   interconnect match, and the voice precisions are a subset of the research list. The Qwen publisher reuses
   `cat.model_provider.qwen`. Research's `cat.model_provider.google` and `cat.model_provider.openai` are API
   offerings, so the Hugging Face publishers get their own ids and are linked as `same_organisation_different_offering`.

## Section mapping

| Source section (count) | Output | v1 kind and fields | Not in v1 (kept in) |
|---|---|---|---|
| `models` (20) | 20 vNext `model`, 7 v1 `model_provider` | projection: `provider_ref` (repository owner), `model_type: generative`, `context_window_tokens` ← `contextMax`, `access_modes: [weights]`, `weight_access: open`, `model_formats` (mlx→`other`), `supported_precisions` (BF16/F16/FP8 artifacts only), `license_ref` ← `licence` | **Missing v1 required:** `max_output_tokens`, `modalities_in`, `modalities_out`. Total/active parameters, experts, shape, attention layout (P6); 116 artifacts with quantization, bits, size and repository (P7); MTP/draft models; a measured MTP speed-up (`measured`); use tags (`product_setting`) |
| `models[].artifacts` (116) | embedded in each vNext model | none (no artifact kind) | P7 |
| `hardware` (12) | 12 vNext `system`, 5 v1 `accelerator` | GPU card of the 5 dedicated-memory entries: `accelerator_type: gpu`, `vendor`, `model_name`, `vram_gb` ← `vramGb`, `backends` (CUDA→`cuda`), `precisions: [bf16, fp16]` (the cited FP16/BF16 tensor-rate source), `rated_power_w` (GPU-scope power only), `interconnect: pcie` (from `gpuLink`) | Peak bandwidth and dense FP16 TFLOPS (`theoretical_peak`; the server-edition dense rate is an `assumption`), PCIe gen/lanes, unified memory and GPU share, CPU text (demo defaults marked `assumed`), whole-machine power, scale-out, host link (P4, P5, V-SYS). Apple, DGX Spark, Strix Halo, server and laptop are systems, not accelerators: v1 `accelerator` would need `vram_gb` and `precisions` that the source does not give for unified memory |
| `hardware[].price` (12) | 3 v1 Pricebook rates, 5 proposed rates, 4 `unknown` | `meter: one_time`, `price_type: list`, `valid_from` = price date, USD, GPU launch list prices for RTX 5090/4090/5080 | Apple and DGX Spark store prices point at proposed `system` records, so they use the v1 rate shape in `pricebook_proposed`. RTX PRO 6000, Strix Halo, RTX PRO Server and the placeholder laptop have no public price and become `state: unknown` with the source's reason, never zero |
| `engines` (5) | 5 vNext `inference_engine` | projection: `backends` (Vulkan→`other`), `model_formats`, `supports_multi_gpu` where a split mode is documented | **Missing v1 required:** `supported_precisions`. No release pin: the docs are read at `master`/`latest`, so the version is `docs-<check date>` (V-ENGINE-PIN). KV-cache options, speculative decoding, offload modes, concurrency, memory pre-allocation, model loading, LM Studio's joint format×backend tuples (research T2-C04), calibration (`calibrated_fit`; LM Studio's inherited values are an `assumption`) (P8, P10). Crosswalk: llama.cpp → `inference-llama-cpp@v0.7.0`, vLLM → `inference-vllm@v0.31.0` |
| `usageProfiles` (5) | 5 v1 `workload` | `workload_type` (agent→`agentic`), `modalities: [text]` (derived: text-token profiles), `avg_input_tokens` ← `promptTokens`, `avg_output_tokens` ← `outputTokens` | Cached-prompt share and think time in `x_` facts. Chat, completion and agent token means come from public traces (`observed`); RAG and batch are wholly `[assumption]` (provenance `verification_status: estimated`) (V-WORKLOAD) |
| `hosts` (6) | 6 vNext `host_platform` | none (v1 `compute_profile` requires `hosting_ref` and `region`) | Memory channels, DIMM population speeds, slot wiring; the crosswalk points to hardware PR #2 reference builds through the source's own `builds` list (P5, V-SYS) |
| `families` (7) | 7 vNext `model_family` (`ui_vocabulary`) | none | Member model refs, spoken names (V-FAMILY; see research T1 `model-family-contract-proposal.md`) |
| `needs` (6), `ram` (5), `contexts` (4) | vNext `need`, `ram_option`, `context_option` (`ui_vocabulary`) | Context options carry the v1 selection setting they produce: `context_policy.settings.requested_context_tokens` | V-PRESET |
| `devices` (5) | 5 vNext `device_archetype` (`placeholder`) | none | Default system ref (or null for phone and not sure), default RAM (`assumed`) |
| `assumptions` (71 keys) | 1 vNext `estimator_parameter_set`: 48 parameters (32 with values, 16 note-only) | none (ResourceEstimate holds outputs, not estimator inputs) | Value, `Note` and `Source` keys grouped per parameter. 10 values have no note or source and are flagged that way (P10) |
| `about` | `vnext/records.json.source_about` | none | none |
| electricity `sources` (3), `entries` (95) | `vnext/electricity.json`: 3 statistics sources, 95 tariffs | none (v1 meters have no kWh) | Per region: amount = source value × scale (exact decimal), currency, statistical period, sector, taxes, Eurostat flags, and the price basis (EIA average revenue, Eurostat band DC, Ofgem cap). GB keeps both cap periods (V-ENERGY) |
| electricity `zones` (88), `default`, `checked`, `about` | zone → candidate region map with tariff refs | none | 49 distinct regions, all with a tariff |

## Next-version proposals

P1–P10 are the website's existing [CONTRACT_PROPOSAL_DRAFT.md](https://github.com/Pick-Your-AI/pick-your-ai-website/blob/c920729b48b5c2c664f97e90a70829f09976bc5e/docs/design/voice-builder/CONTRACT_PROPOSAL_DRAFT.md),
reused here. T2-C0x are research [`T2-infrastructure/contract-proposals.md`](https://github.com/Pick-Your-AI/pick-your-ai-research/blob/01608126652bd67bafd61763039a2e2d9ffaf8e1/research/T2-infrastructure/contract-proposals.md).
`V-*` are new and only cover gaps that this import exposed. All of them go to research #40 for review.

| ID | Gap found in this data | Proposed shape (names open) | Migration impact on v1 data |
|---|---|---|---|
| P4 / T2-C03 | Peak memory bandwidth, dense tensor rate, PCIe gen/lanes, unified memory, GPU-usable share | Optional accelerator fields with a peak/sustained qualifier | Additive. The 5 imported accelerators already carry these as `x_` facts, which would be renamed |
| P5, V-SYS | Whole machines (Mac, DGX Spark, mini PC, server, demo desktops) and host boards | Adopt hardware PR #2 `system`/`build` kinds, plus `host_platform` (channels, DIMM population, slots). Optional-region variant of `compute_profile` for owned machines | New kinds. The 12 `system` and 6 `host_platform` records and 5 proposed rates become v1 once the kinds are accepted; rate ids stay the same |
| P6, P7 | Parameters, attention layout, quantized artifacts with exact sizes | `model` fields plus an artifact kind or `model.spec.artifacts[]` | Additive |
| V-MODEL-REQ | `max_output_tokens` and modality lists are required, but open-weight model data seldom states them | Make them optional, or allow an explicit `unknown` state with a reason (catalog-pipeline PR #114 field states) | Relaxing a required field is a breaking schema change. Readers that assume these fields exist must handle absence. 20 models become v1-ready with no other change |
| P8, T2-C04, V-ENGINE-PIN | Engine precisions, release pin, offload/KV/speculative capabilities, joint format×backend support | Optional precisions or explicit unknown; release-pinned engine records; capability tuples | The 5 engines need a pinned release and precision evidence (or an unknown state) before they can become v1 |
| P10 | Estimator inputs and calibration (decode efficiency, per-layer costs, fit confidence) | Estimator registry: id, version, parameters with basis, validation results | New artifact; `estimator_parameter_set` is the draft |
| V-WORKLOAD | Cached-prompt share and think time between requests | Optional `workload` fields `cached_input_share`, `think_seconds` | Additive; now `x_` facts |
| V-ENERGY / T2-C01 | Residential electricity prices per region and period | Pricebook meter `electricity_kwh`, region code, statistical period (start/end), price basis | Additive enum value and fields. Statistical periods are not vendor validity windows, so they are kept separate from `valid_from` |
| V-FAMILY | Brand families used by voice ("the new Qwen model") | Research T1 model-family proposal | Additive |
| V-PRESET | Picker options (needs, RAM, contexts, device answers) | Not catalog items; a product vocabulary file that refers to v1 selection settings | None for v1 |
| V-DATE (D1) | Sources record dates, not times | Allow `full-date` provenance, or record the convention in the contract | Changes how `checked_at` is read. The 00:00Z convention should be documented or dropped |

## Decisions still needed

- **D1**: `T00:00:00Z` for date-only checks, as used here, or a contract change (V-DATE). Hardware PR #2 asks
  that no time be added; v1 requires one.
- **D2**: Reuse research accelerator and Qwen publisher ids at a newer version (done here). The other choice is a separate
  namespace. Research T2-C06 has not decided how multiple versions per id are taken in.
- **D3**: `status: active` and `billing_class: unknown` follow research proposal practice. Neither is a vendor
  lifecycle or billing claim, and the RTX 4090 is listed although discontinued.
- **D4**: `modalities: [text]` on the five workload profiles is derived, not stated in the source.
- **D5**: Whether RAG and batch profiles, which are wholly assumed, belong in a v1 catalog at all, or only as presets.
- **D6**: Acceptance of the V-* proposals and of the record-class and metric-class vocabulary.
