// Derived context and computed collections for schema.json. This is the only code that knows the
// catalog's shape; it computes numbers (estimates, compatibility) and never produces user-facing text.
import catalog from './catalog.json' with { type: 'json' };
import * as OFFERS from './offers.js';
import { DAYS_PER_MONTH, usd } from './units.js';
import { estimated } from './candidate-view.js';
import {
  artifactKey,
  capacityOf,
  maxCountOf,
  peakLoadOf,
  rentalRuns,
  rentalSpeedOf,
  solveSteps,
  suggestedCountOf,
} from './capacity.js';
import { GROUP, MAX_MEMBERS, memberKey, membersOf, project } from './group.js';
import { QUALITY_TASKS, qualityFor } from './quality.js';
import { loadOf } from './load.js';
import { measuredForPlacement } from './measured.js';
import { onLateData } from './late-data.js';
import { fitVerdict, mixFitOf } from './verdict.js';
import {
  bestOf,
  capacityGb,
  contextsFor,
  defaultContextOf,
  enginesFor,
  fitNextTo,
  formatOf,
  isPhone,
  machineOf,
  modelFit,
  FITS,
  fastestPlacement,
  gpuShare,
  prefillSeconds,
  sessionLimit,
  placeArtifact,
  placements,
  recipeTags,
  runs,
  totalMemoryGb,
  kvCacheGb,
  kvIsLowerBound,
  kvOptionOf,
  waysOut,
  multiGpuOptions,
} from './estimator.js';

export { enginesFor };

export const CATALOG = catalog;
const A = catalog.assumptions;
const ENGINES = catalog.engines ?? [];
const PHONES = catalog.hardware.filter(isPhone);

const usable = (hw) => (p) => !ENGINES.length || enginesFor(hw, p.artifact, p).length > 0;

/**
 * Whether an engine gives what the build will be used through (the usage step): a chat window
 * the people using it can open (catalog `chat`: a web chat or a phone app anywhere; a desktop
 * app only where it ships, a server-class machine running Linux, an assumption, and never for
 * people reaching a server, whose window serves only the person at the machine), or an API for
 * code. Any engine while the use is unsaid.
 */
const servesUse = (usage, hw, shared) => (e) =>
  usage === 'chat'
    ? e.chat.kind === 'web' ||
      e.chat.kind === 'app' ||
      (e.chat.kind === 'desktop' &&
        !shared &&
        (e.chat.platforms.includes('Linux') || !isServerClass(hw)))
    : usage === 'api'
      ? Boolean(e.api)
      : true;
/** A version runs here with an engine that serves the stated use. */
const usableFor = (hw, usage, shared) => (p) =>
  !ENGINES.length || enginesFor(hw, p.artifact, p).some(servesUse(usage, hw, shared));
/** Whether some version of the model that fits here serves each use: a chat window, an API. */
function useReachOf(model, hw, opts, shared) {
  const fitting = placements(model, hw, opts).filter((p) => FITS.has(p.fit));
  return {
    chat: fitting.some(usableFor(hw, 'chat', shared)),
    api: fitting.some(usableFor(hw, 'api', shared)),
  };
}

const paceOf = (tps) =>
  tps == null ? 'unknown' : tps >= A.fastTps ? 'fast' : tps >= A.minUsableTps ? 'steady' : 'slow';

/**
 * The "GB needed" every reason and fact shows: to a tenth of a GB, rounded up so a figure never
 * understates what must fit. Eligibility compares the raw need, never this.
 */
function neededGbShown(gb) {
  return Math.ceil(gb * 10) / 10;
}

/** The key of a recipe tag's words (phrasebook `tag.describe.*`, `tag.purpose.*`). */
function tagWordOf(tag, bits) {
  if (tag !== 'suggested') return tag ?? null;
  return bits >= A.defaultMaxBits ? 'suggested_near' : 'suggested_reduced';
}

/**
 * One conversation alone: the placement with a single session (`loaded`, the placement for every
 * asked session, when that is already one). Only a hypothetical when the engine cannot serve the
 * asked sessions at once: say it as "one conversation alone would run at about X", never as the
 * speed of the build (`startPlacement` refuses that case).
 */
function alonePlacement(model, artifact, hw, opts, loaded) {
  return opts.sessions > 1 ? placeArtifact(model, artifact, hw, { ...opts, sessions: 1 }) : loaded;
}

/** Whether the engine in `hw` serves the asked sessions at once with this artifact's format. */
const engineServes = (artifact, hw, opts) =>
  !hw.engine || !(opts.sessions > sessionLimit(hw.engine, formatOf(artifact)));

/**
 * One conversation at its start: the placement with a single session. Every "at the start" speed
 * comes from here, and only for a build that can serve the sessions it is asked for: null when
 * the engine serves fewer sessions at once than asked (the verdict is a miss, capacityOf's
 * `engine_limit`, and a speed would pass it off as running).
 */
function startPlacement(model, artifact, hw, opts, loaded) {
  return engineServes(artifact, hw, opts)
    ? alonePlacement(model, artifact, hw, opts, loaded)
    : null;
}

/**
 * A row's `placed()` figures with its speeds at a conversation's start, which is what the rows
 * and badges say (the sized placement's speeds have every asked session active).
 */
function atStart(model, p, hw, opts, built) {
  if (!(opts.sessions > 1) || !FITS.has(p.fit)) return built;
  const start = startPlacement(model, p.artifact, hw, opts, p);
  return {
    ...built,
    tps: start?.tps ?? null,
    tpsFull: start?.tpsFull ?? null,
    dropKey: start ? dropKeyOf(start) : 'unknown',
  };
}

/**
 * Memory in use out of the GPU's share, for the dial and the side panel. A mix reports its busy
 * time figure (load.js), and none when the load model could not place it (an invalid workload:
 * the single model's figure would answer a different question); one model what its placement
 * holds (`chosen`).
 */
function memoryUseOf(mix, chosen) {
  if (mix && !mix.machine) return null;
  const machine = mix?.machine;
  const use = machine
    ? { usedGb: machine.memoryGb.pq, poolGb: machine.poolGb }
    : chosen
      ? { usedGb: chosen.gpuGb, poolGb: chosen.poolGb }
      : null;
  if (!use) return null;
  const capacityGb = chosen?.capacityGb ?? use.poolGb;
  return { ...use, capacityGb, share: use.poolGb < capacityGb ? 'total' : null };
}

// An engine below this share of the fastest engine's estimated speed is not suggested.
const ENGINE_MUCH_SLOWER = 0.8;

// A speed claim in a recommendation reason needs at least this ratio between the figures shown.
const SPEEDUP_CLAIM = 1.1;

// Versions below this many bits answer noticeably worse (D-9): said wherever one is suggested.
const LOW_BITS = 4;

/**
 * Why the suggested version is the pick (estimator bestOf's `because`), judged on the figures
 * the tiles show: a speed-up is claimed only when the pick is estimated that much faster than
 * the larger version it passes over (`top`), and "stays in fast memory" only when the pick
 * itself has nothing in system RAM. Fields merged onto the placement item.
 */
function bestWhyOf(because, pick, top, tpsOf) {
  if (!because) return { bestWhy: null };
  if (because === 'top') return { bestWhy: 'top' };
  if (because === 'offload')
    return { bestWhy: pick.fit === 'offload' ? 'offload_least' : 'offload_fast' };
  // Both at one conversation's start (the figures the tiles show), never one loaded, one solo.
  const pickTps = tpsOf(pick);
  const topTps = top ? tpsOf(top) : null;
  const speedup = pickTps > 0 && topTps > 0 ? pickTps / topTps : null;
  return speedup != null && speedup >= SPEEDUP_CLAIM
    ? { bestWhy: 'full_faster', bestSpeedup: speedup, bestFromTps: topTps }
    : { bestWhy: 'full_smaller' };
}

/** A placement's speed at one conversation's start (see `startPlacement`); null when the engine cannot serve the asked sessions. */
function startTpsOf(model, p, hw, opts) {
  return FITS.has(p.fit) ? (startPlacement(model, p.artifact, hw, opts, p)?.tps ?? null) : p.tps;
}

/** capacity.js reasons that mean the asked sessions cannot run (a verdict), as against unknown. */
const CANNOT_RUN = new Set([
  'too_big',
  'no_offload',
  'concurrency',
  'engine_limit',
  'context_too_long',
]);

/** Whether a capacityOf() result is a failed verdict: the build cannot serve what it is asked for. */
export const cannotRun = (r) => Boolean(r && !r.fits && CANNOT_RUN.has(r.reasonCode));

/**
 * A build as capacityOf() takes it, without the context and sessions: its machine, version,
 * engine and choices. null without a model or a machine.
 */
export function capacityBaseOf(values) {
  if (!values?.model || !values.hw) return null;
  return {
    modelId: values.model,
    recipe: values.recipe ?? null,
    hwId: values.hw,
    ram: values.ram != null && values.ram !== '' ? Number(values.ram) : null,
    count: Number(values.count ?? 1),
    engineId: values.engine ?? null,
    reserve: Boolean(values.reserve),
    // The cache precision and GPU split the build chose.
    kvCache: values.kv ?? null,
    ...gpuChoiceOf(values),
    // Electricity on the audience's one basis, named beside every running cost.
    energy: energyOf(values),
  };
}

/**
 * The capacityOf() input for a build at the context and the sessions it is sized for (in a
 * hybrid, its leg's share). One shape, so every screen asks the capacity model the same question.
 */
export function capacityInputOf(values, { contextTokens, concurrency }) {
  const base = capacityBaseOf(values);
  return base && { ...base, contextTokens, concurrency };
}

const figureMemo = new Map();
const FIGURE_MEMO_MAX = 64;

/**
 * A build's figures: the one source for every screen that shows them (the setup cards, the plan,
 * the speedometer, the data sheet, the comparison and the popovers). A capacityOf() result for
 * `input` (capacityInputOf), so speed, total, fit (with its RAM spill), memory, power and running
 * cost all answer the same question, plus:
 * - `sessions`: the sessions asked (each figure is per session with all of them busy);
 * - `perStreamTps` / `aggregateTps` / `speed`: per session and in total at those sessions, at a
 *   conversation's start (`speed.full` when the window is full); none for a build that cannot
 *   serve them (a failed verdict, `cannotRun`);
 * - `aloneTps` / `aloneSpeed`: one conversation alone, with more than one session asked, said as
 *   "one chat alone" wherever it is shown, never as the build's speed;
 * - `speedKey`: 'one' (one session), 'many' (per session at several), 'alone' (cannot serve the
 *   sessions, one alone runs), 'none'; a mix's figures (mixFiguresOf) also 'busy';
 * Memoized per input (frozen: callers spread it to add their own fields).
 */
export function figuresOf(input) {
  if (!input) return null;
  const { energy, ...rest } = input;
  const key = JSON.stringify([rest, energy?.label ?? null, energy?.usdPerKwh ?? null]);
  const hit = figureMemo.get(key);
  if (hit) return hit;
  const r = capacityOf(input);
  const sessions = Math.max(1, Number(input.concurrency ?? 1));
  const solo = sessions > 1 ? capacityOf({ ...input, concurrency: 1, suggest: false }) : null;
  const alone = solo?.fits && solo.perStreamTps != null ? solo : null;
  const failed = cannotRun(r);
  const perStreamTps = failed ? null : r.perStreamTps;
  const out = Object.freeze({
    ...r,
    perStreamTps,
    aggregateTps: failed ? null : r.aggregateTps,
    speed: failed ? null : r.speed,
    sessions,
    aloneTps: alone?.perStreamTps ?? null,
    aloneSpeed: alone
      ? { full: alone.speed?.full ?? null, fullTokens: input.contextTokens ?? null }
      : null,
    speedKey:
      r.fits && perStreamTps != null
        ? sessions > 1
          ? 'many'
          : 'one'
        : failed && alone
          ? 'alone'
          : 'none',
  });
  if (figureMemo.size >= FIGURE_MEMO_MAX) figureMemo.delete(figureMemo.keys().next().value);
  figureMemo.set(key, out);
  return out;
}

/**
 * A derived context's figures (figuresOf): the build at its context and the sessions it is sized
 * for; with several models or users, the mix's (mixFiguresOf). Before a version, an engine or the
 * RAM is chosen, the same question with them open (an unknown verdict, the memory known so far).
 */
export function buildFiguresOf(c) {
  if (!c?.values) return null;
  if (c.figures) return c.figures;
  return figuresOf(
    capacityInputOf(c.values, {
      contextTokens: Number(c.opts?.contextTokens ?? c.values.ctx ?? A.defaultContextTokens),
      concurrency: Number(c.concurrency ?? c.values.concurrency ?? 1),
    }),
  );
}

/**
 * With several models on the machine (or users stated), the model in view as the load model sees
 * it (load.js), in the shape of the build's figures (figuresOf), so the plan, the speedometer, the
 * comparison and the lab read a mix as they read one model: the headline is each user's speed
 * with the workload's busy streams running (at the load model's percentile; `speedKey` 'busy'),
 * one conversation alone on the machine is said beside it as "one chat alone" (`aloneTps`), and
 * the whole machine's memory and what limits it come with it. null when the build has no mix or
 * the model in view is not ready (mixFitOf).
 */
export function mixFiguresOf(c) {
  const fit = mixFitOf(c);
  if (!fit) return null;
  const d = c.deployments.find((m) => m.focused);
  const m = c.mix.machine;
  const { fits } = fit;
  const full = d.startTpsFull ?? null;
  // Each user at busy times (load.js); without busy streams to share with (an idle percentile),
  // the one conversation at its start.
  const busy = fits ? (d.tps ?? null) : null;
  const start = fits ? (d.startTps ?? null) : null;
  const per = busy ?? start;
  const failedAlone = d.capacityFailure?.aloneTps ?? null;
  const startSpeed =
    full != null && d.contextTokens != null ? { full, fullTokens: d.contextTokens } : null;
  return Object.freeze({
    fits,
    reasonCode: fit.reasonCode,
    // A failed requested-capacity verdict keeps its own code (mixFitOf) and the speed of one
    // conversation alone, never the workload's; gauge.js mixGauge words an invalid mix.
    reason: fits ? null : (c.mix.reason ?? null),
    perStreamTps: per,
    sessions: d.users ?? 1,
    speedKey:
      per != null ? (busy != null ? 'busy' : 'one') : failedAlone != null ? 'alone' : 'none',
    // The member in view alone on the machine: its own figure, never another member's.
    aloneTps: busy != null ? start : failedAlone,
    aloneSpeed:
      busy != null
        ? startSpeed
        : failedAlone != null
          ? { full: d.capacityFailure.aloneTpsFull ?? null, fullTokens: d.contextTokens ?? null }
          : null,
    percentile: c.mix.percentile ?? null,
    // Busy streams at that percentile and all of them together (load.js).
    busyStreams: d.result?.streams?.pq ?? null,
    users: d.users ?? null,
    aggregateTps: fits ? (d.result?.aggregateTps ?? null) : null,
    // The rate given at least one active stream: what an idle percentile's zero hides.
    aggregateTpsBusy: fits ? (d.result?.aggregateTpsBusy ?? null) : null,
    // The window filled: said for the one conversation at its start only.
    speed: busy == null && start != null ? startSpeed : null,
    // A public run measures one conversation: beside that headline only.
    measured: busy == null && start != null ? (d.chosen?.measured ?? null) : null,
    memory: fit.memory
      ? {
          ...fit.memory,
          weightsGb: c.mixMemory?.weightsGb ?? null,
          overheadGb: c.mixMemory?.overheadGb ?? null,
        }
      : null,
    bound: ['bandwidth', 'compute'].includes(d.result?.binding) ? d.result.binding : null,
    powerW: m?.powerW ?? null,
    electricityUsdPerHour: m?.electricityUsdPerHour ?? null,
    electricityBasis: m?.electricityBasis ?? null,
    machines: m?.machines ?? 1,
  });
}

/** Whether a full window is slower, by the rounded figures the words show (see `placed`). */
function dropKeyOf(p) {
  return p.tpsFull == null || p.tps == null
    ? 'unknown'
    : Math.round(p.tpsFull) < Math.round(p.tps)
      ? 'drops'
      : 'holds';
}

/**
 * Who published a version, and the word for its format (D-3): a safetensors file is the
 * "original" only when the model's maker published it (its repo is under the maker's own
 * account, the model's repo); a re-quantization or copy by someone else (NVIDIA's NVFP4 of a
 * Qwen model) is named by its publisher (phrasebook publisher.<account>).
 */
export function releaseOf(model, artifact) {
  const format = formatOf(artifact);
  const publisher = (artifact.repo ?? model.repo ?? '').split('/')[0];
  const maker = (model.repo ?? '').split('/')[0];
  const own = publisher !== '' && publisher === maker;
  return {
    publisher,
    formatWord: format === 'safetensors' ? (own ? 'safetensors_maker' : 'safetensors_by') : format,
  };
}

/**
 * A version's own name beside its bits and format ("MXFP4-Q8"), only when another version of the
 * model has the same bits and format; '' when its name only restates the bits ("4bit"), which the
 * label already says (V-8).
 */
const variantOf = (model, artifact) =>
  !/^\d+[-_ ]?bits?$/i.test(artifact.q) &&
  model.artifacts.some(
    (a) => a !== artifact && a.bits === artifact.bits && formatOf(a) === formatOf(artifact),
  )
    ? artifact.q
    : '';

/**
 * Placement enriched with what the view draws and the slots compare. `othersGb`: memory other
 * models on the same machine hold; `fitWithOthers` says where it would live next to them.
 */
function placed(model, p, hw, othersGb = 0) {
  const cap = capacityGb(hw);
  const engines = enginesFor(hw, p.artifact, p);
  const offloaded = p.ramGb > 0;
  // Next to other models on the machine: where it would live and what spills to RAM (QA 3, 23).
  const beside = fitNextTo(p, othersGb, hw);
  const besidePool = beside != null ? p.poolGb - othersGb : null;
  return {
    key: artifactKey(model, p.artifact),
    q: p.artifact.q,
    bits: p.artifact.bits,
    gb: p.artifact.gb,
    repo: p.artifact.repo,
    format: formatOf(p.artifact),
    ...releaseOf(model, p.artifact),
    variant: variantOf(model, p.artifact),
    full: p.artifact.bits >= A.fullPrecisionBits,
    // Below 4 bits: its answers are noticeably weaker, said with it (D-9).
    lowBits: p.artifact.bits < LOW_BITS ? true : null,
    fit: p.fit,
    fits: FITS.has(p.fit),
    // The cache size is unknown, so whether it fits is unknown (never a fit).
    fitUnknown: p.fit === 'unknown',
    runnable: !ENGINES.length || engines.length > 0,
    engines: engines.map((e) => e.id),
    engineNames: engines.map((e) => e.name),
    usable: FITS.has(p.fit) && (!ENGINES.length || engines.length > 0),
    tps: p.tps,
    // Speed when every conversation fills the context window (the headline is its start).
    tpsFull: p.tpsFull ?? null,
    // Whether a full window is slower, by the rounded figures the words show: 'drops', 'holds'
    // (they read the same), or 'unknown'. Phrases pick their wording from it (speed.drop.*).
    dropKey: dropKeyOf(p),
    ctxK: p.contextTokens != null ? Math.round(p.contextTokens / 1024) : null,
    totalGb: p.totalGb,
    gpuGb: p.gpuGb,
    ramGb: p.ramGb,
    kvGb: p.kvGb,
    poolGb: p.poolGb,
    capacityGb: cap,
    offloaded,
    // Unknown where the machine's memory is not published (a phone whose fit a run showed).
    memFrac: cap ? p.gpuGb / cap : null,
    poolFrac: cap ? p.poolGb / cap : null,
    // 'measured': memory not published, but a published run of this file shows it fits.
    fitBasis: p.fitBasis ?? null,
    fitWithOthers: beside,
    othersGb: othersGb > 0 ? othersGb : null,
    // What the version rows show: next to the other models where there are any, else alone.
    shownFit: beside == null ? p.fit : beside === 'none' ? 'beside_none' : beside,
    shownRamGb:
      beside === 'offload'
        ? p.totalGb - besidePool
        : beside === 'gpu' || beside === 'unified'
          ? 0
          : p.ramGb,
    // GPU memory in use with this version, the other models' share included.
    shownGpuGb: beside != null ? Math.min(p.totalGb, besidePool) + othersGb : p.gpuGb,
    ramFrac: hw.ramGb ? p.ramGb / hw.ramGb : 0,
    // How fast it answers, in words a newcomer can use: against the stated speed assumptions.
    // `paceKey` adds the RAM offload, so words about speed agree with "part of it is in RAM".
    pace: paceOf(p.tps),
    paceKey: `${paceOf(p.tps)}${offloaded ? '_offload' : ''}`,
    // A public measurement of this build at a conversation's start (measured.js), if any.
    ...measuredOf(model, p, hw),
  };
}

function measuredOf(model, p, hw) {
  const measured = FITS.has(p.fit)
    ? measuredForPlacement({
        base: hw,
        model,
        artifact: p.artifact,
        // The runtime behind the placement's speed: the chosen engine, else the winning one.
        engineId: hw.engineId ?? p.speedEngineId ?? null,
        kv: p.kv,
        sessions: p.sessions,
        kvTokens: Math.min(A.shortContextTokens, (p.contextTokens ?? Infinity) / 2),
      })
    : null;
  // The card's credit names the source's date only when it gives one (QA 73).
  const measuredCardKey = measured
    ? `${measured.match}${measured.dated ? '' : '_undated'}`
    : 'none';
  return { measured, measuredKey: measured?.match ?? 'none', measuredCardKey };
}

/**
 * One solve() result as a flat option: the build's values plus its capacity numbers, its
 * electricity on the audience's basis (`energy`, energyOf; the solver's own is the home rate), and
 * its version against the list's shared one (`shared`, sharedBitsOf: `versionVs`, D-1).
 */
function solutionItem(s, energy = null, shared = null) {
  const base = catalog.hardware.find((h) => h.id === s.hwId);
  const model = catalog.models.find((m) => m.id === s.result.modelId);
  const artifact = model.artifacts.find((a) => artifactKey(model, a) === s.recipe);
  const engine = ENGINES.find((e) => e.id === s.engineId);
  const r = s.result;
  return {
    id: `${s.hwId}x${s.count}.${s.recipe}.${s.engineId}.${s.ram ?? 0}`,
    hwId: s.hwId,
    hwShort: base.short,
    hwLabel: base.label,
    drawing: base.drawing,
    memory: base.memory,
    countUnit: base.scaleOut?.unit ?? 'machine',
    count: s.count,
    gpus: r.gpus,
    machines: r.machines,
    ram: s.ram,
    recipe: s.recipe,
    q: artifact.q,
    bits: artifact.bits,
    sharedBits: shared,
    versionVs: versionVsOf(artifact.bits, shared),
    gb: artifact.gb,
    format: formatOf(artifact),
    ...releaseOf(model, artifact),
    variant: variantOf(model, artifact),
    engineId: s.engineId,
    engineName: engine.name,
    perStreamTps: r.perStreamTps,
    aggregateTps: r.aggregateTps,
    maxConcurrency: r.maxConcurrency,
    usableConcurrency: r.usableConcurrency,
    limitedBy: r.limitedBy,
    bound: r.bound,
    usedGb: r.memory.usedGb,
    capacityGb: r.memory.capacityGb,
    weightsGb: r.memory.weightsGb,
    kvPerSessionGb: r.memory.kvPerSessionGb,
    offloadedGb: r.memory.offloadedGb,
    powerW: r.powerW,
    electricityUsdPerHour:
      r.powerW != null && energy?.usdPerKwh != null
        ? (r.powerW / 1000) * energy.usdPerKwh
        : r.electricityUsdPerHour,
    electricityBasis: r.powerW != null ? (energy?.short ?? r.electricityBasis ?? null) : null,
    usdPerMillionTokens:
      r.powerW != null && energy?.usdPerKwh != null && r.aggregateTps
        ? ((r.powerW / 1000) * energy.usdPerKwh) / ((r.aggregateTps * 3600) / 1e6)
        : r.usdPerMillionTokens,
    hardwareUsd: r.hardwareUsd,
    hardwareUsdSource: r.hardwareUsdSource,
    hardwareUsdStatus: r.hardwareUsdStatus,
    hardwareUsdNote: r.hardwareUsdNote,
    // A dated price (a discontinued card's launch price) is shown as not current, never ranked.
    priceCurrent: r.hardwareUsd != null ? isPriceCurrent(base.price) : null,
    priceDate: base.price?.date ?? null,
    assumptions: r.assumptions,
  };
}

function modelStatus(model, hw, opts) {
  if (!hw) return null;
  const fit = modelFit(model, hw, opts, usable(hw));
  // Next to the other models on the machine: the best any fitting version manages beside them.
  if (opts.othersGb > 0 && FITS.has(fit)) {
    const beside = placements(model, hw, opts)
      .filter((p) => FITS.has(p.fit) && usable(hw)(p))
      .map((p) => fitNextTo(p, opts.othersGb, hw));
    return (
      beside.find((f) => f === 'gpu' || f === 'unified') ??
      (beside.includes('offload') ? 'offload' : 'beside_none')
    );
  }
  if (fit !== 'none' || !hw.ramConfigurable || hw.ramGb != null) return fit;
  const maxRam = Math.max(...catalog.ram.map((r) => r.gb));
  const big = { ...hw, ramGb: maxRam };
  return modelFit(model, big, opts, usable(big)) !== 'none' ? 'depends_ram' : 'none';
}

/**
 * What the fit reply says (consequence.fit.<key>): where the model fits, next to the other models
 * on the machine when there are any ('beside_…'), and whether the largest version that runs (the
 * best quality) spills into system RAM while a smaller one stays in GPU memory ('…_best_spills',
 * with that version and the GB it puts in RAM). QA 3, 23: "It fits on your GPU" was said for
 * the model alone, while the best version spilled or the other model left too little room.
 */
function fitSaidOf(model, hw, opts, fit) {
  if (!FITS.has(fit)) return { key: fit };
  const others = opts.othersGb > 0 ? opts.othersGb : 0;
  const runs = placements(model, hw, opts)
    .filter((p) => FITS.has(p.fit) && usable(hw)(p))
    .map((p) => {
      const where = others ? fitNextTo(p, others, hw) : p.fit;
      const ramGb = where === 'offload' ? (others ? p.totalGb - (p.poolGb - others) : p.ramGb) : 0;
      return { p, where, ramGb };
    });
  const prefix = others ? 'beside_' : '';
  const inMemory = runs.find((r) => r.where === 'gpu' || r.where === 'unified');
  const top = runs.find((r) => FITS.has(r.where));
  if (!top) return { key: others ? 'beside_none' : 'none' };
  if (inMemory && top.where === 'offload')
    return {
      key: `${prefix}${inMemory.where}_best_spills`,
      q: top.p.artifact.q,
      spillGb: top.ramGb,
    };
  return { key: `${prefix}${inMemory?.where ?? top.where}` };
}

/**
 * A model's size (D-11), the one rule every size class, "smaller model" and size sort uses: its
 * parameters less any lookup-only embedding table its card names (catalog `lookupParamsB`: Qwen4
 * 35B-A3B's 20B n-gram table, Gemma E2B/E4B's per-layer embeddings), read a few rows per token.
 */
export const sizeParamsOf = (m) =>
  m?.paramsB == null ? null : Math.round((m.paramsB - (m.lookupParamsB ?? 0)) * 10) / 10;

const withNames = (m) => ({
  ...m,
  name: `${m.l1} ${m.l2}`,
  sizeParamsB: sizeParamsOf(m),
  smallestGb: Math.min(...m.artifacts.map((a) => a.gb)),
  // The model card's own words, without the "From its model card:" lead-in, for a spoken reason.
  card: m.goodForNote?.replace(/^From its model card:\s*/, '') ?? null,
  // Parameters each token uses, where fewer than the total: 'moe' (experts; the decode figure)
  // or 'effective' (a dense model whose total counts lookup-only embeddings, Gemma E2B/E4B).
  activeKind:
    m.activeParamsB != null && m.activeParamsB < m.paramsB
      ? 'experts' in m
        ? 'moe'
        : 'effective'
      : null,
});
/** Each model's name as screens show it and as the voice says it (catalog `spoken`; template.js). */
export const SPOKEN_NAMES = catalog.models.map((m) => [withNames(m).name, m.spoken]);

/**
 * Several GPUs in one machine: the split and link steps' answers as capacityOf/machineOf take
 * them (null: the engine's default split, the host's first slot layout that seats them all).
 */
export const gpuChoiceOf = (values) => ({
  split: values.split ?? null,
  link: values.link ?? null,
});

/**
 * The machine as decided: RAM size, `count` (GPUs in it, or identical machines, per the catalog's
 * `scaleOut.unit`) and the engine, which sets how several GPUs share the work.
 */
function hardwareFor(values) {
  const base = catalog.hardware.find((h) => h.id === values.hw);
  if (!base) return null;
  const hw = machineOf(base, {
    ram: values.ram,
    count: values.count ?? 1,
    engine: ENGINES.find((e) => e.id === values.engine) ?? null,
    // Several GPUs: how the engine splits the model and the path between them (the split and
    // link steps).
    ...gpuChoiceOf(values),
  });
  hw.capacityGb = capacityGb(hw);
  hw.totalGb = totalMemoryGb(hw);
  hw.countUnit = base.scaleOut?.unit ?? 'machine';
  hw.countMax = maxCountOf(base);
  return hw;
}

/** Setups the solutions list shows (solve()'s default limit). */
const SOLUTIONS_SHOWN = 50;

/**
 * The bit width a setups list compares every machine at (D-1): one quality for all its rows, so a
 * machine never ranks ahead for running a smaller, weaker file. `rows` are { hwId, bits }. Among
 * the widths of `minDefaultBits` to `defaultMaxBits` (else any of `minDefaultBits` or more, else
 * any), the one the most machines run; a tie goes to the higher quality. null for no rows.
 */
export function sharedBitsOf(rows) {
  const machines = new Map();
  for (const { hwId, bits } of rows) {
    if (bits == null) continue;
    if (!machines.has(bits)) machines.set(bits, new Set());
    machines.get(bits).add(hwId);
  }
  const levels = [...machines].map(([bits, hw]) => ({ bits, n: hw.size }));
  const atLeast = levels.filter((l) => l.bits >= A.minDefaultBits);
  const capped = atLeast.filter((l) => l.bits <= A.defaultMaxBits);
  const pool = capped.length ? capped : atLeast.length ? atLeast : levels;
  return pool.sort((a, b) => b.n - a.n || b.bits - a.bits)[0]?.bits ?? null;
}

/**
 * How a row's version stands against the list's shared one (sharedBitsOf), as the row says it:
 * null at the shared width, else 'higher', 'lower', or 'weaker' below `minDefaultBits`.
 */
const versionVsOf = (bits, shared) =>
  shared == null || bits === shared
    ? null
    : bits > shared
      ? 'higher'
      : bits < A.minDefaultBits
        ? 'weaker'
        : 'lower';

/**
 * solve() per (model, context, concurrency, reserve, all): slot options are read many times per
 * turn. A search can be part done: whether any setup serves the load stops at the first that does
 * (solveNoneFor), and the rest runs in idle time (solveAhead) or when the list is read.
 */
const solved = new Map();
function solving(modelId, contextTokens, concurrency, reserve, all) {
  const key = `${modelId}|${contextTokens}|${concurrency}|${reserve}|${all}`;
  let s = solved.get(key);
  if (!s) {
    if (solved.size > 32) solved.clear();
    const params = { modelId, contextTokens, concurrency, reserve };
    s = {
      steps: solveSteps(all ? { ...params, limit: Infinity } : params),
      list: null,
      any: false,
    };
    solved.set(key, s);
  }
  return s;
}
/** One step of a search; false once it has its answer. */
function stepSolve(s) {
  if (s.list) return false;
  const step = s.steps.next();
  if (step.done) s.list = step.value;
  else if (step.value > 0) s.any = true;
  return !s.list;
}
function solutionsFor(modelId, contextTokens, concurrency, reserve, all = false) {
  const s = solving(modelId, contextTokens, concurrency, reserve, all);
  while (stepSolve(s));
  return s.list;
}
/** solve()'s empty answer (reasonCode, closest) when no setup serves the load, else null. */
function solveNoneFor(modelId, contextTokens, concurrency, reserve) {
  const s = solving(modelId, contextTokens, concurrency, reserve, false);
  while (!s.any && stepSolve(s));
  return s.list && !s.list.length ? s.list : null;
}

/**
 * The setups list a context will show (COLLECTIONS.solutions), searched ahead a step at a time:
 * a function that does one step and says whether more remain, or null when there is nothing to
 * search. The app runs it in idle time, so the list is ready when its question comes.
 */
export function solveAhead(c) {
  if (!c.model || c.concurrency == null || c.values.hw) return null;
  const s = solving(
    c.model.id,
    c.opts.contextTokens,
    c.concurrency,
    c.opts.reserve,
    serverRoleOf(c.values),
  );
  return s.list ? null : () => stepSolve(s);
}

/**
 * The 8-bit KV cache worth suggesting for a chosen build on its engine's default cache
 * (capacity.js kvSuggestion), with the figures its words use; memoised per build input, since the
 * context is derived many times per turn. null when the engine documents no KV-cache options or
 * nothing changes materially.
 */
const tips = new Map();
function kvTipOf(model, values, opts, chosen, engine, concurrency) {
  if (!engine?.kvCache || !chosen) return null;
  const input = {
    modelId: model.id,
    recipe: chosen.key,
    hwId: values.hw,
    ram: values.ram != null ? Number(values.ram) : null,
    count: Number(values.count ?? 1),
    ...gpuChoiceOf(values),
    engineId: engine.id,
    contextTokens: opts.contextTokens,
    concurrency: concurrency ?? 1,
    reserve: opts.reserve,
  };
  const key = JSON.stringify(input);
  if (!tips.has(key)) {
    const s = capacityOf(input).kvSuggestion;
    tips.set(
      key,
      s && {
        ...s,
        engineName: engine.name,
        ctxK: Math.round(opts.contextTokens / 1024),
        was: s.fullTps[0],
        full: s.fullTps[1],
        hasQuality: Boolean(s.quality),
      },
    );
  }
  return tips.get(key);
}

/**
 * Time to first token for one prompt of the stated size on an idle machine: the usage profile's
 * prompt (chat when none is stated), from prefillSeconds (an estimate, null where the vendor
 * states no tensor rate), beside a public measurement of this build where it carries one.
 */
function ttftOf(model, p, hw, values, chosen) {
  const profile = PROFILES.get(values.profile ?? GROUP?.defaults?.profile ?? 'chat') ?? null;
  const promptTokens = profile?.promptTokens ?? 0;
  const est = FITS.has(p.fit) ? prefillSeconds(model, p, hw, { promptTokens }) : null;
  const m = chosen?.measured;
  const measuredSeconds = m?.ttftSeconds ?? null;
  if (est?.seconds == null && measuredSeconds == null) return null;
  // What the reply says (phrasebook ttft.say.*): a measurement where one exists, else the
  // estimate; under a second in milliseconds.
  const measured = measuredSeconds != null && m?.ttftPromptTokens != null;
  const said = measured ? measuredSeconds : est?.seconds;
  if (said == null) return null;
  const ms = Math.round(said * 1000);
  return {
    seconds: est?.seconds ?? null,
    promptTokens,
    profile: profile?.id ?? null,
    assumptions: est?.assumptions ?? [],
    measuredSeconds,
    measuredPromptTokens: m?.ttftPromptTokens ?? null,
    // The unit follows the rounded figure: never "0 milliseconds" or "1,000 milliseconds".
    key: `${measured ? 'measured' : 'est'}_${ms < 1 ? 'under_ms' : ms < 1000 ? 'ms' : 's'}`,
    shown: ms < 1000 ? ms : Math.round(said * 10) / 10,
  };
}

/**
 * The ways on from a model that does not fit, each a step or route this app builds (the way-out
 * step): the fewest units of this machine whose memory holds a version of it, the least of the
 * catalog's RAM sizes that holds one (partly in RAM: slow), the providers serving it as an API,
 * the rented GPUs sized for it. A way with none is null (0 for the counts): no exit leads nowhere.
 */
function exitsOf(values, model, opts) {
  const fitsOn = (v) => {
    const hw = hardwareFor(v);
    if (!hw) return false;
    const o = {
      ...opts,
      contextTokens: v.ctx != null ? Number(v.ctx) : defaultContextOf(hw),
      sessions: Math.ceil(Number(v.concurrency ?? 1) / (hw.machines ?? 1)),
    };
    return FITS.has(modelFit(model, hw, o, usable(hw)));
  };
  const hw = hardwareFor(values);
  let units = null;
  for (let n = Number(values.count ?? 1) + 1; units == null && n <= (hw?.countMax ?? 1); n++)
    if (fitsOn({ ...values, count: n })) units = n;
  const ram = hw?.ramConfigurable
    ? (catalog.ram
        .map((r) => r.gb)
        .filter((gb) => gb > Number(values.ram ?? 0))
        .find((gb) => fitsOn({ ...values, ram: gb })) ?? null)
    : null;
  return {
    units,
    ram,
    hosted: OFFERS.endpointsFor({ openModelId: model.id }).length,
    rented: rentalCandidates(values, marketOf(values)).length,
  };
}

/**
 * D-9: when the version this machine suggests for the model keeps fewer than 4 bits, a smaller
 * model (fewer parameters) with a version of 4 bits or more that stays out of system RAM here:
 * the same family first, then the newest. null when the suggestion keeps 4 bits or more.
 */
function smallerAt4Of(model, hw, opts, ok) {
  const key = `at4:${model.id}:${hw.id}:${hw.ramGb}:${hw.count ?? ''}:${opts.contextTokens}:${opts.sessions}:${opts.othersGb}:${opts.kv?.bits ?? ''}`;
  return cached(key, () => {
    const pick = recipeTags(model, hw, opts, ok).pick;
    if (!pick || pick.bits >= LOW_BITS) return null;
    const other = catalog.models
      .filter((m) => m !== model && m.paramsB != null && sizeParamsOf(m) < sizeParamsOf(model))
      .sort(
        (a, b) =>
          Number(b.family === model.family) - Number(a.family === model.family) ||
          String(b.created).localeCompare(String(a.created)),
      )
      .find((m) =>
        placements(m, hw, opts).some(
          (p) => p.artifact.bits >= LOW_BITS && FITS_IN_MEMORY.has(p.fit) && ok(p),
        ),
      );
    return other
      ? { id: other.id, name: withNames(other).name, action: `set:model:${other.id}` }
      : null;
  });
}

/**
 * D-3: the same model's version with the fewest bits at or above 4 that fits this machine, runs
 * with the chosen engine (any engine before one is chosen) and serves the stated use: its key,
 * bits, format, size, speed at a conversation's start and what spills to system RAM, and the
 * action that picks it. [entry] (the plan's one-tap switch), or null when none does.
 */
function atFourOf(model, hw, opts, engine, values) {
  const forUse = usableFor(hw, values.usage, serverRoleOf(values));
  const fitting = placements(model, hw, opts).filter(
    (p) =>
      p.artifact.bits >= LOW_BITS &&
      FITS.has(p.fit) &&
      forUse(p) &&
      (!engine || enginesFor(hw, p.artifact, p).some((e) => e.id === engine.id)),
  );
  if (!fitting.length) return [];
  const bits = Math.min(...fitting.map((p) => p.artifact.bits));
  const p = fitting.filter((q) => q.artifact.bits === bits).at(-1);
  const key = artifactKey(model, p.artifact);
  return [
    {
      key,
      bits,
      format: formatOf(p.artifact),
      gb: p.artifact.gb,
      tps: startTpsOf(model, p, hw, opts),
      ramGb: p.ramGb,
      offloaded: p.ramGb > 0,
      action: `set:recipe:${key}`,
    },
  ];
}

/** One member's context (one model on the machine), from its projected values. */
function deriveOne(values, detail, othersGb = 0) {
  const hw = hardwareFor(values);
  const entry = catalog.models.find((m) => m.id === values.model);
  const model = entry ? withNames(entry) : null;
  const concurrency = values.concurrency != null ? Number(values.concurrency) : null;
  const engine = ENGINES.find((e) => e.id === values.engine) ?? null;
  const opts = {
    reserve: Boolean(values.reserve),
    contextTokens: values.ctx != null ? Number(values.ctx) : defaultContextOf(hw),
    // Memory the other models on this machine hold (their weights, overhead and cache): the
    // pickers of this model see only what is left.
    othersGb,
    // Sessions each machine holds: the stated concurrency spread over identical machines.
    sessions: Math.ceil((concurrency ?? 1) / (hw?.machines ?? 1)),
    // KV-cache precision: the engine's option the speaker chose, else its 16-bit default.
    kv: engine ? kvOptionOf(engine, values.kv ?? null) : null,
  };
  // The count the count step suggests (QA 47): the fewest GPUs or machines serving the stated
  // sessions at a usable speed each (capacity.js suggestedCountOf).
  if (hw && model && hw.countMax > 1)
    hw.suggestedCount = countSuggestionOf({
      modelId: model.id,
      recipe: values.recipe ?? null,
      hwId: hw.id,
      ram: values.ram != null ? Number(values.ram) : null,
      engineId: values.engine ?? null,
      contextTokens: opts.contextTokens,
      concurrency: concurrency ?? 1,
      kvCache: values.kv ?? null,
      ...gpuChoiceOf(values),
    });
  const ready = Boolean(model && hw && (!hw.ramConfigurable || hw.ramGb != null));
  const fit = ready ? modelFit(model, hw, opts, usable(hw)) : null;
  const fitSaid = ready ? fitSaidOf(model, hw, opts, fit) : null;
  // The uses a version that fits here serves (the usage step, asked before the version): a chat
  // window, an API.
  const useReach =
    ready && fit !== 'none' ? useReachOf(model, hw, opts, serverRoleOf(values)) : null;
  const artifact = model?.artifacts.find((a) => artifactKey(model, a) === String(values.recipe));
  const placement = ready && artifact ? placeArtifact(model, artifact, hw, opts) : null;
  // The build's figures for the sessions asked (figuresOf): every screen reads these. When the
  // build cannot serve them (an engine that runs one session at a time asked for four, a cache
  // that does not fit), every surface says so with its reason, and the speed of one conversation
  // alone is only said as that.
  const figures =
    placement && engine
      ? figuresOf(
          capacityInputOf(values, {
            contextTokens: opts.contextTokens,
            concurrency: concurrency ?? 1,
          }),
        )
      : null;
  const capacityFailure = cannotRun(figures)
    ? {
        code: figures.reasonCode,
        reason: figures.reason,
        aloneTps: figures.aloneTps,
        aloneTpsFull: figures.aloneSpeed?.full ?? null,
      }
    : null;
  // The conversation's start (startPlacement) beside the sized figures, which every asked session
  // shares: `chosen.start` is what "at the start of a conversation" quotes. None for a build that
  // cannot serve the sessions asked.
  const start =
    placement && !capacityFailure ? startPlacement(model, artifact, hw, opts, placement) : null;
  const chosen = placement
    ? {
        ...placed(model, placement, hw, othersGb),
        start: start
          ? { tps: start.tps, tpsFull: start.tpsFull ?? null, dropKey: dropKeyOf(start) }
          : null,
      }
    : null;
  // Several GPUs and no engine yet: the speed depends on the engine and its split (vLLM's tensor
  // split, llama.cpp's layer split), so the reply gives the range its engine rows show, not one
  // engine's figure before another is suggested (QA 61).
  const engineSpread =
    chosen && !engine && hw.gpus > 1 ? engineSpreadOf({ values, model, chosen, opts }) : null;
  // System RAM not chosen yet but the version stays in GPU memory: its first-token time does not
  // depend on the RAM (QA 66: the same card gave a figure for one model, unknown for another).
  const gpuOnly = !placement && hw && artifact ? placeArtifact(model, artifact, hw, opts) : null;
  const ttftPlacement =
    placement ??
    (gpuOnly && FITS_IN_MEMORY.has(gpuOnly.fit) && !(gpuOnly.ramGb > 0) ? gpuOnly : null);
  // One conversation at its start: the headline and every "at the start" figure, whatever number
  // of sessions the build is sized for (`chosen` speeds are per stream with all of them active).
  const solveNone =
    model && concurrency != null && !values.hw
      ? solveNoneFor(model.id, opts.contextTokens, concurrency, opts.reserve)
      : null;
  return {
    values,
    engineSpread,
    detail,
    hw,
    // What the machine as chosen costs, as its hardware row says it (machinePrice).
    hwPrice: hw ? machinePrice(hw) : null,
    model,
    family: catalog.families.find((f) => f.id === (values.family ?? entry?.family)) ?? null,
    need: catalog.needs?.find((n) => n.id === values.needs) ?? null,
    device: catalog.devices?.find((d) => d.id === values.device) ?? null,
    opts,
    concurrency,
    count: Number(values.count ?? 1),
    ready,
    // The catalog holds only a lower bound of this model's cache: no version's fit is confirmed.
    kvIncomplete: Boolean(model && kvIsLowerBound(model)),
    fit,
    fitSaid,
    useReach,
    chosen,
    capacityFailure,
    // The build's figures (figuresOf), which every screen reads, and its memory verdict as the
    // dial says it (verdict.js): the summary names the same.
    figures,
    fitVerdict: figures ? fitVerdict(figures) : null,
    startTps: start?.tps ?? null,
    startTpsFull: start?.tpsFull ?? null,
    engine,
    kvTip: ready && model ? kvTipOf(model, values, opts, chosen, engine, concurrency) : null,
    waysOut:
      ready && fit === 'none'
        ? {
            ...waysOut(model, hw, opts, catalog.models, (m, p) => usable(hw)(p)),
            ...exitsOf(values, model, opts),
          }
        : null,
    // The best this machine gives the model is below 4 bits: a smaller model that fits at 4 (D-9).
    smallerAt4: ready && fit !== 'none' ? smallerAt4Of(model, hw, opts, usable(hw)) : null,
    // The plan keeps fewer than 4 bits: the 4-bit (or next above) version of the same model that
    // fits here, runs with this engine and serves the use, with its size and speed, for the
    // plan's trade-off line and its one-tap switch (D-3). One entry, or none.
    atFour: chosen && chosen.bits < LOW_BITS ? atFourOf(model, hw, opts, engine, values) : [],
    contextLabel: contextsOf(model, hw).find((x) => x.tokens === opts.contextTokens)?.label,
    // "Compare with …" chips: a server is compared with other servers, a personal machine with
    // other personal machines.
    otherHardware: catalog.hardware.filter(
      (h) => h.id !== values.hw && isServerClass(hw) === isServerClass(h),
    ),
    hwReady: Boolean(hw && (!hw.ramConfigurable || hw.ramGb != null)),
    solveNone: solveNone ? solveNone.reasonCode : null,
    solveClosest: solveNone ? solveNone.closest : null,
    ttft: ttftPlacement ? ttftOf(model, ttftPlacement, hw, values, chosen) : null,
    gpuOptions: gpuOptionsOf(values, hw, model, chosen, engine, opts, concurrency),
    assumptions: A,
  };
}

/**
 * Several GPUs in one machine (QA wow12), for the split and link steps: the splits this engine's
 * docs offer (catalog `multiGpu.splits`) and the paths between the GPUs (NVLink where the card
 * has it, else each of the host's PCIe slot layouts that seats them all; estimator
 * multiGpuOptions), each with this build's speed for one conversation at its start on it (est.,
 * as the gauge). null for one GPU, or before a version and an engine are chosen.
 */
const gpuRuns = new Map();
function gpuOptionsOf(values, hw, model, chosen, engine, opts, concurrency) {
  if (!hw || !(hw.gpus > 1) || !model || !chosen || !engine) return null;
  const count = Number(values.count ?? 1);
  const o = multiGpuOptions(hw.id, count, engine.id);
  if (!o) return null;
  const input = {
    modelId: model.id,
    recipe: chosen.key,
    hwId: hw.id,
    ram: values.ram != null ? Number(values.ram) : null,
    count,
    engineId: engine.id,
    contextTokens: opts.contextTokens,
    concurrency: concurrency ?? 1,
    reserve: opts.reserve,
    kvCache: values.kv ?? null,
    suggest: false,
    ...gpuChoiceOf(values),
  };
  const run = (choice) => {
    const key = JSON.stringify({ ...input, ...choice });
    if (!gpuRuns.has(key)) {
      if (gpuRuns.size > 64) gpuRuns.clear();
      const r = capacityOf({ ...input, ...choice });
      gpuRuns.set(key, {
        tps: r.fits ? r.perStreamTps : null,
        fits: r.fits,
        reason: r.fits ? null : (r.reason ?? null),
        // Why it does not fit, as a code: memory (too big) or unknown (QA 61).
        code: r.fits ? null : (r.reasonCode ?? null),
        confidence: r.fits ? (r.confidence ?? null) : null,
      });
    }
    return gpuRuns.get(key);
  };
  const fastest = (list) => {
    const known = list.map((x) => x.tps).filter((t) => t != null);
    const top = Math.max(...known, -1);
    // A difference under 2 % is noise in an estimate: no option is "fastest" then. Nor is a
    // low-confidence estimate (a placement no measurement backs, QA 61: llama.cpp's row split over
    // PCIe) "fastest" over a better-backed one.
    const backed = list.some((x) => x.tps != null && x.confidence !== 'low');
    const clear = known.length > 1 && top >= Math.min(...known) * 1.02;
    return list.map((x) => ({
      ...x,
      fastest: clear && x.tps === top && !(backed && x.confidence === 'low'),
    }));
  };
  const splits = fastest(
    o.splits
      .filter((s) => s.supported)
      .map((s) => ({
        ...s,
        engineName: engine.name,
        isDefault: s.id === engine.multiGpu?.split,
        ...run({ split: s.id }),
      }))
      // A split whose memory check fails is not offered (a data-parallel copy that cannot fit one
      // GPU): unless it is the one already chosen, which then says why it fails.
      .filter((s) => s.code !== 'too_big' || s.id === values.split),
  );
  const links = fastest(
    o.links.map((l) =>
      l.available
        ? { ...l, ...run({ link: l.id }) }
        : { ...l, tps: null, fits: null, reason: null, code: null, card: hw.short },
    ),
  );
  return { gpus: hw.gpus, splits, links };
}

/** suggestedCountOf per build input, memoised: the context is derived many times per turn. */
const counts = new Map();
function countSuggestionOf(input) {
  const key = JSON.stringify(input);
  if (!counts.has(key)) {
    if (counts.size > 32) counts.clear();
    const s = suggestedCountOf(input);
    counts.set(key, s && { ...s, sessions: input.concurrency });
  }
  return counts.get(key);
}

/** loadOf() per input: the context is derived many times per turn. */
const loads = new Map();
function loadFor(input) {
  const key = JSON.stringify(input);
  if (!loads.has(key)) {
    if (loads.size > 16) loads.clear();
    loads.set(key, loadOf(input));
  }
  return loads.get(key);
}

/**
 * Memory the other models on the machine hold, as the pickers of member `view` see it: each
 * other model with a version, at one session of its context (weights, overhead and cache, est.).
 */
function othersGbOf(values, view) {
  let gb = 0;
  for (const k of membersOf(values)) {
    if (k === view) continue;
    const v = project(values, k);
    const model = catalog.models.find((m) => m.id === v.model);
    const artifact = model?.artifacts.find((a) => artifactKey(model, a) === String(v.recipe));
    const hw = artifact ? hardwareFor(v) : null;
    if (!hw || (hw.ramConfigurable && hw.ramGb == null)) continue;
    const engine = ENGINES.find((e) => e.id === v.engine) ?? null;
    gb += placeArtifact(model, artifact, hw, {
      reserve: false,
      contextTokens: v.ctx != null ? Number(v.ctx) : defaultContextOf(hw),
      kv: engine ? kvOptionOf(engine, v.kv ?? null) : null,
      speed: false,
    }).totalGb;
  }
  return gb;
}

const PROFILES = new Map((catalog.usageProfiles ?? []).map((p) => [p.id, p]));
// Replies at a server's peak are one chat reply long (catalog usage profile "chat").
const CHAT_OUTPUT_TOKENS = PROFILES.get('chat')?.outputTokens ?? null;

/**
 * The one precedence between the two verdicts: the sessions asked (capacityOf) first, then the
 * busy-time workload (loadFor). A member whose build cannot serve the sessions it is asked for
 * (one session at a time asked for four) makes the whole mix 'no', whatever the percentile
 * workload fits; the failure travels as `requestedFailure` for the gauge, compare and sheet.
 */
function requestedFirst(mix, ready) {
  const failed = ready.find((m) => m.capacityFailure);
  return failed && mix.machine
    ? {
        ...mix,
        fit: 'no',
        reason:
          ready.length > 1
            ? `${failed.name}: ${failed.capacityFailure.reason}`
            : failed.capacityFailure.reason,
        requestedFailure: failed.capacityFailure,
      }
    : mix;
}

/** Why loadOf() refused the mix, for the words: the model, and its context against its profile. */
function mixProblemOf(mix, ready) {
  const p = mix?.problems?.[0];
  if (!p) return null;
  const m = ready[p.index];
  const profile = PROFILES.get(m?.profile?.id);
  return {
    kind: p.code === 'context_too_small' ? 'context' : 'other',
    code: p.code,
    name: m?.name ?? null,
    profile: m?.profile?.label ?? null,
    needTokens: profile ? (profile.promptTokens ?? 0) + profile.outputTokens : null,
    contextTokens: m?.contextTokens ?? null,
  };
}

/**
 * The context lengths offered for a model on a machine: the machine's list (phones: short ones)
 * or the catalog's, and the model's own maximum when it reads less than every one of them
 * (Phi-4: 16K), so the step always has an answer.
 */
function contextsOf(model, hw = null) {
  const list = contextsFor(hw);
  const max = model?.contextMax;
  if (!max || list.some((x) => x.tokens <= max)) return list;
  const thousands = Math.round(max / 1024);
  return [{ tokens: max, label: `${thousands}K (max)`, thousands }, ...list];
}

const FITS_IN_MEMORY = new Set(['gpu', 'unified']);

/**
 * Why the load model cannot estimate a mix ('kv': a model's cache size per session is unknown;
 * 'offload': part of a model would run from system RAM, which the mix model does not cover), and
 * which changes would let it: a shorter context or a smaller version that keeps a model out of
 * system RAM, or one user for a single model (then it is the single-model estimate).
 */
function mixUnknownOf(mix, ready, members, contexts) {
  if (mix?.fit !== 'unknown') return { cause: null, help: [] };
  // An unsized recurrent state is a lower bound on the cache: the same unknown as no cache size.
  if (ready.some((m) => !m.model.kv || kvIsLowerBound(m.model))) return { cause: 'kv', help: [] };
  const help = new Set();
  const shortest = Math.min(...catalog.contexts.map((x) => x.tokens));
  for (const m of ready.filter((x) => x.chosen.offloaded)) {
    const c = contexts.get(m.index);
    const artifact = m.model.artifacts.find((a) => artifactKey(m.model, a) === m.chosen.key);
    if (
      c.opts.contextTokens > shortest &&
      FITS_IN_MEMORY.has(
        placeArtifact(m.model, artifact, c.hw, { ...c.opts, contextTokens: shortest }).fit,
      )
    )
      help.add('shorter');
    const smaller = (opts) =>
      placements(m.model, c.hw, opts).some(
        (p) => p.artifact !== artifact && FITS_IN_MEMORY.has(p.fit) && usable(c.hw)(p),
      );
    if (smaller(c.opts)) help.add('smaller');
    else if (
      !help.has('shorter') &&
      c.opts.contextTokens > shortest &&
      smaller({ ...c.opts, contextTokens: shortest })
    )
      help.add('smaller_shorter');
  }
  if (members.length === 1 && members[0].users > 1) help.add('one_user');
  return { cause: 'offload', help: [...help] };
}

// The limit that matters most when several apply: a model that cannot stay loaded, then memory,
// then the shared bandwidth, then compute.
const BINDING_ORDER = ['swap', 'memory', 'bandwidth', 'compute'];

/**
 * Everything templates and conditions can refer to, derived from the decided values.
 * `focus` is the member (deployment) the conversation is about: its own answers become the plain
 * fields (`model`, `chosen`, `engine`, …), as with a single model. `members` lists every model on
 * the machine; `deployments` and `mix` (the load model, load.js) only exist once a mix does: more
 * than one model, or users stated for one. `talk` is what the engine knows about the conversation
 * (`newcomer`, `stalled`), passed through for conditions. `wordTops(tops, ctx)` words the route
 * tops (`routeTops`) once they are made.
 */
export function deriveContext(
  values,
  detail = 2,
  focus = 0,
  view = focus,
  talk = {},
  wordTops = null,
) {
  const own = deriveOne(project(ownLegSized(values), view), detail, othersGbOf(values, view));
  // The build is sized by its leg's share (above), but the answers stay the visitor's own: every
  // step, crumb and reply quotes the number said, with the leg's share beside it (`sizedFor`).
  own.values = project(values, view);
  // A machine a bare name stood for ("a MacBook") is an example, not something the person stated.
  own.hwAssumed =
    talk.assumed?.hw != null && String(talk.assumed.hw) === String(project(values, view).hw);
  // The version and engine simple mode suggested, not chosen (engine.js suggestedOf, D-7): the
  // machine list rates every other machine with its own suggestion, as picking it would.
  own.suggestedSteps = {
    recipe: talk.suggested?.recipe != null,
    engine: talk.suggested?.engine != null,
  };
  // In a hybrid the own build serves only its leg's share: keep the share beside the total it is
  // part of, so every label can tell "5 of 16" from "16".
  const ownLeg =
    values.route === 'hybrid'
      ? legsOf(values.legs).find(
          (l) => (l.route === 'own_server' || l.route === 'own_device') && l.share > 0,
        )
      : null;
  own.sizedFor =
    ownLeg && values.concurrency != null && values.concurrency !== ''
      ? {
          share: ownLeg.share,
          sessions: legValues(values, ownLeg).concurrency,
          total: Number(values.concurrency),
        }
      : null;
  const sessions = (n) => `${n} ${Number(n) === 1 ? 'session' : 'sessions'}`;
  own.sessionsWords =
    own.concurrency == null
      ? null
      : own.sizedFor
        ? `${sessions(own.sizedFor.sessions)} (your ${own.sizedFor.share}% share of ${own.sizedFor.total})`
        : sessions(own.concurrency);
  let ctx = null;
  let topsEarly = null; // route tops made before the context was (a candidate's economics)
  const { topsOf, ...routeContext } = routesOf(
    values,
    own,
    (v) => deriveOne(project(v, view), detail, othersGbOf(values, view)),
    talk,
    (tops) => {
      if (ctx) wordTops?.(tops, ctx);
      else topsEarly = tops;
    },
  );
  const defaults = GROUP?.defaults ?? {};
  const ks = [...new Set([...membersOf(values), focus])].sort((a, b) => a - b);
  const contexts = new Map(); // member index → its own derived context
  const members = ks.map((k) => {
    const v = project(values, k);
    // Every member asks for the sessions of the own leg's share, not the total (ownLegSized).
    const c = k === view ? own : deriveOne(project(ownLegSized(values), k), detail);
    contexts.set(k, c);
    const profile = PROFILES.get(v.profile ?? defaults.profile) ?? null;
    return {
      key: memberKey(k),
      index: k,
      ordinal: k + 1,
      focused: k === focus,
      model: c.model,
      name: c.model ? `${c.model.l1} ${c.model.l2}` : null,
      chosen: c.chosen,
      engine: c.engine,
      contextTokens: c.opts.contextTokens,
      kv: v.kv ?? null,
      users: Number(v.users ?? defaults.users ?? 1),
      usersStated: v.users != null,
      profile: profile ? { id: profile.id, label: profile.label } : null,
      profileStated: v.profile != null,
      ready: Boolean(c.chosen && c.engine),
      result: null,
      resident: null,
      // The headline: one conversation at its start (the single-model estimate, as the gauge).
      startTps: c.startTps,
      startTpsFull: c.startTpsFull,
      // Per user at busy times (the load model's percentile), once there is a mix.
      tps: null,
      status: c.chosen && c.engine ? 'invalid' : 'pending',
      // The build cannot serve the sessions it is asked for (capacityOf): the reason, and what one
      // conversation alone would run at, said only as that.
      capacityFailure: c.capacityFailure,
      capacityReason: c.capacityFailure?.reason ?? null,
      aloneTps: c.capacityFailure?.aloneTps ?? null,
      // What would stop more users first, and at how many (load.js maxUsers), est.
      growthLimit: null,
      maxUsers: null,
    };
  });
  // A mix: several models, or one model for more than one user (one user is the single estimate).
  const active = members.length > 1 || members.some((m) => m.usersStated && m.users > 1);
  const ready = members.filter((m) => m.ready);
  let mix = null;
  if (active && own.hwReady && ready.length) {
    mix = loadFor({
      hwId: values.hw,
      ram: values.ram != null ? Number(values.ram) : null,
      count: Number(values.count ?? 1),
      ...gpuChoiceOf(values),
      energy: energyOf(values),
      reserve: Boolean(values.reserve),
      deployments: ready.map((m) => ({
        modelId: m.model.id,
        recipe: m.chosen.key,
        engineId: m.engine.id,
        contextTokens: m.contextTokens,
        kvCache: m.kv,
        users: m.users,
        profile: m.profile?.id ?? defaults.profile,
      })),
    });
    mix = requestedFirst(mix, ready);
    ready.forEach((m, i) => {
      const r = mix.deployments[i] ?? null;
      m.result = r;
      m.resident = r ? r.loaded : null;
      // The limit this member hits: why it cannot serve its asked sessions, else the load model's.
      m.binding = m.capacityFailure?.code ?? r?.binding ?? null;
      // No speed for a mix that does not fit or cannot be estimated: it would not run that way.
      const runsAsIs = mix.fit === 'yes' || mix.fit === 'swap';
      m.tps = runsAsIs ? (r?.perStreamTps?.pq ?? null) : null;
      m.status = !r
        ? 'invalid'
        : !r.loaded
          ? 'swapped'
          : mix.fit === 'no'
            ? 'nofit'
            : m.tps == null
              ? 'unknown'
              : 'known';
      m.growthLimit = runsAsIs ? (r?.maxUsersLimitedBy ?? null) : null;
      m.maxUsers = runsAsIs ? (r?.maxUsers ?? null) : null;
    });
  } else if (!active)
    // One model for one user is the single-model estimate: its speed at a conversation's start.
    for (const m of ready)
      m.status = m.capacityFailure
        ? m.aloneTps != null
          ? 'nocap_alone'
          : 'nocap'
        : m.startTps != null
          ? 'single'
          : 'unknown';
  const results = ready.map((m) => m.result).filter(Boolean);
  const unknown = mixUnknownOf(mix, ready, members, contexts);
  // Memory of the whole machine, in three parts: weights (with each engine's own overhead), cache
  // reserved up front, and cache that grows with busy sessions (at the percentile). A model that
  // two deployments share is counted once.
  const counted = results.filter((r) => r.loaded && !r.sharesModelWith.some((j) => j < r.index));
  const sum = (f) => counted.reduce((a, r) => a + (f(r) ?? 0), 0);
  const memory = mix?.machine
    ? {
        weightsGb: sum((r) => r.memory.weightsGb),
        overheadGb: sum((r) => r.memory.overheadGb),
        reservedGb: sum((r) => r.memory.kvReservedGb),
        busyGb: Math.max(0, mix.machine.memoryGb.pq - mix.machine.memoryGb.fixed),
        usedGb: mix.machine.memoryGb.pq,
        poolGb: mix.machine.poolGb,
      }
    : null;
  // The limit that binds now: memory when the mix does not fit, else what slows a model's busy
  // streams below the usable speed (load.js `binding`). What would stop more users is separate
  // (each member's `growthLimit`, at `maxUsers`).
  // A failed requested-capacity verdict names its own reason (cannotRun's), not memory.
  const binding =
    mix?.fit === 'no'
      ? (mix.requestedFailure?.code ?? 'memory')
      : (BINDING_ORDER.find((b) => results.some((r) => r.binding === b)) ?? null);
  const focusMember = members.find((m) => m.index === view) ?? null;
  ctx = {
    ...own,
    focus,
    focusDep: memberKey(focus),
    // Every member's answers and the member in view: a sheet of the build made elsewhere (the
    // data sheet's page) is this build, its other models beside it.
    groupValues: values,
    view,
    members,
    canAddMember: members.length < MAX_MEMBERS,
    canRemoveMember: members.length > 1,
    deployments: active ? members : null,
    mixActive: active,
    mix,
    // 'invalid': the load model could not take the mix (an engine that cannot run a version, …).
    mixFit: mix ? (mix.machine ? mix.fit : 'invalid') : null,
    // Why the load model could not take the mix: which model, and for a context too short for
    // its usage profile, how much it needs.
    mixProblem: mixProblemOf(mix, ready),
    // Why a mix cannot be estimated, and what would make it estimable (mixUnknownOf).
    mixUnknown: unknown.cause,
    mixHelp: unknown.help,
    // The member in view has its model, version and engine, so the mix says how it does.
    mixReady: Boolean(mix && own.chosen && own.engine),
    mixMemory: memory,
    // The one memory figure every surface quotes: what the build holds (at busy times for a mix)
    // out of the share of memory the GPU may use, and `share: 'total'` when that is less than
    // the machine's whole memory (unified memory), so both are labelled apart.
    memoryUse: memoryUseOf(mix, own.chosen),
    mixBinding: binding,
    mixGrowth: focusMember?.growthLimit
      ? { limit: focusMember.growthLimit, maxUsers: focusMember.maxUsers }
      : null,
    mixSwapped: members.filter((m) => m.status === 'swapped').map((m) => m.name),
    mixSize: ready.length,
    // Another model on the machine has no model, version or engine yet: the verdict is "so far".
    mixPending: members.length > 1 && ready.length < members.length,
    memberCount: members.length,
    profiles: (catalog.usageProfiles ?? []).map((p) => ({ id: p.id, label: p.label })),
    // About the conversation, not the build (engine.js): a newcomer's wording, turns without progress.
    talk,
    // The one headline speed every surface quotes: one conversation at its start (tok/s per
    // stream, est.), with the other figures labelled beside it: a full window, the per-user
    // speed at busy times when there is a mix, and a public measurement where one matches.
    headline: own.chosen
      ? {
          tps: own.startTps,
          basis: 'start',
          fullTps: own.startTpsFull,
          ctxK: own.chosen.ctxK,
          busyTps: focusMember?.tps ?? null,
          percentile: mix?.percentile ?? null,
          measuredTps: own.chosen.measured?.tps ?? null,
          measured: own.chosen.measured ?? null,
        }
      : null,
    // Phones and tablets, for "Which phone?" (catalog hardware `class: "phone"`).
    phones: PHONES,
    ...routeContext,
  };
  // The best candidate per route, made when first read (routesOf): not enumerable, so the copies
  // made of a context (`{ ...c, item }`) leave it unmade.
  // With several models on the machine, the figures and verdict of the model in view as the load
  // model sees it (mixFiguresOf), as the dial reads them: the plan's speed line says the same.
  const mixed = mixFiguresOf(ctx);
  if (mixed) {
    ctx.figures = mixed;
    ctx.fitVerdict = fitVerdict(mixed);
  }
  Object.defineProperty(ctx, 'routeTops', { get: topsOf, configurable: true });
  if (topsEarly) wordTops?.(topsEarly, ctx);
  return ctx;
}

// ---------- routes: ways to get an AI other than the own machine (AUDIENCES.md §2) ----------
// Shopping records come from offers.js (demo-only, dated, sourced per field). Candidates follow the
// shared shape (ROUTES contract): numbers, ids, sources and the words the records carry (a cost
// basis, a policy summary); sentences are added by domain.js from the phrasebook.
export const ROUTES = [
  'assistant_app',
  'model_api',
  'hosted_weights',
  'rented_gpu',
  'own_device',
  'own_server',
  'buy_or_colo',
  'hybrid',
];
export const HOSTED_ROUTES = ROUTES.slice(0, 4);
// Servers someone operates for others: their own (own_server) or bought for a room or a colocator.
export const SERVER_ROUTES = ['own_server', 'buy_or_colo'];
// What a hybrid leg can be: any single route except another composition or a purchase.
export const LEG_ROUTES = [
  'own_server',
  'own_device',
  'assistant_app',
  'model_api',
  'hosted_weights',
  'rented_gpu',
];
const SHORTLIST_MAX = 3;
// Organisations that buy seats and answer for others' data (not "just me").
const TEAM_ORGS = new Set(['team', 'company', 'public_body', 'school']);
// Requirements that are agreements: a vendor stating one is available is not the buyer having
// signed it (AUDIENCES.md §4: agreement availability vs executed coverage).
const AGREEMENTS = new Set(['baa', 'dpa']);

const numberOr = (v, fallback = null) => (v == null || v === '' ? fallback : Number(v));
const listOf = (v) => (v == null || v === '' ? [] : String(v).split(',').filter(Boolean));
/** A record field may be a plain value or a fact object { value, source, checked, status }. */
const factOf = (f) => (f && typeof f === 'object' && 'value' in f ? f : null);
const valueOf = (f) => (factOf(f) ? f.value : (f ?? null));
// Hard requirements said ("none" settles the step without one), nice-to-haves, the data class.
const requirementsOf = (values) => listOf(values.requirements).filter((r) => r !== 'none');
const niceOf = (values) =>
  listOf(values.niceToHave).filter(
    (r) => r !== 'none' && !OFFERS.impliedRequirements(dataClassOf(values) ?? 'none').includes(r),
  );
const dataClassOf = (values) =>
  values.dataClass && values.dataClass !== 'none' ? values.dataClass : null;
// Team plans (workspace admin, seats) instead of personal ones: an organisation, several seats,
// a requirement or a data class said.
const teamMode = (values) =>
  TEAM_ORGS.has(values.org) ||
  numberOr(values.seats, 1) > 1 ||
  requirementsOf(values).length > 0 ||
  dataClassOf(values) != null;

/**
 * Hybrid legs, stored as one value: `route.dataClass.share` per leg, joined by "+" (share empty
 * while not said): "own_server.restricted.70+model_api.public.30".
 */
export function legsOf(v) {
  if (v == null || v === '') return [];
  return String(v)
    .split('+')
    .map((s, i) => {
      const [route, dataClass, share] = s.split('.');
      return {
        key: `leg${i + 1}`,
        index: i,
        route,
        dataClass,
        share: share === '' || share == null ? null : Number(share),
      };
    });
}

/** A machine for a server's job (catalog `word`), not a personal one: the one classification. */
export const isServerClass = (h) => h?.word === 'server';

/** Whether the build's own machine is a server: the own-server route, or a hybrid whose own leg is one. */
function serverRoleOf(values) {
  if (values.route === 'own_server') return true;
  if (values.route !== 'hybrid') return false;
  const own = legsOf(values.legs).filter(
    (l) => (l.route === 'own_server' || l.route === 'own_device') && l.share !== 0,
  );
  return own.length > 0 && own.every((l) => l.route === 'own_server');
}
export const legsValue = (legs) =>
  legs.map((l) => `${l.route}.${l.dataClass}.${l.share ?? ''}`).join('+');

/** The routes whose steps apply: the route, or for a hybrid the composition and its legs' routes. */
export function activeRoutes(values) {
  const route = values.route;
  if (!route) return [];
  if (route !== 'hybrid') return [route];
  return ['hybrid', ...new Set(legsOf(values.legs).map((l) => l.route))];
}

function marketOf(values) {
  const id = values.market ?? 'US';
  return id === 'US'
    ? { id, currency: 'USD', assumed: values.market == null }
    : { id, currency: null, unknown: true };
}

function scenarioOf(values) {
  return {
    needs: values.needs ?? null,
    seats: numberOr(values.seats),
    messagesPerDay: numberOr(values.messagesPerDay),
    requestsPerDay: numberOr(values.requestsPerDay),
    inputTokens: numberOr(values.inputTokens),
    outputTokens: numberOr(values.outputTokens),
    cachedShare: numberOr(values.cachedShare),
    peakConcurrency: numberOr(values.peakConcurrency),
    hoursPerMonth: numberOr(values.hoursPerMonth),
    // Sessions at once on a server someone runs (own_server, buy_or_colo).
    concurrency: numberOr(values.concurrency),
  };
}

/**
 * A cost as candidates carry it: the record's own words stay in `basis`; `basisCode` says what
 * kind of cost it is (plan, usage, hours, electricity). In a market without prices here the
 * amount is withheld and the market named as unknown.
 */
function priced(cost, market, basisCode) {
  const base = {
    amount: null,
    currency: null,
    basis: null,
    partial: false,
    unknowns: [],
    sources: [],
    ...cost,
    basisCode,
  };
  if (!market.unknown) return base;
  return {
    ...base,
    amount: null,
    currency: null,
    unknowns: [...new Set([...(base.unknowns ?? []), 'market'])],
  };
}

/** Stable, brand-neutral order: already paid for first, then confirmed, known cost, then title. */
const byCost = (a, b) =>
  Number(b.have) - Number(a.have) ||
  Number(a.eligibility === 'not_confirmed') - Number(b.eligibility === 'not_confirmed') ||
  (OFFERS.rankCost(a.monthlyCost) ?? Infinity) - (OFFERS.rankCost(b.monthlyCost) ?? Infinity) ||
  a.title.localeCompare(b.title, 'en');

/** One rate's LiteLLM history entries (offers.priceHistory) as fact extras, or none. */
const wasFor = (history, field) => {
  const h = (history ?? []).filter((x) => x.field === field);
  return h.length ? { history: h } : {};
};

/** A fact row; `f` may be a record's fact object (its value, unit, source and date are taken). */
const fact = (key, label, f, extra = {}) => {
  const o = factOf(f);
  const value = o ? o.value : (f ?? null);
  return {
    key,
    label,
    value,
    unit: o?.unit ?? null,
    source: o?.source ?? null,
    checked: o?.checked ?? null,
    status: o?.status ?? (value == null ? 'unknown' : 'sourced'),
    ...(o?.note ? { note: o.note } : {}),
    ...extra,
  };
};

/** A marketplace offer's host kind (United Compute cloud_type: "Clouds' own data centers vs. marketplace hosts"). */
const HOST_WORD = {
  community: 'marketplace host (community cloud)',
  datacenter: "the cloud's own data center",
};

// Where an app runs: a web app runs on any device with a browser; otherwise the plan must name
// the device's own platform (Apple Intelligence on a Mac, not on "a phone" of unknown make).
const PLATFORM = { mac: /^(mac|macos)\b/i, windows: /^windows\b/i, gaming: /^windows\b/i };
const runsOn = (p, device) =>
  (p.platforms ?? []).some((x) => /^web\b/i.test(x) || Boolean(PLATFORM[device]?.test(x)));

// What an app plan gives beside its price (D8): the model behind it, its usage limits and, for a
// free plan, the product's cheapest paid tier. Every value keeps the plan record's source; a value
// the vendor does not publish is null ("not published"), never a guess.
const NOT_PUBLISHED = /^(no\b|none|not published|not available|n\/a)/i;
const sourcedOf = (f) =>
  f
    ? {
        value:
          f.value == null || f.status === 'unknown' || NOT_PUBLISHED.test(String(f.value))
            ? null
            : String(f.value),
        source: f.source ?? null,
        checked: f.checked ?? null,
        status: f.status ?? null,
      }
    : null;
function planModelOf(p) {
  const f = (p.entitlements ?? []).find((e) => e.key === 'models');
  return (
    sourcedOf(f) ?? {
      value: null,
      source: p.price?.source ?? null,
      checked: p.price?.checked ?? null,
      status: 'unknown',
    }
  );
}
function planLimitsOf(p) {
  const rows = p.limits ?? [];
  const said = rows.find((l) => /^published limits$/i.test(l.label));
  const caps = rows.find((l) => /^numeric caps$/i.test(l.label));
  const anyRow = said ?? caps ?? rows[0];
  return {
    said: sourcedOf(said),
    caps: sourcedOf(caps) ?? {
      value: null,
      source: anyRow?.source ?? p.price?.source ?? null,
      checked: anyRow?.checked ?? p.price?.checked ?? null,
      status: 'unknown',
    },
  };
}
/** The cheapest paid plan of the same product and scope, or null when the data lists none. */
function paidTierOf(p) {
  const paid = cached('paid-tiers', () =>
    OFFERS.plansFor({}).filter((x) => x.price?.value > 0 && !x.salesLed),
  );
  const tier = paid
    .filter((x) => productId(x) === productId(p) && x.scope === p.scope)
    .sort((a, b) => a.price.value - b.price.value)[0];
  if (!tier) return null;
  return {
    id: tier.id,
    title: tier.title,
    amount: tier.price.value,
    currency: tier.price.currency ?? 'USD',
    period: tier.price.period ?? 'month',
    perSeat: Boolean(tier.price.perSeat),
    source: tier.price.source ?? null,
    checked: tier.price.checked ?? null,
    status: tier.price.status ?? null,
  };
}

function planCandidate(p, market) {
  const price = p.price;
  const annual = p.monthlyCost?.terms?.find((t) => t.kind === 'annual');
  const privacy = p.privacy ?? null;
  const training = factOf(privacy?.trainingDefault);
  return {
    key: `plan:${p.id}`,
    route: 'assistant_app',
    kind: 'plan',
    id: p.id,
    title: p.title,
    vendor: p.vendor,
    product: p.product,
    scope: p.scope ?? null,
    platforms: p.platforms ?? [],
    facts: [
      ...(p.needs ?? []).map((n) =>
        fact(`need_${n.need}`, n.label, n.value ?? null, {
          source: n.source ?? null,
          checked: n.checked ?? null,
          status: n.status ?? 'unknown',
          ...(n.note ? { note: n.note } : {}),
          row: 'capabilities',
        }),
      ),
      ...(p.entitlements ?? []).map((e) => fact(e.key, e.label, e, { row: 'capabilities' })),
      ...(p.limits ?? []).map((l, i) => fact(`limit_${i}`, l.label, l, { row: 'limits' })),
      fact('platforms', 'works on', (p.platforms ?? []).join(', ') || null, {
        source: p.start?.url ?? null,
        row: 'setup',
      }),
    ],
    price: price ?? null,
    perSeat: Boolean(price?.perSeat),
    // Priced by the vendor's sales team on request (plans.json `salesLed`): the plan card says how
    // to get a quote (D-5).
    salesLed: Boolean(p.salesLed),
    monthlyCost: priced(
      {
        ...p.monthlyCost,
        // Each billing term (annual, monthly) with its own source and date; else the price's.
        sources: p.monthlyCost?.terms?.length
          ? p.monthlyCost.terms.map((t) => ({
              label: `${t.label} price${t.promoText ? `, ${t.promoText}` : t.conditionalPromo?.promoText ? `, ${t.conditionalPromo.promoText}` : ''}`,
              url: t.source,
              checked: t.checked,
              status: t.status,
            }))
          : price
            ? [{ label: 'price', url: price.source, checked: price.checked, status: price.status }]
            : [],
      },
      market,
      'plan',
    ),
    // Only a prepaid year is due up front. Include every billed seat and any first-year offer.
    upfront:
      price?.annualOnly && annual?.billed !== 'monthly' && price.value != null && !market.unknown
        ? {
            amount: annual?.promo
              ? p.monthlyCost.year.amount
              : (price.period === 'year' ? price.value : price.value * 12) * (p.billedUnits ?? 1),
            currency: price.currency,
            basis: null,
            basisCode: 'annual',
            sources: [{ label: 'price', url: price.source, checked: price.checked }],
          }
        : null,
    privacy: privacy
      ? {
          trainingDefault: valueOf(privacy.trainingDefault) ?? 'unknown',
          optOut: valueOf(privacy.optOut),
          retention: valueOf(privacy.retention),
          businessNoTraining: valueOf(privacy.businessNoTraining),
          source: training?.source ?? privacy.source ?? null,
          checked: training?.checked ?? privacy.checked ?? null,
        }
      : null,
    start: p.start ?? null,
    affiliate: null,
    model: planModelOf(p),
    limits: planLimitsOf(p),
    // A free plan's next step up: the product's cheapest paid plan (the price beside "free").
    paidTier: p.monthlyCost?.amount === 0 ? paidTierOf(p) : null,
    have: Boolean(p.have),
    free: p.monthlyCost?.amount === 0,
    eligibility: p.eligibility ?? (p.eligible === false ? 'excluded' : 'eligible'),
    // The record's own reason ("free", "up to 150 seats"), else by kind.
    reasonText: p.why || null,
    reason: p.have ? 'have' : p.monthlyCost?.amount === 0 ? 'free' : 'paid',
    action: `set:hostedPlan:${p.id}`,
  };
}

// Candidate lists per situation: the context is derived many times per turn.
// Expires at the UTC day rollover so dated offers never survive past their cutoff in a long tab.
const ROUTE_CACHE = new Map();
let routeCacheDay = null;
const cached = (key, fn) => {
  const day = OFFERS.quoteDay();
  if (routeCacheDay !== day) {
    ROUTE_CACHE.clear();
    routeCacheDay = day;
  }
  if (!ROUTE_CACHE.has(key)) {
    if (ROUTE_CACHE.size > 64) ROUTE_CACHE.clear();
    ROUTE_CACHE.set(key, fn());
  }
  return ROUTE_CACHE.get(key);
};
// What this module keeps may rest on data the page has only after the first question (quality
// scores, measured speeds, the offers' side files: late-data.js): made again once it is in.
onLateData(() => {
  routeCacheDay = null;
  const memos = [figureMemo, solved, tips, gpuRuns, counts, loads, ROUTE_CACHE, qualityMemo, RATED];
  for (const memo of memos) memo.clear();
});

// "Vibe (formerly Le Chat)" and "Vibe" are one product.
const productName = (p) =>
  String(p.product ?? p.vendor)
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .trim();
const productId = (p) =>
  productName(p)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');

// How much one person uses an app (messages a day), in the bands the "How much use?" presets name.
const USE_BANDS = [
  { id: 'light', max: 5, words: 'light use' },
  { id: 'regular', max: 50, words: 'regular use' },
  { id: 'heavy', max: Infinity, words: 'heavy use' },
];
const NEED_WORDS = {
  writing: 'writing',
  everyday: 'everyday questions',
  learning: 'learning help',
  private: 'private notes',
  documents: 'reading your files',
  coding: 'coding help',
};
// A plan page that calls a feature (or the plan's use) "limited" publishes no numbers for it.
const LIMITED = /\blimited\b|\bentry limits\b/i;
// A plan's usage stated as the entry tier ("usage: basic (1x)", "Pro = 1x baseline").
const ENTRY_TIER = /\blimited\b|\bbasic\b|\bbaseline\b|\b1x\b/i;
// A plan's numeric cap a day ("Flash answers 150/day"): the one cap messages a day are held to.
const DAILY_CAP = /(\d[\d,]*)\s*(?:\/|per |a )\s*day\b/i;
// A plan's published cap that is no cap ("unlimited everyday text chats"): covers any use a day.
const UNLIMITED_CAP = /^unlimited\b/i;
const tierPrice = (t) =>
  `$${Number.isInteger(t.amount) ? t.amount : t.amount.toFixed(2)}/${t.period}`;

/**
 * How a plan fits the stated use: what it is for (the need's line on the plan page) and how much
 * (messages a day). Only a cap the plan publishes as a number a day decides the use: within it or
 * past it. Without one the fit is unknown (limits not published), never a pass. `rank` 0: within a
 * published cap, or nothing on the plan page flags a limit; 1: may reach limits the page names but
 * does not number (a free tier at regular use; a feature marked "limited", or an entry usage tier,
 * at heavy use); 2: past a published cap, or likely past a free tier's limits (heavy use); 3: the
 * need is not confirmed on the plan's pages. null when neither is said.
 */
function planFit(cand, values) {
  const need = values.needs && NEED_WORDS[values.needs] ? values.needs : null;
  const n = numberOr(values.messagesPerDay);
  if (!need && n == null) return null;
  const band = n == null ? null : USE_BANDS.find((b) => n <= b.max);
  const cover = need ? (cand.facts.find((f) => f.key === `need_${need}`) ?? null) : null;
  const limitedNeed = cover?.value != null && LIMITED.test(String(cover.value));
  const said = cand.limits?.said?.value ?? null;
  const entryTier = said != null && ENTRY_TIER.test(String(said));
  const caps = cand.limits?.caps?.value ?? null;
  const capDay = caps == null ? null : DAILY_CAP.exec(String(caps));
  // A published "unlimited" (ChatGPT's "Unlimited text chats") covers any number a day (D-2).
  const unlimited = caps != null && UNLIMITED_CAP.test(String(caps));
  const byCap = !band
    ? null
    : capDay
      ? n <= Number(capDay[1].replace(/,/g, ''))
        ? 'within'
        : 'past'
      : unlimited
        ? 'within'
        : null;
  // An unlimited chat cap covers the messages a day, not a feature the plan page marks "limited"
  // (ChatGPT Free's "limited Codex" for coding help): past light use that one may still run out.
  const limitedUnderCap = unlimited && limitedNeed && band != null && band.id !== 'light';
  const rank =
    need && cover?.value == null
      ? 3
      : byCap
        ? byCap === 'past'
          ? 2
          : Number(limitedUnderCap)
        : !band || band.id === 'light'
          ? 0
          : band.id === 'regular'
            ? Number(cand.free || limitedNeed)
            : cand.free
              ? 2
              : Number(limitedNeed || entryTier);
  const t = cand.paidTier;
  const next = t ? `; ${t.title} (${tierPrice(t)}) is the paid tier` : '';
  const limitsWords = said ? ` (its limits: ${said})` : '';
  // A free tier at heavy use stays "likely past": that much use outruns any free tier's limits.
  const likelyPast = !byCap && rank === 2;
  // The short words say the use as the visitor gave it ("20 messages a day: limits not published ·
  // good for writing"), not as a band (S-5).
  const msgs = `${n} message${n === 1 ? '' : 's'} a day`;
  const useShort = !band
    ? null
    : unlimited && byCap
      ? `${msgs}: covered (${caps})`
      : byCap
        ? `${msgs}: ${byCap} its cap (${caps})`
        : likelyPast
          ? `${msgs}: likely past the free limits`
          : `${msgs}: limits not published`;
  const useFull = !band
    ? null
    : `At about ${n} message${n === 1 ? '' : 's'} a day (${band.words}): ` +
      (unlimited && byCap
        ? `covered: the plan page publishes ${caps}${limitedUnderCap ? `, but marks ${NEED_WORDS[need]} "limited" with no numbers, which may run out at this use` : ''}`
        : byCap
          ? `${byCap} its published cap (${caps})${byCap === 'past' ? next : ''}`
          : likelyPast
            ? `a free tier whose limits are not published as numbers${limitsWords}; this much use is likely past them${next}`
            : `fit unknown: the plan publishes no numeric limits${limitsWords}${rank === 1 ? `, and ${cand.free ? 'a free tier' : limitedNeed ? 'the plan page marks this "limited"' : 'the entry usage tier'} may reach them at this use` : ''}${next}`);
  // A need the plan page lists as yes reads "good for coding help"; one a general chat assistant
  // covers (its fit to the task inferred, not listed) reads "writing via general chat".
  const coverLead = cover?.value != null ? String(cover.value).split(/\s*[;(]\s*/)[0] : null;
  const needShort = !need
    ? null
    : coverLead == null
      ? `${NEED_WORDS[need]}: not confirmed`
      : /^yes\b/i.test(coverLead)
        ? cover.status === 'inferred'
          ? `${NEED_WORDS[need]} via general chat`
          : `good for ${NEED_WORDS[need]}`
        : `${NEED_WORDS[need]}: ${coverLead}`;
  const needFull = need
    ? `For ${NEED_WORDS[need]}: ${cover?.value ?? 'not confirmed on the vendor’s pages'}`
    : null;
  const sources = [
    cover?.source && {
      label: 'plan page',
      url: cover.source,
      checked: cover.checked,
      status: cover.status,
    },
    band && byCap && cand.limits?.caps?.source
      ? {
          label: 'limits',
          url: cand.limits.caps.source,
          checked: cand.limits.caps.checked,
          status: cand.limits.caps.status ?? 'sourced',
        }
      : band && cand.limits?.said?.source
        ? {
            label: 'limits',
            url: cand.limits.said.source,
            checked: cand.limits.said.checked,
            status: 'inferred',
          }
        : null,
  ].filter(Boolean);
  return {
    rank,
    need,
    messagesPerDay: n,
    band: band?.id ?? null,
    // Where the use stands against the plan's limits: 'within' or 'past' a published cap,
    // 'likely' past a free tier's, 'unknown' (limits not published); null without a use.
    limit: !band ? null : (byCap ?? (likelyPast ? 'likely' : 'unknown')),
    short: [useShort, needShort].filter(Boolean).join(' · '),
    full: [needFull, useFull].filter(Boolean).join('. '),
    sources,
  };
}

/** Plans by fit to the stated use (planFit), after plans already paid for; then by cost. */
const byFit = (a, b) =>
  Number(b.have) - Number(a.have) ||
  Number(a.eligibility === 'not_confirmed') - Number(b.eligibility === 'not_confirmed') ||
  (a.fit?.rank ?? 0) - (b.fit?.rank ?? 0) ||
  byCost(a, b);

// Plans one person buys for themselves (plans.json `scope`); a business, enterprise or school
// plan is the team path's (teamMode), never a personal pick unless already paid for.
const PERSONAL_SCOPES = new Set(['personal', 'family', 'included']);

/**
 * Every plan for one person's situation that runs on the device (eligible, then not confirmed),
 * each with its fit to the stated use, best fit first: personal plans and those already paid for.
 */
function plansOf(values, market) {
  const args = {
    market: market.id,
    needs: values.needs ?? undefined,
    spendPreference: values.spendPreference ?? 'any',
    dataBoundary: ['device_only', 'no_training'].includes(values.dataBoundary)
      ? values.dataBoundary
      : 'any',
    seats: numberOr(values.seats, 1),
    have: listOf(values.have),
    workspaceCustomer: values.workspaceCustomer ?? undefined,
    org: values.org ?? undefined,
  };
  const device = values.device ?? null;
  const perDay = numberOr(values.messagesPerDay);
  return cached(`plans:${JSON.stringify(args)}:${device}:${perDay}`, () =>
    OFFERS.plansFor(args)
      .filter((p) => p.have || (PERSONAL_SCOPES.has(p.scope) && runsOn(p, device)))
      .map((p) => planCandidate(p, market))
      .filter((p) => p.eligibility !== 'excluded' || p.have)
      .map((p) => ({ ...p, fit: planFit(p, values) }))
      .sort(byFit),
  );
}

/**
 * The app shortlist: plans already paid for, then one plan per product (the one that fits the
 * stated use best, the cheapest of those), best fit first, then cheapest. Products the speaker
 * named come first, and are the only ones when two or more of them have a plan here. "Free only"
 * keeps free plans (and what is already paid for). `more`: every other plan that qualifies, best
 * fit first, for Show all.
 */
function planShortlist(values, market) {
  let plans = plansOf(values, market).filter((p) => p.eligibility !== 'excluded');
  if (values.spendPreference === 'free') plans = plans.filter((p) => p.free || p.have);
  // Several people: plans with shared billing and seats, not personal logins to share.
  const shared = plans.filter((p) => p.have || (p.perSeat && p.scope !== 'personal'));
  if (numberOr(values.seats, 1) > 1 && shared.length) plans = shared;
  const named = listOf(values.products);
  const mine = plans.filter((p) => named.includes(productId(p)));
  const pool = new Set(mine.map(productId)).size >= 2 ? mine : [...mine, ...plans];
  const out = [];
  const seen = new Set();
  for (const p of pool) {
    if (out.includes(p) || (!p.have && seen.has(productId(p)))) continue;
    seen.add(productId(p));
    out.push(p);
  }
  const shortlist = out.slice(0, SHORTLIST_MAX).sort(byFit);
  return { shortlist, more: plans.filter((p) => !shortlist.includes(p)) };
}

/** Products with plans here (for "ChatGPT or Claude?"): id and the name as written. */
export function productsOf(market = 'US') {
  return cached(`products:${market}`, () => {
    const seen = new Map();
    for (const p of OFFERS.plansFor({ market })) {
      const id = productId(p);
      if (!seen.has(id)) seen.set(id, { id, label: productName(p), vendor: p.vendor });
    }
    return [...seen.values()];
  });
}

const LEAVES_DEVICE = 'runs on the vendor’s servers; your words leave this device';
const NO_PRIVACY_RECORD =
  'no record of how this provider handles your data (training not confirmed)';
const LEGS_LEAVE_DEVICE =
  'Your words must stay on your device, so no part of the work can run anywhere else, not on an outside service and not on your own servers: the split cannot be used as set';
const LEG_ELSEWHERE = 'runs on another machine, not this device';

/**
 * One verdict for a request's size against a context limit (API models and hosted endpoints,
 * with or without volume): excluded on a known excess, not confirmed when a stated request meets
 * an unconfirmed limit, else eligible. `reason` says why when it is not eligible.
 */
function contextVerdict(contextLimit, s) {
  const a = OFFERS.contextAssessment(contextLimit, s.inputTokens, s.outputTokens);
  const reason =
    a.eligibility === 'excluded'
      ? `a request of ${a.whole ? '' : 'at least '}${a.requested} tokens exceeds the ${contextLimit.value}-token context limit`
      : a.incomplete
        ? 'context fit not checked until you give the other size'
        : a.eligibility === 'not_confirmed'
          ? 'context limit not confirmed'
          : null;
  return { eligibility: a.eligibility, reason };
}

// The API free tiers publish no daily limits (Google: rate limits are shown per project in AI
// Studio). Past the Regular use's requests a day (schema.json use presets), one is said to be
// unlikely to cover the use and is never priced at $0 (D5).
const FREE_TIER_REGULAR_REQUESTS = 1000;

function apiCandidates(values, market) {
  const s = scenarioOf(values);
  const boundary = values.dataBoundary ?? 'any';
  // A required "no training on your data" leaves out the free tiers whose prompts train.
  const noTraining = requirementsOf(values).includes('no_training');
  const key = `api:${market.id}:${boundary}:${noTraining}:${s.requestsPerDay}:${s.inputTokens}:${s.outputTokens}:${s.cachedShare}`;
  return cached(key, () =>
    OFFERS.apiModels({ market: market.id })
      .map((m) => {
        const q = OFFERS.apiQuote({
          modelId: m.id,
          requestsPerDay: s.requestsPerDay ?? undefined,
          inputTokens: s.inputTokens ?? undefined,
          outputTokens: s.outputTokens ?? undefined,
          cachedShare: s.cachedShare ?? 0,
        });
        const lines = q.lines ?? [];
        const past = OFFERS.priceHistory(m.id, {
          input: m.input?.value,
          cachedInput: m.cachedInput?.value,
          output: m.output?.value,
        });
        // Excluded: over the published context limit, or device-only (any API sends the words to
        // the vendor). A stated request against a limit that is not confirmed is not confirmed.
        // The vendors' no-training outcome is applied by withMeets (compliance.json).
        const ctx = contextVerdict(q.contextLimit, s);
        const reasons = [];
        if (boundary === 'device_only') reasons.push(LEAVES_DEVICE);
        if (ctx.reason) reasons.push(ctx.reason);
        const eligibility = boundary === 'device_only' ? 'excluded' : ctx.eligibility;
        // A free tier for this model (offers.js apiModels): $0 at its terms, beside the paid
        // month (costText), with its source; not offered when no training on your data is required.
        // Its daily limits are not published (D5): past regular use it is never priced at $0,
        // only said to be unlikely to cover that many requests.
        const reqs = numberOr(s.requestsPerDay);
        const freeTier =
          m.freeTier && !(m.freeTier.trainsOnPrompts && noTraining)
            ? {
                ...m.freeTier,
                limitsPublished: false,
                beyond: reqs != null && reqs > FREE_TIER_REGULAR_REQUESTS ? reqs : null,
              }
            : null;
        return {
          key: `api:${m.id}`,
          route: 'model_api',
          kind: 'api',
          id: m.id,
          title: m.name ?? m.title ?? `${m.vendor} ${m.modelId ?? m.id}`,
          name: m.name ?? null,
          vendor: m.vendor ?? q.vendor,
          tier: m.tier ?? null,
          origin: m.origin ?? 'vendor',
          facts: [
            ...lines.map((l, i) =>
              fact(`line_${i}`, l.label, l.amount, {
                unit: q.monthly?.currency ?? 'USD',
                rate: l.rate,
                rateUnit: l.rateUnit,
                quantity: l.quantity,
                quantityUnit: l.unit,
                source: l.source,
                checked: l.checked,
                status: l.status ?? 'sourced',
                ...(l.history ? { history: l.history } : {}),
              }),
            ),
            // Prices sit in the kind's own section (no shared row): never under capabilities.
            fact('inputRate', 'input', m.input ?? null, wasFor(past, 'input')),
            fact('outputRate', 'output', m.output ?? null, wasFor(past, 'output')),
            fact('context', 'context', q.contextLimit ?? m.contextLimit ?? null, {
              row: 'limits',
            }),
          ],
          lines,
          band: q.band ?? null,
          fits: q.fits ?? null,
          monthlyCost: priced(
            {
              ...q.monthly,
              sources: [
                ...lines.map((l) => ({
                  label: l.label,
                  url: l.source,
                  checked: l.checked,
                  status: l.status ?? 'sourced',
                  ...(l.status === 'community' ? { note: l.note } : {}),
                  ...(l.history ? { history: l.history } : {}),
                })),
                ...(freeTier
                  ? [
                      {
                        label: 'free tier',
                        url: freeTier.source,
                        checked: freeTier.checked,
                        status: 'sourced',
                      },
                    ]
                  : []),
              ],
              freeTier,
            },
            market,
            'usage',
          ),
          upfront: null,
          // The vendor's sourced no-training answer (compliance.json), as for its requirements.
          privacy: OFFERS.dataUseFor(String(m.id).split(':')[0]),
          start: q.start ?? m.start ?? null,
          affiliate: null,
          have: false,
          eligibility,
          reasonText: reasons.join('; ') || null,
          reason: 'usage',
          notes: q.notes ?? [],
          action: `set:apiModel:${m.id}`,
        };
      })
      .sort(byCost),
  );
}

// ---------- quality for the task (D7): an API's or a hosted model's score from quality.json ----------
/** The quality task a stated need stands for: the benchmark task closest to it (quality.json). */
const NEED_TASK = {
  coding: 'coding',
  documents: 'instructions',
  writing: 'conversation',
  everyday: 'conversation',
  learning: 'conversation',
  private: 'conversation',
};
// The tasks scored (quality.json: after the first question in the page), less the extras.
const TASKS = () => QUALITY_TASKS.filter((t) => !t.extra);
const TASK_ICON = {
  conversation: 'chat',
  instructions: 'book',
  reasoning: 'model',
  coding: 'code',
  tools: 'swap',
};
/** The task the speaker chose, else the one their stated need stands for, else null. */
function taskOf(values) {
  const id = values.task ?? NEED_TASK[values.needs] ?? null;
  const t = TASKS().find((x) => x.id === id);
  return t ? { id: t.id, label: t.label, chosen: values.task != null } : null;
}
const qualityMemo = new Map();
const qualityOfModel = (id) => {
  if (!qualityMemo.has(id)) qualityMemo.set(id, qualityFor(id));
  return qualityMemo.get(id);
};
/** A score for the task, independent first, else the vendor's own; null when none is published. */
function taskScore(modelId, taskId) {
  const t = modelId ? qualityOfModel(modelId).all[taskId] : null;
  return t?.independent ?? t?.vendor ?? null;
}
/** What a candidate scores for the task: its model's score with source, or none (shown "unknown").
 * An API ranked on a shared benchmark (apiGroups) shows its score on that benchmark. */
function qualityOf(x, values) {
  const task = taskOf(values);
  const modelId = x.kind === 'api' ? x.id : x.kind === 'endpoint' ? values.model : null;
  if (!task || !modelId) return null;
  const score = x.rankScore ?? taskScore(modelId, task.id);
  return { task, score, gap: score ? null : qualityOfModel(modelId).gap };
}

// ---------- the API shortlist (DE-1): best score, best value, cheapest; then every other model ----------
/** A score's benchmark as a key: independent and vendor-reported runs of one test stay apart. */
const benchKey = (s) => `${s.vendor ? 'vendor' : 'independent'}:${s.bench}`;
/** Every score a model has for the task, independent first. */
function scoresOf(modelId, taskId) {
  const t = qualityOfModel(modelId).all[taskId];
  return t ? [t.independent, ...(t.also ?? []), t.sameTest, t.vendor].filter(Boolean) : [];
}
/**
 * The benchmark most of `list` has a score on: independent sources first, vendor-reported ones
 * only when no independent benchmark is shared; null when no benchmark has two models.
 */
function sharedBench(list, taskId) {
  const count = new Map();
  for (const x of list)
    for (const k of new Set(scoresOf(x.id, taskId).map(benchKey)))
      count.set(k, (count.get(k) ?? 0) + 1);
  const best = (vendor) =>
    [...count]
      .filter(([k, n]) => n >= 2 && k.startsWith(vendor ? 'vendor:' : 'independent:'))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en'))[0]?.[0] ?? null;
  return best(false) ?? best(true);
}
/** A score as a number where higher is better (a "lower is better" unit is negated). */
const signed = (s) => (/lower is better/.test(s.unit ?? '') ? -1 : 1) * Number(s.value);

/**
 * A shortlist pick and how many options it was compared among (`pickOf` on the item). A
 * superlative ("fastest", "best value", "cheapest") needs two or more to compare; with one, the
 * fastest measured is said as the only one measured and the other picks are not named.
 */
function namePick(picks, r, id, n) {
  if (!r) return;
  const said = n >= 2 ? id : id === 'fastest' && n === 1 ? 'only_measured' : null;
  if (said) picks.set(r, [...(picks.get(r) ?? []), [said, n]]);
}
/** The picked rows as shortlist items: `pick` names them ("fastest+cheapest"), `pickOf` the counts. */
const pickedItems = (picks) =>
  [...picks].map(([r, ids]) => ({
    ...r.x,
    pick: ids.map(([id]) => id).join('+'),
    pickOf: Object.fromEntries(ids),
  }));

/**
 * Eligible APIs as the shortlist shows them: best score for the task, best value and cheapest
 * (`pick` names each; one model may hold more than one), filled to SHORTLIST_MAX from the rest;
 * then `more`, every other eligible model for Show all: by score on the same benchmark, then
 * those without one by cost. Scores are compared on one benchmark only (sharedBench), and two
 * that read the same as shown are a tie (the cheaper first). Picks by price use the vendors' own
 * sheets when any model here has one ("cheapest checked price" when a community-priced one costs
 * less). Best value: the most score gained per extra dollar a month over the cheapest scored
 * model (an incremental cost-effectiveness ratio); that model itself when nothing scores higher.
 * `cheapest` is the cheapest eligible model, the reference
 * the other routes are costed against; `bench` the score the picks compare.
 */
function apiRanked(eligible, task) {
  const key = task ? sharedBench(eligible, task.id) : null;
  const rows = eligible.map((x) => {
    const s = key ? (scoresOf(x.id, task.id).find((y) => benchKey(y) === key) ?? null) : null;
    return {
      x: s ? { ...x, rankScore: s } : x,
      s,
      score: s ? signed(s) : null,
      // Ranked on the regular price: an intro price never makes a pick alone (offers.rankCost).
      cost: OFFERS.rankCost(x.monthlyCost),
    };
  });
  const byTitle = (a, b) => a.x.title.localeCompare(b.x.title, 'en');
  // Higher score first; scores that read the same are equal.
  const byScore = (a, b) =>
    a.s && b.s && a.s.text === b.s.text ? 0 : (b.score ?? -Infinity) - (a.score ?? -Infinity);
  const cheapFirst = (a, b) => a.cost - b.cost || byScore(a, b) || byTitle(a, b);
  const costed = rows.filter((r) => r.cost != null);
  const checked = costed.filter((r) => r.x.origin !== 'models.dev');
  const pool = checked.length ? checked : costed;
  const cheapest = [...pool].sort(cheapFirst)[0] ?? null;
  const cheaperUnchecked = cheapest && costed.some((r) => r.cost < cheapest.cost);
  const scored = rows.filter((r) => r.score != null);
  const bestScore =
    [...scored].sort(
      (a, b) => byScore(a, b) || (a.cost ?? Infinity) - (b.cost ?? Infinity) || byTitle(a, b),
    )[0] ?? null;
  const valued = pool.filter((r) => r.score != null);
  const base = [...valued].sort(cheapFirst)[0] ?? null;
  // Score gained per extra dollar a month over the cheapest scored model (0: not better as shown).
  const lift = (r) =>
    r.cost > base.cost && byScore(r, base) < 0 ? (r.score - base.score) / (r.cost - base.cost) : 0;
  const bestValue = base
    ? valued.reduce(
        (a, r) => (lift(r) > lift(a) || (lift(r) === lift(a) && cheapFirst(r, a) < 0) ? r : a),
        base,
      )
    : null;
  const picks = new Map();
  for (const [r, id, n] of [
    [bestScore, 'best_score', scored.length],
    [bestValue, 'best_value', valued.length],
    [cheapest, cheaperUnchecked ? 'cheapest_checked' : 'cheapest', pool.length],
  ])
    namePick(picks, r, id, n);
  const rest = rows
    .filter((r) => !picks.has(r))
    .sort((a, b) =>
      a.score != null || b.score != null ? byScore(a, b) || byCost(a.x, b.x) : byCost(a.x, b.x),
    );
  const shown = pickedItems(picks);
  const fill = rest.slice(0, Math.max(0, SHORTLIST_MAX - shown.length)).map((r) => r.x);
  return {
    shortlist: [...shown, ...fill],
    more: rest.slice(fill.length).map((r) => r.x),
    cheapest: cheapest?.x ?? [...rows].sort((a, b) => byCost(a.x, b.x))[0]?.x ?? null,
    bench: scored[0]?.s ?? null,
  };
}

// ---------- the hosted shortlist (DE-5): fastest measured, best value, cheapest checked ----------
/**
 * Providers of one open model as the shortlist shows them. All serve the same model, so its task
 * score is the same on each and tells none apart; measured speed (the Hugging Face router's) and a
 * checked price do. Picks (`pick` names each; one provider may hold more than one): the fastest
 * measured (only when its range of readings clears every other's), the best value (the most speed
 * gained per extra dollar a month over the cheapest measured provider, as apiRanked does with
 * scores) and the cheapest, all from checked prices (the provider's own sheet or the router's)
 * when any provider here has one ("cheapest checked price" when a community-priced one costs
 * less). Then `more`: checked prices first, then by cost.
 * `cheapest` is the route's reference for the other routes' economics.
 */
function hostedRanked(eligible) {
  const rows = eligible.map((x) => {
    const tps = x.facts.find((f) => f.key === 'tps');
    return {
      x,
      tps: tps?.value ?? null,
      // The router's readings move (D-6): the lowest and highest it measured.
      low: tps?.low ?? tps?.value ?? null,
      high: tps?.high ?? tps?.value ?? null,
      cost: OFFERS.rankCost(x.monthlyCost),
      checked: x.priceFrom !== 'community',
    };
  });
  const byTitle = (a, b) => a.x.title.localeCompare(b.x.title, 'en');
  const cheapFirst = (a, b) => a.cost - b.cost || (b.tps ?? -1) - (a.tps ?? -1) || byTitle(a, b);
  const costed = rows.filter((r) => r.cost != null);
  const checked = costed.filter((r) => r.checked);
  const pool = checked.length ? checked : costed;
  const cheapest = [...pool].sort(cheapFirst)[0] ?? null;
  const cheaperUnchecked = cheapest && costed.some((r) => r.cost < cheapest.cost);
  const measured = pool.filter((r) => r.tps != null);
  const top = [...measured].sort((a, b) => b.tps - a.tps || cheapFirst(a, b))[0] ?? null;
  // "Fastest" only when its slowest reading beats every other's fastest: speeds whose ranges
  // overlap are not told apart (D-6).
  const fastest = top && measured.every((r) => r === top || r.high < top.low) ? top : null;
  const base = [...measured].sort(cheapFirst)[0] ?? null;
  // Tokens a second gained per extra dollar a month over the cheapest measured provider.
  const lift = (r) =>
    r.cost > base.cost && r.tps > base.tps ? (r.tps - base.tps) / (r.cost - base.cost) : 0;
  const bestValue = base
    ? measured.reduce(
        (a, r) => (lift(r) > lift(a) || (lift(r) === lift(a) && cheapFirst(r, a) < 0) ? r : a),
        base,
      )
    : null;
  const picks = new Map();
  for (const [r, id, n] of [
    [fastest, 'fastest', measured.length],
    [bestValue, 'best_value_speed', measured.length],
    [cheapest, cheaperUnchecked ? 'cheapest_checked' : 'cheapest', pool.length],
  ])
    namePick(picks, r, id, n);
  const rest = rows
    .filter((r) => !picks.has(r))
    .sort((a, b) => Number(b.checked) - Number(a.checked) || byCost(a.x, b.x));
  const shown = pickedItems(picks);
  const fill = rest.slice(0, Math.max(0, SHORTLIST_MAX - shown.length)).map((r) => r.x);
  return {
    shortlist: [...shown, ...fill],
    more: rest.slice(fill.length).map((r) => r.x),
    cheapest: cheapest?.x ?? [...rows].sort((a, b) => byCost(a.x, b.x))[0]?.x ?? null,
  };
}

/**
 * One model per vendor, cheapest first: the vendor's cheapest at this use from its own price sheet,
 * and a community-priced one (models.dev) only for a vendor whose sheet gives none here.
 */
function onePerVendor(list) {
  const pick = new Map();
  for (const x of list) {
    const cur = pick.get(x.vendor);
    if (!cur || (cur.origin === 'models.dev' && x.origin !== 'models.dev')) pick.set(x.vendor, x);
  }
  return list.filter((x) => pick.get(x.vendor) === x);
}

/**
 * Serverless endpoints for the chosen open model. The monthly quote splits input into uncached and
 * cached tokens at the stated cached share (the endpoint's own cached-input rate; cache charges
 * the records do not cover are named as unknowns). An endpoint whose published context limit is
 * below one request, or whose provider trains on requests when the speaker ruled that out, is not
 * offered; one whose no-training policy is not confirmed is 'not_confirmed'.
 */
function endpointCandidates(values, market) {
  if (!values.model) return [];
  const s = scenarioOf(values);
  const boundary = values.dataBoundary ?? 'any';
  const key = `endpoints:${values.model}:${market.id}:${boundary}:${JSON.stringify(s)}`;
  return cached(key, () =>
    OFFERS.endpointsFor({ openModelId: values.model })
      .map((e) => {
        const inRate = valueOf(e.priceFacts?.in) ?? e.price?.in ?? null;
        const outRate = valueOf(e.priceFacts?.out) ?? e.price?.out ?? null;
        const cachedRate = valueOf(e.priceFacts?.cachedIn) ?? e.price?.cachedIn ?? null;
        const share = Math.min(1, Math.max(0, s.cachedShare ?? 0));
        const unknowns = [
          s.requestsPerDay == null && 'requestsPerDay',
          s.inputTokens == null && 'inputTokens',
          s.outputTokens == null && 'outputTokens',
          inRate == null && 'inputRate',
          outRate == null && 'outputRate',
        ].filter(Boolean);
        // Cached input: its own rate when published; write or storage charges are not recorded.
        const cacheUnknowns =
          share > 0
            ? [cachedRate == null && 'cachedInputRate', 'cacheCharges'].filter(Boolean)
            : [];
        const n = (s.requestsPerDay ?? 0) * DAYS_PER_MONTH;
        const inputTokens = n * (s.inputTokens ?? 0);
        // Exact (to a millionth of a dollar): sub-cent bills rank by what they are, never tie at 1¢.
        const amount = unknowns.length
          ? null
          : Math.round(
              inputTokens * (1 - share) * inRate +
                (cachedRate != null ? inputTokens * share * cachedRate : 0) +
                n * s.outputTokens * outRate,
            ) / 1e6;
        const src = e.price?.source ?? null;
        const checked = e.price?.checked ?? null;
        const at = { source: src, checked };
        const retention = e.retention ?? null;
        const ctx = contextVerdict(e.contextLimit, s);
        const noTraining = retention?.noTraining ?? null;
        const eligibility =
          ctx.eligibility === 'excluded' ||
          boundary === 'device_only' ||
          (boundary === 'no_training' && noTraining === false)
            ? 'excluded'
            : ctx.eligibility === 'not_confirmed' ||
                (boundary === 'no_training' && noTraining !== true)
              ? 'not_confirmed'
              : 'eligible';
        return {
          key: `endpoint:${e.endpointId}`,
          route: 'hosted_weights',
          kind: 'endpoint',
          id: e.endpointId,
          title: e.providerName ?? e.provider,
          name: e.name ?? null,
          // The serving provider's id: its own terms and evidence (complianceFor), not the publisher's.
          providerId: e.provider,
          origin: e.via.includes('models.dev') ? 'models.dev' : 'vendor',
          priceFrom: e.priceFrom,
          vendor: e.providerName ?? e.provider,
          facts: [
            fact('inputRate', 'input', e.priceFacts?.in ?? inRate, {
              unit: e.price?.unit ?? null,
              ...(e.priceFacts?.in ? {} : at),
              ...wasFor(e.price?.history, 'input'),
            }),
            fact('outputRate', 'output', e.priceFacts?.out ?? outRate, {
              unit: e.price?.unit ?? null,
              ...(e.priceFacts?.out ? {} : at),
              ...wasFor(e.price?.history, 'output'),
            }),
            ...(share > 0
              ? [
                  fact('cachedInputRate', 'cached input', e.priceFacts?.cachedIn ?? cachedRate, {
                    unit: e.price?.unit ?? null,
                    ...(e.priceFacts?.cachedIn ? {} : at),
                    ...wasFor(e.price?.history, 'cachedInput'),
                  }),
                ]
              : []),
            fact('quantization', 'quantization', e.quantization ?? null, { row: 'capabilities' }),
            fact('context', 'context', e.contextLimit ?? null, { row: 'limits' }),
            ...(e.measured?.tps != null
              ? [
                  fact('tps', 'speed', e.measured.tps, {
                    unit: 'tokens/s',
                    source: e.measured.source ?? null,
                    checked: e.measured.checked ?? null,
                    note: e.measured.label ?? null,
                    // The router's readings (D-6): their range, how many and from which day.
                    low: e.measured.low ?? e.measured.tps,
                    high: e.measured.high ?? e.measured.tps,
                    readings: e.measured.readings ?? 1,
                    first: e.measured.first ?? e.measured.checked ?? null,
                    row: 'speed',
                  }),
                ]
              : []),
            ...(e.measured?.ttftMs != null
              ? [
                  fact('ttft', 'first token', e.measured.ttftMs, {
                    unit: 'ms',
                    source: e.measured.source ?? null,
                    checked: e.measured.checked ?? null,
                    note: e.measured.label ?? null,
                    row: 'speed',
                  }),
                ]
              : []),
          ],
          monthlyCost: priced(
            {
              amount,
              currency: amount == null ? null : 'USD',
              basis: null,
              partial: amount != null && cacheUnknowns.length > 0,
              unknowns: amount == null ? unknowns : cacheUnknowns,
              sources: src
                ? [
                    {
                      label: 'rates',
                      url: src,
                      checked,
                      status: e.price?.status ?? 'sourced',
                      ...(e.price?.status === 'community' ? { note: e.price.note } : {}),
                      ...(e.price?.history ? { history: e.price.history } : {}),
                    },
                  ]
                : [],
            },
            market,
            'usage',
          ),
          upfront: null,
          // The serving provider's own terms, never the model publisher's.
          privacy: retention
            ? {
                trainingDefault:
                  retention.training ??
                  (retention.noTraining === true
                    ? 'off'
                    : retention.noTraining === false
                      ? 'on'
                      : 'unknown'),
                retention:
                  retention.zeroRetention === true
                    ? 'none'
                    : retention.zeroRetention === false
                      ? 'kept'
                      : null,
                ...(retention.summary ? { summary: retention.summary } : {}),
                source: retention.source ?? null,
                checked: retention.checked ?? checked,
              }
            : null,
          start: e.start ?? (src ? { url: src, kind: 'official' } : null),
          affiliate: null,
          have: false,
          eligibility,
          reasonText: ctx.reason,
          reason: 'usage',
          action: `set:endpoint:${e.endpointId}`,
        };
      })
      .filter((x) => x.eligibility !== 'excluded')
      .sort(byCost),
  );
}

/**
 * Files of a model in the order a rental prefers them: the 8-bit version first (else the closest
 * above it), then the larger of the lower-bit ones. The first one an engine runs on the rented
 * card is the one sized (rentalCandidates).
 */
function rentalArtifactOrder(model) {
  const up = model.artifacts
    .filter((a) => a.bits >= 8)
    .sort((a, b) => a.bits - b.bits || a.gb - b.gb);
  const down = model.artifacts
    .filter((a) => a.bits < 8)
    .sort((a, b) => b.bits - a.bits || a.gb - b.gb);
  return [...up, ...down];
}

/**
 * Memory one copy of the model needs for `sessions` at once: the file (`artifact`, else the first
 * in rentalArtifactOrder), plus the cache at the context (default: the catalog's) for the sessions
 * at the busiest moment, plus the engine overhead (catalog assumptions). An estimate, shown as
 * one. Without the model's cache size it is a lower bound (`kvKnown` false): enough memory is
 * then not confirmed.
 */
function rentalNeedGb(model, sessions, contextTokens = A.defaultContextTokens, artifact = null) {
  const pick = artifact ?? rentalArtifactOrder(model)[0];
  const kv = kvCacheGb(model, contextTokens);
  return {
    gb: pick.gb + (kv ?? 0) * sessions + A.engineOverheadGb,
    bits: pick.bits,
    artifact: pick,
    kvKnown: kv != null && !kvIsLowerBound(model),
  };
}

/**
 * What one rental offer gives for `sessions`: each billed instance (`units`) is its own machine
 * (`gpusPerUnit` GPUs, `vramGb` each); separate instances are never one pool. Every instance
 * holds a complete copy of the model and serves its share of the sessions (independent
 * replicas). null when a copy with its share of the sessions does not fit in one instance.
 */
export function rentalPlacement(entry, artifact, r, gpuVramGb, sessions) {
  const perGpu = r.vramGb ?? gpuVramGb;
  const gpusPerUnit = valueOf(r.gpusPerUnit) ?? 1;
  const units = r.units ?? 1;
  const unitVramGb = perGpu * gpusPerUnit;
  const perReplica = Math.ceil(sessions / units);
  const need = rentalNeedGb(entry, perReplica, A.defaultContextTokens, artifact);
  if (need.gb > unitVramGb) return null;
  return {
    need,
    perGpu,
    gpusPerUnit,
    units,
    unitVramGb,
    perReplica,
    usedGpus: Math.max(1, Math.ceil(need.gb / perGpu)),
  };
}

function rentalCandidates(values, market) {
  const entry = catalog.models.find((m) => m.id === values.model);
  if (!entry || !OFFERS.rentalGpus) return [];
  const s = scenarioOf(values);
  const sessions = s.peakConcurrency ?? 1;
  const hours = s.hoursPerMonth ?? 730;
  return cached(`rentals:${values.model}:${sessions}:${hours}:${market.id}`, () => {
    const order = rentalArtifactOrder(entry);
    const gpus = OFFERS.rentalGpus()
      .filter((g) => g.vramGb > 0)
      .sort((a, b) => a.vramGb - b.vramGb);
    // Artifact, engine and card are chosen together: the file is the first in preference order
    // that some engine runs on this card. A card nothing runs on is left out, so no fit, speed or
    // price per token is quoted for it.
    const sizedCards = gpus.flatMap((g) => {
      const hwId = g.catalogHardware[0] ?? null;
      const artifact = order.find((a) =>
        rentalRuns({ gpu: g.gpu, hwId, vramGb: g.vramGb, artifact: a }),
      );
      return artifact
        ? [
            {
              g,
              hwId,
              artifact,
              need: rentalNeedGb(entry, sessions, undefined, artifact),
            },
          ]
        : [];
    });
    // Offers of `count` GPUs whose every instance holds a full copy (rentalPlacement).
    // Every billed unit count that works is tried, from `count` GPUs up: more units mean more
    // replicas, each serving fewer sessions. An offer is kept at the smallest billing that places.
    const MAX_RENTAL_GPUS = 64;
    const offersOf = ({ g, artifact }, count) => {
      const found = new Map();
      for (let k = count; k <= MAX_RENTAL_GPUS; k++) {
        const rows = OFFERS.rentalsFor({ gpu: g.gpu, count: k, hoursPerMonth: hours });
        for (const r of rows) {
          const id = r.id ?? `${r.provider}|${r.sku}`;
          if (found.has(id)) continue;
          const place = rentalPlacement(entry, artifact, r, g.vramGb, sessions);
          if (place) found.set(id, { r, place });
        }
        if (found.size >= rows.length) break;
      }
      return [...found.values()];
    };
    const withOffers = (list) =>
      list.filter((x) => x.count <= 8 && offersOf(x, x.count).length > 0);
    // The three smallest GPUs that hold it alone with the headroom a suggestion keeps (else the
    // smallest ones that hold it at all); failing that, the smallest count of the largest GPUs
    // that has offers. A size with no offer whose instances hold a full copy is skipped for the
    // next suitable one.
    const holds = sizedCards.filter((c) => c.g.vramGb >= c.need.gb);
    const roomy = holds.filter((c) => c.need.gb <= c.g.vramGb * (1 - A.pickHeadroom));
    const single = withOffers((roomy.length ? roomy : holds).map((c) => ({ ...c, count: 1 })));
    const sizes = single.length
      ? single.slice(0, 3)
      : withOffers(
          sizedCards
            .map((c) => ({ ...c, count: Math.ceil(c.need.gb / c.g.vramGb) }))
            .sort((a, b) => a.count - b.count || b.g.vramGb - a.g.vramGb),
        ).slice(0, 1);
    return (
      sizes
        .filter((x) => x.count <= 8)
        .flatMap((size) => {
          const { g, hwId, artifact } = size;
          return offersOf(size, size.count).map(({ r, place }) => {
            const { need, gpusPerUnit, units, unitVramGb, perReplica, usedGpus } = place;
            const n = r.gpus ?? size.count;
            // Estimated speed of one instance from the GPU's published memory bandwidth (QA
            // wow10): per session at a conversation's start; the instances' sessions add up.
            const one = rentalSpeedOf({
              modelId: entry.id,
              artifact,
              gpu: g.gpu,
              hwId,
              vramGb: place.perGpu,
              count: usedGpus,
              sessions: perReplica,
            });
            const speed = one && { ...one, streams: Math.min(sessions, one.streams * units) };
            const perGpu = valueOf(r.perGpuHour);
            const instance = valueOf(r.instanceHour);
            const src = r.source ?? factOf(r.perGpuHour)?.source ?? null;
            const checked = r.checked ?? factOf(r.perGpuHour)?.checked ?? null;
            const at = { source: src, checked };
            const gpuName = r.gpuLabel ?? g.label ?? g.gpu;
            const id = r.id ?? `${r.provider}|${r.sku}`;
            const free = Math.round((unitVramGb - neededGbShown(need.gb)) * 10) / 10;
            return {
              key: `rental:${id}`,
              route: 'rented_gpu',
              kind: 'rental',
              id,
              title: `${r.providerName ?? r.provider} · ${n} × ${gpuName}`,
              spokenTitle: `${r.providerName ?? r.provider}, ${n} × ${gpuName}`,
              vendor: r.providerName ?? r.provider,
              // The instance, and the version its fit assumes: the step chip names both ("Lium,
              // 8-bit GGUF"), as the own route's version chip does (r9 D-13).
              instance: `${n} × ${gpuName}`,
              versionBits: need.bits,
              versionFormat: formatOf(artifact),
              // Where the machine is and whether it is there, and how old its price is: the host
              // kind and stock (marketplace rows) and the offer's age (every row), for the row's
              // Host or Price line (candidate-view rentalHostText).
              offer: {
                marketplace: Boolean(r.via),
                cloudType: r.cloudType ?? null,
                stock: r.stock ?? null,
                checkedAt: r.checkedAt ?? r.checked ?? null,
                ageDays: r.ageDays ?? null,
                stale: Boolean(r.stale),
                mayBeGone: Boolean(r.mayBeGone),
                source: src,
              },
              facts: [
                fact('provider', 'provider', r.providerName ?? r.provider, at),
                ...(r.via
                  ? [
                      fact('host', 'host', r.cloudType ?? null, {
                        ...at,
                        display: HOST_WORD[r.cloudType] ?? r.cloudType ?? null,
                        row: 'setup',
                      }),
                      fact('stock', 'stock', r.stock ?? null, { ...at, row: 'setup' }),
                    ]
                  : []),
                fact('region', 'region', r.region ?? null, factOf(r.region) ? {} : at),
                fact('gpu', 'GPU', g.gpu, { ...at, display: gpuName, row: 'capabilities' }),
                fact('gpus', 'GPUs', n, at),
                fact('gpuVram', 'memory of each GPU', place.perGpu, { ...at, unit: 'GB' }),
                fact('vram', 'GPU memory in one instance', unitVramGb, {
                  ...at,
                  unit: 'GB',
                  row: 'limits',
                }),
                fact('replicas', 'copies of the model', units, {
                  status: 'inferred',
                  note:
                    units > 1
                      ? `${units} separate instances of ${gpusPerUnit} GPU${gpusPerUnit === 1 ? '' : 's'}, each holding the whole model and serving ${perReplica} session${perReplica === 1 ? '' : 's'}`
                      : `one instance of ${gpusPerUnit} GPU${gpusPerUnit === 1 ? '' : 's'}`,
                }),
                fact('need', 'memory needed in each instance', neededGbShown(need.gb), {
                  unit: 'GB',
                  status: need.kvKnown ? 'inferred' : 'unknown',
                  note: need.kvKnown
                    ? `${need.bits}-bit version, ${perReplica} at once, ${free} GB left free`
                    : `${need.bits}-bit version, ${perReplica} at once, at most ${free} GB left free: cache or state size not confirmed`,
                  bits: need.bits,
                  format: formatOf(artifact),
                  // GPU memory left in one instance once the model and its cache are in (estimate).
                  freeGb: need.kvKnown ? free : null,
                }),
                fact('hours', 'hours a month', hours, {
                  unit: 'h',
                  status: s.hoursPerMonth == null ? 'inferred' : 'user_supplied',
                }),
                fact('perGpuHour', 'per GPU-hour', r.perGpuHour ?? null),
                // The offer's own billing and terms, else "not stated"; its data licence is the
                // source credit beside the figure, not a term.
                fact('terms', 'terms', r.terms ?? 'not stated', {
                  ...at,
                  ...(r.terms == null ? { status: 'unknown' } : {}),
                  ...(r.credit ? { note: r.credit } : {}),
                  row: 'setup',
                }),
                // Billing text read from the provider's own page, not from the offer feed.
                ...(r.providerBilling
                  ? [
                      fact('provider_billing', 'provider billing', r.providerBilling.text, {
                        source: r.providerBilling.source,
                        checked: r.providerBilling.checked,
                        row: 'setup',
                      }),
                    ]
                  : []),
                // A caution about the offer, not a term of the rental.
                ...(r.cautions ?? []).map((c, i) =>
                  fact(`caution${i || ''}`, 'caution', c, {
                    ...at,
                    status: 'inferred',
                    row: 'setup',
                  }),
                ),
                ...(speed
                  ? [
                      fact('tps', 'speed', Math.round(speed.perStreamTps), {
                        unit: 'tokens/s',
                        status: 'estimated',
                        confidence: speed.confidence,
                        source: speed.source,
                        checked: speed.checked,
                        note: `est. from ${speed.bandwidthGBs.toLocaleString('en-US')} GB/s memory bandwidth${speed.gpus > 1 ? ` × ${speed.gpus} GPUs, links not counted` : ''}${speed.note ? `; ${speed.note}` : ''}`,
                        row: 'speed',
                      }),
                    ]
                  : []),
              ],
              throughput: speed
                ? {
                    tokensPerSecond:
                      speed.perStreamTps *
                      Math.min(sessions, units * Math.min(perReplica, one.streams)),
                    streams: speed.streams,
                    perStreamTps: speed.perStreamTps,
                    status: 'estimated',
                    confidence: speed.confidence,
                    note: 'est. from GPU memory bandwidth',
                    assumptions: speed.assumptions,
                  }
                : null,
              hourly: {
                amount:
                  instance != null ? instance * (r.units ?? 1) : perGpu != null ? perGpu * n : null,
                currency: 'USD',
                source: src,
                checked,
              },
              monthlyCost: priced(
                {
                  ...r.monthly,
                  currency: r.monthly?.currency ?? 'USD',
                  partial: Boolean(r.monthly?.partial),
                  unknowns: r.monthly?.unknowns ?? [],
                  sources: src
                    ? [
                        {
                          label: 'rate',
                          url: src,
                          checked,
                          // A marketplace price is unverified (offers.js UC_UNVERIFIED).
                          status:
                            factOf(r.perGpuHour)?.status === 'unverified'
                              ? 'unverified'
                              : 'sourced',
                        },
                      ]
                    : [],
                },
                market,
                'hours',
              ),
              upfront: null,
              privacy: null,
              start: r.start ?? (src ? { url: src, kind: 'official' } : null),
              affiliate: null,
              have: false,
              // Without the model's cache size, enough GPU memory is not confirmed.
              eligibility: need.kvKnown ? 'eligible' : 'not_confirmed',
              reason: 'hours',
              // What Run it starts on this instance (lab.js launchCommands): the sized file on the
              // GPUs it needs, for the sessions each copy serves.
              run: {
                label: `${r.providerName ?? r.provider} · ${usedGpus} × ${gpuName}`,
                where: `the rented ${r.providerName ?? r.provider} instance (${usedGpus} × ${gpuName})`,
                modelId: entry.id,
                recipe: artifactKey(entry, artifact),
                rental: { gpu: g.gpu, hwId, vramGb: place.perGpu, count: usedGpus },
                gpus: usedGpus,
                plan: usedGpus > 1 ? { tensorParallel: usedGpus } : null,
                contextTokens: A.defaultContextTokens,
                concurrency: perReplica,
              },
              action: `set:rental:${id}`,
            };
          });
        })
        // A marketplace offer past its freshness window (offers.js) follows the current ones.
        .sort(
          (a, b) =>
            Number(a.offer?.stale ?? false) - Number(b.offer?.stale ?? false) || byCost(a, b),
        )
    );
  });
}

/** The own build as a candidate (mixed lists, compare); views measure it from `values`. */
function localCandidate(values, own) {
  if (!own.chosen || !own.hw || !own.model) return null;
  const price = own.hw.price;
  const kept = ['model', 'hw', 'ram', 'count', 'reserve', 'recipe', 'engine', 'ctx', 'concurrency'];
  // All sessions together and the power draw at the stated sessions (capacity.js estimates),
  // for the unit economics (offers.js economicsFor).
  const sessions = numberOr(values.concurrency, 1);
  const rated = capacityOf({
    modelId: own.model.id,
    recipe: own.chosen.key,
    hwId: values.hw,
    ram: values.ram != null ? Number(values.ram) : null,
    engineId: values.engine ?? null,
    contextTokens: own.opts.contextTokens,
    kvCache: values.kv ?? null,
    reserve: Boolean(values.reserve),
    ...gpuChoiceOf(values),
    count: own.hw.countUnit === 'gpu' ? own.hw.gpus : Number(values.count ?? 1),
    concurrency: sessions,
  });
  return {
    key: 'local',
    route: 'own_device',
    kind: 'local',
    id: 'local',
    title: `${own.model.l1} ${own.model.l2}`,
    vendor: null,
    facts: [
      fact('hw', 'machine', own.hw.short ?? own.hw.label, {
        status: own.hwAssumed ? 'assumed' : 'user_supplied',
        row: 'setup',
      }),
      ...(own.startTps != null
        ? [
            fact('tps', 'speed', Math.round(own.startTps), {
              unit: 'tokens/s',
              status: 'inferred',
              row: 'speed',
            }),
          ]
        : []),
    ],
    monthlyCost: {
      amount: null,
      currency: 'USD',
      basis: null,
      basisCode: 'electricity',
      partial: true,
      unknowns: ['electricity'],
      // The purchase is paid once, never in the month: named as left out (candidate-view.js).
      excludes:
        rated.hardwareUsd != null
          ? [
              {
                key: 'hardware',
                label: 'hardware purchase',
                amount: rated.hardwareUsd,
                currency: 'USD',
              },
            ]
          : [],
      sources: [],
    },
    upfront:
      rated.hardwareUsd != null
        ? {
            amount: rated.hardwareUsd,
            currency: 'USD',
            basis: price.basis ?? null,
            basisCode: 'hardware',
            scope: price.scope ?? null,
            // A card-only price (scope 'gpu') covers this many graphics cards and nothing else:
            // the rest of the computer is unpriced, said as unknown wherever the total is (D-2).
            cards: price.scope === 'gpu' ? (own.hw.gpus ?? 1) * (own.hw.machines ?? 1) : null,
            // The day the price is from (a maker's launch) apart from the day the record was
            // checked (D7).
            sources: [
              {
                label: 'price',
                url: price.source,
                checked: own.hw.checked ?? null,
                priceDate: price.date ?? null,
                status: 'sourced',
              },
            ],
          }
        : null,
    // Output tokens a second for all sessions at once and the power draw (capacity.js
    // estimates), read by the unit economics (offers.js economicsFor).
    throughput:
      rated.aggregateTps != null
        ? {
            tokensPerSecond: rated.aggregateTps,
            streams: sessions,
            status: 'estimated',
            note: `${sessions} at once, all sessions together (estimate)`,
          }
        : null,
    powerKw:
      rated.powerW != null ? { value: rated.powerW / 1000, unit: 'kW', status: 'estimated' } : null,
    privacy: { trainingDefault: 'off', retention: 'local', source: null, checked: null },
    start: null,
    affiliate: null,
    have: false,
    eligibility: 'eligible',
    reason: 'local',
    values: Object.fromEntries(kept.filter((k) => values[k] != null).map((k) => [k, values[k]])),
    action: 'set:route:own_device',
  };
}

/** Every candidate of a route, those a hard requirement or the request rules out included. */
function allCandidates(route, values, market) {
  if (route === 'assistant_app')
    return teamMode(values) ? teamCandidates(values, market) : plansOf(values, market);
  if (route === 'model_api') return apiCandidates(values, market);
  if (route === 'hosted_weights') return endpointCandidates(values, market);
  if (route === 'rented_gpu') return rentalCandidates(values, market);
  if (route === 'buy_or_colo') return systemGroups(values, market).all;
  return [];
}

/**
 * The accepted data boundary on a route that runs on someone else's machine: "device only"
 * excludes the candidate whatever else is true of it (a plan already held, a cheap offer). The
 * one place a rental, which has no vendor statement of its own, meets the boundary.
 */
function withBoundary(x, values) {
  if (values.dataBoundary === 'no_training' && x.privacy == null && x.eligibility !== 'excluded') {
    // A rental states nothing about the provider's handling of data: not confirmed, never eligible.
    return {
      ...x,
      eligibility: 'not_confirmed',
      reasonText: x.reasonText ? `${x.reasonText}; ${NO_PRIVACY_RECORD}` : NO_PRIVACY_RECORD,
    };
  }
  if (values.dataBoundary !== 'device_only' || x.eligibility === 'excluded') return x;
  return { ...x, eligibility: 'excluded', reasonText: LEAVES_DEVICE };
}

/**
 * Every candidate of a route as the request and the vendors' statements resolve it: for APIs and
 * providers the one object that options, shortlist and selection all read.
 */
function resolvedCandidates(route, values, market) {
  const all = allCandidates(route, values, market);
  if (route === 'rented_gpu') return all.map((x) => withBoundary(x, values));
  if (route !== 'model_api' && route !== 'hosted_weights') return all;
  return all.map((x) => withMeets(x, values));
}

/**
 * Candidates per route for the stated situation (all that can be chosen, best first). A
 * candidate a hard requirement, the boundary or the request rules out is not selectable on any
 * route that runs elsewhere (a plan already held included).
 */
function candidatesFor(route, values, market) {
  const all = resolvedCandidates(route, values, market);
  if (route === 'buy_or_colo') return all;
  return all.filter((x) => x.eligibility !== 'excluded');
}

function plainShortlist(route, values, market) {
  // One offer per provider, so the shortlist compares providers rather than one provider's SKUs.
  return onePerVendor(candidatesFor(route, values, market)).slice(0, SHORTLIST_MAX);
}

/**
 * The shortlist of a route (2–3, confirmed), the candidates listed apart because a hard
 * providers are partitioned by the vendors' own statements (offers.js) and the request; servers
 * to buy by whether their sizing is estimated. APIs and app plans also carry `more` (every other
 * eligible option, for Show all); APIs `cheapest` and the benchmark their picks compare too
 * (apiRanked).
 */
function groupsFor(route, values, market) {
  if (route === 'assistant_app' && teamMode(values)) return teamGroups(values, market);
  if (route === 'buy_or_colo') return systemGroups(values, market);
  if (route === 'model_api') {
    const all = resolvedCandidates(route, values, market);
    return {
      ...partitioned(all, onePerVendor),
      // Every model listed apart, by cost: Show all lists them all. Vendor-priced first: a
      // community price (models.dev) never leads while a vendor's own sheet prices one (D-5).
      notConfirmed: all
        .filter((x) => x.eligibility === 'not_confirmed')
        .sort((a, b) => Number(a.origin === 'models.dev') - Number(b.origin === 'models.dev'))
        .map((x) => ({ ...x, notConfirmed: true })),
      ...apiRanked(
        all.filter((x) => x.eligibility === 'eligible'),
        taskOf(values),
      ),
    };
  }
  // A rental with an unconfirmed handling of the data or sizing is listed apart, never first.
  if (route === 'hosted_weights') {
    const all = resolvedCandidates(route, values, market);
    return {
      ...partitioned(all, onePerVendor),
      ...hostedRanked(onePerVendor(all.filter((x) => x.eligibility === 'eligible'))),
    };
  }
  if (route === 'rented_gpu')
    return partitioned(resolvedCandidates(route, values, market), onePerVendor);
  if (route === 'assistant_app') {
    const plans = planShortlist(values, market);
    return {
      ...plans,
      notConfirmed: [],
      excluded: partitioned(plansOf(values, market), onePerVendor).excluded,
    };
  }
  return {
    shortlist: plainShortlist(route, values, market),
    notConfirmed: [],
    excluded: partitioned(resolvedCandidates(route, values, market), onePerVendor).excluded,
  };
}

const shortlistFor = (route, values, market) => groupsFor(route, values, market).shortlist;

function partitioned(all, one) {
  return {
    shortlist: one(all.filter((x) => x.eligibility === 'eligible')).slice(0, SHORTLIST_MAX),
    notConfirmed: one(all.filter((x) => x.eligibility === 'not_confirmed'))
      .slice(0, SHORTLIST_MAX)
      .map((x) => ({ ...x, notConfirmed: true })),
    excluded: one(all.filter((x) => x.eligibility === 'excluded')).map((x) => ({
      key: x.key,
      title: x.title,
      why: x.reasonText ?? null,
      // Why, as a phrase key for domain.js when the record has no words of its own.
      whyCode: x.reasonCode ?? null,
      req: x.excludedBy ?? null,
    })),
  };
}

// ---------- teams and regulated data (AUDIENCES.md §1 small office, regulated) ----------

/** Requirements that exclude: the ones said, and those the data class implies (offers.js). */
const hardOf = (values) => [
  ...new Set([
    ...requirementsOf(values),
    ...OFFERS.impliedRequirements(dataClassOf(values) ?? 'none'),
  ]),
];

/** Team plans (workspace admin records) for the stated seats, requirements and data class. */
function teamAll(values, market) {
  const args = {
    market: market.id,
    have: listOf(values.have),
    workspaceCustomer: values.workspaceCustomer ?? undefined,
    seats: numberOr(values.seats, 1),
    peak: numberOr(values.peakConcurrency) ?? undefined,
    requirements: requirementsOf(values),
    dataClass: dataClassOf(values) ?? undefined,
    needs: values.needs ?? undefined,
    org: values.org ?? undefined,
    spendPreference: values.spendPreference ?? 'any',
    dataBoundary: ['device_only', 'no_training'].includes(values.dataBoundary)
      ? values.dataBoundary
      : 'any',
  };
  const device = values.device ?? null;
  return cached(`team:${JSON.stringify(args)}:${device}`, () => {
    // The request's own checks (privacy boundary, free-only, the task's coverage) and the seat,
    // requirement and data-class checks are each evaluated in offers.js; a plan already held is
    // no exception to any of them.
    return OFFERS.teamPlansFor(args)
      .filter((p) => p.have || runsOn(p, device))
      .map((p) => {
        const x = planCandidate(p, market);
        const rows = p.requirements ?? [];
        const wanted = new Set([
          ...args.requirements,
          ...rows.filter((r) => r.implied).map((r) => r.key),
        ]);
        return {
          ...x,
          team: true,
          // The record's reason only when it is not a plain fit ("BAA: not offered").
          reasonText: p.eligibility === 'eligible' ? null : p.why,
          reason: x.have ? 'have' : 'team',
          admin: p.admin,
          meets: p.meets,
          seatRules: p.seatRules,
          requirementRows: rows,
          reasons: p.reasons,
          unresolved: rows
            .filter((r) => wanted.has(r.key) && r.outcome !== 'yes')
            .map((r) => r.key),
          excludedBy: rows.find((r) => wanted.has(r.key) && r.outcome === 'no')?.key ?? null,
          teamLicense: market.unknown
            ? {
                ...p.license,
                monthly: null,
                partial: true,
                unknowns: [...p.license.unknowns, 'market'],
              }
            : p.license,
          // How much of the data class's evidence the vendor states (EU personal data: EU
          // residency, a DPA): plans stating more lead, never leaving one out (QA 35).
          classEvidenceMet: p.evidence?.met.length ?? 0,
        };
      })
      .sort(
        (a, b) =>
          Number(b.have) - Number(a.have) ||
          Number(a.eligibility === 'not_confirmed') - Number(b.eligibility === 'not_confirmed') ||
          (a.eligibility === 'eligible' && b.eligibility === 'eligible'
            ? b.classEvidenceMet - a.classEvidenceMet
            : 0) ||
          byCost(a, b),
      );
  });
}

const teamCandidates = (values, market) =>
  teamAll(values, market).filter((x) => x.eligibility !== 'excluded');

const onePerProduct = (list) => {
  const seen = new Set();
  return list.filter((p) => p.have || (!seen.has(productId(p)) && seen.add(productId(p))));
};

function teamGroups(values, market) {
  const all = teamAll(values, market);
  // Products the speaker named come first, as on the personal shortlist.
  const named = listOf(values.products);
  const mine = all.filter((p) => named.includes(productId(p)));
  return partitioned([...mine, ...all.filter((p) => !mine.includes(p))], onePerProduct);
}

/** The subject whose evidence applies: the plan, the API vendor, the serving provider; else none. */
function subjectOf(x) {
  if (!x) return null;
  if (x.kind === 'plan') return { subjectId: x.id, kind: 'plan' };
  if (x.kind === 'api') return { subjectId: String(x.id).split(':')[0], kind: 'api' };
  if (x.kind === 'endpoint') return { subjectId: x.providerId, kind: 'endpoint' };
  return null;
}

/** What the vendor states per requirement for this candidate and data class (offers.js). */
function complianceOf(x, values) {
  const s = subjectOf(x) ?? { subjectId: '', kind: 'rental' };
  const dataClass = dataClassOf(values) ?? 'none';
  const requirements = [...new Set([...hardOf(values), ...niceOf(values)])];
  return cached(`comp:${s.kind}:${s.subjectId}:${dataClass}:${requirements}`, () =>
    OFFERS.complianceFor({ ...s, dataClass, requirements }),
  );
}

/**
 * An API or provider partitioned by the hard requirements: 'no' excludes, unclear lists apart. It
 * only ever tightens: excluded > not_confirmed > eligible, whatever the candidate already was
 * (over the context limit, device-only), and every exclusion reason is kept. On an API the
 * no-training boundary is the vendor's own no_training outcome (compliance.json).
 */
const ELIGIBILITY_RANK = { eligible: 0, not_confirmed: 1, excluded: 2 };
function withMeets(x, values) {
  const hard = hardOf(values);
  if (x.kind === 'api' && values.dataBoundary === 'no_training' && !hard.includes('no_training'))
    hard.push('no_training');
  if (!hard.length) return x;
  const { meets } = complianceOf(x, values);
  const outcome = (k) => meets[k] ?? 'not_confirmed';
  const excludedAll = hard.filter((k) => outcome(k) === 'no');
  const unresolved = hard.filter((k) => outcome(k) !== 'yes');
  const found = excludedAll.length ? 'excluded' : unresolved.length ? 'not_confirmed' : 'eligible';
  return {
    ...x,
    meets,
    unresolved,
    excludedBy: excludedAll[0] ?? x.excludedBy ?? null,
    excludedAll,
    eligibility: ELIGIBILITY_RANK[found] > ELIGIBILITY_RANK[x.eligibility] ? found : x.eligibility,
  };
}

/**
 * Evidence for a candidate and the data class: requirements the vendor states it meets (with the
 * fact, its source and date), those missing and why ('not_offered', 'not_confirmed', 'no_record'
 * for a rented machine, 'own_controls' for servers the buyer runs, 'signature' for an agreement
 * that is available but not signed), and the buyer's checklist questions. Never a verdict.
 */
function evidenceOf(x, values) {
  const dataClass = dataClassOf(values);
  if (!dataClass && !hardOf(values).length && !niceOf(values).length) return null;
  const ev = complianceOf(x, values);
  const vendor = Boolean(x && subjectOf(x));
  const rows = new Map(ev.requirements.map((r) => [r.key, r]));
  const fields = (k) => {
    const r = rows.get(k);
    return {
      value: r?.value ?? null,
      source: r?.source ?? null,
      checked: r?.checked ?? null,
      status: r?.status ?? 'unknown',
      ...(r?.note ? { note: r.note } : {}),
    };
  };
  const ownWhy = !x ? 'no_candidate' : x.kind === 'rental' ? 'no_record' : 'own_controls';
  const met = vendor
    ? ev.met.map((k) => ({ req: k, ...fields(k), agreement: AGREEMENTS.has(k) }))
    : [];
  const missing = [
    ...(vendor ? ev.missing : [...new Set([...ev.met, ...ev.missing])]).map((k) => ({
      req: k,
      why: !vendor ? ownWhy : ev.meets[k] === 'no' ? 'not_offered' : 'not_confirmed',
      ...fields(k),
    })),
    ...met.filter((m) => m.agreement).map((m) => ({ ...m, why: 'signature' })),
  ];
  return {
    dataClass,
    met,
    missing,
    nice: niceOf(values),
    checklist: dataClass ? OFFERS.checklistFor(dataClass) : [],
    subject: ev.subject,
  };
}

/** Seats billed for a plan, kept apart from how many use it at once (never multiplied by it). */
function licenseOf(x, values, market, newcomer = false) {
  if (x.kind !== 'plan') return null;
  // One person on the newcomer path is not told about seats or a licence.
  if (newcomer && numberOr(values.seats, 1) <= 1) return null;
  if (x.teamLicense) return x.teamLicense;
  const amount = market.unknown ? null : x.monthlyCost.amount;
  return {
    seats: numberOr(values.seats, 1),
    perSeat: x.perSeat ? (x.price?.value ?? null) : null,
    monthly: amount,
    currency: x.monthlyCost.currency,
    source: x.price?.source ?? null,
    checked: x.price?.checked ?? null,
    partial: amount == null || Boolean(x.monthlyCost.partial),
    unknowns: x.monthlyCost.unknowns,
    peak: numberOr(values.peakConcurrency),
  };
}

/** A service someone else runs: the peak is a load row of its own; its capacity is the vendor's. */
function vendorLoad(values) {
  const peak = numberOr(values.peakConcurrency);
  if (peak == null) return null;
  return {
    peakStreams: peak,
    vendorRun: true,
    basis: 'vendor',
    nodes: null,
    spare: null,
    atTarget: null,
    withNodeDown: null,
    unknowns: ['vendor_capacity'],
  };
}

// ---------- own servers, servers to buy, facility (AUDIENCES.md §1 on-prem, datacenter) ----------
const MIN_TPS = A.minUsableTps;
const MAX_NODES = 64;

/**
 * Load at `nodes` identical replicas of a build, from capacity.js (the model solve() uses):
 * sessions served at a usable speed, speed per session at the peak, and whether the peak fits.
 * A machine-scaled build (servers, Macs) spreads sessions over its machines; a GPU-scaled one
 * (a workstation with several GPUs) is one replica per machine. No node serves nothing.
 */
function replicaLoad(build, nodes, peak) {
  if (nodes < 1)
    return {
      nodes: 0,
      capacityStreams: 0,
      peakStreams: peak,
      tps: null,
      ttftSeconds: null,
      fits: false,
      pQueued: 1,
    };
  const machines = build.unit !== 'gpu';
  const r = capacityOf({
    ...build.input,
    count: machines ? nodes : build.gpus,
    concurrency: machines ? peak : Math.ceil(peak / nodes),
  });
  const unknown = r.reasonCode === 'kv_unknown' || r.reasonCode === 'speed_unknown';
  const capacityStreams =
    r.usableConcurrency == null ? null : r.usableConcurrency * (machines ? 1 : nodes);
  // Queueing and the 95th-percentile reply at the peak (QA wow13): capacity.js peakLoadOf.
  const queue = peakLoadOf({
    tps: r.perStreamTps,
    capacityStreams,
    peakStreams: peak,
    ttftSeconds: r.ttftSeconds,
    outputTokens: CHAT_OUTPUT_TOKENS,
  });
  return {
    nodes,
    capacityStreams,
    peakStreams: peak,
    tps: r.perStreamTps,
    ttftSeconds: r.ttftSeconds,
    pQueued: queue?.pQueued ?? null,
    replySeconds: queue?.replySeconds ?? null,
    p95ReplySeconds: queue?.p95ReplySeconds ?? null,
    ttftKnown: queue?.ttftKnown ?? null,
    fits: unknown ? null : Boolean(r.fits && r.perStreamTps >= MIN_TPS),
    limit: r.fits ? (r.perStreamTps >= MIN_TPS ? null : 'too_slow') : r.reasonCode,
  };
}

/** At target (every node up) and with one node down, for `nodes` nodes of a build. */
const loadAt = (build, nodes, spare, peak) => ({
  peakStreams: peak,
  basis: 'capacity',
  nodes,
  spare,
  atTarget: replicaLoad(build, nodes, peak),
  withNodeDown: replicaLoad(build, nodes - 1, peak),
  unknowns: [],
});

/**
 * Whether the electricity is a home's: someone for themselves (or not said), never a
 * colocation facility. A home pays the residential average, a company the commercial average;
 * the data-centre PUE applies in colocation only (offers.js energyRate).
 */
const homeOf = (values, colo = false) => !colo && (values.org == null || values.org === 'me');

/** The audience's one electricity basis, which every running cost of the build uses and names. */
export function energyOf(values, colo = false) {
  const state = values.state ?? 'US';
  const tariff = values.tariff ?? undefined;
  const pue = numberOr(values.pue) ?? undefined;
  const home = homeOf(values, colo);
  return cached(`energy:${state}:${tariff}:${pue}:${home}:${colo}`, () =>
    OFFERS.energyRate({ state, tariff, pue, home, colo }),
  );
}

/**
 * Facility energy for `itKw` of IT load (offers.js facilityCost) on the audience's basis
 * (energyOf): the stated state and tariff, a home's residential rate or a company's commercial
 * one, × the PUE stated, else the data-centre average in colocation and none on your own site.
 * Labelled with where each input came from; colocation's market reference only at its scale.
 */
function facilityFor(values, itKw, itKwStatus, colo) {
  const tariff = values.tariff ?? undefined;
  const pue = numberOr(values.pue) ?? undefined;
  const state = values.state ?? 'US';
  const home = homeOf(values, colo);
  const kw = itKw == null ? undefined : Math.round(itKw * 1000) / 1000;
  const f = cached(`facility:${state}:${tariff}:${kw}:${pue}:${colo}:${home}`, () =>
    OFFERS.facilityCost({ state, tariff, itKw: kw, pue, colo, home }),
  );
  const ref = f.lines.find((l) => l.key === 'colo');
  return {
    ...f,
    tariffBasis: values.tariff ? 'stated' : home ? 'home' : 'company',
    // The basis in words beside the cost ("home rate", "business rate × PUE 1.52").
    basisShort: energyOf(values, colo).short,
    pue: f.assumptions.find((a) => a.key === 'pue')?.value ?? null,
    pueAssumed: values.pue == null,
    stateAssumed: values.state == null,
    itKw: kw ?? null,
    itKwStatus: kw == null ? 'unknown' : itKwStatus,
    colo,
    coloReference: ref?.reference
      ? {
          value: ref.rate,
          unit: ref.rateUnit,
          scope: ref.reference?.scope ?? null,
          source: ref.source,
          checked: ref.checked,
        }
      : null,
  };
}

/**
 * A facility bill as a candidate cost: energy at the stated tariff, the rest named as unknown.
 * The energy is the machine's power rating drawn every hour of the month (D6): an upper bound,
 * said "up to", never a floor with "+".
 */
const facilityCostOf = (facility, market) =>
  priced(
    {
      amount: facility.monthly.amount,
      currency: facility.monthly.amount == null ? null : 'USD',
      basis: null,
      partial: facility.monthly.amount != null,
      upper: Boolean(facility.monthly.upper),
      unknowns: facility.monthly.unknowns,
      // Each figure beside its own page (D-3): the price per kWh of each energy line (EIA), and
      // the PUE where it is the sourced data-centre average (the Uptime Institute survey).
      sources: [
        ...facility.lines
          .filter((l) => l.amount != null)
          .map((l) => ({
            label: l.rateUnit ? `${l.label}: price per kWh` : l.label,
            url: l.source,
            checked: l.checked,
            status: l.status,
          })),
        ...facility.assumptions
          .filter((a) => a.source && facility.monthly.amount != null)
          .map((a) => ({ label: a.label, url: a.source, checked: a.checked, status: a.status })),
      ],
    },
    market,
    'facility',
  );

/**
 * The speaker's own server as a candidate: the local build (machine, model, version) serving the
 * stated peak, at target and with one machine down, and its electricity at the facility tariff.
 * Owned already: no upfront payment.
 */
function serverCandidate(values, own, market) {
  const base = localCandidate(values, own);
  if (!base) return null;
  const peak = numberOr(values.concurrency);
  const hw = own.hw;
  const build = {
    unit: hw.countUnit,
    gpus: hw.gpus,
    input: {
      modelId: own.model.id,
      recipe: own.chosen.key,
      hwId: values.hw,
      ram: values.ram != null ? Number(values.ram) : null,
      engineId: values.engine ?? null,
      contextTokens: own.opts.contextTokens,
      kvCache: values.kv ?? null,
      reserve: Boolean(values.reserve),
      ...gpuChoiceOf(values),
    },
  };
  const nodes = hw.countUnit === 'gpu' ? 1 : Number(values.count ?? 1);
  const rated = capacityOf({ ...build.input, count: hw.countUnit === 'gpu' ? hw.gpus : nodes });
  const facility = facilityFor(
    values,
    rated.powerW != null ? rated.powerW / 1000 : null,
    'inferred',
    false,
  );
  return {
    ...base,
    key: 'own_server',
    route: 'own_server',
    nodes,
    load: peak == null ? null : loadAt(build, nodes, 0, peak),
    facility,
    monthlyCost: facilityCostOf(facility, market),
    // The machine is bought: its price stays up front, beside the month's energy (D-1).
    upfront: base.upfront,
    reason: 'own_server',
    action: 'set:route:own_server',
  };
}

/**
 * Memory a system's GPU may use (QA 37): all of a dedicated GPU's, else the GPU's share of
 * unified memory (its catalog twin's documented share, else `unifiedGpuShare`), as everywhere
 * else in the estimator. null when the memory is not published.
 */
function systemGpuGb(s) {
  if (s.memoryGb == null) return null;
  if (s.memoryKind !== 'unified') return s.memoryGb;
  const twin = s.catalogHw ? catalog.hardware.find((h) => h.id === s.catalogHw) : null;
  return s.memoryGb * (twin ? gpuShare(twin) : A.unifiedGpuShare);
}

/** A unified-memory system offers.js let through whose GPU share is below `needGb`: excluded. */
function unifiedShort(s, needGb) {
  const usable = systemGpuGb(s);
  // A total under the need is already a reason (offers.js); only the GPU-usable part is added.
  if (
    s.memoryKind !== 'unified' ||
    usable == null ||
    usable >= needGb ||
    (s.memoryGb != null && s.memoryGb < needGb)
  )
    return s;
  // Also beside another reason (a desk-side box left out of a rack, D-4): the shortfall is still
  // said, so the GB needed reads the same in every reason.
  const short = `about ${Math.round(usable)} of its ${s.memoryGb} GB unified memory usable by the GPU (assumption); ${needGb} GB needed`;
  return {
    ...s,
    fit: 'excluded',
    reasons: [short, ...(s.reasons ?? [])],
    excludedBy: [...s.excludedBy, short],
  };
}

/** Years over which a purchase is spread to read it as a monthly figure (no resale or interest). */
const HARDWARE_YEARS = 3;
const amortisedMonthly = (amount) => usd(Math.round(amount / (HARDWARE_YEARS * 12)));

/** Why a server that holds the model is still not confirmed to serve the peak (data, not a bug). */
function notConfirmedWhy(load, kwPerNode) {
  return [
    load?.basis === 'memory'
      ? 'it holds the model by memory, but there is no speed estimate for this model on it, so serving the peak at a usable speed is not confirmed'
      : 'its speed at the peak is not confirmed',
    kwPerNode == null ? 'its power draw is not published, so the electricity is unknown' : null,
  ]
    .filter(Boolean)
    .join('; ');
}

/**
 * A system to buy, sized for the peak: with a catalog twin (catalogHw), nodes and speed come from
 * capacity.js; without one, from memory alone (sessions that fit), its speed not estimated, so
 * not confirmed. A spare node is added on request; price × nodes up front (quote: unknown).
 */
function systemCandidate(s, model, ctx, peak, spare, values, market) {
  const hw = s.catalogHw ? catalog.hardware.find((h) => h.id === s.catalogHw) : null;
  let load = null;
  let perNode = null;
  // Why a node that holds the model still serves no session: its estimated speed for one session.
  let slowText = null;
  // The build at the target sessions on every node up, as every screen reads it (figuresOf).
  let figures = null;
  let kwPerNode = s.powerKw?.max ?? null;
  let kwStatus = kwPerNode == null ? 'unknown' : (s.powerKw.status ?? 'sourced');
  if (hw) {
    const probe = capacityOf({
      modelId: model.id,
      hwId: hw.id,
      count: 1,
      concurrency: 1,
      contextTokens: ctx,
    });
    perNode = probe.usableConcurrency;
    if (probe.fits && perNode === 0 && probe.perStreamTps != null)
      slowText = `about ${Math.round(probe.perStreamTps * 10) / 10} tokens a second for one session with the ${probe.recipe} version (estimate), under the ${A.minUsableTps} a second counted as usable`;
    if (kwPerNode == null && probe.powerW != null) {
      kwPerNode = probe.powerW / 1000;
      kwStatus = 'inferred';
    }
    if (perNode > 0) {
      const build = {
        unit: hw.scaleOut?.unit ?? 'machine',
        gpus: probe.gpus,
        input: { modelId: model.id, recipe: probe.recipe, hwId: hw.id, contextTokens: ctx },
      };
      load = loadAt(build, Math.ceil(peak / perNode) + spare, spare, peak);
      // The same question replicaLoad asks of the nodes at target: a machine-scaled build spreads
      // the peak over its nodes; a GPU-scaled one is a copy per node, each with its share.
      const up = load.atTarget.nodes;
      const machines = build.unit !== 'gpu';
      const f = figuresOf({
        ...build.input,
        count: machines ? up : build.gpus,
        concurrency: machines ? peak : Math.ceil(peak / up),
        energy: energyOf(values, true),
      });
      if (f?.perStreamTps != null)
        figures = {
          perStreamTps: f.perStreamTps,
          aggregateTps: f.aggregateTps == null ? null : f.aggregateTps * (machines ? 1 : up),
          sessions: peak,
          nodes: up,
          fits: Boolean(f.fits && f.perStreamTps >= MIN_TPS),
          recipe: build.input.recipe,
          contextTokens: ctx,
          engineId: f.engineId ?? null,
        };
    }
  } else if (s.memoryGb != null) {
    const need = rentalNeedGb(model, 1, ctx);
    const kv = kvCacheGb(model, ctx);
    perNode = kv ? Math.floor((systemGpuGb(s) - (need.gb - kv) + 1e-9) / kv) : null;
    // A lower-bound cache proves a miss (0 sessions), never how many sessions fit.
    if (perNode > 0 && kvIsLowerBound(model)) perNode = null;
    if (perNode > 0) {
      const nodes = Math.ceil(peak / perNode) + spare;
      const at = (n) => ({
        nodes: n,
        capacityStreams: perNode * n,
        peakStreams: peak,
        tps: null,
        ttftMs: null,
        // Memory alone: too few sessions is a no; enough is unknown until speed is estimated.
        fits: perNode * n < peak ? false : null,
      });
      load = {
        peakStreams: peak,
        basis: 'memory',
        nodes,
        spare,
        atTarget: at(nodes),
        withNodeDown: at(nodes - 1),
        unknowns: ['speed'],
      };
    }
  }
  const nodes = load?.nodes ?? null;
  const tooMany = nodes != null && nodes > MAX_NODES;
  const price = s.price?.value ?? null;
  // Price × nodes, cent-rounded; null for a quote, an unknown node count or another market.
  const upfrontAmount =
    price != null && nodes != null && !market.unknown
      ? Math.round(price * nodes * 100) / 100
      : null;
  const facility = facilityFor(
    values,
    nodes != null && kwPerNode != null ? nodes * kwPerNode : null,
    kwStatus,
    true,
  );
  const month = facilityCostOf(facility, market);
  // Colocation rent at the published retail rate cards for this load (offers.js coloLine): a
  // range, not a quote; null where no rate card fits the state and the load.
  const coloRange = facility.lines.find((l) => l.key === 'colo')?.amountRange ?? null;
  const rent =
    coloRange?.low != null && coloRange?.high != null
      ? {
          low: coloRange.low,
          high: coloRange.high,
          currency: 'USD',
          basis: 'published retail rate cards, a range, not a quote',
          sources: (facility.lines.find((l) => l.key === 'colo')?.sources ?? []).map((x) => ({
            label: x.label,
            url: x.url,
            checked: x.checked,
          })),
        }
      : null;
  const eligibility =
    perNode != null && perNode < 1
      ? 'excluded'
      : tooMany
        ? 'excluded'
        : load?.basis === 'capacity' && load.atTarget.fits === true
          ? 'eligible'
          : 'not_confirmed';
  return {
    key: `system:${s.id}`,
    route: 'buy_or_colo',
    kind: 'system',
    id: s.id,
    title: s.title,
    // Said by its maker, height and GPUs ("Supermicro 4U 8-GPU server"): the product line's
    // model numbers and "Server Edition" are for the screen (N-1).
    spokenTitle:
      s.rackUnits != null && s.gpus > 1 ? `${s.vendor} ${s.rackUnits}U ${s.gpus}-GPU server` : null,
    vendor: s.vendor,
    nodes,
    perNode:
      perNode == null
        ? null
        : { sessions: perNode, basis: load?.basis ?? (hw ? 'capacity' : 'memory') },
    catalogHw: s.catalogHw ?? null,
    // The machine each node is, as the own route's hardware (the figure draws its GPUs and memory).
    machine: hw ? hardwareFor({ hw: hw.id }) : null,
    figures,
    facts: [
      fact('nodes', 'nodes', nodes, {
        status: nodes == null ? 'unknown' : 'inferred',
        row: 'setup',
      }),
      // Speed per session at the peak, as the load rows give it (QA 64: one figure, not "not
      // stated" beside "~60 tok/s each").
      ...(load?.atTarget?.tps != null
        ? [
            fact('tps', 'speed', Math.round(load.atTarget.tps * 10) / 10, {
              unit: 'tokens/s',
              status: 'estimated',
              note: `est. for each session at the peak of ${load.peakStreams} at once`,
              row: 'speed',
            }),
          ]
        : []),
      fact('gpus', 'GPUs per node', s.gpusFact ?? s.gpus, { row: 'capabilities' }),
      fact('memory', 'accelerator memory per node', s.memoryGbFact ?? s.memoryGb, {
        unit: 'GB',
        row: 'limits',
      }),
      fact('powerKw', 'power per node (max)', kwPerNode, {
        unit: 'kW',
        status: kwStatus,
        source: kwStatus === 'inferred' ? null : (s.powerKw?.source ?? null),
        checked: kwStatus === 'inferred' ? null : (s.powerKw?.checked ?? null),
        row: 'setup',
      }),
      fact('rackUnits', 'rack units per node', s.facts?.rackUnits ?? s.rackUnits, { row: 'setup' }),
      fact('price', 'price per node', price, {
        unit: 'USD',
        source: s.price?.source ?? null,
        checked: s.price?.checked ?? null,
        status: price == null ? 'unknown' : (s.price.status ?? 'sourced'),
        ...(s.price?.quote ? { note: 'quote required' } : {}),
      }),
    ],
    load,
    facility,
    // Cash over three years: the purchase plus the month's known cost × 36, colocation rent at its
    // published range (offers.js ownershipCost: `amount` at its low end, `low`–`high`; no resale,
    // interest or staff). No total without a price (a quote) or a month.
    threeYear:
      upfrontAmount != null && month.amount != null
        ? (() => {
            const own = OFFERS.ownershipCost({
              years: [HARDWARE_YEARS],
              capex: upfrontAmount,
              energyMonthly: month.amount,
              coloMonthly: rent,
              colo: true,
            })[0].own;
            return {
              years: HARDWARE_YEARS,
              amount: own.amount,
              low: own.low,
              high: own.high,
              currency: 'USD',
              partial: Boolean(month.partial || month.unknowns?.length),
            };
          })()
        : null,
    // The month is energy (`amount`) plus the colocation rent at its published range (`rent`,
    // D-2): `total` is the two together, a range, the figure every screen and the voice give.
    // The purchase is paid once: named in the month's "not included" with its amount (or quote).
    monthlyCost: {
      ...month,
      unknowns: rent
        ? (month.unknowns ?? []).filter((u) => !/colocation/i.test(u))
        : month.unknowns,
      rent,
      total:
        rent && month.amount != null
          ? {
              low: Math.round((month.amount + rent.low) * 100) / 100,
              high: Math.round((month.amount + rent.high) * 100) / 100,
            }
          : null,
      excludes: [
        {
          key: 'hardware',
          label: 'hardware purchase',
          amount: upfrontAmount,
          currency: 'USD',
          quote: Boolean(s.price?.quote),
          asOf: upfrontAmount == null ? null : (s.price?.checked ?? null),
          when:
            upfrontAmount == null
              ? undefined
              : `up front, about ${amortisedMonthly(upfrontAmount)} a month if spread over ${HARDWARE_YEARS} years`,
        },
      ],
    },
    upfront: {
      amount: upfrontAmount,
      currency: price != null && !market.unknown ? 'USD' : null,
      basis: null,
      basisCode: 'hardware',
      scope: 'nodes',
      nodes,
      quote: Boolean(s.price?.quote),
      // The day the store's price was read: shown beside it, the figure rounded (D-4).
      asOf: upfrontAmount == null ? null : (s.price?.checked ?? null),
      unknowns: [
        ...(s.price?.quote ? ['quote'] : price == null ? ['price'] : []),
        ...(nodes == null ? ['nodes'] : []),
      ],
      sources: s.price?.source
        ? [{ label: 'price', url: s.price.source, checked: s.price.checked }]
        : [],
    },
    privacy: null,
    start: s.start ?? null,
    affiliate: null,
    have: false,
    eligibility,
    reasonText: tooMany
      ? `would need more than ${MAX_NODES} nodes`
      : perNode != null && perNode < 1
        ? slowText
        : eligibility === 'not_confirmed'
          ? notConfirmedWhy(load, kwPerNode)
          : null,
    unresolved: eligibility === 'not_confirmed' ? ['speed_estimate'] : [],
    reasonCode: tooMany ? 'too_many_nodes' : perNode != null && perNode < 1 ? 'too_slow' : null,
    reason: 'system',
    action: `set:system:${s.id}`,
  };
}

/**
 * Brand-neutral order for purchases: confirmed first; then those fast at the peak (each session
 * at fastTps or more, the speedometer's "fast") before those only usable, so a cheap build is
 * never first for being slow (D-4); then known total up front, then title.
 */
const slowAtPeak = (x) => !(x.figures?.perStreamTps >= A.fastTps);
const byUpfront = (a, b) =>
  Number(a.eligibility !== 'eligible') - Number(b.eligibility !== 'eligible') ||
  Number(slowAtPeak(a)) - Number(slowAtPeak(b)) ||
  (a.upfront.amount ?? Infinity) - (b.upfront.amount ?? Infinity) ||
  a.title.localeCompare(b.title, 'en');

function systemGroups(values, market) {
  const model = catalog.models.find((m) => m.id === values.model);
  const peak = numberOr(values.concurrency);
  if (!model || peak == null) return { shortlist: [], notConfirmed: [], excluded: [], all: [] };
  const ctx = numberOr(values.ctx) ?? A.defaultContextTokens;
  const spare = numberOr(values.nodesSpare, 0);
  const key = [
    model.id,
    peak,
    ctx,
    spare,
    market.id,
    values.state,
    values.tariff,
    values.pue,
    values.org,
  ];
  return cached(`systems:${key.join(':')}`, () => {
    // A node must hold the model with one session; offers.js leaves out systems that cannot.
    // To a tenth of a GB, rounded up, so the figure in the reasons matches the dial's rounding.
    const need = neededGbShown(rentalNeedGb(model, 1, ctx).gb);
    // Servers for a rack (colocation is priced per rack kW): desk-side boxes are left out (D-4).
    const systems = OFFERS.onpremFor({ gpusNeeded: 1, memoryGb: need, rackMountOnly: true }).map(
      (s) => unifiedShort(s, need),
    );
    const sized = systems
      .filter((s) => s.fit !== 'excluded')
      .map((s) => systemCandidate(s, model, ctx, peak, spare, values, market))
      .sort(byUpfront);
    const groups = partitioned(sized, (list) => list);
    return {
      ...groups,
      excluded: [
        ...groups.excluded,
        ...systems
          .filter((s) => s.fit === 'excluded')
          .map((s) => ({
            key: `system:${s.id}`,
            title: s.title,
            why: s.excludedBy.join('; '),
            req: null,
          })),
      ],
      all: sized.filter((x) => x.eligibility !== 'excluded'),
    };
  });
}

// ---------- hybrid: legs with their own data class and traffic share (AUDIENCES.md §2) ----------

/** The traffic a hybrid leg serves its share of: these answers are scaled to the share. */
export const LEG_SCALED = ['requestsPerDay', 'concurrency', 'peakConcurrency'];

/** A stated number as one leg's share of it (`share` in %): rounded, never below 1. */
export const legShareOf = (v, share) =>
  v == null || v === '' ? v : Math.max(1, Math.round((Number(v) * share) / 100));

/** The decided values as one leg sees them: its route, and the traffic scaled to its share. */
function legValues(values, leg) {
  const pub = leg.dataClass === 'public';
  // The must-haves the data class locks on (health: BAA), answered for the whole build (D3).
  const locked = pub ? OFFERS.impliedRequirements(dataClassOf(values) ?? 'none') : [];
  const kept = listOf(values.requirements).filter((r) => !locked.includes(r));
  const out = {
    ...values,
    route: leg.route,
    // The data class said (health, legal …) is the restricted data's: a public-text leg carries
    // none, so its must-haves (a BAA for health data) never remove that leg's options, nor do the
    // ones that class locked on.
    dataClass: pub ? 'none' : values.dataClass,
    ...(locked.length && values.requirements != null
      ? { requirements: kept.length ? kept.join(',') : 'none' }
      : {}),
  };
  for (const id of LEG_SCALED) out[id] = legShareOf(values[id], leg.share);
  return out;
}

/**
 * In a hybrid, the build you run yourself (the own-server or own-device leg) serves its share of
 * the traffic, not all of it: the values the build is sized by (sessions, requests), scaled to
 * that share. Anything else (no hybrid, no such leg, shares not stated) is returned as it is.
 */
function ownLegSized(values) {
  if (values.route !== 'hybrid') return values;
  const leg = legsOf(values.legs).find(
    (l) => (l.route === 'own_server' || l.route === 'own_device') && l.share > 0,
  );
  return leg ? { ...legValues(values, leg), route: values.route } : values;
}

/**
 * What a split buys up front: the price of the hardware of each leg on your own equipment
 * (serverCandidate, localCandidate `upfront`), summed; `partial` when such a leg has no price.
 * null when no leg buys anything.
 */
function legsUpfront(legs) {
  const own = legs.filter(
    (l) => l.share > 0 && (l.route === 'own_server' || l.route === 'own_device'),
  );
  if (!own.length) return null;
  const bought = own.filter((l) => l.candidate?.upfront?.amount != null);
  // What the sum covers (D-2): whole computers ('system'), or graphics cards alone ('gpu',
  // 'gpus'), the rest of those computers unpriced; null when nothing is priced.
  const cards = bought.reduce((n, l) => n + (l.candidate.upfront.cards ?? 0), 0);
  return {
    amount: bought.length ? bought.reduce((s, l) => s + l.candidate.upfront.amount, 0) : null,
    currency: 'USD',
    partial: bought.length < own.length,
    cover: !bought.length ? null : cards > 1 ? 'gpus' : cards === 1 ? 'gpu' : 'system',
    sources: bought.flatMap((l) => l.candidate.upfront.sources ?? []),
  };
}

/**
 * Each leg with its candidate from the leg route's own logic (the chosen build for a server or
 * computer; else the first of that route's shortlist, marked as an example), its cost at its
 * share, and no fallback: a leg that is down sends nothing to another leg. The total is the sum
 * of known leg costs; a leg without a cost leaves it partial, named.
 */
function hybridOf(values, ownFor, market, enrich) {
  const legs = legsOf(values.legs).map((leg) => {
    let candidate = null;
    let chosen = false;
    const v = legValues(values, leg);
    const hosted = HOSTED_ROUTES.includes(leg.route);
    // The step that picks this leg's option: the hosted route's own pick (its shortlist at this
    // leg's share), or the model and machine of a build you run yourself.
    const slot = hosted ? CHOSEN_SLOT[leg.route] : values.model ? 'hw' : 'model';
    if (leg.share > 0) {
      // The build is sized for this leg's share of the sessions, not for all of them.
      const own = leg.route === 'own_server' || leg.route === 'own_device' ? ownFor(v) : null;
      const picked =
        hosted && values[slot] != null
          ? (candidatesFor(leg.route, v, market).find(
              (x) => String(x.id) === String(values[slot]),
            ) ?? null)
          : null;
      chosen = Boolean(picked);
      candidate =
        leg.route === 'own_server'
          ? serverCandidate(v, own, market)
          : leg.route === 'own_device'
            ? localCandidate(v, own)
            : (picked ?? shortlistFor(leg.route, v, market)[0] ?? null);
    }
    const example = Boolean(candidate && hosted && !chosen);
    return {
      ...leg,
      candidate: candidate ? enrich(candidate, v) : null,
      example,
      chosen,
      // "Choose" (or "Change") this leg: opens the step that picks it, once the leg has a share.
      pick: leg.share > 0 && slot ? { slot, action: `focus:${slot}` } : null,
      monthlyCost: candidate?.monthlyCost ?? {
        amount: null,
        currency: null,
        partial: false,
        unknowns: [leg.share == null ? 'share' : 'leg'],
      },
      fallback: false,
    };
  });
  if (!legs.length)
    return {
      legs: [],
      hybridTotal: null,
      legsReady: false,
      legsBlocked: false,
      legsBlockedReason: null,
      legsUnconfirmed: false,
      legsUnconfirmedReason: null,
      legSplits: [],
      legPick: null,
      legPickIndex: null,
    };
  // "Device only" is decided at the routing decision: any leg that runs on someone else's machine
  // contradicts it, whatever the preset or a shared link says about readiness.
  // Only this device satisfies it: a leg on your own server is off-device too.
  const deviceOnly = values.dataBoundary === 'device_only';
  for (const l of legs)
    if (deviceOnly && l.route !== 'own_device')
      l.blocked = HOSTED_ROUTES.includes(l.route) ? LEAVES_DEVICE : LEG_ELSEWHERE;
  const legsBlocked = legs.some((l) => l.blocked);
  for (const l of legs) if (l.blocked) l.pick = null;
  // A hosted leg whose options are all unconfirmed (its data handling under no-training, or its
  // size) has no declared destination: never ready, and it says why.
  for (const l of legs)
    if (
      (values.dataBoundary === 'no_training' || l.route === 'rented_gpu') &&
      !l.blocked &&
      l.share > 0 &&
      !l.candidate &&
      HOSTED_ROUTES.includes(l.route)
    ) {
      const g = groupsFor(l.route, legValues(values, l), market);
      if (!g.shortlist.length && g.notConfirmed.length) {
        l.unconfirmed = true;
        l.unconfirmedReason =
          g.notConfirmed[0].reasonText ??
          (values.dataBoundary === 'no_training'
            ? NO_PRIVACY_RECORD
            : 'its memory need is not confirmed (the cache size is incomplete)');
      }
    }
  const unconfirmedLeg = legs.find((l) => l.unconfirmed);
  const legsUnconfirmed = Boolean(unconfirmedLeg);
  const known = legs.filter((l) => l.monthlyCost.amount != null);
  const sharesSet = legs.every((l) => l.share != null);
  const shareSum = legs.reduce((s, l) => s + (l.share ?? 0), 0);
  // Share presets beside the split (each a legs value the step accepts: legEdits' share splits).
  const legSplits = (SPLIT_PRESETS[legs.length] ?? []).map((split) => ({
    shares: split,
    action: `set:legs:${legsValue(legs.map((l, i) => ({ ...l, share: split[i] })))}`,
    current: legs.every((l, i) => l.share === split[i]),
  }));
  // The hosted leg whose option is picked next: its route's pick step is asked, on its shortlist.
  // Every hosted leg picked: the first one's shortlist stays, its pick marked, to change it.
  const hostedLegs = legs.filter((l) => l.pick && HOSTED_ROUTES.includes(l.route));
  const next = hostedLegs.find((l) => !l.chosen && !l.unconfirmed) ?? hostedLegs[0];
  return {
    legChosen: next?.chosen ? next.candidate : null,
    legs,
    hybridTotal: {
      // A split that cannot be used bills nothing: its total is blocked, never the sum of the legs.
      // Exact: rounding to cents here would turn a $0.005 leg into "$0"; words round it.
      amount:
        known.length && !legsBlocked ? known.reduce((s, l) => s + l.monthlyCost.amount, 0) : null,
      // A leg at an intro price: the total once it ends.
      ...(known.some((l) => l.monthlyCost.regular) && !legsBlocked
        ? {
            regular: {
              amount: known.reduce((s, l) => s + (OFFERS.rankCost(l.monthlyCost) ?? 0), 0),
              from: known.find((l) => l.monthlyCost.regular).monthlyCost.regular.from,
            },
            promo: { ...known.find((l) => l.monthlyCost.promo).monthlyCost.promo },
          }
        : {}),
      currency: known.length && !legsBlocked ? 'USD' : null,
      blocked: legsBlocked,
      partial: legs.some((l) => l.monthlyCost.amount == null || l.monthlyCost.partial),
      unknowns: legs.filter((l) => l.monthlyCost.amount == null).map((l) => l.key),
      shareSum,
      sharesSet,
      // Worked out from use or power, not a published fee: words round it (units.js approx).
      estimate: known.some((l) => estimated(l.monthlyCost)),
      // The part of the month that is energy (a leg on your own equipment), named as energy.
      energy:
        !legsBlocked && known.some((l) => l.monthlyCost.basisCode === 'facility')
          ? known
              .filter((l) => l.monthlyCost.basisCode === 'facility')
              .reduce((s, l) => s + l.monthlyCost.amount, 0)
          : null,
      // Hardware bought for a leg on your own equipment, paid once (D-1): its known prices, and
      // whether one is not priced.
      upfront: legsBlocked ? null : legsUpfront(legs),
    },
    legSplits,
    legPick: next?.route ?? null,
    legPickIndex: next?.index ?? null,
    legsBlocked,
    legsBlockedReason: legsBlocked ? LEGS_LEAVE_DEVICE : null,
    legsUnconfirmed,
    legsUnconfirmedReason: unconfirmedLeg?.unconfirmedReason ?? null,
    legsReady:
      !legsBlocked && !legsUnconfirmed && legs.length >= 2 && sharesSet && shareSum === 100,
  };
}

/** Hybrid edits offered as options: shares that add up to 100, add, remove, a leg's data class. */
const SHARE_SPLITS = {
  1: [[100]],
  2: [90, 80, 70, 60, 50, 40, 30, 20, 10].map((a) => [a, 100 - a]),
  3: [
    [34, 33, 33],
    [50, 25, 25],
    [25, 50, 25],
    [25, 25, 50],
    [60, 20, 20],
    [80, 10, 10],
  ],
};
/** The few share presets shown beside a split (all among SHARE_SPLITS, so the step accepts them). */
const SPLIT_PRESETS = {
  2: [
    [30, 70],
    [50, 50],
    [70, 30],
  ],
  3: [
    [34, 33, 33],
    [50, 25, 25],
    [60, 20, 20],
  ],
};
export const LEG_CLASSES = ['restricted', 'internal', 'public'];

/** The split a set of legs starts from (a preset, so its cost is known at once): even shares. */
const evenSplit = (list) => {
  const split = SPLIT_PRESETS[list.length]?.find((s) => s.every((x) => Math.abs(x - s[0]) <= 1)) ??
    SHARE_SPLITS[list.length]?.[0] ?? [null];
  return list.map((l, i) => ({ ...l, share: split[i] ?? null }));
};

function legEdits(values) {
  const legs = legsOf(values.legs);
  if (!legs.length) return [];
  const out = [];
  const add = (kind, list, extra = {}) =>
    out.push({ id: legsValue(list), kind, legs: list, ...extra });
  for (const split of SHARE_SPLITS[legs.length] ?? [])
    add(
      'share',
      legs.map((l, i) => ({ ...l, share: split[i] })),
    );
  if (legs.length < 3)
    for (const route of LEG_ROUTES.filter((r) => !legs.some((l) => l.route === r)))
      add('add', evenSplit([...legs, { route, dataClass: 'public' }]), { route });
  if (legs.length > 2)
    legs.forEach((leg, i) => add('remove', evenSplit(legs.filter((_, j) => j !== i)), { leg }));
  legs.forEach((leg, i) => {
    const next = LEG_CLASSES[(LEG_CLASSES.indexOf(leg.dataClass) + 1) % LEG_CLASSES.length];
    add(
      'class',
      legs.map((l, j) => (j === i ? { ...l, dataClass: next } : l)),
      { leg, next },
    );
  });
  // The current value stays a valid answer (it may not be one of the edits).
  if (!out.some((o) => o.id === values.legs)) add('current', legs);
  const seen = new Set();
  return out.filter((o) => !seen.has(o.id) && seen.add(o.id));
}

/** Chips that toggle one requirement in a step holding several ("sso,baa"); "none" stands alone. */
function toggles(slotId, current, keys, locked = []) {
  const on = listOf(current);
  return keys.map((key) => {
    const isLocked = locked.includes(key);
    const isOn = isLocked || on.includes(key);
    const next =
      key === 'none'
        ? isOn
          ? []
          : ['none']
        : isOn && !isLocked
          ? on.filter((k) => k !== key)
          : [...new Set([...on.filter((k) => k !== 'none'), key])];
    return {
      key,
      on: isOn,
      locked: isLocked,
      // A locked chip's action keeps it on; its chip id carries the wording for it.
      chip: isLocked ? `${key}_locked` : key,
      action: next.length ? `set:${slotId}:${next.join(',')}` : `clear:${slotId}`,
    };
  });
}

/** The slot that holds the chosen candidate of a route. */
export const CHOSEN_SLOT = {
  assistant_app: 'hostedPlan',
  model_api: 'apiModel',
  hosted_weights: 'endpoint',
  rented_gpu: 'rental',
  buy_or_colo: 'system',
};

/**
 * What the route views and narration read: the route (and for a hybrid its legs' routes), market,
 * stated scenario, the shortlist for the active route (for "from my code" without a route yet: the
 * best of each developer route) with those listed apart or left out, the chosen candidate, the
 * best candidate per route (to compare routes), and for the chosen candidate (else the first on
 * the shortlist) its licence, load, facility and evidence rows.
 */
function routesOf(values, own, ownFor, talk = {}, onTops = null) {
  const route = ROUTES.includes(values.route) ? values.route : null;
  const market = marketOf(values);
  const hostedLoad = vendorLoad(values);
  // A score measured with reasoning on (an arena entry's "(High)") assumes tokens a usage bill
  // counted from reply lengths leaves out: named as not counted, never silently dropped.
  const reasoningCost = (cost, reasoning) => {
    if (!cost || !reasoning || cost.basisCode !== 'usage') return cost;
    const word = `reasoning tokens (the score is at ${reasoning} reasoning)`;
    if (cost.unknowns?.includes(word)) return cost;
    return {
      ...cost,
      partial: cost.amount != null,
      unknowns: [...(cost.unknowns ?? []), word],
    };
  };
  // `at`: the values the candidate was sized for (a hybrid leg's share of the traffic, not all of it).
  const enrich = (x, at = values) => {
    if (!x) return x;
    const quality = qualityOf(x, at);
    return {
      ...x,
      license: licenseOf(x, at, market, Boolean(talk.newcomer)),
      load:
        x.kind === 'system' || x.route === 'own_server'
          ? x.load
          : HOSTED_ROUTES.includes(x.route)
            ? vendorLoad(at)
            : null,
      facility: x.facility ?? null,
      evidence: evidenceOf(x, values),
      quality,
      monthlyCost: reasoningCost(x.monthlyCost, quality?.score?.reasoning),
    };
  };
  // The best candidate of each route (to compare routes; sizing every rental for the model is
  // most of a context's work) and the economics references, made when first asked for: by a
  // candidate's economics, the own-server focus, or the context's `routeTops`.
  let tops = null;
  let econCtx = null;
  const econ = (x) =>
    x && Object.assign(x, { economics: OFFERS.economicsFor(x, (topsOf(), econCtx)) });
  const topsOf = () => {
    if (tops) return tops;
    tops = {};
    // Each route's cheapest-first top; an API's and a provider's shortlist lead with their best
    // score or speed, so their top (and the economics' reference) is the cheapest eligible one.
    for (const r of HOSTED_ROUTES)
      tops[r] = enrich(
        r === 'model_api' || r === 'hosted_weights'
          ? (groupsFor(r, values, market).cheapest ?? null)
          : (shortlistFor(r, values, market)[0] ?? null),
      );
    tops.own_device = localCandidate(values, own);
    tops.own_server = enrich(serverCandidate(values, own, market));
    tops.buy_or_colo = enrich(shortlistFor('buy_or_colo', values, market)[0] ?? null);
    // Unit economics (offers.js economicsFor): cost per million output tokens, the break-even
    // against the cheapest API at this use, and cash over 1/3/5 years beside a rental of the same
    // size. Numbers only; the views word them (candidate-view.js perMtokText, tcoText).
    // A rental sized for the sessions the own build serves (its `concurrency`), so the cash over
    // time compares like with like; hosted routes are sized for their peak.
    const ownSessions = numberOr(values.concurrency);
    const peakSessions = numberOr(values.peakConcurrency, 1);
    econCtx = {
      scenario: scenarioOf(values),
      reference: tops.model_api,
      rental:
        ownSessions != null && ownSessions !== peakSessions
          ? (shortlistFor('rented_gpu', { ...values, peakConcurrency: ownSessions }, market)[0] ??
            null)
          : tops.rented_gpu,
      rentalSessions: ownSessions ?? peakSessions,
      state: values.state ?? 'US',
      // The audience's one electricity basis (energyOf): never a second tariff for the same build.
      tariff: values.tariff ?? null,
      pue: numberOr(values.pue) ?? null,
      home: homeOf(values),
    };
    for (const r of Object.keys(tops)) econ(tops[r]);
    onTops?.(tops);
    return tops;
  };
  const hybrid =
    route === 'hybrid'
      ? hybridOf(values, ownFor, market, enrich)
      : {
          legs: [],
          hybridTotal: null,
          legsReady: false,
          legsBlocked: false,
          legsBlockedReason: null,
          legsUnconfirmed: false,
          legsUnconfirmedReason: null,
          legSplits: [],
          legPick: null,
          legPickIndex: null,
        };
  // A hybrid's hosted leg being picked: its route's shortlist, sized for the leg's share.
  const pickLeg = hybrid.legPick ? legsOf(values.legs)[hybrid.legPickIndex] : null;
  const at = pickLeg ? legValues(values, pickLeg) : values;
  const full = (x) => econ(enrich(x, at));
  let groups = { shortlist: [], more: [], notConfirmed: [], excluded: [] };
  if (route && (HOSTED_ROUTES.includes(route) || route === 'buy_or_colo'))
    groups = groupsFor(route, values, market);
  else if (pickLeg) groups = groupsFor(pickLeg.route, at, market);
  else if (!route && values.fromCode) {
    const api = shortlistFor('model_api', values, market);
    const t = topsOf();
    groups.shortlist = [api[0], t.hosted_weights, t.rented_gpu, api[1], api[2]]
      .filter(Boolean)
      .slice(0, SHORTLIST_MAX);
  }
  const shortlist = groups.shortlist.map(full);
  const slot = CHOSEN_SLOT[route] ?? null;
  const chosenId = slot ? values[slot] : null;
  const candidate =
    chosenId != null
      ? full(
          candidatesFor(route, values, market).find((x) => String(x.id) === String(chosenId)) ??
            null,
        )
      : null;
  const focus = candidate ?? (route === 'own_server' ? topsOf().own_server : shortlist[0]) ?? null;
  const have = listOf(values.have);
  const workspacePlan =
    candidate?.kind === 'plan'
      ? candidate
      : ((hybrid.legs ?? []).find((l) => l.candidate?.kind === 'plan')?.candidate ?? null);
  // Ask whether the visitor already has Google Workspace whenever a chosen Workspace plan has an
  // active new-customer-only offer (unless a Workspace plan in `have` already identifies them as
  // an existing customer).
  const workspaceCustomerAsk = Boolean(
    workspacePlan?.product === 'Google Workspace' &&
    (workspacePlan.monthlyCost?.terms ?? []).some(
      (t) => t.promo?.newCustomersOnly || t.conditionalPromo?.newCustomersOnly,
    ),
  );
  const requirementKeys = OFFERS.REQUIREMENTS;
  // The must-haves of the leg being picked (a hybrid's public-text leg carries no data class, so
  // health data's BAA binds only the restricted leg); otherwise of the whole build.
  const hard = hardOf(at);
  // The must-haves the build's data class locks on (health: BAA): the question is the whole
  // build's, a hybrid's too, whichever leg is being picked (D3); legValues keeps them off a
  // public-text leg.
  const implied = OFFERS.impliedRequirements(dataClassOf(values) ?? 'none');
  return {
    route,
    legsDeviceOnly: values.dataBoundary === 'device_only',
    routes: activeRoutes(values),
    hostedRoute: HOSTED_ROUTES.includes(route),
    serverRoute: SERVER_ROUTES.includes(route),
    market,
    scenario: scenarioOf(values),
    // The values the options being picked are sized for: the hybrid leg's share of the traffic
    // (its shortlist and its step's options), else none (the visitor's own answers).
    pickValues: pickLeg ? at : null,
    // That leg and its share, for the words that say the costs are for its share, not the whole.
    legShare:
      pickLeg && pickLeg.share > 0 && pickLeg.share < 100
        ? { route: pickLeg.route, share: pickLeg.share }
        : null,
    // The quality task the cards score (chosen, or the one the stated need stands for).
    task: taskOf(values),
    shortlist,
    notConfirmed: groups.notConfirmed.map(full),
    // Every other eligible option (APIs), ranked, for Show all.
    more: (groups.more ?? []).map(full),
    // The benchmark the API picks compare (null when none is shared).
    rankBench: groups.bench ?? null,
    excluded: groups.excluded,
    candidate,
    chosenSlot: slot,
    // The context's `routeTops` (deriveContext): read through topsOf, made when first read.
    topsOf,
    havePlans: have.length ? plansOf(values, market).filter((p) => have.includes(p.id)) : [],
    workspaceCustomerAsk,
    org: values.org ?? null,
    teamOrg: TEAM_ORGS.has(values.org),
    requirements: requirementsOf(values),
    niceToHave: niceOf(values),
    hardRequirements: hard,
    dataClass: values.dataClass ?? null,
    license: focus?.license ?? null,
    load: focus?.load ?? (HOSTED_ROUTES.includes(route) ? hostedLoad : null),
    facility: focus?.facility ?? null,
    evidence: focus ? focus.evidence : evidenceOf(null, values),
    ...hybrid,
    baaRequired: implied.includes('baa'),
    // Done on the must-haves with nothing else picked answers them with these (engine.js skip):
    // chosen, named in the reply, never "skipped" (D3).
    requirementsLocked: implied,
    // A requirement the data class implies (health: BAA) is locked in as a must-have: pressed and
    // unchangeable, never a nice-to-have, and "nothing special" is not on offer beside it. It
    // leads the chips: the question opens on the page with it and the others it asks about, never
    // on a later page with the first ones behind "Previous" (rail.js shows the current pick's page).
    requirementChips: toggles(
      'requirements',
      values.requirements,
      implied.length
        ? [...implied, ...requirementKeys.filter((k) => !implied.includes(k))]
        : [...requirementKeys, 'none'],
      implied,
    ),
    // The must-haves the question still offers: those not picked yet, nor locked on (S-5).
    requirementsOpen: requirementKeys.filter(
      (k) => !implied.includes(k) && !listOf(values.requirements).includes(k),
    ),
    niceChips: toggles(
      'niceToHave',
      values.niceToHave,
      requirementKeys.filter((k) => !hard.includes(k) && !implied.includes(k)),
    ),
  };
}

/** Each model family with what the catalog holds for it, for its details: how many models, their
 * names, the smallest and largest by parameters, the newest and their licences. */
const FAMILIES = catalog.families.map((f) => {
  const ms = catalog.models.filter((m) => m.family === f.id);
  if (!ms.length) return f;
  const bySize = [...ms].sort((a, b) => sizeParamsOf(a) - sizeParamsOf(b));
  const newest = ms.reduce((a, b) => (String(b.created) > String(a.created) ? b : a));
  return {
    ...f,
    modelCount: ms.length,
    modelNames: ms.map((m) => `${m.l1} ${m.l2}`).join(', '),
    smallest: bySize[0].params,
    largest: bySize.at(-1).params,
    newestName: `${newest.l1} ${newest.l2}`,
    newestCreated: newest.created ?? null,
    licences: [...new Set(ms.map((m) => m.licence).filter(Boolean))].join(', ') || null,
  };
});

// The model and machine lists rate every entry for the build (placements, speeds), and a turn asks
// for them many times while it is worked out and drawn: each list is made once per input. The rows
// are shared, so frozen; every caller gets its own array.
function remembered(keyOf, make, max = 32) {
  const memo = new Map();
  return (c) => {
    const key = keyOf(c);
    let rows = memo.get(key);
    if (!rows) {
      if (memo.size >= max) memo.delete(memo.keys().next().value);
      rows = make(c).map(Object.freeze);
      memo.set(key, rows);
    }
    return [...rows];
  };
}

/**
 * Whether a provider serves the open model at a checked price (its own sheet or the Hugging Face
 * router's), not models.dev community prices alone. Read once per model, when a step asks.
 */
const checkedPrice = new Map();
function pricesChecked(id) {
  let v = checkedPrice.get(id);
  if (v == null) {
    v = OFFERS.endpointsFor({ openModelId: id }).some(
      (e) => e.priceFrom !== 'community' && e.price.in != null && e.price.out != null,
    );
    checkedPrice.set(id, v);
  }
  return v;
}

/** Named collections that slot options are built from ("options": { "from": … }). */
export const COLLECTIONS = {
  families: () => FAMILIES,
  needs: () => catalog.needs ?? [],
  // The tasks quality.json scores models on (the task step of the API and hosted routes): `sub`
  // what its benchmark measures (Advanced), `plain` the work in everyday words (Simple).
  tasks: () =>
    TASKS().map((t) => ({
      id: t.id,
      label: t.label,
      sub: t.ask.replace(/^./, (ch) => ch.toUpperCase()),
      plain: (t.plain ?? t.ask).replace(/^./, (ch) => ch.toUpperCase()),
      icon: TASK_ICON[t.id] ?? 'chat',
    })),
  devices: () => catalog.devices ?? [],
  models: Object.assign(
    remembered(
      (c) => JSON.stringify([c.hw, c.opts]),
      (c) =>
        catalog.models.map((m) => ({
          ...withNames(m),
          fit: modelStatus(m, c.hw, c.opts),
          // A provider serves it at a checked price (the hosted model step ranks those first).
          get pricesChecked() {
            return pricesChecked(m.id);
          },
        })),
    ),
    // The rows' ids alone (domain.js `offers`): a turn that only checks an answer still stands
    // rates no model.
    { ids: () => MODEL_IDS },
  ),
  hardware: Object.assign(
    remembered(
      (c) => JSON.stringify([c.values, c.opts, c.concurrency, c.hw?.id, c.model?.id]),
      hardwareForModel,
    ),
    { ids: (c) => (phoneRows(c) ? PHONE_IDS : COMPUTER_IDS) },
  ),
  // Phones and tablets (catalog `class: "phone"`), for "Which phone?" on the device step.
  phones: () => catalog.hardware.filter(isPhone),
  ram: () => catalog.ram,
  usageProfiles: () => catalog.usageProfiles ?? [],
  bitWidths: () =>
    [...new Set(catalog.models.flatMap((m) => m.artifacts.map((a) => a.bits)))]
      .filter((bits) => bits < A.fullPrecisionBits)
      .sort((a, b) => b - a)
      .map((bits) => ({ bits })),
  placements: (c) => {
    if (!c.model || !c.hw) return [];
    // Versions an engine serving the stated use runs here (a chat window, an API): only those are
    // suggested, and the others are refused for that use (schema `recipe`).
    const forUse = usableFor(c.hw, c.values.usage, serverRoleOf(c.values));
    const tags = recipeTags(c.model, c.hw, c.opts, forUse);
    const fastest = fastestPlacement(c.model, c.hw, c.opts, forUse)?.artifact ?? null;
    const all = placements(c.model, c.hw, c.opts);
    // The explicit preferences: "best quality" is the largest version that fits (16-bit too, as
    // asked) and that the chosen engine runs, "most headroom" the smallest; the unasked
    // suggestion is bestOf (tag `suggested`, or `best` when it is the largest).
    const fits = all.filter(
      (p) =>
        FITS.has(p.fit) &&
        forUse(p) &&
        (!c.engine || enginesFor(c.hw, p.artifact, p).some((e) => e.id === c.engine.id)),
    );
    return all.map((p) => ({
      ...atStart(c.model, p, c.hw, c.opts, placed(c.model, p, c.hw, c.opts.othersGb)),
      tag: tags.get(p.artifact) ?? null,
      // The tag's words: a suggested version claims nearly the best quality only when it keeps
      // 8 or more bits (the cap bestOf picks within); a lower-bit one says it gives some up.
      tagWord: tagWordOf(tags.get(p.artifact), p.artifact.bits),
      // Why the suggested version (estimator bestOf) is the pick: what it trades.
      ...bestWhyOf(
        p.artifact === tags.pick ? tags.because : null,
        p,
        all.find((q) => tags.get(q.artifact) === 'best'),
        (q) => startTpsOf(c.model, q, c.hw, c.opts),
      ),
      top: p === fits[0],
      smallest: p === fits.at(-1),
      // What the "fastest" preference picks: the quickest usable version, whatever tag it shows.
      fastest: p.artifact === fastest,
      // Some engine that runs it here serves the stated use.
      forUse: forUse(p),
    }));
  },
  contexts: (c) =>
    contextsOf(c.model, c.hw).map((x) => {
      const tooLong = Boolean(c.model?.contextMax && x.tokens > c.model.contextMax);
      if (!c.chosen) return { ...x, tooLong };
      const artifact = c.model.artifacts.find((a) => artifactKey(c.model, a) === c.chosen.key);
      const opts = { ...c.opts, contextTokens: x.tokens };
      const p = placeArtifact(c.model, artifact, c.hw, opts);
      return {
        ...atStart(c.model, p, c.hw, opts, placed(c.model, p, c.hw, c.opts.othersGb)),
        ...x,
        tooLong,
      };
    }),
  // KV-cache precisions the chosen engine documents (catalog `kvCache`), the 8-bit one marked
  // when it changes fit or speed materially for this build.
  kvCaches: (c) =>
    (c.engine?.kvCache?.options ?? []).map((o) => ({
      ...o,
      engineName: c.engine.name,
      suggested: c.kvTip?.id === o.id,
    })),
  // Several GPUs: the splits the chosen engine offers and the paths between the GPUs, each with
  // this build's speed on it (gpuOptionsOf).
  gpuSplits: (c) => c.gpuOptions?.splits ?? [],
  gpuLinks: (c) => c.gpuOptions?.links ?? [],
  // Engines for this kind of machine (phone apps on phones, computer engines elsewhere), each with
  // the chosen version's speed on it at a conversation's start (`engineTps`, est.; a public
  // measurement where one matches, `engineMeasured`). An engine estimated much slower than
  // another that runs it here is not "best for" anything on this build (`bestFor` is emptied, so
  // no recommendation rule picks it).
  engines: (c) => {
    const shared = serverRoleOf(c.values);
    const list = ENGINES.filter((e) => (e.class === 'phone') === isPhone(c.hw)).map((e) => {
      const format = c.chosen?.format ?? null;
      const artifact = c.chosen
        ? c.model.artifacts.find((a) => artifactKey(c.model, a) === c.chosen.key)
        : null;
      const limit = format ? sessionLimit(e, format) : null;
      const compatible = c.chosen
        ? c.chosen.engines.includes(e.id)
        : c.hw
          ? (c.model?.artifacts ?? []).some((a) => runs(e, a, c.hw))
          : true;
      const on = c.chosen && compatible ? engineSpeedOf(c, e) : null;
      return {
        ...e,
        compatible,
        // A chat window the people using it can open here (servesUse).
        chatHere: servesUse('chat', c.hw, shared)(e),
        // It serves the stated use here (a chat window, an API): the others are refused for that
        // use (schema `engine`).
        forUse: servesUse(c.values.usage, c.hw, shared)(e),
        engineTps: on?.tps ?? null,
        engineTpsFull: on?.tpsFull ?? null,
        engineLoadedTps: on?.loadedTps ?? null,
        engineMeasured: on?.measured ?? null,
        // It runs this version here, but serves fewer sessions at once than were asked for.
        sessionLimit: Number.isFinite(limit) ? limit : null,
        limited: Boolean(
          c.chosen &&
          runs(e, artifact, c.hw) &&
          !(c.chosen.offloaded && e.offload === false) &&
          c.opts.sessions > limit,
        ),
      };
    });
    // The engines are judged against the fastest one that serves the stated use: one without a
    // chat window is not the answer for a chat app, however fast.
    const pool = list.filter((e) => e.forUse);
    const fastest = Math.max(0, ...pool.map((e) => e.engineLoadedTps ?? 0));
    const timed = list.filter((e) => e.engineLoadedTps != null).length;
    const compared = timed > 1;
    // Dropping the slower engines must not leave the undecided without a suggestion: the fastest
    // engine that runs this here is the one `fastestHere` marks (a schema rule suggests it).
    return list.map((e) => {
      const slow = e.engineLoadedTps != null && e.engineLoadedTps < fastest * ENGINE_MUCH_SLOWER;
      return {
        ...e,
        bestFor: slow ? [] : e.bestFor,
        fastestHere: compared && e.engineLoadedTps === fastest,
        // The one engine that runs this version here (an FP8 or NVFP4 safetensors only vLLM runs,
        // D-1): suggested as the only one, never as "the fastest".
        onlyHere: timed === 1 && e.engineLoadedTps != null && e.forUse,
      };
    });
  },
  bundles: (c) => bundles(c),
  solutions: (c) => {
    if (!c.model || c.concurrency == null || c.values.hw) return [];
    const serverRole = serverRoleOf(c.values);
    const hwOf = (s) => catalog.hardware.find((h) => h.id === s.hwId);
    // Only setups whose engine serves the stated use (a chat window the people can open, an API):
    // the use is asked first, so a setup never decides it.
    const list = solutionsFor(
      c.model.id,
      c.opts.contextTokens,
      c.concurrency,
      c.opts.reserve,
      serverRole,
    ).filter((s) => {
      const engine = ENGINES.find((e) => e.id === s.engineId);
      return !engine || servesUse(c.values.usage, hwOf(s), serverRole)(engine);
    });
    const energy = energyOf(c.values);
    // Priced setups by price per token a second at the sessions asked, all together (the most
    // speed per dollar first): the cheapest box that spills into RAM is never ahead of a faster
    // one that costs a little more. Only a current price is ranked: a dated one (a discontinued
    // card's launch price, priceCurrentMonths) goes after them, its price marked not current
    // (D-5). Ties and unpriced setups keep the solver's order (by price).
    const current = (s) => s.result.hardwareUsd != null && isPriceCurrent(hwOf(s)?.price);
    const perTps = (s) =>
      current(s) && s.result.aggregateTps > 0
        ? s.result.hardwareUsd / s.result.aggregateTps
        : Infinity;
    const byValue = (all) =>
      all
        .map((s, i) => [s, i])
        .sort(([a, i], [b, j]) => perTps(a) - perTps(b) || i - j)
        .map(([s]) => s);
    // One version for the whole list (D-1, sharedBitsOf): the setups at it come first, ranked as
    // below, so speeds and prices are compared like for like; then the other versions of
    // `minDefaultBits` or more, then the lower ones, each row naming its version (`versionVs`).
    // A machine's first row is so never a version below 4 bits while one of 4 or more serves.
    const bitsOf = (s) =>
      c.model.artifacts.find((a) => artifactKey(c.model, a) === s.recipe)?.bits ?? null;
    const shared = sharedBitsOf(list.map((s) => ({ hwId: s.hwId, bits: bitsOf(s) })));
    // A dated price stays after every current one (D-5): the version order applies within each.
    const dated = (s) => s.result.hardwareUsd != null && !current(s);
    const tierOf = (s) =>
      (dated(s) ? 3 : 0) +
      (bitsOf(s) === shared ? 0 : bitsOf(s) >= A.minDefaultBits || shared == null ? 1 : 2);
    const byVersion = (all) =>
      all
        .map((s, i) => [s, i])
        .sort(([a, i], [b, j]) => tierOf(a) - tierOf(b) || i - j)
        .map(([s]) => s);
    const item = (s) => solutionItem(s, energy, shared);
    if (!serverRole) return byVersion(byValue(list)).map(item);
    // A server's role (own-server route, or a hybrid whose own leg is a server) leads with what the
    // hardware step suggests (D4): the setups at a current price on a machine that is not a laptop
    // or a phone, most speed per dollar first. Then the server-class setups, whose price is mostly
    // not published, then the rest (a dated price among them); the dearer servers are not cut off
    // by the solver's limit before they are ranked.
    const priced = (s) => current(s) && hwOf(s)?.drawing !== 'laptop' && !isPhone(hwOf(s));
    const isServer = (s) => !priced(s) && isServerClass(hwOf(s));
    return byVersion([
      ...byValue(list.filter(priced)),
      ...list.filter(isServer),
      ...list.filter((s) => !priced(s) && !isServer(s)),
    ])
      .slice(0, SOLUTIONS_SHOWN)
      .map(item);
  },
  // Routes: each with its best candidate for the stated situation (to compare routes).
  routes: (c) => ROUTES.map((id) => ({ id, top: c.routeTops?.[id] ?? null })),
  // A hybrid's leg being picked lists its options at that leg's share (pickValues).
  plans: (c) => candidatesFor('assistant_app', c.pickValues ?? c.values, c.market),
  // Plans someone may already pay for: every paid or unpublished-price plan in the market.
  paidPlans: (c) =>
    cached(`paid:${c.market.id}`, () =>
      OFFERS.plansFor({ market: c.market.id })
        .filter((p) => p.monthlyCost?.amount !== 0)
        .map((p) => ({ id: p.id, title: p.title, vendor: p.vendor, product: p.product })),
    ),
  products: (c) => productsOf(c.market.id),
  apiModels: (c) => candidatesFor('model_api', c.pickValues ?? c.values, c.market),
  endpoints: (c) => candidatesFor('hosted_weights', c.pickValues ?? c.values, c.market),
  rentals: (c) => candidatesFor('rented_gpu', c.pickValues ?? c.values, c.market),
  systems: (c) => candidatesFor('buy_or_colo', c.values, c.market),
  requirementKeys: () => OFFERS.REQUIREMENTS.map((id) => ({ id })),
  states: () => OFFERS.facilityStates(),
  legEdits: (c) => legEdits(c.values),
};

/** Parameters that stand for a model's size in quality: the effective ones where its total counts
 * lookup-only embeddings (Gemma E2B/E4B), else the total (a mixture of experts keeps them all). */
const qualityParamsOf = (m) =>
  m.lookupParamsB != null
    ? sizeParamsOf(m)
    : !('experts' in m) && m.activeParamsB != null
      ? m.activeParamsB
      : m.paramsB;

/**
 * Three complete builds for the situation the speaker described, one per objective:
 * quality (largest model at the highest precision that runs at a usable speed), speed (highest
 * estimated tokens per second) and headroom (least memory used). Candidates respect what is
 * already said: model family and context, then purpose and everyday need (models whose card names
 * them), each only when some model that runs here has it. Each objective takes a different model
 * when possible, so the three differ.
 */
function bundles(c) {
  if (!c.hw || (c.hw.ramConfigurable && c.hw.ramGb == null)) return [];
  const models = catalog.models.filter((m) => !c.values.family || m.family === c.values.family);
  // A suggested build leaves some memory free (assumption `pickHeadroom`): a pick at 97% of the
  // usable memory has no room for a longer conversation or the other apps.
  const roomy = (b) => b.p.poolGb == null || b.p.totalGb <= b.p.poolGb * (1 - A.pickHeadroom);
  let builds = models.flatMap((m) => {
    if (m.contextMax && c.opts.contextTokens > m.contextMax) return [];
    return placements(m, c.hw, c.opts)
      .filter((p) => FITS.has(p.fit) && usable(c.hw)(p))
      .map((p) => ({ model: m, p: placed(m, p, c.hw) }));
  });
  const purpose = c.values.purpose;
  const tags = c.need?.tags ?? [];
  for (const prefers of [
    (m) => Boolean(purpose) && Boolean(m.goodFor?.includes(purpose)),
    (m) => tags.some((t) => m.goodFor?.includes(t)),
  ]) {
    const kept = builds.filter((b) => prefers(b.model));
    if (kept.length) builds = kept;
  }
  const usableSpeed = (b) => (b.p.tps ?? 0) >= (A.minUsableTps ?? 0);
  const objectives = [
    {
      id: 'quality',
      pool: (builds.some((b) => usableSpeed(b) && roomy(b)) ? builds.filter(roomy) : builds).filter(
        usableSpeed,
      ),
      // Size as quality: total parameters, but the effective ones for a dense model whose total
      // counts lookup-only embeddings (Gemma E2B/E4B); bits above `defaultMaxBits` add memory,
      // not quality, so the smaller of two such versions wins. A tie goes to the larger model,
      // then to the smaller version.
      score: (b) =>
        qualityParamsOf(b.model) * Math.min(b.p.bits, A.defaultMaxBits) +
        qualityParamsOf(b.model) / 1e3 -
        b.p.totalGb / 1e6,
    },
    { id: 'speed', pool: builds, score: (b) => b.p.tps ?? 0 },
    { id: 'headroom', pool: builds.filter(usableSpeed), score: (b) => -b.p.totalGb },
  ];
  const used = new Set();
  const out = [];
  for (const o of objectives) {
    const ranked = [...o.pool].sort((a, b) => o.score(b) - o.score(a));
    const pick = ranked.find((b) => !used.has(b.model.id)) ?? ranked[0];
    if (!pick) continue;
    used.add(pick.model.id);
    out.push({ o, pick });
  }
  // Each tag is a claim about the builds shown, computed over them: fastest / next fastest by the
  // estimated speed, lightest / next lightest by the memory shown, and for quality the highest
  // Epoch Capabilities Index when every model shown has one, else "largest model" (most
  // parameters, the effective ones for Gemma E2B/E4B), never "best quality" by a guess. A build
  // that holds no first or second place on its own objective takes the first true claim of
  // another; `tagKey` is null when it holds none.
  const shown = out.map((x) => x.pick);
  const eci = (b) => qualityFor(b.model.id).eci?.value ?? null;
  const byEci = shown.every((b) => eci(b) != null);
  const place = (b, val) => 1 + shown.filter((x) => val(x) > val(b)).length;
  const RANKS = {
    quality: byEci ? ['quality', eci] : ['largest', (b) => qualityParamsOf(b.model)],
    speed: ['speed', (b) => b.p.tps ?? 0],
    headroom: ['headroom', (b) => -b.p.totalGb],
  };
  const claim = (id, b) => {
    const [key, val] = RANKS[id];
    const n = place(b, val);
    return n === 1 ? key : n === 2 && key !== 'largest' ? `${key}_next` : null;
  };
  return out.map(({ o, pick }) => ({
    ...withNames(pick.model),
    ...pick.p,
    id: o.id,
    tagKey: [o.id, ...Object.keys(RANKS).filter((id) => id !== o.id)].reduce(
      (k, id) => k ?? claim(id, pick),
      null,
    ),
    model: pick.model.id,
    modelSpoken: pick.model.spoken,
    recipe: pick.p.key,
    // The need's card tags this model has, as phrase keys (`<need>.<tag>`: "writing.multilingual").
    traits: c.need
      ? c.need.tags.filter((t) => pick.model.goodFor?.includes(t)).map((t) => `${c.need.id}.${t}`)
      : [],
  }));
}

/** The chosen version on another engine on this machine (its default KV cache), as placed. */
function engineSpeedOf(c, engine) {
  const hw = hardwareFor({ ...c.values, engine: engine.id });
  const artifact = c.model.artifacts.find((a) => artifactKey(c.model, a) === c.chosen.key);
  const opts = { ...c.opts, kv: kvOptionOf(engine, null) };
  const placement = placeArtifact(c.model, artifact, hw, opts);
  // The figure shown is one conversation at its start (startPlacement), none for an engine that
  // serves fewer sessions at once than asked; `loadedTps` is the speed with every asked session
  // active, which ranks the engines for the load being sized.
  const start = startPlacement(c.model, artifact, hw, opts, placement);
  return {
    ...placed(c.model, start ?? placement, hw),
    ...(start ? {} : { tps: null, tpsFull: null, dropKey: 'unknown' }),
    loadedTps: placement.tps,
  };
}

/** The chosen version's speed range over the engines that run it here ({ min, max }), else null. */
function engineSpreadOf(c) {
  const tps = ENGINES.filter((e) => c.chosen.engines.includes(e.id))
    .map((e) => engineSpeedOf(c, e).tps)
    .filter((t) => t != null);
  if (tps.length < 2) return null;
  const min = Math.min(...tps);
  const max = Math.max(...tps);
  return max >= min * 1.02 ? { min, max } : null;
}

// The newest machine price here; a price dated more than `priceCurrentMonths` before it is not
// compared with the others (a discontinued card's launch price against this month's store prices).
const NEWEST_PRICE = catalog.hardware
  .filter((h) => h.price?.usd != null && h.price.date)
  .reduce((a, h) => (h.price.date > a ? h.price.date : a), '');
const monthsBefore = (date, newest) => {
  const [y1, m1] = date.split('-').map(Number);
  const [y2, m2] = newest.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
};
/** A machine price dated within the comparison window: one that may be compared or ranked. */
const isPriceCurrent = (p) =>
  Boolean(p?.date) && monthsBefore(p.date, NEWEST_PRICE) <= A.priceCurrentMonths;

/**
 * What a machine as rated (machineOf) costs: its list price (a card price counts each card,
 * times the machines), null when not public; `priceScope` says what it covers (the whole system,
 * or the graphics card(s) alone) and `priceKey` which words say it (phrasebook `price.is.*`: the
 * scope, else why there is none). `priceCurrent`: dated within the comparison window, so it may
 * be called the lowest. Hardware rows and the result summary say the same.
 */
function machinePrice(hw) {
  const p = hw.price ?? null;
  const priceUsd =
    p?.usd != null ? p.usd * (p.scope === 'gpu' ? hw.gpus : 1) * (hw.machines ?? 1) : null;
  const priceScope =
    priceUsd == null
      ? null
      : p.scope !== 'gpu'
        ? 'system'
        : hw.gpus * (hw.machines ?? 1) > 1
          ? 'gpus'
          : 'gpu';
  const priceCurrent = priceUsd != null && isPriceCurrent(p);
  return {
    price: p,
    priceUsd,
    priceScope,
    priceCurrent,
    // A maker's launch or recommended price: said with "current street prices vary, not tracked".
    priceMaker: priceUsd != null && p.kind === 'maker',
    priceKey: priceScope ?? p?.status ?? 'unknown',
    // The day the record (its price among it) was checked, apart from the price's own date (D7).
    priceChecked: hw.checked ?? null,
  };
}

/** Machine ratings (hardwareForModel) by their inputs: rows are rebuilt per turn, ratings kept. */
const RATED = new Map();
const RATED_MAX = 4000;

// Phones are offered for a phone (said as the device, or chosen), computers otherwise.
const phoneRows = (c) => isPhone(c.hw) || c.values.device === 'phone';
const MODEL_IDS = new Set(catalog.models.map((m) => String(m.id)));
const PHONE_IDS = new Set(catalog.hardware.filter(isPhone).map((h) => String(h.id)));
const COMPUTER_IDS = new Set(catalog.hardware.filter((h) => !isPhone(h)).map((h) => String(h.id)));

// Rows show memory per machine (an 8-GPU server: 8 × 96 GB), as the bench does, and its price.
const machineRow = (base, hw = machineOf(base)) => ({
  ...base,
  vramGb: hw.vramGb,
  vramPerGpuGb: base.vramGb,
  gpus: hw.gpus,
  ...machinePrice(hw),
});
const ratedKinds = (c) => catalog.hardware.filter((h) => isPhone(h) === phoneRows(c));
const MAX_RAM_GB = Math.max(...catalog.ram.map((r) => r.gb));

/**
 * How fast one machine could run the context's model (estimate), kept by its inputs (RATED): the
 * build the speaker gets on picking it, so its version is the one the version step suggests there.
 */
function rateMachine(c, base) {
  const ram = c.values.ram != null ? Number(c.values.ram) : MAX_RAM_GB;
  const mine = base.id === c.values.hw;
  const count = mine ? c.values.count : 1;
  const choice = mine ? gpuChoiceOf(c.values) : {};
  // Another machine is rated with the version and engine it would get on picking it: the ones
  // chosen, else its own suggestion (a suggestion is re-picked for the new machine, engine.js
  // repickForMachine; D-7). The machine in hand keeps the build's own.
  const recipe = mine || !c.suggestedSteps?.recipe ? c.values.recipe : null;
  const engine = mine || !c.suggestedSteps?.engine ? c.values.engine : null;
  // A machine's rating rests on these inputs alone: a count for the machine in hand rates that
  // machine again, not all of them (a RAM size, version or engine is the whole build's).
  const key = JSON.stringify([
    c.model.id,
    base.id,
    ram,
    count,
    engine,
    recipe,
    c.values.usage,
    serverRoleOf(c.values),
    choice,
    c.opts,
    c.concurrency,
  ]);
  const known = RATED.get(key);
  if (known) return known;
  if (RATED.size >= RATED_MAX) RATED.clear();
  const hw = hardwareFor({
    hw: base.id,
    ram,
    count,
    engine,
    // The machine in hand is rated on the split and link already chosen for it.
    ...choice,
  });
  const opts = { ...c.opts, sessions: Math.ceil((c.concurrency ?? 1) / hw.machines) };
  // Versions that run here with an engine serving the stated use, as the version step offers them.
  const forUse = usableFor(hw, c.values.usage, serverRoleOf(c.values));
  const fit = placements(c.model, hw, opts).filter((p) => FITS.has(p.fit) && forUse(p));
  // The build's own version where it runs here, else the one the version step suggests here
  // (estimator bestOf, as recipeTags tags it), so a machine row, Compare, the gauge and the plan
  // the row leads to show one version and one speed.
  const own = recipe != null ? fit.find((p) => artifactKey(c.model, p.artifact) === recipe) : null;
  const best = own ?? bestOf(fit)?.placement ?? null;
  // Until the engine is said, the row's speed is a range over the engines that run this version
  // here (the plan names one, and its speed is inside it); until the RAM is said, also the speed
  // with the least RAM offered where the version leans on RAM: one build never reads two speeds.
  const span =
    best?.tps != null ? speedSpanOf(c, base, best, opts, choice, count, ram, engine) : null;
  const rating = Object.freeze({
    ...machineRow(base, hw),
    modelFits: Boolean(best),
    modelTps: best?.tps ?? null,
    modelTpsLow: span && span.min < best.tps ? span.min : null,
    modelTpsHigh: span && span.max > best.tps ? span.max : null,
    // What the range is over while unsaid: 'engine', 'ram' (speedSpanOf).
    modelTpsOver: span?.over ?? null,
    modelTpsFull: best?.tpsFull ?? null,
    // The winning placement's own speed confidence (not any engine's class calibration).
    modelCalibrated: best ? best.speedCalibrated : false,
    // How the best version fits here (the badge), else why none does: unknown or too big.
    modelFit:
      best?.fit ??
      (placements(c.model, hw, opts).some((p) => p.fit === 'unknown') ? 'unknown' : 'none'),
    modelMeasured: best ? (placed(c.model, best, hw).measured ?? null) : null,
    modelRamGb: base.ramConfigurable ? ram : null,
  });
  RATED.set(key, rating);
  return rating;
}

/**
 * The start speeds a row's version could have before the build says its engine and RAM
 * (rateMachine): each engine that runs it here (as engineSpeedOf rates it), and with the least
 * RAM offered when the RAM is not said and the version spills into RAM. { min, max, over } with
 * the rated speed itself (`over`: 'engine', 'ram', whichever gave a speed), or null when nothing
 * is left unsaid. `engine`: the engine the row is rated with (rateMachine), null while unsaid.
 */
function speedSpanOf(c, base, best, opts, choice, count, ram, engine = c.values.engine) {
  const out = [];
  const over = [];
  if (engine == null && ENGINES.length)
    for (const e of ENGINES) {
      const hw = hardwareFor({ hw: base.id, ram, count, engine: e.id, ...choice });
      if (!enginesFor(hw, best.artifact, best).some((x) => x.id === e.id)) continue;
      const o = { ...opts, kv: kvOptionOf(e, null) };
      const p = placeArtifact(c.model, best.artifact, hw, o);
      const tps = FITS.has(p.fit) ? startPlacement(c.model, best.artifact, hw, o, p)?.tps : null;
      if (tps != null) out.push(tps);
    }
  if (out.length) over.push('engine');
  if (c.values.ram == null && base.ramConfigurable && best.ramGb > 0) {
    const least = Math.min(...catalog.ram.map((r) => r.gb));
    const hw = hardwareFor({ hw: base.id, ram: least, count, engine, ...choice });
    const p = placeArtifact(c.model, best.artifact, hw, opts);
    // A version that no longer fits with the least RAM has no speed there: the row says "fits"
    // only for the RAM it was rated on (the hint names the most RAM offered).
    const tps = FITS.has(p.fit) ? startTpsOf(c.model, p, hw, opts) : null;
    if (tps != null) {
      out.push(tps);
      over.push('ram');
    }
  }
  if (!out.length) return null;
  out.push(best.tps);
  return { min: Math.min(...out), max: Math.max(...out), over };
}

/**
 * The build's machine's start speed as its row on the machine step shows it (rateMachine), so the
 * gauge reads what the card reads (DEP-5): { min, max, over } while the engine or the RAM is not
 * said and the speed depends on it, else null (one figure, the gauge's own).
 */
export function buildSpeedSpanOf(c) {
  const base = c.model ? catalog.hardware.find((h) => h.id === c.values.hw) : null;
  if (!base) return null;
  const r = rateMachine(c, base);
  if (r.modelTpsLow == null && r.modelTpsHigh == null) return null;
  return {
    min: r.modelTpsLow ?? r.modelTps,
    max: r.modelTpsHigh ?? r.modelTps,
    over: r.modelTpsOver ?? [],
  };
}

/**
 * The machine ratings a context's machine list needs, one machine per call (a unit of the app's
 * speculation, a task of its own), so working out the list later only reads them: a function that rates
 * the next machine not rated yet and says whether more remain, or null without a model.
 */
export function rateAhead(c) {
  if (!c.model) return null;
  const kinds = ratedKinds(c);
  let i = 0;
  return () => {
    const size = RATED.size;
    while (i < kinds.length && RATED.size === size) rateMachine(c, kinds[i++]);
    return i < kinds.length;
  };
}

/**
 * The machines, and once a model is chosen how fast each could run it (estimate): with the build's
 * own version, engine and RAM wherever the machine takes them (as Compare and the gauge rate it),
 * else the version the version step suggests there, and the largest RAM option until the speaker
 * names one (`modelRamGb`).
 * `fastestForModel` marks the quickest machine; ties keep catalog order. With a model, the rows
 * are ordered for it (usable first, by value), so a short list shows the relevant machines.
 */
function hardwareForModel(c) {
  const kinds = ratedKinds(c);
  if (!c.model) return kinds.map((base) => machineRow(base));
  const rated = kinds.map((base) => rateMachine(c, base));
  // "Fastest" is a measured claim: only a machine with a speed estimate can be it.
  const fastest = rated
    .filter((h) => h.modelFits && h.modelTps != null)
    .reduce((a, h) => (h.modelTps > (a?.modelTps ?? -1) ? h : a), null);
  // Lowest current list price first (a dated or unknown price last), then the faster: a price
  // outside the comparison window is shown with its date but never ranked against current ones.
  const compared = (h) => (h.priceCurrent ? h.priceUsd : Infinity);
  const byValue = (a, b) => compared(a) - compared(b) || (b.modelTps ?? 0) - (a.modelTps ?? 0);
  const runsWell = (h) => h.modelFits && (h.modelTps ?? 0) >= A.minUsableTps;
  const cheapest = (list) => list.filter((h) => h.priceCurrent).sort(byValue)[0] ?? null;
  const quickest = (list) =>
    list.reduce((a, h) => ((h.modelTps ?? 0) > (a?.modelTps ?? -1) ? h : a), null);
  // The suggestion is what its reason says, computed (`suggestedWhy` names the claim): of the
  // machines that run it at a usable speed for the sessions asked (the rating's target), the one
  // with the lowest current list price. A server's role (own-server route, or a hybrid whose own
  // leg is a server) may be any machine that stays put (a desktop, mini PC, workstation or rack
  // server; not a laptop or phone), so a priced desktop that serves the target is suggested over
  // an unpriced 8-GPU server; when none of those has a current price, the fastest of them, called
  // the fastest. Only laptops run it: the cheapest of those (`not_server`). No machine that runs
  // it well has a current price: the fastest, called the fastest (never "lowest-priced"). None
  // runs it at a usable speed: the fastest, said to be below that speed (`slow`).
  const good = rated.filter(runsWell);
  const serverRole = serverRoleOf(c.values);
  const stays = serverRole ? good.filter((h) => h.drawing !== 'laptop' && !isPhone(h)) : good;
  const from = stays.length ? stays : good;
  const value = cheapest(from) ?? (serverRole && stays.length ? quickest(stays) : null);
  const why = !value
    ? good.length
      ? 'fastest'
      : 'slow'
    : !serverRole
      ? 'value'
      : !stays.length
        ? 'not_server'
        : value.priceCurrent
          ? 'server_value'
          : 'servers_unpriced';
  // With many machines the list is ordered for the model: those that run it at a usable speed
  // (by value, as the suggestion), then those that run it slowly, then unknown, then too big;
  // within each, data-centre systems (several GPUs per machine, data-centre GPUs) come after the
  // machines on a desk, so a short list is not filled with unpriced servers.
  const tier = (h) => (runsWell(h) ? 0 : h.modelFits ? 1 : h.modelFit === 'unknown' ? 2 : 3);
  const rack = (h) =>
    (h.gpusPerMachine ?? 1) > 1 || ['nvidia-datacenter', 'amd-instinct'].includes(h.speedClass)
      ? 1
      : 0;
  return rated
    .map((h) => ({
      ...h,
      fastestForModel: h === fastest,
      suggestedForModel: h === (value ?? fastest),
      suggestedWhy: h === (value ?? fastest) ? why : null,
      // The sessions the rating was for: what "serves this model" in the reason is measured at.
      targetSessions: c.concurrency ?? 1,
    }))
    .sort((a, b) => tier(a) - tier(b) || rack(a) - rack(b) || (tier(a) < 2 ? byValue(a, b) : 0));
}

/**
 * When the catalog's model facts were checked, from the entries' own `checked` dates (shape, KV,
 * speculative …): the first and last, so a note quoting it never drifts from the data. Walked once.
 */
let checkedRange = null;
export function catalogChecked() {
  if (checkedRange) return checkedRange;
  const dates = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries(o))
      if (k === 'checked' && typeof v === 'string') dates.push(v);
      else walk(v);
  };
  walk(catalog.models);
  dates.sort();
  const first = dates[0] ?? null;
  const last = dates.at(-1) ?? null;
  checkedRange = {
    first,
    last,
    text: !first ? 'date not recorded' : first === last ? first : `${first} to ${last}`,
  };
  return checkedRange;
}

/**
 * How many complete builds the catalog describes, and how many of them fit (estimates):
 * model × version × machine × RAM size (machines with separate RAM) × context × engine.
 */
export function coverage() {
  let builds = 0;
  let fitting = 0;
  const fitsByHardware = {};
  for (const m of catalog.models) {
    for (const base of catalog.hardware) {
      for (const ram of base.ramConfigurable ? catalog.ram : [null]) {
        const hw = machineOf(base, { ram: ram?.gb ?? null });
        for (const ctx of catalog.contexts) {
          if (m.contextMax && ctx.tokens > m.contextMax) continue;
          for (const artifact of m.artifacts) {
            const p = placeArtifact(m, artifact, hw, { reserve: false, contextTokens: ctx.tokens });
            const engines = ENGINES.length ? enginesFor(hw, artifact, p).length : 1;
            const all = ENGINES.length ? ENGINES.filter((e) => runs(e, artifact, hw)).length : 1;
            builds += all;
            if (FITS.has(p.fit)) {
              fitting += engines;
              fitsByHardware[base.id] = (fitsByHardware[base.id] ?? 0) + engines;
            }
          }
        }
      }
    }
  }
  return {
    families: catalog.families.length,
    models: catalog.models.length,
    artifacts: catalog.models.reduce((n, m) => n + m.artifacts.length, 0),
    hardware: catalog.hardware.length,
    engines: ENGINES.length,
    builds,
    fitting,
    fitsByHardware,
  };
}
