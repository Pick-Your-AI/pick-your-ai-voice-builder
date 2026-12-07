// Pages instead of scroll boxes: a panel whose content is taller than its room shows one page of
// its blocks at a time, with Previous / Next and "n of m" (lab.js, compare.js). Blocks are the
// container's children; a child marked data-split pages its own children (recursively), one
// marked data-pin stays on every page, and one marked data-keep-next (a heading) moves on with the
// block after it. Hidden blocks get .pg-off (lab.css).

/**
 * Pages for blocks in order with their heights (`h`, px, including the gap to the next block) on
 * pages of `avail` px; a block marked `keepNext` moves on with the block after it, and a block
 * taller than a page gets a page of its own. Returns each block's page index.
 */
export function pageBlocks(items, avail) {
  const pages = [];
  let page = 0;
  let used = 0;
  let count = 0;
  items.forEach((it, i) => {
    // A heading (or a run of them) moves on with the first block after it.
    let next = 0;
    for (let j = i; items[j]?.keepNext && j + 1 < items.length; j++) next += items[j + 1].h;
    if (count && it.h > 0 && used + it.h + next > avail) {
      page++;
      used = 0;
      count = 0;
    }
    pages.push(page);
    used += it.h;
    if (it.h > 0) count++;
  });
  return pages;
}

const shown = (el) => el.getClientRects().length > 0;
function collect(root, leaves, pins) {
  for (const el of root.children) {
    if (el.hasAttribute('data-pin')) pins.push(el);
    else if (el.hasAttribute('data-split')) collect(el, leaves, pins);
    else leaves.push(el);
  }
}
const outer = (el) => {
  if (!shown(el)) return 0;
  const cs = getComputedStyle(el);
  return el.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom);
};

/** Show every block of `root` again (before measuring, or when everything fits). */
export function unpage(root) {
  for (const el of root.querySelectorAll('.pg-off')) el.classList.remove('pg-off');
}

/**
 * Lay `root`'s blocks out on pages that end above `bottom` (a viewport y) and show page `page`.
 * Call it with every block shown (unpage first). Returns { page, count } (page clamped).
 */
export function pageInto(root, bottom, page) {
  const leaves = [];
  const pins = [];
  collect(root, leaves, pins);
  const visible = leaves.filter(shown);
  if (!visible.length) return { page: 0, count: 1 };
  const tops = visible.map((el) => el.getBoundingClientRect().top);
  const last = visible.at(-1);
  // Each block's advance: from its top to the next block's top (margins and gaps included).
  const h = new Map(
    visible.map((el, i) => [
      el,
      i + 1 < visible.length
        ? tops[i + 1] - tops[i]
        : last.getBoundingClientRect().bottom +
          parseFloat(getComputedStyle(last).marginBottom) -
          tops[i],
    ]),
  );
  // Pinned blocks below the first one (a pager, an Apply) take room from every page.
  const below = pins.filter((el) => shown(el) && el.getBoundingClientRect().top >= tops[0]);
  const avail = bottom - tops[0] - below.reduce((a, el) => a + outer(el), 0) - 2;
  const at = pageBlocks(
    leaves.map((el) => ({ h: h.get(el) ?? 0, keepNext: el.hasAttribute('data-keep-next') })),
    avail,
  );
  const count = (at.at(-1) ?? 0) + 1;
  const p = Math.max(0, Math.min(page, count - 1));
  leaves.forEach((el, i) => el.classList.toggle('pg-off', at[i] !== p));
  // A split container with nothing on this page goes too (deepest first).
  for (const el of [...root.querySelectorAll('[data-split]')].reverse())
    el.classList.toggle(
      'pg-off',
      ![...el.children].some((c) => !c.classList.contains('pg-off') && !c.hasAttribute('data-pin')),
    );
  return { page: p, count };
}
