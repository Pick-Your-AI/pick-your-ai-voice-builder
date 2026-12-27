// The Hugging Face router's speeds and prices, re-read (r9 D-6). The router's throughput moves from
// one day to the next, so each provider keeps a sample a day ([day, tok/s, ms to the first token],
// the median of that run's readings) and shows the samples' median as its speed, their lowest and
// highest as its range; a provider is "fastest" only when its range clears every other's
// (providers.js hostedRanked).
// Router prices (src.price 'hf', or hfRouterPrice beside a provider's own sheet) are replaced with
// today's. An endpoint the router does not list today keeps its readings and the day it was last
// listed (`routerChecked`): its card says how old they are.
// Run: npm run offers:refresh [-- --samples 3 --gap 60]   reads the router `samples` times, `gap`
//      seconds apart, and rewrites offers/endpoints.json (Prettier-formatted).
// Options: --from <file>  a saved GET of https://router.huggingface.co/v1/models (one reading)
//          --file <file>  target endpoints snapshot (default: app/offers/endpoints.json)
//          --dry-run      print the summary, write nothing
// Fails closed (non-zero exit, file untouched) on malformed, empty, or truncated router responses
// or when price-tracked listings lack valid positive prices.
// Note: offers/import.mjs rebuilds endpoints.json from the research snapshot; run this after it.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, 'endpoints.json');
export const ROUTER = 'https://router.huggingface.co/v1/models';
// Our provider ids that the router names differently (as offers/import.mjs maps them).
const HF_PROVIDER_ID = { fireworks: 'fireworks-ai' };
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const HEADERS = { accept: 'application/json', 'user-agent': 'PickYourAI-voice-demo-refresh' };
// Reject sudden catalog collapses (for example, truncated responses) while allowing normal churn.
export const MIN_LISTED_SHARE = 0.25;

const isPlainObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};
const endpointKey = (e) => {
  if (typeof e?.model?.hfId !== 'string' || !e.model.hfId.trim()) return null;
  if (typeof e?.provider !== 'string' || !e.provider.trim()) return null;
  const provider = Object.hasOwn(HF_PROVIDER_ID, e.provider)
    ? HF_PROVIDER_ID[e.provider]
    : e.provider;
  return `${e.model.hfId}|${provider}`;
};

export function parseArgs(argv) {
  let dryRun = false;
  let from = null;
  let filePath = FILE;
  let samples = null;
  let gap = 60;
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') {
      dryRun = true;
    } else if (flag === '--from') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('missing value for --from');
      from = value;
    } else if (flag === '--file') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('missing value for --file');
      filePath = resolve(value);
    } else if (flag === '--samples') {
      const raw = argv[++i];
      if (!raw || !/^[1-9]\d*$/.test(raw)) {
        throw new Error(`invalid --samples value "${raw ?? ''}": expected a positive integer`);
      }
      samples = Number(raw);
    } else if (flag === '--gap') {
      const raw = argv[++i];
      const value = raw === undefined || raw === '' ? NaN : Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`invalid --gap value "${raw ?? ''}": expected a non-negative number`);
      }
      gap = value;
    } else {
      throw new Error(`unknown option "${flag}"`);
    }
  }
  return {
    dryRun,
    from,
    filePath,
    samples: from ? 1 : (samples ?? 3),
    gap,
  };
}

/** Validate and index one router response: `model id|provider` -> provider listing. */
export function parseRouterReading(body) {
  if (!isPlainObject(body) || !Array.isArray(body.data)) {
    throw new Error('HF router: expected a JSON object with a data array');
  }
  const out = new Map();
  for (const m of body.data) {
    if (!isPlainObject(m) || typeof m.id !== 'string' || !m.id.trim()) {
      throw new Error('HF router: expected each data entry to be a model object with an id');
    }
    if (m.providers !== undefined && !Array.isArray(m.providers)) {
      throw new Error(`HF router: expected providers array for ${m.id}`);
    }
    for (const p of m.providers ?? []) {
      if (!isPlainObject(p) || typeof p.provider !== 'string' || !p.provider.trim()) {
        throw new Error(
          `HF router: expected each provider entry for ${m.id} to be an object with a provider id`,
        );
      }
      out.set(`${m.id}|${p.provider}`, p);
    }
  }
  if (!out.size) {
    throw new Error('HF router: response contained 0 provider listings');
  }
  return out;
}

/** Fetch or read one snapshot of the router and parse it into a listing map. */
export async function fetchRouterReading({
  from = null,
  url = ROUTER,
  fetchImpl = fetch,
  readFile = readFileSync,
} = {}) {
  const body = from
    ? JSON.parse(readFile(from, 'utf8'))
    : await (async () => {
        const res = await fetchImpl(url, {
          headers: HEADERS,
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
        return res.json();
      })();
  return parseRouterReading(body);
}

/**
 * Apply one or more parsed router readings to an endpoints snapshot without mutating `base`.
 * Throws before returning if readings are empty, match too few tracked endpoints, or lack valid
 * positive prices for price-tracked listings.
 */
export function withRouterReadings(
  base,
  readings,
  today,
  { minListedShare = MIN_LISTED_SHARE } = {},
) {
  if (!isPlainObject(base) || !Array.isArray(base.endpoints)) {
    throw new Error('HF router: expected an endpoints snapshot object');
  }
  if (typeof today !== 'string' || !DATE_ONLY.test(today)) {
    throw new Error(`HF router: expected a YYYY-MM-DD date, got "${today}"`);
  }
  if (
    typeof minListedShare !== 'number' ||
    !Number.isFinite(minListedShare) ||
    minListedShare <= 0 ||
    minListedShare > 1
  ) {
    throw new Error(`HF router: invalid minListedShare ${minListedShare}`);
  }
  if (!Array.isArray(readings) || !readings.length) {
    throw new Error('HF router: expected at least one reading');
  }
  for (let i = 0; i < readings.length; i += 1) {
    if (!(readings[i] instanceof Map) || !readings[i].size) {
      throw new Error(`HF router: reading ${i + 1} contained 0 provider listings`);
    }
  }

  const file = structuredClone(base);
  const tracked = file.endpoints.filter((e) => e.via?.includes('hf-router'));
  const counts = {
    tracked: tracked.length,
    listed: 0,
    unlisted: 0,
    sampled: 0,
    priced: 0,
    pricedCandidates: 0,
    repriced: 0,
  };
  if (!tracked.length) return { file, counts };

  if (!isPlainObject(file.sources?.hf)) {
    throw new Error('HF router: endpoints snapshot is missing sources.hf');
  }
  const prevChecked = file.sources.hf.checked;
  const previouslyListed = tracked.filter(
    (e) => (e.routerChecked ?? file.snapshot) === prevChecked,
  ).length;
  const baseline = previouslyListed > 0 ? previouslyListed : tracked.length;
  const minListed = Math.max(1, Math.ceil(baseline * minListedShare));

  const trackedKeys = tracked.map(endpointKey);
  for (let i = 0; i < readings.length; i += 1) {
    const r = readings[i];
    let matched = 0;
    for (const key of trackedKeys) {
      if (key && r.has(key)) matched += 1;
    }
    if (matched === 0) {
      throw new Error(
        `HF router: reading ${i + 1} matched 0 of ${tracked.length} tracked endpoints`,
      );
    }
    if (matched < minListed) {
      throw new Error(
        `HF router: reading ${i + 1} matched only ${matched} of ${tracked.length} tracked endpoints (expected at least ${minListed} from ${baseline} previously listed)`,
      );
    }
  }

  for (const e of tracked) {
    const key = endpointKey(e);
    const seen = key ? readings.map((r) => r.get(key)).filter(Boolean) : [];
    // The first readings were the snapshot's own (file.snapshot), before samples were kept.
    if (e.measured && !e.measured.samples && num(e.measured.tps) != null) {
      e.measured.samples = [[file.snapshot, e.measured.tps, num(e.measured.ttftMs)]];
    }
    e.routerChecked ??= file.snapshot;
    if (!seen.length) {
      counts.unlisted += 1;
      continue;
    }
    counts.listed += 1;
    // The router's throughput is its own rolling figure: readings minutes apart often agree, so a
    // day keeps one sample, the median of its readings.
    const speeds = seen.map((p) => num(p.throughput)).filter((v) => v != null);
    const ttft = seen.map((p) => num(p.first_token_latency_ms)).filter((v) => v != null);
    const roundedTps = speeds.length ? Math.round(median(speeds)) : null;
    const tpsSample = roundedTps != null && roundedTps > 0 ? roundedTps : null;
    const roundedTtft = ttft.length ? Math.round(median(ttft)) : null;
    const ttftSample = roundedTtft != null && roundedTtft > 0 ? roundedTtft : null;
    if (tpsSample != null) {
      counts.sampled += 1;
      // A second run on the same day replaces that day's sample.
      const all = [
        ...(e.measured?.samples ?? []).filter((s) => s[0] !== today),
        [today, tpsSample, ttftSample],
      ];
      const ttfts = all.map((s) => s[2]).filter((v) => v != null);
      e.measured = {
        ttftMs: ttfts.length ? median(ttfts) : null,
        tps: median(all.map((s) => s[1])),
        samples: all,
      };
    }

    const rawPricing = seen.at(-1).pricing;
    const last = isPlainObject(rawPricing) ? rawPricing : {};
    const price = { in: num(last.input), out: num(last.output) };
    const hasPrice = price.in != null && price.out != null;
    const expectsHfPrice = e.src?.price === 'hf' || Boolean(e.hfRouterPrice);
    const displaysHfPrice =
      e.src?.price === 'hf' || (Boolean(e.hfRouterPrice) && (e.in == null || e.out == null));
    if (expectsHfPrice) counts.pricedCandidates += 1;

    if (hasPrice) {
      if (expectsHfPrice) counts.priced += 1;
      if (e.src?.price === 'hf') {
        if (e.in !== price.in || e.out !== price.out) counts.repriced += 1;
        e.in = price.in;
        e.out = price.out;
        const cachedIn = num(last.input_cache_read);
        if (cachedIn != null) e.cachedIn = cachedIn;
      } else if (e.hfRouterPrice) {
        if (e.hfRouterPrice.in !== price.in || e.hfRouterPrice.out !== price.out) {
          counts.repriced += 1;
        }
        e.hfRouterPrice = price;
      }
    }

    if (displaysHfPrice ? hasPrice : hasPrice || tpsSample != null) {
      e.routerChecked = today;
    }
  }

  if (counts.pricedCandidates > 0) {
    const minPriced = Math.max(1, Math.ceil(counts.pricedCandidates * minListedShare));
    if (counts.priced === 0) {
      throw new Error(
        `HF router: 0 of ${counts.pricedCandidates} listed price-tracked endpoints had valid positive prices`,
      );
    }
    if (counts.priced < minPriced) {
      throw new Error(
        `HF router: only ${counts.priced} of ${counts.pricedCandidates} listed price-tracked endpoints had valid positive prices (expected at least ${minPriced})`,
      );
    }
  } else if (counts.sampled === 0) {
    throw new Error(`HF router: ${counts.listed} listed endpoints had no usable speed readings`);
  }

  file.sources.hf.checked = today;
  return { file, counts };
}

export async function refreshRouter({
  filePath = FILE,
  from = null,
  samples = from ? 1 : 3,
  gap = 60,
  dryRun = false,
  today = new Date().toISOString().slice(0, 10),
  fetchImpl = fetch,
  readFile = readFileSync,
  writeFile = writeFileSync,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
  minListedShare = MIN_LISTED_SHARE,
} = {}) {
  if (!Number.isInteger(samples) || samples < 1) {
    throw new Error(`HF router: invalid samples count ${samples}`);
  }
  if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) {
    throw new Error(`HF router: invalid gap ${gap}`);
  }
  const beforeText = readFile(filePath, 'utf8');
  const base = JSON.parse(beforeText);
  const readings = [];
  for (let n = 0; n < samples; n += 1) {
    if (n) await sleep(gap * 1000);
    readings.push(await fetchRouterReading({ from, fetchImpl, readFile }));
    log(`reading ${n + 1} of ${samples}: ${readings.at(-1).size} provider listings`);
  }
  const { file, counts } = withRouterReadings(base, readings, today, { minListedShare });
  log(
    `router ${today}: ${counts.listed} endpoints listed (${counts.sampled} with a speed), ${counts.unlisted} not listed today (readings kept, dated), ${counts.repriced} prices changed`,
  );
  let written = false;
  if (!dryRun) {
    const options = (await prettier.resolveConfig(filePath)) ?? {};
    const formatted = await prettier.format(JSON.stringify(file, null, 2), {
      ...options,
      filepath: filePath,
    });
    if (formatted !== beforeText) {
      writeFile(filePath, formatted);
      written = true;
    }
  }
  return { file, counts, written };
}

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  }
};

if (isMain()) {
  try {
    await refreshRouter(parseArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(`endpoints.json not refreshed: ${err.message}`);
    process.exitCode = 1;
  }
}
