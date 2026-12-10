// Advice checks for the rehearsal audit (engine, recipe, hybrid hardware, plan licence reasons).
// Run: node app/advice.check.mjs
import assert from 'node:assert/strict';

// Browser-free stub: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { deriveContext, isServerClass } = await import('./providers.js');
const { SLOT, makeContext } = await import('./domain.js');
const { addableHardware } = await import('./compare.js');
const catalog = (await import('./catalog.json', { with: { type: 'json' } })).default;

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const close = (a, b) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

check('a recipe speed-up claim compares both versions at a conversation start', () => {
  const c = makeContext({ model: 'q122', hw: 'rtxproserver', ctx: 32768, concurrency: 64 });
  const rows = SLOT('recipe').options(c);
  const pick = rows.find((o) => o.item.tag === 'suggested');
  const best = rows.find((o) => o.item.tag === 'best');
  assert.equal(pick.item.bestWhy, 'full_faster');
  assert.ok(close(pick.item.bestFromTps, best.item.tps), 'the larger version at its start too');
  assert.ok(close(pick.item.bestSpeedup, pick.item.tps / best.item.tps), 'the tiles ratio');
});

check('asked for chat, the engine suggested has a chat window of its own', () => {
  const c = makeContext({
    model: 'q35b',
    hw: 'dgxspark',
    ctx: 32768,
    recipe: 'Q8_0',
    usage: 'chat',
  });
  const picked = SLOT('engine')
    .options(c)
    .filter((o) => o.recommended);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].item.chatHere, true, `${picked[0].value} has no chat window`);
});

check('a reason names an API only for an engine that has one; a phone offers no API use', () => {
  const values = { model: 'gemmae2', hw: 's26ultra', ctx: 8192, recipe: 'QAT Q4_0' };
  for (const usage of [undefined, 'chat']) {
    const c = makeContext({ ...values, ...(usage ? { usage } : {}) });
    const pick = SLOT('engine')
      .options(c)
      .find((o) => o.recommended);
    assert.equal(pick.value, 'pocketpal');
    assert.equal(pick.item.api, null);
    assert.doesNotMatch(pick.because, /API/);
  }
  const api = SLOT('usage')
    .options(makeContext(values))
    .find((o) => o.value === 'api');
  assert.match(api.disabled ?? '', /API/, 'no phone app has one: asked first, it is refused');
});

check('a server leg is suggested a machine that stays put, not a laptop', () => {
  const c = makeContext({
    org: 'company',
    model: 'gptoss120',
    route: 'hybrid',
    legs: 'own_server.restricted.30+model_api.public.70',
    concurrency: 16,
    peakConcurrency: 16,
  });
  const pick = SLOT('hw')
    .options(c)
    .find((o) => o.recommended);
  assert.notEqual(pick.item.drawing, 'laptop', `${pick.value} is a laptop`);
  assert.ok(['server_value', 'servers_unpriced'].includes(pick.item.suggestedWhy), pick.value);
});

check('"Add a machine" offers personal machines beside a Mac, servers beside a server', () => {
  const ids = (shown, server) =>
    addableHardware(catalog.hardware, new Set(shown), server).map((h) => h.id);
  const personal = ids(['m5max'], false);
  assert.ok(personal.length && !personal.includes('hgxrubin'));
  assert.ok(personal.every((id) => !isServerClass(catalog.hardware.find((h) => h.id === id))));
  assert.ok(
    ids(['hgxh200'], true).every((id) => isServerClass(catalog.hardware.find((h) => h.id === id))),
  );
});

check('rebuilding a plan as an expert does not rewrite the novice answer', () => {
  const values = { route: 'assistant_app', model: 'q122', org: 'me', device: 'phone', seats: 1 };
  const novice = deriveContext(values, 2, 0, 0, { newcomer: true });
  const card = novice.shortlist[0];
  assert.equal(card.license, null);
  const expert = deriveContext(values, 2, 0, 0, { newcomer: false });
  assert.notEqual(expert.shortlist[0].license, null, 'an expert is told the licence');
  assert.equal(card.license, null, 'the novice card is untouched');
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
