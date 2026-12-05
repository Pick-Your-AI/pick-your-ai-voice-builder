// models.dev as a labelled community source: import and daily diff. The mapping itself is pure
// and lives in offers/models-dev.js (rules and exclusions are described there).
// Run: npm run prices:models-dev   rebuilds offers/models-dev.json from https://models.dev/api.json
//                                  and models.json (community records + limit fills)
//      npm run prices:diff         writes offers/models-dev-diff.md: prices that differ from our
//                                  api.json and endpoints.json, models new upstream, models removed
//                                  upstream. API prices are also checked against AICostBudget's
//                                  daily snapshots (offers/aicostbudget.js, CC BY 4.0) and flagged
//                                  where ours differs from both. It reads our files and never
//                                  writes them.
// Options: --from <dir>  read api.json, models.json (and price_snapshots.csv for the diff) saved
//                        in <dir> instead of fetching
//          --dry-run     print the summary, write nothing
// Idempotent: the same models.dev data on the same day gives a byte-identical file
// (Prettier-formatted). A failed fetch leaves the files untouched and exits non-zero.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { AICOSTBUDGET, latestPrices, matchApi, parseCsv } from './aicostbudget.js';
import { MODELS_DEV, buildCommunity, diffMarkdown, diffUpstream } from './models-dev.js';

const here = dirname(fileURLToPath(import.meta.url));
const HEADERS = { accept: 'application/json', 'user-agent': 'PickYourAI-voice-demo-refresh' };
const OUT = 'models-dev.json';
const REPORT = 'models-dev-diff.md';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const readOwn = (name) => {
  try {
    return readJson(join(here, name));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
};

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function getText(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': HEADERS['user-agent'] },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function format(name, text) {
  const file = join(here, name);
  const options = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(text, { ...options, filepath: file });
}

async function write(name, text, dryRun) {
  const prev = (() => {
    try {
      return readFileSync(join(here, name), 'utf8');
    } catch {
      return null;
    }
  })();
  if (prev === text) return 'unchanged';
  if (!dryRun) writeFileSync(join(here, name), text);
  return dryRun ? 'would change (dry run)' : 'written';
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const diff = argv.includes('--diff');
  const fromAt = argv.indexOf('--from');
  const from = fromAt >= 0 ? argv[fromAt + 1] : null;
  const [md, labModels] = from
    ? [readJson(join(from, 'api.json')), readJson(join(from, 'models.json'))]
    : await Promise.all([getJson(MODELS_DEV.api), getJson(MODELS_DEV.models)]);
  // The fetch day where the script runs (YYYY-MM-DD).
  const checked = new Date().toLocaleDateString('en-CA');
  const input = {
    md,
    labModels,
    apiFile: readOwn('api.json'),
    endpointsFile: readOwn('endpoints.json'),
    catalog: readJson(join(here, '..', 'catalog.json')),
    checked,
  };
  if (diff) {
    // AICostBudget's daily snapshots (CC BY 4.0): a second opinion on API prices.
    const csv = from
      ? readFileSync(join(from, 'price_snapshots.csv'), 'utf8')
      : await getText(AICOSTBUDGET.csv);
    const latest = latestPrices(parseCsv(csv));
    const aicost = { date: latest.date, byRecord: matchApi(input.apiFile.models, latest) };
    const d = diffUpstream({ ...input, previous: readOwn(OUT), aicost });
    const status = await write(REPORT, await format(REPORT, diffMarkdown(d)), dryRun);
    console.log(
      `price diff (${checked}): ${d.prices.length} prices differ from models.dev or AICostBudget (snapshot ${latest.date}, ${aicost.byRecord.size} of ${input.apiFile.models.length} API models matched), ${d.prices.filter((p) => p.both).length} differ from both, ${d.newUpstream.length} new upstream, ${d.removedUpstream.length} removed upstream`,
    );
    console.log(`  ${REPORT} → ${status}`);
    return;
  }
  const before = readOwn(OUT);
  const body = buildCommunity(input);
  const status = await write(OUT, await format(OUT, JSON.stringify(body)), dryRun);
  const n = (x) => x?.length ?? 0;
  console.log(
    `models.dev (${checked}): ${n(body.api.models)} community API models from ${new Set(body.api.models.map((m) => m.provider)).size} providers (was ${n(before?.api?.models)}), ${n(body.endpoints.endpoints)} community endpoints from ${new Set(body.endpoints.endpoints.map((e) => e.provider)).size} providers (was ${n(before?.endpoints?.endpoints)}); limit fills: ${Object.keys(body.fills.api).length} API models, ${Object.keys(body.fills.endpoints).length} endpoints`,
  );
  console.log(
    `  left out: ${body.excluded.openRouter.map((x) => x.provider).join(', ')} (OpenRouter); ${n(body.excluded.chinaRegion)} China-region and ${n(body.excluded.plans)} plan providers; for endpoints also ${n(body.excluded.relays)} relays of closed APIs, ${n(body.excluded.routers)} routers, ${n(body.excluded.alteredWeights)} altered-weights hosts and ${body.excluded.readAtSource.join(', ')} (read at source)`,
  );
  console.log(`  ${OUT} → ${status}`);
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  console.error(`models.dev not refreshed: ${err.message}`);
  process.exitCode = 1;
}
