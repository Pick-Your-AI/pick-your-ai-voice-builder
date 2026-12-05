#!/usr/bin/env node
// Runs every offline check script (app/*.check.mjs) in its own Node process and fails if any fails.
// The checks need no keys and no network.
//
//   npm run check
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const checks = readdirSync(APP)
  .filter((name) => name.endsWith('.check.mjs'))
  .sort();

const failed = [];
for (const name of checks) {
  console.log(`\n── ${name}`);
  const { status, signal } = spawnSync(process.execPath, [join(APP, name)], { stdio: 'inherit' });
  if (status !== 0) failed.push(`${name} (${signal ?? `exit ${status}`})`);
}

if (!checks.length) {
  console.error('No app/*.check.mjs scripts found.');
  process.exit(1);
}
if (failed.length) {
  console.error(
    `\n${failed.length} of ${checks.length} checks failed:\n  - ${failed.join('\n  - ')}`,
  );
  process.exit(1);
}
console.log(`\nAll ${checks.length} checks passed.`);
