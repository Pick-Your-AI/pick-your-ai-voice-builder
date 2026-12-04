# Agent and contributor instructions — Pick Your AI voice builder

This repository is the voice builder prototype: a local, voice-driven AI build picker. `app/` is a static front end served by a small Node server (`app/server.mjs`) that keeps API keys on the machine; `docs/` holds the design documents and calibration scripts. It is a local tool, not part of the production website ([pick-your-ai-website](https://github.com/Pick-Your-AI/pick-your-ai-website)), and is not deployed. Read [README.md](README.md) and [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) before changing code.

## Non-negotiables

- **The research contract is authoritative.** `contracts/v1/` is vendored verbatim from `Pick-Your-AI/pick-your-ai-research` at the SHA in `contracts/PROVENANCE.json`, the same way the website vendors it. Never edit it by hand. Re-vendor with `npm run contracts:update -- --ref <sha>`; propose contract changes through research issue #40. `npm run contracts:verify` checks the bytes (add `-- --upstream` to compare with upstream at the pinned SHA).
- **Use canonical identifiers.** Component kinds, tiers, outcome states (`pass`/`fail`/`unknown`/`skipped`) and severities (`info`/`warning`/`error`) come from the contract. Engine compatibility is evaluated from `contracts/v1/baseline/core-ruleset.json` (`app/canonical.js`); do not invent a separate compatibility policy.
- **No fabricated facts.** Every price, benchmark, spec, citation, vendor name or compatibility verdict shown as real needs a source and a checked date in the data files (`app/catalog.json`, `app/offers/*.json`, `app/knowledge.json` and the rest; see [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md)). Estimates are labelled as estimates.
- **Unknown is not pass.** Missing information surfaces as `unknown`, never as compatible, fitting or free. A missing price, power figure or size is never treated as zero.
- **Accessibility.** Target WCAG 2.2 AA. Everything that can be said can also be clicked or typed; never convey status with colour alone.
- **No secrets.** Keys live only in the gitignored `.env` (names in `.env.example`). Never commit credentials, `.env` files with values, or tokens in logs or fixtures. Keys stay server-side: the browser only gets single-use tokens or proxied responses.
- **Recordings stay private.** Session recordings (`app/sessions/`) and learned dictionary corrections (`app/dictionary.local.json`) hold real people's speech: they are gitignored, never served by the server, and never committed, attached to issues or pasted into PRs. Promoting a correction into the tracked `app/dictionary.json` is a reviewed edit.
- **Paid evaluation only with an evals dir.** `npm run eval` calls the paid Jev API for every recorded turn. Run it only deliberately, against a private evals directory (`--evals <dir>` or `VOICE_EVALS_DIR`, read from `<dir>/sessions`) or your own local recordings. CI and `npm run check` never call paid services or need keys.

## Before you open a PR

```sh
npm ci
npm run format:check && npm run lint
npm run contracts:verify
npm run check
```

Work on a branch and merge only through a PR with CI green.
