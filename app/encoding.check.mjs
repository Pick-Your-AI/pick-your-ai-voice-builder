// Accept-Encoding negotiation (encoding.mjs): q-values decide, q=0 refuses, brotli wins a tie.
//   node app/encoding.check.mjs
import assert from 'node:assert/strict';
import { encodingFor } from './encoding.mjs';

const cases = [
  ['br;q=0, gzip', 'gzip'],
  ['br;q=0.1, gzip;q=1', 'gzip'],
  ['gzip, br', 'br'],
  ['gzip;q=0.5, br;q=0.5', 'br'],
  ['*', 'br'],
  ['*;q=0.5, gzip', 'gzip'],
  ['br;q=0, gzip;q=0', null],
  ['identity', null],
  ['', null],
  [undefined, null],
];
for (const [header, want] of cases)
  assert.equal(encodingFor(header), want, `Accept-Encoding: ${JSON.stringify(header)}`);
console.log(`encoding: ${cases.length} Accept-Encoding headers negotiated as expected`);
