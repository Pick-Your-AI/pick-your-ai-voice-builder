// Hugging Face Hub metadata for the catalog's models and their artifacts: parameter counts, GGUF
// header fields, base-model links, licence tags and downloads. Pure functions shared by the
// refresh script (catalog-refresh.mjs) and metadata.check.mjs; no I/O here.
//
// The bulk source is cfahlgren1/hub-stats (Apache-2.0), a daily copy of the Hub API; repos it
// lacks come from the Hub API itself (the fallback). Both give the same field names, so one
// normaliser reads either. The catalog's pinned values stay primary: this module only reports
// where the Hub disagrees with them and never writes the catalog.

export const HUB_STATS = Object.freeze({
  dataset: 'cfahlgren1/hub-stats',
  page: 'https://huggingface.co/datasets/cfahlgren1/hub-stats',
  info: 'https://huggingface.co/api/datasets/cfahlgren1/hub-stats',
  parquet: (sha) =>
    `https://huggingface.co/datasets/cfahlgren1/hub-stats/resolve/${sha}/models.parquet`,
  licence: 'Apache-2.0',
  credit: 'cfahlgren1/hub-stats (Apache-2.0), a daily copy of the Hugging Face Hub API',
});

export const HUB_API = Object.freeze({
  model: (repo) =>
    `https://huggingface.co/api/models/${repo}?${[
      'createdAt',
      'downloads',
      'downloadsAllTime',
      'safetensors',
      'gguf',
      'baseModels',
      'tags',
    ]
      .map((e) => `expand[]=${e}`)
      .join('&')}`,
  page: (repo) => `https://huggingface.co/${repo}`,
  derivatives: (repo, limit) =>
    `https://huggingface.co/api/models?filter=base_model:quantized:${repo}&sort=downloads&direction=-1&limit=${limit}&expand[]=downloads&expand[]=library_name&expand[]=gguf`,
});

/** Relative tolerance for "the same parameter count" (rounding of the pinned value). */
export const PARAMS_TOLERANCE = 0.005;
/** A GGUF file may leave out a vision tower or MTP layers, so its count may differ a little more. */
export const GGUF_PARAMS_TOLERANCE = 0.02;

/** Every repo the catalog names (models, then artifacts), each once, in catalog order. */
export function reposOf(catalog) {
  const seen = new Set();
  for (const m of catalog.models ?? []) {
    seen.add(m.repo);
    for (const a of m.artifacts ?? []) seen.add(a.repo);
  }
  return [...seen];
}

const count = (v) => (Number.isFinite(v) && v > 0 ? v : null);

/**
 * One Hub record (a hub-stats row or a Hub API response) → the compact record we keep. Unknown
 * or zero values are null. `via` says which of the two it came from.
 */
export function normalise(row, via) {
  const g = row.gguf ?? null;
  const ggufParams = count(g?.total);
  const bases = (row.baseModels?.models ?? []).map((m) => m.id).filter(Boolean);
  const licences = (row.tags ?? [])
    .filter((t) => typeof t === 'string' && t.startsWith('license:'))
    .map((t) => t.slice('license:'.length));
  return {
    repo: row.id,
    via,
    created: typeof row.createdAt === 'string' ? row.createdAt.slice(0, 10) : null,
    params: count(row.safetensors?.total),
    gguf: g
      ? {
          params: ggufParams,
          architecture: g.architecture ?? null,
          contextLength: count(g.context_length),
        }
      : null,
    base: row.baseModels?.relation ? { relation: row.baseModels.relation, repos: bases } : null,
    licence: licences.length ? licences.join(', ') : null,
    downloads30d: Number.isFinite(row.downloads) ? row.downloads : null,
    downloadsAllTime: Number.isFinite(row.downloadsAllTime) ? row.downloadsAllTime : null,
  };
}

// Catalog licence wording → Hub licence tag, where the two are spelled differently.
const LICENCE_TAG = { 'llama 3.3 community license': 'llama3.3' };
/** The Hub tag the catalog's licence wording stands for ("other (name)" is tagged `other`). */
export function licenceTag(text) {
  const t = String(text ?? '')
    .trim()
    .toLowerCase();
  if (!t) return null;
  if (t.startsWith('other')) return 'other';
  return LICENCE_TAG[t] ?? t;
}

const differs = (a, b, tol) => Math.abs(a - b) > tol * Math.max(Math.abs(a), Math.abs(b));
const billions = (n) => Math.round(n / 1e7) / 100;

/**
 * Where the Hub disagrees with the catalog's pinned values, or cannot confirm them. Each item:
 * { model, repo, kind, ours, hub, note }. Kinds: missing (repo not on the Hub copy or API),
 * params (model repo safetensors total vs paramsB), created, licence, base (an artifact repo
 * not linked to the model's repo by `baseModels`), gguf (a GGUF artifact repo without GGUF
 * metadata), ggufParams, context (GGUF context_length vs contextMax).
 */
export function compareHub(catalog, records) {
  const by = new Map(records.map((r) => [r.repo, r]));
  const out = [];
  const add = (m, repo, kind, ours, hub, note = null) =>
    out.push({ model: m.id, repo, kind, ours, hub, note });
  for (const m of catalog.models ?? []) {
    const r = by.get(m.repo);
    if (!r) add(m, m.repo, 'missing', null, null);
    else {
      if (r.params == null) add(m, m.repo, 'params', m.paramsB, null, 'no safetensors count');
      else if (differs(m.paramsB * 1e9, r.params, PARAMS_TOLERANCE))
        add(m, m.repo, 'params', m.paramsB, billions(r.params));
      if (r.created && r.created !== m.created) add(m, m.repo, 'created', m.created, r.created);
      const tag = licenceTag(m.licence);
      if (r.licence && tag && !r.licence.split(', ').includes(tag))
        add(m, m.repo, 'licence', m.licence, r.licence);
    }
    const done = new Set([m.repo]);
    for (const a of m.artifacts ?? []) {
      if (done.has(a.repo)) continue;
      done.add(a.repo);
      const x = by.get(a.repo);
      if (!x) {
        add(m, a.repo, 'missing', null, null);
        continue;
      }
      if (!x.base?.repos.includes(m.repo))
        add(
          m,
          a.repo,
          'base',
          m.repo,
          x.base ? `${x.base.relation}: ${x.base.repos.join(', ') || 'none'}` : null,
        );
      if (a.format === 'gguf') {
        if (!x.gguf) add(m, a.repo, 'gguf', 'gguf', null, 'no GGUF metadata on the Hub');
        else {
          if (x.gguf.params && differs(m.paramsB * 1e9, x.gguf.params, GGUF_PARAMS_TOLERANCE))
            add(m, a.repo, 'ggufParams', m.paramsB, billions(x.gguf.params));
          if (x.gguf.contextLength && x.gguf.contextLength !== m.contextMax)
            add(m, a.repo, 'context', m.contextMax, x.gguf.contextLength);
        }
      }
    }
  }
  return out;
}

/** Quantized derivatives listed per catalog model (the catalog refresh's discovery list). */
export const TOP_DERIVATIVES = 5;

/**
 * One quantized derivative (a hub-stats row from the discovery query, or an entry of the Hub
 * API's `filter=base_model:quantized:<repo>` list) → { base, repo, via, format, downloads30d }.
 */
export function normaliseDerivative(row, base, via) {
  return {
    base,
    repo: row.id,
    via,
    format: row.gguf ? 'gguf' : (row.library_name ?? null),
    downloads30d: Number.isFinite(row.downloads) ? row.downloads : null,
  };
}

/** Downloads per catalog model: its own repo and the sum over its repos (each repo once). */
export function downloadsOf(catalog, records) {
  const by = new Map(records.map((r) => [r.repo, r]));
  return (catalog.models ?? []).map((m) => {
    const repos = [...new Set([m.repo, ...(m.artifacts ?? []).map((a) => a.repo)])];
    const sum = (k) => {
      const v = repos.map((r) => by.get(r)?.[k]);
      return v.every((x) => x == null) ? null : v.reduce((s, x) => s + (x ?? 0), 0);
    };
    return {
      model: m.id,
      repo: m.repo,
      downloads30d: by.get(m.repo)?.downloads30d ?? null,
      allRepos30d: sum('downloads30d'),
      allReposAllTime: sum('downloadsAllTime'),
      repos: repos.length,
    };
  });
}

const KIND_TEXT = {
  missing: 'not found on the Hub',
  params: 'parameter count (model repo safetensors)',
  created: 'created date',
  licence: 'licence tag',
  base: 'base-model link (artifact repo does not name the model repo)',
  gguf: 'GGUF metadata',
  ggufParams: 'GGUF parameter count',
  context: 'GGUF context length',
};

const cell = (v) => (v == null ? '—' : String(v).replace(/\|/g, '\\|'));
const n = (v) => (v == null ? '—' : v.toLocaleString('en-US'));

/** The mismatch report (hub-stats-diff.md). */
export function diffMarkdown({ file, mismatches, downloads }) {
  const lines = [
    '# Hub metadata vs the catalog',
    '',
    `Generated by \`npm run catalog:refresh\` from \`app/hub-stats.json\`: ${file.records.length} repos, ${file.records.filter((r) => r.via === 'hub-stats').length} from ${HUB_STATS.dataset} (snapshot ${file.snapshot.lastModified ?? 'unknown'}, revision \`${String(file.snapshot.sha ?? 'unknown').slice(0, 7)}\`) and ${file.records.filter((r) => r.via === 'api').length} from the Hub API, checked ${file.checked}.`,
    '',
    "The catalog's pinned values stay primary. This list is for review; nothing here changes the catalog.",
    '',
    `## Mismatches (${mismatches.length})`,
    '',
  ];
  if (!mismatches.length) lines.push('None.', '');
  else {
    lines.push(
      '| Model | Repo | What | Catalog | Hub | Note |',
      '| --- | --- | --- | --- | --- | --- |',
    );
    for (const x of mismatches)
      lines.push(
        `| ${cell(x.model)} | ${cell(x.repo)} | ${cell(KIND_TEXT[x.kind] ?? x.kind)} | ${cell(x.ours)} | ${cell(x.hub)} | ${cell(x.note)} |`,
      );
    lines.push('');
  }
  lines.push(
    '## Downloads',
    '',
    'Hub download counts: the last 30 days, and all time, summed over the model repo and its artifact repos.',
    '',
    '| Model | Repo | 30 days (model repo) | 30 days (all repos) | All time (all repos) | Repos |',
    '| --- | --- | ---: | ---: | ---: | ---: |',
  );
  for (const d of [...downloads].sort((a, b) => (b.allRepos30d ?? -1) - (a.allRepos30d ?? -1)))
    lines.push(
      `| ${d.model} | ${d.repo} | ${n(d.downloads30d)} | ${n(d.allRepos30d)} | ${n(d.allReposAllTime)} | ${d.repos} |`,
    );
  lines.push(
    '',
    `## Quantized builds we don't list (top ${TOP_DERIVATIVES} per model by 30-day downloads)`,
    '',
    'Repos whose `baseModels` names a catalog model as quantized from, not among its artifacts: candidates for the next catalog refresh, not recommendations.',
    '',
    '| Model | Repo | Format | 30 days |',
    '| --- | --- | --- | ---: |',
  );
  const modelOf = new Map(downloads.map((d) => [d.repo, d.model]));
  for (const d of file.derivatives ?? [])
    lines.push(
      `| ${modelOf.get(d.base) ?? d.base} | ${d.repo} | ${cell(d.format)} | ${n(d.downloads30d)} |`,
    );
  lines.push('');
  return lines.join('\n');
}
