// Conditions in schema.json use the research contract's rule-expression format
// (contracts/v1/schemas/ruleset.schema.json): all, any, not, implies, exists, eq, ne, lt, lte, gt,
// gte, in, contains, intersects, subset_of; operands { literal } or { ref }.
//
// The demo's ref scopes:
//   { ref: { scope: 'answer', slot } }           a decided slot value
//   { ref: { scope: 'context', pointer } }       JSON pointer into the derived context (see providers.js)
//   { ref: { scope: 'item', pointer } }          JSON pointer into the option or row being rendered
//   { ref: { scope: 'option', pointer } }        JSON pointer into the option itself (`/recommended`)
//   { ref: { scope: 'changed', slot } }          true when the slot's value changed this turn
//   { ref: { scope: 'changedAny', slot } }       same, for any member of a repeatable group (group.js):
//                                                "users" changed for any model on the machine
//   { ref: { scope: 'catalog', kind, pointer } }   the contract's own scopes (canonical.js): the
//   { ref: { scope: 'selection', kind, pointer } } catalog record or selection of that kind
//
// As in the contract, a missing value is unknown, and unknown is never true: callers treat it as false.
export const UNKNOWN = undefined;

const ARRAY_INDEX_RE = /^(0|[1-9][0-9]*)$/;
const DECIMAL_RE = /^(0|[1-9][0-9]*)(\.[0-9]{1,12})?$/;
const BINARY_OPS = new Set([
  'eq',
  'ne',
  'lt',
  'lte',
  'gt',
  'gte',
  'in',
  'contains',
  'intersects',
  'subset_of',
]);

const own = (obj, key) =>
  obj !== null && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : UNKNOWN;

export function pointerGet(root, pointer) {
  if (pointer == null || pointer === '' || pointer === '/') return root ?? UNKNOWN;
  if (typeof pointer !== 'string' || !pointer.startsWith('/')) return UNKNOWN;
  let v = root;
  for (const raw of pointer.split('/').slice(1)) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(v)) {
      if (!ARRAY_INDEX_RE.test(key)) return UNKNOWN;
      const idx = Number(key);
      if (idx >= v.length || !Object.hasOwn(v, idx)) return UNKNOWN;
      v = v[idx];
    } else if (v !== null && typeof v === 'object') {
      if (!Object.hasOwn(v, key)) return UNKNOWN;
      v = v[key];
    } else {
      return UNKNOWN;
    }
  }
  return v ?? UNKNOWN;
}

function operand(o, env) {
  if (o == null) return UNKNOWN;
  if (Object.hasOwn(o, 'literal')) return o.literal;
  const r = o.ref;
  if (!r) throw new Error(`Unsupported operand ${JSON.stringify(o)}`);
  if (r.scope === 'answer') return own(env?.answers, r.slot) ?? UNKNOWN;
  if (r.scope === 'changed') return Boolean(env?.changed?.has(r.slot));
  if (r.scope === 'changedAny') return Boolean((env?.changedAny ?? env?.changed)?.has(r.slot));
  if (r.scope === 'context') return pointerGet(env?.context, r.pointer);
  if (r.scope === 'item') return pointerGet(env?.item, r.pointer);
  if (r.scope === 'option') return pointerGet(env?.option, r.pointer);
  if (r.scope === 'catalog') return pointerGet(own(env?.catalog, r.kind), r.pointer);
  if (r.scope === 'selection') return pointerGet(own(env?.selection, r.kind), r.pointer);
  throw new Error(`Unknown ref scope ${r.scope}`);
}

function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && DECIMAL_RE.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function structuralEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => structuralEqual(x, b[i]));
  }
  if (
    a !== null &&
    b !== null &&
    typeof a === 'object' &&
    typeof b === 'object' &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return (
      ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && structuralEqual(a[k], b[k]))
    );
  }
  return false;
}

function same(a, b) {
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return na === nb;
  return structuralEqual(a, b);
}

const has = (list, x) => Array.isArray(list) && list.some((y) => structuralEqual(y, x));

/** true | false | undefined (unknown) */
export function evaluate(e, env) {
  if (e === true || e === false) return e;
  if (e == null) return true;
  switch (e.op) {
    case 'all': {
      const vs = e.args.map((a) => evaluate(a, env));
      return vs.includes(false) ? false : vs.includes(UNKNOWN) ? UNKNOWN : true;
    }
    case 'any': {
      const vs = e.args.map((a) => evaluate(a, env));
      return vs.includes(true) ? true : vs.includes(UNKNOWN) ? UNKNOWN : false;
    }
    case 'not': {
      const v = evaluate(e.arg, env);
      return v === UNKNOWN ? UNKNOWN : !v;
    }
    case 'implies': {
      const a = evaluate(e.if, env);
      const b = evaluate(e.then, env);
      return a === false || b === true ? true : a === UNKNOWN || b === UNKNOWN ? UNKNOWN : false;
    }
    case 'exists': {
      const v = operand(e.value, env);
      return v !== UNKNOWN && v !== null && v !== false;
    }
  }
  if (!BINARY_OPS.has(e.op)) throw new Error(`Unknown op ${e.op}`);
  const l = operand(e.left, env);
  const r = operand(e.right, env);
  if (l === UNKNOWN || r === UNKNOWN) return UNKNOWN;
  switch (e.op) {
    case 'eq':
      return same(l, r);
    case 'ne':
      return !same(l, r);
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      const nl = num(l);
      const nr = num(r);
      if (nl === null || nr === null) return UNKNOWN;
      if (e.op === 'lt') return nl < nr;
      if (e.op === 'lte') return nl <= nr;
      if (e.op === 'gt') return nl > nr;
      return nl >= nr;
    }
    case 'in':
    case 'contains': {
      const [container, item] = e.op === 'contains' ? [l, r] : [r, l];
      if (typeof container === 'string') {
        return typeof item === 'string' ? container.includes(item) : UNKNOWN;
      }
      return Array.isArray(container) ? has(container, item) : UNKNOWN;
    }
    case 'intersects':
      return Array.isArray(l) && Array.isArray(r) ? l.some((x) => has(r, x)) : UNKNOWN;
    case 'subset_of':
      return Array.isArray(l) && Array.isArray(r) ? l.every((x) => has(r, x)) : UNKNOWN;
  }
}

export const holds = (e, env) => evaluate(e, env) === true;
