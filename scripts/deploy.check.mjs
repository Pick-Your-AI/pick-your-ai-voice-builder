#!/usr/bin/env node
// Offline checks for the GoDaddy static deploy scripts and GitHub Actions deploy/Pin invariants.
// Needs no secrets, no keys, and no network.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SETUP_SSH = join(ROOT, 'scripts/deploy/setup-ssh.sh');
const REMOTE_RELEASE = join(ROOT, 'scripts/deploy/remote-release.sh');
const VERIFY_LIVE = join(ROOT, 'scripts/deploy/verify-live.sh');
const NEWEST_COMMIT = join(ROOT, 'scripts/deploy/newest-commit.sh');
const DEPLOY_HTACCESS = join(ROOT, 'deploy/.htaccess');
const DEPLOY_YML = join(ROOT, '.github/workflows/deploy-production.yml');
const PULLFROG_YML = join(ROOT, '.github/workflows/pullfrog.yml');
const WORKFLOWS_DIR = join(ROOT, '.github/workflows');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const PULLFROG_ALLOWLISTED_SHA = '5925b5b60b78ecc44c906da3128ba015806694a8';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDirAsync(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function startLockHolder(lockPath) {
  return new Promise((resolve, reject) => {
    const child = spawn('flock', ['-x', lockPath, 'bash', '-c', 'echo LOCKED; read -r _ || true'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let ready = false;
    const timer = setTimeout(() => {
      if (!ready) {
        child.kill('SIGKILL');
        reject(new Error(`Timed out acquiring test lock ${lockPath}: ${err}`));
      }
    }, 5000);

    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (!ready && out.includes('LOCKED')) {
        ready = true;
        clearTimeout(timer);
        resolve({
          child,
          async release() {
            if (child.exitCode === null && child.signalCode === null) {
              child.stdin.end();
              await new Promise((done) => child.once('close', done));
            }
          },
        });
      }
    });
    child.stderr.on('data', (chunk) => {
      err += chunk.toString();
    });
    child.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.once('close', (code) => {
      if (!ready) {
        clearTimeout(timer);
        reject(new Error(`Lock holder exited early (${code}): ${err}`));
      }
    });
  });
}

function tryNonBlockingLock(lockPath) {
  try {
    execFileSync('flock', ['-n', lockPath, 'true'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function hasCommand(cmd) {
  try {
    execFileSync('bash', ['-c', `command -v "$1" >/dev/null 2>&1`, '_', cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeRsyncStub(binDir) {
  mkdirSync(binDir, { recursive: true });
  const stub = join(binDir, 'rsync');
  writeFileSync(
    stub,
    `#!/usr/bin/env python3
import os, shutil, sys
excludes = set()
positional = []
for arg in sys.argv[1:]:
    if arg.startswith('--exclude=/'):
        excludes.add(arg[len('--exclude=/'):])
    elif not arg.startswith('-'):
        positional.append(arg)
src, dst = positional[-2].rstrip('/'), positional[-1].rstrip('/')
for name in os.listdir(dst):
    if name in excludes:
        continue
    p = os.path.join(dst, name)
    shutil.rmtree(p) if os.path.isdir(p) and not os.path.islink(p) else os.unlink(p)
for name in os.listdir(src):
    if name in excludes:
        continue
    sp, dp = os.path.join(src, name), os.path.join(dst, name)
    shutil.copytree(sp, dp) if os.path.isdir(sp) else shutil.copy2(sp, dp)
`,
  );
  chmodSync(stub, 0o755);
}

function spawnRemoteRelease(home, args, extraEnv = {}) {
  const child = spawn('bash', [REMOTE_RELEASE, ...args], {
    env: { ...process.env, HOME: home, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let exited = false;
  child.stdout.on('data', (d) => {
    stdout += d.toString();
  });
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      exited = true;
      resolve({ code, signal, stdout, stderr });
    });
  });
  return {
    child,
    done,
    hasExited: () => exited,
  };
}

function populateValidRelease(dir, sha) {
  mkdirSync(join(dir, 'contracts/v1/baseline'), { recursive: true });
  for (const rel of [
    'index.html',
    '.htaccess',
    'app.js',
    'theme-init.js',
    'dictionary.json',
    'contracts/v1/baseline/core-ruleset.json',
  ]) {
    writeFileSync(join(dir, rel), `placeholder:${rel}\n`);
  }
  writeFileSync(
    join(dir, 'version.json'),
    JSON.stringify({
      app: 'pick-your-ai-voice-builder',
      commit: sha,
      builtAt: '2026-12-19T00:00:00Z',
      contractVersion: '1.0.0',
      contractSourceSha: 'd4bdca479f78439b3b98e7418b37acbaccbaa63c',
    }),
  );
}

// 1. Bash syntax check for all deploy scripts.
for (const script of [SETUP_SSH, REMOTE_RELEASE, VERIFY_LIVE, NEWEST_COMMIT]) {
  execFileSync('bash', ['-n', script], { stdio: 'pipe' });
}

// 2. setup-ssh.sh writes hardened multiplexed SSH config, parses cleanly with real `ssh -G`,
//    and never leaks key material.
withTempDir('pyai-ssh-', (home) => {
  const binDir = join(home, 'bin');
  const logPath = join(home, 'ssh-calls.log');
  mkdirSync(binDir, { recursive: true });

  const stubSsh = join(binDir, 'ssh');
  writeFileSync(
    stubSsh,
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${logPath}"
echo "ssh ok: stub@godaddy"
`,
  );
  chmodSync(stubSsh, 0o755);

  const fakeKey =
    '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET-KEY-BODY\n-----END OPENSSH PRIVATE KEY-----';
  const fakeKnownHosts = '192.0.2.10 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITESTHOSTKEY';

  const stdout = execFileSync('bash', [SETUP_SSH], {
    env: {
      ...process.env,
      HOME: home,
      PATH: `${binDir}:${process.env.PATH}`,
      SSH_KEY: fakeKey,
      KNOWN_HOSTS: fakeKnownHosts,
      HOST: '192.0.2.10',
      PORT: '2222',
      USER_NAME: 'deployuser',
    },
    encoding: 'utf8',
  });

  assert.match(stdout, /ssh ok: stub@godaddy/);
  assert.doesNotMatch(stdout, /SECRET-KEY-BODY/);
  assert.doesNotMatch(stdout, /AAAAC3NzaC1lZDI1NTE5/);

  const sshDir = join(home, '.ssh');
  const configPath = join(sshDir, 'config');
  const keyPath = join(sshDir, 'pyai_voicedemo_key');
  const knownHostsPath = join(sshDir, 'pyai_voicedemo_known_hosts');

  assert.equal(statSync(sshDir).mode & 0o777, 0o700, '~/.ssh must be mode 0700');
  assert.equal(statSync(configPath).mode & 0o777, 0o600, '~/.ssh/config must be mode 0600');
  assert.equal(statSync(keyPath).mode & 0o777, 0o600, 'SSH key must be mode 0600');
  assert.equal(statSync(knownHostsPath).mode & 0o777, 0o600, 'known_hosts must be mode 0600');

  const config = readFileSync(configPath, 'utf8');
  assert.match(config, /^\s*ControlMaster\s+auto$/m);
  assert.match(config, /^\s*ControlPath\s+~\/\.ssh\/pyai-voicedemo-%C$/m);
  assert.match(config, /^\s*ControlPersist\s+600$/m);
  assert.match(config, /^\s*ServerAliveInterval\s+15$/m);
  assert.match(config, /^\s*ServerAliveCountMax\s+4$/m);

  const calls = readFileSync(logPath, 'utf8').trim().split('\n');
  assert.equal(calls.length, 1, 'setup-ssh.sh must open exactly one SSH connection');
  assert.match(calls[0], /^pyai-voicedemo echo "ssh ok:/);

  // Verify real OpenSSH parses the generated config cleanly without touching the network.
  const resolved = execFileSync('ssh', ['-F', configPath, '-G', 'pyai-voicedemo'], {
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  });
  assert.match(resolved, /^controlmaster auto$/m);
  assert.match(resolved, /^controlpersist 600$/m);
  assert.match(resolved, /^controlpath .*\/\.ssh\/pyai-voicedemo-[0-9a-f]{40}$/m);

  // Verify `ssh -O exit` fails fast and cleanly when no control socket exists (no network call).
  let exitFailedFast = false;
  try {
    execFileSync('ssh', ['-F', configPath, '-O', 'exit', 'pyai-voicedemo'], {
      env: { ...process.env, HOME: home },
      stdio: 'pipe',
      timeout: 3000,
    });
  } catch (err) {
    exitFailedFast = true;
    assert.match(err.stderr.toString(), /Control socket connect|No such file/i);
  }
  assert.ok(exitFailedFast, 'ssh -O exit without an active master must exit non-zero quickly');
});

// 3. remote-release.sh shared host lock ($HOME/.deploy.lock), lock ordering, lock-free status,
//    and release lifecycle.
await withTempDirAsync('pyai-rel-', async (home) => {
  const docroot = join(home, 'public_html/voicedemo.pickyour.ai');
  const releasesDir = join(home, 'voicedemo-releases');
  const hostLock = join(home, '.deploy.lock');
  const appLock = join(releasesDir, '.lock');
  mkdirSync(join(docroot, '.well-known'), { recursive: true });
  writeFileSync(join(docroot, '.well-known/acme-challenge'), 'keep-me\n');

  // 3a. Unknown command fails fast without creating locks or release directories.
  const bogus = await spawnRemoteRelease(home, ['bogus']).done;
  assert.notEqual(bogus.code, 0);
  assert.match(bogus.stderr, /unknown command 'bogus'/);
  assert.equal(existsSync(hostLock), false, 'unknown command must not create host lock');
  assert.equal(existsSync(releasesDir), false, 'unknown command must not create releases dir');

  // 3b. `status` runs cleanly even before voicedemo-releases exists, AND stays completely lock-free
  //     while BOTH host lock and app lock are exclusively held.
  const initialStatus = await spawnRemoteRelease(home, ['status']).done;
  assert.equal(initialStatus.code, 0, initialStatus.stderr);
  assert.match(initialStatus.stdout, /^current=$/m);
  assert.match(initialStatus.stdout, /\.well-known/);
  assert.equal(existsSync(hostLock), false, 'status must not create host lock');
  assert.equal(existsSync(releasesDir), false, 'status must not create releases dir');

  mkdirSync(releasesDir, { recursive: true });
  const bothHostHolder = await startLockHolder(hostLock);
  const bothAppHolder = await startLockHolder(appLock);
  try {
    const statusRun = spawnRemoteRelease(home, ['status']);
    const result = await Promise.race([
      statusRun.done,
      sleep(3000).then(() => {
        statusRun.child.kill('SIGKILL');
        throw new Error('status blocked while deploy locks were held');
      }),
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /^current=$/m);

    // 3e. Invalid SHA fails fast without waiting on held host lock.
    for (const badCmd of ['prepare', 'validate-staged', 'discard']) {
      const badShaRun = spawnRemoteRelease(home, [badCmd, 'not-a-sha']);
      const badSha = await Promise.race([
        badShaRun.done,
        sleep(3000).then(() => {
          badShaRun.child.kill('SIGKILL');
          throw new Error(`invalid SHA (${badCmd}) blocked while host lock was held`);
        }),
      ]);
      assert.notEqual(badSha.code, 0);
      assert.match(badSha.stderr, /expected a full 40-char commit sha/);
    }
  } finally {
    await bothAppHolder.release();
    await bothHostHolder.release();
  }

  // 3c. Mutating command blocks on $HOME/.deploy.lock BEFORE touching $RELEASES/.lock.
  const hostHolder = await startLockHolder(hostLock);
  try {
    const prep = spawnRemoteRelease(home, ['prepare', SHA_A]);
    await sleep(250);
    assert.equal(prep.hasExited(), false, 'prepare must wait while $HOME/.deploy.lock is held');
    assert.equal(
      tryNonBlockingLock(appLock),
      true,
      'prepare must not acquire app lock before acquiring $HOME/.deploy.lock',
    );
    await hostHolder.release();
    const prepRes = await prep.done;
    assert.equal(prepRes.code, 0, prepRes.stderr);
    assert.equal(prepRes.stdout.trim(), join(releasesDir, `.incoming-${SHA_A}`));
  } finally {
    await hostHolder.release();
  }

  // 3d. Mutating command holds $HOME/.deploy.lock while waiting on $RELEASES/.lock (proving strict
  //     HOST_LOCK -> LOCK acquisition order).
  const appHolder = await startLockHolder(appLock);
  try {
    const prepB = spawnRemoteRelease(home, ['prepare', SHA_B]);
    let hostLockedByPrep = false;
    for (let i = 0; i < 40; i += 1) {
      if (!tryNonBlockingLock(hostLock)) {
        hostLockedByPrep = true;
        break;
      }
      await sleep(50);
    }
    assert.equal(
      hostLockedByPrep,
      true,
      'prepare must hold $HOME/.deploy.lock while waiting on $RELEASES/.lock',
    );
    assert.equal(prepB.hasExited(), false, 'prepare must wait while $RELEASES/.lock is held');
    await appHolder.release();
    const prepBRes = await prepB.done;
    assert.equal(prepBRes.code, 0, prepBRes.stderr);
  } finally {
    await appHolder.release();
  }

  // 3f. Full release lifecycle: validate-staged -> finalize -> validate -> activate -> status -> prune.
  const extraEnv = {};
  if (!hasCommand('rsync')) {
    const stubBin = join(home, 'stub-bin');
    makeRsyncStub(stubBin);
    extraEnv.PATH = `${stubBin}:${process.env.PATH}`;
  }
  populateValidRelease(join(releasesDir, `.incoming-${SHA_A}`), SHA_A);
  const valStaged = await spawnRemoteRelease(home, ['validate-staged', SHA_A], extraEnv).done;
  assert.equal(valStaged.code, 0, valStaged.stderr);

  const fin = await spawnRemoteRelease(home, ['finalize', SHA_A], extraEnv).done;
  assert.equal(fin.code, 0, fin.stderr);

  const missingStaged = await spawnRemoteRelease(home, ['validate-staged', SHA_A], extraEnv).done;
  assert.notEqual(
    missingStaged.code,
    0,
    'validate-staged must validate .incoming-<sha>, not an already-finalized release',
  );

  const val = await spawnRemoteRelease(home, ['validate', SHA_A], extraEnv).done;
  assert.equal(val.code, 0, val.stderr);

  const act = await spawnRemoteRelease(home, ['activate', SHA_A], extraEnv).done;
  assert.equal(act.code, 0, act.stderr);
  assert.equal(readFileSync(join(docroot, '.well-known/acme-challenge'), 'utf8'), 'keep-me\n');

  const afterStatus = await spawnRemoteRelease(home, ['status'], extraEnv).done;
  assert.equal(afterStatus.code, 0, afterStatus.stderr);
  assert.match(afterStatus.stdout, new RegExp(`^current=${SHA_A}$`, 'm'));

  const prune = await spawnRemoteRelease(home, ['prune', '5'], extraEnv).done;
  assert.equal(prune.code, 0, prune.stderr);
  assert.equal(existsSync(hostLock), true, 'prune must never remove $HOME/.deploy.lock');
  assert.equal(existsSync(appLock), true, 'prune must never remove $RELEASES/.lock');

  // 3g. Skipped/superseded staged uploads stay out of the retention count and never delete a
  //     retained rollback target (nor overwrite an already-retained release of the same SHA).
  const retainedShas = ['1', '2', '3', '4', '5'].map((c) => c.repeat(40));
  const baseEpoch = Math.floor(Date.now() / 1000) - 600;
  // Remove SHA_A and seed 5 retained releases with ascending mtimes (retainedShas[0] is oldest).
  rmSync(join(releasesDir, SHA_A), { recursive: true, force: true });
  for (let i = 0; i < retainedShas.length; i += 1) {
    const sha = retainedShas[i];
    const prepR = await spawnRemoteRelease(home, ['prepare', sha], extraEnv).done;
    assert.equal(prepR.code, 0, prepR.stderr);
    populateValidRelease(join(releasesDir, `.incoming-${sha}`), sha);
    const valR = await spawnRemoteRelease(home, ['validate-staged', sha], extraEnv).done;
    assert.equal(valR.code, 0, valR.stderr);
    const finR = await spawnRemoteRelease(home, ['finalize', sha], extraEnv).done;
    assert.equal(finR.code, 0, finR.stderr);
    const actR = await spawnRemoteRelease(home, ['activate', sha], extraEnv).done;
    assert.equal(actR.code, 0, actR.stderr);
    const t = baseEpoch + i * 10;
    utimesSync(join(releasesDir, sha), t, t);
  }
  const oldestTarget = retainedShas[0];

  // Simulate multiple uploads superseded after staging: prepare -> validate-staged -> discard.
  const skippedShas = ['c', 'd', 'e'].map((c) => c.repeat(40));
  for (const skippedSha of skippedShas) {
    const prepS = await spawnRemoteRelease(home, ['prepare', skippedSha], extraEnv).done;
    assert.equal(prepS.code, 0, prepS.stderr);
    populateValidRelease(join(releasesDir, `.incoming-${skippedSha}`), skippedSha);
    const valS = await spawnRemoteRelease(home, ['validate-staged', skippedSha], extraEnv).done;
    assert.equal(valS.code, 0, valS.stderr);
    const discS = await spawnRemoteRelease(home, ['discard', skippedSha], extraEnv).done;
    assert.equal(discS.code, 0, discS.stderr);
    assert.equal(existsSync(join(releasesDir, `.incoming-${skippedSha}`)), false);
    assert.equal(existsSync(join(releasesDir, skippedSha)), false);
  }

  // Simulate an interrupted staged upload left behind (never finalized) AND a superseded redeploy
  // of an already-retained release (oldestTarget): neither affects the retained release set.
  const leftoverSha = 'f'.repeat(40);
  const prepLeftover = await spawnRemoteRelease(home, ['prepare', leftoverSha], extraEnv).done;
  assert.equal(prepLeftover.code, 0, prepLeftover.stderr);
  populateValidRelease(join(releasesDir, `.incoming-${leftoverSha}`), leftoverSha);

  const prepRedeploy = await spawnRemoteRelease(home, ['prepare', oldestTarget], extraEnv).done;
  assert.equal(prepRedeploy.code, 0, prepRedeploy.stderr);
  populateValidRelease(join(releasesDir, `.incoming-${oldestTarget}`), oldestTarget);
  const discRedeploy = await spawnRemoteRelease(home, ['discard', oldestTarget], extraEnv).done;
  assert.equal(discRedeploy.code, 0, discRedeploy.stderr);
  assert.equal(existsSync(join(releasesDir, oldestTarget)), true);

  // Even before prune runs, status must report only the 5 retained releases (no .incoming-* or
  // skipped SHAs).
  const statusBeforePrune = await spawnRemoteRelease(home, ['status'], extraEnv).done;
  assert.equal(statusBeforePrune.code, 0, statusBeforePrune.stderr);
  for (const sha of [...skippedShas, leftoverSha]) {
    assert.doesNotMatch(
      statusBeforePrune.stdout,
      new RegExp(sha),
      `skipped/staged ${sha} must not appear in retained releases`,
    );
  }

  // Even when prune runs later, all 5 genuinely retained releases (including oldestTarget, which
  // is neither current nor previous) survive because skipped uploads never entered retention.
  const pruneAfterSkips = await spawnRemoteRelease(home, ['prune', '5'], extraEnv).done;
  assert.equal(pruneAfterSkips.code, 0, pruneAfterSkips.stderr);
  assert.equal(existsSync(join(releasesDir, `.incoming-${leftoverSha}`)), false);
  for (const sha of retainedShas) {
    assert.equal(existsSync(join(releasesDir, sha)), true, `retained release ${sha} must survive`);
  }
  for (const sha of [...skippedShas, leftoverSha]) {
    assert.equal(existsSync(join(releasesDir, sha)), false, `skipped ${sha} must not be retained`);
  }
  const valOldest = await spawnRemoteRelease(home, ['validate', oldestTarget], extraEnv).done;
  assert.equal(valOldest.code, 0, valOldest.stderr);
});

// 4. Workflow assertions: SSH master teardown, failure-safe Summary, and strict SHA pinning.
const deployYml = readFileSync(DEPLOY_YML, 'utf8');

// Both `deploy-static` and `rollback-static` close the SSH mux master before removing the key.
const removeKeyMatches = [
  ...deployYml.matchAll(
    /- name: Remove SSH key\n\s+if: always\(\)\n\s+run: \|\n([\s\S]*?)(?=\n\n|\n {2}\w|$)/g,
  ),
];
assert.equal(
  removeKeyMatches.length,
  2,
  'deploy-production.yml must have Remove SSH key teardown in both deploy-static and rollback-static',
);
for (const [, block] of removeKeyMatches) {
  const exitIdx = block.indexOf('ssh -O exit pyai-voicedemo');
  const rmIdx = block.indexOf('rm -f ~/.ssh/pyai_voicedemo_key');
  assert.ok(exitIdx >= 0, 'Remove SSH key step must close SSH mux master via ssh -O exit');
  assert.ok(rmIdx > exitIdx, 'ssh -O exit must run before removing ~/.ssh/pyai_voicedemo_key');
}

// Summary step stays `if: always()` and gates the SSH status probe behind job.status == success.
const summaryMatch = deployYml.match(/- name: Summary\n([\s\S]*?)\n\s+- name: Remove SSH key/);
assert.ok(summaryMatch, 'deploy-static must define a Summary step before Remove SSH key');
const summaryBlock = summaryMatch[1];
assert.match(summaryBlock, /if: always\(\)/);
assert.match(summaryBlock, /JOB_STATUS:\s*\$\{\{\s*job\.status\s*\}\}/);
assert.match(
  summaryBlock,
  /if \[ "\$JOB_STATUS" = "success" \]; then[\s\S]*if \[ "\$ACTIVATE_OUTCOME" = "success" \]; then[\s\S]*ssh pyai-voicedemo 'bash -s' -- status < scripts\/deploy\/remote-release\.sh/,
  'Summary must gate the SSH status probe behind job.status == success and activate == success',
);

// Pullfrog workflow pins pullfrog/pullfrog to the org-allowlisted 40-char commit SHA.
const pullfrogYml = readFileSync(PULLFROG_YML, 'utf8');
assert.match(
  pullfrogYml,
  new RegExp(`uses:\\s+pullfrog/pullfrog@${PULLFROG_ALLOWLISTED_SHA}\\b`),
  'pullfrog.yml must pin pullfrog/pullfrog to the org-allowlisted 40-char commit SHA',
);

// Every external `uses:` across all workflows must be pinned to a full 40-char commit SHA.
const workflowFiles = readdirSync(WORKFLOWS_DIR).filter((name) => /\.ya?ml$/.test(name));
assert.ok(workflowFiles.length >= 4);
for (const file of workflowFiles) {
  const text = readFileSync(join(WORKFLOWS_DIR, file), 'utf8');
  for (const match of text.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)/gm)) {
    const ref = match[1];
    if (ref.startsWith('./')) continue;
    assert.match(
      ref,
      /@[0-9a-f]{40}$/,
      `${file}: external action "${ref}" must be pinned to a full 40-char commit SHA`,
    );
  }
}

// 5. deploy/.htaccess matches the apex pickyour.ai Cloudflare origin lock and preserves headers.
const CLOUDFLARE_ORIGIN_LOCK_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];

const htaccess = readFileSync(DEPLOY_HTACCESS, 'utf8');
assert.match(htaccess, /https:\/\/www\.cloudflare\.com\/ips\//);
assert.match(htaccess, /^Options\s+-Indexes\s+-MultiViews$/m);

const rewriteBlocks = htaccess.match(/<IfModule mod_rewrite\.c>([\s\S]*?)<\/IfModule>/g);
assert.equal(
  rewriteBlocks?.length,
  1,
  'deploy/.htaccess must define exactly one <IfModule mod_rewrite.c> block',
);
const rewriteBlockMatch = htaccess.match(/<IfModule mod_rewrite\.c>([\s\S]*?)<\/IfModule>/);
const rewriteDirectives = rewriteBlockMatch[1]
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

assert.equal(
  rewriteDirectives[0],
  'RewriteEngine On',
  'deploy/.htaccess must enable mod_rewrite first',
);
assert.equal(rewriteDirectives[1], 'RewriteBase /', 'deploy/.htaccess must keep RewriteBase /');

const wellKnownIdx = rewriteDirectives.indexOf('RewriteRule ^(\\.well-known|cgi-bin)(/|$) - [L]');
assert.equal(
  wellKnownIdx,
  2,
  'deploy/.htaccess must preserve .well-known and cgi-bin passthrough before the origin lock',
);

const expectedOriginLockLines = [
  ...CLOUDFLARE_ORIGIN_LOCK_CIDRS.map(
    (cidr) => `RewriteCond expr "!(%{CONN_REMOTE_ADDR} -ipmatch '${cidr}')"`,
  ),
  'RewriteRule ^ - [F]',
];
const originLockStart = rewriteDirectives.indexOf(expectedOriginLockLines[0]);
assert.equal(
  originLockStart,
  wellKnownIdx + 1,
  'Cloudflare CONN_REMOTE_ADDR origin lock must immediately follow .well-known/cgi-bin passthrough with no intervening RewriteCond',
);
assert.deepEqual(
  rewriteDirectives.slice(originLockStart, originLockStart + expectedOriginLockLines.length),
  expectedOriginLockLines,
  'deploy/.htaccess origin lock must match all 15 IPv4 + 7 IPv6 Cloudflare CIDRs contiguously',
);
assert.doesNotMatch(
  htaccess,
  /CONN_REMOTE_ADDR[^\n]*\[[^\]]*\bOR\b/i,
  'origin lock RewriteCond lines must stay AND-chained without [OR]',
);

const originLockEnd = originLockStart + expectedOriginLockLines.length - 1;
const dotfileIdx = rewriteDirectives.indexOf('RewriteRule (^|/)\\. - [F,L]');
const canonicalIdx = rewriteDirectives.indexOf(
  'RewriteCond %{HTTP_HOST} ^www\\.voicedemo\\.pickyour\\.ai$ [NC]',
);
const httpsIdx = rewriteDirectives.indexOf('RewriteCond %{HTTPS} !=on');
const brIdx = rewriteDirectives.indexOf('RewriteCond %{HTTP:Accept-Encoding} \\bbr\\b');

assert.ok(dotfileIdx > originLockEnd, 'dotfile block must remain intact after the origin lock');
assert.ok(canonicalIdx > dotfileIdx, 'canonical host redirect must appear after the origin lock');
assert.ok(httpsIdx > canonicalIdx, 'HTTPS redirect must appear after canonical host redirect');
assert.ok(brIdx > httpsIdx, 'precompressed asset rules must appear after HTTPS redirect');

for (const headerPattern of [
  /Header always set Content-Security-Policy\b/,
  /Header always set X-Content-Type-Options "nosniff"/,
  /Header always set X-Frame-Options "DENY"/,
  /Header always set Referrer-Policy "strict-origin-when-cross-origin"/,
  /Header always set Permissions-Policy\b/,
  /Header always set Cross-Origin-Opener-Policy "same-origin"/,
  /Header always set Cross-Origin-Resource-Policy "same-origin"/,
  /Header always set Strict-Transport-Security "max-age=31536000"/,
  /Header unset X-Powered-By/,
]) {
  assert.match(htaccess, headerPattern, `deploy/.htaccess must keep ${headerPattern}`);
}

const verifyLive = readFileSync(VERIFY_LIVE, 'utf8');
assert.doesNotMatch(
  verifyLive,
  /--resolve\b/,
  'verify-live.sh must verify through Cloudflare Edge and not fall back to --resolve',
);
assert.doesNotMatch(
  verifyLive,
  /\bGODADDY_HOST\b/,
  'verify-live.sh must not read GODADDY_HOST for direct-to-origin fallback',
);
assert.match(
  verifyLive,
  /CF_ACCESS_CLIENT_ID/,
  'verify-live.sh must keep Cloudflare Access service-token verification support',
);
assert.match(
  verifyLive,
  /CF_ACCESS_CLIENT_SECRET/,
  'verify-live.sh must keep Cloudflare Access service-token secret support',
);

// 6. An older commit never replaces a newer one. On 2026-12-22 the deploy of #58 started after the
//    newer #60 was live and put the older build back: jobs start when a runner is free, not in
//    commit order. So each job asks right before its change whether its commit is still the newest.
withTempDir('pyai-newest-', (dir) => {
  // Stands in for GitHub's API: main is at $MAIN, an empty $MAIN is a failed call, and the first
  // $FAILS calls fail.
  const gh = join(dir, 'gh');
  const calls = join(dir, 'calls');
  writeFileSync(
    gh,
    `#!/usr/bin/env bash
echo call >>"${calls}"
[ "$(wc -l <"${calls}")" -gt "$FAILS" ] || exit 1
[ "$*" = "api repos/o/r/git/ref/heads/main --jq .object.sha" ] && [ -n "$MAIN" ] && echo "$MAIN"
`,
  );
  chmodSync(gh, 0o755);
  const ask = (sha, main, fails = 0) => {
    const files = { GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };
    for (const file of [...Object.values(files), calls]) writeFileSync(file, '');
    const { status, stdout } = spawnSync('bash', [NEWEST_COMMIT, sha], {
      env: {
        ...process.env,
        ...files,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_REPOSITORY: 'o/r',
        MAIN: main,
        FAILS: String(fails),
        NEWEST_SLEEP: '0',
      },
      encoding: 'utf8',
    });
    const [output, summary] = Object.values(files).map((file) => readFileSync(file, 'utf8'));
    return { status, stdout, output, summary };
  };
  const same = ask(SHA_A, SHA_A);
  assert.equal(same.status, 0);
  assert.equal(same.output, 'newest=true\n');
  assert.equal(same.summary, '');
  const older = ask(SHA_A, SHA_B);
  assert.equal(older.status, 0, 'a newer commit on main is normal, not a failed run');
  assert.equal(older.output, 'newest=false\n');
  for (const [label, text] of [
    ['stdout notice', older.stdout],
    ['step summary', older.summary],
  ]) {
    assert.match(
      text,
      new RegExp(`skipped because \`?main\`? moved to \`?${SHA_B}\`?`, 'i'),
      `${label} must explain the job skipped because main moved`,
    );
    assert.match(
      text,
      /newer run.*deployment status/i,
      `${label} must direct operators to the newer run for deployment status`,
    );
    assert.match(
      text,
      /fails CI, production stays on the previously deployed version/i,
      `${label} must explain production stays on the previously deployed version if the newer run fails CI`,
    );
    assert.doesNotMatch(
      text,
      /own run deploys it/i,
      `${label} must not assume the newer commit's run succeeded`,
    );
  }
  assert.equal(ask(SHA_A, SHA_A, 2).output, 'newest=true\n', 'a failed read is tried again');
  const unread = ask(SHA_A, '');
  assert.notEqual(unread.status, 0, 'a deploy must stop when main cannot be read');
  assert.equal(unread.output, '');
});

const stepsOf = (id) =>
  deployYml
    .split(/^(?= {2}[\w-]+:$)/m)
    .find((job) => job.startsWith(`  ${id}:\n`))
    .split(/^ {6}- /m)
    .slice(1);

// Static deploy checks main BEFORE uploading AND again before finalizing/activating, keeping
// uploads skipped at either check out of retention and never running prune on skipped runs.
const staticSteps = stepsOf('deploy-static');
const preUploadIdx = staticSteps.findIndex((s) => /^ {8}id: newest_before_upload$/m.test(s));
const downloadIdx = staticSteps.findIndex((s) => /actions\/download-artifact@/.test(s));
const sshIdx = staticSteps.findIndex((s) => /setup-ssh\.sh/.test(s));
const uploadIdx = staticSteps.findIndex((s) => / -- prepare "\$SHA"/.test(s));
const validateStagedIdx = staticSteps.findIndex((s) => / -- validate-staged "\$SHA"/.test(s));
const preActivateIdx = staticSteps.findIndex((s) => /^ {8}id: newest$/m.test(s));
const finalizeIdx = staticSteps.findIndex((s) => / -- finalize "\$SHA"/.test(s));
const activateIdx = staticSteps.findIndex((s) => / -- activate "\$SHA"/.test(s));
const verifyIdx = staticSteps.findIndex((s) => /verify-live\.sh/.test(s));
const discardIdx = staticSteps.findIndex((s) => / -- discard "\$SHA"/.test(s));
const pruneIdx = staticSteps.findIndex((s) => / -- prune 5/.test(s));

assert.ok(preUploadIdx >= 0, 'deploy-static must check main before uploading');
assert.match(staticSteps[preUploadIdx], /newest-commit\.sh/);
assert.ok(
  preUploadIdx < downloadIdx &&
    downloadIdx < sshIdx &&
    sshIdx < uploadIdx &&
    uploadIdx < validateStagedIdx &&
    validateStagedIdx < preActivateIdx,
  'deploy-static must check main before download/SSH/upload/validate-staged and re-check before activation',
);
assert.doesNotMatch(
  staticSteps[uploadIdx],
  / -- finalize\b/,
  'upload step must keep files in staging and not finalize before the pre-activation check',
);
for (let idx = preUploadIdx + 1; idx <= preActivateIdx; idx += 1) {
  assert.match(
    staticSteps[idx],
    /^ {8}if: steps\.newest_before_upload\.outputs\.newest == 'true'$/m,
    'every step between pre-upload check and pre-activation check must be gated on newest_before_upload',
  );
}
assert.match(staticSteps[preActivateIdx], /newest-commit\.sh/);
assert.equal(
  finalizeIdx,
  preActivateIdx + 1,
  'finalize must immediately follow pre-activation check',
);
assert.equal(activateIdx, finalizeIdx + 1, 'activate must immediately follow finalize');
for (const idx of [finalizeIdx, activateIdx, verifyIdx]) {
  assert.match(
    staticSteps[idx],
    /^ {8}if: steps\.newest\.outputs\.newest == 'true'$/m,
    'finalize, activate, and verify must run only when the pre-activation check passes',
  );
}
assert.ok(
  discardIdx > preActivateIdx,
  'deploy-static must discard staged uploads skipped before activation',
);
assert.match(
  staticSteps[discardIdx],
  /^ {8}if: steps\.newest_before_upload\.outputs\.newest == 'true' && steps\.newest\.outputs\.newest == 'false'$/m,
  'discard must run only when upload staged files and the pre-activation check skipped',
);
assert.ok(pruneIdx > activateIdx, 'deploy-static must keep a post-activation prune step');
assert.match(
  staticSteps[pruneIdx],
  /^ {8}if: success\(\) && steps\.activate\.outcome == 'success'$/m,
  'prune must run only after an activation actually succeeded so skipped runs never prune releases',
);

// Worker deploy checks main right before running cf deploy.
const workerSteps = stepsOf('deploy-worker');
const workerDeployIdx = workerSteps.findIndex((step) => /npx cf deploy /.test(step));
assert.match(
  workerSteps[workerDeployIdx - 1],
  /newest-commit\.sh/,
  'deploy-worker must check its commit before going live',
);
assert.match(
  workerSteps[workerDeployIdx],
  /^ {8}if: steps\.newest\.outputs\.newest == 'true'$/m,
  'deploy-worker must go live only with the newest commit on main',
);
assert.doesNotMatch(
  stepsOf('rollback-static').join(''),
  /newest/,
  'a rollback goes back on purpose, so it must not check for the newest commit',
);
// By default a job that joins the queue cancels the one already waiting, even a newer commit's.
assert.equal(
  deployYml.match(/^ {6}queue: max$/gm)?.length,
  deployYml.match(/^ {4}concurrency:$/gm).length,
  'every deploy and rollback job must keep its place in the queue',
);

console.log(
  'deploy: SSH multiplexing, shared host lock ordering, lock-free status, failure-safe Summary, ' +
    `origin lock (${CLOUDFLARE_ORIGIN_LOCK_CIDRS.length} CIDRs), and ${workflowFiles.length} workflow SHA pin checks passed`,
);
