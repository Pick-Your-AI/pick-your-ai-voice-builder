// Guards for sourced pairings and wording (r7 D-1 to D-6, D-8): every engine × version pair the
// builder can suggest has a documented runtime cell, a published "unlimited" or daily cap that
// covers the use is never "fit unknown", "original" only for the maker's own release, no desk-side
// box in a rack shortlist, no dated price ahead of a current one in a per-dollar ranking, every
// API vendor's data use is a sourced answer, and "official site of X" only on X's own domain.
//   node app/sourced.check.mjs
import assert from 'node:assert/strict';

globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const catalog = (await import('./catalog.json', { with: { type: 'json' } })).default;
const phrasebook = (await import('./phrasebook.json', { with: { type: 'json' } })).default;
const plansFile = (await import('./offers/plans.json', { with: { type: 'json' } })).default;
const apiFile = (await import('./offers/api.json', { with: { type: 'json' } })).default;
const complianceFile = (await import('./offers/compliance.json', { with: { type: 'json' } }))
  .default;
const { enginesFor } = await import('./estimator.js');
const { supportOf } = await import('./lab.js');
const { releaseOf, deriveContext, COLLECTIONS } = await import('./providers.js');
const { onpremFor, dataUseFor } = await import('./offers.js');
const { hostOf, hostIsVendors, startLinkName } = await import('./candidate-view.js');

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

check('D-1: every engine × version pair that runs has a documented runtime cell', () => {
  for (const e of catalog.engines) {
    assert.ok(e.runtimes?.length, `${e.id}: no runtimes table`);
    for (const r of e.runtimes) {
      assert.match(r.source ?? '', /^https:\/\//, `${e.id} ${r.formats}: no doc URL`);
      assert.match(r.checked ?? '', DATE, `${e.id} ${r.formats}: no checked date`);
      assert.ok(r.versions === 'all' || r.versions?.length, `${e.id} ${r.formats}: no versions`);
    }
  }
  let pairs = 0;
  for (const hw of catalog.hardware)
    for (const m of catalog.models)
      for (const a of m.artifacts)
        for (const e of enginesFor(hw, a, null)) {
          pairs++;
          assert.ok(supportOf(e, a), `${e.id} runs ${m.id} ${a.q} (${a.format}) undocumented`);
        }
  assert.ok(pairs > 100, `only ${pairs} pairs`);
});

check('D-2: a published unlimited or daily cap that covers the use is never "fit unknown"', () => {
  const UNLIMITED_CHATS = /\bunlimited\b[^;]*\b(text )?(chats|messages)\b/i;
  for (const p of plansFile.plans) {
    const caps = p.limits?.find((l) => /^numeric caps$/i.test(l.label));
    const said = [...(p.limits ?? []), ...(p.entitlements ?? [])]
      .filter((x) => x.key !== 'models' || !/\*/.test(String(x.value)))
      .some((x) => UNLIMITED_CHATS.test(String(x.value ?? '')));
    if (said)
      assert.match(String(caps?.value ?? ''), /^unlimited\b/i, `${p.id}: unlimited not in caps`);
  }
});

check('D-3: "original" only for the maker\'s own release; every publisher is named', () => {
  for (const m of catalog.models)
    for (const a of m.artifacts) {
      const r = releaseOf(m, a);
      if (r.formatWord === 'safetensors_maker')
        assert.equal(r.publisher, (m.repo ?? '').split('/')[0], `${m.id} ${a.q}`);
      if (r.formatWord === 'safetensors_by')
        assert.ok(`publisher.${r.publisher}` in phrasebook, `no publisher phrase ${r.publisher}`);
    }
  assert.ok(!/original/i.test(phrasebook['format.spoken.safetensors']));
});

check('D-4: a rack shortlist holds only rack-mounted systems', () => {
  for (const s of onpremFor({ gpusNeeded: 1, memoryGb: 1, rackMountOnly: true }))
    if (!s.rackMount) assert.equal(s.fit, 'excluded', s.id);
  assert.ok(
    onpremFor().some((s) => !s.rackMount),
    'no desk-side system to test with',
  );
});

check('D-5: a dated price never ranks ahead of a current one by speed per dollar', () => {
  const DRAWING = new Map(catalog.hardware.map((h) => [h.id, h.drawing]));
  let dated = 0;
  for (const [model, route, concurrency] of [
    ['q36', 'own_server', 8],
    ['q36', null, 1],
    ['gptoss120', null, 4],
    ['gptoss120', 'own_server', 16],
  ]) {
    const list = COLLECTIONS.solutions(
      deriveContext({ model, concurrency, ctx: 32768, ...(route ? { route } : {}) }),
    );
    // A laptop or a phone is listed after the per-dollar ranking on a server route (D4).
    const ranked = (x) =>
      x.priceCurrent === true && !['laptop', 'phone'].includes(DRAWING.get(x.hwId));
    list.forEach((x, i) => {
      if (x.priceCurrent !== false) return;
      dated++;
      const later = list.slice(i + 1).find(ranked);
      assert.ok(!later, `${model} ${route}: dated ${x.hwId} ahead of ${later?.hwId}`);
    });
  }
  assert.ok(dated > 0, 'no dated price to test with');
});

check('D-6: every API vendor states its data use with a sourced, dated answer', () => {
  for (const vendor of new Set(apiFile.models.map((m) => m.id.split(':')[0]))) {
    const d = dataUseFor(vendor);
    assert.ok(d, `${vendor}: data use unknown`);
    assert.match(d.source, /^https:\/\//, vendor);
    assert.match(d.checked, DATE, vendor);
    assert.equal(d.status, 'sourced', vendor);
  }
  // The plan's words and the requirement outcome never disagree: off is a 'yes', on is a 'no'.
  for (const r of complianceFile.providers) {
    const outcome = r.meets.no_training.outcome;
    if (outcome === 'yes') assert.equal(r.training.value, 'off', r.id);
    if (outcome === 'no') assert.equal(r.training.value, 'on', r.id);
    if (r.training.value === 'off') assert.equal(outcome, 'yes', r.id);
  }
});

check('D-8: "official site of X" links only go to X\'s own domain', () => {
  let router = 0;
  let official = 0;
  for (const model of ['q36', 'gptoss120', 'glm53f']) {
    const c = deriveContext({ model, concurrency: 1, ctx: 32768, requestsPerDay: 1000 });
    for (const k of ['plans', 'apiModels', 'endpoints', 'rentals', 'systems'])
      for (const x of COLLECTIONS[k](c) ?? []) {
        if (!x?.start?.url) continue;
        const name = startLinkName(x);
        const host = hostOf(x.start.url);
        const m = /^the official site of (.+?)(, for |$)/.exec(name);
        if (m) {
          official++;
          assert.equal(m[1], x.vendor ?? x.title, name);
          assert.ok(hostIsVendors(host, m[1]), `${host} is not ${m[1]}'s: ${name}`);
        }
        // A provider reached through the Hugging Face router opens HF's page, never "official".
        if (/(^|\.)huggingface\.co$/.test(host) && !/hugging ?face/i.test(x.vendor ?? '')) {
          router++;
          assert.match(name, /^the Hugging Face router page for /, name);
        }
      }
  }
  assert.ok(router > 0 && official > 0, `router ${router}, official ${official}`);
  // The review's case, and a marketplace listing.
  assert.ok(!hostIsVendors('huggingface.co', 'CoreWeave'));
  assert.ok(!hostIsVendors('platform.shadeform.ai', 'Crusoe'));
  assert.ok(hostIsVendors('docs.coreweave.com', 'CoreWeave'));
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
