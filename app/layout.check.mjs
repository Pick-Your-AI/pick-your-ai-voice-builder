// The rack scene is fitted to the racks themselves, not only the bench under them: the tops of the
// racks stay inside the region the page leaves free (clear of the peak-load card).
// Run: node app/layout.check.mjs
import assert from 'node:assert/strict';
import { AZIMUTH, buildBench, projectionFor, sceneOf } from './bench/build.js';
import { iso } from './bench/iso-kit.js';
import { makeContext } from './domain.js';

const region = { x: 0, y: 0, w: 1600, h: 320 };
// The back left corner of the room, at the height of a full rack's cap (build.js ROOM, rackTop).
const RACK_CAP = [-200, -92, 63];

for (const concurrency of [4, 16, 64]) {
  const c = makeContext({ route: 'buy_or_colo', org: 'company', model: 'q35b', concurrency });
  assert.equal(sceneOf(c)?.kind, 'rack', `a rack scene at ${concurrency} sessions`);
  const { extra } = buildBench(c, { region, azimuth: AZIMUTH });
  const [, y] = iso(RACK_CAP, projectionFor(region, extra, AZIMUTH));
  assert.ok(y >= region.y, `racks reach ${y.toFixed(1)}, above the free region at ${concurrency}`);
}
console.log('ok   rack tops stay inside the free region');
