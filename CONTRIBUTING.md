# Contributing

Every pull request into `main` needs approvals from two different reviewers other than the author.

Follow the [organization contribution rules](https://github.com/Pick-Your-AI/.github/blob/main/CONTRIBUTING.md) for branch naming, required checks, independent review and merging. See [AGENTS.md](AGENTS.md) for repository-specific guidance.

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
