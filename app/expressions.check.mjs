// Contract rule-expression evaluator semantics (expressions.js): Kleene three-valued logic,
// strict equality without cross-type coercion, guarded numeric ordering, typed set/membership
// operators, and prototype-safe JSON pointer traversal.
//   node app/expressions.check.mjs
import assert from 'node:assert/strict';
import { evaluate, holds, pointerGet, UNKNOWN } from './expressions.js';
import { engineOutcomes, engineRulesPass } from './canonical.js';

const lit = (v) => ({ literal: v });
const bin = (op, left, right) => ({ op, left: lit(left), right: lit(right) });
const missing = { op: 'eq', left: { ref: { scope: 'answer', slot: 'missing' } }, right: lit('x') };
const truthy = bin('eq', 1, 1);
const falsy = bin('eq', 1, 2);

let passed = 0;
const check = (actual, expected, label) => {
  assert.equal(actual, expected, label);
  passed += 1;
};

// 1. Kleene three-valued logic: implies, all, any, not.
const impliesTable = [
  [truthy, truthy, true, 'implies(T, T)'],
  [truthy, falsy, false, 'implies(T, F)'],
  [truthy, missing, UNKNOWN, 'implies(T, U)'],
  [falsy, truthy, true, 'implies(F, T)'],
  [falsy, falsy, true, 'implies(F, F)'],
  [falsy, missing, true, 'implies(F, U)'],
  [missing, truthy, true, 'implies(U, T)'],
  [missing, true, true, 'implies(U, true)'],
  [missing, falsy, UNKNOWN, 'implies(U, F)'],
  [missing, missing, UNKNOWN, 'implies(U, U)'],
];
for (const [a, b, want, label] of impliesTable) {
  check(evaluate({ op: 'implies', if: a, then: b }, {}), want, label);
}
check(evaluate({ op: 'all', args: [missing, falsy] }, {}), false, 'all(U, F) -> false');
check(evaluate({ op: 'all', args: [missing, truthy] }, {}), UNKNOWN, 'all(U, T) -> UNKNOWN');
check(evaluate({ op: 'any', args: [missing, truthy] }, {}), true, 'any(U, T) -> true');
check(evaluate({ op: 'any', args: [missing, falsy] }, {}), UNKNOWN, 'any(U, F) -> UNKNOWN');
check(evaluate({ op: 'not', arg: missing }, {}), UNKNOWN, 'not(U) -> UNKNOWN');
check(holds(missing, {}), false, 'holds(U) -> false');
check(holds({ op: 'implies', if: missing, then: truthy }, {}), true, 'holds(implies(U, T))');

// 2. Strict equality (eq / ne): no loose cross-type coercion, contract decimal strings allowed.
const eqCases = [
  [0, false, false, '0 != false'],
  [0, '', false, '0 != ""'],
  [0, null, false, '0 != null'],
  [1, true, false, '1 != true'],
  ['true', true, false, '"true" != true'],
  ['false', false, false, '"false" != false'],
  ['null', null, false, '"null" != null'],
  [[1, 2], '1,2', false, '[1, 2] != "1,2"'],
  [{ a: 1 }, { b: 2 }, false, '{ a: 1 } != { b: 2 }'],
  [{ a: 1 }, { a: 1 }, true, '{ a: 1 } == { a: 1 }'],
  [[1, 2], [1, 2], true, '[1, 2] == [1, 2]'],
  [1, '1', true, '1 == "1"'],
  [20, '20.0', true, '20 == "20.0"'],
  ['1.5', '1.500', true, '"1.5" == "1.500"'],
  [0, -0, true, '0 == -0'],
  ['01', 1, false, 'leading-zero string != 1'],
  [' 1', 1, false, 'whitespace string != 1'],
  ['-1', -1, false, 'negative string != -1'],
  ['1e2', 100, false, 'scientific string != 100'],
  ['0.0000000000001', 1e-13, false, '13-place decimal string != 1e-13'],
  [NaN, NaN, false, 'NaN != NaN'],
  [Infinity, 'Infinity', false, 'Infinity != "Infinity"'],
  [null, null, true, 'null == null'],
];
for (const [l, r, want, label] of eqCases) {
  check(evaluate(bin('eq', l, r), {}), want, `eq: ${label}`);
  check(evaluate(bin('ne', l, r), {}), !want, `ne: ${label}`);
}
check(
  evaluate({ op: 'eq', left: { ref: { scope: 'answer', slot: 'x' } }, right: lit(0) }, {}),
  UNKNOWN,
  'eq with UNKNOWN',
);
check(
  evaluate({ op: 'ne', left: { ref: { scope: 'answer', slot: 'x' } }, right: lit(0) }, {}),
  UNKNOWN,
  'ne with UNKNOWN',
);

// 3. Numeric ordering (lt / lte / gt / gte): non-numeric and non-finite operands yield UNKNOWN.
const orderCases = [
  ['lt', 1, 2, true],
  ['lt', -5, 0, true],
  ['lte', '20.0', 20, true],
  ['gt', '2.5', '2.0', true],
  ['gte', 10, '10.00', true],
  ['lt', false, 1, UNKNOWN],
  ['lte', true, 1, UNKNOWN],
  ['gte', null, 0, UNKNOWN],
  ['lt', 'abc', 5, UNKNOWN],
  ['gt', '', -1, UNKNOWN],
  ['lt', ' 1', 2, UNKNOWN],
  ['lt', '-1', 0, UNKNOWN],
  ['lt', '01', 2, UNKNOWN],
  ['lt', '1e2', 200, UNKNOWN],
  ['lt', [], 1, UNKNOWN],
  ['gt', {}, 0, UNKNOWN],
  ['lt', NaN, 5, UNKNOWN],
  ['lte', NaN, NaN, UNKNOWN],
  ['lt', 1, Infinity, UNKNOWN],
  ['gt', Infinity, 1, UNKNOWN],
  ['lt', -Infinity, 0, UNKNOWN],
  ['gt', '9'.repeat(400), 1, UNKNOWN],
];
for (const [op, l, r, want] of orderCases) {
  check(evaluate(bin(op, l, r), {}), want, `${op}(${JSON.stringify(l)}, ${JSON.stringify(r)})`);
}

// 4. Set and membership operators (in / contains / intersects / subset_of).
const setCases = [
  ['subset_of', [], 'x', UNKNOWN, 'subset_of([], "x") -> UNKNOWN'],
  ['subset_of', [], null, UNKNOWN, 'subset_of([], null) -> UNKNOWN'],
  ['subset_of', ['a'], 'x', UNKNOWN, 'subset_of(["a"], "x") -> UNKNOWN'],
  ['subset_of', 'x', ['a'], UNKNOWN, 'subset_of("x", ["a"]) -> UNKNOWN'],
  ['subset_of', [], [], true, 'subset_of([], []) -> true'],
  ['subset_of', [], ['a'], true, 'subset_of([], ["a"]) -> true'],
  ['subset_of', ['a'], ['a', 'b'], true, 'subset_of(["a"], ["a", "b"]) -> true'],
  ['subset_of', ['a', 'c'], ['a', 'b'], false, 'subset_of(["a", "c"], ["a", "b"]) -> false'],
  ['subset_of', [1], ['1'], false, 'subset_of([1], ["1"]) -> false'],
  ['subset_of', [0], [false], false, 'subset_of([0], [false]) -> false'],
  ['intersects', 'x', ['a'], UNKNOWN, 'intersects("x", ["a"]) -> UNKNOWN'],
  ['intersects', ['a'], 'x', UNKNOWN, 'intersects(["a"], "x") -> UNKNOWN'],
  ['intersects', [], 'x', UNKNOWN, 'intersects([], "x") -> UNKNOWN'],
  ['intersects', ['a', 'b'], ['b', 'c'], true, 'intersects(["a", "b"], ["b", "c"]) -> true'],
  ['intersects', ['a'], ['b'], false, 'intersects(["a"], ["b"]) -> false'],
  ['intersects', [0], [false], false, 'intersects([0], [false]) -> false'],
  ['intersects', [1], ['1'], false, 'intersects([1], ["1"]) -> false'],
  ['in', 'a', 123, UNKNOWN, 'in("a", 123) -> UNKNOWN'],
  ['in', 'a', {}, UNKNOWN, 'in("a", {}) -> UNKNOWN'],
  ['in', 'a', null, UNKNOWN, 'in("a", null) -> UNKNOWN'],
  ['in', 1, 'a1b', UNKNOWN, 'in(1, "a1b") -> UNKNOWN'],
  ['in', 'a', 'abc', true, 'in("a", "abc") -> true'],
  ['in', 'a', 'x', false, 'in("a", "x") -> false'],
  ['in', 0, [false, '', null], false, 'in(0, [false, "", null]) -> false'],
  ['in', 4608, ['4608'], false, 'in(4608, ["4608"]) -> false'],
  ['in', { a: 1 }, [{ a: 1 }], true, 'in({ a: 1 }, [{ a: 1 }]) -> true'],
  ['in', { a: 1 }, [{ b: 2 }], false, 'in({ a: 1 }, [{ b: 2 }]) -> false'],
  ['contains', 123, 'a', UNKNOWN, 'contains(123, "a") -> UNKNOWN'],
  ['contains', {}, 'a', UNKNOWN, 'contains({}, "a") -> UNKNOWN'],
  ['contains', null, 'a', UNKNOWN, 'contains(null, "a") -> UNKNOWN'],
  ['contains', 'a1b', 1, UNKNOWN, 'contains("a1b", 1) -> UNKNOWN'],
  ['contains', 'true', true, UNKNOWN, 'contains("true", true) -> UNKNOWN'],
  ['contains', 'abc', 'b', true, 'contains("abc", "b") -> true'],
  ['contains', ['a', 'b'], 'a', true, 'contains(["a", "b"], "a") -> true'],
  ['contains', [true], 1, false, 'contains([true], 1) -> false'],
  ['contains', ['4608'], 4608, false, 'contains(["4608"], 4608) -> false'],
];
for (const [op, l, r, want, label] of setCases) {
  check(evaluate(bin(op, l, r), {}), want, label);
}

// 5. Prototype-safe pointerGet and ref scopes.
const nullProto = Object.assign(Object.create(null), { ok: 7 });
const inherited = Object.create({ secret: 'inherited' });
const sparse = [];
sparse[1] = 'b';
// A hole reads as undefined anyway, so only an inherited index shows that the own-property check works.
Object.setPrototypeOf(sparse, Object.assign(Object.create(Array.prototype), { 0: 'inherited' }));
const pointerCases = [
  [{}, '/toString', UNKNOWN, 'object /toString'],
  [{}, '/constructor', UNKNOWN, 'object /constructor'],
  [{}, '/__proto__', UNKNOWN, 'object /__proto__'],
  [{}, '/valueOf', UNKNOWN, 'object /valueOf'],
  [inherited, '/secret', UNKNOWN, 'inherited property'],
  [nullProto, '/ok', 7, 'null-prototype own property'],
  [nullProto, '/missing', UNKNOWN, 'null-prototype missing property'],
  [['a', 'b'], '/0', 'a', 'array /0'],
  [['a', 'b'], '/2', UNKNOWN, 'array out of bounds'],
  [['a', 'b'], '/-1', UNKNOWN, 'array negative index'],
  [['a', 'b'], '/01', UNKNOWN, 'array leading-zero index'],
  [['a', 'b'], '/length', UNKNOWN, 'array /length'],
  [['a', 'b'], '/push', UNKNOWN, 'array /push'],
  [['a', 'b'], '/toString', UNKNOWN, 'array /toString'],
  [sparse, '/0', UNKNOWN, 'sparse array hole'],
  [sparse, '/1', 'b', 'sparse array present element'],
  ['abc', '/0', UNKNOWN, 'string /0'],
  ['abc', '/length', UNKNOWN, 'string /length'],
  [42, '/toFixed', UNKNOWN, 'number /toFixed'],
  [() => {}, '/length', UNKNOWN, 'function /length'],
  [{ 'a/b': { 'c~d': 42 } }, '/a~1b/c~0d', 42, 'RFC 6901 escapes'],
  [{ '~1': 'tilde-one', '/': 'slash' }, '/~01', 'tilde-one', 'RFC 6901 ~01 order'],
  [{ a: 0, b: false, c: '', d: null }, '/a', 0, 'falsy own 0'],
  [{ a: 0, b: false, c: '', d: null }, '/b', false, 'falsy own false'],
  [{ a: 0, b: false, c: '', d: null }, '/c', '', 'falsy own empty string'],
  [{ a: 0, b: false, c: '', d: null }, '/d', UNKNOWN, 'null field -> UNKNOWN'],
  [{ a: 1 }, 'a', UNKNOWN, 'pointer without leading slash'],
  [{ a: 1 }, false, UNKNOWN, 'non-string falsy pointer'],
  [null, '/', UNKNOWN, 'null root pointer'],
];
for (const [doc, ptr, want, label] of pointerCases) {
  check(pointerGet(doc, ptr), want, `pointerGet: ${label}`);
}
check(
  evaluate(
    { op: 'exists', value: { ref: { scope: 'answer', slot: 'toString' } } },
    { answers: {} },
  ),
  false,
  'answer scope rejects prototype keys',
);
check(
  evaluate(
    { op: 'exists', value: { ref: { scope: 'catalog', kind: 'leak', pointer: '/name' } } },
    { catalog: Object.create({ leak: { name: 'inherited' } }) },
  ),
  false,
  'catalog scope rejects inherited keys',
);
check(
  evaluate(
    { op: 'exists', value: { ref: { scope: 'selection', kind: 'leak', pointer: '/name' } } },
    { selection: Object.create({ leak: { name: 'inherited' } }) },
  ),
  false,
  'selection scope rejects inherited keys',
);

// 6. Preserved exists semantics (schema.json relies on false -> not existing) and error guards.
check(evaluate({ op: 'exists', value: lit(false) }, {}), false, 'exists(false) -> false');
check(evaluate({ op: 'exists', value: lit(null) }, {}), false, 'exists(null) -> false');
check(
  evaluate({ op: 'exists', value: { ref: { scope: 'answer', slot: 'none' } } }, {}),
  false,
  'exists(U) -> false',
);
check(evaluate({ op: 'exists', value: lit(0) }, {}), true, 'exists(0) -> true');
check(evaluate({ op: 'exists', value: lit('') }, {}), true, 'exists("") -> true');
assert.throws(
  () =>
    evaluate(
      { op: 'bogus', left: { ref: { scope: 'answer', slot: 'missing' } }, right: lit(1) },
      {},
    ),
  /Unknown op bogus/,
  'unknown op throws even when operands are UNKNOWN',
);
passed += 1;

// 7. Contract engine rules still evaluate cleanly via canonical.js.
const eng = { id: 'llamacpp', formats: ['gguf'], backends: ['cuda', 'metal'] };
check(engineRulesPass(eng, 'gguf', { backends: ['cuda'] }), true, 'canonical engine pass');
check(engineRulesPass(eng, 'safetensors', { backends: ['cuda'] }), false, 'canonical engine fail');
assert.deepEqual(
  engineOutcomes(eng, '', { backends: ['cuda'] }).map((o) => o.outcome),
  ['unknown', 'pass'],
  'canonical missing format is unknown, not fail',
);
passed += 1;

console.log(`expressions: ${passed} evaluator semantics checks passed`);
