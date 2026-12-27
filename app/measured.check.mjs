// Measured overlay (measured.js, measured.json) and the per-class decode calibration
// (estimator.js calibrationOf, defaultSlotsOf; catalog engine `calibration.classes`).
// Run: node app/measured.check.mjs
import { createPhrasebook } from './template.js';
import book from './phrasebook.json' with { type: 'json' };
import assert from 'node:assert/strict';
import catalog from './catalog.json' with { type: 'json' };
import data from './measured.json' with { type: 'json' };
import { MEASURED, measuredFor, publicRecord } from './measured.js';
import {
  classCalibrationOf,
  decodeRate,
  defaultSlotsOf,
  machineOf,
  placeArtifact,
} from './estimator.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const model = (id) => catalog.models.find((m) => m.id === id);
const hardware = (id) => catalog.hardware.find((h) => h.id === id);
const engine = (id) => catalog.engines.find((e) => e.id === id);
const artifact = (m, q) => m.artifacts.find((a) => a.q === q);
const w20 = (xs) => xs.filter((x) => x >= 0.8 && x <= 1.25).length / xs.length;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

check(
  'licence filter: only sources that allow display, never LocalScore, #23313 or unlicensed repos',
  () => {
    const base = { source_url: 'https://example.org/x', licence: 'CC BY 4.0' };
    assert.equal(publicRecord({ ...base, source: 'llm-speed', public_display: 'yes' }), true);
    assert.equal(
      publicRecord({
        ...base,
        source: 'llm-speed',
        public_display: 'facts+link (confirm API terms)',
      }),
      false,
    );
    assert.equal(publicRecord({ ...base, source: 'localscore', public_display: 'yes' }), false);
    const gh = { source: 'llama.cpp-github', public_display: 'facts+link' };
    assert.equal(
      publicRecord({ ...gh, source_url: 'https://github.com/ggml-org/llama.cpp/discussions/4167' }),
      true,
    );
    assert.equal(
      publicRecord({
        ...gh,
        source_url: 'https://github.com/ggml-org/llama.cpp/discussions/23313',
      }),
      false,
    );
    const repo = {
      source: 'repo:a/b',
      source_url: 'https://github.com/a/b',
      public_display: 'yes (attribute repo)',
    };
    assert.equal(publicRecord({ ...repo, licence: 'MIT' }), true);
    assert.equal(
      publicRecord({
        ...repo,
        licence: 'NONE',
        public_display: 'no: private calibration only (no licence)',
      }),
      false,
    );
    assert.equal(
      publicRecord({
        ...base,
        source: 'rigbase',
        public_display: 'caution: Reddit-derived; facts+link only',
      }),
      false,
    );
    // The shipped file holds only such rows, each with its link and its source's credit.
    for (const r of data.rows) {
      assert.ok(/^https:\/\//.test(r.u), `${r.src}: link`);
      assert.ok(!/\/23313\b/.test(r.u) && r.src !== 'localscore', r.u);
      const s = data.sources[r.src];
      assert.ok(s?.name && s?.licence && s?.home, `${r.src}: credit`);
      if (r.src.startsWith('repo:')) assert.ok(/MIT|Apache|CC.?BY/.test(s.licence), r.src);
    }
    assert.ok(JSON.stringify(data).length < 300 * 1024, 'measured.json stays under 300 KB');
  },
);

check(
  'overlay picks the right row: exact build, near version or engine, depth bucket, none',
  () => {
    const q27 = model('q27');
    const at = (q, engineId, kvTokens = 1024, extra = {}) =>
      measuredFor({
        hwId: 'studiom5u',
        modelId: 'q27',
        artifact: artifact(q27, q),
        engineId,
        kvTokens,
        ...extra,
      });
    const exact = at('4bit', 'mlx');
    assert.equal(exact.match, 'exact');
    assert.equal(exact.tps, 54.7);
    assert.equal(exact.sourceId, 'hf:tristanbes/m5-ultra-llm-bench');
    assert.match(exact.url, /huggingface\.co\/datasets\/tristanbes/);
    // The deeper bucket picks the deeper run of the same build.
    assert.equal(at('4bit', 'mlx', 4096).tps, 53.6);
    // UD-Q4_K_M was not measured; plain Q4_K_M on llama.cpp was: a near version, said so.
    const near = at('UD-Q4_K_M', 'llamacpp');
    assert.equal(near.match, 'near');
    assert.deepEqual(near.differs, ['version']);
    assert.equal(near.quant, 'Q4_K_M');
    // Other sessions, other machines and quantized caches never stand in for the build.
    assert.equal(at('4bit', 'mlx', 1024, { sessions: 8 }), null);
    assert.equal(at('4bit', 'mlx', 200000), null);
    // A default-cache measurement never corroborates a quantized cache, and the default (f16) still matches.
    assert.equal(at('4bit', 'mlx', 1024, { kvCache: 'kv8' }), null);
    assert.equal(at('4bit', 'mlx', 1024, { kvCache: 'f16' }).tps, 54.7);
    assert.equal(
      measuredFor({ hwId: 'mbair5', modelId: 'q27', artifact: artifact(q27, 'BF16') }),
      null,
    );
    assert.ok(MEASURED.rows.every((r) => r.kv == null || typeof r.kv === 'string'));
  },
);

check('ranking: dated benchmarks beat undated rows on live measured.json', () => {
  const gguf = (mId, q) =>
    model(mId).artifacts.find((a) => a.q === q && (a.format ?? 'gguf') === 'gguf');
  const strixGpt = measuredFor({
    hwId: 'strixhalo',
    modelId: 'gptoss20',
    artifact: gguf('gptoss20', 'MXFP4'),
    engineId: 'llamacpp',
    kvTokens: 4096,
  });
  assert.equal(strixGpt.tps, 73.2);
  assert.equal(strixGpt.date, '2026-02-14');
  assert.equal(strixGpt.dated, true);
  assert.deepEqual(strixGpt.differs, ['depth']);

  const strixGemma = measuredFor({
    hwId: 'strixhalo',
    modelId: 'gemma26',
    artifact: gguf('gemma26', 'QAT Q4_0'),
    engineId: 'llamacpp',
    kvTokens: 4096,
  });
  assert.equal(strixGemma.tps, 54.2);
  assert.equal(strixGemma.date, '2026-07-02');
  assert.equal(strixGemma.dated, true);

  const rtx4090Gpt = measuredFor({
    hwId: 'desktop4090',
    modelId: 'gptoss20',
    artifact: gguf('gptoss20', 'MXFP4'),
    engineId: 'llamacpp',
    kvTokens: 4096,
  });
  assert.equal(rtx4090Gpt.tps, 249.2);
  assert.equal(rtx4090Gpt.date, '2026-02-13');
  assert.equal(rtx4090Gpt.dated, true);
});

check(
  'ranking: exact catalog machine beats sibling rig, and tuple priority has no weight overflow',
  () => {
    const q27 = model('q27');
    const art = q27.artifacts.find((a) => a.q === 'UD-Q4_K_M' && (a.format ?? 'gguf') === 'gguf');
    const origLen = MEASURED.rows.length;
    const withRows = (rows, fn) => {
      try {
        MEASURED.rows.push(...rows);
        fn();
      } finally {
        MEASURED.rows.length = origLen;
      }
    };
    const base = {
      h: 'pro6000',
      m: 'q27',
      f: 'gguf',
      g: 1,
      s: 1,
      q: 'UD-Q4_K_M',
      qm: 'exact',
      e: 'llamacpp',
      b: 0,
      t: 512,
      src: 'rigbase',
    };

    // Exact catalog machine beats a newer sibling `rig` regardless of row order, even if undated.
    const exactRow = { ...base, tps: 90.0, d: '2026-09-22', u: 'https://example.com/exact' };
    const exactUndatedRow = { ...base, tps: 88.0, u: 'https://example.com/exact-undated' };
    const siblingRow = {
      ...base,
      tps: 72.2,
      d: '2026-10-16',
      rig: 'Max-Q edition, 300 W power limit',
      u: 'https://example.com/maxq',
    };
    for (const [candidate, expectedTps] of [
      [exactRow, 90.0],
      [exactUndatedRow, 88.0],
    ]) {
      for (const pair of [
        [candidate, siblingRow],
        [siblingRow, candidate],
      ]) {
        withRows(pair, () => {
          const hit = measuredFor({
            hwId: 'pro6000',
            modelId: 'q27',
            artifact: art,
            engineId: 'llamacpp',
            kvTokens: 512,
          });
          assert.equal(hit.match, 'exact');
          assert.deepEqual(hit.differs, []);
          assert.equal(hit.tps, expectedTps);
          assert.equal(hit.machineLabel, null);
        });
      }
    }

    // Dated beats null/undefined/blank undated rows regardless of row order; newer ISO date beats older.
    const datedRow = { ...base, s: 99, tps: 81.5, d: '2026-02-14', u: 'https://example.com/dated' };
    const newerRow = { ...base, s: 99, tps: 84.0, d: '2026-07-02', u: 'https://example.com/newer' };
    for (const undated of [
      { ...base, s: 99, tps: 79.0, u: 'https://example.com/undef' },
      { ...base, s: 99, tps: 79.0, d: null, u: 'https://example.com/null' },
      { ...base, s: 99, tps: 79.0, d: '   ', u: 'https://example.com/blank' },
    ]) {
      for (const pair of [
        [datedRow, undated],
        [undated, datedRow],
      ]) {
        withRows(pair, () => {
          const hit = measuredFor({
            hwId: 'pro6000',
            modelId: 'q27',
            artifact: art,
            engineId: 'llamacpp',
            kvTokens: 512,
            sessions: 99,
          });
          assert.equal(hit.tps, 81.5);
          assert.equal(hit.date, '2026-02-14');
          assert.equal(hit.dated, true);
        });
      }
    }
    for (const pair of [
      [datedRow, newerRow],
      [newerRow, datedRow],
    ]) {
      withRows(pair, () => {
        const hit = measuredFor({
          hwId: 'pro6000',
          modelId: 'q27',
          artifact: art,
          engineId: 'llamacpp',
          kvTokens: 512,
          sessions: 99,
        });
        assert.equal(hit.tps, 84.0);
        assert.equal(hit.date, '2026-07-02');
      });
    }

    // Strict lexicographical priority: sameEngine beats sameSplit+depth, and sameSplit beats depth.
    const sameEngineNearSplitDepth = {
      ...base,
      g: 2,
      s: 99,
      e: 'llamacpp',
      sp: 'row',
      b: 1,
      t: 4096,
      tps: 110.0,
      d: '2026-02-01',
      u: 'https://example.com/same-engine',
    };
    const otherEngineExactSplitDepth = {
      ...base,
      g: 2,
      s: 99,
      e: 'ollama',
      sp: 'layer',
      b: 0,
      t: 512,
      tps: 120.0,
      d: '2026-11-01',
      u: 'https://example.com/other-engine',
    };
    for (const pair of [
      [sameEngineNearSplitDepth, otherEngineExactSplitDepth],
      [otherEngineExactSplitDepth, sameEngineNearSplitDepth],
    ]) {
      withRows(pair, () => {
        const hit = measuredFor({
          hwId: 'pro6000',
          gpus: 2,
          modelId: 'q27',
          artifact: art,
          engineId: 'llamacpp',
          kvTokens: 512,
          sessions: 99,
          split: 'layer',
        });
        assert.equal(hit.tps, 110.0);
        assert.deepEqual(hit.differs, ['split', 'depth']);
      });
    }

    const sameSplitNearDepth = {
      ...base,
      g: 2,
      s: 99,
      e: 'llamacpp',
      sp: 'layer',
      b: 1,
      t: 4096,
      tps: 115.0,
      d: '2026-02-01',
      u: 'https://example.com/same-split',
    };
    const otherSplitExactDepth = {
      ...base,
      g: 2,
      s: 99,
      e: 'llamacpp',
      sp: 'row',
      b: 0,
      t: 512,
      tps: 125.0,
      d: '2026-11-01',
      u: 'https://example.com/other-split',
    };
    for (const pair of [
      [sameSplitNearDepth, otherSplitExactDepth],
      [otherSplitExactDepth, sameSplitNearDepth],
    ]) {
      withRows(pair, () => {
        const hit = measuredFor({
          hwId: 'pro6000',
          gpus: 2,
          modelId: 'q27',
          artifact: art,
          engineId: 'llamacpp',
          kvTokens: 512,
          sessions: 99,
          split: 'layer',
        });
        assert.equal(hit.tps, 115.0);
        assert.deepEqual(hit.differs, ['depth']);
      });
    }
  },
);

check('engine default slots from the docs cap the aggregate (llama-server 4, Ollama 1)', () => {
  const m = model('q27');
  const a = artifact(m, 'UD-Q4_K_M');
  const hw = machineOf(hardware('desktop5090'), { ram: 64, engine: engine('llamacpp') });
  assert.equal(defaultSlotsOf(engine('llamacpp'), 'gguf', hw), 4);
  assert.equal(defaultSlotsOf(engine('ollama'), 'gguf', hw), 1);
  assert.equal(defaultSlotsOf(engine('mlx'), 'mlx', hw), 32);
  assert.equal(defaultSlotsOf(engine('lmstudio'), 'mlx', hw), 1);
  assert.equal(defaultSlotsOf(engine('vllm'), 'safetensors', hw), 256);
  const big = machineOf(hardware('pro6000'), { ram: 128, engine: engine('vllm') });
  assert.equal(defaultSlotsOf(engine('vllm'), 'safetensors', big), 1024);
  const p = placeArtifact(m, a, hw, { contextTokens: 8192, sessions: 16, speed: false });
  const open = decodeRate(m, p, hw);
  const capped = decodeRate(m, { ...p, slots: 4 }, hw);
  const four = decodeRate(
    m,
    { ...placeArtifact(m, a, hw, { contextTokens: 8192, sessions: 4, speed: false }) },
    hw,
  );
  assert.equal(capped.served, 4);
  assert.equal(capped.waiting, 12);
  assert.ok(Math.abs(capped.aggregate - four.aggregate) / four.aggregate < 1e-9);
  assert.ok(open.aggregate > capped.aggregate * 2);
});

check(
  'calibration: MoE layers cost time; classes carry held-out evidence that matches their confidence',
  () => {
    const cls = engine('llamacpp').calibration.classes;
    for (const e of catalog.engines) {
      for (const [id, k] of Object.entries(e.calibration?.classes ?? {})) {
        const ho = k.heldOutBySource;
        assert.ok(ho && k.rows > 0 && k.sources > 0 && k.confidence, `${e.id}/${id}`);
        if (k.confidence === 'high')
          assert.ok(
            ho.within20 >= 0.75 && ho.medianRatio >= 0.9 && ho.medianRatio <= 1.1,
            `${e.id}/${id}`,
          );
        if (k.confidence === 'medium') assert.ok(ho.within20 >= 0.5, `${e.id}/${id}`);
      }
    }
    for (const low of ['intel-arc', 'legacy-datacenter', 'igpu', 'nvidia-datacenter'])
      assert.equal(cls[low].confidence, 'low', low);
    // A class an engine has no fit for borrows its nearest measured class, named, at low confidence.
    const near = classCalibrationOf(engine('vllm'), 'amd-instinct');
    assert.equal(near.nearest, 'nvidia-datacenter');
    assert.equal(near.confidence, 'low');
    assert.equal(
      near.decodeEfficiency,
      engine('vllm').calibration.classes['nvidia-datacenter'].decodeEfficiency,
    );
    assert.equal(classCalibrationOf(engine('ollama'), 'amd-instinct').nearest, 'amd-radeon');
    assert.equal(classCalibrationOf(engine('llamacpp'), 'amd-radeon').nearest, undefined);
    for (const h of catalog.hardware) assert.ok(h.speedClass, `${h.id}: speedClass`);
    // A 40-layer MoE model on an RTX 5090 pays 40 × moeLayerUs per token on llama.cpp.
    const m = model('q36');
    const hw = machineOf(hardware('desktop5090'), { ram: 64, engine: engine('llamacpp') });
    const d = decodeRate(
      m,
      placeArtifact(m, artifact(m, 'UD-Q4_K_M'), hw, { contextTokens: 8192, speed: false }),
      hw,
    );
    assert.ok(Math.abs(d.stepSeconds - (40 * cls['nvidia-consumer'].moeLayerUs) / 1e6) < 1e-12);
    assert.equal(d.confidence, cls['nvidia-consumer'].confidence);
  },
);

check('error bounds per stratum on the public measured rows (single stream, default cache)', () => {
  const groups = new Map();
  for (const r of data.rows) {
    if (r.s !== 1 || r.kv || !r.e || r.g !== 1) continue;
    const m = model(r.m);
    const a = m.artifacts.find((x) => x.q === r.q && (x.format ?? 'gguf') === r.f);
    const hw = machineOf(hardware(r.h), { ram: 128, engine: engine(r.e) });
    const p = placeArtifact(m, a, hw, { contextTokens: Math.max(2048, r.t * 2), speed: false });
    if (!['gpu', 'unified'].includes(p.fit)) continue;
    const est = decodeRate(m, p, hw, { kvTokens: r.t })?.perStream;
    if (!est) continue;
    const key = `${hardware(r.h).speedClass} · ${r.e} · ${m.experts ? 'MoE' : 'dense'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r.tps / est);
  }
  const all = [...groups.values()].flat();
  assert.ok(all.length >= 100, `${all.length} rows`);
  for (const [key, xs] of groups) {
    if (xs.length < 8) continue;
    const med = median(xs);
    // Bounds from the held-out results (LOAD_MODEL.md §7): no stratum drifts past ±40 %.
    assert.ok(med > 0.6 && med < 1.67, `${key}: median ${med.toFixed(2)} (n=${xs.length})`);
  }
  assert.ok(median(all) > 0.85 && median(all) < 1.18, `overall median ${median(all).toFixed(2)}`);
  assert.ok(w20(all) >= 0.5, `overall within ±20 %: ${w20(all).toFixed(2)}`);
});

check(
  'no mislabelled rows: link names the same file, under the bandwidth ceiling, backend named',
  () => {
    // QA: an "…-NVFP4-GGUF" run filed as Q8_0 showed 71.8 tok/s beside a Q8_0 build on an RTX 5090,
    // above what 1,792 GB/s can read from a 29 GB file.
    assert.ok(!data.rows.some((r) => /NVFP4-GGUF/i.test(r.u) && r.rq === 'Q8_0'));
    // QA: a CPU-only llama-bench run (`dev: none`, PR 26678) filed under an RTX PRO 6000.
    assert.ok(!data.rows.some((r) => r.h === 'pro6000' && r.m === 'q36' && r.tps < 30));
    for (const r of data.rows) {
      if (r.s !== 1) continue;
      const m = model(r.m);
      const h = hardware(r.h);
      const a = m.artifacts.find((x) => x.q === r.q && (x.format ?? 'gguf') === r.f);
      const bw = h.gpuBandwidthGBs != null ? h.gpuBandwidthGBs * r.g : null;
      if (!bw || !a) continue;
      const share = m.activeParamsB && m.paramsB ? Math.min(1, m.activeParamsB / m.paramsB) : 1;
      assert.ok(r.tps <= (bw / (a.gb * share)) * 1.25, `${r.h} ${r.m} ${r.q}: ${r.tps} tok/s`);
    }
    // A llama.cpp PR about the Vulkan backend on a CUDA card is never the build's own engine.
    const vk = data.rows.find(
      (r) => r.h === 'desktop5090' && r.m === 'gemmae4' && /Vulkan/.test(r.el ?? ''),
    );
    assert.ok(vk && vk.e == null, 'Vulkan PR run kept with its backend named');
    const r = measuredFor({
      hwId: 'desktop5090',
      modelId: 'gemmae4',
      artifact: artifact(model('gemmae4'), 'Q4_K_M'),
      engineId: 'llamacpp',
    });
    if (r)
      assert.ok(r.match === 'near' || r.engineId === 'llamacpp', 'not shown as the CUDA build');
  },
);

check('phones: LiteRT-LM model-card runs, with time to first token, on the same file only', () => {
  for (const [hwId, modelId, tps, ttft] of [
    ['s26ultra', 'gemmae2', 52.1, 0.3],
    ['iphone17pro', 'gemmae2', 56.5, 0.3],
    ['s26ultra', 'gemmae4', 22.1, 0.8],
    ['iphone17pro', 'gemmae4', 25.1, 0.9],
  ]) {
    const m = model(modelId);
    const r = measuredFor({
      hwId,
      modelId,
      artifact: artifact(m, 'LiteRT'),
      engineId: 'edgegallery',
    });
    assert.equal(r?.match, 'exact', `${hwId} ${modelId}`);
    assert.equal(r.tps, tps);
    assert.equal(r.ttftSeconds, ttft);
    assert.equal(r.ttftPromptTokens, 1024);
    assert.match(r.url, /^https:\/\/huggingface\.co\/litert-community\//);
    assert.equal(r.date, null, 'the model cards give no run date');
    // Another file of the same model on the phone has no measured row (fit stays unconfirmed).
    assert.equal(measuredFor({ hwId, modelId, artifact: artifact(m, 'Q4_K_M') }), null);
  }
  // Rows elsewhere carry no time to first token.
  assert.ok(data.rows.filter((r) => r.tt != null).every((r) => r.src === 'hf:litert-community'));
  assert.equal(data.sources['hf:litert-community'].licence, 'Apache-2.0 (model card repository)');
});

// Browser-free stubs: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const gauge = await import('./gauge.js');
const { applyTurn, initialState } = await import('./engine.js');
const { deriveContext } = await import('./providers.js');
const {
  addableHardware,
  breakEvenWords,
  cellOf,
  hasYourColumn,
  measure,
  noBreakEvenWhy,
  referenceIsOtherModel,
  withHostedReference,
} = await import('./compare.js');
const built = (acts) =>
  deriveContext(
    acts.reduce(
      (s, [slot, value]) => applyTurn(s, [{ type: 'set', slot, value }]).state,
      initialState(),
    ).values,
  );
const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

check('a near measured row always says what differs, in every formatter (split only)', () => {
  const mz = measuredFor({
    hwId: 'desktop4090',
    gpus: 2,
    modelId: 'gemma26',
    artifact: artifact(model('gemma26'), 'Q8_0'),
    engineId: 'llamacpp',
    split: 'layer',
  });
  assert.equal(mz.match, 'near');
  // The source recorded no split: unrecorded is not "different".
  assert.deepEqual(mz.differs, ['splitUnrecorded']);
  for (const text of [
    gauge.measuredNear(mz),
    gauge.measuredText(mz),
    gauge.measuredWords(mz),
    strip(gauge.measuredHtml(mz)),
  ])
    assert.match(text, /unrecorded GPU split/);
  for (const text of [gauge.measuredNear(mz), gauge.measuredText(mz), gauge.measuredWords(mz)])
    assert.doesNotMatch(text, /different GPU split/);
});

check('the near-measured summary names what is unmatched in words, never a raw code', () => {
  const text = createPhrasebook(book).say('summary.verified_near', {
    chosen: { measured: { differs: ['splitUnrecorded', 'depth'] } },
  });
  assert.doesNotMatch(text, /splitUnrecorded|differs in/);
  assert.match(text, /GPU split.*not record/);
});

check('an idle percentile is shown as idle, never 0.0 tok/s or ∞× slower', () => {
  const idle = measure(
    built([
      ['hw', 'studiom5u'],
      ['count', 2],
      ['model', 'lfm3'],
      ['recipe', '8bit'],
      ['engine', 'mlx'],
      ['users', 2],
      ['profile', 'chat'],
      ['ctx', 32768],
    ]),
  );
  assert.equal(idle.r.aggregateTps, 0);
  assert.equal(idle.r.busyStreams, 0);
  assert.ok(idle.r.aggregateTpsBusy > 0);
  const busy = {
    r: { fits: true, aggregateTps: 454, busyStreams: 4, percentile: 0.95 },
    concurrency: 4,
  };
  const text = strip(cellOf('total', idle, busy, { aggregate: 454 }));
  assert.match(text, /idle at p95/);
  assert.match(text, /while at least one stream is busy/);
  assert.doesNotMatch(text, /0\.0|∞|Infinity|NaN|slower/);
});

check('compare: without your build no column is reserved for it', () => {
  assert.equal(hasYourColumn([{ index: 0 }, { index: 1 }, { index: 2 }]), false);
  assert.equal(hasYourColumn([{ index: -1 }, { index: 0 }]), true);
});

check('compare: a flat-fee plan is never "pays per use"; an API or endpoint is', () => {
  assert.doesNotMatch(noBreakEvenWhy('plan'), /pays per use|nothing fixed/);
  assert.match(noBreakEvenWhy('plan'), /flat price/);
  assert.match(noBreakEvenWhy('api'), /pays per use/);
  assert.match(noBreakEvenWhy('endpoint'), /pays per use/);
});

check('compare: a break-even against another model names it and calls it a price floor', () => {
  const be = {
    requestsPerDay: 1200,
    capacityRequestsPerDay: 5000,
    stated: 800,
    statedBeats: false,
  };
  const cand = { kind: 'rental' };
  const other = breakEvenWords(be, cand, 'Command R7B', { name: 'Qwen4 80B' });
  assert.match(other, /Command R7B \(a different model, not Qwen4 80B\)/);
  assert.match(other, /price floor for a different model/);
  const same = breakEvenWords(be, cand, 'AkashML');
  assert.doesNotMatch(same, /different model|price floor/);
});

check('compare: the break-even prefers a hosted endpoint serving the same model', () => {
  const c = built([
    ['route', 'own_server'],
    ['model', 'gptoss120'],
    ['peakConcurrency', 16],
    ['hw', 'rtxproserver'],
  ]);
  const rental = c.routeTops.rented_gpu;
  const hosted = c.routeTops.hosted_weights;
  assert.equal(hosted.kind, 'endpoint');
  assert.equal(referenceIsOtherModel(rental.economics), true, 'default reference is a model API');
  const ctx = {
    scenario: c.scenario,
    reference: c.routeTops.model_api,
    rental,
    rentalSessions: 16,
    state: 'US',
    tariff: 'commercial',
  };
  const e = withHostedReference(rental, rental.economics, hosted, ctx);
  assert.equal(e.reference.key, hosted.key);
  assert.equal(referenceIsOtherModel(e), false);
  assert.deepEqual(e.perMtok, rental.economics.perMtok, 'the build own figures are untouched');
  // With no endpoint serving the model the model API stays (and is said to be another model).
  assert.equal(withHostedReference(rental, rental.economics, null, ctx), rental.economics);
});

check(
  'compare: beside a server only other servers, beside a personal machine only personal ones',
  () => {
    const hw = [
      { id: 'desktop5090' },
      { id: 'm5max' },
      { id: 'hgxh200', word: 'server' },
      { id: 'dgxb200', word: 'server' },
    ];
    const ids = (shown, server) => addableHardware(hw, new Set(shown), server).map((h) => h.id);
    assert.deepEqual(ids(['hgxh200'], true), ['dgxb200']);
    assert.deepEqual(ids(['m5max'], false), ['desktop5090']);
  },
);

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
