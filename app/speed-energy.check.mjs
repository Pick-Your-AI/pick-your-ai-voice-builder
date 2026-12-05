// Imported speed measurements and single-model quantization studies (DATA_SOURCES.md §5d):
// JacobPEvans/mlx-benchmarks rows in the measured overlay, and quality.json `quant.studies`
// (Spheron, AtomicChat, Quantuzo), each shown only for the one model it measured.
// Run: node app/speed-energy.check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import catalog from './catalog.json' with { type: 'json' };
import data from './measured.json' with { type: 'json' };
import Q from './quality.json' with { type: 'json' };
import { measuredFor, publicRecord } from './measured.js';
import { quantStudiesFor, studyWords } from './quality.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const model = (id) => catalog.models.find((m) => m.id === id);
const artifact = (id, q, format) =>
  model(id).artifacts.find((a) => a.q === q && (format == null || a.format === format));
const MLXB = 'hf:JacobPEvans/mlx-benchmarks';

check('mlx-benchmarks rows are shown with their credit, pinned link and licence', () => {
  assert.deepEqual(data.sources[MLXB], {
    name: 'JacobPEvans/mlx-benchmarks',
    licence: 'Apache-2.0',
    home: 'https://huggingface.co/datasets/JacobPEvans/mlx-benchmarks',
  });
  const rows = data.rows.filter((r) => r.src === MLXB);
  assert.ok(rows.length > 0, 'matching rows were imported');
  for (const r of rows) {
    // Each row links its own shard at a fixed dataset revision, never the moving main branch.
    assert.match(
      r.u,
      /^https:\/\/huggingface\.co\/datasets\/JacobPEvans\/mlx-benchmarks\/blob\/[0-9a-f]{40}\/data\/run-canonical-[^/]+\.parquet$/,
    );
    assert.ok(r.d, `${r.u}: dated`);
    assert.ok(r.tps > 0 && r.s >= 1);
  }
});
check('the store marks shards outside the run index as not shown', () => {
  const base = { source: MLXB, source_url: 'https://huggingface.co/x', licence: 'apache-2.0' };
  assert.equal(publicRecord({ ...base, public_display: 'yes (attribute dataset)' }), true);
  assert.equal(
    publicRecord({
      ...base,
      public_display: "no: shard not in the owner's run index (no evidence status)",
    }),
    false,
  );
});
check('a Max-Q card is shown as a sibling of the catalog machine, never as it', () => {
  const rows = data.rows.filter((r) => r.src === MLXB && r.h === 'pro6000');
  assert.ok(rows.length, 'RTX PRO 6000 Max-Q rows matched pro6000');
  for (const r of rows) assert.match(r.rig ?? '', /^Max-Q edition/, r.u);
  const r = rows[0];
  const m = model(r.m);
  const a = m.artifacts.find((x) => x.q === r.q && (x.format ?? 'gguf') === r.f);
  const hit = measuredFor({
    hwId: 'pro6000',
    modelId: r.m,
    artifact: a,
    engineId: r.e,
    kvTokens: r.t,
    sessions: r.s,
    kvCache: r.kv ?? null,
  });
  assert.ok(hit, 'found');
  if (hit.sourceId === MLXB) {
    assert.equal(hit.match, 'near');
    assert.ok(hit.differs.includes('machine'));
    assert.match(hit.hwSpoken, /Max-Q/);
  }
});

check('single-model studies: catalog model, open licence, checked date, labelled', () => {
  assert.ok(Q.quant.studies.length >= 3);
  for (const s of Q.quant.studies) {
    assert.ok(model(s.model), `${s.id}: ${s.model} is a catalog model`);
    const src = Q.sources[s.source];
    assert.ok(['CC-BY-4.0', 'Apache-2.0', 'MIT'].includes(src.licence), `${s.id}: licence`);
    assert.match(src.url, /^https:\/\/huggingface\.co\/datasets\//);
    assert.match(s.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(s.revision, /^[0-9a-f]{40}$/, `${s.id}: pinned revision`);
    assert.ok(s.rows.length, s.id);
  }
});
check('a study is shown only for the model it measured', () => {
  const studied = new Set(Q.quant.studies.map((s) => s.model));
  for (const m of catalog.models) {
    for (const a of m.artifacts) {
      const xs = quantStudiesFor(a, { modelId: m.id });
      if (!studied.has(m.id)) assert.equal(xs.length, 0, `${m.id} ${a.q}`);
      for (const x of xs) {
        assert.equal(x.model, m.id);
        assert.match(studyWords(x), new RegExp(`^Study of ${x.modelName} only \\(`));
      }
    }
  }
  // Another model with the same version names gets nothing.
  assert.deepEqual(quantStudiesFor(artifact('q36', 'FP8'), { modelId: 'q36' }), []);
});
check('this file versus another build of the same model', () => {
  const fp8 = quantStudiesFor(artifact('q27', 'FP8'), { modelId: 'q27' });
  assert.equal(fp8.length, 1);
  assert.equal(fp8[0].same, true, 'Spheron ran Qwen/Qwen3.8-27B-FP8, the catalog file');
  assert.match(studyWords(fp8[0]), /this file \(Qwen\/Qwen3\.8-27B-FP8\)/);
  assert.match(studyWords(fp8[0]), /AIME-60 .*−7\.5 \(95% interval −15 to −0\.83\)/);
  const nv = quantStudiesFor(artifact('q27', 'NVFP4'), { modelId: 'q27' });
  assert.equal(nv[0].same, false, 'Spheron ran unsloth/…-NVFP4, the catalog has nvidia/…');
  assert.match(studyWords(nv[0]), /another NVFP4 build of this model \(unsloth\//);
  const q8 = quantStudiesFor(artifact('q27', 'Q8_0', 'gguf'), { modelId: 'q27' });
  assert.equal(q8[0].same, true, "unsloth's Q8_0 is the catalog file");
  assert.match(studyWords(q8[0]), /unsloth's Q8_0 KLD 0\.000634/);
  const q4 = quantStudiesFor(artifact('q27', 'UD-Q4_K_M', 'gguf'), { modelId: 'q27' });
  assert.equal(q4[0].same, false);
  assert.ok(q4[0].rows.every((r) => r.bits === 4));
  assert.match(studyWords(q4[0]), /this file was not measured/);
});
check('KV-cache study: every GGUF version of its model, none for MLX', () => {
  const kv = quantStudiesFor(artifact('q9', 'Q4_K_M', 'gguf'), { modelId: 'q9' });
  assert.equal(kv.length, 1);
  assert.equal(kv[0].kind, 'kvCache');
  assert.match(
    studyWords(kv[0]),
    /with Q8_0 weights: SWE-bench Lite resolved f16 cache 100 and 97/,
  );
  assert.deepEqual(quantStudiesFor(artifact('q9', '4bit', 'mlx'), { modelId: 'q9' }), []);
});
check('the docs name every imported source with its licence', () => {
  const doc = readFileSync(new URL('../docs/DATA_SOURCES.md', import.meta.url), 'utf8');
  for (const s of [
    'JacobPEvans/mlx-benchmarks',
    'ml-energy/benchmark-v3',
    'spheron/qwen38-27b-thinking-quantization',
    'AtomicChat/Qwen3.8-27B-GGUF-metrics',
    'burakaydinofficial/Quantuzo',
  ])
    assert.ok(doc.includes(s), s);
});

const failures = [];
for (const [name, fn] of checks) {
  try {
    fn();
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}
if (failures.length) {
  console.error(`speed-energy: ${failures.length} failure(s)\n${failures.join('\n')}`);
  process.exit(1);
}
const n = data.rows.filter((r) => r.src === MLXB).length;
console.log(
  `speed-energy: ${n} mlx-benchmarks rows shown; ${Q.quant.studies.length} single-model studies; all checks pass`,
);
