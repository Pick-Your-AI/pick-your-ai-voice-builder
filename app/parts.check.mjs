// Checks parts.buildcores.json and parts.js offline (no network):
//   node app/parts.check.mjs
// - mapping: every card maps to a catalog GPU with the same memory, every catalog GPU that sits in
//   a host has cards, and the CPUs and boards map to catalog hosts whose facts they agree with;
// - unknown is never 0: OpenDB's 0 or empty values read as null;
// - rights: every record is flagged non-commercial with its licence, the licence file names the
//   source commit, the app labels the data, and the switch in rights.js drops it;
// - no leak: nothing from this CC BY-NC-SA file appears in the MIT / CC BY files;
// - optional: without the file the app still answers (no cards, no row, no error).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import catalog from './catalog.json' with { type: 'json' };
import P from './parts.buildcores.json' with { type: 'json' };
import {
  PARTS,
  cardsFor,
  cardsText,
  connectorText,
  connectorsOf,
  hostParts,
  measure,
  partsLines,
} from './parts.js';
import { allowed } from './rights.js';

// Browser-free stub: gauge.js (through datasheet.js) reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });

const here = dirname(fileURLToPath(import.meta.url));
const failures = [];
const check = async (name, fn) => {
  try {
    await fn();
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};

const LICENCE = 'CC-BY-NC-SA-4.0';
const HW = new Map(catalog.hardware.map((h) => [h.id, h]));
const HOSTS = new Map(catalog.hosts.map((h) => [h.id, h]));
const RECORDS = [...P.gpus, ...P.cpus, ...P.motherboards];

await check('the app reads this file', () => assert.equal(PARTS, P));

// ---------- mapping ----------
await check('every card maps to a catalog GPU with its memory size', () => {
  for (const g of P.gpus) {
    const hw = HW.get(g.hw);
    assert.ok(hw, `${g.name}: ${g.hw} is not a catalog id`);
    assert.ok(P.mapping.gpus[g.hw].includes(g.chip), `${g.name}: chip ${g.chip}`);
    assert.equal(g.memoryGb, hw.vramGb, `${g.name}: ${g.memoryGb} GB vs ${hw.vramGb} GB`);
  }
});
await check('every catalog GPU that sits in a host has its cards', () => {
  const inHost = catalog.hardware.filter((h) => h.host && h.memory === 'dedicated');
  assert.ok(inHost.length);
  for (const h of inHost) assert.ok(cardsFor(h.id)?.cards > 0, h.id);
  assert.equal(cardsFor('m5max'), null, 'no add-in cards for unified memory');
});
await check('CPUs and boards map to catalog hosts and agree with them', () => {
  assert.ok(P.cpus.length && P.motherboards.length);
  for (const c of P.cpus) {
    const host = HOSTS.get(c.host);
    assert.ok(host, `${c.name}: host ${c.host}`);
    assert.equal(c.memoryChannels, host.memory.channels, `${c.name}: memory channels`);
    assert.match(host.label, new RegExp(c.name.replace(/^AMD /, '').replace(/ /g, '.*')), c.name);
  }
  for (const b of P.motherboards) {
    assert.ok(HOSTS.has(b.host), `${b.name}: host ${b.host}`);
    const cpu = P.cpus.find((c) => c.host === b.host);
    if (cpu) assert.equal(b.socket, cpu.socket, `${b.name}: socket`);
  }
  assert.equal(hostParts('desktop5090').cpu.name, 'AMD Ryzen 9 9950X');
});

// ---------- unknown is never 0 ----------
await check('0 or empty reads as unknown', () => {
  assert.equal(measure(0), null);
  assert.equal(measure(''), null);
  assert.equal(measure(256), 256);
  const none = { pcie_6_pin: 0, pcie_8_pin: 0, pcie_12VHPWR: 0, pcie_12V_2x6: 0 };
  assert.equal(connectorsOf(none), null, 'no connector listed is unknown, not "none"');
  assert.equal(connectorsOf({ pcie_8_pin: 3.125 }), null, 'not a whole number');
  assert.deepEqual(connectorsOf({ ...none, pcie_8_pin: 2 }), {
    pcie6: 0,
    pcie8: 2,
    v12hpwr: 0,
    v12x6: 0,
  });
  assert.equal(connectorText(null), null);
});
await check('no 0 or empty value in the file', () => {
  const MEASURES = ['lengthMm', 'slotWidth', 'caseSlots', 'tdpW', 'memoryGb', 'busBits'];
  const HOST = ['cores', 'threads', 'memoryChannels', 'maxMemoryGb', 'tdpW', 'pptW', 'memorySlots'];
  for (const r of RECORDS) {
    for (const [k, v] of Object.entries(r)) {
      if (MEASURES.includes(k) || HOST.includes(k))
        assert.ok(v === null || v > 0, `${r.name}: ${k} ${v}`);
      if (typeof v === 'string') assert.ok(v.trim(), `${r.name}: ${k} empty`);
      if (Array.isArray(v)) assert.ok(v.length, `${r.name}: ${k} empty list`);
    }
    if (r.power)
      assert.ok(
        Object.values(r.power).some((n) => n > 0),
        `${r.name}: power`,
      );
  }
  // OpenDB writes memory_bus 0 on most RTX 4090 cards: unknown here, and never shown as 0.
  const bus = P.gpus.filter((g) => g.hw === 'desktop4090').map((g) => g.busBits);
  assert.ok(bus.includes(null) && bus.includes(384), 'RTX 4090 bus: known and unknown');
  assert.doesNotMatch(cardsText(cardsFor('desktop4090')), /\b0-bit|\b0 mm|\b0 W/);
});

// ---------- rights ----------
await check('every record carries the rights flag and its licence', () => {
  assert.equal(P.rights, 'nc');
  assert.equal(P.licence, LICENCE);
  for (const r of RECORDS) {
    assert.equal(r.rights, 'nc', `${r.name}: rights`);
    assert.equal(r.licence, LICENCE, `${r.name}: licence`);
    assert.equal(allowed(r, false), false, `${r.name}: switched off with the rest`);
  }
});
await check('the licence file names the licence, the source and its commit', () => {
  assert.match(P.source.commit, /^[0-9a-f]{40}$/);
  const text = readFileSync(resolve(here, P.licenceFile), 'utf8');
  for (const s of ['CC BY-NC-SA 4.0', P.source.url, P.source.commit, 'BuildCores OpenDB'])
    assert.ok(text.includes(s), s);
  assert.ok(P.credit.includes(P.source.commit.slice(0, 7)), 'credit names the commit');
});
await check('the app labels it: source, licence, non-commercial', async () => {
  const lines = partsLines('desktop5090');
  assert.match(lines[0], /^Typical cards: \d+–\d+ mm, [\d.]+–[\d.]+ slots, 1× 12V-2x6/);
  assert.match(lines.at(-1), /BuildCores OpenDB.*CC BY-NC-SA 4\.0, non-commercial data/);
  assert.deepEqual(partsLines('m5max'), []);
  const { makeContext } = await import('./domain.js');
  const { sheetData } = await import('./datasheet.js');
  const d = sheetData(
    makeContext({
      model: 'q36',
      hw: 'desktop5090',
      recipe: 'UD-Q4_K_M',
      engine: 'llamacpp',
      ctx: 32768,
      route: 'own_device',
    }),
  );
  const row = d.rows.find((r) => r.key === 'cards');
  assert.ok(row, 'data sheet row');
  assert.match(row.value, /CC BY-NC-SA 4\.0, non-commercial data/);
  assert.ok(
    d.sources.some((s) => s.startsWith(P.source.url)),
    'source listed',
  );
});

// ---------- no leak into the MIT / CC BY files ----------
await check('nothing from this file is in the MIT / CC BY files', () => {
  const own = new Set(['parts.buildcores.json', 'LICENSE-buildcores.md']);
  const ids = RECORDS.map((r) => r.id);
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(json|js|mjs|md|csv|txt)$/.test(name) && !own.has(name)) files.push(p);
    }
  };
  walk(here);
  assert.ok(files.length > 20, `${files.length} files scanned`);
  for (const p of files) {
    const text = readFileSync(p, 'utf8');
    const where = relative(here, p);
    for (const id of ids) assert.ok(!text.includes(id), `${where}: OpenDB record ${id}`);
    if (p.endsWith('.json'))
      assert.ok(!/buildcores|CC-BY-NC-SA/i.test(text), `${where}: BuildCores data or licence`);
  }
});

// ---------- optional ----------
await check('without the file the app still answers', () => {
  // A resolve hook that makes parts.buildcores.json absent, as if the file were deleted.
  const hook = `export async function resolve(s, c, next) {
    if (s.endsWith('parts.buildcores.json')) {
      const e = new Error('absent'); e.code = 'ERR_MODULE_NOT_FOUND'; throw e;
    }
    return next(s, c);
  }`;
  const register = `import { register } from 'node:module'; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hook)}`)});`;
  const app = pathToFileURL(here).href;
  const script = `
    globalThis.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
    const parts = await import('${app}/parts.js');
    const { makeContext } = await import('${app}/domain.js');
    const { sheetData } = await import('${app}/datasheet.js');
    const d = sheetData(makeContext({ model: 'q36', hw: 'desktop5090', recipe: 'UD-Q4_K_M',
      engine: 'llamacpp', ctx: 32768, route: 'own_device' }));
    console.log(JSON.stringify({ parts: parts.PARTS, cards: parts.cardsFor('desktop5090'),
      lines: parts.partsLines('desktop5090'), row: d.rows.some((r) => r.key === 'cards'),
      rows: d.rows.length }));`;
  const out = spawnSync(
    process.execPath,
    [
      '--import',
      `data:text/javascript,${encodeURIComponent(register)}`,
      '--input-type=module',
      '-e',
      script,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(out.status, 0, out.stderr);
  const r = JSON.parse(out.stdout.trim().split('\n').at(-1));
  assert.deepEqual(r, { parts: null, cards: null, lines: [], row: false, rows: r.rows });
  assert.ok(r.rows > 10, 'the sheet is otherwise whole');
});

if (failures.length) {
  console.error(`parts: ${failures.length} failure(s)\n${failures.join('\n')}`);
  process.exit(1);
}
const per = Object.keys(P.mapping.gpus)
  .map((hw) => `${hw} ${P.gpus.filter((g) => g.hw === hw).length}`)
  .join(', ');
console.log(
  `parts: ${P.gpus.length} cards (${per}), ${P.cpus.length} CPUs, ${P.motherboards.length} boards from BuildCores OpenDB ${P.source.commit.slice(0, 7)} (${P.licence}, non-commercial); all checks pass`,
);
