# Contributing

Follow the [organization contribution rules](https://github.com/Pick-Your-AI/.github/blob/main/CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Changes use branches and pull requests (`contrib/<handle>/<topic>` or a short topic branch). An independent approval of the latest push is required before merge. Never bypass reviews or branch protections.

Search [README.md](README.md), [INDEX.md](INDEX.md), [GLOSSARY.md](GLOSSARY.md), [ROADMAP.md](ROADMAP.md), and [llms.txt](llms.txt) before proposing changes. Do not commit secrets, API keys, or private deployment credentials.

## Local checks

Run the Node checks (matching `.nvmrc`) before opening a pull request:

```sh
npm ci
npm run lint
npm run format:check
npm run contracts:verify -- --upstream
npm run check
npm run check:worker
npm run build:dist
```
