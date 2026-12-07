// Checks the hardware and model metadata imports offline:
//   node app/metadata.check.mjs
// Epoch AI hardware (epoch.js, epoch-hardware.json):
// - on a fixture: a missing or derived value is filled, a vendor value is never overwritten (a
//   disagreement is reported instead), a system-scope figure never takes a per-chip one, form
//   factors that disagree fill nothing, and blank or zero CSV cells are null;
// - on the snapshot: every value the plan fills is in the catalog, labelled Epoch AI (CC BY), and
//   nothing else is; every replaced value was marked derived; the rented kinds added have offers;
// - on screen: the data sheet and a rental's speed name Epoch AI beside the figures it gave.
// Hub metadata (hub-stats.js, hub-stats.json):
// - on a fixture: hub-stats rows and Hub API responses read the same; mismatches are reported;
// - on the snapshot: every model and artifact repo in the catalog has a record with its source.
import assert from 'node:assert/strict';
import catalog from './catalog.json' with { type: 'json' };
import epochFile from './epoch-hardware.json' with { type: 'json' };
import hubFile from './hub-stats.json' with { type: 'json' };
import rentalsFile from './offers/rentals.json' with { type: 'json' };
import {
  EPOCH,
  HARDWARE_MAP,
  NEW_RENTALS,
  RENTAL_MAP,
  epochRow,
  parseCsv,
  planEpoch,
} from './epoch.js';
import { compareHub, licenceTag, normalise, reposOf } from './hub-stats.js';
import { rentalMachineOf, rentalSpeedOf } from './capacity.js';

globalThis.matchMedia ??= () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
});

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------- Epoch fixture
const CSV_HEAD =
  'Hardware name,Manufacturer,Type,Notes,Release date,Release price (USD),Tensor-FP16/BF16 performance (FLOP/s),Memory (bytes),Memory bandwidth (byte/s),TDP (W),Source for the price,Last modified';
const csvRow = (name, { usd = '', fp16 = '', bw = '', tdp = '', mem = '' } = {}) =>
  `"${name}",NVIDIA,GPU,"a note, with a comma\nand a ""quoted"" line",2025-01-01,${usd},${fp16},${mem},${bw},${tdp},,2026-01-01`;
const fixtureRows = parseCsv(
  [
    CSV_HEAD,
    csvRow('NVIDIA H200 SXM', {
      fp16: '989500000000000.0',
      bw: '4800000000000.0',
      tdp: '700.0',
      usd: '30000',
    }),
    csvRow('NVIDIA B200', { fp16: '2250000000000000.0', bw: '7700000000000.0', tdp: '1000' }),
    csvRow('NVIDIA H100 SXM5 80GB', {
      fp16: '989500000000000.0',
      bw: '3350000000000.0',
      tdp: '700',
    }),
    csvRow('NVIDIA H100 PCIe', { fp16: '756000000000000.0', bw: '2040000000000.0', tdp: '350' }),
    csvRow('NVIDIA VR200 (Vera Rubin)', { tdp: '2300', bw: '0' }),
    csvRow('NVIDIA GB200', { bw: '8000000000000', fp16: '2500000000000000', usd: '0' }),
  ].join('\r\n') + '\r\n',
).map(epochRow);

check('epoch: CSV with quoted newlines; blank and zero cells are null', () => {
  assert.equal(fixtureRows.length, 6);
  const vr = fixtureRows.find((r) => r.name === 'NVIDIA VR200 (Vera Rubin)');
  assert.equal(vr.bandwidthGBs, null, 'zero bandwidth is unknown');
  assert.equal(vr.tflopsFp16, null, 'blank is unknown');
  assert.equal(vr.tdpW, 2300);
  const gb = fixtureRows.find((r) => r.name === 'NVIDIA GB200');
  assert.equal(gb.releaseUsd, null, 'a zero price is unknown');
  assert.equal(gb.bandwidthGBs, 8000);
  assert.equal(fixtureRows.find((r) => r.name === 'NVIDIA H200 SXM').tflopsFp16, 989.5);
});

check('epoch: fills missing or derived values only; vendor values stay and are reported', () => {
  const fixture = {
    hardware: [
      {
        id: 'hgxh200',
        memory: 'dedicated',
        gpuBandwidthGBs: 4800,
        tflopsFp16: 900,
        tflopsFp16Note: '[derived] sparse ÷ 2',
        power: { watts: null, scope: 'gpu' },
        price: { usd: null, scope: 'system' },
      },
      {
        id: 'dgxb200',
        memory: 'dedicated',
        gpuBandwidthGBs: 8000,
        gpuBandwidthSource: 'https://vendor.example/b200',
        tflopsFp16: 2250,
        power: { watts: 14300, scope: 'system' },
        price: { usd: null, scope: 'system' },
      },
      {
        id: 'hgxrubin',
        memory: 'dedicated',
        gpuBandwidthGBs: 22000,
        tflopsFp16: 4000,
        power: { watts: null, scope: 'gpu' },
        price: { usd: null, scope: 'system' },
      },
    ],
    rentalGpus: [{ gpu: 'h100-80gb', bandwidthGBs: 3350, source: 'https://vendor.example/h100' }],
  };
  const plan = planEpoch(fixture, fixtureRows);
  const fill = (id, field) => plan.fills.find((f) => f.id === id && f.field === field);
  // Derived → Epoch's value, with what it replaced; missing per-GPU power → Epoch's TDP.
  assert.deepEqual(fill('hgxh200', 'tflopsFp16').was, {
    value: 900,
    note: '[derived] sparse ÷ 2',
    source: null,
  });
  assert.equal(fill('hgxh200', 'tflopsFp16').value, 989.5);
  assert.equal(fill('hgxh200', 'power.watts').value, 700);
  // A system-scope price never takes a per-chip one.
  assert.equal(fill('hgxh200', 'price.usd'), undefined);
  assert.ok(plan.skipped.some((s) => s.id === 'hgxh200' && /scope/.test(s.reason)));
  // Vendor-sourced 8,000 GB/s vs Epoch 7,700: kept, reported.
  assert.equal(fill('dgxb200', 'gpuBandwidthGBs'), undefined);
  assert.deepEqual(
    plan.conflicts.map((c) => [c.id, c.field, c.ours, c.epoch]),
    [['dgxb200', 'gpuBandwidthGBs', 8000, 7700]],
  );
  // A mapped skip reason wins over a missing value.
  assert.equal(fill('hgxrubin', 'power.watts'), undefined);
  assert.ok(plan.skipped.some((s) => s.id === 'hgxrubin' && s.field === 'power.watts'));
  // SXM and PCIe disagree on FP16 and TDP: nothing filled from either.
  assert.equal(fill('h100-80gb', 'tflopsFp16'), undefined);
  assert.equal(fill('h100-80gb', 'tdpW'), undefined);
  // A rented kind with offers and no bandwidth becomes a row from Epoch.
  assert.equal(fill('gb200', 'bandwidthGBs').value, 8000);
  assert.equal(fill('gb200', 'releaseUsd'), undefined, 'no zero price');
  assert.ok(plan.newRentals.includes('gb200'));
});

// ---------------------------------------------------------------- Epoch snapshot
const plan = planEpoch(catalog, epochFile.rows);
const entryOf = (target, id) =>
  target === 'hardware'
    ? catalog.hardware.find((h) => h.id === id)
    : catalog.rentalGpus.find((g) => g.gpu === id);
const valueOf = (entry, field) => field.split('.').reduce((o, k) => o?.[k], entry);

check('epoch snapshot: licence, credit and the rows every map names', () => {
  assert.equal(epochFile.source, EPOCH.page);
  assert.equal(epochFile.licence, 'CC BY 4.0');
  assert.equal(epochFile.credit, 'Epoch AI (CC BY)');
  assert.match(epochFile.checked, DATE);
  assert.deepEqual(plan.missingRows, []);
  for (const r of epochFile.rows)
    for (const k of ['bandwidthGBs', 'tflopsFp16', 'tdpW', 'releaseUsd', 'memoryGb'])
      assert.ok(r[k] === null || r[k] > 0, `${r.name}.${k}: unknown is null, never 0`);
});

check('epoch snapshot: every planned fill is in the catalog, labelled; nothing else is', () => {
  assert.ok(plan.fills.length > 0);
  const planned = new Set(plan.fills.map((f) => `${f.target}:${f.id}:${f.field}`));
  for (const f of plan.fills) {
    const e = entryOf(f.target, f.id);
    assert.ok(e, `${f.target} ${f.id} is in the catalog`);
    assert.equal(valueOf(e, f.field), f.value, `${f.id}.${f.field} holds Epoch's value`);
    assert.ok(
      e.epoch?.fields?.includes(f.field),
      `${f.id}.${f.field} is listed in its epoch object`,
    );
  }
  const labelled = [
    ...catalog.hardware.map((h) => ['hardware', h.id, h]),
    ...catalog.rentalGpus.map((g) => ['rentalGpus', g.gpu, g]),
  ].filter(([, , e]) => e.epoch);
  for (const [target, id, e] of labelled) {
    assert.equal(e.epoch.credit, 'Epoch AI (CC BY)', id);
    assert.equal(e.epoch.licence, 'CC BY 4.0', id);
    assert.equal(e.epoch.source, EPOCH.page, id);
    assert.match(e.epoch.checked, DATE, id);
    for (const field of e.epoch.fields)
      assert.ok(
        planned.has(`${target}:${id}:${field}`),
        `${id}.${field} labelled Epoch but not planned`,
      );
    // A replaced value was ours only if it was marked derived.
    for (const [field, was] of Object.entries(e.epoch.replaced ?? {}))
      assert.match(was.note ?? '', /^\[derived\]/, `${id}.${field} replaced a vendor value`);
  }
  for (const id of Object.keys(HARDWARE_MAP)) {
    const h = entryOf('hardware', id);
    if (h.epoch?.fields?.includes('tflopsFp16')) {
      assert.equal(h.tflopsFp16Source, EPOCH.page, id);
      assert.match(h.tflopsFp16Note, /^Epoch AI \(CC BY\): /, id);
    }
  }
});

check('epoch snapshot: disagreements keep our vendor value', () => {
  assert.ok(plan.conflicts.length > 0);
  for (const c of plan.conflicts) {
    const e = entryOf(c.target, c.id);
    assert.equal(valueOf(e, c.field), c.ours, `${c.id}.${c.field}`);
    assert.notEqual(valueOf(e, c.field), c.epoch, `${c.id}.${c.field}`);
    assert.ok(!e.epoch?.fields?.includes(c.field), `${c.id}.${c.field} not labelled Epoch`);
  }
});

check('epoch snapshot: rentalGpus rows from Epoch are rented kinds that had no bandwidth', () => {
  const rented = new Set(rentalsFile.rentals.map((r) => r.gpu));
  for (const gpu of Object.keys(NEW_RENTALS)) {
    const g = entryOf('rentalGpus', gpu);
    assert.ok(g, `${gpu} added to rentalGpus`);
    assert.ok(rented.has(gpu), `${gpu} has rental offers`);
    assert.equal(g.source, EPOCH.page, gpu);
    assert.match(g.note, /^Epoch AI \(CC BY\): /, gpu);
    assert.ok(g.epoch.fields.includes('bandwidthGBs'), gpu);
  }
  for (const gpu of Object.keys(RENTAL_MAP)) assert.ok(entryOf('rentalGpus', gpu), gpu);
});

check('epoch on screen: data sheet and rental speed name Epoch AI beside its figures', async () => {
  const { deriveContext } = await import('./providers.js');
  const { sheetData } = await import('./datasheet.js');
  const sheet = sheetData(
    deriveContext({
      model: 'q36',
      hw: 'hgxh200',
      recipe: 'FP8',
      engine: 'vllm',
      ctx: 32768,
      concurrency: 1,
    }),
  );
  assert.match(sheet.rows.find((r) => r.key === 'compute').value, /Epoch AI \(CC BY\)/);
  assert.ok(sheet.sources.includes(`${EPOCH.page} (Epoch AI (CC BY))`));
  // A rented L40 takes Epoch's tensor rate; a GB200 rental is now estimated at all.
  assert.equal(rentalMachineOf({ gpu: 'l40-48gb', vramGb: 48 }).hw.tflopsFp16, 181);
  const q4 = catalog.models.find((m) => m.id === 'ornith9').artifacts.find((a) => a.q === 'Q4_K_M');
  const gb = rentalSpeedOf({ modelId: 'ornith9', artifact: q4, gpu: 'gb200', vramGb: 192 });
  assert.ok(gb?.perStreamTps > 0);
  assert.equal(gb.source, EPOCH.page);
  assert.match(
    gb.note,
    /^Epoch AI \(CC BY\): NVIDIA GB200, 8,000 GB\/s; 2,500 TFLOPS FP16 per GPU: Epoch AI \(CC BY\)$/,
  );
  const l40 = rentalSpeedOf({ modelId: 'ornith9', artifact: q4, gpu: 'l40-48gb', vramGb: 48 });
  assert.match(l40.note, /181 TFLOPS FP16 per GPU: Epoch AI \(CC BY\)/);
});

// ---------------------------------------------------------------- hub-stats
const hubRow = {
  id: 'org/Model-GGUF',
  createdAt: '2026-08-13',
  downloads: 10,
  downloadsAllTime: 0,
  safetensors: null,
  gguf: { total: 27320697856, architecture: 'qwen35', context_length: 262144 },
  baseModels: { relation: 'quantized', models: [{ id: 'org/Model' }] },
  tags: ['license:apache-2.0'],
};
const apiRow = {
  ...hubRow,
  _id: 'x',
  createdAt: '2026-08-13T08:28:40.000Z',
  gguf: { ...hubRow.gguf, chat_template: '{{ x }}', bos_token: '<s>' },
  baseModels: { relation: 'quantized', models: [{ _id: 'y', id: 'org/Model' }] },
  tags: ['gguf', 'license:apache-2.0', 'region:us'],
};

check('hub-stats: a hub-stats row and a Hub API response read the same', () => {
  const a = normalise(hubRow, 'hub-stats');
  const b = normalise(apiRow, 'api');
  assert.deepEqual({ ...a, via: null }, { ...b, via: null });
  assert.equal(a.downloadsAllTime, 0);
  assert.equal(a.params, null, 'no safetensors count is unknown');
  assert.deepEqual(a.gguf, { params: 27320697856, architecture: 'qwen35', contextLength: 262144 });
  assert.equal(licenceTag('other (Llama 4 Community License)'), 'other');
  assert.equal(licenceTag('Llama 3.3 Community License'), 'llama3.3');
});

check('hub-stats: mismatches with pinned values are reported, matches are not', () => {
  const cat = {
    models: [
      {
        id: 'm',
        repo: 'org/Model',
        paramsB: 27.8,
        created: '2026-08-05',
        licence: 'Apache-2.0',
        contextMax: 262144,
        artifacts: [
          { q: 'Q4', format: 'gguf', repo: 'org/Model-GGUF' },
          { q: '4bit', format: 'mlx', repo: 'other/Model-4bit' },
          { q: 'Q8', format: 'gguf', repo: 'gone/Model-GGUF' },
        ],
      },
    ],
  };
  const recs = [
    normalise(
      {
        id: 'org/Model',
        createdAt: '2026-08-06',
        safetensors: { total: 27781427952 },
        tags: ['license:mit'],
      },
      'hub-stats',
    ),
    normalise(hubRow, 'hub-stats'),
    normalise({ id: 'other/Model-4bit', baseModels: null }, 'api'),
  ];
  const kinds = compareHub(cat, recs).map((x) => `${x.repo}:${x.kind}`);
  assert.deepEqual(kinds, [
    'org/Model:created',
    'org/Model:licence',
    'other/Model-4bit:base',
    'gone/Model-GGUF:missing',
  ]);
  // 27.8 vs 27.78 is rounding; the GGUF's 27.32 (no vision tower) is within 2%.
});

check('hub-stats snapshot: every catalog repo has a sourced record', () => {
  assert.equal(hubFile.licence, 'Apache-2.0');
  assert.equal(hubFile.source, 'https://huggingface.co/datasets/cfahlgren1/hub-stats');
  assert.match(hubFile.checked, DATE);
  assert.match(String(hubFile.snapshot.sha), /^[0-9a-f]{40}$/);
  const have = new Map(hubFile.records.map((r) => [r.repo, r]));
  const missing = reposOf(catalog).filter((r) => !have.has(r));
  assert.deepEqual(missing, [], 'run npm run catalog:refresh');
  for (const r of hubFile.records) {
    assert.ok(['hub-stats', 'api'].includes(r.via), r.repo);
    assert.match(r.created, DATE, r.repo);
    for (const k of ['params', 'downloads30d'])
      assert.ok(r[k] === null || Number.isInteger(r[k]), `${r.repo}.${k}`);
    if (r.gguf) assert.ok(r.gguf.params === null || r.gguf.params > 0, r.repo);
  }
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${err.message}`);
  }
}
console.log(`${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exitCode = 1;
