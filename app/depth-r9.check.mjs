// Guards for round 9's depth findings, on every route of the browser guards (scripts/ui-lib.mjs
// ROUTES) walked to its plan in both modes:
// - D-2: a total says what it covers; a price for graphics cards alone marks the rest of the
//   computer unknown, on screen, in its short form and in the voice.
// - D-3: every source row that names a figure links the page recorded next to that figure (the
//   PUE to its survey, an electricity price to its table, a candidate's fact to its own page).
// - D-8: the speed's source text sends simple mode to Advanced for the Formula, and an offer's
//   estimate (a rental, a server to buy), which has no Formula panel, never to one.
// - D-12: the reply's text, all of it behind "Read more", carries no spoken chunk marker
//   ("That's everything.").
// - D-13: a rented GPU's fit and its step chip name the version the fit assumes ("8-bit GGUF").
// Run: node app/depth-r9.check.mjs
import assert from 'node:assert/strict';
import facility from './offers/facility.json' with { type: 'json' };
import { SLOT, phrases } from './domain.js';
import { applyTurn, context, initialState, narrate, parseAction, viewModel } from './engine.js';
import { withMode } from './mode.js';
import { spokenLine } from './speech.js';
import { ROUTES } from '../scripts/ui-lib.mjs';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

const onScreen = (s) =>
  viewModel(s)
    .sections.flatMap((x) => [...(x.items ?? []), ...(x.more ?? [])])
    .map((i) => i.action)
    .filter((a) => typeof a === 'string' && a.startsWith('set:'));
const offered = (s) => {
  const c = context(s);
  return [...(c.shortlist ?? []), ...(c.notConfirmed ?? []), ...(c.more ?? [])]
    .map((x) => x.action)
    .filter(Boolean);
};
/** The route walked to its plan: context, view, the last reply and every reply's screen text. */
function walk(steps, mode) {
  let s = withMode(initialState(), mode);
  const texts = [];
  let reply = null;
  const taken = new Set();
  const act = (a) => {
    taken.add(a);
    const out = applyTurn(s, parseAction(s, a));
    reply = narrate(s, out.state, out.events, { turn: taken.size });
    if (reply.text) texts.push([a, reply.text]);
    s = out.state;
  };
  for (const step of steps) {
    if (step === 'next' || step.startsWith('tab:')) continue;
    const hit = [...onScreen(s), ...offered(s)].find((a) => a.startsWith(step));
    if (hit) act(hit);
  }
  const seen = new Set();
  for (let n = 0; n < 40 && !viewModel(s).complete; n++) {
    const id = viewModel(s).displayed[0];
    if (seen.has(id)) {
      act('close');
      continue;
    }
    seen.add(id);
    const own = (a) => a.startsWith(`set:${id}:`) && !taken.has(a);
    act(onScreen(s).find(own) ?? offered(s).find(own) ?? 'close');
  }
  return { c: context(s), vm: viewModel(s), reply, texts };
}
const walked = [];
for (const mode of ['simple', 'advanced'])
  for (const [route, steps] of Object.entries(ROUTES))
    walked.push({ route, mode, where: `${route} ${mode}`, ...walk(steps, mode) });
/** The plan's summary rows with their sources: [text, { sources, derived }]. */
const sourced = (vm) =>
  vm.sections
    .filter((x) => x.type === 'summary')
    .flatMap((x) => x.lines.slice(1))
    .filter((l) => l[3])
    .map((l) => [String(l[1]), l[3]]);

check('D-2: a total names what it covers; a card-only price leaves the rest unknown', () => {
  let cards = 0;
  for (const { where, c, reply } of walked) {
    const h = c.headline;
    if (!h || h.upfront == null) continue;
    // What the figure covers, from the data: a machine's price, a split's sum, a server's nodes.
    const scope =
      c.route === 'hybrid'
        ? c.hybridTotal?.upfront?.cover
        : c.candidate?.kind === 'system'
          ? c.candidate.upfront?.nodes
            ? 'nodes'
            : 'system'
          : c.hwPrice?.priceScope;
    assert.ok(scope, `${where}: what "${h.text}" covers is recorded`);
    const what = { gpu: 'the graphics card', gpus: 'the graphics cards' }[scope];
    if (what) {
      cards++;
      assert.ok(h.text.includes(`up front for ${what}`), `${where}: "${h.text}" says ${what}`);
      assert.match(h.text, /\+ unknown for the rest of the computer/, `${where}: ${h.text}`);
      assert.match(h.spoken, /the rest of the computer isn't priced/, `${where}: ${h.spoken}`);
      assert.match(h.short, /cards? /, `${where}: the short form "${h.short}" names the cards`);
      // The reply the voice says keeps the qualifier (never the figure alone).
      const line = spokenLine(reply.voice);
      if (line.includes(`$${h.upfront.toLocaleString('en-US')}`))
        assert.match(line, /the rest of the computer isn't priced/, `${where}: said "${line}"`);
    } else {
      assert.doesNotMatch(h.text, /unknown for the rest/, `${where}: ${h.text}`);
      if (scope === 'nodes') assert.match(h.text, /up front for \d+ nodes?/, `${where}: ${h.text}`);
    }
  }
  assert.ok(cards >= 4, `${cards} card-only totals walked`);
});

check("D-3: every source row that names a figure links that figure's own page", () => {
  const energy = (label) => phrases.say('src.row.energy_price', { label });
  let named = 0;
  let pue = 0;
  for (const { where, c, vm } of walked) {
    const f = c.candidate?.facility ?? c.facility;
    const legs = (c.legs ?? []).map((l) => l.candidate?.facility).filter(Boolean);
    const recorded = new Map();
    for (const fx of [f, ...legs].filter(Boolean)) {
      for (const a of fx.assumptions ?? []) if (a.source) recorded.set(a.label, a.source);
      for (const l of fx.lines ?? [])
        if (l.source) recorded.set(l.rateUnit ? energy(l.label) : l.label, l.source);
    }
    for (const fact of c.candidate?.facts ?? [])
      if (fact.source && !recorded.has(fact.label)) recorded.set(fact.label, fact.source);
    for (const [text, { sources }] of sourced(vm))
      for (const row of sources) {
        // The PUE is the survey's figure wherever a row names it; an energy price is EIA's.
        if (/\bPUE\b/.test(row.label ?? '') && !/price per kWh/.test(row.label)) {
          pue++;
          assert.equal(row.url, facility.pue.source, `${where}: "${row.label}" in "${text}"`);
        }
        const own = recorded.get(row.label);
        if (own == null) continue;
        named++;
        assert.equal(row.url, own, `${where}: "${row.label}" in "${text}" links another page`);
      }
    // A plan that works the PUE into its energy cites the survey for it.
    if (f?.pue != null && f.pue !== 1 && f.assumptions?.some((a) => a.key === 'pue' && a.source))
      for (const [text, { sources }] of sourced(vm).filter(([t]) => /^(Cost|Power)\b/.test(t)))
        assert.ok(
          sources.some((r) => r.url === facility.pue.source),
          `${where}: "${text.slice(0, 60)}" leaves out the PUE's source`,
        );
  }
  assert.ok(named >= 10 && pue >= 2, `${named} named rows, ${pue} PUE rows checked`);
});

check(
  'D-8: the Formula is reached the way the text says, never offered where there is none',
  () => {
    let said = 0;
    for (const { where, mode, c, vm } of walked) {
      for (const [text, { derived }] of sourced(vm)) {
        if (!/^Speed\b/.test(text) || !derived) continue;
        said++;
        // An offer's estimate (a rental, a server to buy) has no Formula panel.
        if (c.candidate) {
          assert.doesNotMatch(derived, /Formula/, `${where}: "${derived}"`);
          continue;
        }
        assert.match(
          derived,
          /Formula/,
          `${where}: your own build names its Formula: "${derived}"`,
        );
        // Simple mode has no Run it or Formula until Advanced is on: the text says to switch.
        if (mode === 'simple')
          assert.match(derived, /switch on Advanced/, `${where}: "${derived}"`);
        else assert.doesNotMatch(derived, /switch on Advanced/, `${where}: "${derived}"`);
      }
    }
    assert.ok(said >= 6, `${said} speed sources read`);
  },
);

check('D-12: no chunk marker ("That\'s everything.") in any reply\'s text', () => {
  const MARKER = /\bThat's (?:everything|it|the split|all)\b/;
  let n = 0;
  for (const { where, texts } of walked)
    for (const [a, text] of texts) {
      n++;
      assert.doesNotMatch(text, MARKER, `${where}, after ${a}: ${text}`);
    }
  assert.ok(n > 50, `${n} replies read`);
});

check('D-13: a rented GPU names the version its fit assumes, on its fit and its chip', () => {
  let n = 0;
  for (const { where, c } of walked.filter((w) => w.c.candidate?.kind === 'rental')) {
    const need = c.candidate.facts.find((f) => f.key === 'need');
    assert.ok(need?.bits && need.format, `${where}: the fit records its version`);
    const version = `${need.bits}-bit ${phrases.say(`format.short.${need.format}`)}`;
    assert.match(need.note, new RegExp(`^${need.bits}-bit version`), `${where}: ${need.note}`);
    // The chip shows the pick's lead, before " · " (rail.js chipShort): the version is in it.
    const label = SLOT('rental').pill(c)?.label ?? '';
    assert.ok(label.split(' · ')[0].includes(version), `${where}: chip "${label}" (${version})`);
    n++;
  }
  assert.ok(n >= 2, `${n} rental plans walked`);
});

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message}`);
  }
}
if (failed) process.exit(1);
console.log('\nall round-9 depth checks passed');
