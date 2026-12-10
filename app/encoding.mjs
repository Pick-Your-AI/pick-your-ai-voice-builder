// Content negotiation for the server's compressed responses (server.mjs).

/** The encodings the server can send, best first: brotli wins a tie. */
const OFFERED = ['br', 'gzip'];

/**
 * The encoding to answer an Accept-Encoding header with: the offered one with the highest q-value
 * (an unlisted one takes `*`'s), brotli on a tie; an encoding at q=0 is refused. null: send the
 * body as it is (no header, `identity`, or nothing offered is acceptable).
 */
export function encodingFor(accept = '') {
  const q = new Map();
  for (const part of String(accept).split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const given = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const value = given ? Number(given.slice(2)) : 1;
    q.set(name, Number.isFinite(value) ? value : 0);
  }
  const of = (encoding) => q.get(encoding) ?? q.get('*') ?? 0;
  let best = null;
  for (const encoding of OFFERED)
    if (of(encoding) > 0 && (best === null || of(encoding) > of(best))) best = encoding;
  return best;
}
