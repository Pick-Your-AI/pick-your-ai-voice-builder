// A server scene is fitted to its facility, not only the bench: the top of the colocation cage
// around the machines and the mains feed stay inside the region the page leaves free (clear of
// the peak-load card), however many nodes the load needs.
// Run: node app/layout.check.mjs
import assert from 'node:assert/strict';
import { AZIMUTH, buildBench, projectionFor, sceneOf } from './bench/build.js';
import { iso } from './bench/iso-kit.js';
import { makeContext } from './domain.js';

const region = { x: 0, y: 0, w: 1600, h: 320 };
// The back left corner of the cage at its top, and the mains feed's top (build.js cageOf, FEED).
const CAGE_TOP = [-207, -95, 58];
const FEED_TOP = [46, -99, 18];

for (const concurrency of [4, 16, 64]) {
  const c = makeContext({
    route: 'buy_or_colo',
    org: 'company',
    model: 'q35b',
    concurrency,
    system: 'nvidia-dgx-spark',
  });
  const s = sceneOf(c);
  assert.equal(s?.kind, 'rack', `a server scene at ${concurrency} sessions`);
  assert.equal(s.colo, true, `servers to buy stand in colocation at ${concurrency} sessions`);
  const { extra } = buildBench(c, { region, azimuth: AZIMUTH });
  const P = projectionFor(region, extra, AZIMUTH);
  for (const [name, pt] of [
    ['the cage', CAGE_TOP],
    ['the feed', FEED_TOP],
  ]) {
    const [, y] = iso(pt, P);
    assert.ok(y >= region.y, `${name} reaches ${y.toFixed(1)}, above the region at ${concurrency}`);
  }
}
console.log('ok   the cage and the feed stay inside the free region');
