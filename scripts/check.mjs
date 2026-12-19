#!/usr/bin/env node
// Runs every offline check script (app/*.check.mjs) in its own Node process and fails if any fails.
// The checks need no keys and no network.
//
//   npm run check [-- --jobs <n>]
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

function parseJobs(argv) {
  let jobs = Math.max(1, availableParallelism());
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    let raw;
    if (arg === '--jobs' || arg === '-j') {
      if (i + 1 >= argv.length) {
        console.error('Usage: node scripts/check.mjs [--jobs <positive-integer>]');
        process.exit(2);
      }
      raw = argv[++i];
    } else if (arg.startsWith('--jobs=')) {
      raw = arg.slice('--jobs='.length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      console.error('Usage: node scripts/check.mjs [--jobs <positive-integer>]');
      process.exit(2);
    }
    if (!/^[1-9]\d*$/.test(raw)) {
      console.error(`Invalid --jobs value "${raw}": expected a positive integer.`);
      process.exit(2);
    }
    jobs = Number(raw);
  }
  return jobs;
}

const APP = fileURLToPath(new URL('../app/', import.meta.url));
const jobs = parseJobs(process.argv.slice(2));
const checks = readdirSync(APP)
  .filter((name) => name.endsWith('.check.mjs'))
  .sort();

if (!checks.length) {
  console.error('No app/*.check.mjs scripts found.');
  process.exit(1);
}

if (jobs === 1) {
  const failed = [];
  for (const name of checks) {
    console.log(`\n── ${name}`);
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [join(APP, name)], { stdio: 'inherit' });
      let settled = false;
      const done = (outcome) => {
        if (!settled) {
          settled = true;
          resolve(outcome);
        }
      };
      const forward = (sig) => {
        if (!child.killed) child.kill(sig);
      };
      process.once('SIGINT', () => forward('SIGINT'));
      process.once('SIGTERM', () => forward('SIGTERM'));
      child.on('error', (err) => done({ status: 1, signal: null, err }));
      child.on('close', (status, signal) => done({ status, signal }));
    });
    if (result.status !== 0) {
      failed.push(`${name} (${result.signal ?? `exit ${result.status}`})`);
    }
  }
  if (failed.length) {
    console.error(
      `\n${failed.length} of ${checks.length} checks failed:\n  - ${failed.join('\n  - ')}`,
    );
    process.exit(1);
  }
  console.log(`\nAll ${checks.length} checks passed.`);
  process.exit(0);
}

const workerCount = Math.min(jobs, checks.length);
const results = new Array(checks.length);
const activeChildren = new Set();
let nextIndex = 0;
let abortedSignal = null;

function handleSignal(sig) {
  if (!abortedSignal) abortedSignal = sig;
  for (const child of activeChildren) {
    if (!child.killed) child.kill(sig);
  }
}

process.on('SIGINT', () => handleSignal('SIGINT'));
process.on('SIGTERM', () => handleSignal('SIGTERM'));

function runOne(index) {
  const name = checks[index];
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(process.execPath, [join(APP, name)], { stdio: ['ignore', 'pipe', 'pipe'] });
    activeChildren.add(child);
    let settled = false;

    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));

    const finish = (status, signal) => {
      if (settled) return;
      settled = true;
      activeChildren.delete(child);
      console.log(`\n── ${name}`);
      if (chunks.length) {
        process.stdout.write(Buffer.concat(chunks));
      }
      results[index] = status === 0 ? null : `${name} (${signal ?? `exit ${status}`})`;
      resolve();
    };

    child.on('error', (err) => {
      chunks.push(Buffer.from(`${err.message}\n`));
      finish(1, null);
    });
    child.on('close', (status, signal) => finish(status, signal));
  });
}

async function worker() {
  while (!abortedSignal) {
    const index = nextIndex;
    if (index >= checks.length) return;
    nextIndex += 1;
    await runOne(index);
  }
}

await Promise.all(Array.from({ length: workerCount }, () => worker()));

if (abortedSignal) {
  process.exit(abortedSignal === 'SIGINT' ? 130 : 143);
}

const failed = results.filter(Boolean);
if (failed.length) {
  console.error(
    `\n${failed.length} of ${checks.length} checks failed:\n  - ${failed.join('\n  - ')}`,
  );
  process.exit(1);
}
console.log(`\nAll ${checks.length} checks passed.`);
