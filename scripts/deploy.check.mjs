#!/usr/bin/env node
// Offline checks for the GoDaddy static deploy scripts and GitHub Actions deploy/Pin invariants.
// Needs no secrets, no keys, and no network.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SETUP_SSH = join(ROOT, 'scripts/deploy/setup-ssh.sh');
const REMOTE_RELEASE = join(ROOT, 'scripts/deploy/remote-release.sh');
const VERIFY_LIVE = join(ROOT, 'scripts/deploy/verify-live.sh');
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
for (const script of [SETUP_SSH, REMOTE_RELEASE, VERIFY_LIVE]) {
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
    const badShaRun = spawnRemoteRelease(home, ['prepare', 'not-a-sha']);
    const badSha = await Promise.race([
      badShaRun.done,
      sleep(3000).then(() => {
        badShaRun.child.kill('SIGKILL');
        throw new Error('invalid SHA blocked while host lock was held');
      }),
    ]);
    assert.notEqual(badSha.code, 0);
    assert.match(badSha.stderr, /expected a full 40-char commit sha/);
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

  // 3f. Full release lifecycle: finalize -> validate -> activate -> status -> prune.
  const extraEnv = {};
  if (!hasCommand('rsync')) {
    const stubBin = join(home, 'stub-bin');
    makeRsyncStub(stubBin);
    extraEnv.PATH = `${stubBin}:${process.env.PATH}`;
  }
  populateValidRelease(join(releasesDir, `.incoming-${SHA_A}`), SHA_A);
  const fin = await spawnRemoteRelease(home, ['finalize', SHA_A], extraEnv).done;
  assert.equal(fin.code, 0, fin.stderr);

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
  /if \[ "\$JOB_STATUS" = "success" \]; then[\s\S]*ssh pyai-voicedemo 'bash -s' -- status < scripts\/deploy\/remote-release\.sh/,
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

console.log(
  'deploy: SSH multiplexing, shared host lock ordering, lock-free status, failure-safe Summary, ' +
    `and ${workflowFiles.length} workflow SHA pin checks passed`,
);
