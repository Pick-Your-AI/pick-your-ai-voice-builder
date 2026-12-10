// Speed, advice and memory checks for the rehearsal audit. Run: node app/speed.check.mjs
// Each drives the figure a screen shows (the dial's and comparison's `measure`, the option lists,
// the finished build's summary), with the audit's own reproductions.
import assert from 'node:assert/strict';
import { initialState, applyTurn, narrate } from './engine.js';
import { fmtGb, fmtTps } from './units.js';

// Browser-free stub: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { deriveContext, CATALOG } = await import('./providers.js');
const { SLOT, completeView, makeContext } = await import('./domain.js');
const { measure } = await import('./compare.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const close = (a, b) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const built = (values) =>
  deriveContext(
    Object.entries(values).reduce(
      (s, [slot, value]) => applyTurn(s, [{ type: 'set', slot, value }]).state,
      initialState(),
    ).values,
  );

// One RTX PRO Server (8 GPUs in one chassis), Qwen3.5 122B FP8 on vLLM, 64 sessions.
const BOX = {
  model: 'q122',
  hw: 'rtxproserver',
  ctx: 32768,
  recipe: 'FP8',
  engine: 'vllm',
  concurrency: 64,
};

check('one server shows per-session speed at its sessions, one chat alone said as that', () => {
  const unset = built(BOX);
  const set = built({ ...BOX, users: 50 });
  // The dial, the comparison and the sheet read the build's figures (providers.js figuresOf).
  const dial = measure(unset).r.perStreamTps;
  assert.ok(
    close(dial, unset.figures.perStreamTps),
    `dial ${dial} vs ${unset.figures.perStreamTps}`,
  );
  assert.equal(unset.figures.speedKey, 'many');
  // One chat alone is the "at the start" figure every row and the reply quote.
  assert.ok(close(unset.figures.aloneTps, unset.headline.tps));
  assert.ok(dial < unset.figures.aloneTps, 'all sessions busy is slower than one alone');
  // Users stated: the load model's per-user speed is the headline, one chat alone beside it.
  const mixed = measure(set).r;
  assert.equal(mixed.speedKey, 'busy');
  // The plan's speed line reads the context's figures: the mix's, as the dial does.
  assert.equal(set.figures.speedKey, 'busy');
  assert.ok(close(set.figures.perStreamTps, mixed.perStreamTps));
  assert.ok(close(mixed.perStreamTps, set.headline.busyTps));
  assert.ok(close(mixed.aloneTps, set.headline.tps));
  assert.ok(close(unset.headline.tps, set.headline.tps), 'users do not change the solo speed');
  assert.ok(close(unset.chosen.start.tps, unset.headline.tps));
  const c = makeContext(BOX);
  const row = (slot, value) =>
    SLOT(slot)
      .options(c)
      .find((o) => o.value === value);
  assert.ok(close(row('recipe', 'FP8').item.tps, unset.headline.tps));
  assert.ok(close(row('engine', 'vllm').item.engineTps, unset.headline.tps));
});

check('dropping the slower engines still recommends the fastest compatible one', () => {
  // A chat app refuses this FP8 version outright (no engine with a chat window runs it): the
  // chat-app case is the check "asked for a chat app, nothing without a chat window is offered".
  for (const usage of [undefined, 'api']) {
    const c = makeContext({ ...BOX, engine: undefined, ...(usage ? { usage } : {}) });
    const options = SLOT('engine').options(c);
    const picked = options.filter((o) => o.recommended);
    assert.equal(picked.length, 1, `usage ${usage}: one recommended engine`);
    assert.equal(picked[0].value, 'vllm');
    assert.ok(picked[0].because, 'with its reason');
  }
});

check('the version question never promises near-best quality for a 2-bit file', () => {
  const c = makeContext({ model: 'q4_35', hw: 'desktop5070ti', ram: 64, ctx: 32768 });
  const slot = SLOT('recipe');
  const suggested = slot.options(c).find((o) => o.item.tag === 'suggested');
  assert.ok(suggested.item.bits < 8, 'the reproduction suggests a low-bit file');
  assert.doesNotMatch(slot.question(c), /nearly the best quality/);
  assert.doesNotMatch(suggested.describe, /nearly the best quality/);
});

check('an invalid workload has unknown memory on every surface', () => {
  const values = { ...BOX, users: 50, profile: 'agent' };
  const c = built(values);
  assert.equal(c.mixFit, 'invalid');
  assert.equal(c.memoryUse, null);
  assert.equal(measure(c).r.memory.usedGb, null);
  const text = JSON.stringify(completeView(makeContext(values)));
  assert.doesNotMatch(text, /of\s+GB usable/);
  assert.match(text, /memory use is unknown/);
});

check('a rental shows its own billing and terms, with the licence as a source credit', () => {
  const c = makeContext({ route: 'rented_gpu', model: 'gptoss120', peakConcurrency: 16 });
  assert.ok(c.shortlist.length);
  for (const x of c.shortlist) {
    const terms = x.facts.find((f) => f.key === 'terms');
    assert.doesNotMatch(String(terms.value), /CC BY|Data: United Compute/);
    assert.ok(terms.value);
    if (x.facts.some((f) => f.note?.includes('CC BY'))) assert.match(terms.note, /CC BY/);
  }
});

check('GB needed is one figure in a system reason and a rental fact', () => {
  const buy = makeContext({
    route: 'buy_or_colo',
    org: 'company',
    model: 'q122',
    concurrency: 64,
    ctx: 32768,
  });
  const rent = makeContext({
    route: 'rented_gpu',
    model: 'q122',
    peakConcurrency: 1,
    ctx: 32768,
  });
  const said = buy.excluded.map((e) => /([\d.]+) GB needed/.exec(e.why ?? '')?.[1]).find((x) => x);
  const fact = rent.shortlist[0].facts.find((f) => f.key === 'need').value;
  assert.ok(said);
  assert.equal(Number(said), fact);
});

check('an explicit personal organisation is never offered an education plan', () => {
  const ids = (org) =>
    SLOT('hostedPlan')
      .options(makeContext({ route: 'assistant_app', device: 'mac', ...(org ? { org } : {}) }))
      .map((o) => o.value);
  assert.ok(ids('me').length > 0);
  assert.ok(!ids('me').includes('chatgpt-edu'));
  assert.ok(ids('school').includes('chatgpt-edu'));
});

const sheetOf = async (values) => {
  const { sheetData, datasheetSvg } = await import('./datasheet.js');
  const c = makeContext(values);
  return { c, d: sheetData(c), svg: datasheetSvg(c, { benchCss: '', date: '2026-01-01' }) };
};
const rowOf = (d, key) => d.rows.find((r) => r.key === key)?.value ?? '';

check(
  'the print sheet quotes per-session speed at the sessions asked, one alone beside it',
  async () => {
    const { d } = await sheetOf(BOX);
    const f = built(BOX).figures;
    assert.ok(Math.abs(measure(built(BOX)).r.perStreamTps - f.perStreamTps) < 1e-9);
    const shown = rowOf(d, 'per_stream');
    assert.match(shown, new RegExp(`^~${fmtTps(f.perStreamTps)} tok/s`));
    assert.match(shown, new RegExp(`one chat alone ~${Math.round(f.aloneTps)} tok/s`));
  },
);

check('an invalid workload is unknown in the sheet rows and the exported SVG', async () => {
  const { d, svg } = await sheetOf({ ...BOX, users: 50, profile: 'agent' });
  for (const key of ['memory_use', 'per_stream', 'aggregate'])
    assert.match(rowOf(d, key), /Can't estimate/, key);
  assert.doesNotMatch(svg, /190 of 768 GB/);
  assert.doesNotMatch(svg, /56\.4 tok\/s/);
  assert.doesNotMatch(svg, /\d tok\/s at the start/);
});

// The audit's tour build (M5 Max, Qwen3-Next 80B, 6-bit MLX, 8-bit KV, 32K) asked for four sessions
// on an engine that serves one at a time.
const MAC = {
  model: 'qnext',
  hw: 'm5max',
  recipe: '6bit',
  engine: 'mlx',
  kv: 'kv8',
  ctx: 32768,
};

check('a target the engine cannot serve is a miss on every surface, never a fit', async () => {
  const prev = Object.entries(MAC).reduce(
    (s, [slot, value]) => applyTurn(s, [{ type: 'set', slot, value }]).state,
    initialState(),
  );
  const turn = applyTurn(prev, [{ type: 'set', slot: 'concurrency', value: 4 }]);
  const said = narrate(prev, turn.state, turn.events).text;
  assert.doesNotMatch(said, /should (fit|work)/);
  assert.match(said, /one session at a time/);
  const values = { ...MAC, concurrency: 4 };
  const c = makeContext(values);
  const view = JSON.stringify(completeView(c));
  assert.doesNotMatch(view, /Likely fits/);
  assert.match(
    view,
    /Doesn't fit as asked: MLX \(mlx-lm\) serves MLX models one session at a time/,
  );
  assert.match(view, /One conversation alone would run at about 81 tokens per second/);
  assert.doesNotMatch(view, /for one conversation at its start/);
  assert.match(view, /Doesn't fit as asked/, 'the member card');
  assert.equal(c.startTps, null);
  assert.equal(c.headline.tps, null);
  const { d } = await sheetOf(values);
  assert.match(rowOf(d, 'fit'), /^no: MLX/);
  assert.match(rowOf(d, 'per_stream'), /one conversation alone would run at about 81 tok\/s/);
  assert.doesNotMatch(rowOf(d, 'per_stream'), /at the start/);
  assert.doesNotMatch(rowOf(d, 'aggregate'), /81/);
  const { figuresOf } = await import('./providers.js');
  const input = {
    modelId: 'qnext',
    recipe: '6bit',
    hwId: 'm5max',
    engineId: 'mlx',
    kvCache: 'kv8',
    contextTokens: 32768,
    concurrency: 4,
  };
  const dial = figuresOf(input);
  assert.equal(dial.fits, false, 'the dial keeps the failed verdict');
  assert.equal(dial.perStreamTps, null);
  assert.ok(Math.abs(dial.aloneTps - 81.0153) < 0.01);
});

check('a stated user population never upgrades a failed requested-capacity verdict', async () => {
  const values = { ...MAC, concurrency: 4, users: 2 };
  const c = makeContext(values);
  assert.equal(c.mixFit, 'no');
  const { mixGauge } = await import('./gauge.js');
  assert.equal(mixGauge(c).result.fits, false);
  const r = measure(c).r;
  assert.equal(r.fits, false);
  assert.equal(r.perStreamTps, null);
  const { d, svg } = await sheetOf(values);
  assert.match(rowOf(d, 'fit'), /^no: MLX/);
  assert.doesNotMatch(rowOf(d, 'fit'), /yes/);
  assert.match(rowOf(d, 'per_stream'), /one conversation alone would run at about 81 tok\/s/);
  assert.doesNotMatch(rowOf(d, 'aggregate'), /83\.7/);
  assert.doesNotMatch(svg, /83\.7 tok\/s/);
});

check('the hardware chosen, not the route, decides which machines Add offers', async () => {
  const { offersServers } = await import('./compare.js');
  const { CATALOG } = await import('./providers.js');
  const hw = (id) => CATALOG.hardware.find((h) => h.id === id);
  assert.equal(offersServers('own_server', [hw('m5max')]), false);
  assert.equal(offersServers('own_server', [hw('rtxproserver')]), true);
  assert.equal(offersServers('own_server', []), true);
  assert.equal(offersServers('own_device', []), false);
});

check('a table with too few places keeps the fit verdict, power and price', async () => {
  const { rowsFitting, sheetData } = await import('./datasheet.js');
  const c = makeContext({
    model: 'q36',
    hw: 'desktop5090',
    ram: 64,
    recipe: 'UD-Q4_K_M',
    engine: 'llamacpp',
    ctx: 32768,
    concurrency: 1,
    route: 'own_device',
  });
  const rows = sheetData(c).rows;
  assert.ok(rows.length > 16, 'more rows than the portrait table has places');
  for (const limit of [16, 11]) {
    const keys = rowsFitting(rows, limit).map((r) => r.key);
    assert.equal(keys.length, limit);
    for (const key of ['fit', 'per_stream', 'power', 'price']) assert.ok(keys.includes(key), key);
  }
});

check('every member is checked at its own leg share, whichever member is in view', async () => {
  const { sheetData } = await import('./datasheet.js');
  const hybrid = {
    ...MAC,
    org: 'company',
    route: 'hybrid',
    legs: 'own_device.restricted.30+model_api.public.70',
    concurrency: 4,
    peakConcurrency: 4,
    'model@1': 'q9',
    'recipe@1': 'Q4_K_M',
    'engine@1': 'llamacpp',
  };
  const tps = [];
  for (const focus of [0, 1]) {
    const c = makeContext(hybrid, 2, focus);
    assert.equal(c.mixFit, 'yes', `focus ${focus}: one local session fits both members`);
    const per = sheetData(c).rows.find((r) => r.key === 'per_stream').value;
    // Each member's own one-chat-alone figure, beside the per-user one (gauge.js mixGauge).
    const alone = /one chat alone ~([\d.]+)/.exec(per) ?? /~([\d.]+) tok\/s at the start/.exec(per);
    tps.push(Number(alone?.[1]));
  }
  assert.ok(Math.abs(tps[0] - 81.0) < 0.1, `member 0 speed ${tps[0]}`);
  assert.ok(Math.abs(tps[1] - 68.6) < 0.1, `member 1 speed ${tps[1]}`);
  // Three local sessions on the one-at-a-time engine miss, from either member's view.
  for (const focus of [0, 1])
    assert.equal(
      makeContext({ ...hybrid, concurrency: 10, peakConcurrency: 10 }, 2, focus).mixFit,
      'no',
    );
});

check(
  'the failing member names the verdict and limit; figures belong to the member in view',
  async () => {
    const { mixGauge } = await import('./gauge.js');
    const { capacityOf } = await import('./capacity.js');
    const code = capacityOf({
      modelId: 'qnext',
      recipe: '6bit',
      hwId: 'm5max',
      engineId: 'mlx',
      kvCache: 'kv8',
      contextTokens: 32768,
      concurrency: 4,
    }).reasonCode;
    const pair = {
      ...MAC,
      concurrency: 4,
      'model@1': 'q9',
      'recipe@1': 'Q4_K_M',
      'engine@1': 'llamacpp',
    };
    for (const focus of [0, 1]) {
      const c = makeContext(pair, 2, focus);
      assert.equal(c.mixFit, 'no', `focus ${focus}`);
      assert.equal(c.mixBinding, code, `focus ${focus}: the limit is the engine's, not memory`);
      const g = mixGauge(c).result;
      assert.equal(g.reasonCode, code);
      assert.ok(g.reason.startsWith(c.members[0].name), `focus ${focus}: names the failing member`);
      if (focus === 0) assert.ok(Math.abs(g.aloneTps - 81.0) < 0.1);
      else assert.equal(g.aloneTps, null, "the working member never quotes MLX's alone speed");
    }
  },
);

check('asked for a chat app, nothing without a chat window is offered, however fast', () => {
  const values = { model: 'q122', hw: 'rtxproserver', ctx: 32768, usage: 'chat', concurrency: 1 };
  const versions = SLOT('recipe').options(makeContext(values));
  const fp8 = versions.find((o) => o.value === 'FP8');
  assert.match(fp8.disabled ?? '', /chat window/, 'a version only engines without one run');
  const pick = versions.find((o) => o.recommended);
  assert.ok(pick && !pick.disabled, 'a version a chat engine runs is suggested');
  const engines = SLOT('engine').options(makeContext({ ...values, recipe: pick.value }));
  assert.match(engines.find((o) => o.value === 'vllm').disabled ?? '', /not for a chat app/);
  const engine = engines.find((o) => o.recommended);
  assert.equal(engine?.item.chatHere, true, `${engine?.value} has no chat window`);
});

check('memory is quoted against the usable pool on the sheet and in the comparison', async () => {
  const { sheetData } = await import('./datasheet.js');
  const { cellOf } = await import('./compare.js');
  const c = built({
    model: 'q36',
    hw: 'm5max',
    recipe: 'UD-Q4_K_M',
    engine: 'llamacpp',
    ctx: 32768,
    concurrency: 1,
  });
  const { poolGb, capacityGb } = c.memoryUse;
  assert.ok(poolGb < capacityGb, 'unified memory: the usable pool is less than the whole');
  const r = measure(c).r;
  const cell = cellOf('memory', { r }, { r }, { capacity: capacityGb });
  // Sizes as every screen prints them (units.js fmtGb): one decimal under 100, no trailing ".0".
  assert.match(cell, new RegExp(`of ${fmtGb(poolGb)} GB usable`));
  assert.doesNotMatch(cell, new RegExp(`of ${fmtGb(capacityGb)} GB`));
  const row = sheetData(c).rows.find((x) => x.key === 'memory_use').value;
  assert.match(row, new RegExp(`of ${poolGb} GB usable`));
});

check(
  'a rental row keeps the provider page and the offer feed apart, with cautions separate',
  async () => {
    const { rentalsFor } = await import('./offers.js');
    const lambda = rentalsFor({ gpu: 'a10-24gb', count: 1 }).find(
      (r) => r.provider === 'lambda' && r.via === 'unitedcompute',
    );
    assert.ok(lambda, 'a United Compute row for Lambda');
    assert.doesNotMatch(lambda.terms, /sales tax/, 'the offer terms do not carry the page text');
    assert.match(lambda.providerBilling.text, /sales tax/);
    assert.equal(lambda.providerBilling.source, 'https://lambda.ai/pricing');
    assert.ok(lambda.providerBilling.checked);
    assert.notEqual(lambda.providerBilling.source, lambda.source);
    const host = rentalsFor({ gpu: 'rtx4090', count: 1 }).find((r) => r.cloudType === 'community');
    assert.ok(host.cautions.some((x) => /vary by host/.test(x)));
    assert.doesNotMatch(host.terms, /vary by host/, 'a caution is not a term of the rental');
  },
);

check(
  'a hybrid with an own server leads with a priced setup, else a server, and keeps its share',
  async () => {
    const { sheetData } = await import('./datasheet.js');
    const legs = 'own_server.restricted.30+model_api.public.70';
    const values = {
      org: 'company',
      route: 'hybrid',
      legs,
      model: 'q122',
      ctx: 32768,
      concurrency: 16,
    };
    const options = SLOT('solutions').options(makeContext(values));
    const top = options[0].item;
    const desk = (o) => {
      const h = CATALOG.hardware.find((x) => x.id === o.item.hwId);
      return h.drawing !== 'laptop' && h.class !== 'phone';
    };
    // The setup the step leads with is priced whenever a priced one on a desk machine serves it
    // (never an unpriced flagship ahead of it, D4); with none priced, a server.
    if (options.some((o) => o.item.hardwareUsd != null && desk(o))) {
      assert.ok(top.hardwareUsd != null && desk(options[0]), top.id);
      // The most speed per dollar among them (price per token a second, all sessions together).
      const per = (o) => o.item.hardwareUsd / o.item.aggregateTps;
      const prices = options.filter((o) => o.item.hardwareUsd != null && desk(o));
      assert.equal(per(options[0]), Math.min(...prices.map(per)));
    } else assert.equal(CATALOG.hardware.find((h) => h.id === top.hwId).word, 'server');
    const schema = JSON.stringify(
      (await import('./schema.json', { with: { type: 'json' } })).default,
    );
    assert.match(schema, /"route":"\{values\.route\}","legs":"\{values\.legs\}"/);
    const c = deriveContext({
      ...values,
      hw: top.hwId,
      recipe: top.recipe,
      engine: top.engineId,
      count: top.count,
    });
    assert.deepEqual(
      { share: c.sizedFor.share, total: c.sizedFor.total },
      { share: 30, total: 16 },
    );
    assert.ok(sheetData(c).sizedFor, 'the sheet keeps the share and the total');
  },
);

check('a server role is given a laptop only when only laptops run the model, and says so', () => {
  const min = CATALOG.assumptions.minUsableTps;
  let walked = 0;
  // Every model with every engine fixed (an engine picked first, then the machine crumb tapped).
  for (const m of CATALOG.models)
    for (const engine of [undefined, ...CATALOG.engines.map((e) => e.id)]) {
      const options = SLOT('hw').options(
        makeContext({ org: 'company', route: 'own_server', model: m.id, ctx: 32768, engine }),
      );
      const pick = options.find((o) => o.recommended);
      if (!pick) continue;
      walked++;
      const where = `${m.id} × ${engine ?? 'any engine'}: ${pick.value}`;
      const stays = options.filter(
        (o) =>
          o.item.drawing !== 'laptop' &&
          o.item.modelFits &&
          (o.item.modelTps ?? 0) >= min &&
          CATALOG.hardware.find((h) => h.id === o.value)?.class !== 'phone',
      );
      if (pick.item.drawing === 'laptop') {
        assert.equal(pick.item.suggestedWhy, 'not_server', where);
        assert.equal(stays.length, 0, where);
      } else assert.notEqual(pick.item.suggestedWhy, 'not_server', where);
      if (pick.item.suggestedWhy === 'not_server') assert.match(pick.because, /only laptops/);
      // No suggestion is made on a speed nobody estimated.
      assert.ok(pick.item.modelTps != null, `${where}: suggested without a speed`);
      assert.doesNotMatch(pick.because, /about\s+tokens/, where);
    }
  assert.ok(walked > 100, `only ${walked} suggestions were walked`);
});

check(
  'an invalid workload does not hide an engine limit the requested sessions already miss',
  async () => {
    const { sheetData } = await import('./datasheet.js');
    const c = built({ ...MAC, concurrency: 4, users: 2, profile: 'agent' });
    assert.equal(c.mixFit, 'invalid');
    assert.equal(c.capacityFailure.code, 'engine_limit');
    const fit = sheetData(c).rows.find((r) => r.key === 'fit').value;
    assert.match(fit, /one session at a time/);
    assert.doesNotMatch(fit, /Can't estimate/);
  },
);

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
