# Catalog import: voice builder → contract v1

Converts the demo catalog of [website PR #365](https://github.com/Pick-Your-AI/pick-your-ai-website/pull/365)
(`demo/voice-builder/catalog.json`, `electricity.json`) into the shared contract
([pick-your-ai-research `contracts/v1`](https://github.com/Pick-Your-AI/pick-your-ai-research/tree/main/contracts/v1), 1.0.0).
Records without a v1 home become proposed next-version records. [MAPPING.md](MAPPING.md) has the field
mapping, the proposals with their migration impact, and the open decisions.

| File                           | What                                                                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `source.json`                  | Pinned source commit, blob hashes and expected section counts (drift baseline)                                                               |
| `voice_import.py`              | Importer; Python 3.10+, standard library only                                                                                                |
| `validate_v1.py`               | Validates the outputs against a contracts/v1 checkout (needs `jsonschema>=4.20`)                                                             |
| `out/v1/catalog-snapshot.json` | v1 CatalogSnapshot: 5 accelerators, 7 model publishers, 5 workload profiles                                                                  |
| `out/v1/pricebook.json`        | v1 Pricebook: 3 GPU launch list prices                                                                                                       |
| `out/vnext/records.json`       | 71 proposed records (models, engines, systems, hosts, vocabulary, estimator parameters), 5 proposed system prices, 4 explicit unknown prices |
| `out/vnext/electricity.json`   | 3 statistics sources, 95 regional tariffs, 88 time-zone mappings                                                                             |
| `out/import-report.json`       | Source counts, per-section reconciliation, v1/vNext totals                                                                                   |

## Run

```bash
# regenerate from the pinned website commit (read with git show; the checkout is not modified)
python3 catalog_import/voice_import.py --website ../pick-your-ai-website
# or from files; their sha256 must match source.json
python3 catalog_import/voice_import.py --catalog catalog.json --electricity electricity.json
# confirm the committed outputs are current
python3 catalog_import/voice_import.py --website ../pick-your-ai-website --check

# validate against the real contract and compare crosswalked ids with research proposals
python3 catalog_import/validate_v1.py --contract ../pick-your-ai-research/contracts/v1 --research ../pick-your-ai-research

# tests
PYA_WEBSITE_ROOT=../pick-your-ai-website PYA_CONTRACT_V1=../pick-your-ai-research/contracts/v1 \
  python3 -m unittest discover -s catalog_import/tests -v
```

The import stops with exit code 2 and changes nothing when the source drifts: a hash that differs from the pin, a changed
section count, a new top-level section, an unmapped field, or a changed electricity statistics period. To take a newer
PR commit, update `source.json` and check every reported difference in the mapping. Do not just widen the guard.

Outputs contain no wall-clock values, so the same input gives byte-identical files.
