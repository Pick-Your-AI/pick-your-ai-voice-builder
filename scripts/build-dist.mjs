#!/usr/bin/env node
// Assemble the static web bundle (dist/) for GoDaddy hosting at voicedemo.pickyour.ai.
// Copies only public browser assets from app/ (.html, .js, .css, .json), the vendored read-only
// contract baseline (contracts/v1/baseline/**), deploy/.htaccess, and stamps version.json.
// Never copies Node scripts (*.mjs), markdown reports, sessions/, dictionary.local.json, or .env.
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
  writeFileSync,
} from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const APP_DIR = join(ROOT, 'app');
const BASELINE_DIR = join(ROOT, 'contracts', 'v1', 'baseline');
const PROVENANCE_FILE = join(ROOT, 'contracts', 'PROVENANCE.json');
const HTACCESS_SRC = join(ROOT, 'deploy', '.htaccess');
const OUT_DIR = join(ROOT, 'dist');

const ALLOWED_EXTS = new Set(['.html', '.js', '.css', '.json']);
const EXCLUDED_DIRS = new Set(['sessions']);
const EXCLUDED_FILES = new Set(['dictionary.local.json']);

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

console.log(
  `Built dist/ (${appFiles} app files, ${baselineFiles} contract baseline files, commit ${commit.slice(0, 12)})`,
);
