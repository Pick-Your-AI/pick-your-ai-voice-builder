// Glossary contract-alignment check (issue #10): verifies that every `**Cite:**` file path and
// line range in GLOSSARY.md resolves and that the contract-aligned terms match the pinned JSON
// Schemas in contracts/v1/schemas/. Reads local files only: no network, no keys.
// Run: node app/glossary.check.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const readJson = (path) => JSON.parse(read(path));

const glossary = read('GLOSSARY.md');

function termSection(id) {
  const heading = `### \`${id}\``;
  const start = glossary.indexOf(heading);
  assert.notEqual(start, -1, `GLOSSARY.md contains section ${id}`);
  const rest = glossary.slice(start + heading.length);
  const next = rest.search(/\n### `/);
  return next === -1 ? rest : rest.slice(0, next);
}

// --- 1. Every `**Cite:**` target in GLOSSARY.md resolves to an existing file and valid line range.
const lineCounts = new Map();
const lineCountOf = (path) => {
  if (!lineCounts.has(path)) lineCounts.set(path, read(path).split('\n').length);
  return lineCounts.get(path);
};

let checkedCitations = 0;
for (const match of glossary.matchAll(/^- \*\*Cite:\*\*\s*(.+)$/gm)) {
  for (const raw of match[1].matchAll(/`([^`]+)`/g)) {
    const cite = raw[1];
    const colon = cite.indexOf(':');
    const file = colon === -1 ? cite : cite.slice(0, colon);
    assert.ok(existsSync(join(ROOT, file)), `Cited file exists: ${file}`);
    if (colon !== -1) {
      const total = lineCountOf(file);
      for (const span of cite.slice(colon + 1).split(',')) {
        const parts = span.split('-').map(Number);
        assert.ok(parts.length >= 1 && parts.length <= 2, `Valid line span: ${cite}`);
        for (const n of parts) {
          assert.ok(
            Number.isInteger(n) && n >= 1 && n <= total,
            `Citation ${cite} line ${n} is within 1..${total}`,
          );
        }
        if (parts.length === 2) {
          assert.ok(parts[0] <= parts[1], `Citation ${cite} has start <= end`);
        }
      }
    }
    checkedCitations += 1;
  }
}
assert.ok(checkedCitations >= 20, 'GLOSSARY.md has expected citations');

// --- 2. Contract-aligned definitions match the vendored schemas in contracts/v1/schemas/.
const buildSchema = readJson('contracts/v1/schemas/build.schema.json');
const buildDef = termSection('term.voice_builder.build_snapshot');
for (const lockKey of buildSchema.properties.locks.required) {
  assert.ok(
    buildDef.includes(`\`${lockKey}\``),
    `build_snapshot mentions required lock ${lockKey}`,
  );
}
assert.ok(
  'pricebook_id' in buildSchema.properties.locks.properties &&
    buildDef.includes('`pricebook_id`') &&
    /optional/i.test(buildDef),
  'build_snapshot notes optional pricebook_id lock',
);
assert.ok(buildDef.includes('`revision`'), 'build_snapshot mentions revision');

const evalSchema = readJson('contracts/v1/schemas/evaluation-report.schema.json');
const outcomeDef = termSection('term.voice_builder.rule_outcome');
for (const val of evalSchema.properties.findings.items.properties.outcome.enum) {
  assert.ok(outcomeDef.includes(`\`${val}\``), `rule_outcome mentions outcome ${val}`);
}
for (const val of evalSchema.properties.result.enum) {
  assert.ok(outcomeDef.includes(`\`${val}\``), `rule_outcome mentions report result ${val}`);
}

const estSchema = readJson('contracts/v1/schemas/resource-estimate.schema.json');
const estDef = termSection('term.voice_builder.resource_estimate');
assert.ok(estDef.includes('`build_id`'), 'resource_estimate mentions build_id');
assert.ok(estDef.includes('`build_revision`'), 'resource_estimate mentions build_revision');
const entrySchema = estSchema.properties.estimates.items;
for (const key of entrySchema.required) {
  assert.ok(estDef.includes(`\`${key}\``), `resource_estimate mentions entry field ${key}`);
}
for (const conf of entrySchema.properties.confidence.enum) {
  assert.ok(estDef.includes(`\`${conf}\``), `resource_estimate mentions confidence ${conf}`);
}
assert.doesNotMatch(
  estDef,
  /\bIts `confidence`/,
  'resource_estimate attributes confidence to each estimates entry, not top-level',
);

console.log(`glossary: ${checkedCitations} citations resolve and 3 contract terms match schemas`);
