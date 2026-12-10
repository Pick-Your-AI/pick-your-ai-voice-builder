// Epoch AI's Machine Learning Hardware data (CC BY 4.0) as a labelled gap-filler for the catalog's
// `hardware` and `rentalGpus`: memory bandwidth, dense FP16/BF16 tensor FLOP/s, TDP and release
// price. Pure functions shared by epoch-import.mjs and metadata.check.mjs; no I/O here.
//
// Rules (docs/DATA_SOURCES.md, "Epoch AI hardware"):
// - A value is filled only where ours is missing or marked derived. A vendor-sourced value is
//   never overwritten: where Epoch disagrees (beyond rounding), the pair goes in the report.
// - Each catalog id maps to the Epoch rows of every form factor it stands for. A field is filled
//   only when all those rows give the same value (an H100 rental may be SXM or PCIe: their
//   bandwidths differ, so nothing is filled from either).
// - Scope must match: Epoch's TDP and price are per chip, so a system-scope power or price is
//   never filled from them.
// - Each filled value is recorded in the entry's `epoch` object (Epoch's row names, the fields
//   filled, the values replaced, source, licence, credit and check date).

export const EPOCH = Object.freeze({
  page: 'https://epoch.ai/data/machine-learning-hardware',
  download: 'https://epoch.ai/data/ml_hardware.csv',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  credit: 'Epoch AI (CC BY)',
  citation:
    "Epoch AI, 'Data on machine learning hardware'. Published online at epoch.ai. Retrieved from 'https://epoch.ai/data/machine-learning-hardware' [online resource].",
});

/** Values within this relative difference are the same figure, rounded. */
export const SAME = 0.005;

const PRICE_SKIP =
  "Epoch's price cites a press report of a raised price ($13,250, 55% over MSRP), not a launch price; the catalog's machine prices are vendor list prices, never press figures";
const RUBIN_TDP_SKIP =
  "Epoch's VR200 is the Vera Rubin NVL72 GPU; an HGX Rubin NVL8 board is another form factor and NVIDIA has not published its per-GPU power";

/**
 * Catalog machines → the Epoch rows for their GPU. Machines not listed have no Epoch row for
 * the same product (see UNMATCHED). `skip` keeps a field out with the reason.
 */
export const HARDWARE_MAP = Object.freeze({
  desktop4090: { rows: ['NVIDIA GeForce RTX 4090'] },
  pro6000: { rows: ['NVIDIA RTX Pro 6000 Blackwell'], skip: { releaseUsd: PRICE_SKIP } },
  hgxh200: { rows: ['NVIDIA H200 SXM'] },
  dgxb200: { rows: ['NVIDIA B200'] },
  dgxb300: { rows: ['NVIDIA B300 (Blackwell Ultra)'] },
  mi355x8: { rows: ['AMD Instinct MI355X'] },
  hgxrubin: { rows: ['NVIDIA VR200 (Vera Rubin)'], skip: { tdpW: RUBIN_TDP_SKIP } },
});

/** Rented GPU kinds (catalog `rentalGpus`, rentals.json `gpu`) → Epoch rows, one per form factor. */
export const RENTAL_MAP = Object.freeze({
  'a100-40gb': { rows: ['NVIDIA A100 SXM4 40 GB', 'NVIDIA A100 PCIe'] },
  'h100-80gb': { rows: ['NVIDIA H100 SXM5 80GB', 'NVIDIA H100 PCIe'] },
  'h100-nvl-94gb': { rows: ['NVIDIA H100 NVL'] },
  'h200-141gb': { rows: ['NVIDIA H200 SXM'] },
  b200: { rows: ['NVIDIA B200'] },
  'l40-48gb': { rows: ['NVIDIA L40'] },
  'l4-24gb': { rows: ['NVIDIA L4'] },
  'a10-24gb': { rows: ['NVIDIA A10 PCIe'] },
  'mi300x-192gb': { rows: ['AMD Instinct MI300X'] },
  'mi350x-288gb': { rows: ['AMD Instinct MI350X'] },
  b300: { rows: ['NVIDIA B300 (Blackwell Ultra)'] },
  'mi355x-288gb': { rows: ['AMD Instinct MI355X'] },
  'rubin-288gb': { rows: ['NVIDIA VR200 (Vera Rubin)'], skip: { tdpW: RUBIN_TDP_SKIP } },
});

/**
 * Rented GPU kinds with offers in rentals.json but no catalog bandwidth (so no speed estimate):
 * added to `rentalGpus` from Epoch. Backend is the vendor's (all CUDA).
 */
export const NEW_RENTALS = Object.freeze({
  gb200: { rows: ['NVIDIA GB200'], backend: 'CUDA' },
  'rtx-a6000-48gb': { rows: ['NVIDIA RTX A6000'], backend: 'CUDA' },
  'rtx-3090-24gb': { rows: ['NVIDIA GeForce RTX 3090'], backend: 'CUDA' },
  'v100-16gb': {
    rows: ['NVIDIA Tesla V100 SXM2 16 GB', 'NVIDIA Tesla V100 PCIe 16 GB'],
    backend: 'CUDA',
  },
});

/** Catalog entries checked against Epoch and left unmatched, with the reason (for the report). */
export const UNMATCHED = Object.freeze({
  hardware: {
    dgxstation:
      "GB300 Desktop Superchip (252 GB, 7.1 TB/s); Epoch's GB300 row is the 288 GB, 8 TB/s data-centre part",
    rtxproserver:
      'Server Edition (1,597 GB/s); Epoch has only the Workstation Edition (1,792 GB/s)',
    rtxproserver2:
      'Server Edition (1,597 GB/s); Epoch has only the Workstation Edition (1,792 GB/s)',
    rtxproserver4:
      'Server Edition (1,597 GB/s); Epoch has only the Workstation Edition (1,792 GB/s)',
  },
  rentalGpus: {
    'a100-80gb':
      'providers do not state SXM or PCIe; Epoch has the SXM4 80 GB card only (its "A100 PCIe" row is the 40 GB card)',
    'h200-nvl-143gb': 'no H200 NVL row in Epoch',
    'l40s-48gb': 'no L40S row in Epoch',
    'rtx-pro-6000-96gb':
      'rentals mix Server, Workstation and Max-Q editions; Epoch has only the Workstation Edition',
  },
  newRentals: {
    'gh200-96gb':
      "Epoch's GH200 row gives no memory size and 4.9 TB/s, the 144 GB HBM3e version's figure; the 96 GB HBM3 version is slower",
    'rtx-6000-ada-48gb': 'Epoch gives no memory bandwidth for the RTX 6000 Ada',
  },
});

/** What we know about a disagreement, where the two figures are both right in their own terms. */
export const CONFLICT_NOTES = Object.freeze({
  'desktop4090.tflopsFp16':
    "NVIDIA's whitepaper lists 330.3 dense with FP16 accumulate and 165.2 with FP32 accumulate; the catalog uses the FP32-accumulate figure",
  'mi355x8.tflopsFp16': "AMD's page rounds to 2.5 PFLOPS; Epoch gives 2,516.6",
});

// ---------------------------------------------------------------- CSV

/** RFC 4180 CSV → array of objects keyed by the header row (quoted fields may hold newlines). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((c) => c !== ''));
  const header = head.map((h) => h.replace(/^\uFEFF/, '').trim());
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

const num = (s) => {
  const v = Number(String(s ?? '').trim());
  return String(s ?? '').trim() !== '' && Number.isFinite(v) && v > 0 ? v : null;
};
const round = (v, places) => (v == null ? null : Math.round(v * 10 ** places) / 10 ** places);
const firstUrl = (s) => String(s ?? '').match(/https?:\/\/\S+/)?.[0] ?? null;

/** One Epoch CSV row → the compact row we keep (catalog units; unknown or zero is null). */
export function epochRow(r) {
  return {
    name: r['Hardware name'].trim(),
    manufacturer: r.Manufacturer?.trim() || null,
    type: r.Type?.trim() || null,
    released: r['Release date']?.trim() || null,
    memoryGb: round(num(r['Memory (bytes)']) && num(r['Memory (bytes)']) / 1e9, 1),
    bandwidthGBs: round(
      num(r['Memory bandwidth (byte/s)']) && num(r['Memory bandwidth (byte/s)']) / 1e9,
      1,
    ),
    tflopsFp16: round(
      num(r['Tensor-FP16/BF16 performance (FLOP/s)']) &&
        num(r['Tensor-FP16/BF16 performance (FLOP/s)']) / 1e12,
      2,
    ),
    tdpW: num(r['TDP (W)']),
    releaseUsd: num(r['Release price (USD)']),
    priceSource: firstUrl(r['Source for the price']),
    lastModified: r['Last modified']?.trim().slice(0, 10) || null,
  };
}

/** Every Epoch row name the maps use. */
export function mappedNames() {
  return [
    ...new Set(
      [HARDWARE_MAP, RENTAL_MAP, NEW_RENTALS].flatMap((m) =>
        Object.values(m).flatMap((x) => x.rows),
      ),
    ),
  ];
}

// ---------------------------------------------------------------- rental candidates

// Data-centre accelerators of the GPU vendors rental providers carry. Anything else in Epoch's
// table (TPUs, in-house chips, consumer and workstation cards) is not a rental candidate.
const DATACENTRE = /^(NVIDIA|AMD|Intel)\b/;
const NOT_DATACENTRE = /GeForce|Quadro|TITAN|Titan|RTX A\d|RTX 6000|RTX Pro|Radeon RX/;
/** Epoch rows that are not further candidates, and why. */
export const NOT_CANDIDATES = Object.freeze({
  'NVIDIA GH200': 'the rented gh200-96gb kind (see Not matched)',
  'NVIDIA A100 SXM4 80 GB': 'the rented a100-80gb kind (see Not matched)',
  'NVIDIA A100': 'the A100 40 GB card again, with no form factor',
  'NVIDIA GH100': "the H100's GPU die, not a product",
});

/** Epoch's other data-centre accelerators since 2020 with a known bandwidth (none is rented here). */
export function candidatesOf(all) {
  const used = new Set(mappedNames());
  return all
    .filter(
      (r) =>
        !used.has(r.name) &&
        !NOT_CANDIDATES[r.name] &&
        DATACENTRE.test(r.name) &&
        !NOT_DATACENTRE.test(r.name) &&
        r.bandwidthGBs != null &&
        (r.released ?? '') >= '2020',
    )
    .map(({ name, memoryGb, bandwidthGBs, tflopsFp16, released }) => ({
      name,
      memoryGb,
      bandwidthGBs,
      tflopsFp16,
      released,
    }));
}

// ---------------------------------------------------------------- plan

const same = (a, b) => Math.abs(a - b) <= SAME * Math.max(Math.abs(a), Math.abs(b));

/** The value all of `rows` agree on for `field`, else null (with why). */
function agreed(rows, field) {
  const vals = rows.map((r) => r[field]);
  if (vals.some((v) => v == null))
    return { value: null, why: vals.every((v) => v == null) ? 'none' : 'partial' };
  if (vals.some((v) => !same(v, vals[0]))) return { value: null, why: 'form factors differ' };
  return { value: vals[0], why: null };
}

const isDerived = (note) => /^\[derived\]/.test(note ?? '');

/**
 * How each mapped catalog field stands against Epoch.
 * Hardware fields: gpuBandwidthGBs, tflopsFp16, power.watts (scope gpu), price.usd (scope gpu).
 * Rental fields: bandwidthGBs, tflopsFp16, tdpW, releaseUsd.
 * Returns { fills, conflicts, skipped, newRentals, missingRows }:
 * - fills: { target, id, field, value, rows, was } (was: our replaced value and note, or null)
 * - conflicts: { target, id, field, ours, source, epoch, rows } (ours kept)
 * - skipped: { target, id, field, epoch, reason }
 */
export function planEpoch(catalog, epochRows) {
  const byName = new Map(epochRows.map((r) => [r.name, r]));
  const missingRows = mappedNames().filter((n) => !byName.has(n));
  const fills = [];
  const conflicts = [];
  const skipped = [];
  const rowsOf = (names) => names.map((n) => byName.get(n)).filter(Boolean);

  // A field we hold: own (vendor-sourced), Epoch's (filled before), derived or missing.
  const consider = ({
    target,
    entry,
    id,
    field,
    ours,
    ourNote,
    ourSource,
    scopeOk,
    map,
    epochField,
  }) => {
    const rows = rowsOf(map.rows);
    if (rows.length !== map.rows.length) return;
    const { value, why } = agreed(rows, epochField);
    const filledBefore = entry.epoch?.fields?.includes(field);
    if (map.skip?.[epochField]) {
      if (value != null || why === 'partial')
        skipped.push({ target, id, field, epoch: value, reason: map.skip[epochField] });
      return;
    }
    if (value == null) {
      if (why === 'form factors differ' && ours == null)
        skipped.push({ target, id, field, epoch: null, reason: why });
      return;
    }
    if (!scopeOk) {
      if (ours == null)
        skipped.push({
          target,
          id,
          field,
          epoch: value,
          reason: 'scope: ours is per system, Epoch per chip',
        });
      return;
    }
    if (filledBefore || ours == null || isDerived(ourNote)) {
      const was = filledBefore
        ? (entry.epoch.replaced?.[field] ?? null)
        : ours == null
          ? null
          : { value: ours, note: ourNote ?? null, source: ourSource ?? null };
      fills.push({ target, id, field, value, rows: map.rows, was });
    } else if (!same(ours, value))
      conflicts.push({
        target,
        id,
        field,
        ours,
        source: ourSource ?? null,
        epoch: value,
        rows: map.rows,
      });
  };

  for (const h of catalog.hardware ?? []) {
    const map = HARDWARE_MAP[h.id];
    if (!map) continue;
    const base = { target: 'hardware', entry: h, id: h.id, map };
    consider({
      ...base,
      field: 'gpuBandwidthGBs',
      epochField: 'bandwidthGBs',
      ours: h.gpuBandwidthGBs ?? null,
      ourNote: h.gpuBandwidthStatus === 'derived' ? '[derived]' : h.gpuBandwidthNote,
      ourSource: h.gpuBandwidthSource ?? h.sources?.[0],
      scopeOk: h.memory === 'dedicated',
    });
    consider({
      ...base,
      field: 'tflopsFp16',
      epochField: 'tflopsFp16',
      ours: h.tflopsFp16 ?? null,
      ourNote: h.tflopsFp16Note,
      ourSource: h.tflopsFp16Source,
      scopeOk: h.memory === 'dedicated',
    });
    consider({
      ...base,
      field: 'power.watts',
      epochField: 'tdpW',
      ours: h.power?.watts ?? null,
      ourNote: h.power?.note,
      ourSource: h.power?.source,
      scopeOk: h.power?.scope === 'gpu',
    });
    consider({
      ...base,
      field: 'price.usd',
      epochField: 'releaseUsd',
      ours: h.price?.usd ?? null,
      ourNote: h.price?.basis,
      ourSource: h.price?.source,
      scopeOk: h.price?.scope === 'gpu',
    });
  }

  const rentalFields = [
    ['bandwidthGBs', 'bandwidthGBs'],
    ['tflopsFp16', 'tflopsFp16'],
    ['tdpW', 'tdpW'],
    ['releaseUsd', 'releaseUsd'],
  ];
  const rentals = new Map((catalog.rentalGpus ?? []).map((g) => [g.gpu, g]));
  for (const [gpu, map] of [...Object.entries(RENTAL_MAP), ...Object.entries(NEW_RENTALS)]) {
    const g = rentals.get(gpu) ?? { gpu };
    for (const [field, epochField] of rentalFields)
      consider({
        target: 'rentalGpus',
        entry: g,
        id: gpu,
        map,
        field,
        epochField,
        ours: g[field] ?? null,
        ourNote: g.epoch?.fields?.includes(field) ? null : g.note,
        ourSource: g.source,
        scopeOk: true,
      });
  }
  const newRentals = Object.keys(NEW_RENTALS).filter(
    (gpu) => !rentals.has(gpu) || rentals.get(gpu).epoch?.fields?.includes('bandwidthGBs'),
  );
  return { fills, conflicts, skipped, newRentals, missingRows };
}

// ---------------------------------------------------------------- notes and labels

const fmt = (v) => v.toLocaleString('en-US');
const UNIT = {
  gpuBandwidthGBs: 'GB/s',
  bandwidthGBs: 'GB/s',
  tflopsFp16: 'TFLOPS dense FP16/BF16 tensor',
  'power.watts': 'W TDP',
  tdpW: 'W TDP',
  'price.usd': 'USD release price',
  releaseUsd: 'USD release price',
};

/** The on-screen note for one filled value: the credit first, then what it replaced. */
export function fillNote(fill) {
  const was = fill.was?.note
    ? `; replaces the value derived here (${String(fill.was.note).replace(/^\[derived\]\s*/, '')})`
    : '';
  return `${EPOCH.credit}: ${fill.rows.join(' / ')}, ${fmt(fill.value)} ${UNIT[fill.field]}${was}`;
}

/** The `epoch` provenance object for one catalog entry, from its fills. */
export function provenance(fills, checked, rows) {
  const priceSources = [
    ...new Set(
      fills
        .filter((f) => f.field === 'releaseUsd' || f.field === 'price.usd')
        .flatMap((f) => f.rows.map((n) => rows.get(n)?.priceSource))
        .filter(Boolean),
    ),
  ];
  const replaced = Object.fromEntries(fills.filter((f) => f.was).map((f) => [f.field, f.was]));
  return {
    rows: [...new Set(fills.flatMap((f) => f.rows))],
    fields: fills.map((f) => f.field),
    ...(Object.keys(replaced).length ? { replaced } : {}),
    ...(priceSources.length ? { priceSources } : {}),
    source: EPOCH.page,
    licence: EPOCH.licence,
    credit: EPOCH.credit,
    checked,
  };
}

// ---------------------------------------------------------------- report

const cell = (v) =>
  v == null ? '—' : typeof v === 'number' ? fmt(v) : String(v).replace(/\|/g, '\\|');

/** The import report (epoch-report.md). */
export function reportMarkdown({ file, plan, catalog }) {
  const L = [
    '# Epoch AI hardware vs the catalog',
    '',
    `Generated by \`npm run hardware:epoch\` from Epoch AI's [Data on machine learning hardware](${EPOCH.page}) (${EPOCH.licence}, credit ${EPOCH.credit}): ${file.rowsInFile} rows, downloaded ${file.checked}. Values are filled only where ours is missing or marked derived; a vendor-sourced value is never overwritten.`,
    '',
    `## Filled (${plan.fills.length})`,
    '',
    '| Where | Id | Field | Value | Epoch row | Replaced |',
    '| --- | --- | --- | ---: | --- | --- |',
    ...plan.fills.map(
      (f) =>
        `| ${f.target} | ${f.id} | ${f.field} | ${cell(f.value)} | ${cell(f.rows.join(' / '))} | ${f.was ? cell(`${fmt(f.was.value)} (derived)`) : 'was missing'} |`,
    ),
    '',
    `New \`rentalGpus\` rows from Epoch: ${plan.newRentals.map((g) => `\`${g}\``).join(', ') || 'none'}.`,
    '',
    `## Epoch disagrees with our vendor-sourced value (${plan.conflicts.length}; ours kept)`,
    '',
    '| Where | Id | Field | Ours | Epoch | Epoch row | Our source | Note |',
    '| --- | --- | --- | ---: | ---: | --- | --- | --- |',
    ...plan.conflicts.map(
      (c) =>
        `| ${c.target} | ${c.id} | ${c.field} | ${cell(c.ours)} | ${cell(c.epoch)} | ${cell(c.rows.join(' / '))} | ${cell(c.source)} | ${cell(CONFLICT_NOTES[`${c.id}.${c.field}`])} |`,
    ),
    '',
    `## Not filled (${plan.skipped.length})`,
    '',
    '| Where | Id | Field | Epoch | Why |',
    '| --- | --- | --- | ---: | --- |',
    ...plan.skipped.map(
      (s) => `| ${s.target} | ${s.id} | ${s.field} | ${cell(s.epoch)} | ${cell(s.reason)} |`,
    ),
    '',
    '## Not matched',
    '',
    ...Object.entries(UNMATCHED.hardware).map(([id, why]) => `- \`hardware\` ${id}: ${why}.`),
    ...Object.entries(UNMATCHED.rentalGpus).map(([id, why]) => `- \`rentalGpus\` ${id}: ${why}.`),
    ...Object.entries(UNMATCHED.newRentals).map(
      ([id, why]) => `- rented ${id} (no \`rentalGpus\` row added): ${why}.`,
    ),
    `- Epoch has no row for the other ${(catalog.hardware ?? []).filter((h) => !HARDWARE_MAP[h.id] && !UNMATCHED.hardware[h.id]).length} catalog machines (RTX 50 series, Radeon, Arc, Apple, Strix Halo, DGX Spark, phones).`,
    '',
    `## Other Epoch data-centre accelerators (${file.candidates.length}; not added)`,
    '',
    'No rental offer in `offers/rentals.json` maps to these, so a `rentalGpus` row would never be used. Adding one first needs a GPU class in `offers/import.mjs` and a United Compute id in `offers/sources.js` (`UC_GPU`).',
    '',
    '| Epoch row | Memory GB | Bandwidth GB/s | FP16 TFLOPS | Released |',
    '| --- | ---: | ---: | ---: | --- |',
    ...file.candidates.map(
      (c) =>
        `| ${cell(c.name)} | ${cell(c.memoryGb)} | ${cell(c.bandwidthGBs)} | ${cell(c.tflopsFp16)} | ${cell(c.released)} |`,
    ),
    '',
  ];
  return L.join('\n');
}
