// Simple mode's long lists, narrowed instead of paged (S-1): a question shows what fits plus an
// "Other … (n)" card (a `narrow:<slot>` action) that asks the step again with the rest; a long
// shortlist (131 API models, 21 providers) keeps its first rows and narrows the rest by price band,
// then maker, then a page of rows at a time, each step one screen. Advanced mode keeps the full
// lists and their pager. Pure: the engine keeps `state.narrow` ({ slot, path, page }) and draws
// what narrowView returns; the rail draws the shortlist rows `keys` names (rail.js shortlistList).
import { phrases } from './domain.js';
import { money } from './units.js';

// A question's options that never page (rail.js QUESTION_MAX): what fits, its card included.
// Setups are tall cards: up to six and the card; the rail folds those it has no room for into the
// card (rail.js foldOther), so a page shows as many as fit (S-6).
const FITS = { chips: 10, models: 10, cards: 10, solutions: 7 };
// A shortlist's rows on simple mode's one page (rail.js data-pg-cap).
const ROWS = 3;
// Lines of "Left out" (a name and why) on a page.
const OUT_ROWS = 4;
// Cards of one narrowing question (price bands, makers) on a page, its "Other" card besides.
const CHOICES = 8;
// The shortlist steps narrowed here; app plans have their own price tabs (rail.js priceBands).
const OFFER_SLOTS = new Set(['apiModel', 'endpoint', 'rental', 'system']);

const say = (key, scope = {}) => phrases.say(key, scope);
const own = (slot) => (it) => String(it.action ?? '').startsWith(`set:${slot.id}:`);
/** A narrowing card: its words and count ("Other families (7)"), and its action. */
const card = (slot, key, label, n, by = '') => ({
  key: `${slot.id}-narrow-${key}`,
  label: n == null ? label : say('narrow.count', { label, n }),
  action: `narrow:${slot.id}${by ? `:${by}` : ''}`,
});
/** The cards of a step, as a list of their own after its options. */
const cardsSec = (slot, items) => ({ type: 'chips', key: `${slot.id}-narrow`, items });
/** The `n`th page of `list` in pages of `size`, wrapping round; and the number of pages. */
const pageOf = (list, size, n) => {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = ((n % pages) + pages) % pages;
  return { rows: list.slice(at * size, (at + 1) * size), pages, at };
};
/** The words of a step's "Other …" card: its own ("Other families"), else "Other options". */
const otherOf = (slot) =>
  phrases.has(`narrow.other.${slot.id}`) ? `narrow.other.${slot.id}` : 'narrow.other';
/** The card that brings the rest of a paged list; on its last page, the way back to its first. */
const restCard = (slot, list, size, at, pages, otherKey) =>
  at < pages - 1
    ? card(slot, 'rest', say(otherKey), list.length - (at + 1) * size)
    : card(slot, 'first', say('narrow.first'), null, 'first');

/** The next state of a `narrow:<slot>[:<by>]` action; null closes the narrowing. */
export function narrowNext(prev, slotId, by, offers) {
  const same = prev?.slot === slotId ? prev : null;
  if (by === 'top') return null;
  if (by === 'first') return same ? { ...same, page: 0, from: 0 } : null;
  // An options question's "Other" as the rail drew it: the rest from the first option it left
  // out (rail.js foldOther: a page it had to cut short goes on from there, S-1).
  if (/^from:\d+$/.test(by ?? '')) return { slot: slotId, path: [], page: 0, from: +by.slice(5) };
  if (by) return { slot: slotId, path: [...(same?.path ?? []), by], page: 0 };
  if (same) return { ...same, page: same.page + 1 };
  // An options question's "Other": its second page; a shortlist's: its narrowing question.
  return { slot: slotId, path: [], page: offers ? 0 : 1 };
}

// ---------- a question's options ----------
/**
 * Simple mode's sections of an options question, a long list cut to what fits with its
 * "Other … (n)" card: the page `nar` asks for. A list of machines keeps its kinds (the rail asks
 * the kind first: Laptop, Mac, PC …).
 */
function optionPages(slot, secs, nar, revisit) {
  const page = nar?.slot === slot.id ? nar.page : 0;
  const cut = new Set();
  const out = [];
  for (const s of secs) {
    // A question of several answers takes twice as many (rail.js questionMax); a step reopened
    // from the step bar gives a row to its "Keep …" bar.
    const fits = FITS[s.type] && (slot.multi ? 2 : 1) * FITS[s.type] - (revisit ? 2 : 0);
    let all = (s.items ?? []).filter(own(slot));
    // Setups: simple mode shows one per machine, the listed ones and then those past the list's
    // limit (rail.js solutionTiles takes them in the same order).
    if (s.type === 'solutions') {
      const seen = new Set();
      all = [...all, ...(s.more ?? []).filter(own(slot))].filter(
        (it) => !seen.has(it.title) && seen.add(it.title),
      );
    } else all = [...all, ...(s.more ?? [])];
    // A list that fits by count but not on the rail's page: the rail folded its last options into
    // an "Other" of its own (rail.js foldNav) and goes on from the first of them, in its order. A
    // section with none of the step's own options (the ways on: an app, from my code) never pages:
    // its "Other" would count options that are not there (S-10).
    const folded = nar?.slot === slot.id && nar.from != null && all.length <= fits;
    if (!fits || !all.length || (all.length <= fits && !folded) || all.some((it) => it.kind)) {
      out.push(s);
      continue;
    }
    // Its "n more: …" line goes with the options it named.
    cut.add(`${s.key}-more`);
    // The current pick and the suggestion lead the first page.
    const lead = (it) => it.hl || /suggest/i.test(it.tag ?? '');
    if (!folded) all = [...all.filter(lead), ...all.filter((it) => !lead(it))];
    const size = fits - 1;
    // The page asked for: from the first option the rail's "Other" left out (narrowNext), a page
    // at a time; past the last, round again from the first.
    const base = Math.min(nar?.slot === slot.id ? (nar.from ?? 0) : 0, all.length - 1);
    const run = Math.ceil((all.length - base) / size);
    const start =
      page < run ? base + page * size : ((page - run) % Math.ceil(all.length / size)) * size;
    const rows = all.slice(start, start + size);
    const left = all.length - start - rows.length;
    const other = say(otherOf(slot));
    // The card's words, count and where the rest starts, for the rail that folds rows it has no
    // room for into it (rail.js foldOther): on the last page, where the rest would start. `first`
    // and `total` say which of the list the page shows ("1–6 of 21").
    const range = { first: start + 1, total: all.length };
    const more =
      left > 0
        ? {
            ...card(slot, 'rest', other, left),
            other,
            n: left,
            from: start + rows.length,
            ...range,
          }
        : {
            ...card(slot, 'first', say('narrow.first'), null, 'first'),
            other,
            n: 0,
            from: all.length,
            ...range,
          };
    const sec = { ...s, items: [...rows, ...(s.items ?? []).filter((it) => !own(slot)(it))] };
    delete sec.more;
    out.push(sec, cardsSec(slot, [more]));
  }
  return out.filter((s) => !cut.has(s.key));
}

// ---------- a shortlist ----------
const isCommunity = (x) => x?.origin === 'models.dev';
const BANDS = [
  { id: 'free', test: (a) => a === 0 },
  { id: 'u10', test: (a) => a > 0 && a < 10 },
  { id: 'u100', test: (a) => a >= 10 && a < 100 },
  { id: 'u1000', test: (a) => a >= 100 && a < 1000 },
  { id: 'k', test: (a) => a >= 1000 },
];
const BAND_ORDER = [...BANDS.map((b) => b.id), 'unknown'];
const bandOf = (x) => {
  const a = x.monthlyCost?.amount;
  return a == null ? 'unknown' : (BANDS.find((b) => b.test(a))?.id ?? 'unknown');
};
const FACETS = {
  band: { of: bandOf, order: (a, b) => BAND_ORDER.indexOf(a[0]) - BAND_ORDER.indexOf(b[0]) },
  maker: { of: (x) => x.vendor ?? x.title, order: (a, b) => b[1] - a[1] },
};
const bandLabel = (id, currency) =>
  say(`narrow.band.${id}`, {
    ten: money(10, currency),
    hundred: money(100, currency),
    thousand: money(1000, currency),
  });

/**
 * A shortlist step's narrowing: { keys, secs, ask, names }, `keys` the actions of the rows the rail
 * draws and `secs` the cards after them. Not open: its first rows and "Other … (n)". Open: the
 * groups the rest falls into (price bands of checked prices, community-priced, listed apart, left
 * out); within a group the next way to tell them apart that splits it (band, then maker); then
 * its rows a page at a time. "Back to the shortlist" closes it.
 */
function offerPages(slot, c, nar) {
  const list = [...(c.shortlist ?? []), ...(c.more ?? [])];
  const apart = c.notConfirmed ?? [];
  const out = c.excluded ?? [];
  // Nothing confirmed: those listed apart are the list (rail.js shortlistList).
  const head = list.length ? list : apart;
  if (nar?.slot !== slot.id) {
    let first = head.slice(0, ROWS);
    // The current pick stays in view.
    const pick = head.find((x) => x.action === `set:${slot.id}:${c.values?.[slot.id]}`);
    if (pick && !first.includes(pick)) first = [...first.slice(0, ROWS - 1), pick];
    const rest = list.length + apart.length + out.length - first.length;
    // The card's words and count, for the rail that folds rows it has no room for into it
    // (rail.js foldOther). No `from`: it opens the narrowing, which holds the whole list.
    const other = say(otherOf(slot));
    return {
      keys: first.map((x) => x.action),
      secs: rest ? [cardsSec(slot, [{ ...card(slot, 'rest', other, rest), other, n: rest }])] : [],
    };
  }
  const currency = head.find((x) => x.monthlyCost?.currency)?.monthlyCost.currency;
  const back = card(slot, 'top', say('narrow.back'), null, 'top');
  const question = (ask, items, args = {}) => ({
    keys: [],
    secs: [
      { type: 'text', key: `${slot.id}-narrow-ask`, text: say(ask, args) },
      cardsSec(slot, [...items, back]),
    ],
    ask,
    args,
  });
  const [group, ...within] = nar.path;
  if (!group) {
    const checked = head.filter((x) => !isCommunity(x));
    const community = head.length - checked.length;
    // The groups hold the whole list, its first rows too (D-4): the question says how many.
    const all = list.length + apart.length + out.length;
    return question(
      'narrow.ask.top',
      [
        ...BAND_ORDER.map((id) => [id, checked.filter((x) => bandOf(x) === id).length])
          .filter(([, n]) => n)
          .map(([id, n]) => card(slot, `band-${id}`, bandLabel(id, currency), n, `band:${id}`)),
        ...(community
          ? [card(slot, 'community', say('narrow.community'), community, 'community')]
          : []),
        ...(apart.length && list.length
          ? [card(slot, 'apart', say('narrow.apart'), apart.length, 'apart')]
          : []),
        ...(out.length ? [card(slot, 'out', say('narrow.out'), out.length, 'out')] : []),
      ],
      { n: all, vendor: all - community, community, split: community ? 'community' : 'none' },
    );
  }
  if (group === 'out') {
    const { rows, pages, at } = pageOf(out, OUT_ROWS, nar.page);
    return {
      keys: [],
      secs: [
        ...rows.map((x, i) => ({
          type: 'text',
          key: `${slot.id}-narrow-out-${i}`,
          text: say('narrow.out_row', { title: x.title, why: x.why ?? '' }),
        })),
        cardsSec(slot, [
          ...(pages > 1 ? [restCard(slot, out, OUT_ROWS, at, pages, 'narrow.out')] : []),
          back,
        ]),
      ],
      ask: 'narrow.ask.out',
    };
  }
  // The group's rows, then each later choice's.
  let pool =
    group === 'apart'
      ? apart
      : group === 'community'
        ? head.filter(isCommunity)
        : head.filter((x) => !isCommunity(x) && `band:${bandOf(x)}` === group);
  const used = new Set(group.startsWith('band:') ? ['band'] : []);
  for (const by of within) {
    const [facet, ...value] = by.split(':');
    if (!FACETS[facet]) continue;
    used.add(facet);
    pool = pool.filter((x) => String(FACETS[facet].of(x)) === value.join(':'));
  }
  // The next way to tell them apart that splits them, while there are more than fit.
  const facet =
    pool.length > ROWS
      ? ['band', 'maker'].find((id) => !used.has(id) && new Set(pool.map(FACETS[id].of)).size > 1)
      : null;
  if (facet) {
    const { of, order } = FACETS[facet];
    const counts = new Map();
    for (const x of pool) counts.set(of(x), (counts.get(of(x)) ?? 0) + 1);
    const groups = [...counts].sort(order);
    const { rows, pages, at } = pageOf(groups, CHOICES, nar.page);
    // A hosting provider or a GPU rental is its own maker: asked as which provider.
    const who = facet === 'maker' && (list[0]?.kind === 'endpoint' || slot.id === 'rental');
    const items = rows.map(([id, n]) =>
      card(
        slot,
        `${facet}-${id}`,
        facet === 'band' ? bandLabel(id, currency) : id,
        n,
        `${facet}:${id}`,
      ),
    );
    if (pages > 1)
      items.push(
        restCard(slot, groups, CHOICES, at, pages, `narrow.other.${who ? 'provider' : facet}`),
      );
    return question(who ? 'narrow.ask.provider' : `narrow.ask.${facet}`, items);
  }
  const { rows, pages, at } = pageOf(pool, ROWS, nar.page);
  return {
    keys: rows.map((x) => x.action),
    secs: [
      cardsSec(slot, [
        ...(pages > 1 ? [restCard(slot, pool, ROWS, at, pages, otherOf(slot))] : []),
        back,
      ]),
    ],
    names: rows.map((x) => x.spoken ?? x.title),
  };
}

// The step the shortlist's rows answer (a split's part picks with its own step: rail.js
// shortlistSlot).
const offersAt = (slot, c) =>
  OFFER_SLOTS.has(slot.id) &&
  [...(c.shortlist ?? []), ...(c.notConfirmed ?? []), ...(c.more ?? [])].some((x) =>
    String(x.action ?? '').startsWith(`set:${slot.id}:`),
  );

/**
 * Simple mode's view of a displayed step: its sections narrowed, and for a shortlist step the
 * rows the rail draws ({ slot, keys }), else null.
 */
export function narrowView(slot, secs, c, nar, revisit = false) {
  if (!offersAt(slot, c)) return { secs: optionPages(slot, secs, nar, revisit), rows: null };
  const v = offerPages(slot, c, nar);
  // The cards go with the step's own sections, before those of the steps it asks along (a
  // server's spare node, tariff and state): the rail groups sections by their key's step, and a
  // group of the step's own after another's would never be in front.
  const at = secs.findIndex((s) => s.key && !s.key.startsWith(`${slot.id}-`));
  const cut = at < 0 ? secs.length : at;
  return {
    secs: [...secs.slice(0, cut), ...v.secs, ...secs.slice(cut)],
    rows: { slot: slot.id, keys: v.keys },
  };
}

/** Whether `narrow:<slot>` on this step opens a shortlist's narrowing (else pages options). */
export const narrowsOffers = offersAt;

/** What the voice says for a narrowing turn (`by`: its action's choice): the question it asks, or what it shows. */
export function narrowSay(slot, c, nar, by) {
  if (!nar) return say('narrow.say.top');
  if (by === 'first') return say('narrow.say.first');
  if (!offersAt(slot, c)) return say('narrow.say.page');
  const v = offerPages(slot, c, nar);
  return v.ask ? say(v.ask, v.args) : say('narrow.say.rows', { names: v.names });
}
