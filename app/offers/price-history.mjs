// API price history from LiteLLM's git history (MIT): build script. The rules live in
// offers/price-history.js.
// Run: npm run prices:history -- --repo <dir>
//        <dir> is a clone of https://github.com/BerriAI/litellm (a blobless bare clone is enough:
//        git clone --bare --filter=blob:none https://github.com/BerriAI/litellm.git <dir>). The
//        script fetches main, fetches the price file's versions in one batch, walks them oldest
//        first and writes the raw per-key history to litellm-history.json beside <dir> (research
//        data, never in this repo). Then it writes offers/price-history.json.
//      npm run prices:history -- --raw <file>   rebuild offers/price-history.json from a saved raw file
// Options: --no-fetch  use the clone as it is;  --dry-run  print the summary, write nothing.
// Idempotent: the same LiteLLM commit and our same files give a byte-identical app file.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import { LITELLM, buildShown, historyBuilder } from './price-history.js';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = 'price-history.json';
const BRANCH = 'main';

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const git = (repo, args, input) =>
  execFileSync('git', ['-C', repo, ...args], {
    input,
    maxBuffer: 1 << 30,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
  }).toString();

/** The price file's versions on main, oldest first: { commit, at, blob }. */
function versions(repo) {
  const log = git(repo, [
    'log',
    '--first-parent',
    '-m',
    '--raw',
    '--no-abbrev',
    '--format=C %H %cI',
    BRANCH,
    '--',
    LITELLM.file,
  ]);
  const out = [];
  for (const line of log.split('\n')) {
    if (line.startsWith('C ')) {
      const [, commit, at] = line.split(' ');
      out.push({ commit, at: new Date(at).toISOString(), blob: null });
    } else if (line.startsWith(':') && out.length && !out.at(-1).blob) {
      const [, , , blob, status] = line.split(/\s+/);
      out.at(-1).blob = status === 'D' ? null : blob;
    }
  }
  return out.reverse();
}

/** Fetches the blobs a blobless clone does not have yet, in one request. */
function fetchMissing(repo, blobs) {
  const check = git(repo, ['cat-file', '--batch-check'], blobs.join('\n') + '\n');
  const missing = check
    .split('\n')
    .filter((l) => l.endsWith(' missing'))
    .map((l) => l.split(' ')[0]);
  if (missing.length)
    git(
      repo,
      [
        '-c',
        'fetch.negotiationAlgorithm=noop',
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        'origin',
        '--stdin',
      ],
      missing.join('\n') + '\n',
    );
  return missing.length;
}

/** Streams the blobs through `git cat-file --batch`, calling `each(text, i)` in order. */
function readBlobs(repo, blobs, each) {
  return new Promise((done, fail) => {
    const cat = spawn('git', ['-C', repo, 'cat-file', '--batch'], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    });
    let i = 0;
    let head = Buffer.alloc(0);
    let body = null;
    let filled = 0;
    cat.stdout.on('data', (chunk) => {
      let at = 0;
      while (at < chunk.length) {
        if (body == null) {
          const nl = chunk.indexOf(10, at);
          if (nl < 0) {
            head = Buffer.concat([head, chunk.subarray(at)]);
            return;
          }
          const line = Buffer.concat([head, chunk.subarray(at, nl)]).toString();
          head = Buffer.alloc(0);
          at = nl + 1;
          const [, type, size] = line.split(' ');
          if (type !== 'blob') return fail(new Error(`git cat-file: ${line}`));
          body = Buffer.allocUnsafe(Number(size) + 1); // the blob and its trailing newline
          filled = 0;
        }
        const n = Math.min(body.length - filled, chunk.length - at);
        chunk.copy(body, filled, at, at + n);
        filled += n;
        at += n;
        if (filled === body.length) {
          try {
            each(body.subarray(0, body.length - 1).toString('utf8'), i++);
          } catch (err) {
            cat.kill();
            return fail(err);
          }
          body = null;
        }
      }
    });
    cat.on('error', fail);
    cat.on('close', (code) =>
      code === 0 && i === blobs.length
        ? done()
        : fail(new Error(`git cat-file exited ${code} after ${i} of ${blobs.length} blobs`)),
    );
    cat.stdin.end(blobs.join('\n') + '\n');
  });
}

async function extract(repo, { fetchFirst }) {
  if (fetchFirst)
    git(repo, ['fetch', '--no-tags', 'origin', `+refs/heads/${BRANCH}:refs/heads/${BRANCH}`]);
  const list = versions(repo);
  const present = list.filter((v) => v.blob);
  const fetched = fetchMissing(repo, [...new Set(present.map((v) => v.blob))]);
  const builder = historyBuilder();
  let unreadable = 0;
  await readBlobs(
    repo,
    present.map((v) => v.blob),
    (text, i) => {
      let version;
      try {
        version = JSON.parse(text);
      } catch {
        unreadable++; // a version that was not valid JSON on main; the next one carries on
        return;
      }
      builder.add(version, present[i].at, present[i].commit.slice(0, 10));
    },
  );
  const head = list.at(-1);
  const { keys, excluded } = builder.done();
  return {
    source: { ...LITELLM, branch: BRANCH, commit: head.commit, committed: head.at },
    versions: list.length,
    unreadable,
    fetched,
    excluded,
    keys,
  };
}

async function format(file, text) {
  const options = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(text, { ...options, filepath: file });
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const repo = opt('--repo');
  let rawFile = opt('--raw');
  if (!repo && !rawFile)
    throw new Error('give --repo <LiteLLM clone> or --raw <litellm-history.json>');
  let raw;
  if (repo) {
    raw = await extract(resolve(repo), { fetchFirst: !argv.includes('--no-fetch') });
    rawFile ??= join(dirname(resolve(repo)), 'litellm-history.json');
    if (!dryRun) writeFileSync(rawFile, JSON.stringify(raw));
    const n = Object.keys(raw.keys).length;
    console.log(
      `LiteLLM ${raw.source.commit.slice(0, 10)} (${raw.source.committed.slice(0, 10)}): ${raw.versions} versions on ${BRANCH} (${raw.unreadable} not valid JSON, ${raw.fetched} fetched), ${n} keys with a token price`,
    );
    console.log(
      `  left out: ${Object.entries(raw.excluded)
        .map(([why, keys]) => `${keys.length} ${why}`)
        .join(', ')}`,
    );
    console.log(`  ${rawFile} → ${dryRun ? 'not written (dry run)' : 'written'}`);
  } else raw = readJson(rawFile);

  const own = (name) => readJson(join(here, name));
  const shown = buildShown({
    raw,
    apiFile: own('api.json'),
    endpointsFile: own('endpoints.json'),
    communityFile: own('models-dev.json'),
  });
  const body = {
    // The build day where the script runs (YYYY-MM-DD); the LiteLLM commit is in `source`.
    snapshot: new Date().toLocaleDateString('en-CA'),
    source: {
      name: LITELLM.name,
      repo: LITELLM.repo,
      file: LITELLM.file,
      licence: LITELLM.licence,
      licenceUrl: LITELLM.licenceUrl,
      credit: LITELLM.credit,
      commit: raw.source.commit,
      committed: raw.source.committed,
    },
    rights: `Community-maintained prices from ${LITELLM.credit}; not checked against the vendors. Each series is [date the price landed on LiteLLM's main branch, USD per 1M tokens, LiteLLM commit], oldest first, ending at the price we show; a field is kept only where LiteLLM's current price equals ours. Vendor-sourced values in api.json and endpoints.json stay primary.`,
    counts: shown.counts,
    records: shown.records,
  };
  const file = join(here, OUT);
  const text = await format(file, JSON.stringify(body));
  let prev = null;
  try {
    prev = readFileSync(file, 'utf8');
  } catch {
    // first run
  }
  const status = prev === text ? 'unchanged' : dryRun ? 'would change (dry run)' : 'written';
  if (!dryRun && prev !== text) writeFileSync(file, text);
  const was = prev ? JSON.parse(prev).counts : null;
  const c = shown.counts;
  console.log(
    `price history: ${c.matched} of ${c.shown} shown records matched a LiteLLM key, ${c.agreeing} at our current price; ${c.kept} with an earlier price kept (was ${was?.kept ?? 0}); ${shown.disagree.length} fields left out where LiteLLM's current price is not ours`,
  );
  console.log(`  ${OUT} → ${status}`);
  if (repo && !dryRun) {
    const report = join(dirname(rawFile), 'litellm-disagree.json');
    writeFileSync(report, JSON.stringify(shown.disagree, null, 1));
    console.log(`  ${report} → written`);
  }
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  console.error(`price history not built: ${err.message}`);
  process.exitCode = 1;
}
