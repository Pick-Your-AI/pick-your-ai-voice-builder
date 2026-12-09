// Catalog-wide invariants behind what the builder tells a visitor: a URL that matches its command,
// a suggestion that is never refused, one speed per build on every screen, exact arithmetic on
// screen, per-leg requirements, scoped rates, honest costs, whole sentences and dates from data.
// Every check runs over the whole catalog (or every route), offline.
//   node app/claims.check.mjs
import assert from 'node:assert/strict';

// Browser-free stub: gauge.js reads matchMedia at load.
globalThis.matchMedia ??= () => ({ matches: true, addEventListener() {}, addListener() {} });
const { applyTurn, initialState, context, parseAction, frontier, optionsOf, narrate } =
  await import('./engine.js');
const { SLOT } = await import('./domain.js');
const { measure } = await import('./compare.js');
const CAPACITY = await import('./capacity.js');
const { capacityOf } = CAPACITY;
const ESTIMATOR = await import('./estimator.js');
const { launchCommands, physicsHtml } = await import('./lab.js');
const catalog = (await import('./catalog.json', { with: { type: 'json' } })).default;
const schema = (await import('./schema.json', { with: { type: 'json' } })).default;
const phrasebook = (await import('./phrasebook.json', { with: { type: 'json' } })).default;
const OFFERS = await import('./offers.js');
const { impliedRequirements } = OFFERS;
const { facilityText, costText } = await import('./candidate-view.js');
const { qualityFor, QUALITY_TASKS } = await import('./quality.js');
const { COLLECTIONS, legShareOf, catalogChecked } = await import('./providers.js');
const { readFileSync } = await import('node:fs');
const qualityFile = (await import('./quality.json', { with: { type: 'json' } })).default;
const facilityFile = (await import('./offers/facility.json', { with: { type: 'json' } })).default;

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const computers = catalog.hardware.filter((h) => h.drawing !== 'phone');

/** A turn as simple mode commits it: the answer plus the steps it decides (app.js withDefaults). */
const DEFAULTED = new Map([
  ['recipe', false],
  ['engine', false],
  ['ctx', true],
  ['usage', true],
]);
function simpleTurn(s, action) {
  const all = parseAction(s, action);
  let at = applyTurn(s, all);
  for (let i = 0; i < DEFAULTED.size; i++) {
    const c = context(at.state);
    const open = frontier(c)[0];
    if (!open || !DEFAULTED.has(open.id)) break;
    const offered = optionsOf(open, c).filter((o) => !o.disabled);
    const pick = offered.find((o) => o.recommended) ?? (DEFAULTED.get(open.id) ? offered[0] : null);
    if (!pick) break;
    all.push(...parseAction(at.state, `set:${open.id}:${pick.value}`));
    at = applyTurn(s, all);
  }
  return at;
}
const play = (actions) => {
  let s = initialState();
  const events = [];
  for (const a of actions) {
    const turn = simpleTurn(s, a);
    s = turn.state;
    events.push(...turn.events);
  }
  return { s, events };
};

check('the chat URL is built from the same port as the command', () => {
  let commands = 0;
  for (const e of catalog.engines) {
    const urls = [...(e.chat?.how ?? '').matchAll(/https?:\/\/localhost:(\d+)/g)].map((m) => +m[1]);
    if (!urls.length) continue;
    assert.ok(e.port?.default, `${e.id}: a chat URL without the engine's port`);
    for (const port of urls) assert.equal(port, e.port.default, `${e.id}: ${e.chat.how}`);
  }
  // Every launch command for an engine with a chat URL listens on that port (one copy), or
  // starts at it (a copy per GPU).
  for (const [modelId, recipe, hwId, values] of [
    ['gptoss20', 'MXFP4 (gguf)', 'desktop5090', { ctx: 32768, concurrency: 1 }],
    ['q4_35', 'UD-Q2_K_XL', 'desktop4090', { ctx: 32768, concurrency: 1, ram: 32 }],
    ['q27', 'Q8_0', 'desktop5090', { ctx: 32768, concurrency: 8, count: 2, split: 'data' }],
  ]) {
    const r = capacityOf({
      modelId,
      recipe,
      hwId,
      engineId: 'llamacpp',
      ram: values.ram ?? 64,
      count: values.count ?? 1,
      split: values.split,
      contextTokens: values.ctx,
      concurrency: values.concurrency,
    });
    for (const cmd of launchCommands(r, values)) {
      const e = catalog.engines.find((x) => x.id === cmd.id);
      if (!e.port) continue;
      commands++;
      const ports = [...cmd.code.matchAll(/--port \$?\(*(\d+)/g)].map((m) => +m[1]);
      assert.deepEqual([...new Set(ports)], [e.port.default], `${modelId}/${cmd.id}: ${cmd.code}`);
    }
  }
  assert.ok(commands >= 3, `only ${commands} commands were checked`);
});

check(
  'every Run it command names the planned file: its repo and, where the repo holds several, its version',
  () => {
    const { enginesFor, formatOf } = ESTIMATOR;
    const { artifactKey } = CAPACITY;
    const seen = new Set();
    const covered = new Set();
    let commands = 0;
    for (const model of catalog.models)
      for (const a of model.artifacts) {
        const repo = a.repo ?? model.repo;
        // A repo that holds other versions of this model too: the command must say which one.
        const shared = model.artifacts.some((b) => b !== a && (b.repo ?? model.repo) === repo);
        const mustNameQ = shared || formatOf(a) === 'gguf';
        for (const hw of computers) {
          const ids = enginesFor(hw, a, null)
            .map((e) => e.id)
            .join(',');
          const key = `${model.id}|${artifactKey(model, a)}|${ids}`;
          if (!ids || seen.has(key)) continue;
          seen.add(key);
          const values = { ctx: 8192, concurrency: 1 };
          const r = capacityOf({
            modelId: model.id,
            recipe: artifactKey(model, a),
            hwId: hw.id,
            contextTokens: values.ctx,
            concurrency: 1,
          });
          for (const cmd of launchCommands(r, values)) {
            commands++;
            covered.add(`${cmd.id}:${formatOf(a)}`);
            const where = `${model.id} ${a.q} (${formatOf(a)}) on ${hw.id}, ${cmd.id}:\n${cmd.code}`;
            assert.ok(cmd.code.includes(repo), `the repo is not named: ${where}`);
            if (mustNameQ)
              assert.ok(
                [`${repo}:${a.q}`, `${repo}@${a.q}`].some((ref) => cmd.code.includes(ref)),
                `the version is not named with its repo: ${where}`,
              );
            for (const b of model.artifacts)
              if (b !== a && (b.repo ?? model.repo) === repo && b.q !== a.q)
                assert.ok(
                  ![`${repo}:${b.q}`, `${repo}@${b.q}`].some((ref) =>
                    new RegExp(`${ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(
                      cmd.code,
                    ),
                  ),
                  `another version (${b.q}) is named: ${where}`,
                );
          }
        }
      }
    for (const need of [
      'llamacpp:gguf',
      'ollama:gguf',
      'vllm:gguf',
      'vllm:safetensors',
      'mlx:mlx',
      'lmstudio:gguf',
      'lmstudio:mlx',
    ])
      assert.ok(covered.has(need), `no build checked for ${need}: ${[...covered].join(', ')}`);
    assert.ok(commands > 100, `only ${commands} commands were checked`);
  },
);

check("a suggested engine never carries a 'doesn't run' warning", () => {
  let builds = 0;
  // The novice path: a need, a device, then each suggested build (one tap sets the model and its
  // version, and simple mode picks the engine in the same turn).
  for (const need of catalog.needs)
    for (const device of catalog.devices.filter((d) => d.hw)) {
      const start = play(['set:advice:true', `set:needs:${need.id}`, `set:device:${device.id}`]);
      const bundles = optionsOf(SLOT('bundle'), context(start.s)).filter((o) => !o.disabled);
      for (const b of bundles) {
        const turn = simpleTurn(start.s, `set:bundle:${b.value}`);
        const where = `${need.id} · ${device.id} · ${b.value}`;
        const refused = turn.events.filter((e) => e.type === 'note' && e.refused === 'engine');
        assert.deepEqual(refused, [], where);
        const c = context(turn.state);
        const engines = optionsOf(SLOT('engine'), c);
        for (const o of engines.filter((x) => x.recommended))
          assert.ok(!o.disabled, `${where}: ${o.value} suggested and refused`);
        builds++;
      }
    }
  // Every model on every computer, each version: the engine suggested for it runs it.
  for (const m of catalog.models)
    for (const hw of computers) {
      const { s } = play([`set:model:${m.id}`, `set:hw:${hw.id}`]);
      const c = context(s);
      for (const r of optionsOf(SLOT('recipe'), c).filter((o) => !o.disabled)) {
        const at = applyTurn(s, parseAction(s, `set:recipe:${r.value}`)).state;
        const suggested = optionsOf(SLOT('engine'), context(at)).filter((o) => o.recommended);
        for (const o of suggested)
          assert.ok(
            !o.disabled,
            `${m.id} ${r.value} on ${hw.id}: ${o.value} suggested and refused`,
          );
      }
    }
  assert.ok(builds > 50, `only ${builds} suggested builds were checked`);
});

check('the same build shows the same speed on every screen', () => {
  let pairs = 0;
  for (const m of catalog.models)
    for (const hwId of ['desktop4090', 'desktop5090', 'minim5pro']) {
      const hw = catalog.hardware.find((h) => h.id === hwId);
      const { s } = play([
        `set:model:${m.id}`,
        `set:hw:${hwId}`,
        ...(hw.ramConfigurable ? ['set:ram:32'] : []),
        // How it will be used is asked before the version, engine and context simple mode fills.
        'set:usage:api',
      ]);
      const c = context(s);
      if (c.startTps == null) continue;
      const rows = SLOT('hw')
        .options(c)
        .map((o) => o.item);
      const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, b);
      // The machine's own row and the gauge.
      const own = rows.find((h) => h.id === hwId);
      assert.ok(
        near(own.modelTps, c.startTps),
        `${m.id} on ${hwId}: row ${own.modelTps}, gauge ${c.startTps}`,
      );
      pairs++;
      // Every other computer whose row is for this version: its row and Compare agree.
      for (const other of rows.filter((h) => h.id !== hwId && h.drawing !== 'phone')) {
        const sized = { ...s, values: { ...s.values, hw: other.id } };
        if (!other.ramConfigurable) delete sized.values.ram;
        const cmp = measure(context(sized));
        const tps = cmp?.r?.perStreamTps;
        if (tps == null || other.modelTps == null || !cmp.r.fits) continue;
        assert.ok(
          near(other.modelTps, tps),
          `${m.id} from ${hwId}, ${other.id}: row ${other.modelTps}, Compare ${tps}`,
        );
        pairs++;
      }
    }
  assert.ok(pairs > 100, `only ${pairs} speeds were compared`);
});

check("the Formula panel's arithmetic is exact on screen", () => {
  // Each term's derivation as shown: label, value and how it is worked out, numbers included.
  const termsIn = (html) =>
    new Map(
      [
        ...html.matchAll(
          /id="lab-term-(\w+)"[^>]*><p class="lab-term-h"><b>[^<]*<\/b> <span class="lab-v">([^<]*)<\/span><\/p><p class="lab-how">(.*?)<\/p>/g,
        ),
      ].map((m) => [m[1], { value: m[2], how: m[3].replace(/<[^>]+>/g, '') }]),
    );
  const gbOf = (n, unit) => Number(n.replace(/,/g, '')) / (unit === 'MB' ? 1000 : 1);
  const num = (s) => Number(s.replace(/,/g, ''));
  // Equal to the digits shown: 3 significant digits, or 2 decimals of a millisecond.
  const close = (a, b, what) =>
    assert.ok(
      Math.abs(a - b) <= 0.006 * Math.max(Math.abs(a), Math.abs(b)) + 0.011,
      `${what}: ${a} vs ${b}`,
    );
  let panels = 0;
  let spilled = 0;
  for (const m of catalog.models)
    for (const [hwId, extra] of [
      ['desktop4090', ['set:ram:32']],
      ['desktop5060ti', ['set:ram:64']],
      ['desktop5090', ['set:ram:64']],
      ['minim5pro', []],
      ['studiom5u', []],
    ]) {
      const { s } = play([`set:model:${m.id}`, `set:hw:${hwId}`, ...extra]);
      const cmp = measure(context(s));
      if (!cmp?.r?.fits || cmp.r.perStreamTps == null || !cmp.r.terms) continue;
      const html = physicsHtml({ r: cmp.r, values: s.values });
      const T = termsIn(html);
      const where = `${m.id} on ${hwId}`;
      const ideal =
        /\(([\d.,]+) (GB|MB) \+ ([\d.,]+) (GB|MB)\) = ([\d.,]+) (GB|MB) ÷ ([\d,]+) GB\/s = ([\d.]+) ms/.exec(
          T.get('ideal')?.how ?? '',
        );
      assert.ok(ideal, `${where}: ${T.get('ideal')?.how}`);
      const w = gbOf(ideal[1], ideal[2]);
      const kv = gbOf(ideal[3], ideal[4]);
      const sum = gbOf(ideal[5], ideal[6]);
      close(w + kv, sum, `${where}: weights + KV`);
      close((sum / num(ideal[7])) * 1000, Number(ideal[8]), `${where}: read ÷ bandwidth`);
      // The read row's figure is the one divided.
      assert.ok(html.includes(`for each token <b>${ideal[5]} ${ideal[6]}</b>`), where);
      const mem = /: ([\d.]+) ms ÷ ([\d.]+) = ([\d.]+) ms/.exec(T.get('mem')?.how ?? '');
      assert.ok(mem, `${where}: ${T.get('mem')?.how}`);
      close(Number(mem[1]) / Number(mem[2]), Number(mem[3]), `${where}: ideal ÷ efficiency`);
      if (T.has('host')) {
        spilled++;
        const h =
          /: ([\d.,]+) (GB|MB) ÷ \(([\d.,]+) GB\/s peak × ([\d.]+) efficiency\) \+ ([\d,]+) CPU layers? × ([\d.]+) ms = ([\d.,]+) ms/.exec(
            T.get('host').how,
          );
        assert.ok(h, `${where}: ${T.get('host').how}`);
        close(
          (gbOf(h[1], h[2]) / (num(h[3]) * Number(h[4]))) * 1000 + num(h[5]) * Number(h[6]),
          num(h[7]),
          `${where}: system RAM part`,
        );
      }
      const tok =
        /max\(memory ([\d.]+) ms, compute ([\d.]+) ms\) \+ system RAM ([\d.]+) ms \+ links ([\d.]+) ms \+ per-layer costs ([\d.]+) ms = ([\d.]+) ms/.exec(
          T.get('token')?.how ?? '',
        );
      assert.ok(tok, `${where}: ${T.get('token')?.how}`);
      const [a, b, c, d, e, total] = tok.slice(1).map(Number);
      close(Math.max(a, b) + c + d + e, total, `${where}: one token`);
      panels++;
    }
  assert.ok(panels > 60 && spilled > 5, `only ${panels} panels (${spilled} with system RAM)`);
});

const presetLegs = (test) =>
  schema.slots
    .find((x) => x.id === 'legs')
    .options.flatMap((o) => o.list ?? [])
    .filter((o) => o.kind === 'preset' && test(o.id))
    .map((o) => o.id);
const answered = (actions) =>
  actions.reduce((s, a) => applyTurn(s, parseAction(s, a)).state, initialState());

check('a hybrid applies a requirement only to the leg it belongs to', () => {
  const presets = presetLegs((id) => /restricted/.test(id) && /public/.test(id));
  const classes = schema.slots
    .find((x) => x.id === 'dataClass')
    .options.list.map((o) => o.id)
    .filter((id) => id !== 'none');
  assert.ok(presets.length >= 3 && classes.includes('health'));
  let legPicks = 0;
  let implied = 0;
  for (const legs of presets)
    for (const dataClass of classes) {
      const start = ['set:org:company', 'set:route:hybrid', `set:legs:${legs}`];
      for (const said of [[], ['sso']]) {
        const c = context(
          answered([
            ...start,
            `set:dataClass:${dataClass}`,
            `set:requirements:${said.join(',') || 'none'}`,
          ]),
        );
        const where = `${legs} × ${dataClass} × ${said.join(',') || 'none'}`;
        if (!c.legPick) continue;
        // The public-text leg being picked: only what was said for it binds it.
        legPicks++;
        assert.deepEqual([...c.hardRequirements].sort(), said, where);
        // The must-haves question is the whole build's: its class's requirements show locked on
        // (D3), yet never bind this leg (above).
        assert.deepEqual(
          c.requirementChips.filter((x) => x.locked).map((x) => x.key),
          impliedRequirements(dataClass),
          `${where}: locked chips`,
        );
        for (const r of impliedRequirements(dataClass).filter((k) => !said.includes(k))) {
          const label = phrasebook[`req.label.${r}`];
          for (const x of c.notConfirmed)
            assert.ok(!(x.unresolvedText ?? '').includes(label), `${where}: ${x.title} (${r})`);
          assert.ok(!c.excluded.some((x) => x.req === r), `${where}: left out for ${r}`);
        }
      }
      // The same data on the leg that is not public keeps what its class implies.
      const swapped = legs.replace(/restricted|public/g, (w) =>
        w === 'restricted' ? 'public' : 'restricted',
      );
      const d = context(
        answered([
          'set:org:company',
          'set:route:hybrid',
          `set:legs:${swapped}`,
          `set:dataClass:${dataClass}`,
        ]),
      );
      for (const req of impliedRequirements(dataClass)) {
        implied++;
        assert.ok(d.hardRequirements.includes(req), `${swapped} × ${dataClass}: ${req} dropped`);
      }
    }
  assert.ok(legPicks >= presets.length * classes.length, `only ${legPicks} leg picks`);
  assert.ok(implied > 0);
});

check('a model API leg with nothing confirmed says what is missing, never "no price sheet"', () => {
  const presets = presetLegs((id) => /model_api\.public/.test(id));
  assert.ok(presets.length);
  let replies = 0;
  for (const legs of presets)
    for (const req of OFFERS.REQUIREMENTS) {
      const s = answered([
        'set:org:company',
        'set:route:hybrid',
        `set:legs:${legs}`,
        'set:dataClass:health',
        `set:requirements:${req}`,
        'set:task:conversation',
        'set:requestsPerDay:10',
        'set:inputTokens:100',
      ]);
      const out = applyTurn(s, parseAction(s, 'set:outputTokens:50'));
      const c = context(out.state);
      if (c.shortlist.length || !(c.notConfirmed.length || c.excluded.length)) continue;
      replies++;
      const reply = narrate(s, out.state, out.events).text;
      assert.doesNotMatch(reply, /price sheets I have covers/, `${legs} × ${req}: ${reply}`);
      // The first three are named with what they lack; the rest are counted ("and 5 more").
      for (const x of c.notConfirmed.slice(0, 3))
        assert.ok(reply.includes(`${x.title} (${x.unresolvedText})`), `${req}: ${reply}`);
      if (c.notConfirmed.length > 3)
        assert.ok(reply.includes(`${c.notConfirmed.length - 3} more`), `${req}: ${reply}`);
    }
  assert.ok(replies > 0, 'no API leg was left with nothing confirmed');
});

check('a superlative pick is compared among two or more; one measured is "only measured"', () => {
  const SUPERLATIVE = new Set([
    'fastest',
    'best_score',
    'best_value',
    'best_value_speed',
    'cheapest',
    'cheapest_checked',
  ]);
  let picks = 0;
  let only = 0;
  const seenPick = (x, where) => {
    for (const id of (x.pick ?? '').split('+').filter(Boolean)) {
      picks++;
      const n = x.pickOf?.[id];
      assert.ok(Number.isInteger(n), `${where}: ${x.title} ${id} without its count`);
      if (SUPERLATIVE.has(id)) assert.ok(n >= 2, `${where}: ${x.title} "${id}" among ${n}`);
      if (id === 'only_measured') {
        only++;
        assert.equal(n, 1, `${where}: ${x.title} only measured among ${n}`);
      }
    }
  };
  for (const m of catalog.models) {
    const { s } = play([
      'set:fromCode:true',
      'set:route:hosted_weights',
      'set:task:conversation',
      'set:use:regular',
      `set:family:${m.family}`,
      `set:model:${m.id}`,
    ]);
    for (const x of context(s).shortlist ?? []) seenPick(x, `hosted ${m.id}`);
  }
  const start = play(['set:fromCode:true', 'set:route:model_api']).s;
  for (const t of optionsOf(SLOT('task'), context(start))) {
    const { s } = play([
      'set:fromCode:true',
      'set:route:model_api',
      `set:task:${t.value}`,
      'set:use:regular',
    ]);
    for (const x of context(s).shortlist ?? []) seenPick(x, `api ${t.value}`);
  }
  assert.ok(picks > 50, `only ${picks} picks were seen`);
  // The review's provider list: one measured of five, a case the catalog has.
  assert.ok(only > 0, 'no shortlist with a single measured provider was seen');
});

check('a model that takes images in is said to read them, never to be "good for images"', () => {
  const tags = new Set(catalog.models.flatMap((m) => m.goodFor ?? []));
  const MEDIA = /\b(images?|pictures?|photos?|video|audio|speech)\b/i;
  const INPUT = /\b(reading|reads|read|seeing|sees|hearing|hears|transcrib\w*)\b/i;
  let media = 0;
  for (const t of tags)
    for (const key of [`use.word.${t}`, `sheet.feature.good_${t}`]) {
      const words = phrasebook[key];
      assert.ok(words, `${key} is missing`);
      if (MEDIA.test(words) || /^(vision|visual)/i.test(t)) {
        media++;
        assert.match(words, INPUT, `${key}: "${words}" reads like making media, not reading it`);
      }
    }
  assert.ok(media >= 2, 'no media capability was checked');
});

check('colo rates are shown only at the scale they were measured at, with that scale', () => {
  const ref = facilityFile.colocation.marketReference;
  // The scope is the source's own: the kW band its note states.
  assert.ok(ref.scope.includes(`${ref.kwMin}–${ref.kwMax} kW`) && /wholesale/.test(ref.scope));
  assert.ok(ref.note.includes(`${ref.kwMin}–${ref.kwMax} kW`));
  assert.match(phrasebook['facility.colo'], /\{scope\}/);
  const amount = `$${ref.value}`;
  let shown = 0;
  let left = 0;
  for (const { code } of facilityFile.electricity.rows)
    for (const itKw of [0.24, 0.9, 5, 40, ref.kwMin - 1, ref.kwMin, 300, 600]) {
      const f = OFFERS.facilityCost({ state: code, tariff: 'commercial', itKw, colo: true });
      const t = facilityText(f);
      const texts = [
        f.lines.find((l) => l.key === 'colo')?.label,
        t.coloRef,
        [t.coloRate, t.coloScope].join(' '),
      ];
      const said = texts.filter((x) => x?.includes(amount) || /market reference/i.test(x));
      if (itKw < ref.kwMin) {
        // A wholesale figure is no guide to a rack below its band: never shown there.
        left++;
        assert.deepEqual(said, [], `${code} at ${itKw} kW shows the ${ref.kwMin}+ kW reference`);
        assert.equal(t.coloRate, null, `${code} at ${itKw} kW`);
      } else
        for (const s of said) {
          shown++;
          assert.ok(s.includes(ref.scope), `${code} at ${itKw} kW: "${s}"`);
        }
    }
  assert.ok(shown > 100 && left > 100, `only ${shown} shown and ${left} left out`);
});

check(
  'the data-centre PUE is counted in colocation only; your own site counts none by default',
  () => {
    const avg = facilityFile.pue.value;
    assert.ok(avg > 1);
    let n = 0;
    for (const { code } of facilityFile.electricity.rows)
      for (const tariff of [undefined, 'residential', 'commercial', 'industrial'])
        for (const home of [true, false]) {
          const site = OFFERS.facilityCost({ state: code, tariff, itKw: 0.5, home });
          const colo = OFFERS.facilityCost({ state: code, tariff, itKw: 0.5, colo: true });
          const pueOf = (f) => f.assumptions.find((a) => a.key === 'pue');
          assert.equal(pueOf(site).value, 1, `${code} ${tariff} home=${home}: own site PUE`);
          assert.doesNotMatch(pueOf(site).label, /industry average/, pueOf(site).label);
          assert.equal(OFFERS.energyRate({ state: code, tariff, home }).pue, 1);
          assert.equal(pueOf(colo).value, avg, `${code} ${tariff}: colocation PUE`);
          assert.match(pueOf(colo).label, /data-centre industry average/);
          // A stated PUE is used wherever the build sits.
          assert.equal(
            pueOf(OFFERS.facilityCost({ state: code, tariff, itKw: 1, pue: 1.3 })).value,
            1.3,
          );
          // The words beside the bill say where it comes from, never "industry average" on site.
          assert.doesNotMatch(facilityText(site).pueWhy, /industry average/);
          assert.match(facilityText(colo).pueWhy, /data-centre industry average/);
          n++;
        }
    assert.ok(n > 100, `only ${n} bases were checked`);
  },
);

check('an API cost names reasoning tokens whenever the score assumes a reasoning setting', () => {
  // Every shown score whose leaderboard entry names an effort ("(High)", "(High, 20260813)") or
  // whose record states one carries it as its reasoning setting.
  const EFFORT = /\((?:[^)]*, )?(minimal|low|medium|high|xhigh|max)(?:,[^)]*)?\)'/i;
  let parsed = 0;
  for (const id of new Set(qualityFile.records.map((r) => r.model)))
    for (const t of Object.values(qualityFor(id).all))
      for (const s of [t?.independent, t?.vendor].filter(Boolean)) {
        const said = EFFORT.exec(s.setting)?.[1]?.toLowerCase() ?? s.effort;
        assert.equal(s.reasoning, said && said !== 'none' ? said : null, `${id}: ${s.setting}`);
        if (s.reasoning) parsed++;
      }
  assert.ok(parsed > 10, `only ${parsed} reasoning settings were read`);
  let noted = 0;
  for (const task of QUALITY_TASKS.filter((t) => !t.extra))
    for (const route of ['model_api', 'hosted_weights']) {
      const s = answered([
        `set:route:${route}`,
        ...(route === 'hosted_weights' ? [`set:model:${catalog.models[0].id}`] : []),
        `set:task:${task.id}`,
        'set:requestsPerDay:1000',
        'set:inputTokens:2000',
        'set:outputTokens:500',
      ]);
      const c = context(s);
      for (const x of [...c.shortlist, ...c.notConfirmed]) {
        const reasoning = x.quality?.score?.reasoning;
        const where = `${route} × ${task.id}: ${x.title}`;
        if (!reasoning || x.monthlyCost?.basisCode !== 'usage') continue;
        noted++;
        const text = costText(x.monthlyCost, c.market);
        assert.ok(x.monthlyCost.amount == null || x.monthlyCost.partial, where);
        assert.match(`${text.main} ${text.sub}`, /reasoning tokens/, where);
        assert.ok(text.sub.includes(`${reasoning} reasoning`), `${where}: ${text.sub}`);
      }
    }
  assert.ok(noted > 5, `only ${noted} reasoning-scored costs were seen`);
});

check(
  "replies never say 'unknown known', '1 milliseconds', '$0' for a bill, or 'computer' for a server",
  () => {
    const BAD =
      /unknown known|\b1 (milliseconds|seconds)\b|\b0 milliseconds\b|about \$0(\.00)?\b|\$0 a month|about under|the part for,/;
    let replies = 0;
    const say = (acts, last) => {
      const s = answered(acts);
      const out = applyTurn(s, parseAction(s, last));
      const reply = narrate(s, out.state, out.events).text;
      replies++;
      assert.doesNotMatch(reply, BAD, `${last}: ${reply}`);
      return { reply, c: context(out.state) };
    };
    // Every server-class machine the hybrid's server leg may be: the noun is the machine's own.
    for (const h of catalog.hardware.filter((x) => x.word === 'server')) {
      const base = ['set:org:company', 'set:route:own_server', 'set:model:q35b'];
      const { reply } = say(base, `set:hw:${h.id}`);
      assert.doesNotMatch(reply, /your computer/, `${h.id}: ${reply}`);
    }
    // Hybrid totals at the smallest usage: an API leg of a fraction of a cent is "under $0.01".
    for (const legs of presetLegs((id) => /model_api\.public/.test(id)))
      for (const n of [1, 10])
        say(
          [
            'set:org:company',
            'set:route:hybrid',
            `set:legs:${legs}`,
            'set:dataClass:none',
            'set:requirements:none',
            'set:task:conversation',
            `set:requestsPerDay:${n}`,
            'set:inputTokens:100',
            'set:outputTokens:50',
          ],
          `set:apiModel:anthropic:claude-haiku-5-5`,
        );
    // Time to first word across every model on its fastest server: the unit agrees with the number.
    for (const m of catalog.models) {
      const c = context(answered(['set:org:company', 'set:route:own_server', `set:model:${m.id}`]));
      const t = c.chosen ? c.ttft : null;
      if (!t) continue;
      const words = phrasebook[`ttft.say.${t.key}`];
      assert.ok(words, `${m.id}: no phrase for ${t.key}`);
      if (t.key.endsWith('_ms'))
        assert.ok(t.shown >= 1 && t.shown < 1000, `${m.id}: ${t.shown} ms`);
    }
    assert.ok(replies > 3);
  },
);

check("a hybrid never changes the visitor's numbers: each leg's share is shown beside them", () => {
  const SAID = { requestsPerDay: 100, concurrency: 16, peakConcurrency: 10 };
  const UNIT = {
    requestsPerDay: 'requests? a day',
    concurrency: 'sessions?',
    peakConcurrency: 'at once|at the same moment',
  };
  // Every split: each preset, and every split one edit away from it (shares, legs, classes).
  const legsStep = SLOT('legs');
  const splits = new Map();
  const start = ['set:org:company', 'set:route:hybrid'];
  for (const p of optionsOf(legsStep, context(answered(start))).map((o) => o.value)) {
    splits.set(p, [p]);
    for (const o of optionsOf(legsStep, context(answered([...start, `set:legs:${p}`]))))
      if (!splits.has(o.value)) splits.set(o.value, [p, o.value]);
  }
  assert.ok(splits.size > 20, `only ${splits.size} splits`);
  const plain = new Map(); // the model API route on its own at a leg's share of the requests
  let pills = 0;
  let said = 0;
  let priced = 0;
  let saysSo = 0;
  for (const [legs, path] of splits) {
    const setup = [
      ...start,
      ...path.map((x) => `set:legs:${x}`),
      'set:seats:20', // no fewer accounts than at once (QA 35), so peak use stays as said
      'set:dataClass:none',
      'set:requirements:none',
      'set:task:conversation',
      'set:inputTokens:1000',
      'set:outputTokens:500',
      ...Object.entries(SAID).map(([id, n]) => `set:${id}:${n}`),
    ];
    let s = answered(setup.slice(0, -1));
    let action = setup.at(-1);
    let pricedHere = false;
    for (let turn = 0; turn < 12 && action; turn++) {
      const out = applyTurn(s, parseAction(s, action));
      const reply = narrate(s, out.state, out.events).text;
      s = out.state;
      const c = context(s);
      const where = `${legs}, after ${action}`;
      if (!turn) assert.equal(s.values.legs, legs);
      // The numbers said stay the visitor's: in the answers, and in the context every view reads.
      for (const id of Object.keys(SAID)) {
        assert.equal(Number(s.values[id]), SAID[id], `${where}: ${id} was changed`);
        if (c.values[id] == null) continue; // kept for a route not in this split
        assert.equal(Number(c.values[id]), SAID[id], `${where}: ${id} read as ${c.values[id]}`);
        const step = SLOT(id);
        if (!step.relevant(c)) continue;
        // The crumb: the visitor's own figure first, then each leg's share of it.
        const label = (step.pill(c)?.label ?? '').replace(/\u00a0/g, ' ');
        pills++;
        assert.ok(label.startsWith(step.option(c, SAID[id]).label), `${where}: crumb "${label}"`);
        for (const l of c.legs.filter((l) => l.share > 0 && l.share < 100))
          if (step.routes?.includes(l.route))
            assert.ok(
              label.includes(
                `${phrasebook[`route.short.${l.route}`]} ${legShareOf(SAID[id], l.share)}`,
              ),
              `${where}: crumb "${label}" has no share for ${l.route}`,
            );
      }
      // A number quoted in a reply is the visitor's, or a leg's share said as one ("8 sessions
      // (your 50% share of 16)", "50 of your 100 requests a day").
      for (const id of Object.keys(SAID))
        for (const m of reply.matchAll(
          new RegExp(`(\\d[\\d,]*) (?:${UNIT[id]})( \\(your \\d+% share of ([\\d,]+)\\))?`, 'g'),
        )) {
          const num = (x) => Number(x.replace(/,/g, ''));
          said++;
          assert.ok(
            num(m[1]) === SAID[id] || (m[3] && num(m[3]) === SAID[id]),
            `${where}: "${m[0]}" in: ${reply}`,
          );
        }
      const open = frontier(c)[0];
      // A leg billed by use is priced for its share, and the question asking for one says so
      // before the first price, in the sentence the caption keeps (a rental bills hours and an
      // app seats: neither follows the share).
      if (c.legShare && c.shortlist.length && ['apiModel', 'endpoint'].includes(open?.id)) {
        saysSo++;
        const words =
          open.id === 'apiModel' ? c.shortlistInfo.legShareAt : c.shortlistInfo.legShareFor;
        assert.ok(words, `${where}: no share words`);
        const at = reply.indexOf(words);
        assert.ok(at >= 0 && at < reply.indexOf(c.shortlist[0].title), `${where}: ${reply}`);
      }
      if (!pricedHere && c.legShare && c.legPick === 'model_api' && c.shortlist.length) {
        pricedHere = true;
        const n = legShareOf(SAID.requestsPerDay, c.legShare.share);
        if (!plain.has(n))
          plain.set(
            n,
            COLLECTIONS.apiModels(
              context(
                answered([
                  'set:org:company',
                  'set:route:model_api',
                  'set:task:conversation',
                  `set:requestsPerDay:${n}`,
                  'set:inputTokens:1000',
                  'set:outputTokens:500',
                ]),
              ),
            ),
          );
        for (const x of c.shortlist) {
          priced++;
          const alone = plain.get(n).find((y) => y.id === x.id);
          assert.equal(x.monthlyCost.amount, alone?.monthlyCost.amount, `${where}: ${x.id}`);
        }
      }
      const pick = open && optionsOf(open, c).find((o) => o.recommended && !o.disabled);
      const next = pick ?? (open && optionsOf(open, c).find((o) => !o.disabled));
      action = next ? `set:${open.id}:${next.value}` : null;
    }
  }
  assert.ok(
    pills > 300 && said > 80 && priced > 20 && saysSo > 10,
    `${pills} crumbs, ${said} numbers quoted, ${priced} priced, ${saysSo} said so`,
  );
});

check('the diagnostics note dates the catalog from its entries, never by hand', () => {
  const dates = [];
  const walk = (o) => {
    for (const [k, v] of Object.entries(o ?? {}))
      if (k === 'checked' && typeof v === 'string') dates.push(v);
      else if (v && typeof v === 'object') walk(v);
  };
  walk(catalog.models);
  dates.sort();
  assert.ok(dates.length > 50 && dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), 'dates');
  const range = catalogChecked();
  assert.equal(range.first, dates[0]);
  assert.equal(range.last, dates.at(-1));
  assert.ok(range.text.includes(range.first) && range.text.includes(range.last), range.text);
  // The page's note carries no date of its own: its date span is filled from that range.
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const note = /<p class="note">[^]*?Hugging Face API[^]*?<\/p>/.exec(html)?.[0] ?? '';
  assert.match(note, /<span id="catalog-checked">/);
  assert.doesNotMatch(note.replace(/\s+/g, ' '), /\d{4}-\d{2}-\d{2}/, 'a date typed into the note');
  const app = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(app, /\$\('catalog-checked'\)\.textContent = catalogChecked\(\)\.text/);
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    const t = performance.now();
    fn();
    console.log(`ok   ${name} (${Math.round(performance.now() - t)} ms)`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
