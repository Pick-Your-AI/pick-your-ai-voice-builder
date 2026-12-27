// Offline checks for locale lookup, saved custom rate validation, and rate formatting
// in electricity.js.
// Run: node app/electricity.check.mjs
import assert from 'node:assert/strict';
import {
  CURRENCIES,
  DEFAULT_REGION,
  formatRate,
  regionFromLocale,
  regionGroups,
  regionPrice,
  resolvePrice,
} from './electricity.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('regionFromLocale ignores Object.prototype keys and non-string time zones', () => {
  for (const tz of [
    'toString',
    'constructor',
    '__proto__',
    'valueOf',
    'hasOwnProperty',
    '',
    null,
    undefined,
    123,
    {},
    Symbol('tz'),
    { toString: () => 'Europe/London' },
  ]) {
    assert.equal(regionFromLocale(tz), null);
    assert.equal(regionFromLocale(tz, 'en-US'), null);
  }
});

check('regionFromLocale resolves known zones and uses language region only to break ties', () => {
  assert.equal(regionFromLocale('America/New_York'), 'US');
  assert.equal(regionFromLocale('America/Phoenix'), 'US-AZ');
  assert.equal(regionFromLocale('Europe/London'), 'GB');
  assert.equal(regionFromLocale('Europe/Berlin'), 'DE');
  assert.equal(regionFromLocale('Europe/Berlin', 'nb-NO'), 'NO');
  assert.equal(regionFromLocale('Europe/Berlin', 'sv-SE'), 'SE');
  assert.equal(regionFromLocale('Europe/Berlin', 'en-US'), 'DE');
  assert.equal(regionFromLocale('Europe/Berlin', 'not a locale!!!'), 'DE');
  assert.equal(regionFromLocale('Asia/Tokyo', 'ja-JP'), null);
});

check(
  'resolvePrice rejects non-finite, boolean, non-positive, and invalid-currency custom rates',
  () => {
    const invalidSaved = [
      { custom: Infinity, currency: 'USD' },
      { custom: -Infinity, currency: 'USD' },
      { custom: 'Infinity', currency: 'USD' },
      { custom: 'Infinity', currency: 'FAKE' },
      { custom: NaN, currency: 'USD' },
      { custom: 'NaN', currency: 'USD' },
      { custom: 'abc', currency: 'USD' },
      { custom: '', currency: 'USD' },
      { custom: '   ', currency: 'USD' },
      { custom: 0, currency: 'USD' },
      { custom: -0, currency: 'USD' },
      { custom: -0.2, currency: 'USD' },
      { custom: true, currency: 'USD' },
      { custom: false, currency: 'USD' },
      { custom: [0.25], currency: 'USD' },
      { custom: { valueOf: () => 0.25 }, currency: 'USD' },
      { custom: Symbol('rate'), currency: 'USD' },
      { custom: 0.2, currency: 'FAKE' },
      { custom: 0.2, currency: 'XYZ' },
      { custom: 0.2, currency: 'JPY' },
      { custom: 0.2, currency: 'usd' },
      { custom: 0.2, currency: '' },
      { custom: 0.2, currency: null },
      { custom: 0.2, currency: 123 },
    ];

    for (const saved of invalidSaved) {
      const unknown = resolvePrice(saved);
      assert.deepEqual(unknown, { kind: 'unknown', zone: '', perKwh: null, currency: null });

      const auto = resolvePrice(saved, { timeZone: 'America/New_York', language: 'en-US' });
      assert.equal(auto.kind, 'auto');
      assert.equal(auto.id, 'US');
      assert.equal(auto.currency, 'USD');
    }
  },
);

check('resolvePrice accepts finite positive custom rates in supported currencies', () => {
  for (const currency of CURRENCIES) {
    assert.deepEqual(resolvePrice({ custom: 0.25, currency }, { timeZone: 'Europe/Berlin' }), {
      kind: 'custom',
      perKwh: 0.25,
      currency,
      zone: 'Europe/Berlin',
    });
    assert.deepEqual(resolvePrice({ custom: '0.25', currency }), {
      kind: 'custom',
      perKwh: 0.25,
      currency,
      zone: '',
    });
  }
});

check('resolvePrice handles prototype-key zones and picked regions safely', () => {
  for (const tz of ['toString', 'constructor', '__proto__']) {
    assert.deepEqual(resolvePrice(null, { timeZone: tz }), {
      kind: 'unknown',
      zone: tz,
      perKwh: null,
      currency: null,
    });
  }

  assert.deepEqual(resolvePrice({ region: 'toString' }), {
    kind: 'unknown',
    zone: '',
    perKwh: null,
    currency: null,
  });

  const picked = resolvePrice({ region: DEFAULT_REGION }, { timeZone: 'Asia/Tokyo' }, '2026-11-15');
  assert.equal(picked.kind, 'picked');
  assert.equal(picked.id, 'US');
  assert.equal(picked.zone, 'Asia/Tokyo');

  const gbAutumn = regionPrice('GB', '2026-11-15');
  const gbWinter = regionPrice('GB', '2027-02-01');
  assert.ok(gbAutumn && gbWinter);
  assert.notEqual(gbAutumn.perKwh, gbWinter.perKwh);
  assert.ok(regionGroups('2026-11-15').length >= 3);
});

check('formatRate formats valid rates and returns unknown for invalid rates or currencies', () => {
  assert.equal(formatRate(0.1817, 'USD'), '18.2¢/kWh');
  assert.equal(formatRate(0.2632, 'GBP'), '26.3p/kWh');
  assert.equal(formatRate(0.3618, 'EUR'), '€0.362/kWh');
  assert.equal(formatRate('0.25', 'USD'), '25¢/kWh');
  assert.equal(formatRate(0, 'USD'), '0¢/kWh');
  assert.equal(formatRate(-0, 'EUR'), '€0.000/kWh');
  assert.equal(formatRate(0.2, 'CAD'), 'CA$0.200/kWh');

  for (const badRate of [
    null,
    undefined,
    true,
    false,
    NaN,
    Infinity,
    -Infinity,
    'Infinity',
    '-Infinity',
    'NaN',
    'abc',
    '',
    '   ',
    [0.25],
    {},
    Symbol('rate'),
  ]) {
    assert.equal(formatRate(badRate, 'USD'), 'unknown');
    assert.equal(formatRate(badRate, 'GBP'), 'unknown');
    assert.equal(formatRate(badRate, 'EUR'), 'unknown');
  }

  assert.equal(formatRate(1e308, 'USD'), 'unknown');
  assert.equal(formatRate(1e308, 'GBP'), 'unknown');

  for (const badCurrency of [
    'FAKE',
    'XYZ',
    'XXX',
    '',
    null,
    undefined,
    123,
    {},
    '<script>alert(1)</script>',
  ]) {
    assert.equal(formatRate(0.2, badCurrency), 'unknown');
  }
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
