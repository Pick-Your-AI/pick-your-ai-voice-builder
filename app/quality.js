// How good is the model: per-task benchmark scores (quality.json), never one blended number of
// our own. Each task shows the independent score first (an Epoch AI run with public logs, then
// LMArena human preference, then an independent leaderboard), and the vendor's own number beside
// it, labelled vendor-reported. Where an independent source ran the vendor's own test (SWE-bench
// Verified on SWE-bench's own harness), that score stands next to the vendor's claim. The Epoch
// Capabilities Index is the only single number, always with its credible interval and credit.
// Records about a related model (relatedOnly in the research) are never attributed to the catalog
// model. Records flagged rights 'nc' (non-commercial data) are labelled so and drop out when
// NC_ALLOWED in rights.js is false. Pure: no DOM, no network.
// quantQualityFor gives the general quantization ladder for a build's version: a study of other
// models, labelled as such, plus what a quant publisher measured for this model where it did.
// quantStudiesFor gives studies of one specific model (quant.studies), only for that model.
import Q from './quality.json' with { type: 'json' };
import { whenIn } from './late-data.js';
import { allowed } from './rights.js';
import { dayText } from './offers/sources.js';

// Set once quality.json is in (late-data.js: after the first question in the page).
// Core task categories stand in before quality.json loads so API/hosted shared links keep their
// task answer without fabricating any benchmark score; whenIn replaces them with Q.tasks.
const FALLBACK_TASKS = [
  {
    id: 'conversation',
    label: 'Conversation',
    short: 'Conversation',
    ask: 'chatting, answering questions, giving advice',
    plain: 'chatting, answering questions, giving advice',
    independent: [],
    vendor: [],
  },
  {
    id: 'instructions',
    label: 'Following instructions',
    short: 'Instructions',
    ask: 'keeping to the format, length or style you ask for',
    plain: 'keeping to the format, length or style you ask for',
    independent: [],
    vendor: [],
  },
  {
    id: 'reasoning',
    label: 'Reasoning',
    short: 'Reasoning',
    ask: 'hard problems in maths, science or planning',
    plain: 'hard problems in maths, science or planning',
    independent: [],
    vendor: [],
  },
  {
    id: 'coding',
    label: 'Coding',
    short: 'Coding',
    ask: 'writing and fixing code',
    plain: 'writing and fixing code',
    independent: [],
    vendor: [],
  },
  {
    id: 'tools',
    label: 'Using tools',
    short: 'Tools',
    ask: 'calling functions and APIs correctly',
    plain: 'acting through other apps and your own code: search, calendars, databases',
    independent: [],
    vendor: [],
  },
];
export let QUALITY_CREDIT = '';
export let QUALITY_CHECKED = '';
export let QUALITY_TASKS = FALLBACK_TASKS;
export let ECI_CAPTION = '';
export let EXCLUDED_SOURCES = [];
let QT = null; // the quantization ladder (Q.quant)
let byModel = null;
whenIn(() => {
  QUALITY_CREDIT = Q.credit;
  QUALITY_CHECKED = Q.checked;
  QUALITY_TASKS = Q.tasks;
  ECI_CAPTION = Q.eci.caption;
  EXCLUDED_SOURCES = Q.excluded;
  QT = Q.quant;
  byModel = null;
}, Q);
/** The records each model may show (rights.js), made on first use. */
function BY_MODEL() {
  if (byModel) return byModel;
  byModel = new Map();
  for (const r of Q.records ?? []) {
    if (!allowed(r)) continue;
    if (!byModel.has(r.model)) byModel.set(r.model, []);
    byModel.get(r.model).push(r);
  }
  return byModel;
}
/** Order of precedence among independent sources: own runs with logs, human preference, leaderboards. */
const RANK = { epoch: 0, lmarena: 1, aider: 2, swebench: 2 };
const MAX_TASKS = 5;
/** One benchmark under its spellings ("SWE-Bench Verified" on a card, "SWE-bench Verified"). */
const sameBench = (a, b) => a.toLowerCase().trim() === b.toLowerCase().trim();

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );
/** Arena points and their interval: whole numbers without grouping (1438, not 1,438). */
const whole = (n) => String(Math.round(n));
const fixed = (n, d) =>
  n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

/** A benchmark's name as shown. */
export const benchName = (bench) => Q.names?.[bench] ?? bench;

/** A score in words, by its unit: Epoch fractions as percent, Arena and ECI as relative points. */
function valueText(r) {
  if (typeof r.score !== 'number') return String(r.score);
  if (r.unit === 'fraction') return `${fixed(r.score * 100, 1)}%`;
  if (r.unit === 'percent') return `${r.score}%`;
  if (r.unit === 'arena') return whole(r.score);
  if (r.unit === 'eci') return fixed(r.score, 1);
  return String(r.score);
}
const UNIT_WORD = {
  arena: 'Arena score',
  eci: 'ECI',
  'as published': 'as published',
  'as published (lower is better)': 'lower is better',
};
/** The reasoning setting in words ("reasoning effort high", "no reasoning", "32K thinking budget"). */
function effortWords(effort) {
  if (!effort) return null;
  if (effort === 'none') return 'no reasoning';
  if (/^\d+K$/.test(effort)) return `${effort} thinking budget`;
  return `reasoning effort ${effort}`;
}
const EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
/**
 * The reasoning setting a score was measured at: the record's effort, else the one its leaderboard
 * entry names ("Claude Haiku 5.5 (High)", "(High, 20260813)"); null when none is stated or none
 * was used. A model run with reasoning bills those tokens, which a reply-length cost leaves out.
 */
function reasoningOf(r) {
  if (r.effort) return r.effort === 'none' ? null : r.effort;
  const tail = /\(([^)]*)\)\s*$/.exec(r.entry ?? '')?.[1] ?? '';
  return (
    tail
      .split(',')
      .map((x) => x.trim().toLowerCase())
      .find((x) => EFFORTS.has(x)) ?? null
  );
}

/** One record as a score: value, setting, labels and its source, ready for a cell or a popover. */
function scoreOf(r, { matched = null, others = [] } = {}) {
  const src = Q.sources[r.by];
  // A vendor number listed by another source (Amazon's own SWE-bench submission): still the
  // vendor's, but credited to and licensed by the source that lists it.
  const via = r.via ? Q.sources[r.via] : null;
  const card = r.by === 'vendor' && !via ? (Q.cards[r.model] ?? {}) : {};
  const setting =
    r.by === 'lmarena'
      ? `arena entry '${r.entry}', text arena, style control on`
      : r.by === 'eci'
        ? `Epoch entry '${r.entry}'`
        : (r.setting ?? card.setting ?? effortWords(r.effort) ?? 'not stated');
  const ciText =
    r.ci && r.by === 'eci'
      ? `credible interval ${fixed(r.ci[0], 1)}–${fixed(r.ci[1], 1)}`
      : r.ci
        ? `95% CI ${whole(r.ci[0])}–${whole(r.ci[1])}`
        : null;
  return {
    bench: r.bench,
    name: benchName(r.bench),
    by: r.by,
    kind: src.kind,
    vendor: r.by === 'vendor',
    label: src.label,
    value: r.score,
    text: valueText(r),
    unit: r.unit,
    unitWord: UNIT_WORD[r.unit] ?? '',
    setting,
    effort: r.effort ?? null,
    effortWords: effortWords(r.effort),
    // The reasoning setting the score was measured at (record or leaderboard entry), or null.
    reasoning: reasoningOf(r),
    matched,
    ci: r.ci ?? null,
    ciText,
    votes: r.votes ?? null,
    published: r.published ?? null,
    caveat: r.caveat ?? card.caveat ?? null,
    url: r.url ?? card.url ?? src.url,
    data: via?.data ?? src.data ?? null,
    log: r.log ?? null,
    sourceName: via?.name ?? src.name,
    licence: r.licence ?? via?.licence ?? src.licence,
    rights: r.rights ?? null,
    credit: via?.credit ?? src.credit,
    checked: Q.checked,
    others,
  };
}

/**
 * The record of one benchmark to show: the stated reasoning setting when the source ran it, else
 * the best published one (its setting always shown); the other settings ride along, since scores
 * swing with effort (gpt-oss-20b on GPQA Diamond: medium beats high in Epoch's runs).
 */
function pick(rows, reasoning) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
  const exact = reasoning ? sorted.find((r) => r.effort === reasoning) : null;
  const chosen = exact ?? sorted[0];
  const others = sorted
    .filter((r) => r !== chosen)
    .map((r) => ({
      setting: effortWords(r.effort) ?? r.setting ?? 'not stated',
      text: valueText(r),
    }));
  return scoreOf(chosen, { matched: reasoning ? Boolean(exact) : null, others });
}

/** One task of one model: its independent score (by precedence), any others, and the vendor's. */
function taskOf(task, rows, reasoning) {
  const independent = task.independent
    .map((bench, i) => ({
      bench,
      i,
      rows: rows.filter((r) => r.bench === bench && r.by !== 'vendor'),
    }))
    .filter((x) => x.rows.length)
    .sort((a, b) => (RANK[a.rows[0].by] ?? 9) - (RANK[b.rows[0].by] ?? 9) || a.i - b.i)
    .map((x) => pick(x.rows, reasoning));
  const vendorBench = task.vendor.find((bench) =>
    rows.some((r) => r.bench === bench && r.by === 'vendor'),
  );
  const vendor = vendorBench
    ? pick(
        rows.filter((r) => r.bench === vendorBench && r.by === 'vendor'),
        reasoning,
      )
    : null;
  // The independent score on the vendor's own test, when it is not already the one shown first.
  const same = vendor ? (independent.find((s) => sameBench(s.bench, vendor.bench)) ?? null) : null;
  return {
    id: task.id,
    label: task.label,
    short: task.short,
    ask: task.ask,
    extra: Boolean(task.extra),
    independent: independent[0] ?? null,
    also: independent.slice(1).filter((s) => s !== same),
    sameTest: same && same !== independent[0] ? same : null,
    vendor,
    known: Boolean(independent.length || vendor),
  };
}

/**
 * Quality evidence for a catalog id (q27) or an API id (openai:gpt-5.5). `reasoning` (low, high,
 * max, none, …) prefers the runs at that setting. Returns:
 * - eci: the Epoch Capabilities Index score (with interval) or null;
 * - tasks: 3–5 tasks, the ones with evidence first in table order, padded with empty core tasks
 *   (each says what is missing, never 0); extra tasks (speech in) only where there is evidence;
 * - all: every task by id (for tables that line tasks up across models);
 * - gap: why evidence is missing, when known; related: related-model entries named, never scored.
 */
export function qualityFor(modelId, { reasoning = null } = {}) {
  const allTasks = Q.tasks ?? [];
  const rows = BY_MODEL().get(modelId) ?? [];
  const own = rows.filter((r) => !r.related);
  const eciRow = own.find((r) => r.by === 'eci') ?? null;
  const all = Object.fromEntries(allTasks.map((t) => [t.id, taskOf(t, own, reasoning)]));
  const core = allTasks.filter((t) => !t.extra).map((t) => all[t.id]);
  const extras = allTasks.filter((t) => t.extra).map((t) => all[t.id]);
  const shown = new Set([...core, ...extras].filter((t) => t.known).slice(0, MAX_TASKS));
  for (const t of core) if (shown.size < Math.min(MAX_TASKS, core.length) && !t.known) shown.add(t);
  const tasks = allTasks.map((t) => all[t.id]).filter((t) => shown.has(t));
  const known = Boolean(eciRow) || tasks.some((t) => t.known);
  // Non-commercial data among the scores every view shows: its credit line goes with them.
  const nc = tasks.some((t) =>
    [t.independent, t.sameTest, t.vendor].some((s) => s?.rights === 'nc'),
  );
  return {
    modelId,
    checked: Q.checked ?? '',
    known,
    eci: eciRow ? { ...scoreOf(eciRow), caption: Q.eci.caption, label: Q.eci.label } : null,
    tasks,
    all,
    gap: Q.gaps?.[modelId] ?? (known ? null : (Q.none ?? null)),
    related: rows
      .filter((r) => r.related)
      .map((r) => ({
        entry: r.related,
        sourceName: Q.sources[r.by].name,
        url: Q.sources[r.by].url,
      })),
    nc,
    credit: nc ? `${Q.credit} ${Q.ncCredit}` : (Q.credit ?? ''),
  };
}

// ---------- quantization: the general ladder for a version ----------
const lower = (s) => String(s ?? '').toLowerCase();
const isReference = (q) => QT.reference.some((x) => lower(x) === lower(q));

/**
 * What quant publishers measured for this model in this format (never for another model), one
 * group per published file: this build's own file first, then other publishers' builds.
 */
function measuredFor(modelId, family) {
  if (!modelId || !family) return null;
  const rows = QT.measured.filter((r) => r.model === modelId && lower(r.q) === lower(family));
  if (!rows.length) return null;
  const groups = [...new Set(rows.map((r) => r.repo))].map((repo) => {
    const own = rows.filter((r) => r.repo === repo);
    const points = own.map((r) => r.points);
    return {
      repo,
      url: own[0].url,
      publisher: own[0].publisher,
      sameFile: own[0].sameFile,
      rows: own,
      min: Math.min(...points),
      max: Math.max(...points),
    };
  });
  groups.sort((a, b) => Number(b.sameFile) - Number(a.sameFile));
  return { family, rows, groups, sameFile: groups[0].sameFile, source: Q.sources.publisher };
}

function study(id, family) {
  const s = Q.sources[id];
  return {
    name: s.name,
    url: s.url,
    licence: s.licence,
    credit: s.credit,
    label: s.label,
    model: family.model ?? null,
    metric: family.metric,
    words: family.words,
    setting: family.setting,
  };
}

/** Which family a version belongs to: gguf, mlx or server (FP8/INT8/INT4), else null. */
function familyOf(q, container) {
  const c = lower(container);
  if (c === 'gguf') return 'gguf';
  if (c === 'mlx') return 'mlx';
  if (/^\d+bit$/i.test(q)) return 'mlx';
  if (/^(UD-)?I?Q\d/i.test(q)) return 'gguf';
  if (/^(fp8|int8|int4)$/i.test(q)) return 'server';
  return null;
}

/**
 * The quality cost of a version (an artifact { q, format } or a name such as "Q4_K_M", "8bit",
 * "FP8", or an endpoint's "fp8"). `modelId` adds what was measured for this very model.
 * kind: 'reference' (full precision), 'native' (released in this format: no baseline), 'ladder'
 * (a general study's steps with this version's step marked: not this model), or 'unknown'.
 */
export function quantQualityFor(format, { modelId = null } = {}) {
  if (!QT) return null;
  const raw = typeof format === 'string' ? format : (format?.q ?? null);
  if (!raw) return null;
  const named = /^(.*) \((\w+)\)$/.exec(raw);
  const q = named ? named[1] : raw;
  const container = typeof format === 'string' ? (named?.[2] ?? null) : (format.format ?? null);
  const base = { q, label: QT.label, checked: Q.checked, link: null, measured: null };
  const link = modelId && QT.links[modelId] ? QT.links[modelId] : null;
  if (isReference(q))
    return {
      ...base,
      kind: 'reference',
      words: 'Full precision: the reference quantized versions are measured against.',
    };
  if (modelId && QT.native[modelId] && /^mxfp4$/i.test(q))
    return { ...base, kind: 'native', words: QT.nativeWords, url: QT.native[modelId] };
  const family = familyOf(q, container);
  const upper = q.toUpperCase();
  const measured = measuredFor(
    modelId,
    /^FP8$/i.test(q) ? 'FP8' : /NVFP4/i.test(q) ? 'NVFP4' : null,
  );
  const linkOut =
    link && link.family === family ? { ...Q.sources[link.source], words: link.words } : null;
  const unknown = (key) => ({
    ...base,
    kind: 'unknown',
    measured,
    link: linkOut,
    words: QT.notMeasured[key] ?? 'No study in these sources measures this format.',
  });
  if (QT.notMeasured[q]) return unknown(q);
  if (/fp4/i.test(q) && !family) return unknown(/^mxfp4$/i.test(q) ? 'MXFP4' : 'fp4');
  if (!family) return unknown(q);
  const fam = QT.families[family];
  let stepQ = upper;
  let unsloth = false;
  let nearest = false;
  if (family === 'gguf') {
    unsloth = /^UD-/i.test(q);
    stepQ = upper.replace(/^UD-/, '');
    if (!fam.steps.some((s) => s.q === stepQ) && fam.nearest[stepQ]) {
      stepQ = fam.nearest[stepQ];
      nearest = true;
    }
  } else if (family === 'mlx') stepQ = lower(q);
  else stepQ = upper;
  const current = fam.steps.find((s) => s.q === stepQ) ?? null;
  if (!current) return unknown(q);
  const notes = [];
  if (unsloth)
    notes.push(
      `${q} is Unsloth's dynamic mix; the study measured plain llama.cpp ${current.q}${nearest ? ', the nearest plain type' : ''}.`,
    );
  else if (nearest)
    notes.push(`No plain ${q} in the study; ${current.q} is the nearest plain type.`);
  if (family === 'server' && current.q === 'FP8')
    notes.push("The study's FP8 is W8A8 per-token; this file's FP8 recipe may differ.");
  return {
    ...base,
    kind: 'ladder',
    family,
    study: study(fam.source, fam),
    steps: fam.steps.map((s) => ({ ...s, current: s === current })),
    current,
    nearest,
    unsloth,
    notes,
    measured,
    link: linkOut,
  };
}

/** A ladder step in words: "Q4_K_M KLD 0.031", "4-bit −3.33 (Qwen3-4B) · −1.91 (Qwen3-30B)". */
export function stepText(family, s) {
  if (family === 'gguf') return `${s.q} ${s.kld < 0.01 ? s.kld.toFixed(4) : s.kld.toFixed(3)}`;
  if (family === 'mlx')
    return `${s.bits}-bit ${s.deltas.map((d) => `${signed(d.points)} (${d.model})`).join(' · ')}`;
  return `${s.q} ${s.v2.map((d) => signed(d.points)).join(' / ')}`;
}

/** A quantization result in one sentence (the cell's small print and the popover's value). */
export function quantWords(x) {
  if (!x) return '';
  if (x.kind !== 'ladder') return x.words;
  const s = x.current;
  const head =
    x.family === 'gguf'
      ? `${x.study.model}: KLD ${stepText('gguf', s).split(' ')[1]} at ${s.q} (lower is closer to full precision)`
      : x.family === 'mlx'
        ? `MMLU-Pro against bf16 at ${s.bits}-bit: ${s.deltas.map((d) => `${signed(d.points)} points (${d.model})`).join(', ')}`
        : `${s.scheme} against BF16: ${s.v2.map((d) => `${signed(d.points)} (${d.model})`).join(', ')} points on the Open LLM Leaderboard v2 average`;
  const label = x.label.replace(/^./, (c) => c.toUpperCase());
  return `${head}. ${label}.${x.notes.length ? ` ${x.notes.join(' ')}` : ''}`;
}

/** What publishers measured for this model, in one sentence per file, or ''. */
export function measuredWords(m) {
  if (!m) return '';
  return m.groups
    .map((g) => {
      const range =
        g.min === g.max ? `${signed(g.min)} points` : `${signed(g.min)} to ${signed(g.max)} points`;
      const what = g.sameFile ? 'this file' : `its own ${m.family} build of this model (${g.repo})`;
      return `${g.publisher} measured ${what} on ${g.rows.length} ${g.rows.length === 1 ? 'benchmark' : 'benchmarks'}: ${range} against full precision.`;
    })
    .join(' ');
}

// ---------- studies of one model (quant.studies) ----------
/**
 * Studies that measured one specific model (quant.studies), for a version of that model only.
 * Weights studies: the rows of this very file (same quant name and same publisher or repository:
 * `same`), else the study's other files of the model with the same name or the same bits (`near`).
 * KV-cache studies (llama.cpp cache types) apply to every GGUF version of the model. Each result
 * names the model it was measured on, its source, licence and checked date.
 */
export function quantStudiesFor(artifact, { modelId = null } = {}) {
  if (!QT || !modelId || !artifact?.q) return [];
  const format = artifact.format ?? 'gguf';
  const owner = lower(String(artifact.repo ?? '').split('/')[0]);
  const out = [];
  for (const s of QT.studies) {
    if (s.model !== modelId) continue;
    const src = Q.sources[s.source];
    const base = {
      id: s.id,
      kind: s.kind,
      model: s.model,
      modelName: s.modelName,
      label: `study of ${s.modelName} only`,
      metric: s.metric,
      words: s.words,
      setting: s.setting,
      note: s.note ?? null,
      weights: s.weights ?? null,
      checked: s.checked,
      name: src.name,
      url: src.url,
      licence: src.licence,
      credit: src.credit,
      sourceLabel: src.label,
    };
    if (s.kind === 'kvCache') {
      if (format !== 'gguf') continue;
      const rows = s.rows.map((r) => ({
        ...r,
        url: `${src.url}/tree/${s.revision}/runs/${r.run}`,
      }));
      out.push({ ...base, same: false, rows });
      continue;
    }
    const mine = s.rows.filter((r) => r.format === format);
    const isSame = (r) =>
      lower(r.q) === lower(artifact.q) &&
      (r.repo ? r.repo === artifact.repo : lower(r.publisher) === owner);
    const same = mine.filter(isSame);
    const near = same.length
      ? []
      : mine.filter(
          (r) =>
            lower(r.q) === lower(artifact.q) ||
            (r.bits != null && artifact.bits != null && r.bits === Math.round(artifact.bits)),
        );
    const rows = (same.length ? same : near).map((r) => ({
      ...r,
      url: r.log ? `${src.url}/blob/${s.revision}/${r.log}` : src.url,
    }));
    if (rows.length) out.push({ ...base, same: same.length > 0, rows });
  }
  return out;
}

const kldText = (k) => String(Number(k.toPrecision(3)));
/** A study result in one or two sentences, always naming the one model it measured. */
export function studyWords(x) {
  if (!x) return '';
  const head = `Study of ${x.modelName} only (${x.credit.replace(/ \(.*\)$/, '')})`;
  if (x.kind === 'kvCache') {
    const byKv = new Map();
    for (const r of x.rows) byKv.set(r.kv, [...(byKv.get(r.kv) ?? []), r.resolved]);
    const total = x.rows[0].total;
    const parts = [...byKv].map(([kv, n]) => `${kv} cache ${n.join(' and ')}`);
    return `${head}, KV-cache types with ${x.weights} weights: SWE-bench Lite resolved ${parts.join(', ')} of ${total}.${x.note ? ` ${x.note}` : ''}`;
  }
  if (x.metric === 'KLD') {
    const sorted = [...x.rows].sort((a, b) => a.kld - b.kld);
    if (x.same)
      return `${head}: ${sorted.map((r) => `${r.publisher}'s ${r.q} KLD ${kldText(r.kld)}, top token agrees ${r.top1}%`).join('; ')} (against BF16, lower is closer).`;
    const shown = sorted.slice(0, 5).map((r) => `${r.publisher} ${r.q} ${kldText(r.kld)}`);
    const more = sorted.length > 5 ? `, and ${sorted.length - 5} more` : '';
    return `${head}: this file was not measured; other files of this model at the same bits, KLD against BF16 (lower is closer): ${shown.join(', ')}${more}.`;
  }
  const groups = new Map();
  for (const r of x.rows) {
    const k = `${r.repo}|${r.kv ?? ''}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const sentences = [...groups.values()].map((rs) => {
    const r0 = rs[0];
    const who = `${x.same ? 'this file' : `another ${r0.q} build of this model`} (${r0.repo}${r0.kv ? `, ${r0.kv.toUpperCase()} KV cache` : ''})`;
    const vals = rs
      .map(
        (r) => `${r.bench} ${signed(r.points)} (95% interval ${signed(r.lo)} to ${signed(r.hi)})`,
      )
      .join('; ');
    return `${who} against BF16, in points: ${vals}`;
  });
  const text = sentences.map((s, i) => (i ? s[0].toUpperCase() + s.slice(1) : s)).join('. ');
  return `${head}: ${text}.${x.note ? ` ${x.note}` : ''}`;
}

// ---------- short forms for popovers ----------
const credited = (s) =>
  s.by === 'vendor'
    ? 'vendor-reported'
    : s.by === 'lmarena'
      ? 'LMArena'
      : s.by === 'aider'
        ? 'Aider'
        : s.by === 'swebench'
          ? 'SWE-bench'
          : 'Epoch AI';
/** A score in one line: "89.2% GPQA Diamond, Epoch AI, reasoning effort xhigh". */
export function scoreLine(s) {
  const unit = s.unitWord ? ` ${s.unitWord}` : '';
  const extra =
    s.by === 'lmarena' ? s.ciText : [credited(s), s.effortWords].filter(Boolean).join(', ');
  return `${s.text}${unit}, ${s.name}${extra ? `, ${extra}` : ''}`;
}

/**
 * The model's quality as "Label: value" lines for a details popover (rail.js): the index, then
 * each task's independent score, the independent score on the vendor's own test where there is
 * one, and the vendor's beside it, the gap, and the credit (the non-commercial credit when such
 * data is shown).
 */
export function qualityLines(modelId, opts) {
  const x = qualityFor(modelId, opts);
  const lines = [];
  if (x.eci)
    lines.push(
      `${x.eci.label}: ${x.eci.text} (${x.eci.ciText.replace('credible interval ', '')}), Epoch AI`,
    );
  for (const t of x.tasks) {
    if (t.independent) lines.push(`${t.short}: ${scoreLine(t.independent)}`);
    if (t.sameTest) lines.push(`${t.short}, same test: ${scoreLine(t.sameTest)}`);
    if (t.vendor) lines.push(`${t.short}, vendor: ${scoreLine(t.vendor)}`);
    if (!t.known) lines.push(`${t.short}: no benchmark found`);
  }
  if (x.gap) lines.push(x.gap);
  if (x.credit) lines.push(x.credit.split('. ')[0].replace(/\.$/, ''));
  if (x.nc) lines.push(Q.ncCredit.replace(/\.$/, ''));
  return lines;
}

/** The same as HTML with source links (escaped), for popovers that take markup. */
export function qualityHtml(modelId, opts) {
  const x = qualityFor(modelId, opts);
  const a = (s, text) =>
    `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(text)}<span class="q-sr"> (opens in a new tab)</span></a>`;
  const score = (s) =>
    `<span class="q-s${s.vendor ? ' q-vendor' : ''}"><b>${esc(s.text)}</b>${s.unitWord ? ` ${esc(s.unitWord)}` : ''} ` +
    `${esc(s.name)} <span class="q-tag">${esc(s.vendor ? 'vendor-reported' : credited(s))}</span>` +
    `${s.rights === 'nc' ? ` <span class="q-tag">non-commercial data</span>` : ''}` +
    `${s.effortWords ? ` <span class="q-set">${esc(s.effortWords)}</span>` : ''} ${a(s, 'source')}</span>`;
  const rows = x.tasks
    .map(
      (t) =>
        `<dt>${esc(t.label)}</dt><dd>` +
        (t.known
          ? [t.independent, t.sameTest, t.vendor].filter(Boolean).map(score).join('')
          : `<span class="q-u">no benchmark found</span>`) +
        `</dd>`,
    )
    .join('');
  return (
    `<div class="q-box">` +
    (x.eci
      ? `<p class="q-eci"><b>${esc(x.eci.text)}</b> ${esc(x.eci.label)} (${esc(x.eci.ciText)}) · ${a(x.eci, x.eci.caption)}</p>`
      : '') +
    `<dl class="q-dl">${rows}</dl>` +
    (x.gap ? `<p class="q-gap">${esc(x.gap)}</p>` : '') +
    (x.credit
      ? `<p class="q-credit">${esc(x.credit)}${x.checked ? ` Checked ${esc(dayText(x.checked) ?? x.checked)}.` : ''}</p>`
      : '') +
    `</div>`
  );
}
