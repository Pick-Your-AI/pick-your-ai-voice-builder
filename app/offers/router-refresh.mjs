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
//          --dry-run      print the summary, write nothing
// Note: offers/import.mjs rebuilds endpoints.json from the research snapshot; run this after it.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as prettier from 'prettier';

const here = dirname(fileURLToPath(import.meta.url));
const FILE = join(here, 'endpoints.json');
const ROUTER = 'https://router.huggingface.co/v1/models';
// Our provider ids that the router names differently (as offers/import.mjs maps them).
const HF_PROVIDER_ID = { fireworks: 'fireworks-ai' };

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const dryRun = process.argv.includes('--dry-run');
const from = arg('from', null);
const samples = from ? 1 : Math.max(1, Number(arg('samples', 3)));
const gap = Math.max(0, Number(arg('gap', 60)));
const today = new Date().toISOString().slice(0, 10);

/** One reading of the router: model id|provider → its listing. */
async function reading() {
  const body = from
    ? JSON.parse(readFileSync(from, 'utf8'))
    : await (async () => {
        const res = await fetch(ROUTER, {
          headers: { accept: 'application/json', 'user-agent': 'PickYourAI-voice-demo-refresh' },
        });
        if (!res.ok) throw new Error(`${ROUTER}: HTTP ${res.status}`);
        return res.json();
      })();
  const out = new Map();
  for (const m of body.data ?? [])
    for (const p of m.providers ?? []) out.set(`${m.id}|${p.provider}`, p);
  return out;
}

const readings = [];
for (let n = 0; n < samples; n++) {
  if (n) await new Promise((r) => setTimeout(r, gap * 1000));
  readings.push(await reading());
  console.log(`reading ${n + 1} of ${samples}: ${readings.at(-1).size} provider listings`);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

const file = JSON.parse(readFileSync(FILE, 'utf8'));
const counts = { listed: 0, unlisted: 0, sampled: 0, repriced: 0 };
for (const e of file.endpoints) {
  if (!e.via?.includes('hf-router')) continue;
  const key = `${e.model.hfId}|${HF_PROVIDER_ID[e.provider] ?? e.provider}`;
  const seen = readings.map((r) => r.get(key)).filter(Boolean);
  // The first readings were the snapshot's own (file.snapshot), before samples were kept.
  if (e.measured && !e.measured.samples)
    e.measured.samples = [[file.snapshot, e.measured.tps, e.measured.ttftMs ?? null]];
  e.routerChecked ??= file.snapshot;
  if (!seen.length) {
    counts.unlisted += 1;
    continue;
  }
  counts.listed += 1;
  e.routerChecked = today;
  // The router's throughput is its own rolling figure: readings minutes apart often agree, so a
  // day keeps one sample, the median of its readings.
  const speeds = seen.map((p) => num(p.throughput)).filter((v) => v != null);
  const ttft = seen.map((p) => num(p.first_token_latency_ms)).filter((v) => v != null);
  if (speeds.length) {
    counts.sampled += 1;
    // A second run on the same day replaces that day's sample.
    const all = [
      ...(e.measured?.samples ?? []).filter((s) => s[0] !== today),
      [today, Math.round(median(speeds)), ttft.length ? Math.round(median(ttft)) : null],
    ];
    const ttfts = all.map((s) => s[2]).filter((v) => v != null);
    e.measured = {
      ttftMs: ttfts.length ? median(ttfts) : null,
      tps: median(all.map((s) => s[1])),
      samples: all,
    };
  }
  const last = seen.at(-1).pricing ?? {};
  const price = { in: num(last.input), out: num(last.output) };
  if (price.in == null || price.out == null) continue;
  if (e.src.price === 'hf') {
    if (e.in !== price.in || e.out !== price.out) counts.repriced += 1;
    e.in = price.in;
    e.out = price.out;
    if (num(last.input_cache_read) != null) e.cachedIn = num(last.input_cache_read);
  } else if (e.hfRouterPrice) {
    if (e.hfRouterPrice.in !== price.in || e.hfRouterPrice.out !== price.out) counts.repriced += 1;
    e.hfRouterPrice = price;
  }
}
file.sources.hf.checked = today;

console.log(
  `router ${today}: ${counts.listed} endpoints listed (${counts.sampled} with a speed), ${counts.unlisted} not listed today (readings kept, dated), ${counts.repriced} prices changed`,
);
if (!dryRun) {
  const options = (await prettier.resolveConfig(FILE)) ?? {};
  writeFileSync(
    FILE,
    await prettier.format(JSON.stringify(file, null, 2), { ...options, filepath: FILE }),
  );
}
