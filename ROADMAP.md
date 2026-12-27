# Roadmap — `pick-your-ai-voice-builder`

**Branded copies:** [PDF, Word and web page](https://github.com/Pick-Your-AI/Knowledge-Base/tree/c6cd5f81e179522db2175c6f0fab26e8d67bb80c/documents/roadmaps/voice-builder)

Local delivery milestones for `Pick-Your-AI/pick-your-ai-voice-builder`, aligned with open issues (`#9`–`#12`) and rolled up to `Pick-Your-AI/Knowledge-Base#10`.

| Milestone                                                  | Scope & Grounding                                                                                                                                                                                                                                                                                                                                                                                       | Status        | Target         |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | -------------- |
| **M1 — Vocabulary Foundation & KB Handback**               | Publish [INDEX.md](INDEX.md), [GLOSSARY.md](GLOSSARY.md), [ROADMAP.md](ROADMAP.md), [llms.txt](llms.txt), updated [AGENTS.md](AGENTS.md) (`data-quality#9` inoculation), and [.github/CODEOWNERS](.github/CODEOWNERS) (`#9`, `#10`, `#11`, `#12`, `#13`); open `vocab/pick-your-ai-voice-builder.yaml` (`handback: draft`) in `Knowledge-Base`.                                                         | `in_progress` | KB v0.1        |
| **M2 — Prototype UX Redesign & Performance Pass**          | Landed in [`#8`](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/8) and [`#21`](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/21): `app/` UI rail, comparison views, pagination, performance harness (`scripts/perf.mjs`), and `dist/` bundle build.                                                                                                                  | `done`        | Prototype v0.2 |
| **M3 — Catalog Alignment to Shared v1 Contract**           | The importer landed in [`#2`](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/2). `catalog_import/source.json` still pins website PR #365; next, pin `app/catalog.json` and `app/electricity.json` in this repository.                                                                                                                                                                  | `in_progress` | Contract v1.0  |
| **M4 — Hosted `voicedemo.pickyour.ai` Worker & Access**    | Live via [`#16`](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/pull/16) (closing [`#5`](https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/issues/5)): `worker/` (`pickyour-voicedemo-api`) runs speech and Jev for the public demo. The RS256 JWKS Access check is built and off, by the owner's decision of 2026-12-08 ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#public-access)). | `done`        | Hosted Demo    |
| **M5 — Contract Extensions & Frozen Dictionary Promotion** | Propose `P1`–`P10` local-capacity/artifact extensions ([docs/CONTRACT_PROPOSAL_DRAFT.md](docs/CONTRACT_PROPOSAL_DRAFT.md)) upstream (`pick-your-ai-research#40`/`#61`), expand adversarial injection fixtures (`data-quality#9`), and promote lead-approved terms to `freeze_request` / `handback: ready` (`#12`).                                                                                      | `planned`     | KB v1.0        |

## Issue Cross-Reference

- `#9` — `[vocab] Index: where this repo's vocabulary lives` → [INDEX.md](INDEX.md) (`M1`)
- `#10` — `[vocab] Glossary: confirm this repo's terms and attach them to the upper ontology` → [GLOSSARY.md](GLOSSARY.md) (`M1`)
- `#11` — `[vocab] CODEOWNERS: name the lead(s) who hold this repo's gate` → [.github/CODEOWNERS](.github/CODEOWNERS) (`M1`)
- `#12` — `[vocab] Dictionary: pick terms to freeze and check the ball back` → initiated in `M1` via `Knowledge-Base/vocab/pick-your-ai-voice-builder.yaml` (`handback: draft`, `freeze_request: []`), completed in `M5` once leads select terms to freeze and promote `handback: ready`
- `#13` — `[vocab] llms.txt + prompt-injection inoculation (data-quality#9)` → [llms.txt](llms.txt), [AGENTS.md](AGENTS.md), [app/injection.check.mjs](app/injection.check.mjs), [app/llms.check.mjs](app/llms.check.mjs) (`M1`, `M5`; closed)
- `#8` — UX redesign and performance pass (`M2`; merged)
- `#21` — Hill-climb rounds 1–12: UX, depth, voice and performance (`M2`; merged)
- `#2` — Catalog import into traceable v1 projections (`M3`; merged)
- `#5` — Cloudflare account permissions for `voicedemo.pickyour.ai` Worker & Access (`M4`; closed)
- `#16` — Public voice demo: no Access login; deploy to the `pickyour.ai` account (`M4`; merged)
