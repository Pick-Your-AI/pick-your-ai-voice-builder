// AICostBudget's LLM API Price History (huggingface.co/datasets/aicostbudget-ai/llm-api-price-history,
// CC BY 4.0) as a cross-check of our API prices in `npm run prices:diff`. Pure: shared by
// offers/models-dev.mjs (the diff) and pricehistory.check.mjs.
//
// The dataset keeps a dated snapshot of each model's input, cached-input and output price per 1M
// tokens; every row names the official pricing page it was verified against
// (official_source_url) and when (last_verified_at). Only the latest snapshot day is read. A model
// is matched to our record by seller and model id (same spelling rules as models.dev and
// LiteLLM); an empty price is unknown and 0 is never read as free. Nothing from it is shown in the
// app or written to our files: it only marks where our price disagrees.

import { modelKey } from './price-history.js';

export const AICOSTBUDGET = Object.freeze({
  name: 'AICostBudget',
  dataset: 'https://huggingface.co/datasets/aicostbudget-ai/llm-api-price-history',
  csv: 'https://huggingface.co/datasets/aicostbudget-ai/llm-api-price-history/resolve/main/price_snapshots.csv',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  credit:
    'AICostBudget, LLM API Price History, Hugging Face (huggingface.co/datasets/aicostbudget-ai/llm-api-price-history), CC BY 4.0',
});

/** Our provider ids and AICostBudget's provider_id for the same seller. */
export const AICOST_PROVIDERS = Object.freeze({
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google-gemini',
  xai: 'xai',
  mistral: 'mistral-ai',
  deepseek: 'deepseek',
  'amazon-nova': 'amazon-nova',
  cohere: 'cohere',
  alibaba: 'alibaba-qwen',
  moonshotai: 'moonshot-ai',
  minimax: 'minimax',
  zai: 'zhipu-ai',
  meta: 'meta',
});

/** RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF) as an array of row objects. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

/** A dataset price: a positive finite number per 1M tokens, else null. */
const price = (s) => {
  const n = s === '' || s == null ? NaN : Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const idOf = (s) => modelKey(s).replace(/^amazon-/, '');

/**
 * The latest snapshot day's token prices, by `${provider_id}/${model}`:
 * { modelId, status, input, cachedInput, output, url, verified, date }.
 */
export function latestPrices(rows) {
  const tokens = rows.filter((r) => /^1M tokens$/i.test(r.unit) && r.currency === 'USD');
  const date = tokens.reduce((d, r) => (r.snapshot_date > d ? r.snapshot_date : d), '');
  const out = new Map();
  for (const r of tokens) {
    // A retired model's last price is not a current price.
    if (r.snapshot_date !== date || r.status === 'retired') continue;
    out.set(`${r.provider_id}/${idOf(r.model_id)}`, {
      modelId: r.model_id,
      status: r.status || null,
      input: price(r.input_price),
      cachedInput: price(r.cached_input_price),
      output: price(r.output_price),
      url: r.official_source_url || null,
      verified: r.last_verified_at || null,
      date,
    });
  }
  return { date, prices: out };
}

/** Our API records (vendor and community) matched to the latest prices: Map record id → entry. */
export function matchApi(models, latest) {
  const out = new Map();
  for (const m of models) {
    const p = AICOST_PROVIDERS[m.provider];
    const hit = p ? latest.prices.get(`${p}/${idOf(m.modelId)}`) : null;
    if (hit) out.set(m.id, hit);
  }
  return out;
}
