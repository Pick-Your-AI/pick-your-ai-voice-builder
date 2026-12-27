// Speedometer accessibility text (gauge.js): the electricity cost in aria-valuetext / aria-label
// uses the formatted rate string from units.js usd(), never the usd function itself, and omits
// electricity text when electricityUsdPerHour is null or undefined.
//   node app/gauge.check.mjs
import assert from 'node:assert/strict';
import { usd } from './units.js';

class StubEl {
  constructor(tag) {
    this.tag = tag;
    this.attrs = {};
    this.dataset = {};
    this.children = [];
    this._text = '';
    this._html = '';
    this.viewBox = { baseVal: { height: 0 } };
    const props = new Map();
    this.style = {
      setProperty: (k, v) => props.set(k, String(v)),
      getPropertyValue: (k) => props.get(k) ?? '',
      removeProperty: (k) => props.delete(k),
    };
    this.classList = { toggle() {}, add() {}, remove() {} };
  }

  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }

  getAttribute(k) {
    return this.attrs[k] ?? null;
  }

  removeAttribute(k) {
    delete this.attrs[k];
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  appendChild(node) {
    this.children.push(node);
    return node;
  }

  after() {}

  replaceChildren() {}

  set textContent(v) {
    this._text = String(v);
  }

  get textContent() {
    return this._text;
  }

  set innerHTML(v) {
    this._html = String(v);
    this.children = [...this._html.matchAll(/class="([^"]+)"/g)].map((m) =>
      Object.assign(new StubEl('div'), { attrs: { class: m[1] } }),
    );
  }

  get innerHTML() {
    return this._html;
  }

  querySelector(selector) {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    if (cls && (this.attrs.class || '').split(/\s+/).includes(cls)) return this;
    for (const child of this.children) {
      const found = child.querySelector?.(selector);
      if (found) return found;
    }
    return null;
  }

  querySelectorAll() {
    return [];
  }

  set className(v) {
    this.attrs.class = v;
  }

  get className() {
    return this.attrs.class || '';
  }
}

// Browser-free stubs: gauge.js reads matchMedia at module load and creates DOM/SVG nodes.
globalThis.matchMedia = () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
});
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.requestAnimationFrame = (fn) => fn();
globalThis.document = {
  createElement: (tag) => new StubEl(tag),
  createElementNS: (_ns, tag) => new StubEl(tag),
  createTextNode: (text) => ({ _text: text }),
};

const { createSpeedometer } = await import('./gauge.js');

const failures = [];
let checked = 0;
const check = (name, fn) => {
  try {
    fn();
    checked++;
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};

const baseOk = {
  fits: true,
  perStreamTps: 42,
  aggregateTps: 42,
  concurrency: 1,
  memory: { weightsGb: 10, kvGb: 2, usedGb: 12, capacityGb: 24 },
  powerW: 300,
  electricityBasis: 'home rate',
};

const assertNoFunctionLeak = (text, label) => {
  assert.doesNotMatch(text, /=>/, `${label} leaked arrow function source: ${text}`);
  assert.doesNotMatch(text, /money\(/, `${label} leaked money() helper source: ${text}`);
};

check('initial null render omits electricity text and leaks no function source', () => {
  const g = createSpeedometer(new StubEl('div'));
  assert.equal(g.el.getAttribute('role'), 'img');
  const ariaLabel = g.el.getAttribute('aria-label') ?? '';
  assertNoFunctionLeak(ariaLabel, 'aria-label');
  assert.doesNotMatch(ariaLabel, /electricity per hour/);
});

check('positive electricityUsdPerHour formats rate in aria-valuetext', () => {
  const g = createSpeedometer(new StubEl('div'));
  g.update({ ...baseOk, electricityUsdPerHour: 0.09 });
  assert.equal(g.el.getAttribute('role'), 'meter');
  const valuetext = g.el.getAttribute('aria-valuetext') ?? '';
  const ariaLabel = g.el.getAttribute('aria-label') ?? '';
  assert.equal(usd(0.09), '$0.09');
  assert.ok(
    valuetext.includes(`${usd(0.09)} electricity per hour`),
    `expected "$0.09 electricity per hour" in: ${valuetext}`,
  );
  assertNoFunctionLeak(valuetext, 'aria-valuetext');
  assertNoFunctionLeak(ariaLabel, 'aria-label');
});

check('null and undefined electricityUsdPerHour omit electricity text in ok state', () => {
  const g = createSpeedometer(new StubEl('div'));
  for (const rate of [null, undefined]) {
    g.update({ ...baseOk, powerW: null, electricityUsdPerHour: rate });
    assert.equal(g.el.getAttribute('role'), 'meter');
    const valuetext = g.el.getAttribute('aria-valuetext') ?? '';
    const ariaLabel = g.el.getAttribute('aria-label') ?? '';
    assertNoFunctionLeak(valuetext, `aria-valuetext (${String(rate)})`);
    assertNoFunctionLeak(ariaLabel, `aria-label (${String(rate)})`);
    assert.doesNotMatch(valuetext, /electricity per hour/);
    assert.doesNotMatch(ariaLabel, /electricity per hour/);
  }
});

check('null and undefined electricityUsdPerHour omit electricity text in unknown state', () => {
  const g = createSpeedometer(new StubEl('div'));
  for (const rate of [null, undefined]) {
    g.update({
      fits: true,
      perStreamTps: null,
      reason: 'no throughput figure',
      electricityUsdPerHour: rate,
    });
    assert.equal(g.el.getAttribute('role'), 'img');
    assert.equal(g.el.getAttribute('aria-valuetext'), null);
    const ariaLabel = g.el.getAttribute('aria-label') ?? '';
    assertNoFunctionLeak(ariaLabel, `aria-label (${String(rate)})`);
    assert.doesNotMatch(ariaLabel, /electricity per hour/);
  }
});

check('does-not-fit state without electricity rate omits electricity text', () => {
  const g = createSpeedometer(new StubEl('div'));
  g.update({
    fits: false,
    reason: 'needs more memory',
    electricityUsdPerHour: null,
  });
  assert.equal(g.el.getAttribute('role'), 'img');
  const ariaLabel = g.el.getAttribute('aria-label') ?? '';
  assertNoFunctionLeak(ariaLabel, 'aria-label');
  assert.doesNotMatch(ariaLabel, /electricity per hour/);
});

check(
  'zero electricityUsdPerHour matches usd(0) formatting without leaking function source',
  () => {
    const g = createSpeedometer(new StubEl('div'));
    g.update({ ...baseOk, powerW: 0, electricityUsdPerHour: 0 });
    assert.equal(g.el.getAttribute('role'), 'meter');
    const valuetext = g.el.getAttribute('aria-valuetext') ?? '';
    assert.equal(usd(0), '$0');
    assert.ok(
      valuetext.includes(`${usd(0)} electricity per hour`),
      `expected "${usd(0)} electricity per hour" in: ${valuetext}`,
    );
    assertNoFunctionLeak(valuetext, 'aria-valuetext');
  },
);

if (failures.length) {
  console.error(`gauge: ${failures.length} failed\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log(`gauge: ${checked} checks passed`);
