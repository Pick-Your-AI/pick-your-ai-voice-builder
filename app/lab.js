// The lab beside the speedometer: four ways to look closer at the build in view, each from the
// same estimates the gauge shows (capacity.js / estimator.js), nothing invented here.
//  - physics: how the speed is worked out, term by term (bandwidth ÷ bytes read × efficiency, KV
//    read, compute, per-layer costs, links, system RAM, slots), each input with its source, the
//    calibration stratum and the measured run beside it;
//  - what if: sliders over the step's own options (context, users or sessions, version, KV
//    precision, GPUs) and, for several GPUs, the split and the link; they move the gauge and the
//    capacity map without a turn, and "Apply" commits them as one click turn;
//  - run it: launch commands for the build (llama-server, Ollama, vLLM, mlx_lm, LM Studio),
//    generated from its values, marked untested, with the engine docs they come from;
//  - share: a link holding the decided values only (no words said), and the build as JSON.
// The peak-load card on the bench lives in peak.js (drawn with every turn; the lab loads later).
import catalog from './catalog.json' with { type: 'json' };
import { artifactKey, rentalMachineOf } from './capacity.js';
import { hostPath } from './candidate-view.js';
import {
  classCalibrationOf,
  depthRates,
  enginesFor,
  formatOf,
  kvOptionOf,
  machineOf,
  placeArtifact,
} from './estimator.js';
import { BOUND_LABEL, fmtTokens, measuredHtml } from './gauge.js';
import { fmtGb, fmtTps } from './units.js';
import { pageInto, unpage } from './pager.js';
import { dayText } from './offers/sources.js';

/**
 * The catalog runtime that documents this engine running this version (D-1): one of the engine's
 * runtimes whose formats take the file's format and whose versions list its quantization ("all"
 * for every version of the format), each with the page that says so. null when none documents it.
 */
export const supportOf = (engine, artifact) =>
  (engine.runtimes ?? []).find(
    (r) =>
      r.formats.includes(formatOf(artifact)) &&
      (r.versions === 'all' || r.versions?.includes(artifact.q)),
  ) ?? null;

/**
 * The decode step's parts for a capacityOf() result, from the estimator's own functions with the
 * same inputs (machineOf, placeArtifact, depthRates: the speed at a conversation's start), plus
 * the calibration's per-layer costs and the GPU path. null when an input is unknown.
 */
function termsOf(r, values) {
  const model = MODELS.get(r.modelId);
  const base = HARDWARE.get(r.hwId);
  const engine = r.engineId ? ENGINES.get(r.engineId) : null;
  const artifact = model?.artifacts.find((a) => artifactKey(model, a) === r.recipe);
  if (!model || !base || !artifact) return null;
  const kv = engine ? kvOptionOf(engine, values.kv ?? null) : null;
  const hw = machineOf(base, { ram: values.ram ?? null, count: Number(values.count ?? 1), engine });
  const sessions = Math.ceil((r.concurrency ?? 1) / (hw.machines ?? 1));
  const p = placeArtifact(model, artifact, hw, {
    reserve: Boolean(values.reserve),
    contextTokens: r.contextTokens,
    sessions,
    kv,
    speed: false,
  });
  const d = depthRates(model, p, hw).short;
  if (!d) return null;
  // Every term (kvFactor, layer costs, the blocks that route) is the estimator's own.
  return { ...d, gpuPath: hw.gpuPath ?? null };
}

const A = catalog.assumptions;
const MODELS = new Map(catalog.models.map((m) => [m.id, m]));
const HARDWARE = new Map(catalog.hardware.map((h) => [h.id, h]));
const ENGINES = new Map((catalog.engines ?? []).map((e) => [e.id, e]));

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
const has = (x) => typeof x === 'number' && Number.isFinite(x);
const ms = (s) => (has(s) ? (s * 1000 < 10 ? (s * 1000).toFixed(2) : (s * 1000).toFixed(1)) : '?');
const num = (x, d = 0) =>
  has(x) ? x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }) : '?';
const pct = (x) => (has(x) ? `${Math.round(x * 100)}%` : '?');
const hostOfUrl = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, '');
  } catch {
    return u;
  }
};
/** A source as a link: the site's name, the date it was checked, opens in a new tab. */
const link = (url, checked = null, label = null) =>
  url
    ? `<a class="lab-src" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label ?? hostOfUrl(url))}<span class="rail-sr"> (opens in a new tab)</span></a>${checked ? ` <span class="lab-when">checked ${esc(dayText(checked) ?? checked)}</span>` : ''}`
    : '<span class="lab-when">no source: assumption</span>';
/** ", 130 of them from one source", read from the catalog note when it names one source's share. */
const oneSource = (cal) => {
  const m = /one source has (\d+) of the (\d+) rows/.exec(cal?.note ?? '');
  return m && Number(m[2]) === cal.rows && cal.sources > 1
    ? `, ${m[1]} of them from one source`
    : '';
};
const configUrl = (m) => m?.sources?.find((u) => /config\.json/.test(u)) ?? m?.sources?.[0] ?? null;
/** An assumption key in words ("engineOverheadGb" → "engine overhead (GB)"); units keep their case. */
const UNITS = [
  [/GBs$/, 'GB/s'],
  [/Gb$/, 'GB'],
  [/Us$/, 'µs'],
  [/Ms$/, 'ms'],
  [/Tps$/, 'tok/s'],
];
const keyWords = (k) => {
  const unit = UNITS.find(([re]) => re.test(k));
  const stem = (unit ? k.replace(unit[0], '') : k)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/\b(kv|gpu|cpu|ram|os|pue|ttft)\b/g, (w) => w.toUpperCase());
  return unit ? `${stem} (${unit[1]})` : stem;
};

// ---------- physics ----------

/**
 * A stacked bar on `scale` (segments { key, value, cls }, known values only) and its legend: one
 * button per term (`data-term`), which shows that term's derivation below the diagram. A term
 * whose value is unknown keeps its button (worded "unknown") and draws no segment.
 */
function stackHtml(segs, scale, label, sel, { ghost = null, extra = '' } = {}) {
  const known = segs.filter((s) => has(s.value) && s.value > 0);
  const pc = (x) => `${((Math.min(x, scale) / scale) * 100).toFixed(2)}%`;
  const bar =
    known.length && has(scale) && scale > 0
      ? `<div class="lab-stack" aria-hidden="true">${known
          .map((s) => `<span class="lab-seg is-${s.cls}" style="flex:0 0 ${pc(s.value)}"></span>`)
          .join('')}${
          ghost && has(ghost.value) && ghost.value > 0
            ? `<span class="lab-ghost" style="width:${pc(ghost.value)}"></span>`
            : ''
        }</div>`
      : '';
  const chips = [...segs, ...(ghost ? [ghost] : [])]
    .map((s) => chipHtml(s.key, s.cls, s.chip, sel))
    .join('');
  return `<div class="lab-row"><p class="lab-row-h">${label}</p>${bar}<p class="lab-chips">${chips}${extra}</p></div>`;
}
/** One term's button: its swatch (a pattern, never colour alone), name and value. */
const chipHtml = (key, cls, text, sel) =>
  `<button type="button" class="lab-chip" data-term="${key}" aria-controls="lab-term-${key}" aria-pressed="${key === sel}">${cls ? `<i class="lab-sw is-${cls}" aria-hidden="true"></i>` : ''}${text}</button>`;

/**
 * The derivation of one capacityOf() result, as one diagram: what the memory holds, what each
 * token reads (÷ bandwidth ÷ the engine's efficiency), and what a token's time is made of, each
 * as a stacked bar whose parts are buttons; the chosen part's derivation, inputs and source show
 * below (`sel`, a term key; the total by default). `r.terms` carries the decode step's parts;
 * without it only the memory, the inputs and the result are shown.
 */
export function physicsHtml(v, sel = 'token') {
  const { r, values } = v;
  if (!r) return `<p class="lab-note">Choose a model and a machine first.</p>`;
  const model = MODELS.get(r.modelId);
  const base = HARDWARE.get(r.hwId);
  const engine = r.engineId ? ENGINES.get(r.engineId) : null;
  const t = r.terms ?? termsOf(r, values);
  const gpus = r.gpus ?? 1;
  const served = t?.served ?? r.concurrency ?? 1;
  const active = model?.activeParamsB ?? model?.paramsB;
  const artifact = model?.artifacts.find((a) => artifactKey(model, a) === r.recipe) ?? null;
  const kv = engine ? kvOptionOf(engine, values.kv ?? null) : null;
  const cal = engine ? classCalibrationOf(engine, base?.speedClass) : null;

  if (!r.fits || r.perStreamTps == null)
    return (
      `<p class="lab-note is-warn">No speed to explain: ${esc(r.reason ?? 'speed unknown for this build')}.</p>` +
      inputsHtml(r, model, base, engine)
    );

  // Every term: its name, value, how it is worked out and its source.
  const T = new Map();
  const term = (key, label, value, how, src = '') => T.set(key, { label, value, how, src });
  const gb = (x) =>
    has(x) ? (x < 0.1 ? `${(x * 1000).toFixed(1)} MB` : `${fmtGb(x)} GB`) : 'unknown';
  const msv = (s) => (has(s) ? `${ms(s)} ms` : 'unknown');
  // The memory as capacityOf() placed it (r.memory): weights, KV cache, overhead, what spills.
  const M = r.memory ?? {};
  const cap = M.capacityGb;
  const used = has(M.usedGb) ? M.usedGb : null;
  // What does not fit in GPU memory is held in system RAM (the estimator's own placement).
  const spill = has(M.offloadedGb) ? M.offloadedGb : null;
  const free = has(M.freeGb)
    ? Math.max(0, M.freeGb)
    : has(cap) && has(used)
      ? Math.max(0, cap - used)
      : null;
  term(
    'weights',
    'Weights',
    gb(M.weightsGb),
    `The ${fmtGb(artifact?.gb)} GB file (${esc(r.recipe ?? '')}) held in memory${gpus > 1 ? `, split across ${gpus} GPUs` : ''}.`,
    link(configUrl(model), null, 'model config'),
  );
  term(
    'kv',
    'KV cache',
    gb(M.kvGb),
    `${has(r.contextTokens) ? `${fmtTokens(r.contextTokens)} tokens of context` : 'The context'} × ${served} stream${served === 1 ? '' : 's'}, ${kv ? `${kv.bits}-bit cache` : '16-bit cache'}.`,
    link(configUrl(model), null, 'layers, KV heads, head size'),
  );
  term(
    'overhead',
    'Engine overhead',
    gb(M.overheadGb),
    `${A.engineOverheadGb} GB per running engine: an assumption (est.).`,
  );
  if (has(spill) && spill > 0.05)
    term(
      'spill',
      'In system RAM',
      gb(spill),
      'More than the GPU memory holds: this part stays in system RAM and is read from there (slower).',
    );
  term(
    'free',
    'Free',
    gb(free),
    `Of ${fmtGb(cap)} GB on ${esc(base?.short ?? 'the machine')}${gpus > 1 ? ` (${gpus} GPUs)` : ''}.`,
    link(base?.sources?.[0], base?.checked),
  );
  const B = base?.gpuBandwidthGBs;
  term(
    'bw',
    'Bandwidth',
    `${num(B)} GB/s`,
    `Peak of ${esc(base?.short ?? 'the machine')}${gpus > 1 ? `, per GPU (${gpus} GPUs)` : ''}; decode reads the weights and the KV cache once per token.`,
    link(base?.sources?.[0], base?.checked),
  );
  // The read row is the division on screen: what GPU memory gives per token ÷ its bandwidth =
  // the ideal time, to the digits shown. A part kept in system RAM is read there instead, and
  // divided by the host's bandwidth in its own term.
  const g3 = (x) =>
    has(x) ? (x < 0.1 ? `${(x * 1000).toPrecision(3)} MB` : `${x.toPrecision(3)} GB`) : 'unknown';
  const hostRead = t?.hostReadGb ?? 0;
  const tp = t?.plan?.tensorParallel ?? 1;
  const gpuRead = has(t?.gpuWeightsGb) && has(t?.gpuKvGb) ? t.gpuWeightsGb + t.gpuKvGb : null;
  term(
    'wread',
    hostRead > 0 ? 'Weights read on the GPU' : 'Weights read',
    g3(t?.gpuWeightsGb),
    (model?.experts !== undefined && active && model?.paramsB
      ? `Mixture of experts: the ${fmtGb(artifact?.gb)} GB file × ${num(active, 1)} of ${num(model.paramsB, 1)} B parameters active${served > 1 ? `, more experts touched by ${served} streams together` : ''}`
      : `The whole ${fmtGb(artifact?.gb)} GB file (${esc(r.recipe ?? '')}), once per step for all streams`) +
      (hostRead > 0
        ? `: ${g3(t.weightsReadGb)} per token, of which ${g3(t.gpuWeightsGb)} sits in GPU memory; the rest is read from system RAM (System RAM part).`
        : tp > 1
          ? `: ${g3(t.weightsReadGb)} per token, ${tp} GPUs reading ${g3(t.gpuWeightsGb)} each (tensor split).`
          : '.'),
    link(configUrl(model), null, 'model config'),
  );
  const kvRaw = t?.kvReadGb;
  const kvf = t?.kvFactor ?? 1;
  term(
    'kvread',
    'KV read',
    g3(t?.gpuKvGb),
    `${has(t?.kvTokens) ? `${fmtTokens(t.kvTokens)} tokens already in each conversation` : 'the cache each stream holds'} × ${served} stream${served === 1 ? '' : 's'}, ${kv ? `${kv.bits}-bit cache` : '16-bit cache'}: ${g3(kvRaw)}${kvf !== 1 ? ` × ${kvf} (the cache reads ${kvf}× slower than weights, measured)` : ''}${hostRead > 0 && has(t?.gpuKvGb) && has(kvRaw) && t.gpuKvGb < kvRaw * kvf * 0.999 ? `, the share of it in GPU memory` : ''}${tp > 1 && has(t?.gpuKvGb) && has(kvRaw) && t.gpuKvGb < kvRaw * kvf * 0.999 ? `, ÷ ${tp} GPUs` : ''}.`,
    link(configUrl(model), null, 'layers, KV heads, head size'),
  );
  if (has(t?.peakSeconds))
    term(
      'ideal',
      'Ideal time',
      msv(t.peakSeconds),
      `${has(gpuRead) ? `(${g3(t.gpuWeightsGb)} + ${g3(t.gpuKvGb)}) = ${g3(gpuRead)}` : '(weights + KV)'} ÷ ${num(B)} GB/s = ${msv(t.peakSeconds)}${tp > 1 ? ' on each GPU at once (tensor split)' : ''}${hostRead > 0 ? ', for the part in GPU memory' : ''}: a ceiling of ${fmtTps(1 / t.peakSeconds)} tok/s per stream.`,
    );
  if (has(t?.efficiency))
    term(
      'eff',
      'Efficiency',
      t.efficiency.toPrecision(3),
      `Share of peak bandwidth ${esc(engine?.name ?? 'the engine')} reaches${cal?.nearest ? `: values of the nearest measured class (${esc(cal.nearest)} machines); no ${esc(base.speedClass)} machine was measured on this engine (low confidence)` : cal ? ` on ${esc(base.speedClass)} machines, fitted to ${num(cal.rows)} measured runs from ${num(cal.sources)} sources (held out: median ratio ${cal.heldOutBySource?.medianRatio ?? '?'}, ${pct(cal.heldOutBySource?.within20)} within ±20%; ${esc(cal.confidence ?? 'low')} confidence: ${num(cal.rows)} runs from ${num(cal.sources)} source${cal.sources === 1 ? '' : 's'}${oneSource(cal)})` : ': the generic assumption, no fit for this class of machine (low confidence)'}.`,
      link(engine?.calibration?.source, engine?.calibration?.checked, 'calibration'),
    );
  if (has(t?.memorySeconds))
    term(
      'mem',
      'GPU memory time',
      msv(t.memorySeconds),
      `Ideal time ÷ efficiency: ${msv(t.peakSeconds)} ÷ ${has(t.efficiency) ? t.efficiency.toPrecision(3) : '?'} = ${msv(t.memorySeconds)}.`,
    );
  if (has(t?.computeSeconds))
    term(
      'compute',
      'Compute time',
      msv(t.computeSeconds),
      `2 × ${num(active, 1)} B active parameters × ${served} stream${served === 1 ? '' : 's'} ÷ (${num(base?.tflopsFp16, 1)} TFLOPS FP16${t.plan?.tensorParallel > 1 ? ` × ${t.plan.tensorParallel}` : ''} × ${A.computeUtilisation} utilisation). Runs alongside the memory reads: the larger counts.`,
      link(base?.tflopsFp16Source, base?.checked),
    );
  if (t && (t.layerUs || t.moeLayerUs || t.stepSeconds))
    term(
      'layer',
      'Per-layer cost',
      msv(t.stepSeconds),
      `${num(t.blocks ?? model?.shape?.blocks)} layers × ${num(t.layerUs ?? 0)} µs kernel dispatch${t.moeLayerUs && t.moeBlocks ? ` + ${num(t.moeBlocks)} MoE layers × ${num(t.moeLayerUs)} µs routing and expert gather` : ''}, measured per class of machine.`,
      link(engine?.calibration?.source, engine?.calibration?.checked, 'calibration'),
    );
  if (has(t?.linkSeconds) && t.linkSeconds > 0) {
    const p = t.gpuPath ?? null;
    term(
      'link',
      'Links between chips',
      msv(t.linkSeconds),
      r.placement === 'tensor'
        ? `Tensor split: 2 all-reduces per layer × ${num(t.blocks ?? model?.shape?.blocks)} layers over ${esc(p?.kind === 'nvlink' ? 'NVLink' : 'PCIe')}${has(p?.gbs) ? ` at ${num(p.gbs, 1)} GB/s` : ''}${has(p?.latencyUs) ? ` (${num(p.latencyUs, 1)} µs floor each)` : ''}.`
        : r.placement === 'pipeline'
          ? `Layer split: the hidden state handed from GPU to GPU (${gpus - 1} hand-over${gpus > 2 ? 's' : ''}) per token${has(p?.gbs) ? ` at ${num(p.gbs, 1)} GB/s` : ''}.`
          : `Hidden states cross PCIe to and from the CPU part${has(t.linkGBs) ? ` at ${num(t.linkGBs, 1)} GB/s` : ''}.`,
    );
  }
  if (has(t?.hostSeconds) && t.hostSeconds > 0)
    term(
      'host',
      'System RAM part',
      msv(t.hostSeconds),
      `${r.placement === 'experts' ? 'The experts of the first layers' : 'Whole layers'} read by the CPU from system RAM: ${g3(hostRead)} ÷ (${has(t.hostBandwidthGBs) ? num(t.hostBandwidthGBs, 1) : '?'} GB/s peak × ${A.hostDecodeEfficiency} efficiency) + ${num(t.cpuLayers)} CPU layer${t.cpuLayers === 1 ? '' : 's'} × ${A.hostStageMs} ms = ${msv(t.hostSeconds)}.`,
    );
  const step = has(t?.memorySeconds)
    ? Math.max(t.memorySeconds, t.computeSeconds ?? 0) +
      (t.hostSeconds ?? 0) +
      (t.linkSeconds ?? 0) +
      (t.stepSeconds ?? 0)
    : 1 / r.perStreamTps;
  term(
    'token',
    'One token per stream',
    `${ms(step)} ms → ${fmtTps(1 / step)} tok/s`,
    `max(memory ${msv(t?.memorySeconds)}, compute ${msv(t?.computeSeconds ?? 0)}) + system RAM ${msv(t?.hostSeconds ?? 0)} + links ${msv(t?.linkSeconds ?? 0)} + per-layer costs ${msv(t?.stepSeconds ?? 0)} = ${ms(step)} ms. Limited by ${esc(BOUND_LABEL[r.bound] ?? r.bound ?? '?')}.`,
  );
  const slots = r.defaultSlots;
  term(
    'streams',
    'Streams at once',
    `${served}${r.concurrency > served ? ` of ${r.concurrency}` : ''}`,
    `${slots != null ? `${esc(engine?.name ?? 'The engine')} serves ${slots} at once out of the box${r.slotsSetting ? ` (${esc(r.slotsSetting)})` : ''}; the estimate assumes it is set for every session you asked for.` : 'Every session you asked for is served together (continuous batching).'} All together: ${fmtTps(r.aggregateTps)} tok/s.`,
    link(engine?.concurrency?.source, engine?.concurrency?.checked),
  );
  const assumed = (r.assumptions ?? []).filter((k) => A[k] != null);

  const seg = (key, cls, value) => ({
    key,
    cls,
    value,
    chip: `${esc(T.get(key).label)} <b>${esc(T.get(key).value)}</b>`,
  });
  const opChip = (key) =>
    T.has(key)
      ? `<button type="button" class="lab-chip is-op" data-term="${key}" aria-controls="lab-term-${key}" aria-pressed="${key === sel}">${esc(T.get(key).label.toLowerCase())} <b>${esc(T.get(key).value)}</b></button>`
      : '';
  const memRow = stackHtml(
    [
      seg('weights', 'w', M.weightsGb),
      seg('kv', 'kv', M.kvGb),
      seg('overhead', 'oh', M.overheadGb),
      ...(T.has('spill') ? [seg('spill', 'host', spill)] : []),
      seg('free', 'free', free),
    ],
    has(cap) && T.has('spill') ? cap + spill : cap,
    `In memory <b>${has(used) ? fmtGb(used) : '?'} of ${has(cap) ? fmtGb(cap) : '?'} GB</b>`,
    sel,
  );
  // The division on screen: what GPU memory gives per token (the part in system RAM is its own
  // term, divided by the host's bandwidth there).
  const readRow = t
    ? stackHtml(
        [seg('wread', 'w', t.gpuWeightsGb), seg('kvread', 'kv', t.gpuKvGb)],
        cap,
        `${hostRead > 0 ? 'Read from GPU memory for each token' : 'Read for each token'} <b>${g3(gpuRead)}</b>`,
        sel,
        {
          extra: `<span class="lab-op" aria-hidden="true">÷</span>${opChip('bw')}<span class="lab-op" aria-hidden="true">=</span>${opChip('ideal')}<span class="lab-op" aria-hidden="true">÷</span>${opChip('eff')}`,
        },
      )
    : '';
  // Compute runs alongside the memory reads: drawn as a ghost under them, the larger counts.
  const memT = t?.memorySeconds ?? null;
  const comp = t?.computeSeconds ?? null;
  const lead = has(comp) && has(memT) && comp > memT ? 'compute' : 'mem';
  const total =
    `<span class="lab-op" aria-hidden="true">=</span>${chipHtml('token', '', `${esc(T.get('token').label)} <b>${esc(T.get('token').value)}</b>`, sel)}` +
    chipHtml(
      'streams',
      '',
      `${esc(T.get('streams').label)} <b>${esc(T.get('streams').value)}</b>`,
      sel,
    ) +
    (assumed.length ? chipHtml('assume', '', `Assumptions <b>${assumed.length}</b>`, sel) : '');
  const timeLabel = `Time for each token, per stream, at a conversation's start <b>${esc(T.get('token').value)}</b> (est.)`;
  const timeRow = t
    ? stackHtml(
        [
          ...(T.has(lead)
            ? [seg(lead, lead === 'mem' ? 'mem' : 'cmp', lead === 'mem' ? memT : comp)]
            : []),
          ...(T.has('layer') ? [seg('layer', 'layer', t.stepSeconds)] : []),
          ...(T.has('link') ? [seg('link', 'link', t.linkSeconds)] : []),
          ...(T.has('host') ? [seg('host', 'host', t.hostSeconds)] : []),
        ],
        step,
        timeLabel,
        sel,
        {
          ghost:
            lead === 'mem' && T.has('compute')
              ? seg('compute', 'cmp', comp)
              : lead === 'compute' && T.has('mem')
                ? seg('mem', 'mem', memT)
                : null,
          extra: total,
        },
      )
    : `<div class="lab-row"><p class="lab-row-h">${timeLabel}</p><p class="lab-chips">${total}</p></div>`;

  // The measured run and the full-conversation speed belong to the total's derivation.
  const mz = r.measured;
  const meas = mz
    ? `<p class="lab-meas">${measuredHtml(mz)} · estimate ${fmtTps(r.perStreamTps)} tok/s (${(r.perStreamTps / mz.tps).toFixed(2)}× the measurement)</p>`
    : `<p class="lab-note">No public measurement of this exact build yet: the estimate stands alone.</p>`;
  const depth =
    r.speed?.full != null && r.speed.full < r.perStreamTps * 0.99
      ? `<p class="lab-note">With a full ${fmtTokens(r.speed.fullTokens)} conversation in the cache: ${fmtTps(r.speed.full)} tok/s per stream.</p>`
      : '';
  // The chosen term's derivation; the others are in the page, hidden, for their buttons to show.
  const pick = T.has(sel) || (sel === 'assume' && assumed.length) ? sel : 'token';
  const detail =
    `<div class="lab-terms" aria-live="polite">` +
    [...T]
      .map(
        ([key, x]) =>
          `<div class="lab-term" id="lab-term-${key}"${key === pick ? '' : ' hidden'}><p class="lab-term-h"><b>${esc(x.label)}</b> <span class="lab-v">${x.value}</span></p><p class="lab-how">${x.how}${x.src ? ` <span class="lab-s">${x.src}</span>` : ''}</p>${key === 'token' ? depth + meas : ''}</div>`,
      )
      .join('') +
    (assumed.length
      ? `<div class="lab-term" id="lab-term-assume"${pick === 'assume' ? '' : ' hidden'}>${assumptionsHtml(r)}</div>`
      : '') +
    `</div>`;
  return (
    `<div class="lab-diagram" role="group" aria-label="How the speed is worked out: pick a part to see its derivation" data-split>${memRow}${readRow}${timeRow}</div>` +
    (t
      ? ''
      : `<p class="lab-note">The term-by-term split is not available for this build yet.</p>`) +
    detail
  );
}

function inputsHtml(r, model, base, engine) {
  return (
    `<ul class="lab-list">` +
    (base
      ? `<li>${esc(base.short)}: ${num(base.gpuBandwidthGBs)} GB/s · ${link(base.sources?.[0], base.checked)}</li>`
      : '') +
    (model
      ? `<li>${esc(model.l1)} ${esc(model.l2)} · ${link(configUrl(model), null, 'model config')}</li>`
      : '') +
    (engine ? `<li>${esc(engine.name)} · ${link(engine.sources?.[0])}</li>` : '') +
    `</ul>` +
    assumptionsHtml(r)
  );
}

function assumptionsHtml(r) {
  const keys = (r.assumptions ?? []).filter((k) => A[k] != null);
  if (!keys.length) return '';
  const items = keys
    .map((k) => {
      const v = A[k];
      // Each in full: a cut note reads as a claim that stops mid-sentence (QA 59).
      const text =
        v && typeof v === 'object'
          ? Object.entries(v)
              .map(([a, b]) => `${keyWords(a)} ${b}`)
              .join(' · ')
          : String(v);
      return `<li><span class="lab-k">${esc(keyWords(k))}</span> ${esc(text)}</li>`;
    })
    .join('');
  return `<h3 class="lab-h3" data-keep-next>Assumptions used (${keys.length})</h3><ul class="lab-list" data-split>${items}</ul>`;
}

// ---------- launch commands ----------

const SAFE_ARG = /^[\w./:@=+-]+$/;
const q = (s) => (SAFE_ARG.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, "'\\''")}'`);
// PowerShell: a bare argument, and one inside a double-quoted -ArgumentList string.
const psq = (s) => (SAFE_ARG.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, "''")}'`);
const psIn = (s) =>
  SAFE_ARG.test(String(s)) ? String(s) : `\`"${String(s).replace(/[`"$]/g, '`$&')}\`"`;

/**
 * The visitor's shell, from the browser's platform: Windows gets PowerShell first, every other
 * system bash or zsh (D-10).
 */
export function visitorShell() {
  const nav = globalThis.navigator;
  const p = nav?.userAgentData?.platform ?? nav?.platform ?? '';
  return /^win/i.test(p) ? 'windows' : 'posix';
}

/**
 * Commands that start the build on each engine that runs its version on this machine, from the
 * decided values and the capacity result (context, sessions, KV precision, offload, GPU split).
 * Untested: the flags are the engines' documented ones, the values come from the estimate.
 */
export function launchCommands(r, values) {
  const model = MODELS.get(r?.modelId);
  // A rented instance is its own machine (capacity.js rentalMachineOf), else the catalog's.
  const rented = r?.rental ? (rentalMachineOf(r.rental)?.hw ?? null) : null;
  const base = rented ?? HARDWARE.get(r?.hwId);
  if (!model || !base || !r.recipe) return [];
  const artifact = model.artifacts.find((a) => artifactKey(model, a) === r.recipe);
  if (!artifact) return [];
  const format = formatOf(artifact);
  const hw =
    rented ?? machineOf(base, { ram: values.ram ?? null, count: Number(values.count ?? 1) });
  const ctx = Number(values.ctx ?? r.contextTokens ?? A.defaultContextTokens);
  const n = Math.max(1, Number(values.concurrency ?? r.concurrency ?? 1));
  const blocks = model.shape?.blocks ?? null;
  const ramLayers = blocks && r.plan?.ramShare ? Math.ceil(r.plan.ramShare * blocks) : 0;
  const chosen = r.engineId;
  const engines = enginesFor(hw, artifact, null);
  const ordered = [
    ...engines.filter((e) => e.id === chosen),
    ...engines.filter((e) => e.id !== chosen),
  ];
  const repo = artifact.repo ?? model.repo;
  // The page that documents this engine running this version comes first (catalog runtimes).
  const docs = (e) =>
    [
      supportOf(e, artifact)?.source,
      ...(e.sources ?? []),
      e.concurrency?.source,
      e.kvCache?.source,
      e.multiGpu?.source,
      e.offloadModes?.source,
    ]
      .filter(Boolean)
      .filter((u, i, all) => all.indexOf(u) === i)
      .slice(0, 4);
  const kvOf = (e) => (values.kv ? kvOptionOf(e, values.kv) : null);
  return ordered
    .map((e) => {
      const kv = kvOf(e);
      const quantKv = kv && kv.bits < 16;
      const notes = [];
      let code = '';
      // A PowerShell version where the shell syntax differs, and where the command runs (D-10).
      let ps = null;
      let runsOn = 'Windows, macOS or Linux';
      if (e.id === 'llamacpp') {
        // A copy per GPU: one llama-server per GPU, each serving its share of the sessions.
        const perGpu = values.split === 'data' && (r.gpus ?? 1) > 1;
        const copies = perGpu ? r.gpus : 1;
        const each = Math.ceil(n / copies);
        // The port the chat URL names (catalog: llama-server's documented default), never another.
        const port = e.port.default;
        const quoted = (quote) =>
          [
            `-hf ${quote(`${repo}:${artifact.q}`)}`,
            `-c ${ctx * each}`,
            `--parallel ${each}`,
            r.placement === 'experts' && ramLayers
              ? `-ngl 99 --n-cpu-moe ${ramLayers}`
              : r.placement === 'layers' && blocks
                ? `-ngl ${Math.max(0, blocks - ramLayers)}`
                : '-ngl 99',
            perGpu
              ? '--split-mode none'
              : (r.gpus ?? 1) > 1
                ? (e.multiGpu?.splits?.find((s) => s.id === (values.split ?? e.multiGpu.split))
                    ?.setting ?? '--split-mode layer')
                : '',
            quantKv ? `-ctk ${kv.id} -ctv ${kv.id} -fa on` : '',
          ].filter(Boolean);
        const host = '--host 127.0.0.1';
        const gpus = Array.from({ length: copies }, (_, i) => i);
        const args = quoted(q);
        const lines = [
          `llama-server ${args[0]}`,
          ...args.slice(1),
          perGpu ? `${host} --port $((${port} + i)) &` : `${host} --port ${port}`,
        ];
        code = perGpu
          ? `for i in ${gpus.join(' ')}; do\n  CUDA_VISIBLE_DEVICES=$i ${lines.join(' \\\n    ')}\ndone`
          : lines.join(' \\\n  ');
        // PowerShell continues a line with a backtick; each copy starts in the background with
        // Start-Process, its GPU set in the environment it inherits.
        if (perGpu) {
          const list = [...quoted(psIn), host, `--port $(${port} + $i)`].join(' ');
          ps = `foreach ($i in ${gpus.join(', ')}) {\n  $env:CUDA_VISIBLE_DEVICES = $i\n  Start-Process llama-server -NoNewWindow -ArgumentList "${list}"\n}`;
        } else {
          const psArgs = quoted(psq);
          ps = [`llama-server ${psArgs[0]}`, ...psArgs.slice(1), `${host} --port ${port}`].join(
            ' `\n  ',
          );
        }
        runsOn = 'macOS, Linux or WSL (bash, zsh)';
        notes.push(
          `-c is the total context: ${fmtTokens(ctx)} per session × ${each} session${each === 1 ? '' : 's'} (--parallel)${perGpu ? ' for each copy' : ''}.`,
        );
        if (perGpu)
          notes.push(
            `${copies} copies on ports ${port}–${port + copies - 1}; put a load balancer in front to spread the sessions.`,
          );
        if (r.placement === 'experts')
          notes.push(
            `--n-cpu-moe keeps the experts of the first ${ramLayers} layers in system RAM.`,
          );
        if (quantKv) notes.push('A quantized V cache needs flash attention (-fa).');
      } else if (e.id === 'ollama') {
        // Ollama runs only GGUF versions here (catalog runtimes: its import page names no
        // pre-quantized safetensors scheme), pulled by their Hugging Face tag.
        const tag = `hf.co/${repo}:${artifact.q}`;
        // Pasted whole into a shell (D-2): the Modelfile is written by a heredoc, never typed as
        // commands; the server starts in the background with its settings, and the model is
        // created only once the server answers.
        code +=
          `cat > Modelfile <<'EOF'\nFROM ${tag}\nPARAMETER num_ctx ${ctx}\nEOF\n` +
          [
            `OLLAMA_NUM_PARALLEL=${n}`,
            `OLLAMA_CONTEXT_LENGTH=${ctx}`,
            quantKv ? `OLLAMA_KV_CACHE_TYPE=${kv.id} OLLAMA_FLASH_ATTENTION=1` : '',
            'ollama serve > ollama.log 2>&1 &',
          ]
            .filter(Boolean)
            .join(' ') +
          `\nuntil ollama list > /dev/null 2>&1; do sleep 1; done` +
          `\nollama create my-build -f Modelfile\nollama run my-build`;
        // The same in PowerShell: a here-string writes the Modelfile, the settings go in the
        // session's environment, and the loop waits for the server's answer.
        ps =
          `@'\nFROM ${tag}\nPARAMETER num_ctx ${ctx}\n'@ | Set-Content Modelfile\n` +
          `$env:OLLAMA_NUM_PARALLEL = ${n}\n$env:OLLAMA_CONTEXT_LENGTH = ${ctx}\n` +
          (quantKv
            ? `$env:OLLAMA_KV_CACHE_TYPE = '${kv.id}'\n$env:OLLAMA_FLASH_ATTENTION = 1\n`
            : '') +
          `Start-Process ollama -ArgumentList serve -NoNewWindow -RedirectStandardError ollama.log\n` +
          `do { Start-Sleep 1; ollama list *> $null } until ($LASTEXITCODE -eq 0)\n` +
          `ollama create my-build -f Modelfile\nollama run my-build`;
        runsOn = 'macOS, Linux or WSL (bash, zsh)';
        notes.push('Memory grows with OLLAMA_NUM_PARALLEL × the context length.');
        notes.push(
          'If the Ollama app is already running, quit it first (on Windows, from its tray icon): its server would keep the port and ignore these settings.',
        );
      } else if (e.id === 'vllm') {
        runsOn = 'Linux, or WSL on Windows: vLLM has no Windows build';
        const plan = r.plan ?? {};
        // A GGUF version is named repo:quant (vLLM's GGUF plugin), with the original tokenizer.
        const gguf = format === 'gguf';
        if (gguf)
          notes.push(
            'vLLM runs GGUF through its vllm-gguf-plugin (uv pip install vllm-gguf-plugin); its GGUF support is marked experimental.',
          );
        const dataParallel = values.split === 'data' && (r.gpus ?? 1) > 1;
        code = [
          gguf
            ? `vllm serve ${q(`${repo}:${artifact.q}`)} --tokenizer ${q(model.repo ?? repo)}`
            : `vllm serve ${q(repo)}`,
          `--max-model-len ${ctx}`,
          `--max-num-seqs ${n}`,
          dataParallel ? `--data-parallel-size ${r.gpus}` : '',
          !dataParallel && (plan.tensorParallel ?? 1) > 1
            ? `--tensor-parallel-size ${plan.tensorParallel}`
            : '',
          !dataParallel && (plan.pipeline ?? 1) > 1
            ? `--pipeline-parallel-size ${plan.pipeline}`
            : '',
          quantKv ? `--kv-cache-dtype ${kv.id}` : '',
        ]
          .filter(Boolean)
          .join(' \\\n  ');
        if (!dataParallel && (plan.replicas ?? 1) > 1)
          notes.push(
            `The estimate runs ${plan.replicas} copies side by side: start one per GPU group (CUDA_VISIBLE_DEVICES) behind a load balancer.`,
          );
      } else if (e.id === 'mlx') {
        runsOn = 'macOS on Apple silicon: MLX runs nowhere else';
        code = [
          `mlx_lm.server --model ${q(repo)}`,
          quantKv ? `--kv-bits ${kv.bits}` : '',
          !quantKv && n > 1 ? `--decode-concurrency ${n}` : '',
          '--port 8080',
        ]
          .filter(Boolean)
          .join(' \\\n  ');
        if (quantKv)
          notes.push('A quantized KV cache turns mlx_lm batching off: one session at a time.');
      } else if (e.id === 'lmstudio') {
        // A repo with several quantizations takes the version after '@' (LM Studio's lms get).
        const ref = format === 'gguf' ? `${repo}@${artifact.q}` : repo;
        code =
          `lms get ${q(ref)}\n` +
          `lms load ${q(repo)} --context-length ${ctx} --gpu max\n` +
          `lms server start`;
        notes.push(
          `lms load starts the version selected for this model: with another version of it downloaded too, select ${artifact.q} in LM Studio first. Set Max Concurrent Predictions to ${n} in the model's load settings.`,
        );
      } else return null;
      return {
        id: e.id,
        title: e.name,
        chosen: e.id === chosen,
        code,
        ps,
        runsOn,
        notes,
        docs: docs(e),
      };
    })
    .filter(Boolean);
}

/**
 * One job: start this build. Simple shows the chosen engine's command with Copy and one docs
 * link; advanced adds its notes and every docs link, and a row of the other engines that run the
 * version: picking one (`eng`, an index) swaps the command in place, never a second page.
 */
export function launchHtml(v, eng = 0, shell = 'posix', mine = shell) {
  const cmds = v.r ? launchCommands(v.r, v.values) : [];
  if (!cmds.length)
    return `<p class="lab-note">Commands need a model, a machine and a version that runs on it.</p>`;
  const at = Math.min(Math.max(0, eng), cmds.length - 1);
  const docs = (c) => c.docs.map((u) => link(u, null, hostPath(u))).join(' · ');
  // The visitor's system first (D-10); an engine without a PowerShell version names where it runs.
  const shells = mine === 'windows' ? ['windows', 'posix'] : ['posix', 'windows'];
  const shellName = { windows: 'Windows PowerShell', posix: 'macOS, Linux or WSL' };
  const os = (c, i, off) =>
    c.ps
      ? `<div class="lab-tabs${i ? ' vb-adv' : ''}" role="group" aria-label="Your system"${off} data-keep-next>${shells
          .map(
            (s) =>
              `<button type="button" class="lab-chip" data-shell="${s}" aria-pressed="${s === shell}">${shellName[s]}</button>`,
          )
          .join('')}</div>`
      : `<p class="lab-note${i ? ' vb-adv' : ''}"${off} data-keep-next>For ${esc(c.runsOn)}.</p>`;
  const cmd = (c, i) => {
    const off = i === at ? '' : ' hidden';
    return (
      `<h3 class="lab-h3${i ? ' vb-adv' : ''}" id="lab-cmd-${i}"${off} data-keep-next>${esc(c.title)}${c.chosen ? ' <span class="lab-chosen">your engine</span>' : ''}</h3>` +
      os(c, i, off) +
      // The command pages by its lines (pager.js), so a sheet too short for all of it starts it on
      // the page of its heading, never a page of its own (r10 V-6). Copy comes first (lab.css
      // shows it beside the command on wide screens) and copies it whole.
      `<div class="lab-code${i ? ' vb-adv' : ''}"${off} data-split><button type="button" class="lab-btn${i ? '' : ' is-solid'}" data-copy="${i}" data-keep-next>Copy<span class="rail-sr"> the ${esc(c.title)} command</span></button><pre aria-labelledby="lab-cmd-${i}" data-split><code data-split>${codeLines(shellCode(c, shell))}</code></pre></div>` +
      (c.notes.length
        ? `<ul class="lab-list vb-adv"${off}>${c.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
        : '') +
      (c.docs.length
        ? i
          ? `<p class="lab-docs vb-adv"${off}>Docs: ${docs(c)}</p>`
          : `<p class="lab-docs vb-adv"${off}>Docs: ${docs(c)}</p><p class="lab-docs vb-simple">Check the flags in ${link(c.docs[0], null, `the ${c.title} docs`)}.</p>`
        : '')
    );
  };
  /** A command's lines, each its own block for the pager (its newline kept, so the text is whole). */
  const codeLines = (code) =>
    code
      .split('\n')
      .map(
        (line, i, all) =>
          `<span class="lab-ln">${esc(line)}${i < all.length - 1 ? '\n' : ''}</span>`,
      )
      .join('');
  const tabs =
    cmds.length > 1
      ? `<div class="lab-tabs vb-adv" role="group" aria-label="Engines that run this version">${cmds
          .map(
            (c, i) =>
              `<button type="button" class="lab-chip" data-eng="${i}" aria-pressed="${i === at}">${esc(c.title)}${c.chosen ? ' <span class="lab-chosen">yours</span>' : ''}</button>`,
          )
          .join('')}</div>`
      : '';
  return (
    `<p class="lab-lead">Paste this into ${shell === 'windows' && cmds[at].ps ? 'PowerShell' : 'a terminal'} on ${esc(v.r.where ?? `your ${HARDWARE.get(v.r.hwId)?.short ?? 'machine'}`)}. <span class="lab-flag">Untested</span></p>` +
    tabs +
    cmds.map(cmd).join('')
  );
}

/** The command as `shell` takes it: PowerShell where the engine has a version for it. */
export function shellCode(c, shell) {
  return (shell === 'windows' && c?.ps) || c?.code || '';
}

// ---------- what if ----------

/**
 * Before and after, live while a slider moves: per-stream speed and memory as bars, the build as
 * it is drawn as a dashed ghost and the preview as the fill (memory against the machine's size).
 * `before` is the build's own estimate, `after` the preview's; unknown values draw no bar.
 */
function beforeAfterHtml(before, after, moved) {
  const tps = (r) => (r?.fits && has(r.perStreamTps) ? r.perStreamTps : null);
  const words = (a, b, fmt, unit) =>
    !moved || a === b ? `${fmt(b)}${unit}` : `${fmt(a)} → <b>${fmt(b)}</b>${unit}`;
  const bar = (a, b, scale, label, text, extra = '') => {
    const w = (x) => `${((Math.min(x, scale) / scale) * 100).toFixed(2)}%`;
    return (
      `<div class="lab-ba-row"><p class="lab-row-h">${label} <span class="lab-ba-v">${text}</span></p>` +
      `<div class="lab-ba-track" aria-hidden="true">` +
      (has(b) && scale > 0
        ? `<span class="lab-ba-fill${extra}" style="width:${w(b)}"></span>`
        : '') +
      (moved && has(a) && scale > 0
        ? `<span class="lab-ba-ghost" style="width:${w(a)}"></span>`
        : '') +
      `</div></div>`
    );
  };
  const s0 = tps(before);
  const s1 = tps(after);
  const fmtT = (x) => (has(x) ? fmtTps(x) : 'does not fit');
  const cap = after?.memory?.capacityGb ?? before?.memory?.capacityGb;
  const m0 = before?.memory?.usedGb;
  const m1 = after?.memory?.usedGb;
  const over = after?.fits === false;
  const fmtM = (x) => (has(x) ? fmtGb(x) : '?');
  return (
    `<div class="lab-ba" role="group" aria-label="${moved ? 'Your build, then the preview' : 'Your build'}">` +
    bar(
      s0,
      s1,
      Math.max(s0 ?? 0, s1 ?? 0) * 1.15,
      'Speed per stream',
      words(s0, s1, fmtT, has(s1) ? ' tok/s (est.)' : ''),
    ) +
    bar(
      m0,
      m1,
      has(cap) ? Math.max(cap, m1 ?? 0, m0 ?? 0) : 0,
      'Memory',
      `${words(m0, m1, fmtM, '')} of ${has(cap) ? fmtGb(cap) : '?'} GB${over ? ' · does not fit' : ''}`,
      over ? ' is-over' : '',
    ) +
    (moved
      ? '<p class="lab-ba-key" aria-hidden="true"><i class="lab-ba-sw is-ghost"></i>your build <i class="lab-ba-sw"></i>with these settings</p>'
      : '') +
    `</div>`
  );
}

/**
 * Sliders over the options the conversation itself offers (so every stop is a valid answer):
 * `v.whatif.controls` [{ key, label, slot, stops: [{ value, label, action }], at }]. Moving one
 * previews, and the before/after bars follow at once; Apply commits the moved ones as one click
 * turn. `before` is the build's own estimate while a preview is shown.
 */
function whatifHtml(v, before = null) {
  const w = v.whatif;
  if (!w?.controls?.length)
    return `<p class="lab-note">Choose a model and a machine first: then context, users, version and cache precision can be tried here.</p>`;
  const controls = w.controls
    .map((ctl) => {
      const at = ctl.at < 0 ? 0 : ctl.at;
      const stop = ctl.stops[at];
      const id = `lab-w-${ctl.key}`;
      return (
        `<div class="lab-w${ctl.moved ? ' is-moved' : ''}"><label for="${id}"><span>${esc(ctl.label)}</span><output for="${id}">${esc(stop?.label ?? '?')}</output></label>` +
        (ctl.stops.length > 1
          ? `<span class="lab-wr"><span class="lab-end" aria-hidden="true">${esc(ctl.stops[0].label)}</span>` +
            `<input id="${id}" type="range" min="0" max="${ctl.stops.length - 1}" step="1" value="${at}" data-w="${esc(ctl.key)}" aria-valuetext="${esc(stop?.label ?? '')}">` +
            `<span class="lab-end" aria-hidden="true">${esc(ctl.stops.at(-1).label)}</span></span>`
          : `<p class="lab-note">Only ${esc(stop?.label ?? 'one option')} here.</p>`) +
        `</div>`
      );
    })
    .join('');
  // The before/after bars, the preview's effect and Apply stay on every page (data-pin).
  const effect = w.effect
    ? // The bars above show the change; the words stay for screen readers (the live status).
      `<p class="lab-eff${w.moved ? ' rail-sr' : ''}" role="status" data-pin>${esc(w.effect)}</p>`
    : `<p class="lab-eff" role="status" data-pin>Move a slider: these bars, the speedometer and the capacity map follow; nothing is decided until you apply.</p>`;
  const multi = w.multi
    ? `<h3 class="lab-h3" data-keep-next>${esc(w.multi.title)}</h3>` +
      `<dl class="lab-dl" data-split aria-label="${esc(w.multi.title)}">` +
      w.multi.rows
        .map(
          (m) =>
            `<div class="lab-r${m.current ? ' is-cur' : ''}"><dt>${esc(m.label)}${m.current ? ' <span class="lab-chosen">now</span>' : ''}</dt><dd class="lab-v">${m.tps != null ? `${fmtTps(m.tps)} tok/s` : '—'}</dd><dd class="lab-how">${esc(m.why ?? '')}${m.source ? ` <span class="lab-s">${link(m.source)}</span>` : ''}</dd></div>`,
        )
        .join('') +
      `</dl>${w.multi.note ? `<p class="lab-note">${esc(w.multi.note)}</p>` : ''}`
    : '';
  return (
    `<div data-pin>${beforeAfterHtml(w.moved ? (before ?? v.r) : v.r, v.r, Boolean(w.moved))}</div>` +
    controls +
    multi +
    effect +
    `<div class="lab-acts" data-pin><button type="button" class="lab-btn is-solid" data-wapply${w.moved ? '' : ' disabled'}>Apply</button><button type="button" class="lab-btn" data-wreset${w.moved ? '' : ' disabled'}>Back to my build</button></div>`
  );
}

// ---------- share ----------

/** One job: a link to this build with Copy. Advanced adds the build as JSON. */
export function shareHtml(v) {
  const s = v.share;
  if (!s) return `<p class="lab-note">Nothing decided yet, so there is nothing to share.</p>`;
  return (
    `<p class="lab-lead">Anyone with this link sees your build. It holds only the answers you chose (${s.count} step${s.count === 1 ? '' : 's'}), never what you said or typed.</p>` +
    `<div class="lab-code"><input class="lab-url" type="text" readonly value="${esc(s.url)}" aria-label="Link to this build"><button type="button" class="lab-btn is-solid" data-copyurl>Copy link</button></div>` +
    `<p class="lab-lead vb-adv">The build as JSON (decided values, the estimate and its labels), for a ticket or a slide.</p>` +
    `<div class="lab-acts vb-adv"><button type="button" class="lab-btn" data-json="download">Download JSON</button><button type="button" class="lab-btn" data-json="copy">Copy JSON</button></div>`
  );
}

// ---------- panel ----------

const TITLES = {
  physics: 'How is this calculated?',
  whatif: 'What if…',
  launch: 'Run it yourself',
  share: 'Share this build',
};

/**
 * Mount the lab in `host` (a section beside the speedometer). `onPreview(key, index)` moves a
 * slider, `onApply()` and `onReset()` end a what-if, `onClose()` after it closes; `onJson(how)`.
 * Each panel is one view: the calculation's parts and the engines are picked in place. Only a
 * screen too short for it pages (Previous / Next, "n of m") instead of scrolling.
 */
export function createLab(host, { onPreview, onApply, onReset, onClose, onJson }) {
  host.classList.add('lab');
  host.setAttribute('aria-labelledby', 'lab-title');
  let mode = null;
  let view = null;
  let commands = [];
  let page = 0;
  let term = 'token'; // the calculation's part whose derivation shows
  let eng = 0; // the engine whose command shows
  const mine = visitorShell(); // the visitor's system, offered first (D-10)
  let shell = mine; // the shell whose command shows
  let before = null; // the build's own estimate, the ghost while a what-if previews
  function render() {
    if (!mode || !view) return;
    commands = mode === 'launch' && view.r ? launchCommands(view.r, view.values) : [];
    const focused = document.activeElement;
    const keep = host.contains(focused) ? focused.dataset.w : null;
    const keepPg = host.contains(focused) ? focused.dataset.pg : null;
    const keepEng = host.contains(focused) ? focused.dataset.eng : null;
    const keepShell = host.contains(focused) ? focused.dataset.shell : null;
    const body =
      mode === 'physics'
        ? physicsHtml(view, term)
        : mode === 'launch'
          ? launchHtml(view, eng, shell, mine)
          : mode === 'whatif'
            ? whatifHtml(view, before)
            : shareHtml(view);
    host.innerHTML =
      `<div class="lab-head"><h2 id="lab-title">${esc(TITLES[mode])}</h2>` +
      `<span class="lab-label vb-adv">${esc(view.label ?? '')}</span>` +
      `<button type="button" class="lab-x" data-close aria-label="Close: ${esc(TITLES[mode])}">×</button></div>` +
      `<div class="lab-body">${body}</div>` +
      `<nav class="lab-pager" aria-label="Pages of this panel" hidden><button type="button" class="lab-btn" data-pg="-1">Previous</button><span class="lab-pg-n" aria-live="polite"></span><button type="button" class="lab-btn" data-pg="1">Next</button></nav>`;
    paginate();
    sheetRoom();
    if (keep) host.querySelector(`[data-w="${CSS.escape(keep)}"]`)?.focus();
    else if (keepPg) host.querySelector(`[data-pg="${CSS.escape(keepPg)}"]`)?.focus();
    else if (keepEng) host.querySelector(`[data-eng="${CSS.escape(keepEng)}"]`)?.focus();
    else if (keepShell)
      host
        .querySelector(`.lab-tabs:not([hidden]) [data-shell="${CSS.escape(keepShell)}"]`)
        ?.focus();
  }
  /** Show one part's derivation in place (the diagram stays; the focus stays on its button). */
  function pick(key) {
    term = key;
    for (const b of host.querySelectorAll('[data-term]'))
      b.setAttribute('aria-pressed', String(b.dataset.term === key));
    for (const d of host.querySelectorAll('.lab-term')) d.hidden = d.id !== `lab-term-${key}`;
    page = 0;
    paginate();
  }
  /** Show one page of the body (pager.js): blocks off the page are hidden; pinned ones stay. */
  function paginate() {
    const body = host.querySelector('.lab-body');
    const nav = host.querySelector('.lab-pager');
    if (!body || !nav || host.hidden) return;
    unpage(body);
    nav.hidden = true;
    // Its max-height, or (a phone's sheet, sized by top and bottom) its own height.
    const cap = parseFloat(getComputedStyle(host).maxHeight);
    const max = Number.isFinite(cap) ? cap : host.clientHeight;
    if (host.scrollHeight <= max + 1) return;
    nav.hidden = false;
    const cs = getComputedStyle(nav);
    const navH =
      nav.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
    const bottom =
      host.getBoundingClientRect().top +
      max -
      parseFloat(getComputedStyle(host).paddingBottom) -
      navH;
    const at = pageInto(body, bottom, page);
    page = at.page;
    nav.querySelector('.lab-pg-n').textContent = `${page + 1} of ${at.count}`;
    nav.querySelector('[data-pg="-1"]').disabled = page === 0;
    nav.querySelector('[data-pg="1"]').disabled = page === at.count - 1;
  }
  let resizing = 0;
  const repage = () => {
    if (!mode || resizing) return;
    resizing = requestAnimationFrame(() => {
      resizing = 0;
      paginate();
    });
  };
  addEventListener('resize', repage, { passive: true });
  // Docked over the figure on wide screens, its room ends at the readout band under it (lab.css
  // --dock-room), which grows and shrinks with the build: it pages again as the band does.
  const band = host.closest('.gauges');
  if (band) new ResizeObserver(repage).observe(band);
  // Simple and advanced show different rows: lay the open panel out again.
  addEventListener('vb:mode', () => {
    // Simple shows the chosen engine's command only.
    eng = 0;
    render();
  });
  async function copy(text, button) {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select and copy';
    }
    setTimeout(() => {
      if (button.isConnected)
        button.textContent = button.dataset.copyurl != null ? 'Copy link' : 'Copy';
    }, 1600);
  }
  host.addEventListener('input', (e) => {
    const el = e.target.closest('[data-w]');
    if (el) onPreview(el.dataset.w, Number(el.value));
  });
  host.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.hasAttribute('data-close')) return close();
    if (b.dataset.pg) {
      page += Number(b.dataset.pg);
      paginate();
      // At either end the pressed button is disabled: the focus moves to the other one.
      if (b.disabled) host.querySelector(`[data-pg="${-Number(b.dataset.pg)}"]`)?.focus();
      return;
    }
    if (b.dataset.term) return pick(b.dataset.term);
    if (b.dataset.shell) {
      shell = b.dataset.shell;
      return render();
    }
    if (b.dataset.eng) {
      eng = Number(b.dataset.eng);
      return render();
    }
    if (b.hasAttribute('data-wapply')) return onApply();
    if (b.hasAttribute('data-wreset')) return onReset();
    if (b.dataset.copy != null) return copy(shellCode(commands[Number(b.dataset.copy)], shell), b);
    if (b.hasAttribute('data-copyurl')) return copy(view.share?.url ?? '', b);
    if (b.dataset.json) {
      if (b.dataset.json === 'copy') return copy(view.share?.json ?? '', b);
      return onJson('download');
    }
  });
  // Escape closes the panel wherever the focus is (on More, on the page behind it), unless
  // something in front took the key first (the More menu, a popover) or it is typing.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !mode || e.defaultPrevented) return;
    const t = e.target;
    if (!host.contains(t) && t instanceof Element && t.closest('input, textarea, select')) return;
    e.preventDefault();
    close();
  });
  function open(next, v) {
    const from = document.activeElement;
    mode = next;
    view = v;
    host.hidden = false;
    host.dataset.mode = next;
    stageState(next);
    page = 0;
    term = 'token';
    eng = 0;
    before = v.whatif?.moved ? before : v.r;
    render();
    host.returnFocus = from;
    host.querySelector('.lab-x')?.focus({ preventScroll: true });
  }
  function close() {
    if (!mode) return;
    const was = mode;
    mode = null;
    host.hidden = true;
    stageState(null);
    host.replaceChildren();
    stage?.style.removeProperty('--share-h');
    host.returnFocus?.focus?.({ preventScroll: true });
    onClose(was);
  }
  // Share on a phone is a sheet over the figure's card, which keeps the sheet's height for it so
  // the plan fits under it (lab.css --share-h).
  const stage = host.closest('.stage');
  /** The stage's classes for the rules over it (lab.css, gauges.css; app.js flag), as they change. */
  function stageState(m) {
    for (const [name, on] of [
      ['lab-on', m != null],
      ['lab-share', m === 'share'],
    ])
      if (stage && stage.classList.contains(name) !== on) stage.classList.toggle(name, on);
  }
  function sheetRoom() {
    if (mode === 'share') stage?.style.setProperty('--share-h', `${host.offsetHeight}px`);
    else stage?.style.removeProperty('--share-h');
  }
  return {
    open,
    close,
    update(v) {
      view = v;
      if (!v.whatif?.moved) before = v.r;
      render();
    },
    get mode() {
      return mode;
    },
  };
}
