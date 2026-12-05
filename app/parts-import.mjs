// Builds parts.buildcores.json: the board-partner cards of every GPU chip in the catalog, and the
// CPUs and motherboards of the catalog's hosts, from BuildCores OpenDB.
// Run: node app/parts-import.mjs --from <buildcores-open-db checkout>
// (a sparse clone of open-db/GPU, open-db/CPU and open-db/Motherboard is enough).
//
// Rights (DATA_SOURCES.md §1b): OpenDB is CC BY-NC-SA 4.0. Every record carries rights 'nc' and
// the licence id. The file stays a separate dataset under that licence (LICENSE-buildcores.md),
// never merged into the MIT / CC BY files; NC_ALLOWED in rights.js switches it off.
//
// Unknown is never 0: a 0 or empty value reads as null (OpenDB writes 0 for "not entered", e.g.
// memory_bus 0 on most RTX 4090 cards). Power connector counts are the exception the schema
// allows: a 0 is kept when the card lists at least one connector, else the set is unknown.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import catalog from './catalog.json' with { type: 'json' };
import { connectorsOf, measure as known } from './parts.js';

const here = dirname(fileURLToPath(import.meta.url));
const argFrom = process.argv.indexOf('--from');
if (argFrom < 0 || !process.argv[argFrom + 1]) {
  console.error('usage: node app/parts-import.mjs --from <buildcores-open-db checkout>');
  process.exit(2);
}
const from = process.argv[argFrom + 1];
const git = (...args) => execFileSync('git', ['-C', from, ...args], { encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const commitDate = git('log', '-1', '--format=%cI').slice(0, 10);
const checked = new Date().toISOString().slice(0, 10);

const LICENCE = 'CC-BY-NC-SA-4.0';
const REPO = 'https://github.com/buildcores/buildcores-open-db';

/** Catalog hardware id → OpenDB `chipset` values of that GPU. */
const GPU_MAP = {
  desktop5090: ['GeForce RTX 5090'],
  desktop4090: ['GeForce RTX 4090'],
  desktop5080: ['GeForce RTX 5080'],
  desktop5070ti: ['GeForce RTX 5070 Ti'],
  desktop5070: ['GeForce RTX 5070'],
  // OpenDB files some 16 GB cards under the plain chipset name: the memory size decides.
  desktop5060ti: ['GeForce RTX 5060 Ti 16 GB', 'GeForce RTX 5060 Ti'],
  rx9070xt: ['Radeon RX 9070 XT'],
  rx9060xt: ['Radeon RX 9060 XT 16 GB'],
  arcb580: ['Arc B580'],
  // The 600 W Workstation Edition; the 300 W Max-Q is a different card (not in the catalog).
  pro6000: ['RTX PRO 6000 Blackwell'],
  r9700: ['Radeon AI PRO R9700'],
  arcprob60: ['Arc Pro B60'],
};
/** Catalog host id → OpenDB metadata.name of its CPU and motherboard (exact product). */
const CPU_MAP = {
  'am5-9950x': 'AMD Ryzen 9 9950X',
  'trx50-9970x': 'AMD Ryzen Threadripper 9970X',
  'wrx90-9985wx': 'AMD Ryzen Threadripper 9985WX',
};
const BOARD_MAP = {
  'am5-9950x': 'Asus ROG CROSSHAIR X870E HERO WIFI DDR5 ATX',
};
/** Close relatives in OpenDB that are not the catalog's part, and why (for the report). */
const NOT_MAPPED = {
  'RTX PRO 6000 Blackwell Max-Q Workstation Edition':
    'a 300 W blower card; the catalog lists the 600 W Workstation Edition',
  'Radeon AI PRO R9700S': 'a different board than the catalog R9700',
  'Radeon RX 9060 XT 8 GB': 'the catalog card has 16 GB',
  'Asus ROG CROSSHAIR X870E HERO BTF WIFI DDR5 ATX':
    'the back-connect (BTF) board; the catalog host uses the standard Hero',
  'ASUS Pro WS TRX50-SAGE WIFI':
    'the original board; the catalog host uses the TRX50-SAGE WIFI A revision',
};

const load = (category) =>
  readdirSync(join(from, 'open-db', category))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(from, 'open-db', category, f), 'utf8')));

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const list = (v) => (Array.isArray(v) && v.length ? v.map(String) : null);
const NC = { rights: 'nc', licence: LICENCE };

const vram = Object.fromEntries(catalog.hardware.map((h) => [h.id, h.vramGb ?? null]));
const dropped = [];
const gpus = [];
const byChip = new Map();
for (const [hw, chips] of Object.entries(GPU_MAP)) for (const c of chips) byChip.set(c, hw);
for (const j of load('GPU')) {
  if (NOT_MAPPED[j.chipset]) {
    dropped.push({ name: j.metadata?.name, chip: j.chipset, why: NOT_MAPPED[j.chipset] });
    continue;
  }
  const hw = byChip.get(j.chipset);
  if (!hw) continue;
  const memoryGb = known(j.memory);
  // The catalog card's memory size decides: a plain "GeForce RTX 5060 Ti" is mostly the 8 GB card.
  if (memoryGb !== vram[hw]) {
    dropped.push({
      name: j.metadata?.name,
      chip: j.chipset,
      why:
        memoryGb == null
          ? 'memory size not entered, so not known to be the catalog card'
          : `${memoryGb} GB; the catalog card has ${vram[hw]} GB`,
    });
    continue;
  }
  const p = j.power_connectors;
  if (p && Object.values(p).some((n) => n != null && !(Number.isInteger(n) && n >= 0)))
    dropped.push({
      name: j.metadata?.name,
      chip: j.chipset,
      why: `kept, power connectors read as unknown: invalid count in ${JSON.stringify(p)}`,
      kept: true,
    });
  gpus.push({
    id: j.opendb_id,
    hw,
    chip: j.chipset,
    name: text(j.metadata?.name),
    maker: text(j.metadata?.manufacturer),
    partNumbers: list(j.metadata?.part_numbers),
    lengthMm: known(j.length),
    slotWidth: known(j.total_slot_width),
    caseSlots: known(j.case_expansion_slot_width),
    power: connectorsOf(p),
    tdpW: known(j.tdp),
    memoryGb,
    memoryType: text(j.memory_type),
    busBits: known(j.memory_bus),
    interface: text(j.interface),
    cooling: text(j.cooling),
    ...NC,
  });
}

const byName = (records) => new Map(records.map((j) => [j.metadata?.name, j]));
const cpuByName = byName(load('CPU'));
const cpus = [];
for (const [host, name] of Object.entries(CPU_MAP)) {
  const j = cpuByName.get(name);
  if (!j) throw new Error(`CPU not found in OpenDB: ${name}`);
  const s = j.specifications ?? {};
  cpus.push({
    id: j.opendb_id,
    host,
    name: text(j.metadata?.name),
    maker: text(j.metadata?.manufacturer),
    partNumbers: list(j.metadata?.part_numbers),
    socket: text(j.socket),
    cores: known(j.cores?.total),
    threads: known(j.cores?.threads),
    memoryChannels: known(s.memory?.channels),
    memoryTypes: list(s.memory?.types),
    maxMemoryGb: known(s.memory?.maxSupport),
    tdpW: known(s.tdp),
    pptW: known(s.ppt),
    ecc: typeof s.eccSupport === 'boolean' ? s.eccSupport : null,
    ...NC,
  });
}
const boardByName = byName(load('Motherboard'));
for (const name of Object.keys(NOT_MAPPED))
  if (boardByName.has(name)) dropped.push({ name, chip: null, why: NOT_MAPPED[name], board: true });
const motherboards = [];
for (const [host, name] of Object.entries(BOARD_MAP)) {
  const j = boardByName.get(name);
  if (!j) throw new Error(`motherboard not found in OpenDB: ${name}`);
  motherboards.push({
    id: j.opendb_id,
    host,
    name: text(j.metadata?.name),
    maker: text(j.metadata?.manufacturer),
    partNumbers: list(j.metadata?.part_numbers),
    socket: text(j.socket),
    chipset: text(j.chipset),
    formFactor: text(j.form_factor),
    memorySlots: known(j.memory?.slots),
    maxMemoryGb: known(j.memory?.max),
    ramType: text(j.memory?.ram_type),
    // Slots per generation and width as OpenDB lists them (lanes per slot, not wiring options).
    pcieSlots: (j.pcie_slots ?? [])
      .map((s) => ({ gen: text(s.gen), count: known(s.quantity), lanes: known(s.lanes) }))
      .filter((s) => s.count != null),
    m2Slots: (j.m2_slots ?? []).map((s) => text(s.interface)),
    ecc: typeof j.ecc_support === 'boolean' ? j.ecc_support : null,
    ...NC,
  });
}

const order = Object.keys(GPU_MAP);
gpus.sort(
  (a, b) => order.indexOf(a.hw) - order.indexOf(b.hw) || String(a.name).localeCompare(b.name),
);
const notMapped = [];
for (const d of dropped.filter((x) => !x.kept)) {
  const same = notMapped.find((n) => n.chip === (d.chip ?? d.name) && n.why === d.why);
  if (same) same.cards++;
  else notMapped.push({ chip: d.chip ?? d.name, why: d.why, cards: d.board ? 0 : 1 });
}
const short = commit.slice(0, 7);
const out = {
  about:
    'Board-partner cards for every GPU chip in the catalog, and the CPUs and motherboards of the catalog hosts, from BuildCores OpenDB. Non-commercial data (CC BY-NC-SA 4.0): a separate dataset under its own licence (LICENSE-buildcores.md), never merged into the MIT / CC BY files; NC_ALLOWED in rights.js switches it off and the app works without this file. Built by parts-import.mjs.',
  rights: 'nc',
  licence: LICENCE,
  licenceUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
  licenceFile: 'LICENSE-buildcores.md',
  source: {
    name: 'BuildCores OpenDB',
    url: REPO,
    commit,
    commitDate,
    record: `${REPO}/blob/${commit}/open-db/{category}/{id}.json`,
  },
  checked,
  credit: `Data from BuildCores OpenDB (${REPO}), licensed under CC BY-NC-SA 4.0. Source release: commit ${short} (${commitDate}). Changes: kept the GPU, CPU and motherboard records matching Pick Your AI's catalog and a subset of their fields, renamed the fields, and read 0 or empty values as unknown.`,
  unknown:
    'null is unknown: OpenDB had no value, or 0 / an empty value, which it uses for "not entered" (memory_bus 0 on most RTX 4090 cards). Power connector counts keep a 0 only when the card lists at least one connector; a non-integer count makes the set unknown.',
  fields: {
    lengthMm: 'card length, mm',
    slotWidth: 'thickness in slots including the cooler (total_slot_width)',
    caseSlots: 'case expansion slots the card covers (case_expansion_slot_width)',
    power:
      'supplementary power connectors: 6-pin, 8-pin (a 16-pin counts as two 8-pin), 12VHPWR, 12V-2x6',
    tdpW: "the card's TDP as OpenDB lists it, W",
    busBits: 'memory bus width, bits',
  },
  mapping: { gpus: GPU_MAP, cpus: CPU_MAP, motherboards: BOARD_MAP },
  notMapped,
  gpus,
  cpus,
  motherboards,
};
const path = join(here, 'parts.buildcores.json');
const json = await prettier.format(JSON.stringify(out), {
  ...(await prettier.resolveConfig(path)),
  filepath: path,
});
writeFileSync(path, json);
const per = Object.fromEntries(order.map((hw) => [hw, gpus.filter((g) => g.hw === hw).length]));
console.log(
  `parts.buildcores.json: ${gpus.length} cards ${JSON.stringify(per)}, ${cpus.length} CPUs, ` +
    `${motherboards.length} boards, ${(json.length / 1024).toFixed(0)} KB; commit ${short}\n` +
    `not mapped: ${JSON.stringify(notMapped)}\n` +
    `kept with unknown power: ${dropped.filter((d) => d.kept).length}`,
);
