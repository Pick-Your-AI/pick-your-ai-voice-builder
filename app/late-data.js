// Data the first question does without (bundle.mjs LATE_DATA: the knowledge base, the quality
// scores, the measured speeds and the offers' side files): the page fetches it as one file once
// the first question is usable, so its bytes are not in the way of the first view, and hands the
// same text to the engine worker (engine.worker.js).
//
// In the page and the worker, such a file's module is a holder object (lateData's `hold`), empty
// until the file is in and then filled in place. A module that reads one at its top level reads it
// in `whenIn`, which runs at once where the data is in (Node and the checks import the JSON itself;
// a chunk loaded after the file came) and else once it comes; its tables are made on first use.
// A cache that may hold results worked out before the file came is emptied by `onLateData`.

/**
 * The late data's runtime (bundle.mjs puts its source in the page's boot script; engine.worker.js
 * makes its own): `spans` (input path → [start, end] in the file's text), `url` the file.
 * `hold(input)` is the input's value (a holder until `fill`), or undefined for data not in the
 * file; `pending(value)` says a holder is still empty; `isIn()` says the file is in; `after(fn)`
 * runs fn once the file is in (at once if it is); `load()` fetches the file (once) and fills every
 * holder, resolving to its text; `fill(text)` fills them from text already downloaded.
 */
export function lateData(spans, url) {
  const held = new Map(); // input → holder
  const waiting = [];
  let text = null;
  let loading = null;
  const parse = (p) => JSON.parse(text.slice(spans[p][0], spans[p][1]));
  const late = {
    hold(p) {
      if (!Object.hasOwn(spans, p)) return undefined;
      let h = held.get(p);
      if (!h) held.set(p, (h = text == null ? {} : parse(p)));
      return h;
    },
    pending: (value) => text == null && [...held.values()].includes(value),
    isIn: () => text != null,
    after(fn) {
      if (text == null) waiting.push(fn);
      else fn();
    },
    fill(t) {
      if (text != null) return;
      text = t;
      for (const [p, h] of held) Object.assign(h, parse(p));
      for (const fn of waiting.splice(0)) fn();
    },
    load() {
      loading ??= fetch(url)
        .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`${r.status} ${r.url}`))))
        .then(
          (t) => (late.fill(t), t),
          (error) => {
            // Failed: the next load() asks again.
            loading = null;
            throw error;
          },
        );
      return loading;
    },
  };
  return late;
}

/**
 * Runs `fill` (a module's tables from its late data) once every one of `files` is in: at once
 * where they are (true), else when the late file comes, before anything waiting on it runs (false).
 */
export function whenIn(fill, ...files) {
  const late = globalThis.__vbLate;
  if (late && files.some((f) => late.pending(f))) {
    late.after(fill);
    return false;
  }
  fill();
  return true;
}

/** Whether the late data is in: always where there is no late file (Node, the checks). */
export const lateIn = () => globalThis.__vbLate?.isIn() ?? true;

/**
 * Runs `fn` when the late file comes (emptying a cache that may hold results worked out without
 * it, answering what was asked before it); nothing where the data is in already.
 */
export function onLateData(fn) {
  if (!lateIn()) globalThis.__vbLate.after(fn);
}
