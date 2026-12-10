// What the opening cloud's points stand for (cloud.js): every entry in the app's own data, one point
// each, clustered by kind (open models, machines, app plans, API models, provider endpoints, GPU
// rental offers, servers to buy). Counts come from the same files the shortlists are built from,
// so the cloud can never claim more or fewer than the app knows. As the visitor answers (or points
// at an option), what no longer fits is dimmed: `cloudFocus` says which kinds, and which family or
// plan scope inside a kind, stay lit. Main thread only: the worker gets the result as typed arrays.
import catalog from './catalog.json' with { type: 'json' };
import apiFile from './offers/api.json' with { type: 'json' };
import endpointsFile from './offers/endpoints.json' with { type: 'json' };
import onpremFile from './offers/onprem.json' with { type: 'json' };
import plansFile from './offers/plans.json' with { type: 'json' };
import rentalsFile from './offers/rentals.json' with { type: 'json' };

/** The kinds, in cluster order, with the words the description uses (`brief`: the caption's). */
export const CLOUD_KINDS = [
  { key: 'model', one: 'open model', many: 'open models', brief: 'open models' },
  { key: 'machine', one: 'machine', many: 'machines', brief: 'machines' },
  { key: 'app', one: 'app plan', many: 'app plans', brief: 'app plans' },
  // api.json's models, each priced from its vendor's own page; the models.dev community-priced
  // ones the API list adds are counted apart where it is (r9 D-7).
  {
    key: 'api',
    one: 'vendor-priced API model',
    many: 'vendor-priced API models',
    brief: 'vendor-priced APIs',
  },
  { key: 'endpoint', one: 'provider endpoint', many: 'provider endpoints', brief: 'endpoints' },
  { key: 'rental', one: 'GPU rental offer', many: 'GPU rental offers', brief: 'GPU rentals' },
  { key: 'server', one: 'server to buy', many: 'servers to buy', brief: 'servers' },
];
const K = Object.fromEntries(CLOUD_KINDS.map((k, i) => [k.key, i]));
const FAMILIES = (catalog.families ?? []).map((f) => f.id);
/** Sub-group of a model or endpoint point: its family's index + 1 (0: family not known). */
const famSub = (id) => FAMILIES.indexOf(id) + 1;
/** Sub-group of an app plan: 1 for plans for a team or company, 0 for one person. */
const TEAM_SCOPES = new Set(['team', 'enterprise']);
/**
 * Sub-group of an API model: 1 for those the option lists offer (offers.js apiModels: current and
 * preview), 0 for older ones, which fit no answers (D-4: the counts match the shortlist's).
 */
const OFFERED_API = new Set(['current', 'preview']);
/** Each kind's entries in census order (censusOf reads the same files in the same order). */
const ENTRIES = [
  catalog.models ?? [],
  catalog.hardware ?? [],
  plansFile.plans ?? [],
  apiFile.models ?? [],
  endpointsFile.endpoints ?? [],
  rentalsFile.rentals ?? [],
  onpremFile.systems ?? [],
];
/** An entry's place in its kind, by id, per kind. */
const PLACE = ENTRIES.map((list) => new Map(list.map((x, j) => [x.id, j])));
/** Places of the machines that are phones or tablets: what "only a phone" leaves of them. */
const PHONES = ENTRIES[1].flatMap((h, j) => (h.drawing === 'phone' ? [j] : []));
/** Places of the endpoints serving a catalog model. */
const servingOf = (model) =>
  ENTRIES[4].flatMap((e, j) => (e.model?.catalogId === model ? [j] : []));
let census = null;
/**
 * The entries as { counts, kindOf, subOf }: counts per kind (CLOUD_KINDS order), and per entry its
 * kind and sub-group. Computed once, when first asked for.
 */
export function cloudCensus() {
  return (census ??= censusOf({
    catalog,
    plans: plansFile,
    api: apiFile,
    endpoints: endpointsFile,
    rentals: rentalsFile,
    onprem: onpremFile,
  }));
}

/**
 * The census (cloudCensus) of the files given as parsed JSON: catalog.json and offers/plans.json,
 * api.json, endpoints.json, rentals.json and onprem.json. The server counts the files it serves
 * this way for the opening it paints with the page (bundle.mjs opening).
 */
export function censusOf({ catalog: cat, plans, api, endpoints, rentals, onprem }) {
  const families = (cat.families ?? []).map((f) => f.id);
  const sub = (id) => families.indexOf(id) + 1;
  const familyOf = new Map((cat.models ?? []).map((m) => [m.id, m.family]));
  const groups = [
    (cat.models ?? []).map((m) => sub(m.family)),
    (cat.hardware ?? []).map(() => 0),
    (plans.plans ?? []).map((p) => (TEAM_SCOPES.has(p.scope) ? 1 : 0)),
    (api.models ?? []).map((m) => (OFFERED_API.has(m.status) ? 1 : 0)),
    (endpoints.endpoints ?? []).map((e) => sub(familyOf.get(e.model?.catalogId))),
    (rentals.rentals ?? []).map(() => 0),
    (onprem.systems ?? []).map(() => 0),
  ];
  const counts = groups.map((g) => g.length);
  const n = counts.reduce((a, b) => a + b, 0);
  const kindOf = new Uint8Array(n);
  const subOf = new Uint8Array(n);
  let at = 0;
  groups.forEach((g, k) => {
    for (const s of g) {
      kindOf[at] = k;
      subOf[at] = s;
      at += 1;
    }
  });
  return { counts, kindOf, subOf };
}

const ALL = CLOUD_KINDS.map(() => true);
const only = (...keys) => CLOUD_KINDS.map((k) => keys.includes(k.key));
/** The kinds each way of running a model draws on. */
const ROUTE_KINDS = {
  own_device: only('model', 'machine'),
  assistant_app: only('app'),
  model_api: only('api'),
  hosted_weights: only('model', 'endpoint'),
  rented_gpu: only('model', 'rental'),
  // Your own servers are set up on the catalog's machines (the setups list), not systems to buy.
  own_server: only('model', 'machine'),
  buy_or_colo: only('model', 'server'),
  hybrid: ALL,
};
/** Each kind's chosen entry: the answer that picks it (an endpoint also follows the model). */
const PICKED = [
  ['model', 'model'],
  ['machine', 'hw'],
  ['app', 'hostedPlan'],
  ['api', 'apiModel'],
  ['endpoint', 'endpoint'],
  ['rental', 'rental'],
  ['server', 'system'],
];

/**
 * Which entries still fit what is decided (`values`), or what pointing at `action` (an option's
 * "set:slot:value") would decide: { lit: kinds lit (booleans, CLOUD_KINDS order), sub: the
 * sub-group each kind must be in (-1: any), one: the entries a kind is narrowed to by what is
 * chosen in it, as their places in the kind (null: any) }. Nothing decided: everything lit. An
 * answer naming no entry the census knows narrows nothing.
 */
export function cloudFocus(values = {}, action = null) {
  const v = focusValues(values, action);
  let lit = [...ALL];
  const sub = CLOUD_KINDS.map(() => -1);
  const one = CLOUD_KINDS.map(() => null);
  const keep = (mask) => (lit = lit.map((on, i) => on && mask[i]));
  if (ROUTE_KINDS[v.route]) keep(ROUTE_KINDS[v.route]);
  else if (v.fromCode === true || v.fromCode === 'true') keep(only('api', 'endpoint', 'rental'));
  // Nothing may leave the device: only open models on a machine of one's own.
  if (v.dataBoundary === 'device_only') keep(only('model', 'machine'));
  if (v.org && v.org !== 'me') {
    // A team: plans for teams, servers and the code routes; one person's machines drop out,
    // unless the team runs its own servers (set up on the catalog's machines).
    keep(
      v.route === 'own_server'
        ? only('model', 'machine')
        : only('model', 'app', 'api', 'endpoint', 'rental', 'server'),
    );
    sub[K.app] = 1;
  }
  if (v.family && FAMILIES.includes(v.family)) {
    // A family: its models and the endpoints serving them; the places to run them stay.
    keep(only('model', 'machine', 'endpoint', 'rental', 'server'));
    sub[K.model] = sub[K.endpoint] = famSub(v.family);
  }
  // What is chosen in a kind is all that is left of it; a phone, the phones; a model, the
  // endpoints serving it.
  for (const [kind, slot] of PICKED) {
    const j = v[slot] == null ? undefined : PLACE[K[kind]].get(String(v[slot]));
    if (j !== undefined) one[K[kind]] = [j];
  }
  if (!one[K.machine] && v.device === 'phone' && PHONES.length) one[K.machine] = PHONES;
  if (!one[K.endpoint] && one[K.model]) one[K.endpoint] = servingOf(String(v.model));
  // Anything decided: older API models, never offered, fit none of it.
  if (lit.some((on) => !on) || sub.some((s) => s >= 0) || one.some(Boolean)) sub[K.api] = 1;
  return { lit, sub, one };
}

/** The answers a focus stands for: `values`, plus what pointing at `action` would decide. */
function focusValues(values, action) {
  const v = { ...values };
  const m = /^set:([^:@]+):(.+)$/.exec(action ?? '');
  if (m) v[m[1]] = m[2];
  // "For a team" opens the who-is-it-for question: pointing at it previews a team.
  if (action === 'focus:org' || String(v.forTeam) === 'true') v.org ??= 'team';
  return v;
}

const list = (words) =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '');
const int = (x) => x.toLocaleString('en-US');

/**
 * How many entries a focus (cloudFocus) leaves lit: { per: per kind (CLOUD_KINDS order), left,
 * total }; of the page's census, or the one given (censusOf).
 */
export function cloudLeft({ lit, sub, one }, census = cloudCensus()) {
  const { counts, kindOf, subOf } = census;
  const allowed = (one ?? []).map((o) => (o ? new Set(o) : null));
  const per = counts.map(() => 0);
  const nth = counts.map(() => 0); // each entry's place in its kind
  for (let i = 0; i < kindOf.length; i++) {
    const k = kindOf[i];
    const j = nth[k]++;
    if (lit[k] && (sub[k] < 0 || subOf[i] === sub[k]) && (!allowed[k] || allowed[k].has(j)))
      per[k] += 1;
  }
  const sum = (xs) => xs.reduce((a, b) => a + b, 0);
  return { per, left: sum(per), total: sum(counts) };
}

/**
 * Each kind's words while it is still lit (`brief`: the caption's), else null: "Qwen open
 * models", "team and company plans", one entry in the singular.
 */
function kindWords(v, { lit, sub }, per, brief) {
  const family = (catalog.families ?? []).find((f) => f.id === v.family);
  const fam = family ? family.name.replace(/ models$/, '') : null;
  return CLOUD_KINDS.map((k, i) => {
    if (!lit[i] || per[i] === 0) return null;
    const many = brief ? k.brief : k.many;
    return (k.key === 'model' || k.key === 'endpoint') && fam
      ? `${fam} ${per[i] === 1 ? k.one : many}`
      : k.key === 'app' && sub[K.app] === 1
        ? per[i] === 1
          ? 'team or company plan'
          : 'team and company plans'
        : per[i] === 1
          ? k.one
          : many;
  });
}

/** Each kind still lit, counted, in the description's words (`brief`: the caption's). */
const litParts = (v, focus, per, brief) =>
  kindWords(v, focus, per, brief).flatMap((w, i) => (w ? [`${int(per[i])} ${w}`] : []));

/**
 * The cloud's caption, on screen beside it: { head, parts, kinds } — how many entries its points
 * are ("1,431 options"), or how many still fit the answers ("412 of 1,431 fit your answers"), or
 * what the option pointed at (`action`, named `label`) would leave; then the lit kinds, counted;
 * and each kind's label on its cluster ({ n, name, lit }, census order: what is still lit in it,
 * in the caption's words). Of the page's census, or the one given (the server's opening,
 * bundle.mjs).
 */
export function cloudCaption(values = {}, action = null, label = '', census = cloudCensus()) {
  const v = focusValues(values, action);
  const focus = cloudFocus(values, action);
  const { per, left, total } = cloudLeft(focus, census);
  const words = kindWords(v, focus, per, true);
  const parts = words.flatMap((w, i) => (w ? [`${int(per[i])} ${w}`] : []));
  const kinds = CLOUD_KINDS.map((k, i) => ({
    n: per[i],
    name: words[i] ?? k.brief,
    lit: !!words[i],
  }));
  const head =
    left === total
      ? `${int(total)} options`
      : action
        ? `${label || 'This answer'}: ${int(left)} of ${int(total)} options left`
        : `${int(left)} of ${int(total)} options fit your answers`;
  return { head, parts, kinds };
}

/** The cloud in words: what its points are, and how many of them still fit `values`. */
export function cloudWords(values = {}) {
  const { counts } = cloudCensus();
  const all = CLOUD_KINDS.map((k, i) => `${int(counts[i])} ${counts[i] === 1 ? k.one : k.many}`);
  const focus = cloudFocus(values);
  const { per, left, total } = cloudLeft(focus);
  const head = `${int(total)} options this guide draws on, one point each, in clusters by kind: ${list(all)}.`;
  if (left === total) return head;
  const shown = litParts(focusValues(values, null), focus, per, false);
  return `${head} ${int(left)} of them still fit your answers: ${list(shown)}; the rest is dimmed.`;
}

// The cloud in small beside its count (fitCloud): dots in columns of three, each a fixed spot.
const DOTS = 36;
const ROWS = 3;
const STEP = 3.4; // px between dot centres
const DOT_R = 1.15;

/**
 * The cloud in small, for the count beside the figure once the cloud has condensed into it (r10
 * N-1): DOTS dots shared out by the kinds' sizes, in cluster order, each kind's share lit as far
 * as its entries still fit `values` (on a log scale: one entry left of hundreds still shows), the
 * rest faint. It thins as the answers narrow and never vanishes. SVG markup no taller than the
 * count's line (12 px), hidden from screen readers (the count says it); `data-lit` is how many
 * dots are lit, of `data-dots`.
 */
export function fitCloud(values = {}, census = cloudCensus()) {
  const { counts } = census;
  const { per, total } = cloudLeft(cloudFocus(values), census);
  const dots = [];
  counts.forEach((n, k) => {
    if (!n) return;
    const share = Math.max(1, Math.round((n / total) * DOTS));
    const lit = per[k] ? Math.max(1, Math.round((share * Math.log1p(per[k])) / Math.log1p(n))) : 0;
    for (let j = 0; j < share; j++) dots.push(j < lit);
  });
  const cols = Math.ceil(dots.length / ROWS);
  const width = Math.round(cols * STEP + 1);
  // A cloud, not a grid: each dot a little off its spot, the same every time.
  const off = (i, axis) => (((i * 37 + axis * 17) % 11) / 10 - 0.5) * 0.9;
  const circles = dots.map((on, i) => {
    const x = (Math.floor(i / ROWS) + 0.5) * STEP + 0.5 + off(i, 0);
    const y = ((i % ROWS) + 0.5) * 4 + off(i, 1);
    return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${DOT_R}"${on ? '' : ' opacity="0.28"'}/>`;
  });
  const lit = dots.filter(Boolean).length;
  return `<svg class="fit-cloud" width="${width}" height="12" viewBox="0 0 ${width} 12" fill="currentColor" aria-hidden="true" focusable="false" data-lit="${lit}" data-dots="${dots.length}">${circles.join('')}</svg>`;
}
