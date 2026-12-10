#!/usr/bin/env node
// Assemble the static web bundle (dist/) for GoDaddy hosting at voicedemo.pickyour.ai.
// Copies only public browser assets from app/ (.html, .js, .css, .json), the vendored read-only
// contract baseline (contracts/v1/baseline/**), deploy/.htaccess, and stamps version.json.
// Never copies Node scripts (*.mjs), markdown reports, sessions/, dictionary.local.json, or .env.
// Then makes the page what app/server.mjs serves: the bundles of app/bundle.mjs (app.js, the cloud
// and engine workers, app.css, hashed chunks, source maps, the hashed data files and boot script
// under data/) over their entry modules, index.html as bundle.mjs pageOf makes it, and every text
// file over 1 KB also as .br and .gz.
//
//   npm run build:dist
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundles, compressBest, pageOf } from '../app/bundle.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const APP_DIR = join(ROOT, 'app');
const BASELINE_DIR = join(ROOT, 'contracts', 'v1', 'baseline');
const PROVENANCE_FILE = join(ROOT, 'contracts', 'PROVENANCE.json');
const HTACCESS_SRC = join(ROOT, 'deploy', '.htaccess');
const OUT_DIR = join(ROOT, 'dist');

const ALLOWED_EXTS = new Set(['.html', '.js', '.css', '.json']);
const EXCLUDED_DIRS = new Set(['sessions']);
const EXCLUDED_FILES = new Set(['dictionary.local.json']);
// What app/server.mjs compresses; deploy/.htaccess serves the precompressed copies.
const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.json', '.map', '.txt']);
const COMPRESS_MIN_BYTES = 1024;

function resolveCommitSha() {
  const fromEnv = (process.env.PYAI_COMMIT_SHA || process.env.GITHUB_SHA || '').trim();
  if (fromEnv) return fromEnv;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    return '0000000000000000000000000000000000000000';
  }
}

function copyFiltered(srcDir, dstDir, filter) {
  let count = 0;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      count += copyFiltered(srcPath, dstPath, filter);
    } else if (entry.isFile()) {
      if (filter && !filter(srcPath, entry.name)) continue;
      copyFileSync(srcPath, dstPath);
      count += 1;
    }
  }
  return count;
}

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

const appFiles = copyFiltered(APP_DIR, OUT_DIR, (_srcPath, name) => {
  if (EXCLUDED_FILES.has(name)) return false;
  if (name.startsWith('.')) return false;
  return ALLOWED_EXTS.has(extname(name));
});

const baselineOut = join(OUT_DIR, 'contracts', 'v1', 'baseline');
const baselineFiles = copyFiltered(
  BASELINE_DIR,
  baselineOut,
  (_srcPath, name) => !name.startsWith('.'),
);

if (!existsSync(HTACCESS_SRC)) {
  throw new Error(`Missing Apache config at ${relative(ROOT, HTACCESS_SRC)}`);
}
copyFileSync(HTACCESS_SRC, join(OUT_DIR, '.htaccess'));

// The page as app/server.mjs serves it: the bundles over their entry modules (app.js, the workers,
// app.css), hashed chunks, source maps and data files beside them, and index.html as pageOf makes
// it (boot script, modulepreload links, the painted opening).
const { outputs, ...page } = await buildBundles(APP_DIR);
for (const [path, { body }] of outputs) {
  const file = join(OUT_DIR, path.slice(1));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
}
const indexFile = join(OUT_DIR, 'index.html');
writeFileSync(indexFile, pageOf(readFileSync(indexFile, 'utf8'), page));

const provenance = JSON.parse(readFileSync(PROVENANCE_FILE, 'utf8'));
const commit = resolveCommitSha();
const version = {
  app: 'pick-your-ai-voice-builder',
  commit,
  builtAt: new Date().toISOString(),
  contractVersion: provenance.contract_version ?? provenance.contractVersion ?? '1.0.0',
  contractSourceSha:
    provenance.source_sha ?? provenance.sourceSha ?? provenance.commit ?? 'unknown',
};
writeFileSync(join(OUT_DIR, 'version.json'), `${JSON.stringify(version, null, 2)}\n`);

// Sanity check the built bundle before exiting.
const required = [
  'index.html',
  '.htaccess',
  'version.json',
  'app.js',
  'app.js.map',
  'app.css',
  'cloud.worker.js',
  'engine.worker.js',
  'theme-init.js',
  'dictionary.json',
  'contracts/v1/baseline/core-ruleset.json',
];
for (const rel of required) {
  if (!existsSync(join(OUT_DIR, rel))) {
    throw new Error(`Built dist/ is missing required file: ${rel}`);
  }
}

const forbidden = ['server.mjs', 'eval.mjs', 'dictionary.local.json', 'sessions'];
for (const rel of forbidden) {
  if (existsSync(join(OUT_DIR, rel))) {
    throw new Error(`Built dist/ unexpectedly contains private or server-only path: ${rel}`);
  }
}

const indexHtml = readFileSync(join(OUT_DIR, 'index.html'), 'utf8');
for (const match of indexHtml.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
  const ref = match[1];
  if (/^(?:https?:|mailto:|#|data:)/i.test(ref)) continue;
  const cleanRef = ref.replace(/^\//, '').split(/[?#]/)[0];
  if (!existsSync(join(OUT_DIR, cleanRef))) {
    throw new Error(`dist/index.html references missing file: ${ref}`);
  }
}
// deploy/.htaccess sends `script-src 'self'`: an inline script in the page would be blocked.
const inline = indexHtml.match(/<script\b(?![^>]*\bsrc=)[^>]*>/);
if (inline) throw new Error(`dist/index.html has an inline script the CSP blocks: ${inline[0]}`);
if (/\son[a-z]+=["']/i.test(indexHtml)) {
  throw new Error('dist/index.html has an inline event handler the CSP blocks');
}

// Every text file over 1 KB also as .br and .gz at the best settings, as app/server.mjs answers
// it; deploy/.htaccess serves them to clients that accept the encoding.
const compressible = readdirSync(OUT_DIR, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && COMPRESSIBLE_EXTS.has(extname(e.name)))
  .map((e) => join(e.parentPath, e.name))
  .filter((file) => statSync(file).size > COMPRESS_MIN_BYTES);
await Promise.all(
  compressible.map(async (file) => {
    const body = readFileSync(file);
    const [br, gz] = await Promise.all([compressBest(body, 'br'), compressBest(body, 'gzip')]);
    writeFileSync(`${file}.br`, br);
    writeFileSync(`${file}.gz`, gz);
  }),
);

console.log(
  `Built dist/ (${appFiles} app files, ${outputs.size} bundle files, ${page.preloads.length} preloads, ${compressible.length} precompressed, ${baselineFiles} contract baseline files, commit ${commit.slice(0, 12)})`,
);
