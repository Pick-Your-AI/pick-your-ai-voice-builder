// Keyless, CORS-open price sources and their pure normalisers, shared by the snapshot refresh
// (offers/refresh.mjs, Node), the browser's live fetch (live-prices.js) and offers.check.mjs.
// No I/O here: every function takes the source's parsed JSON and returns new plain objects.
//
// - United Compute GPU offers (https://unitedcompute.ai/api), CC BY 4.0: rented GPUs.
// - Watt & Rack retail colocation rate cards (wattandrack.com), CC BY 4.0: per-kW retail rates.
// - Coloprice colocation price index (coloprice.com), CC BY 4.0: wholesale per-kW benchmarks.
// - EIA API v2 needs a key and is not fetched here; see EIA_KEY_ENV.

// ---------------------------------------------------------------- United Compute (GPU rentals)
export const UC = Object.freeze({
  name: 'United Compute',
  api: 'https://unitedcompute.ai/api/v1/offers',
  providersApi: 'https://unitedcompute.ai/api/v1/providers',
  docs: 'https://unitedcompute.ai/api',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  credit: 'Data: United Compute (unitedcompute.ai), CC BY 4.0',
});

/** United Compute GPU ids → the demo's rented-GPU ids (offers/rentals.json `gpus`). */
export const UC_GPU = Object.freeze({
  'gb200-186gb': 'gb200',
  'gh200-96gb': 'gh200-96gb',
  'b300-sxm-288gb': 'b300',
  'b300-sxm6-pc-288gb': 'b300',
  'b200-sxm-180gb': 'b200',
  'h200-nvl-141gb': 'h200-nvl-143gb',
  'h200-sxm-141gb': 'h200-141gb',
  'h100-nvl-94gb': 'h100-nvl-94gb',
  'h100-sxm-80gb': 'h100-80gb',
  'h100-pcie-80gb': 'h100-80gb',
  'h100-mega-sxm-80gb': 'h100-80gb',
  'a100-sxm-40gb': 'a100-40gb',
  'a100-pcie-40gb': 'a100-40gb',
  'a100-sxm-80gb': 'a100-80gb',
  'a100-pcie-80gb': 'a100-80gb',
  'l40s-48gb': 'l40s-48gb',
  'l40-48gb': 'l40-48gb',
  'l4-24gb': 'l4-24gb',
  'rtx-pro-6000-server-96gb': 'rtx-pro-6000-96gb',
  'rtx-pro-6000-workstation-96gb': 'rtx-pro-6000-96gb',
  'rtx-pro-6000-max-q-workstation-96gb': 'rtx-pro-6000-96gb',
  'rtx-6000-ada-48gb': 'rtx-6000-ada-48gb',
  'rtx-a6000-48gb': 'rtx-a6000-48gb',
  'rtx-5090-32gb': 'rtx-5090-32gb',
  'rtx-4090-24gb': 'rtx-4090-24gb',
  'rtx-3090-24gb': 'rtx-3090-24gb',
  'mi300x-192gb': 'mi300x-192gb',
  'mi350x-288gb': 'mi350x-288gb',
  'a10-24gb': 'a10-24gb',
  'v100-sxm-16gb': 'v100-16gb',
  'v100-pcie-16gb': 'v100-16gb',
});

/** Machine sizes kept: one GPU, or a whole 2-, 4- or 8-GPU machine. */
export const UC_COUNTS = Object.freeze([1, 2, 4, 8]);
/** United Compute marks an offer not fresh after 2 hours without a check. */
export const UC_FRESH_MS = 2 * 60 * 60 * 1000;

/** The United Compute ids that map to one demo GPU (what the browser queries for a GPU in view). */
export const ucIdsFor = (gpu) => Object.keys(UC_GPU).filter((id) => UC_GPU[id] === gpu);

/** The query URL for one United Compute GPU id: every machine size, pricing and stock state. */
export const ucQueryUrl = (ucId, extra = {}) => {
  const q = new URLSearchParams({
    gpu: ucId,
    gpu_count: 'any',
    pricing: 'any',
    in_stock: 'any',
    limit: '1000',
    ...extra,
  });
  return `${UC.api}?${q}`;
};

/** A MIG slice, fractional or shared GPU: not a whole GPU, so never a rental row. */
export function isFractional(o) {
  const count = o?.gpu_count;
  if (!Number.isInteger(count) || count < 1) return true;
  return (
    /(^|-)mig(-|$)/i.test(String(o.gpu_id ?? '')) ||
    /\bMIG\b|\bslice\b|fraction|\bvGPU\b|\bshared\b|partial/i.test(String(o.gpu_name ?? ''))
  );
}

/**
 * Fresh: United Compute says so (`fresh: true`, checked within 2 hours) and the check is no more
 * than 2 hours older than `now` (the response's `updated_at`, or the clock). Stale offers have no
 * current price.
 */
export function isFresh(o, now) {
  if (o?.fresh !== true) return false;
  const at = Date.parse(o.checked_at ?? '');
  const ref = typeof now === 'number' ? now : Date.parse(now ?? '');
  if (!Number.isFinite(at)) return false;
  return !Number.isFinite(ref) || ref - at <= UC_FRESH_MS;
}

/**
 * The price an offer can be shown at: the rentable price, else (a cloud that publishes no
 * availability, `in_stock: null`) its list price. Sold out (`in_stock: false`) gives null.
 */
export function ucPrice(o) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  if (num(o?.price_per_hour) != null) return { value: o.price_per_hour, kind: 'rentable' };
  if (o?.in_stock === null && num(o?.list_price_per_hour) != null)
    return { value: o.list_price_per_hour, kind: 'list' };
  return null;
}

// "provider|product id[@region]|tier|pricing[|8x]" → the product id without the region.
const productOf = (o) =>
  String(o.offer_id ?? '')
    .split('|')[1]
    ?.replace(/@.*$/, '') ?? '';
const round4 = (v) => Math.round(v * 1e4) / 1e4;
const PRICING_WORD = { on_demand: 'on demand', spot: 'spot (the cloud can stop it)' };
/**
 * A cloud's region as an English reader reads it: numbered zones a cloud writes in Chinese
 * ("16区", zone 16) become "zone 16"; other names stay as the cloud writes them.
 */
export const regionWord = (name) =>
  name == null ? name : String(name).replace(/(\d+)\s*区/g, 'zone $1');
const CLOUD_WORD = { datacenter: 'data center', community: 'marketplace host' };

/**
 * One compact demo rental row from a United Compute offer, or null when it is not a fresh,
 * priced, whole-GPU on-demand or spot offer of a demo GPU. Its id is stable across refreshes (demo
 * GPU, cloud, cloud type, pricing, machine size); `ucExpand` gives the full rentals.json shape.
 */
export function ucRow(o) {
  const gpu = UC_GPU[o.gpu_id];
  const price = ucPrice(o);
  if (!gpu || !price || isFractional(o) || !UC_COUNTS.includes(o.gpu_count)) return null;
  if ((o.pricing !== 'on_demand' && o.pricing !== 'spot') || !isFresh(o)) return null;
  const product = productOf(o);
  const cloud = o.cloud_type === 'community' ? 'community' : 'datacenter';
  const named = (o.regions ?? []).map((r) => regionWord(r.location ?? r.id));
  const notes = [
    o.reseller ? 'resells another cloud’s GPUs' : null,
    o.via ? `listed through ${o.via}` : null,
  ].filter(Boolean);
  return {
    id: `uc:${gpu}|${o.provider_id}|${cloud}|${o.pricing}|${o.gpu_count}`,
    via: 'unitedcompute',
    provider: o.provider_id,
    gpu,
    ucGpu: o.gpu_id,
    gpuLabel: o.gpu_name,
    sku: !product || product === o.gpu_id ? o.gpu_name : product,
    vramGb: o.vram_gb ?? null,
    gpusPerUnit: o.gpu_count,
    commitment: o.pricing,
    cloudType: cloud,
    perGpuHour: round4(price.value),
    priceKind: price.kind,
    stock: price.kind === 'list' ? 'not published' : (o.stock_level ?? null),
    region: named.length
      ? named.length > 3
        ? `${named.slice(0, 3).join(', ')} +${named.length - 3} more`
        : named.join(', ')
      : null,
    ...(notes.length ? { notes } : {}),
    checkedAt: o.checked_at,
  };
}

/** The United Compute query that reproduces one compact row's price. */
export const ucSourceUrl = (r) =>
  `${UC.api}?${new URLSearchParams({ gpu: r.ucGpu, provider: r.provider, pricing: r.commitment, gpu_count: String(r.gpusPerUnit), in_stock: 'any' })}`;

/** A compact United Compute row in the full rentals.json row shape (billing, term, source…). */
export function ucExpand(r) {
  const count = r.gpusPerUnit;
  return {
    ...r,
    region: regionWord(r.region),
    minGpus: 1,
    billing: count === 1 ? 'per_gpu' : 'per_instance',
    term: `${CLOUD_WORD[r.cloudType]}, ${PRICING_WORD[r.commitment]}${count > 1 ? `, whole ${count}-GPU machine` : ''}`,
    instanceHour: round4(r.perGpuHour * count),
    derived: count > 1 ? 'instanceHour' : null,
    notes: [
      r.priceKind === 'list' ? 'list price; the cloud does not publish availability' : null,
      ...(r.notes ?? []),
      UC.credit,
    ].filter(Boolean),
    cautions:
      r.cloudType === 'community'
        ? ['marketplace host: hardware and reliability vary by host']
        : [],
    unknowns: [],
    status: {},
    source: ucSourceUrl(r),
    // The day the price was seen where the reader is (DE-7), as every date on screen is.
    checked: localDate(r.checkedAt),
  };
}

/** Clouds kept per demo GPU × machine size × pricing × cloud type: the cheapest ones. */
export const UC_PER_GROUP = 4;

/**
 * Demo rental rows from United Compute offers: whole GPUs of demo GPU types, fresh, priced. One
 * row per cloud × demo GPU × cloud type × pricing × machine size (its cheapest listing, ties by
 * product), then the `perGroup` cheapest clouds of each GPU × size × pricing × cloud type. `now`
 * is the response's `updated_at`. Returns the rows (sorted by id), the clouds they cite and what
 * was dropped, by reason.
 */
export function ucRows(offers, { now, perGroup = UC_PER_GROUP } = {}) {
  const dropped = {
    fractional: 0,
    stale: 0,
    unpriced: 0,
    unmapped: 0,
    size: 0,
    duplicate: 0,
    beyondCheapest: 0,
  };
  const seen = new Set();
  const best = new Map();
  const listings = new Map();
  const providers = new Map();
  const cheaper = (a, b) =>
    a.perGpuHour < b.perGpuHour || (a.perGpuHour === b.perGpuHour && a.sku < b.sku);
  for (const o of offers ?? []) {
    if (seen.has(o.offer_id)) {
      dropped.duplicate += 1;
      continue;
    }
    seen.add(o.offer_id);
    if (isFractional(o)) dropped.fractional += 1;
    else if (!isFresh(o, now)) dropped.stale += 1;
    else if (!UC_GPU[o.gpu_id]) dropped.unmapped += 1;
    else if (!UC_COUNTS.includes(o.gpu_count)) dropped.size += 1;
    else {
      const row = ucRow(o);
      if (!row) {
        dropped.unpriced += 1;
        continue;
      }
      listings.set(row.id, (listings.get(row.id) ?? 0) + 1);
      const prev = best.get(row.id);
      if (!prev || cheaper(row, prev)) best.set(row.id, row);
      if (!providers.has(o.provider_id) || (o.provider_url && !providers.get(o.provider_id).url))
        providers.set(o.provider_id, { name: o.provider_name, url: o.provider_url ?? null });
    }
  }
  const groups = new Map();
  for (const r of best.values()) {
    const g = `${r.gpu}|${r.cloudType}|${r.commitment}|${r.gpusPerUnit}`;
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  const rows = [...groups.values()]
    .flatMap((list) => {
      const sorted = list.sort((a, b) =>
        cheaper(a, b) ? -1 : cheaper(b, a) ? 1 : a.id < b.id ? -1 : 1,
      );
      dropped.beyondCheapest += Math.max(0, sorted.length - perGroup);
      return sorted.slice(0, perGroup);
    })
    .map((r) => {
      const n = listings.get(r.id);
      return n > 1 ? { ...r, notes: [...(r.notes ?? []), `cheapest of ${n} listings`] } : r;
    })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const used = new Set(rows.map((r) => r.provider));
  return {
    rows,
    providers: [...providers]
      .filter(([id]) => used.has(id))
      .map(([id, p]) => ({
        id,
        name: p.name,
        pricingUrl: p.url,
        machineReadable: UC.docs,
        checked: null,
        billing: null,
        note: UC.credit,
        via: 'unitedcompute',
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
    dropped,
  };
}

export const RENTALS_RIGHTS =
  'Hand-checked rows (no `via`): facts copied from the providers’ own published pages or official price APIs, with attribution; list prices as of each row’s checked date; AWS EC2 and Azure from their price APIs, Runpod from its GraphQL API. Rows with `via: unitedcompute`: the United Compute GPU price API, CC BY 4.0 (Data: United Compute (unitedcompute.ai)); prices are United Compute’s observations at `checkedAt`. Vast.ai marketplace offers appear only through United Compute: we rely on United Compute’s CC BY 4.0 licence for them, not on Vast.ai’s terms, and nothing is fetched from Vast.ai directly. No endorsement implied.';

/**
 * The rentals file: the hand-checked rows of `base` plus the United Compute rows. `uc` = { rows,
 * providers, meta } with meta.providersTracked (United Compute's cloud ids) and meta.updatedAt (its
 * `updated_at`). A hand row gives way only to a United Compute row for the same offer (same cloud,
 * same pricing, on demand or spot, and same machine: its SKU when both name one, else the GPU and
 * GPUs per machine), and only when the hand row was last checked before United Compute's update;
 * a hand row re-checked at its own source that day (azureRecheck) stays beside it. Low-priority,
 * reserved, flex and serverless prices, and machines United Compute does not list, always stay: a
 * cloud joining United Compute's tracked list does not remove them. Pure: the same inputs give the
 * same file.
 */
export function mergeRentals(base, uc) {
  const tracked = new Set(uc.meta?.providersTracked ?? []);
  const ucRows = uc.rows ?? [];
  const ucDay = String(uc.meta?.updatedAt ?? '').slice(0, 10);
  const sameOffer = (h, u) =>
    h.provider === u.provider &&
    h.commitment === u.commitment &&
    !/low priority/i.test(h.term ?? '') &&
    (h.sku && u.sku ? h.sku === u.sku : h.gpu === u.gpu && h.gpusPerUnit === u.gpusPerUnit);
  const hand = (base.rentals ?? []).filter((r) => r.via !== 'unitedcompute');
  const kept = hand.filter(
    (r) =>
      !(r.commitment === 'on_demand' || r.commitment === 'spot') ||
      String(r.checked ?? '') >= ucDay ||
      !ucRows.some((u) => sameOffer(r, u)),
  );
  const handIds = new Set(kept.map((r) => r.provider));
  const handProviders = (base.providers ?? []).filter(
    (p) => p.via !== 'unitedcompute' && handIds.has(p.id),
  );
  const have = new Set(handProviders.map((p) => p.id));
  const header = Object.fromEntries(
    Object.entries(base).filter(([k]) => !['rentals', 'providers', 'sources'].includes(k)),
  );
  return {
    ...header,
    snapshot: String(uc.meta?.updatedAt ?? base.snapshot).slice(0, 10),
    rights: RENTALS_RIGHTS,
    credit: UC.credit,
    sources: {
      unitedcompute: {
        name: UC.name,
        api: UC.api,
        docs: UC.docs,
        licence: UC.licence,
        licenceUrl: UC.licenceUrl,
        credit: UC.credit,
        updatedAt: uc.meta?.updatedAt ?? null,
        kept: `whole GPUs (1, 2, 4 or 8 per machine), on demand and spot, fresh (checked within 2 hours), priced; per demo GPU × cloud × cloud type × pricing × machine size its cheapest listing, then the ${UC_PER_GROUP} cheapest clouds per demo GPU × machine size × pricing × cloud type`,
        providersTracked: [...tracked].sort(),
        dropped: uc.meta?.dropped ?? null,
      },
    },
    gpus: base.gpus,
    providers: [...handProviders, ...(uc.providers ?? []).filter((p) => !have.has(p.id))],
    rentals: [...kept, ...ucRows],
  };
}

// ---------------------------------------------------------------- Azure retail prices (hand rows)
export const AZURE_RETAIL = 'https://prices.azure.com/api/retail/prices';
const AZURE_RESERVED_YEARS = { '1 Year': 1, '3 Years': 3, '5 Years': 5 };

/** The retail-price queries (one per region) that re-check the hand-checked Azure rows. */
export function azureRetailUrls(rows) {
  const byRegion = new Map();
  for (const r of rows.filter((x) => x.provider === 'azure' && x.via !== 'unitedcompute'))
    byRegion.set(r.region, new Set([...(byRegion.get(r.region) ?? []), r.sku]));
  return [...byRegion].map(([region, skus]) => {
    const filter = `serviceName eq 'Virtual Machines' and armRegionName eq '${region}' and (${[
      ...skus,
    ]
      .sort()
      .map((s) => `armSkuName eq '${s}'`)
      .join(' or ')})`;
    return `${AZURE_RETAIL}?$filter=${encodeURIComponent(filter)}`;
  });
}

// Which retail meter a hand row prices, from its id's last part (on_demand, spot, low_priority,
// reserved_<n>year(s)_per_hour), and that meter's machine-hour price.
function azureMachineHour(row, items) {
  if (typeof row?.id !== 'string' || !row.sku || !row.region) return null;
  const kind = row.id.split(':').at(-1);
  const linux = items.filter(
    (i) =>
      i &&
      i.armSkuName === row.sku &&
      i.armRegionName === row.region &&
      Number.isFinite(i.retailPrice) &&
      i.retailPrice > 0 &&
      typeof i.productName === 'string' &&
      !/windows/i.test(i.productName) &&
      i.type !== 'DevTestConsumption',
  );
  if (kind.startsWith('reserved_')) {
    const years = Number(kind.match(/^reserved_(\d+)year/)?.[1]);
    const hit = linux.find(
      (i) => i.type === 'Reservation' && AZURE_RESERVED_YEARS[i.reservationTerm] === years,
    );
    const hourly = hit ? Math.round((hit.retailPrice / (years * 8760)) * 1e3) / 1e3 : null;
    return Number.isFinite(hourly) && hourly > 0 ? hourly : null;
  }
  const meters = { on_demand: null, spot: /spot$/i, low_priority: /low priority$/i };
  if (!Object.hasOwn(meters, kind)) return null;
  const meter = meters[kind];
  const hit = linux.find(
    (i) =>
      i.type === 'Consumption' &&
      typeof i.meterName === 'string' &&
      i.meterName.length > 0 &&
      (meter ? meter.test(i.meterName) : !/(spot|low priority)$/i.test(i.meterName)),
  );
  return hit ? hit.retailPrice : null;
}

/**
 * Re-checks the hand-checked Azure rows against the Azure retail price API (`items`: the
 * concatenated `Items` of azureRetailUrls). A row whose meter still has a positive price takes its
 * current price and `checked: today`; a row without one is omitted and listed in `gone`. Other rows
 * pass unchanged.
 */
export function azureRecheck(rows, items, today) {
  if (!Array.isArray(items)) throw new Error('Azure prices: expected an Items array');
  const out = [];
  const gone = [];
  for (const r of rows) {
    if (r.provider !== 'azure' || r.via === 'unitedcompute') {
      out.push(r);
      continue;
    }
    const instanceHour = azureMachineHour(r, items);
    const perGpuHour =
      instanceHour != null && Number.isFinite(r.gpusPerUnit) && r.gpusPerUnit > 0
        ? Math.round((instanceHour / r.gpusPerUnit) * 1e4) / 1e4
        : null;
    if (!Number.isFinite(perGpuHour) || perGpuHour <= 0) {
      gone.push(r.id);
      continue;
    }
    out.push({
      ...r,
      instanceHour,
      perGpuHour,
      checked: today,
    });
  }
  return { rows: out, gone };
}

/** Update the hand-checked Azure prices and the provider's check date together. */
export function withAzurePrices(base, items, today) {
  const { rows, gone } = azureRecheck(base.rentals ?? [], items, today);
  // The next refresh only queries the rows we save. It cannot recover a missing price.
  if (gone.length) throw new Error(`Missing Azure retail prices for ${gone.join(', ')}`);
  const hasAzure = rows.some((r) => r.provider === 'azure' && r.via !== 'unitedcompute');
  return {
    ...base,
    providers: (base.providers ?? []).map((p) =>
      hasAzure && p.id === 'azure' && p.via !== 'unitedcompute' ? { ...p, checked: today } : p,
    ),
    rentals: rows,
  };
}
// ---------------------------------------------------------------- freshness labels
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_PARTS = { day: 'numeric', month: 'short', year: 'numeric' };
const DAY_UTC = new Intl.DateTimeFormat('en-GB', { ...DAY_PARTS, timeZone: 'UTC' });
const DAY_HERE = new Intl.DateTimeFormat('en-GB', DAY_PARTS);

/**
 * A date as every screen writes it (DE-7): "7 Dec 2026", in the reader's own time zone (or
 * `timeZone`). A date-only value ("2026-12-04") is that day as written; a timestamp is the day it
 * was where the reader is (04:02 UTC on 8 Dec is 7 Dec in Chicago). Null when unknown or unreadable.
 */
export function dayText(value, { timeZone } = {}) {
  const at = value == null || value === '' ? NaN : Date.parse(value);
  if (!Number.isFinite(at)) return null;
  if (DATE_ONLY.test(String(value))) return DAY_UTC.format(at);
  return (
    timeZone ? new Intl.DateTimeFormat('en-GB', { ...DAY_PARTS, timeZone }) : DAY_HERE
  ).format(at);
}

/** A timestamp's day where the reader is, as YYYY-MM-DD; a date-only value as it is; else null. */
export function localDate(value) {
  const at = value == null || value === '' ? NaN : Date.parse(value);
  if (!Number.isFinite(at)) return null;
  if (DATE_ONLY.test(String(value))) return String(value);
  const d = new Date(at);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/**
 * How a price says where it came from: "live · checked 3 Dec 2026, 14:05 UTC" for a value the
 * browser fetched (the source's own check time, with its date and time zone, in `timeZone`,
 * default the reader's), "live · source dated 29 Oct 2026" when the live source states only a
 * date (fetched now, but its data is that old), and "snapshot · 3 Dec 2026" for the committed
 * snapshot. An unknown date says so.
 */
export function freshnessLabel({ live = false, checkedAt = null, timeZone } = {}) {
  const at = checkedAt == null ? NaN : Date.parse(checkedAt);
  if (!Number.isFinite(at)) return live ? 'live · check time unknown' : 'snapshot · date unknown';
  const dateOnly = DATE_ONLY.test(String(checkedAt));
  const day = dayText(checkedAt, { timeZone });
  if (!live) return `snapshot · ${day}`;
  if (dateOnly) return `live · source dated ${day}`;
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
    timeZoneName: 'short',
  }).format(at);
  return `live · checked ${day}, ${time}`;
}

const perHour = (v) => `$${Number(v).toFixed(2)}/GPU-h`;

/**
 * The freshness words for one United Compute rental row. `snapshot` = { perGpuHour, checked } (the
 * committed row); `live` = null before or without a live fetch, else { updatedAt, row } where row
 * is the same offer in the fetched data ({ perGpuHour, checkedAt }) or null when it is not offered
 * now. Returns { live, text }: "snapshot · 3 Dec 2026", "live · checked 14:05", "live · checked
 * 14:05: now $2.10/GPU-h (snapshot $2.49/GPU-h)" or "live · checked 14:05: not offered now".
 */
export function rentalFreshness(snapshot, live, { timeZone } = {}) {
  if (!live) return { live: false, text: freshnessLabel({ checkedAt: snapshot?.checked }) };
  if (!live.row)
    return {
      live: true,
      text: `${freshnessLabel({ live: true, checkedAt: live.updatedAt, timeZone })}: not offered now`,
    };
  const head = freshnessLabel({ live: true, checkedAt: live.row.checkedAt, timeZone });
  const was = snapshot?.perGpuHour;
  return {
    live: true,
    text:
      was != null && live.row.perGpuHour !== was
        ? `${head}: now ${perHour(live.row.perGpuHour)} (snapshot ${perHour(was)})`
        : head,
  };
}

// ---------------------------------------------------------------- colocation
export const WATT_RACK = Object.freeze({
  name: 'Watt & Rack',
  url: 'https://wattandrack.com/colocation/pricing/',
  data: 'https://wattandrack.com/data/colocation-retail-prices.json',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://wattandrack.com/methodology/#data-licence',
  credit: 'Watt & Rack (wattandrack.com), CC BY 4.0',
});
export const COLOPRICE = Object.freeze({
  name: 'Coloprice',
  url: 'https://coloprice.com/data/',
  data: 'https://coloprice.com/data/colocation-price-index.json',
  licence: 'CC BY 4.0',
  licenceUrl: 'https://coloprice.com/license/',
  credit: 'Source: Coloprice — https://coloprice.com, CC BY 4.0',
});
/** Kilowatts at and above which a requirement is wholesale (the CBRE 250–500 kW benchmark band). */
export const WHOLESALE_KW = 250;

// Market names as the sources write them → US state codes. A market outside this table counts
// only toward the national ('US') range.
const RETAIL_CITY_STATE = [
  [/^Ashburn\b/, ['VA']],
  [/^Atlanta\b/, ['GA']],
  [/^Buffalo\b/, ['NY']],
  [/^Chicago\b/, ['IL']],
  [/^Dallas\b/, ['TX']],
  [/^Fremont\b/, ['CA']],
  [/^Los Angeles\b/, ['CA']],
  [/^New York\b/, ['NY']],
  [/^San Jose\b/, ['CA']],
  [/^Seattle\b/, ['WA']],
];
const WHOLESALE_STATE = {
  'north-america': ['US'],
  'northern-virginia': ['VA'],
  chicago: ['IL'],
  dallas: ['TX'],
  houston: ['TX'],
  'los-angeles': ['CA'],
  'silicon-valley': ['CA'],
  phoenix: ['AZ'],
  atlanta: ['GA'],
  hillsboro: ['OR'],
  'new-york': ['NY', 'NJ'],
};
const statesOfCity = (m) => RETAIL_CITY_STATE.find(([re]) => re.test(String(m)))?.[1] ?? [];
const uniqSorted = (xs) => [...new Set(xs)].sort();

/**
 * The colocation snapshot body from the Watt & Rack retail JSON and the Coloprice index JSON:
 * US operator rate cards that state kW (USD per kW-month = price / kW stated, Watt & Rack's derived
 * figure) and US wholesale benchmarks per market. Cards without a stated kW, other countries and
 * other currencies are counted in `excluded`, never converted or guessed.
 */
export function coloFromSources(wr, cp) {
  const rows = wr?.rows ?? [];
  const us = rows.filter((r) => r.country === 'usa');
  const noKw = us.filter((r) => r.pricePerKw == null);
  const otherCurrency = us.filter((r) => r.pricePerKw != null && r.currency !== 'USD');
  const retail = us
    .filter((r) => r.pricePerKw != null && r.currency === 'USD')
    .map((r) => ({
      operator: r.operator,
      product: r.product,
      markets: [...(r.markets ?? [])],
      states: uniqSorted((r.markets ?? []).flatMap(statesOfCity)),
      kw: r.kwStated ?? null,
      perKw: r.pricePerKw,
      price: r.price ?? null,
      priceMax: r.priceMax ?? null,
      unit: r.unit,
      meteredEnergy: r.meteredEnergy ?? null,
      checked: r.checkedAt ?? null,
      source: r.source?.url ?? null,
      sourceLabel: r.source?.label ?? null,
    }))
    .sort((a, b) => a.perKw - b.perKw || a.operator.localeCompare(b.operator));
  const unmappedMarkets = uniqSorted(
    us.flatMap((r) => r.markets ?? []).filter((m) => !statesOfCity(m).length),
  );
  const wholesale = (cp?.markets ?? [])
    .filter((m) => WHOLESALE_STATE[m.slug] && m.wholesaleUsdKwMo != null)
    .map((m) => ({
      market: m.slug,
      name: m.name?.en ?? m.slug,
      states: WHOLESALE_STATE[m.slug],
      low: m.wholesaleRange?.[0] ?? null,
      mid: m.wholesaleUsdKwMo,
      high: m.wholesaleRange?.[1] ?? null,
      yoyPct: m.yoyPct ?? null,
      sourceLabel: m.source?.label ?? null,
      source: m.source?.url ?? null,
    }))
    .sort((a, b) => a.market.localeCompare(b.market));
  return {
    sources: {
      wattandrack: {
        ...WATT_RACK,
        attribution: wr?.attribution ?? null,
        licenseNote: wr?.licenseNote ?? null,
        updated: wr?.updated ?? null,
        checkedFrom: wr?.checkedFrom ?? null,
        checkedTo: wr?.checkedTo ?? null,
      },
      coloprice: {
        ...COLOPRICE,
        licenceText: cp?.license ?? null,
        updated: cp?.updated ?? null,
        period: cp?.period ?? null,
        note: cp?.notes?.en ?? null,
      },
    },
    retail,
    wholesale,
    excluded: {
      usCardsWithoutKw: noKw.length,
      usCardsOtherCurrency: otherCurrency.length,
      nonUsCards: rows.length - us.length,
      nonUsOrUnmappedWholesaleMarkets: (cp?.markets ?? []).length - wholesale.length,
      unmappedUsMarkets: unmappedMarkets,
    },
  };
}

const lowOf = (w) => w.low ?? w.mid;
const highOf = (w) => w.high ?? w.mid;
const cents = (v) => Math.round(v * 100) / 100;

/**
 * Published colocation rates for a US state code ('US' = every US card and the North America
 * benchmark) and `itKw`: the retail rate-card range and the wholesale benchmark, both USD per
 * kW-month, and which one fits the load (wholesale at WHOLESALE_KW and above). `amountRange` is
 * that range × kW, or null when the load or the range is unknown. A state with no published
 * card or benchmark stays unknown (null), never 0 and never another state's price.
 */
export function coloRange(colo, { state, itKw } = {}) {
  const code = String(state ?? 'US')
    .trim()
    .toUpperCase();
  const kw = typeof itKw === 'number' && Number.isFinite(itKw) && itKw >= 0 ? itKw : null;
  const cards = (colo?.retail ?? []).filter((r) => code === 'US' || r.states.includes(code));
  const marks = (colo?.wholesale ?? []).filter((w) =>
    code === 'US' ? w.states.includes('US') : w.states.includes(code),
  );
  const retail = cards.length
    ? {
        low: Math.min(...cards.map((r) => r.perKw)),
        high: Math.max(...cards.map((r) => r.perKw)),
        cards: cards.length,
        // Rack sizes of the cards that state kW (a per-kW price list states none): null if none.
        kwMin: cards.some((r) => r.kw)
          ? Math.min(...cards.filter((r) => r.kw).map((r) => r.kw))
          : null,
        kwMax: cards.some((r) => r.kw)
          ? Math.max(...cards.filter((r) => r.kw).map((r) => r.kw))
          : null,
        operators: uniqSorted(cards.map((r) => r.operator)),
        sources: cards.map((r) => ({
          label: `${r.operator}: ${r.product}`,
          url: r.source,
          checked: r.checked,
        })),
      }
    : null;
  const wholesale = marks.length
    ? {
        low: Math.min(...marks.map(lowOf)),
        high: Math.max(...marks.map(highOf)),
        markets: marks.map((w) => w.name),
        sources: marks.map((w) => ({ label: w.sourceLabel, url: w.source, via: 'coloprice' })),
      }
    : null;
  const tier = kw == null ? null : kw >= WHOLESALE_KW ? 'wholesale' : 'retail';
  const range = tier ? (tier === 'wholesale' ? wholesale : retail) : null;
  return {
    state: code,
    known: Boolean(retail || wholesale),
    tier,
    unit: 'USD per kW-month',
    retail,
    wholesale,
    amountRange:
      range && kw != null ? { low: cents(range.low * kw), high: cents(range.high * kw) } : null,
  };
}

// ---------------------------------------------------------------- electricity (hook only)
/**
 * EIA API v2 needs a key, which must stay out of the page: a future refresh reads it from this
 * environment variable at build time and never writes it to a file. Not used yet.
 */
export const EIA_KEY_ENV = 'EIA_API_KEY';
export const EIA_RETAIL_SALES =
  'https://api.eia.gov/v2/electricity/retail-sales/data/?frequency=monthly&data[0]=price&facets[sectorid][]=COM&facets[sectorid][]=IND&facets[sectorid][]=RES';

/**
 * Memory a GPU's label states, in decimal GB (model files and caches are decimal GB): "80 GiB" is
 * 85.9 GB, "80 GB" stays 80. null when the label states none.
 */
export function labelVramGb(label) {
  const m = /(\d+(?:\.\d+)?)\s*(gib|gb)\b/i.exec(String(label ?? ''));
  if (!m) return null;
  return m[2].toLowerCase() === 'gib'
    ? Math.round(Number(m[1]) * 1.073741824 * 10) / 10
    : Number(m[1]);
}

// Rented GPU kinds the importer recognises in a provider's GPU text: [pattern, key, label, GB].
// First match wins; the key is what rentals.json `gpu` and the catalog `rentalGpus` use.
export const GPU_CLASSES = [
  [/gb200/, 'gb200', 'GB200', 192],
  [/gh200/, 'gh200-96gb', 'GH200 96GB', 96],
  [/b300/, 'b300', 'B300', 288],
  [/b200/, 'b200', 'B200', 180],
  [/h200.*nvl/, 'h200-nvl-143gb', 'H200 NVL 143GB', 143],
  [/h200/, 'h200-141gb', 'H200 141GB', 141],
  [/h100.*nvl/, 'h100-nvl-94gb', 'H100 NVL 94GB', 94],
  [/h100/, 'h100-80gb', 'H100 80GB', 80],
  [/a100.*40/, 'a100-40gb', 'A100 40GB', 40],
  [/a100/, 'a100-80gb', 'A100 80GB', 80],
  [/l40s/, 'l40s-48gb', 'L40S 48GB', 48],
  [/l40/, 'l40-48gb', 'L40 48GB', 48],
  [/\bl4\b/, 'l4-24gb', 'L4 24GB', 24],
  [/rtx ?pro ?6000|rtxpro6000/, 'rtx-pro-6000-96gb', 'RTX PRO 6000 96GB', 96],
  [/6000 ?ada/, 'rtx-6000-ada-48gb', 'RTX 6000 Ada 48GB', 48],
  [/a6000/, 'rtx-a6000-48gb', 'RTX A6000 48GB', 48],
  [/5090/, 'rtx-5090-32gb', 'RTX 5090 32GB', 32],
  [/4090/, 'rtx-4090-24gb', 'RTX 4090 24GB', 24],
  [/3090/, 'rtx-3090-24gb', 'RTX 3090 24GB', 24],
  [/mi300x/, 'mi300x-192gb', 'MI300X 192GB', 192],
  [/mi350x/, 'mi350x-288gb', 'MI350X 288GB', 288],
  [/mi355x/, 'mi355x-288gb', 'MI355X 288GB', 288],
  [/\brubin\b/, 'rubin-288gb', 'Rubin 288GB', 288],
  [/\ba10\b/, 'a10-24gb', 'A10 24GB', 24],
  [/v100/, 'v100-16gb', 'V100 16GB', 16],
];
