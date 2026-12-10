// Run it works on the visitor's system (r9 D-10): llama.cpp and Ollama come with a PowerShell
// version free of bash-only syntax, vLLM says it needs Linux or WSL and MLX macOS, and the
// visitor's system is offered first, its command shown and copied.
// Run: node app/runit.check.mjs
import assert from 'node:assert/strict';
import { capacityOf } from './capacity.js';

// lab.js reads the browser's media queries at load; give it a stub.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
const { launchCommands, launchHtml, shellCode } = await import('./lab.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// Builds that between them reach every engine, one GPU and several.
const CASES = [
  ['gptoss20', 'MXFP4 (gguf)', 'desktop5090', 'ollama', {}],
  ['q36', 'UD-Q4_K_M', 'desktop4090', 'llamacpp', { count: 2, split: 'data' }],
  ['q36', 'UD-Q4_K_M', 'desktop4090', 'llamacpp', { count: 2 }],
  ['q36', 'BF16', 'desktop5090', 'vllm', {}],
  ['q36', '4bit', 'm5max', 'mlx', {}],
  ['q36', 'UD-Q4_K_M', 'm5max', 'lmstudio', {}],
];
const commands = [];
const UNESC = { '#39': "'", gt: '>', lt: '<', quot: '"', amp: '&' };
for (const [modelId, recipe, hwId, engineId, extra] of CASES) {
  const values = { ctx: 32768, concurrency: 4, kv: 'q8_0', ...extra };
  const r = capacityOf({
    modelId,
    recipe,
    hwId,
    engineId,
    ram: 64,
    count: extra.count ?? 1,
    split: extra.split,
    contextTokens: 32768,
    concurrency: 4,
  });
  if (r) commands.push(...launchCommands(r, values).map((c) => ({ c, r, values })));
}

// What only bash or zsh reads: a heredoc, a trailing & or \, /dev/null, until/do/done, $((…)),
// and VAR=value before a command.
const BASH_ONLY = [
  [/<</, 'a heredoc'],
  [/&\s*$/m, 'a trailing &'],
  [/\\$/m, 'a trailing backslash'],
  [/\/dev\/null/, '/dev/null'],
  [/^\s*(until|done)\b|;\s*do\b/m, 'until/do/done'],
  [/\$\(\(/, '$((…))'],
  [/^\s*[A-Z_][A-Z0-9_]*=/m, 'VAR=value before a command'],
];
// What a pasted PowerShell block may start a statement with.
const PS_STARTS = new Set([
  'llama-server',
  'ollama',
  'foreach',
  '$env:CUDA_VISIBLE_DEVICES',
  '$env:OLLAMA_NUM_PARALLEL',
  '$env:OLLAMA_CONTEXT_LENGTH',
  '$env:OLLAMA_KV_CACHE_TYPE',
  '$env:OLLAMA_FLASH_ATTENTION',
  'Start-Process',
  'do',
  "@'",
  '}',
]);

check('llama.cpp and Ollama: a PowerShell version with no bash-only syntax', () => {
  const ids = new Set();
  for (const { c } of commands.filter(({ c }) => c.id === 'llamacpp' || c.id === 'ollama')) {
    ids.add(c.id);
    assert.ok(c.ps, `${c.id} has a PowerShell version`);
    // The here-string body is the Modelfile, not commands.
    const body = c.ps.replace(/@'\n[\s\S]*?\n'@/g, "@'");
    for (const [re, what] of BASH_ONLY) assert.doesNotMatch(body, re, `${c.id}: ${what}\n${c.ps}`);
    // Continued lines join (a backtick at the end); each statement starts with a known word.
    for (const line of body.replace(/ `\n\s*/g, ' ').split('\n')) {
      const word = line.trim().split(/\s+/)[0];
      if (word) assert.ok(PS_STARTS.has(word), `${c.id}: "${word}" starts a line:\n${c.ps}`);
    }
    // The same build: the same file, context and sessions as the bash version.
    for (const m of c.code.matchAll(/(?:-hf|FROM) (\S+)|-c (\d+)|--parallel (\d+)|num_ctx (\d+)/g))
      assert.ok(c.ps.includes(m[0]), `${c.id}: PowerShell keeps "${m[0]}"\n${c.ps}`);
    assert.match(c.runsOn, /macOS/);
  }
  assert.deepEqual([...ids].sort(), ['llamacpp', 'ollama'], 'both engines were built');
  // One copy per GPU: each in the background on its own port, as the bash loop does.
  const perGpu = commands.find(({ c }) => c.id === 'llamacpp' && /^for i/.test(c.code));
  assert.ok(perGpu, 'a copy-per-GPU build');
  assert.match(perGpu.c.ps, /^foreach \(\$i in 0, 1\)/);
  assert.match(perGpu.c.ps, /Start-Process llama-server -NoNewWindow/);
  assert.match(perGpu.c.ps, /--port \$\(\d+ \+ \$i\)"/);
});

check('vLLM says Linux or WSL, MLX macOS; neither offers a PowerShell version', () => {
  const vllm = commands.find(({ c }) => c.id === 'vllm');
  const mlx = commands.find(({ c }) => c.id === 'mlx');
  assert.ok(vllm && mlx, 'both engines were built');
  assert.equal(vllm.c.ps, null);
  assert.match(vllm.c.runsOn, /Linux/);
  assert.match(vllm.c.runsOn, /WSL/);
  assert.equal(mlx.c.ps, null);
  assert.match(mlx.c.runsOn, /^macOS/);
  for (const { c, r, values } of [vllm, mlx]) {
    const at = launchCommands(r, values).findIndex((x) => x.id === c.id);
    const html = launchHtml({ r, values }, at, 'windows', 'windows');
    assert.ok(html.includes(`For ${c.runsOn}.`), `${c.id} names where it runs`);
    assert.doesNotMatch(html, /Paste this into PowerShell/, `${c.id}: no PowerShell lead`);
  }
});

check("the visitor's system first: its button pressed, its command shown and copied", () => {
  const { c, r, values } = commands.find(({ c }) => c.id === 'ollama' && c.chosen);
  for (const mine of ['windows', 'posix']) {
    const html = launchHtml({ r, values }, 0, mine, mine);
    const first =
      /<div class="lab-tabs" role="group" aria-label="Your system"[^>]*>(.*?)<\/div>/.exec(html);
    assert.ok(first, 'the system row shows in simple mode');
    const buttons = [...first[1].matchAll(/data-shell="(\w+)" aria-pressed="(\w+)"/g)];
    assert.deepEqual(
      buttons.map((b) => b[1]),
      mine === 'windows' ? ['windows', 'posix'] : ['posix', 'windows'],
    );
    assert.equal(buttons[0][2], 'true', 'its own system pressed');
    // The command's lines are blocks of their own (lab.js codeLines): their text is the command.
    const code = /<pre[^>]*><code[^>]*>([\s\S]*?)<\/code>/
      .exec(html)[1]
      .replace(/<\/?span[^>]*>/g, '');
    const want = shellCode(c, mine);
    const text = code.replace(/&(#39|gt|lt|quot|amp);/g, (_, e) => UNESC[e]);
    assert.equal(text, want);
    assert.equal(want, mine === 'windows' ? c.ps : c.code);
    assert.match(html, mine === 'windows' ? /Paste this into PowerShell/ : /into a terminal/);
  }
  // Another system picked by hand: its command, the visitor's still first.
  const other = launchHtml({ r, values }, 0, 'posix', 'windows');
  assert.match(
    other,
    /data-shell="windows" aria-pressed="false">[^<]*<\/button><button[^>]*data-shell="posix" aria-pressed="true"/,
  );
  assert.ok(other.includes('ollama serve &gt; ollama.log'));
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n${e.stack}`);
  }
}
if (failed) process.exit(1);
console.log('\nall Run it checks passed');
