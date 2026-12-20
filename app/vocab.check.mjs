// INDEX.md and GLOSSARY.md stay true (issues #9, #10): every local link and heading anchor
// resolves, INDEX.md states no drifting check-suite count and covers key repo governance/runtime
// files, every GLOSSARY.md `path:line` citation points to an existing file and valid 1-based line
// range, and every term uses a unique `term.<domain>.<name>` ID with a valid Knowledge-Base
// `upper.<Class>`. Reads files only: no network, no keys.
// Run: node app/vocab.check.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { problems } from './llms.check.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

export const UPPER_CLASSES = new Set([
  'upper.Activity',
  'upper.Agent',
  'upper.Artifact',
  'upper.Classification',
  'upper.Configuration',
  'upper.Document',
  'upper.Evidence',
  'upper.Measurement',
  'upper.Offering',
  'upper.Outcome',
  'upper.Rule',
  'upper.Scope',
  'upper.Status',
]);

const TERM_ID_RE = /^term\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const CITE_RE = /`([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+):([0-9,-]+)`/g;

export function validateLineCitations(
  markdown,
  { exists = (p) => existsSync(join(ROOT, p)), lineCount = (p) => read(p).split('\n').length } = {},
) {
  const errors = [];
  const counts = new Map();
  let checked = 0;

  for (const [, filePath, spec] of markdown.matchAll(CITE_RE)) {
    checked += 1;
    if (filePath.startsWith('..') || !exists(filePath)) {
      errors.push(`missing cited file: ${filePath}:${spec}`);
      continue;
    }
    if (!counts.has(filePath)) counts.set(filePath, lineCount(filePath));
    const maxLine = counts.get(filePath);
    for (const part of spec.split(',')) {
      const range = part.split('-').map(Number);
      if (range.length === 1) {
        const [line] = range;
        if (!Number.isInteger(line) || line < 1 || line > maxLine) {
          errors.push(`out-of-range line ${line} (max ${maxLine}) in ${filePath}:${spec}`);
        }
      } else if (range.length === 2) {
        const [start, end] = range;
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(end) ||
          start < 1 ||
          end > maxLine ||
          start > end
        ) {
          errors.push(`invalid range ${start}-${end} (max ${maxLine}) in ${filePath}:${spec}`);
        }
      } else {
        errors.push(`malformed line spec "${part}" in ${filePath}:${spec}`);
      }
    }
  }

  return { checked, errors };
}

export function validateGlossaryTerms(markdown) {
  const errors = [];
  const seen = new Set();
  const lines = markdown.split('\n');

  // Section 1 table rows: | `term.*` | label | `upper.*` | grounding |
  for (let i = 0; i < lines.length; i += 1) {
    const row = /^\|\s*`([^`]+)`\s*\|[^|]+\|\s*`([^`]+)`\s*\|/.exec(lines[i]);
    if (!row) continue;
    const [, id, upper] = row;
    if (!TERM_ID_RE.test(id)) errors.push(`line ${i + 1}: invalid term ID "${id}"`);
    if (!UPPER_CLASSES.has(upper)) errors.push(`line ${i + 1}: invalid upper class "${upper}"`);
    if (seen.has(id)) errors.push(`line ${i + 1}: duplicate term ID "${id}"`);
    seen.add(id);
  }

  // Section 2 headings: ### `term.*` followed by `- **Upper class:** \`upper.*\``
  for (let i = 0; i < lines.length; i += 1) {
    const heading = /^###\s+`([^`]+)`\s*$/.exec(lines[i]);
    if (!heading) continue;
    const id = heading[1];
    if (!TERM_ID_RE.test(id)) errors.push(`line ${i + 1}: invalid term ID "${id}"`);
    if (seen.has(id)) errors.push(`line ${i + 1}: duplicate term ID "${id}"`);
    seen.add(id);

    let upper = null;
    for (let j = i + 1; j < lines.length && !/^#{1,3}\s+/.test(lines[j]); j += 1) {
      const m = /^-\s+\*\*Upper class:\*\*\s+`([^`]+)`/.exec(lines[j]);
      if (m) {
        upper = m[1];
        break;
      }
    }
    if (!upper) {
      errors.push(`line ${i + 1}: missing **Upper class:** for "${id}"`);
    } else if (!UPPER_CLASSES.has(upper)) {
      errors.push(`line ${i + 1}: invalid upper class "${upper}" for "${id}"`);
    }
  }

  return { count: seen.size, errors };
}

// --- 1. Local links and heading anchors resolve in INDEX.md and GLOSSARY.md.
const indexMd = read('INDEX.md');
const glossaryMd = read('GLOSSARY.md');
const linkProblems = [...problems('INDEX.md', indexMd), ...problems('GLOSSARY.md', glossaryMd)];
assert.deepEqual(linkProblems, [], `broken links:\n  ${linkProblems.join('\n  ')}`);

// --- 2. INDEX.md has no drifting hardcoded check-suite count and covers key repo files.
assert.doesNotMatch(
  indexMd,
  /\b\d+\s+(?:offline\s+)?(?:check|test)\s+suites?\b|\b\d+\s+`app\/\*\.check\.mjs`/i,
  'INDEX.md must not hardcode a drifting count of offline check suites',
);

const workflowFiles = readdirSync(join(ROOT, '.github/workflows'))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => `.github/workflows/${name}`);
const workerSrcFiles = readdirSync(join(ROOT, 'worker/src'))
  .filter((name) => name.endsWith('.js'))
  .map((name) => `worker/src/${name}`);

const requiredIndexPaths = [
  'INDEX.md',
  'GLOSSARY.md',
  'ROADMAP.md',
  'llms.txt',
  'AGENTS.md',
  '.github/CODEOWNERS',
  'contracts/PROVENANCE.json',
  'deploy/.htaccess',
  'worker/cloudflare.config.ts',
  ...workflowFiles,
  ...workerSrcFiles,
];
for (const path of requiredIndexPaths) {
  assert.ok(indexMd.includes(path), `INDEX.md must list ${path}`);
}

// --- 3. Every GLOSSARY.md `path:line` citation resolves to an existing file and valid line range.
const citations = validateLineCitations(glossaryMd);
assert.ok(citations.checked >= 50, 'GLOSSARY.md should contain grounded path:line citations');
assert.deepEqual(
  citations.errors,
  [],
  `invalid GLOSSARY.md citations:\n  ${citations.errors.join('\n  ')}`,
);

// --- 4. Every GLOSSARY.md term has a valid unique term.* ID and valid upper.* class.
const terms = validateGlossaryTerms(glossaryMd);
assert.ok(terms.count >= 40, 'GLOSSARY.md should define canonical and domain terms');
assert.deepEqual(terms.errors, [], `invalid GLOSSARY.md terms:\n  ${terms.errors.join('\n  ')}`);

// --- 5. Self-tests on synthetic broken inputs.
const fakeFs = {
  exists: (p) => p === 'docs/ok.md',
  lineCount: () => 20,
};
assert.deepEqual(validateLineCitations('see `docs/ok.md:1-20`', fakeFs).errors, []);
assert.equal(validateLineCitations('see `docs/missing.md:5`', fakeFs).errors.length, 1);
assert.equal(validateLineCitations('see `docs/ok.md:21`', fakeFs).errors.length, 1);
assert.equal(validateLineCitations('see `docs/ok.md:10-5`', fakeFs).errors.length, 1);

const badTerms = validateGlossaryTerms(
  [
    '| `term.demo.one` | one | `upper.Rule` | ok |',
    '| `term.demo.one` | dup | `upper.Rule` | dup |',
    '| `term.demo.two` | bad | `upper.NotAClass` | bad |',
    '### `term.demo.three`',
    '- **Upper class:** `upper.Fake`',
  ].join('\n'),
);
assert.equal(badTerms.errors.length, 3, 'self-test catches duplicate ID and invalid upper classes');

console.log(
  `vocab: INDEX.md covers ${requiredIndexPaths.length} key paths with no drifting counts; ` +
    `GLOSSARY.md verified ${terms.count} unique terms and ${citations.checked} path:line citations`,
);
