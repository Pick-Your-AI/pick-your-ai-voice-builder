// Checks for the bench peak-load card (app/peak.js): waitText fallback and HTML escaping,
// multi-machine one-node-down failure vs unknown verdicts, and null/empty handling.
// Run: node app/peak.check.mjs
import assert from 'node:assert/strict';

// engine.js imports browser-facing modules that check matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {} });
const { peakView, peakHtml } = await import('./peak.js');
const { applyTurn, initialState, buildContext, parseAction } = await import('./engine.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

function buildMix(actions) {
  let s = initialState();
  for (const a of actions) s = applyTurn(s, parseAction(s, a)).state;
  const c = buildContext(s);
  const fewer = () =>
    buildContext(applyTurn(s, parseAction(s, `set:count:${Number(c.values.count) - 1}`)).state);
  return { c, fewer };
}

check('peakHtml renders waitText when pWait is null and escapes HTML', () => {
  const view = peakView(
    {
      load: {
        peakStreams: 10,
        nodes: 2,
        spare: 0,
        atTarget: {
          tps: 30,
          ttftMs: 500,
          pQueued: null,
          capacityStreams: 6,
          peakStreams: 10,
          fits: true,
        },
        withNodeDown: {
          tps: null,
          ttftMs: null,
          pQueued: null,
          capacityStreams: 0,
          peakStreams: 10,
          fits: false,
        },
      },
    },
    () => null,
  );
  assert.equal(view.peak.pWait, null);
  assert.equal(view.peak.waitText, '4 of 10');
  assert.equal(view.peak.ttft, 0.5);
  const html = peakHtml(view);
  assert.match(
    html,
    /<tr><th scope="row">At peak<\/th><td>30 tok\/s<\/td><td>4 of 10<\/td><td>7\.5 s<\/td><\/tr>/,
  );
  assert.match(
    html,
    /<tr><th scope="row">One node down<\/th><td colspan="3"><b>cannot carry the peak<\/b><\/td><\/tr>/,
  );

  // Memory-only load row (pQueued omitted, fits null, capacity covers peak -> "0 of 10").
  const memView = peakView(
    {
      load: {
        peakStreams: 10,
        nodes: 1,
        spare: 0,
        atTarget: {
          tps: null,
          ttftMs: null,
          capacityStreams: 16,
          peakStreams: 10,
          fits: null,
        },
        withNodeDown: null,
      },
    },
    () => null,
  );
  assert.equal(memView.peak.waitText, '0 of 10');
  const memHtml = peakHtml(memView);
  assert.match(
    memHtml,
    /<tr><th scope="row">At peak<\/th><td>\?<\/td><td>0 of 10<\/td><td>\?<\/td><\/tr>/,
  );
  assert.match(
    memHtml,
    /<tr><th scope="row">One node down<\/th><td>—<\/td><td>—<\/td><td>—<\/td><\/tr>/,
  );

  // Explicit pWait takes precedence over waitText; untrusted waitText is escaped; blank falls back to ?.
  const escaped = peakHtml({
    title: 'Test <peak>',
    note: 'Note & details',
    peak: {
      tps: 30,
      ttft: 0.5,
      pWait: null,
      waitText: '<img src=x onerror=alert(1)> & "4"',
      fits: true,
      outputTokens: 211,
    },
    down: {
      tps: 30,
      ttft: 0.5,
      pWait: 0,
      waitText: 'ignored',
      fits: true,
      outputTokens: 211,
    },
  });
  assert.ok(!escaped.includes('<img'), 'waitText must be HTML-escaped');
  assert.ok(escaped.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &quot;4&quot;'));
  assert.match(escaped, /<tr><th scope="row">One node down<\/th><td>30 tok\/s<\/td><td>0%<\/td>/);

  const blank = peakHtml({
    title: 'Blank waitText',
    note: '',
    peak: { tps: 30, ttft: 0, pWait: null, waitText: '   ', fits: true, outputTokens: 211 },
  });
  assert.match(blank, /<tr><th scope="row">At peak<\/th><td>30 tok\/s<\/td><td>\?<\/td>/);
  assert.ok(!blank.includes('One node down'), 'undefined down omits the second row');
  assert.equal(peakHtml(null), '');
});

check('peakView load row guards non-finite numbers cleanly', () => {
  const view = peakView(
    {
      load: {
        peakStreams: 10,
        nodes: 2,
        spare: 0,
        atTarget: {
          tps: 30,
          ttftSeconds: Number.NaN,
          ttftMs: 500,
          pQueued: Number.NaN,
          capacityStreams: 6,
          peakStreams: 10,
          fits: true,
        },
        withNodeDown: {
          tps: 20,
          ttftSeconds: null,
          pQueued: Number.NaN,
          capacityStreams: Number.NaN,
          peakStreams: 10,
          fits: null,
        },
      },
    },
    () => null,
  );
  assert.equal(view.peak.ttft, 0.5);
  assert.equal(view.peak.pWait, null);
  assert.equal(view.peak.waitText, '4 of 10');
  assert.equal(view.down.waitText, null);
  const html = peakHtml(view);
  assert.match(html, /<td>4 of 10<\/td><td>7\.5 s<\/td>/);
  assert.match(html, /<tr><th scope="row">One node down<\/th><td>20 tok\/s<\/td><td>\?<\/td>/);
});

check('multi-machine mix renders "cannot carry the peak" when one node down fails', () => {
  // Unified memory: 2x Mac mini M5 Pro carries 40 chat users on Qwen 3.5 27B; 1 machine overflows memory.
  const mini = buildMix([
    'set:model:q27',
    'set:hw:minim5pro',
    'set:count:2',
    'set:recipe:UD-Q4_K_M',
    'set:engine:llamacpp',
    'set:ctx:32768',
    'set:usage:chat',
    'set:users@d0:40',
  ]);
  assert.equal(mini.c.mix.fit, 'yes');
  assert.equal(mini.fewer().mix.fit, 'no');
  const miniView = peakView(mini.c, mini.fewer);
  assert.equal(miniView.peak.fits, true);
  assert.equal(miniView.down.fits, false);
  assert.equal(miniView.down.tps, null);
  const miniHtml = peakHtml(miniView);
  assert.match(miniHtml, /<tr><th scope="row">At peak<\/th><td>[\d.]+ tok\/s<\/td>/);
  assert.match(
    miniHtml,
    /<tr><th scope="row">One node down<\/th><td colspan="3"><b>cannot carry the peak<\/b><\/td><\/tr>/,
  );

  // Dedicated GPU server: 2x RTX PRO server carries 500 chat users; 1 machine fails (mix.fit === 'no').
  const server = buildMix([
    'set:model:q27',
    'set:hw:rtxproserver',
    'set:ram:128',
    'set:count:2',
    'set:recipe:UD-Q4_K_M',
    'set:engine:llamacpp',
    'set:ctx:32768',
    'set:usage:chat',
    'set:users@d0:500',
  ]);
  assert.equal(server.c.mix.fit, 'yes');
  assert.equal(server.fewer().mix.fit, 'no');
  const serverView = peakView(server.c, server.fewer);
  assert.equal(serverView.down.fits, false);
  assert.match(
    peakHtml(serverView),
    /<tr><th scope="row">One node down<\/th><td colspan="3"><b>cannot carry the peak<\/b><\/td><\/tr>/,
  );
});

check('multi-machine mix keeps one-node-down metrics when it fits and ? when unknown', () => {
  // Fits with one node down: 2x RTX PRO server on vLLM with 500 users still fits on 1 machine.
  const fits = buildMix([
    'set:model:q27',
    'set:hw:rtxproserver',
    'set:count:2',
    'set:recipe:UD-Q4_K_M',
    'set:engine:vllm',
    'set:ctx:32768',
    'set:usage:chat',
    'set:users@d0:500',
  ]);
  assert.equal(fits.fewer().mix.fit, 'yes');
  const fitsView = peakView(fits.c, fits.fewer);
  assert.equal(fitsView.peak.fits, true);
  assert.equal(fitsView.down.fits, true);
  assert.ok(fitsView.down.tps > 0);
  assert.match(
    peakHtml(fitsView),
    /<tr><th scope="row">One node down<\/th><td>[\d.]+ tok\/s<\/td><td>\d+%<\/td><td>[\d.]+ s<\/td><\/tr>/,
  );

  // Unknown with one node down: 2x DGX Station spills to system RAM on 1 machine (mix.fit === 'unknown').
  // Must stay unknown (?, ?, ?) rather than claiming "cannot carry the peak".
  const unknown = buildMix([
    'set:model:q27',
    'set:hw:dgxstation',
    'set:count:2',
    'set:recipe:UD-Q4_K_M',
    'set:engine:llamacpp',
    'set:ctx:32768',
    'set:usage:chat',
    'set:users@d0:1000',
  ]);
  assert.equal(unknown.c.mix.fit, 'yes');
  assert.equal(unknown.fewer().mix.fit, 'unknown');
  const unknownView = peakView(unknown.c, unknown.fewer);
  assert.equal(unknownView.down.fits, null);
  assert.equal(unknownView.down.tps, null);
  assert.match(
    peakHtml(unknownView),
    /<tr><th scope="row">One node down<\/th><td>\?<\/td><td>\?<\/td><td>\?<\/td><\/tr>/,
  );
});

check('multi-machine mix handles synthetic invalid, nofit, and null fewer contexts', () => {
  const base = {
    mix: { fit: 'yes', machine: { machines: 2 } },
    values: { count: 2 },
    deployments: [
      {
        focused: true,
        name: 'Test Model',
        users: 20,
        tps: 40,
        status: 'known',
        profile: { label: 'chat', outputTokens: 200 },
        result: {
          ttftSeconds: 0.5,
          pQueued: 0.1,
          streams: { p95: 4, perMachine: { p95: 2 } },
          slots: 4,
        },
      },
    ],
  };

  // mix.fit === 'no' with empty/invalid deployment result still yields fits: false.
  const failed = peakView(base, () => ({
    mix: { fit: 'no' },
    deployments: [{ focused: true, tps: null, status: 'invalid', result: null }],
  }));
  assert.equal(failed.down.fits, false);
  assert.match(peakHtml(failed), /<b>cannot carry the peak<\/b>/);

  // status === 'nofit' without mix field also yields fits: false.
  const nofit = peakView(base, () => ({
    deployments: [{ focused: true, tps: null, status: 'nofit' }],
  }));
  assert.equal(nofit.down.fits, false);
  assert.match(peakHtml(nofit), /<b>cannot carry the peak<\/b>/);

  // Missing fewer context stays unknown (fits: null), never fabricating a failure.
  const missing = peakView(base, () => null);
  assert.equal(missing.down.fits, null);
  assert.match(
    peakHtml(missing),
    /<tr><th scope="row">One node down<\/th><td>\?<\/td><td>\?<\/td><td>\?<\/td><\/tr>/,
  );

  // count <= 1 does not invoke fewer() or render a one-node-down row.
  let called = false;
  const oneCount = peakView({ ...base, values: { count: 1 } }, () => {
    called = true;
    return null;
  });
  assert.equal(called, false);
  assert.equal(oneCount.down, undefined);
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
console.log('\nall peak checks passed');
