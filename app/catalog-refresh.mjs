// Catalog refresh, Hub part: parameter counts, GGUF metadata, base-model links, licence tags and
// downloads for every model and artifact repo in catalog.json, plus each model's most downloaded
// quantized builds that the catalog does not list (discovery for the next refresh).
//
// Run: npm run catalog:refresh   writes hub-stats.json (compact records, one per repo) and
//                                hub-stats-diff.md (where the Hub disagrees with our pinned values,
//                                downloads, unlisted quantized builds). It never writes catalog.json.
//
// Source order: cfahlgren1/hub-stats (Apache-2.0, a daily copy of the Hub API), read remotely and
// column-pruned with DuckDB (scripts/hub-stats.py, run through `uv`), pinned to the dataset's
// current revision: two scans of the parquet answer every repo and every model's derivatives.
// Repos it lacks come from the Hub API, one call per repo; when the query cannot run (no uv, no
// network), everything does, plus one derivatives listing per model (the fallback).
// Options: --api           skip hub-stats; Hub API only
//          --save <dir>    also save the raw query result (hub-stats-rows.json) to <dir>, outside git
//          --from <dir>    read hub-stats-rows.json saved by --save instead of querying
//          --dry-run       print the summary, write nothing
// Re-running on the same day with the same snapshot gives the same files (Prettier-formatted).
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import {
  HUB_API,
  HUB_STATS,
  TOP_DERIVATIVES,
  compareHub,
  diffMarkdown,
  downloadsOf,
  normalise,
  normaliseDerivative,
  reposOf,
} from './hub-stats.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const HEADERS = { accept: 'application/json', 'user-agent': 'PickYourAI-voice-demo-refresh' };
const OUT = 'hub-stats.json';
const REPORT = 'hub-stats-diff.md';
const ROWS = 'hub-stats-rows.json';
const DUCKDB = 'duckdb==2.0.1';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) {
    const err = new Error(`${url}: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * hub-stats rows for `req.repos` and the quantized builds of `req.bases` via DuckDB, or null
 * (with the reason printed) when the query cannot run.
 */
function queryHubStats(url, req) {
  const run = spawnSync(
    'uv',
    ['run', '--no-project', '--with', DUCKDB, 'python', join(root, 'scripts', 'hub-stats.py'), url],
    { input: JSON.stringify(req), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  if (run.error || run.status !== 0) {
    console.warn(
      `hub-stats query did not run (${run.error?.message ?? `exit ${run.status}: ${run.stderr.trim().split('\n').pop()}`}); using the Hub API for every repo.`,
    );
    return null;
  }
  return JSON.parse(run.stdout);
}

/** One repo from the Hub API; null when the repo does not exist (or is private). */
async function fromApi(repo) {
  try {
    return await getJson(HUB_API.model(repo));
  } catch (err) {
    if (err.status === 401 || err.status === 404) return null;
    throw err;
  }
}

async function format(name, text) {
  const file = join(here, name);
  const options = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(text, { ...options, filepath: file });
}

function write(name, text, dryRun) {
  let prev = null;
  try {
    prev = readFileSync(join(here, name), 'utf8');
  } catch {
    // first run
  }
  if (prev === text) return 'unchanged';
  if (!dryRun) writeFileSync(join(here, name), text);
  return dryRun ? 'would change (dry run)' : 'written';
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const apiOnly = argv.includes('--api');
  const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
  const from = arg('--from');
  const save = arg('--save');
  const catalog = readJson(join(here, 'catalog.json'));
  const repos = reposOf(catalog);
  // The fetch day where the script runs (YYYY-MM-DD).
  const checked = new Date().toLocaleDateString('en-CA');

  let snapshot = { sha: null, lastModified: null };
  let result = null;
  if (from) ({ snapshot, ...result } = readJson(join(from, ROWS)));
  else if (!apiOnly) {
    const info = await getJson(HUB_STATS.info);
    snapshot = { sha: info.sha, lastModified: info.lastModified?.slice(0, 10) ?? null };
    const started = Date.now();
    // The CDN URL the pinned resolve URL redirects to (signed, valid for this run): range
    // requests to it skip one redirect each.
    const pinned = HUB_STATS.parquet(info.sha);
    const head = await fetch(pinned, {
      method: 'HEAD',
      redirect: 'manual',
      headers: HEADERS,
      signal: AbortSignal.timeout(60_000),
    });
    result = queryHubStats(head.headers.get('location') ?? pinned, {
      repos,
      bases: catalog.models.map((m) => m.repo),
      top: TOP_DERIVATIVES,
    });
    if (result)
      console.log(
        `hub-stats: ${result.rows.length} of ${repos.length} repos and ${result.derivatives.length} quantized builds in ${Math.round((Date.now() - started) / 1000)} s`,
      );
    if (result && save) {
      mkdirSync(save, { recursive: true });
      writeFileSync(join(save, ROWS), JSON.stringify({ snapshot, ...result }));
    }
  }

  const found = new Map((result?.rows ?? []).map((r) => [r.id, normalise(r, 'hub-stats')]));
  const missing = repos.filter((r) => !found.has(r));
  const absent = [];
  for (const repo of missing) {
    const row = await fromApi(repo);
    if (row) found.set(repo, normalise(row, 'api'));
    else absent.push(repo);
  }
  const records = repos.filter((r) => found.has(r)).map((r) => found.get(r));
  // Quantized builds of each model that the catalog does not list, most downloaded first.
  const known = new Set(repos);
  const derivatives = result
    ? result.derivatives.map((d) => normaliseDerivative(d, d.base, 'hub-stats'))
    : [];
  if (!result)
    for (const m of catalog.models) {
      const list = await getJson(HUB_API.derivatives(m.repo, TOP_DERIVATIVES + m.artifacts.length));
      derivatives.push(
        ...list
          .filter((d) => !known.has(d.id) && d.downloads > 0)
          .slice(0, TOP_DERIVATIVES)
          .map((d) => normaliseDerivative(d, m.repo, 'api')),
      );
    }
  const file = {
    about:
      "Hugging Face Hub metadata for every model and artifact repo in catalog.json, written by app/catalog-refresh.mjs. via: hub-stats = cfahlgren1/hub-stats (Apache-2.0, a daily copy of the Hub API); api = the Hub API. params = safetensors total; gguf = GGUF header total, architecture and context_length; base = baseModels; downloads30d = the last 30 days. Unknown or zero is null. derivatives: each model's most downloaded quantized repos that the catalog does not list. The catalog keeps its own pinned values; hub-stats-diff.md lists where they differ.",
    source: HUB_STATS.page,
    licence: HUB_STATS.licence,
    credit: HUB_STATS.credit,
    fallback: 'https://huggingface.co/docs/hub/api',
    snapshot,
    checked,
    records,
    derivatives,
  };
  const mismatches = compareHub(catalog, records);
  const statusJson = write(OUT, await format(OUT, JSON.stringify(file)), dryRun);
  const statusMd = write(
    REPORT,
    await format(
      REPORT,
      diffMarkdown({ file, mismatches, downloads: downloadsOf(catalog, records) }),
    ),
    dryRun,
  );
  const via = (v) => records.filter((r) => r.via === v).length;
  console.log(
    `Hub metadata (${checked}): ${records.length} of ${repos.length} repos (hub-stats ${via('hub-stats')}, API ${via('api')}); ${absent.length} not found${absent.length ? `: ${absent.join(', ')}` : ''}; ${mismatches.length} mismatches with the catalog`,
  );
  console.log(`${OUT}: ${statusJson}; ${REPORT}: ${statusMd}`);
  if (absent.length) process.exitCode = 1;
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
