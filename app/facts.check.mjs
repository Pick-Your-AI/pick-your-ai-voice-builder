// Claim checks: every "lowest-priced", "fastest", "lightest", "largest", fit and source claim the
// builder makes is computed and true, over the whole catalog.
// Run: node app/facts.check.mjs
import assert from 'node:assert/strict';

// Browser-free stub: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { SLOT, makeContext } = await import('./domain.js');
const { FIT_WORDS } = await import('./estimator.js');
const { regionPrice } = await import('./electricity.js');
const { qualityFor } = await import('./quality.js');
const catalog = (await import('./catalog.json', { with: { type: 'json' } })).default;
const phrasebook = (await import('./phrasebook.json', { with: { type: 'json' } })).default;
const measured = (await import('./measured.json', { with: { type: 'json' } })).default;
const { measuredForPlacement, sourceNameOf } = await import('./measured.js');

const A = catalog.assumptions;
const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const runsWell = (h) => h.modelFits && (h.modelTps ?? 0) >= A.minUsableTps;
// A list price is compared only within the window before the newest price (catalog assumption),
// worked out here from the dates themselves, not from the builder's flag.
const newestPrice = catalog.hardware
  .filter((h) => h.price?.usd != null)
  .map((h) => h.price.date)
  .sort()
  .at(-1);
const monthsOld = (d) =>
  (Number(newestPrice.slice(0, 4)) - Number(d.slice(0, 4))) * 12 +
  (Number(newestPrice.slice(5, 7)) - Number(d.slice(5, 7)));
const current = (h) => h.priceUsd != null && monthsOld(h.price.date) <= A.priceCurrentMonths;

check('every machine suggestion is the lowest current price that meets the target, as said', () => {
  let claims = 0;
  let serverClaims = 0;
  // A discontinued card's launch price is outside the window, so the check has something to skip.
  assert.ok(
    catalog.hardware.some(
      (h) => h.price?.usd != null && monthsOld(h.price.date) > A.priceCurrentMonths,
    ),
  );
  for (const m of catalog.models)
    for (const vals of [
      { route: 'own_device', model: m.id, ctx: 32768 },
      { org: 'company', route: 'own_server', model: m.id, ctx: 32768 },
      { org: 'company', route: 'own_server', model: m.id, ctx: 32768, concurrency: 16 },
    ]) {
      const rows = SLOT('hw')
        .options(makeContext(vals))
        .map((o) => ({ ...o.item, because: o.because ?? o.item.because ?? '' }));
      const pick = rows.find((h) => h.suggestedForModel);
      if (!pick) continue;
      claims++;
      const server = vals.route === 'own_server';
      const good = rows.filter(runsWell);
      // A server's role: any machine that stays put (no laptop, no phone).
      const stays = server ? good.filter((h) => h.drawing !== 'laptop') : good;
      const where = `${m.id} on ${vals.route} × ${vals.concurrency ?? 1}: ${pick.id} (${pick.suggestedWhy})`;
      // "No … has a public price" is said only when that is true of every machine it covers.
      if (/has a (current|public) (list )?price/.test(pick.because))
        assert.equal((server ? stays : good).filter(current).length, 0, where);
      // Every reason quotes the pick's own speed: a suggestion without an estimate makes none.
      assert.ok(pick.modelTps != null, `${where}: suggested without a speed`);
      assert.ok(pick.because.includes(`about ${Math.round(pick.modelTps)} tokens`), where);
      switch (pick.suggestedWhy) {
        case 'value':
        case 'server_value':
        case 'not_server': {
          assert.equal(server, pick.suggestedWhy !== 'value', where);
          const pool =
            pick.suggestedWhy === 'not_server' ? (assert.equal(stays.length, 0), good) : stays;
          assert.ok(runsWell(pick) && current(pick), where);
          for (const h of pool.filter(current))
            assert.ok(h.priceUsd >= pick.priceUsd, `${where}: ${h.id} is cheaper`);
          // The price is said, with its basis and date, and called the lowest listed here; a
          // maker's launch price says that street prices are not tracked (DE-4).
          assert.ok(
            pick.because.includes(`$${Math.round(pick.priceUsd).toLocaleString('en')}`) &&
              pick.because.includes(pick.price.basis) &&
              /lowest price listed here/.test(pick.because) &&
              (pick.price.kind !== 'maker' ||
                pick.because.includes('current street prices vary, not tracked')),
            where,
          );
          if (pick.suggestedWhy === 'not_server') assert.match(pick.because, /only laptops/);
          if (server) {
            serverClaims++;
            assert.match(
              pick.because,
              new RegExp(`for ${vals.concurrency ?? 1} sessions? at once`),
            );
          }
          break;
        }
        case 'servers_unpriced':
          assert.ok(server && stays.length && stays.filter(current).length === 0, where);
          for (const h of stays) assert.ok(h.modelTps <= pick.modelTps, `${where}: ${h.id}`);
          assert.doesNotMatch(pick.because, /lowest/);
          break;
        case 'fastest':
          assert.ok(good.length && good.filter(current).length === 0, where);
          for (const h of rows.filter((x) => x.modelFits))
            assert.ok((h.modelTps ?? 0) <= pick.modelTps, `${where}: ${h.id} is faster`);
          break;
        case 'slow':
          // Nothing reaches a usable speed: said so, and the pick is the fastest there is.
          assert.equal(good.length, 0, where);
          assert.match(pick.because, /no machine here runs this model at a usable speed/);
          for (const h of rows.filter((x) => x.modelFits))
            assert.ok((h.modelTps ?? 0) <= pick.modelTps, `${where}: ${h.id} is faster`);
          break;
        default:
          assert.fail(`${where}: no claim`);
      }
    }
  assert.ok(claims > 40, `only ${claims} suggestions were checked`);
  assert.ok(serverClaims > 20, `only ${serverClaims} priced server suggestions were checked`);
});

check('a price outside the comparison window is shown dated, never as the lowest', () => {
  const rows = SLOT('hw')
    .options(makeContext({ route: 'own_device', model: catalog.models[0].id, ctx: 32768 }))
    .map((o) => o.item);
  const old = rows.filter((h) => h.priceUsd != null && !current(h));
  assert.ok(old.length, 'no dated price to check');
  for (const h of old) assert.equal(h.priceCurrent, false, h.id);
  for (const h of rows.filter(current)) assert.equal(h.priceCurrent, true, h.id);
  assert.match(phrasebook['price.dated.false'], /dated, not compared/);
});

check('every suggested-build tag is true of the builds shown, on every machine', () => {
  let tags = 0;
  for (const hw of catalog.hardware)
    for (const ram of hw.ramConfigurable ? catalog.ram.map((r) => r.gb) : [undefined]) {
      const shown = SLOT('bundle')
        .options(makeContext({ route: 'own_device', org: 'me', hw: hw.id, ram, purpose: 'chat' }))
        .map((o) => o.item);
      const byEci = shown.every((b) => qualityFor(b.model).eci != null);
      const val = {
        speed: (b) => b.tps ?? 0,
        headroom: (b) => -b.totalGb,
        quality: (b) => qualityFor(b.model).eci?.value,
      };
      const place = (b, f) => 1 + shown.filter((x) => f(x) > f(b)).length;
      for (const b of shown) {
        const where = `${hw.id}${ram ? `/${ram} GB` : ''}: ${b.model} ${b.tagKey}`;
        assert.ok(b.tagKey, `${where}: a build without a true tag`);
        tags++;
        const [goal, next] = b.tagKey.split('_');
        if (goal === 'largest') {
          const params = (x) => catalog.models.find((m) => m.id === x.model);
          const q = (x) =>
            !('experts' in params(x)) && params(x).activeParamsB != null
              ? params(x).activeParamsB
              : params(x).paramsB;
          assert.ok(!byEci, `${where}: says largest where scores exist`);
          for (const x of shown) assert.ok(q(x) <= q(b), `${where}: ${x.model} is larger`);
        } else {
          if (goal === 'quality') assert.ok(byEci, `${where}: best quality without scores`);
          assert.equal(place(b, val[goal]), next ? 2 : 1, where);
        }
      }
    }
  assert.ok(tags > 50, `only ${tags} tags were checked`);
});

check('one fit vocabulary: phrasebook fit statuses use the shared words, icon and tone', () => {
  for (const fit of [
    'gpu',
    'unified',
    'offload',
    'none',
    'depends_ram',
    'beside_none',
    'unknown',
  ]) {
    const w = FIT_WORDS[fit];
    assert.ok(
      phrasebook[`status.fit.${fit}`].startsWith(`${w.icon} ${w.text}`),
      `status.fit.${fit}: ${phrasebook[`status.fit.${fit}`]}`,
    );
    assert.equal(phrasebook[`tone.fit.${fit}`], w.tone, fit);
  }
  // An estimated fit is never a bare "✓ Fits": it says likely and est.
  for (const fit of ['gpu', 'unified', 'offload'])
    assert.match(FIT_WORDS[fit].text, /^Likely .*\(est\.\)$/);
  for (const key of ['status.likely', 'members.fit.yes'])
    assert.match(phrasebook[key], /likely fits \(est\.\)/i, key);
  // The result summary and the data sheet word the verdict as the dial does (verdict.js).
  assert.match(phrasebook['status.likely_long'], /^\{fitVerdict\.icon\} \{fitVerdict\.text\}/);
  assert.match(phrasebook['sheet.fit_verdict'], /^\{icon\} \{text\}$/);
});

check('every engine says how you chat with it, from its own docs', () => {
  for (const e of catalog.engines) {
    assert.ok(['web', 'desktop', 'app', 'none'].includes(e.chat?.kind), e.id);
    assert.ok(e.chat.how, e.id);
    if (e.chat.kind !== 'app') assert.match(e.chat.source ?? '', /^https:\/\//, e.id);
    if (e.chat.kind === 'desktop') assert.ok(e.chat.platforms?.length, e.id);
    // A server command never "includes a web chat" unless the engine serves one.
    if (e.chat.kind !== 'web')
      for (const [at] of e.chat.how.matchAll(/(?:\w+ ){0,1}web chat/g))
        assert.match(at, /^no web chat/, `${e.id}: "${e.chat.how}"`);
  }
});

check('a measured speed names the site its link opens', () => {
  for (const r of measured.rows) {
    const name = sourceNameOf(r, measured.sources[r.src]);
    const link = new URL(r.u).host.replace(/^www\./, '');
    const home = measured.sources[r.src]?.home;
    const homeHost = home ? new URL(home).host.replace(/^www\./, '') : null;
    assert.ok(link === homeHost || name.startsWith(link), `${r.src} → ${r.u}: "${name}"`);
  }
  assert.equal(typeof measuredForPlacement, 'function');
});

check(
  'one electricity price: the build uses the price the comparison strip shows for the US',
  () => {
    assert.ok(Math.abs(A.electricityUsdPerKwh - regionPrice('US').perKwh) < 1e-9);
  },
);

let failed = 0;
for (const [name, fn] of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
