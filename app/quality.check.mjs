// Checks quality.json and quality.js offline (no network):
//   node app/quality.check.mjs
// - the file is small, covers only catalog and hosted API models, and holds only records cleared
//   for display: no Artificial Analysis data; non-commercial (SWE-bench leaderboard) records only
//   with the rights flag and their licence, labelled, and gone when the switch is off;
// - every score carries its source, check date and setting; vendor numbers are labelled;
// - each model gets 3–5 tasks, independent first and the vendor's beside it; unknown is never 0;
// - the Epoch Capabilities Index is the only single number, always with its interval;
// - related-model rows (Qwen3.8 Max for q24t) are never attributed to the catalog model;
// - quantization: the general ladder is labelled a general study, and publisher measurements
//   count as "this model" only for this model.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import catalog from './catalog.json' with { type: 'json' };
import api from './offers/api.json' with { type: 'json' };
import Q from './quality.json' with { type: 'json' };
import {
  QUALITY_TASKS,
  measuredWords,
  qualityFor,
  qualityHtml,
  qualityLines,
  quantQualityFor,
  quantWords,
} from './quality.js';
import { allowed } from './rights.js';

const here = dirname(fileURLToPath(import.meta.url));
const failures = [];
const check = (name, fn) => {
  try {
    fn();
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};

const CATALOG_IDS = catalog.models.map((m) => m.id);
const API_IDS = api.models.map((m) => m.id);
const IDS = new Set([...CATALOG_IDS, ...API_IDS]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

check('file is small', () => {
  const size = statSync(resolve(here, 'quality.json')).size;
  assert.ok(size < 150 * 1024, `${size} bytes`);
});
check('checked date', () => assert.match(Q.checked, DATE));
check('records name only catalog and hosted API models', () => {
  for (const r of Q.records) assert.ok(IDS.has(r.model), r.model);
});
check('records come only from sources cleared for display', () => {
  const cleared = new Set(['epoch', 'eci', 'lmarena', 'aider', 'swebench', 'vendor']);
  for (const r of Q.records) assert.ok(cleared.has(r.by), `${r.model} ${r.bench}: ${r.by}`);
  const text = JSON.stringify(Q.records) + JSON.stringify(Q.cards) + JSON.stringify(Q.quant);
  assert.ok(!/artificialanalysis/i.test(text), 'no Artificial Analysis data');
  for (const r of Q.quant.measured) assert.ok(!/^AA-/.test(r.bench), r.bench);
});
check('non-commercial records carry the rights flag and their licence', () => {
  const nc = Q.records.filter((r) => r.rights === 'nc');
  assert.ok(nc.length, 'the SWE-bench leaderboard rows are in');
  for (const r of Q.records) {
    const fromNc = Q.sources[r.via ?? r.by]?.rights === 'nc';
    const where = `${r.model} ${r.bench}`;
    assert.equal(r.rights === 'nc', fromNc, `${where}: rights flag`);
    if (fromNc) assert.equal(r.licence, Q.sources[r.via ?? r.by].licence, `${where}: licence`);
    else assert.doesNotMatch(r.licence ?? '', /NC/, `${where}: licence`);
  }
  for (const [id, s] of Object.entries(Q.sources))
    assert.equal(s.rights === 'nc', /\bNC\b/.test(s.licence), `${id}: rights flag`);
  // The one switch (rights.js): off, nothing non-commercial is left.
  const off = Q.records.filter((r) => allowed(r, false));
  assert.equal(off.length, Q.records.length - nc.length);
  assert.ok(!/CC-BY-NC|swebench\.com/i.test(JSON.stringify(off)), 'switched off');
});
check('every source is https with a licence', () => {
  for (const [id, s] of Object.entries(Q.sources)) {
    if (s.url) assert.match(s.url, /^https:\/\//, id);
    assert.ok(s.licence, `${id}: licence`);
  }
  for (const r of Q.records) {
    const url = r.url ?? Q.cards[r.model]?.url ?? Q.sources[r.by].url;
    assert.match(url ?? '', /^https:\/\//, `${r.model} ${r.bench}`);
  }
});
check('task benchmarks exist in the records', () => {
  const benches = new Set(Q.records.map((r) => r.bench));
  for (const t of QUALITY_TASKS)
    assert.ok(
      [...t.independent, ...t.vendor].some((b) => benches.has(b)),
      `${t.id}: no record matches`,
    );
});

// Every model: 3–5 tasks, sources and dates on every score, never a 0 for unknown.
for (const id of IDS) {
  check(`${id}: tasks and labels`, () => {
    const q = qualityFor(id);
    assert.ok(q.tasks.length >= 3 && q.tasks.length <= 5, `${q.tasks.length} tasks`);
    for (const t of q.tasks) {
      for (const s of [t.independent, t.sameTest, ...t.also, t.vendor].filter(Boolean)) {
        assert.match(s.url, /^https:\/\//, `${t.id}: url`);
        assert.match(s.checked, DATE, `${t.id}: date`);
        assert.ok(s.setting, `${t.id}: setting`);
        assert.ok(s.text && !/NaN|undefined/.test(s.text), `${t.id}: ${s.text}`);
        assert.equal(s.vendor, s.by === 'vendor');
        if (s.vendor) assert.match(s.label, /vendor-reported/i);
        else assert.doesNotMatch(s.label, /vendor/i);
        assert.notEqual(s.by, 'eci', 'the index is never a task score');
      }
      if (t.independent) assert.notEqual(t.independent.by, 'vendor');
      if (!t.known) assert.ok(!t.independent && !t.vendor);
    }
    if (!q.known) assert.ok(q.gap, 'missing evidence says why');
    if (q.eci) assert.ok(q.eci.ci?.length === 2 && q.eci.ciText, 'index with its interval');
  });
}

check('independent first: Epoch run, then LMArena, then leaderboard', () => {
  const q = qualityFor('gptoss120');
  assert.equal(q.all.reasoning.independent.by, 'epoch');
  assert.equal(q.all.reasoning.vendor.by, 'vendor');
  assert.equal(q.all.coding.independent.by, 'lmarena');
  assert.equal(q.all.coding.also[0].by, 'aider');
});
check('vendor and independent side by side when both exist', () => {
  const q = qualityFor('llama70');
  assert.ok(q.all.reasoning.independent && q.all.reasoning.vendor);
  assert.equal(q.all.reasoning.independent.text, '47.4%');
  assert.equal(q.all.reasoning.vendor.text, '50.5%');
});
check('SWE-bench on its own harness beside the vendor claim, labelled non-commercial', () => {
  const t = qualityFor('gptoss120').all.coding;
  assert.equal(t.independent.by, 'lmarena', 'precedence unchanged');
  assert.equal(t.vendor.text, '62.4%');
  assert.equal(t.sameTest?.by, 'swebench');
  assert.equal(t.sameTest.text, '26%');
  assert.equal(t.sameTest.rights, 'nc');
  assert.equal(t.sameTest.licence, 'CC-BY-NC-4.0');
  assert.ok(!t.also.includes(t.sameTest), 'shown once');
  const lines = qualityLines('gptoss120');
  const same = lines.findIndex((l) => l.startsWith('Coding, same test: 26%, SWE-bench Verified'));
  assert.ok(same >= 0 && lines[same + 1].startsWith('Coding, vendor: 62.4%'), lines.join('\n'));
  assert.ok(lines.includes(Q.ncCredit.replace(/\.$/, '')), 'non-commercial credit');
  assert.match(qualityHtml('gptoss120'), /26%.*non-commercial data.*62\.4%/s);
  // Without non-commercial data shown, no non-commercial credit.
  assert.equal(qualityFor('q27').nc, false);
  assert.ok(!qualityLines('q27').some((l) => /non-commercial/i.test(l)));
});
check('a vendor run listed on SWE-bench stays vendor-reported, credited to SWE-bench', () => {
  const q = qualityFor('amazon-nova:amazon.nova-premier');
  const v = q.all.coding.vendor;
  assert.equal(q.all.coding.independent, null);
  assert.equal(v.text, '42.4%');
  assert.match(v.label, /vendor-reported/i);
  assert.equal(v.sourceName, Q.sources.swebench.name);
  assert.equal(v.licence, 'CC-BY-NC-4.0');
  assert.match(v.caveat, /not checked by SWE-bench/);
});
check('reasoning setting: the stated one when run, else the best with its setting', () => {
  const low = qualityFor('gptoss20', { reasoning: 'low' }).all.reasoning.independent;
  assert.equal(low.text, '53.2%');
  assert.equal(low.matched, true);
  const any = qualityFor('gptoss20').all.reasoning.independent;
  assert.equal(any.effort, 'medium');
  assert.equal(any.others.length, 2, 'the other settings ride along');
  const notRun = qualityFor('gptoss20', { reasoning: 'xhigh' }).all.reasoning.independent;
  assert.equal(notRun.matched, false);
});
check('the index is the only single number', () => {
  const q = qualityFor('q27');
  assert.equal(q.eci.text, '152.6');
  assert.equal(q.eci.ciText, 'credible interval 150.6–154.7');
  assert.ok(!Object.keys(q).some((k) => /overall|average|blend|total/i.test(k)));
});
check('related-model rows are never attributed', () => {
  const related = Q.records.filter((r) => r.related);
  assert.ok(related.length >= 1);
  for (const r of related) {
    const q = qualityFor(r.model);
    assert.equal(q.eci, null, `${r.model} shows no index`);
    const shown = q.tasks.flatMap((t) => [t.independent, ...t.also, t.vendor]).filter(Boolean);
    assert.ok(!shown.some((s) => s.bench === r.bench && s.value === r.score));
    assert.ok(q.related.some((x) => x.entry === r.related));
  }
});
check('unknown is never 0', () => {
  for (const id of ['q35b', 'gemmae2', 'anthropic:claude-mythos-5-2']) {
    const q = qualityFor(id);
    assert.equal(q.known, false, id);
    assert.equal(q.eci, null);
    assert.ok(q.tasks.every((t) => !t.known));
    const lines = qualityLines(id).join(' ');
    assert.ok(!/\b0(\.0)?%/.test(lines), lines);
    assert.match(lines, /no benchmark found/);
  }
});
check('speech scores show where they exist (vendor-only, labelled)', () => {
  const q = qualityFor('gemmae4');
  const t = q.tasks.find((x) => x.id === 'listening');
  assert.ok(t?.vendor && !t.independent);
  assert.ok(q.tasks.length <= 5);
});
check('popover lines fit the rail popover', () => {
  for (const line of qualityLines('q27')) {
    const label = /^([^:]{1,28}):\s+(.+)$/.exec(line);
    assert.ok(label || !line.includes(': '), `label too long: ${line}`);
  }
});
check('HTML is escaped and links open safely', () => {
  const html = qualityHtml('gemma31');
  assert.ok(!/<script/i.test(html));
  for (const m of html.matchAll(/<a [^>]*>/g)) assert.match(m[0], /rel="noopener noreferrer"/);
  assert.match(html, /vendor-reported/);
});

// Quantization: the general ladder, labelled; this model's own numbers only for this model.
check('GGUF ladder: general study, this step marked', () => {
  const x = quantQualityFor({ q: 'UD-Q4_K_M', format: 'gguf' }, { modelId: 'q27' });
  assert.equal(x.kind, 'ladder');
  assert.equal(x.current.q, 'Q4_K_M');
  assert.equal(x.steps.filter((s) => s.current).length, 1);
  assert.match(quantWords(x), /general study, not this model/i);
  assert.match(quantWords(x), /Unsloth/);
});
check('MLX and FP8 ladders', () => {
  assert.equal(quantQualityFor({ q: '4bit', format: 'mlx' }).current.bits, 4);
  assert.equal(quantQualityFor('fp8').current.q, 'FP8');
  assert.equal(quantQualityFor('BF16').kind, 'reference');
});
check('measured for this model only, this file named', () => {
  const nv = quantQualityFor({ q: 'NVFP4', format: 'safetensors' }, { modelId: 'q24t' });
  assert.equal(nv.kind, 'unknown', 'no general NVFP4 study');
  assert.equal(nv.measured.groups[0].sameFile, true);
  assert.match(measuredWords(nv.measured), /measured this file/);
  const fp8 = quantQualityFor({ q: 'FP8', format: 'safetensors' }, { modelId: 'q36' });
  assert.ok(fp8.measured.groups.every((g) => !g.sameFile));
  assert.equal(
    quantQualityFor({ q: 'FP8', format: 'safetensors' }, { modelId: 'q27' }).measured,
    null,
  );
  assert.equal(quantQualityFor({ q: 'NVFP4' }, { modelId: 'q27' }).measured, null);
});
check('gpt-oss ships in MXFP4: no baseline', () => {
  assert.equal(
    quantQualityFor({ q: 'MXFP4', format: 'safetensors' }, { modelId: 'gptoss20' }).kind,
    'native',
  );
});
check('every catalog version has an answer', () => {
  const kinds = new Set(['reference', 'native', 'ladder', 'unknown']);
  for (const m of catalog.models)
    for (const a of m.artifacts) {
      const x = quantQualityFor(a, { modelId: m.id });
      assert.ok(x && kinds.has(x.kind), `${m.id} ${a.q}`);
      assert.ok(quantWords(x), `${m.id} ${a.q}: words`);
    }
});
check('credits are in DATA_SOURCES.md', () => {
  const doc = readFileSync(resolve(here, '../docs/DATA_SOURCES.md'), 'utf8');
  for (const s of ['Epoch AI', 'LMArena', 'CC-BY-4.0', 'quality.json'])
    assert.ok(doc.includes(s), s);
});

// Coverage, for the report.
const cov = (ids) => {
  const qs = ids.map((id) => qualityFor(id));
  return {
    models: ids.length,
    independent: qs.filter((q) => q.tasks.some((t) => t.independent)).length,
    vendorOnly: qs.filter((q) => q.known && !q.eci && !q.tasks.some((t) => t.independent)).length,
    index: qs.filter((q) => q.eci).length,
    none: qs.filter((q) => !q.known).length,
  };
};
if (failures.length) {
  console.error(`quality: ${failures.length} failure(s)\n${failures.join('\n')}`);
  process.exit(1);
}
const c = cov(CATALOG_IDS);
const h = cov(API_IDS);
console.log(
  `quality: ${Q.records.length} records; catalog ${c.models} models (${c.independent} independent, ` +
    `${c.vendorOnly} vendor-only, ${c.index} with the index, ${c.none} none); hosted ${h.models} ` +
    `(${h.independent} independent, ${h.index} with the index, ${h.none} none); all checks pass`,
);
