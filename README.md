# Pick Your AI: Voice Builder

A local, voice-driven AI build picker. Say what you need and it compares the ways to run it: apps, APIs, hosted models, rented GPUs and local hardware, with speed, memory and running-cost estimates.

**Lead maintainer:** lars | dagon.so (@lmvdz)

## Status

The prototype currently lives in [pick-your-ai-website#365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365) (`demo/voice-builder`) and will move here.

## Catalog import

[`catalog_import/`](catalog_import/) converts the prototype's `catalog.json` and `electricity.json`
(pinned to PR #365 commit `c920729b`) into contract v1 records, with a proposed next-version sidecar for
everything v1 cannot hold yet. See [catalog_import/README.md](catalog_import/README.md) and
[catalog_import/MAPPING.md](catalog_import/MAPPING.md).

## Related

- Catalog data from this prototype is being brought into the shared contract in [internal-discussion#44](https://github.com/Pick-Your-AI/internal-discussion/issues/44).
- Shared data contracts: [pick-your-ai-research](https://github.com/Pick-Your-AI/pick-your-ai-research) (`contracts/v1`).
