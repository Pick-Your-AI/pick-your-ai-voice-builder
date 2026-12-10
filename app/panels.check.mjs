// Checks for the side panels' one-job layout: simple mode shows the essentials (the gauge's
// verdict, one launch command, a share link, 3–4 popover facts) and puts the rest behind
// Advanced; long panels page instead of scrolling. Run: node app/panels.check.mjs
import assert from 'node:assert/strict';
import catalog from './catalog.json' with { type: 'json' };
import { capacityOf } from './capacity.js';
import { pageBlocks } from './pager.js';

// gauge.js and lab.js read the browser's media queries at load; give them a stub.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
const { figuresOf } = await import('./providers.js');
const { fitVerdict } = await import('./verdict.js');
const { launchHtml, launchCommands, shareHtml } = await import('./lab.js');
const { peakView, peakHtml } = await import('./peak.js');
const { essentialLines, popoverLines, priceText } = await import('./popover-facts.js');
const { applyTurn, initialState, context, buildContext, parseAction } = await import('./engine.js');
const { SLOT } = await import('./domain.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const A = catalog.assumptions;

check('pages: blocks fill a page in order, a heading moves on with its block', () => {
  assert.deepEqual(pageBlocks([{ h: 100 }, { h: 100 }, { h: 100 }], 250), [0, 0, 1]);
  // A heading that would end a page goes to the next one with the block it heads.
  assert.deepEqual(pageBlocks([{ h: 100 }, { h: 40, keepNext: true }, { h: 100 }], 200), [0, 1, 1]);
  // A block taller than a page gets a page of its own; hidden blocks (h 0) never open a page.
  assert.deepEqual(pageBlocks([{ h: 50 }, { h: 400 }, { h: 0 }, { h: 50 }], 200), [0, 1, 1, 2]);
  assert.deepEqual(pageBlocks([{ h: 0 }, { h: 10 }], 5), [0, 0]);
});

check('gauge verdict: fits, tight (system RAM or no headroom), does not fit, unknown', () => {
  const base = { contextTokens: 32768, concurrency: 1 };
  const fits = capacityOf({
    ...base,
    modelId: 'gptoss20',
    recipe: 'MXFP4 (gguf)',
    hwId: 'desktop5090',
    engineId: 'llamacpp',
    ram: 64,
  });
  assert.equal(
    fitVerdict(
      figuresOf({
        ...base,
        modelId: 'gptoss20',
        recipe: 'MXFP4 (gguf)',
        hwId: 'desktop5090',
        engineId: 'llamacpp',
        ram: 64,
      }),
    ).key,
    'fits',
  );
  assert.equal(fitVerdict(fits).text, 'Likely fits (est.)');
  // Part of the model in system RAM: tight, said in words.
  const spill = { ...fits, memory: { ...fits.memory, offloadedGb: 4 } };
  assert.deepEqual(
    [fitVerdict(spill).key, fitVerdict(spill).text],
    ['tight', 'Likely fits, part in RAM (est.)'],
  );
  // In memory, but with less than the pick headroom of the usable memory left free.
  const room = fits.memory.poolGb ?? fits.memory.capacityGb;
  const full = {
    ...fits,
    memory: { ...fits.memory, offloadedGb: 0, usedGb: room * (1 - A.pickHeadroom / 2) },
  };
  assert.equal(fitVerdict(full).key, 'tight');
  assert.equal(fitVerdict({ fits: false, reasonCode: 'too_big' }).key, 'no');
  assert.equal(fitVerdict({ fits: false, reasonCode: 'kv_unknown' }).key, 'unknown');
  assert.equal(fitVerdict(null).key, 'unknown');
  // Never colour alone: every verdict has an icon and words.
  for (const r of [fits, spill, null, { fits: false, reasonCode: 'too_big' }])
    assert.ok(fitVerdict(r).icon && fitVerdict(r).text);
});

check('run it: one command for the chosen engine in simple mode, the others in advanced', () => {
  const values = { ctx: 32768, concurrency: 1 };
  const r = capacityOf({
    modelId: 'gptoss20',
    recipe: 'MXFP4 (gguf)',
    hwId: 'desktop5090',
    engineId: 'ollama',
    ram: 64,
    contextTokens: 32768,
    concurrency: 1,
  });
  const cmds = launchCommands(r, values);
  assert.ok(cmds.length > 1, 'several engines run this version');
  assert.equal(cmds[0].id, 'ollama', 'the chosen engine first');
  const html = launchHtml({ r, values });
  // Blocks shown in simple mode: everything not marked vb-adv.
  const simple = html
    .split(/(?=<(?:h3|div|p|ul) )/)
    .filter((b) => !/class="[^"]*\bvb-adv\b/.test(b.slice(0, b.indexOf('>'))));
  const codes = simple.filter((b) => b.startsWith('<div class="lab-code'));
  assert.equal(codes.length, 1, 'one command with its Copy button');
  assert.match(codes[0], /ollama serve/);
  assert.match(codes[0], /data-copy="0"/);
  // Every other engine's command is there for advanced mode.
  for (const c of cmds.slice(1)) assert.ok(html.includes(`>${c.title}`), c.title);
  assert.equal((html.match(/data-copy="/g) ?? []).length, cmds.length);
});

// What a pasted command may start with: the engines' own tools and the shell words they use.
const SHELL_STARTS = new Set([
  'hf',
  'cat',
  'ollama',
  'until',
  'for',
  'do',
  'done',
  'llama-server',
  'vllm',
  'uv',
  'mlx_lm.server',
  'lms',
]);
/**
 * A command block as a shell reads it: heredoc bodies (file contents) dropped, continued lines
 * joined; then each command's first word after VAR=value assignments. Throws on an unclosed
 * heredoc.
 */
function shellCommands(code) {
  const out = [];
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const doc = /<<-?\s*'?(\w+)'?/.exec(line);
    if (doc) {
      const end = lines.findIndex((l, j) => j > i && l.trim() === doc[1]);
      assert.ok(end > i, `heredoc ${doc[1]} is closed`);
      out.push(line);
      i = end;
      continue;
    }
    while (/\\$/.test(line) && i + 1 < lines.length)
      line = `${line.slice(0, -1)} ${lines[++i].trim()}`;
    for (const part of line.split(/;|&&|\|\|/)) {
      const words = part.trim().split(/\s+/).filter(Boolean);
      while (words.length && /^[A-Z_][A-Z0-9_]*=/.test(words[0])) words.shift();
      if (words.length && !words[0].startsWith('#')) out.push(words[0]);
    }
  }
  return out.filter((w) => !w.includes('<<'));
}

check(
  'run it: every engine command parses as shell; file contents only inside a heredoc (D-2)',
  () => {
    const cases = [
      ['gptoss20', 'MXFP4 (gguf)', 'desktop5090', 'ollama'],
      ['q36', 'BF16', 'desktop5090', 'ollama'],
      ['q36', 'UD-Q4_K_M (gguf)', 'desktop4090x2', 'llamacpp'],
    ];
    let ran = 0;
    for (const [modelId, recipe, hwId, engineId] of cases) {
      const r = capacityOf({
        modelId,
        recipe,
        hwId,
        engineId,
        ram: 64,
        contextTokens: 32768,
        concurrency: 4,
      });
      if (!r) continue;
      for (const c of launchCommands(r, { ctx: 32768, concurrency: 4 })) {
        ran++;
        for (const w of shellCommands(c.code))
          assert.ok(SHELL_STARTS.has(w), `${c.id}: "${w}" is not a shell command:\n${c.code}`);
        if (c.id === 'ollama') {
          // The Modelfile is written before it is used, and the server answers before create.
          assert.match(c.code, /cat > Modelfile <<'EOF'\nFROM \S+\nPARAMETER num_ctx \d+\nEOF\n/);
          assert.ok(c.code.indexOf('ollama serve') < c.code.indexOf('until ollama list'));
          assert.ok(c.code.indexOf('until ollama list') < c.code.indexOf('ollama create'));
        }
      }
    }
    assert.ok(ran >= 3, 'commands were built');
  },
);

check('share: the link is the one job; the JSON is advanced', () => {
  const html = shareHtml({ share: { url: 'http://x/#b=1', json: '{}', count: 3 } });
  assert.match(html, /data-copyurl/);
  assert.match(html, /<div class="lab-acts vb-adv"><button[^>]*data-json="download"/);
  assert.doesNotMatch(html, /<details/, 'no disclosure that grows into a scroll box');
});

check(
  'popovers: memory, speed (est.), price with its source and fit first; the rest advanced',
  () => {
    let s = initialState();
    // Gemma 4 26B's suggested version runs on several engines here; a version only one engine
    // runs (gpt-oss's MXFP4 safetensors, vLLM alone since D-1) has one speed, no range.
    s = applyTurn(s, [{ type: 'set', slot: 'model', value: 'gemma26' }]).state;
    const c = context(s);
    const itemOf = (slotId, value) =>
      SLOT(slotId)
        .options(c)
        .find((o) => String(o.value) === String(value))?.item ?? null;
    const item = itemOf('hw', 'desktop5090');
    const key = essentialLines('hw', item);
    assert.deepEqual(
      key.map((l) => l.split(':')[0]),
      ['Memory', 'Speed', 'Fit', 'Price'],
    );
    // No engine said yet: the speed spans the engines that run it here (the plan names one).
    assert.match(key[1], /^Speed: ~\d+–\d+ tok\/s \(est\.\)$/);
    assert.equal(key[3], `Price: ${priceText(item.price)}`);
    assert.match(priceText(item.price), /^\$1,999, graphics card only \(nvidianews\.nvidia\.com, /);
    assert.equal(priceText(null), 'unknown', 'no price data is unknown, never "not public"');
    const lines = popoverLines('hw:desktop5090', c, itemOf);
    assert.deepEqual(lines.slice(0, 4), key, 'essentials first, unmarked');
    const adv = lines.slice(4);
    assert.ok(adv.length > 3 && adv.every((l) => l.tone === 'adv'), 'the full sheet is advanced');
    assert.ok(adv.some((l) => /^Bandwidth: /.test(l.text)));
    // No machine yet: no invented speed or fit for a model, only what is known.
    const bare = essentialLines('model', itemOf('model', 'gptoss20'));
    assert.ok(bare.length >= 1 && bare.every((l) => !/Speed/.test(l)));
  },
);

check('peak card: hidden whenever the mix has no per-user speed', () => {
  const build = (recipe, engine) => {
    let s = initialState();
    for (const a of [
      'set:model:q27',
      'set:hw:desktop5090',
      'set:ram:64',
      `set:recipe:${recipe}`,
      `set:engine:${engine}`,
      'set:ctx:32768',
      'set:usage:chat',
      'set:users@d0:2',
    ])
      s = applyTurn(s, parseAction(s, a)).state;
    return buildContext(s);
  };
  // The 8-bit GGUF spills into system RAM at 32K (Ollama runs GGUF only, D-1): the load model
  // cannot estimate the mix.
  const spilled = build('Q8_0', 'ollama');
  assert.equal(spilled.mixUnknown, 'offload');
  assert.equal(
    peakView(spilled, () => null),
    null,
    'no card quoting a speed for an unknown mix',
  );
  // A 4-bit version stays in GPU memory: the card shows its per-user speed and reply time.
  const fits = build('UD-Q4_K_M', 'llamacpp');
  assert.equal(fits.mixUnknown, null);
  const p = peakView(fits, () => null);
  assert.ok(p && p.peak.tps > 0 && p.down === undefined);
  assert.match(peakHtml(p), /<th scope="row">At peak<\/th><td>[\d.]+ tok\/s<\/td>/);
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
console.log('\nall panel checks passed');
