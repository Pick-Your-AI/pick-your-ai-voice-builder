// Epoch AI's Machine Learning Hardware data (CC BY 4.0) into the catalog, as a labelled gap-filler.
// The mapping and the rules are pure and live in epoch.js.
//
// Run: npm run hardware:epoch   downloads Epoch's own CSV (https://epoch.ai/data/ml_hardware.csv),
//                               fills catalog gaps (missing or derived values only, each recorded in
//                               the entry's `epoch` object), adds the rented GPU kinds listed in
//                               epoch.js NEW_RENTALS to `rentalGpus`, and writes epoch-hardware.json
//                               (the Epoch rows used) and epoch-report.md (fills, disagreements with
//                               our vendor values, what was not filled and why).
// Options: --from <dir>   read ml_hardware.csv from <dir> instead of downloading it
//          --save <dir>   also save the downloaded CSV to <dir> (raw data stays outside git)
//          --dry-run      print the summary, write nothing
// catalog.json is edited in place: only the filled values change, the rest keeps its formatting.
// Re-running with the same CSV on the same day changes nothing.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';
import {
  EPOCH,
  NEW_RENTALS,
  candidatesOf,
  epochRow,
  fillNote,
  mappedNames,
  parseCsv,
  planEpoch,
  provenance,
  reportMarkdown,
} from './epoch.js';

const here = dirname(fileURLToPath(import.meta.url));
const CSV = 'ml_hardware.csv';
const OUT = 'epoch-hardware.json';
const REPORT = 'epoch-report.md';
const CATALOG = 'catalog.json';

// ---------------------------------------------------------------- JSON text editing
// catalog.json is hand-formatted by Prettier from hand-edited text, so a parse-and-stringify round
// trip would reflow it. These helpers splice values into the original text instead.

const WS = /\s/;
function skipWs(t, i) {
  while (i < t.length && WS.test(t[i])) i++;
  return i;
}
/** End (exclusive) of the JSON value starting at `i`. */
function valueEnd(t, i) {
  i = skipWs(t, i);
  const ch = t[i];
  if (ch === '"') {
    for (i++; t[i] !== '"'; i++) if (t[i] === '\\') i++;
    return i + 1;
  }
  if (ch === '{' || ch === '[') {
    let depth = 0;
    for (; i < t.length; i++) {
      const c = t[i];
      if (c === '"') i = valueEnd(t, i) - 1;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    throw new Error('unterminated JSON value');
  }
  const m = /^[^,}\]\s]+/.exec(t.slice(i));
  return i + m[0].length;
}
/** Members of the object at `start`: { key, keyStart, start, end } (value span). */
function members(t, start) {
  const out = [];
  let i = skipWs(t, start + 1);
  while (t[i] !== '}') {
    const keyStart = i;
    const keyEnd = valueEnd(t, i);
    const key = JSON.parse(t.slice(keyStart, keyEnd));
    const vs = skipWs(t, skipWs(t, keyEnd) + 1);
    const ve = valueEnd(t, vs);
    out.push({ key, keyStart, start: vs, end: ve });
    i = skipWs(t, ve);
    if (t[i] === ',') i = skipWs(t, i + 1);
  }
  return { members: out, close: i };
}
/** Elements of the array at `start`: { start, end }. */
function elements(t, start) {
  const out = [];
  let i = skipWs(t, start + 1);
  while (t[i] !== ']') {
    const e = valueEnd(t, i);
    out.push({ start: i, end: e });
    i = skipWs(t, e);
    if (t[i] === ',') i = skipWs(t, i + 1);
  }
  return { elements: out, close: i };
}
/** Start of the value at `path` (keys and array indexes) in `t`. */
function locate(t, path) {
  let at = skipWs(t, 0);
  for (const step of path) {
    if (typeof step === 'number') at = elements(t, at).elements[step].start;
    else {
      const hit = members(t, at).members.find((m) => m.key === step);
      if (!hit) throw new Error(`no key ${step} at ${path.join('.')}`);
      at = hit.start;
    }
  }
  return at;
}
/** Set (replace or append) or delete (value undefined) keys of the object at `path`. */
function setKeys(t, path, updates) {
  // Work from the end of the object backwards so earlier offsets stay valid.
  const at = locate(t, path);
  const { members: ms, close } = members(t, at);
  const edits = [];
  const appended = [];
  for (const [key, value] of Object.entries(updates)) {
    const i = ms.findIndex((m) => m.key === key);
    if (i < 0) {
      if (value !== undefined) appended.push(`${JSON.stringify(key)}: ${JSON.stringify(value)}`);
    } else if (value === undefined) {
      // Remove the member with the comma before it (or after it, for the first member).
      const from = i > 0 ? ms[i - 1].end : ms[i].keyStart;
      const to = i > 0 ? ms[i].end : (ms[i + 1]?.keyStart ?? ms[i].end);
      edits.push([from, to, '']);
    } else edits.push([ms[i].start, ms[i].end, JSON.stringify(value)]);
  }
  if (appended.length) {
    const last = ms.at(-1);
    edits.push(
      last ? [last.end, last.end, `, ${appended.join(', ')}`] : [close, close, appended.join(', ')],
    );
  }
  for (const [from, to, text] of edits.sort((a, b) => b[0] - a[0]))
    t = t.slice(0, from) + text + t.slice(to);
  return t;
}
/** Append `value` to the array at `path`. */
function append(t, path, value) {
  const { elements: es, close } = elements(t, locate(t, path));
  const end = es.length ? es.at(-1).end : close;
  return t.slice(0, end) + `${es.length ? ', ' : ''}${JSON.stringify(value)}` + t.slice(end);
}

// ---------------------------------------------------------------- apply

const fmt = (v) => v.toLocaleString('en-US');

function applyPlan(text, catalog, plan, checked, rows) {
  const byEntry = new Map();
  for (const f of plan.fills) {
    const k = `${f.target}:${f.id}`;
    byEntry.set(k, [...(byEntry.get(k) ?? []), f]);
  }
  for (const [k, fills] of byEntry) {
    const [target, id] = k.split(/:(.*)/s);
    const epoch = provenance(fills, checked, rows);
    if (target === 'hardware') {
      const i = catalog.hardware.findIndex((h) => h.id === id);
      const h = catalog.hardware[i];
      const top = { epoch };
      for (const f of fills) {
        const note = fillNote(f);
        if (f.field === 'tflopsFp16')
          Object.assign(top, {
            tflopsFp16: f.value,
            tflopsFp16Note: note,
            tflopsFp16Source: EPOCH.page,
          });
        else if (f.field === 'gpuBandwidthGBs')
          Object.assign(top, {
            gpuBandwidthGBs: f.value,
            gpuBandwidthNote: note,
            gpuBandwidthSource: EPOCH.page,
            gpuBandwidthStatus: undefined,
            bandwidth: `${fmt(f.value)} GB/s`,
            bandwidthSpoken: `${fmt(f.value)} gigabytes per second`,
          });
        else if (f.field === 'power.watts')
          text = setKeys(text, ['hardware', i, 'power'], {
            watts: f.value,
            note,
            source: EPOCH.page,
          });
        else if (f.field === 'price.usd')
          text = setKeys(text, ['hardware', i, 'price'], {
            usd: f.value,
            status: undefined,
            basis: note,
            date: rows.get(f.rows[0]).released ?? h.price.date,
            source: EPOCH.page,
          });
      }
      text = setKeys(text, ['hardware', i], top);
    } else {
      const i = catalog.rentalGpus.findIndex((g) => g.gpu === id);
      const values = Object.fromEntries(fills.map((f) => [f.field, f.value]));
      if (i >= 0) text = setKeys(text, ['rentalGpus', i], { ...values, epoch });
      else {
        const bw = fills.find((f) => f.field === 'bandwidthGBs');
        if (!bw) continue;
        const { bandwidthGBs, ...rest } = values;
        text = append(text, ['rentalGpus'], {
          gpu: id,
          bandwidthGBs,
          backend: NEW_RENTALS[id].backend,
          confidence: 'medium',
          source: EPOCH.page,
          note: fillNote(bw),
          checked,
          ...rest,
          epoch,
        });
      }
    }
  }
  return text;
}

// ---------------------------------------------------------------- main

async function format(name, text) {
  const file = join(here, name);
  const options = (await prettier.resolveConfig(file)) ?? {};
  return prettier.format(text, { ...options, filepath: file });
}

function write(name, text, dryRun) {
  let prev = null;
  try {
    prev = readFileSync(join(here, name), 'utf8');
  } catch {
    // first run
  }
  if (prev === text) return 'unchanged';
  if (!dryRun) writeFileSync(join(here, name), text);
  return dryRun ? 'would change (dry run)' : 'written';
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const arg = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : null);
  const from = arg('--from');
  const save = arg('--save');
  let csv;
  if (from) csv = readFileSync(join(from, CSV), 'utf8');
  else {
    const res = await fetch(EPOCH.download, {
      headers: { 'user-agent': 'PickYourAI-voice-demo-refresh' },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`${EPOCH.download}: HTTP ${res.status}`);
    csv = await res.text();
    if (save) {
      mkdirSync(save, { recursive: true });
      writeFileSync(join(save, CSV), csv);
    }
  }
  // The download day where the script runs (YYYY-MM-DD).
  const checked = new Date().toLocaleDateString('en-CA');
  const all = parseCsv(csv).map(epochRow);
  const used = new Set(mappedNames());
  const rows = new Map(all.filter((r) => used.has(r.name)).map((r) => [r.name, r]));

  const text = readFileSync(join(here, CATALOG), 'utf8');
  const catalog = JSON.parse(text);
  const plan = planEpoch(catalog, all);
  if (plan.missingRows.length)
    throw new Error(`Epoch rows not found (renamed upstream?): ${plan.missingRows.join(', ')}`);
  const patched = await format(CATALOG, applyPlan(text, catalog, plan, checked, rows));

  const candidates = candidatesOf(all);
  const file = {
    about:
      "The rows of Epoch AI's Machine Learning Hardware data that catalog.json maps to (app/epoch.js), in catalog units: GB, GB/s, dense FP16/BF16 tensor TFLOPS, TDP W, release price USD. Unknown or zero is null. Written by app/epoch-import.mjs; epoch-report.md lists what was filled, where Epoch disagrees with our vendor values and what was not filled.",
    source: EPOCH.page,
    download: EPOCH.download,
    licence: EPOCH.licence,
    licenceUrl: EPOCH.licenceUrl,
    credit: EPOCH.credit,
    citation: EPOCH.citation,
    checked,
    rowsInFile: all.length,
    rows: [...rows.values()],
    candidates,
  };
  const statusCatalog = write(CATALOG, patched, dryRun);
  const statusJson = write(OUT, await format(OUT, JSON.stringify(file)), dryRun);
  const statusMd = write(
    REPORT,
    await format(REPORT, reportMarkdown({ file, plan, catalog })),
    dryRun,
  );
  console.log(
    `Epoch AI hardware (${checked}): ${all.length} rows, ${rows.size} mapped; ${plan.fills.length} values filled, ${plan.newRentals.length} rentalGpus rows from Epoch, ${plan.conflicts.length} disagreements kept as ours, ${plan.skipped.length} not filled, ${candidates.length} other data-centre accelerators listed`,
  );
  console.log(`${CATALOG}: ${statusCatalog}; ${OUT}: ${statusJson}; ${REPORT}: ${statusMd}`);
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
