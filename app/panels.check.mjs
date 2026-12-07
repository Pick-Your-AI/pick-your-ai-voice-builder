// Checks for the side panels' one-job layout: simple mode shows the essentials (the gauge's
// verdict, one launch command, a share link, 3–4 popover facts) and puts the rest behind
// Advanced; long panels page instead of scrolling. Run: node app/panels.check.mjs
import assert from 'node:assert/strict';
import catalog from './catalog.json' with { type: 'json' };
import { capacityOf } from './capacity.js';
import { pageBlocks } from './pager.js';

// gauge.js and lab.js read the browser's media queries at load; give them a stub.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
const { fitVerdict, withStartSpeed } = await import('./gauge.js');
const { launchHtml, launchCommands, shareHtml } = await import('./lab.js');
const { essentialLines, popoverLines, priceText } = await import('./popover-facts.js');
const { applyTurn, initialState, context } = await import('./engine.js');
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
  assert.equal(fitVerdict(withStartSpeed(fits, base)).key, 'fits');
  assert.equal(fitVerdict(fits).text, 'Fits');
  // Part of the model in system RAM: tight, said in words.
  const spill = { ...fits, memory: { ...fits.memory, offloadedGb: 4 } };
  assert.deepEqual(
    [fitVerdict(spill).key, fitVerdict(spill).text],
    ['tight', 'Tight: part in system RAM'],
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
    s = applyTurn(s, [{ type: 'set', slot: 'model', value: 'gptoss20' }]).state;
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
    assert.match(key[1], /^Speed: ~\d+ tok\/s \(est\.\)$/);
    assert.equal(key[3], `Price: ${priceText(item.price)}`);
    assert.match(priceText(item.price), /^\$1,999, graphics card only \(nvidianews\.nvidia\.com, /);
    assert.equal(priceText(null), 'not public');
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
