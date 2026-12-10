// One API count everywhere (r9 D-7). On the API route, at the API step, in both modes: the cloud
// counts the vendor-priced API models the list offers (cloud-census.js, api.json), and names them
// so; the list's "Which of all N" counts every option it holds and says how many are vendor-priced
// and how many community-priced (models.dev); the shortlist's More line names the
// community-priced ones apart. The parts add up: the cloud's count + the community-priced ones =
// the list's whole.
// Run: node app/apicount.check.mjs
import assert from 'node:assert/strict';
import { CLOUD_KINDS, cloudCaption } from './cloud-census.js';
import { applyTurn, context, initialState, parseAction, viewModel } from './engine.js';
import { withMode } from './mode.js';
import { ROUTES } from '../scripts/ui-lib.mjs';

const API = CLOUD_KINDS.findIndex((k) => k.key === 'api');
const isCommunity = (x) => x.origin === 'models.dev';
const int = (n) => n.toLocaleString('en-US');

assert.match(CLOUD_KINDS[API].many, /vendor-priced/, 'the cloud names its API count vendor-priced');

let checked = 0;
for (const mode of ['simple', 'advanced']) {
  let s = withMode(initialState(), mode);
  const act = (a) => {
    s = applyTurn(s, parseAction(s, a)).state;
  };
  for (const step of ROUTES.api.slice(0, -1)) act(step);
  // Advanced asks more on the way (requests a day): each one's first option.
  for (let n = 0; n < 6 && viewModel(s).displayed[0] !== 'apiModel'; n++) {
    const id = viewModel(s).displayed[0];
    const first = viewModel(s)
      .sections.flatMap((x) => x.items ?? [])
      .map((i) => i.action)
      .find((a) => typeof a === 'string' && a.startsWith(`set:${id}:`));
    act(first ?? 'close');
  }
  assert.equal(viewModel(s).displayed[0], 'apiModel', `${mode}: the walk is at the API step`);
  const c = context(s);
  const offered = [...(c.shortlist ?? []), ...(c.notConfirmed ?? []), ...(c.more ?? [])];
  const community = offered.filter(isCommunity).length;
  const vendor = offered.length - community;
  assert.ok(community > 0 && vendor > 0, `${mode}: both kinds of price are offered`);

  // The cloud's count at this step is the vendor-priced options the list offers.
  const caption = cloudCaption(s.values);
  const lit = caption.kinds[API];
  assert.ok(lit.lit, `${mode}: the cloud lights API models on the API route`);
  assert.equal(
    lit.n,
    vendor,
    `${mode}: the cloud counts ${lit.n} APIs, the list ${vendor} vendor-priced`,
  );
  assert.match(lit.name, /vendor-priced/, `${mode}: the cloud's API words: ${lit.name}`);

  // The More line names the community-priced ones apart.
  const moreCommunity = (c.more ?? []).filter(isCommunity).length;
  if (moreCommunity)
    assert.match(
      c.shortlistInfo?.moreLine ?? '',
      new RegExp(`\\b${int(moreCommunity)} more\\b.*community`, 'i'),
      `${mode}: More line: ${c.shortlistInfo?.moreLine}`,
    );

  // "Which of all N" counts the whole list and says the split.
  const narrowed = applyTurn(s, parseAction(s, 'narrow:apiModel')).state;
  const ask = viewModel(narrowed)
    .sections.filter((x) => x.type === 'text')
    .map((x) => x.text)
    .find((t) => /^Which of all/.test(t ?? ''));
  if (ask) {
    const n = Number(/^Which of all ([\d,]+)/.exec(ask)[1].replace(/,/g, ''));
    const split = /\(([\d,]+) with vendor prices, ([\d,]+) community-priced\)/.exec(ask);
    assert.ok(split, `${mode}: the question says the split: ${ask}`);
    const [v, m] = [split[1], split[2]].map((t) => Number(t.replace(/,/g, '')));
    assert.equal(v + m, n, `${mode}: ${ask}`);
    assert.equal(m, community, `${mode}: ${m} community-priced said, ${community} offered`);
    assert.equal(v, lit.n, `${mode}: ${v} vendor-priced said, the cloud shows ${lit.n}`);
    checked += 1;
  }
}
assert.ok(checked > 0, 'the "Which of all" question was reached');
console.log('apicount: the cloud, the list question and the More line give one API count.');
