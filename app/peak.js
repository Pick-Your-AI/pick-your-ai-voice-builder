// The peak-load card on the bench (teams and several users, app.js renderPeak): p95 waits and
// reply times at the stated peak and with one node down. Apart from lab.js, which loads after the
// first view, since the card is drawn with every turn.
import catalog from './catalog.json' with { type: 'json' };
import { fmtTps } from './units.js';

const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );
const has = (x) => typeof x === 'number' && Number.isFinite(x);
const pct = (x) => (has(x) ? `${Math.round(x * 100)}%` : '?');

const CHAT = catalog.usageProfiles.find((u) => u.id === 'chat');

/**
 * What the peak-load card shows for a build context, or null when there is no card: no peak
 * (one user, no team route) or no speed to show. A mix the load model cannot estimate (part of a
 * model in system RAM, an unknown cache size) or that does not fit has no per-user speed, so the
 * card is hidden rather than quoting the queue's numbers for a build that would not run that way.
 * `fewer()` is the context with one machine fewer, for the one-node-down row.
 */
export function peakView(c, fewer) {
  if (c.load && !c.load.vendorRun && c.load.atTarget) {
    const row = (x) =>
      x && {
        tps: has(x.tps) ? x.tps : null,
        ttft: has(x.ttftSeconds) ? x.ttftSeconds : has(x.ttftMs) ? x.ttftMs / 1000 : null,
        pWait: has(x.pQueued) ? x.pQueued : null,
        waitText:
          !has(x.pQueued) && has(x.capacityStreams) && has(x.peakStreams)
            ? `${Math.max(0, x.peakStreams - x.capacityStreams)} of ${x.peakStreams}`
            : null,
        fits: x.fits,
        outputTokens: CHAT.outputTokens,
      };
    return {
      title: `${c.load.peakStreams} at once on ${c.load.nodes} node${c.load.nodes === 1 ? '' : 's'}${c.load.spare ? ' (one spare)' : ''}`,
      peak: row(c.load.atTarget),
      down: row(c.load.withNodeDown),
      note: `Chance of a wait: the share of requests beyond what the nodes serve at a usable speed. Full reply: time to first token + a ${CHAT.outputTokens}-token reply (chat average, Azure trace).`,
    };
  }
  const d = c.deployments?.find((m) => m.focused);
  const res = d?.result;
  // d.tps is the per-user speed only when the mix runs as estimated (providers.js: runsAsIs).
  if (!c.mix || !res || !(Number(d.users) > 1) || !has(d.tps)) return null;
  const out = d.profile?.outputTokens ?? CHAT.outputTokens;
  const row = (m, fit) => ({
    tps: has(m?.tps) ? m.tps : null,
    ttft: has(m?.tps) && has(m.result?.ttftSeconds) ? m.result.ttftSeconds : null,
    pWait: has(m?.tps) && has(m.result?.pQueued) ? m.result.pQueued : null,
    fits: fit === 'no' || m?.status === 'nofit' ? false : has(m?.tps) ? true : null,
    outputTokens: out,
  });
  const machines = c.mix.machine?.machines ?? 1;
  const fewerCtx = machines > 1 && Number(c.values?.count) > 1 ? fewer?.() : undefined;
  const down =
    machines > 1 && Number(c.values?.count) > 1
      ? row(
          fewerCtx?.deployments?.find((m) => m.focused),
          fewerCtx?.mix?.fit,
        )
      : undefined;
  return {
    title: `${d.name}: ${d.users} users, ${d.profile?.label ?? 'chat'}; ${res.streams?.p95 ?? '?'} stream${res.streams?.p95 === 1 ? '' : 's'} at busy moments${machines > 1 ? ` across ${machines} machines (${res.streams?.perMachine?.p95 ?? '?'} on the busiest)` : ''}${res.slots ? ` for ${res.slots} slot${res.slots === 1 ? '' : 's'}${machines > 1 ? ' per machine' : ''}` : ''}`,
    peak: row(d, c.mix.fit),
    down,
    note: `Busy moments: the 95th percentile of streams at once. Chance of a wait: that a request queues for a free slot. Full reply: time to first token + a ${out}-token reply.${machines > 1 ? '' : ' One machine: no node to lose.'}`,
  };
}

/**
 * The stated peak as a queue (load.js): per model, streams at the 95th percentile against the
 * engine's slots, the chance a request waits, per-user speed at busy moments, time to first
 * token and a typical reply's time; the same with one node down. For bought or colocated servers
 * the route's own at-target and one-node-down rows (providers.js). Estimates, labelled.
 */
export function peakHtml(p) {
  if (!p) return '';
  const reply = (tps, ttft, out) =>
    has(tps) && tps > 0 && has(out) ? (has(ttft) ? ttft : 0) + out / tps : null;
  const col = (x) => {
    if (!x) return '<td>—</td><td>—</td><td>—</td>';
    // The nodes left cannot serve the peak: no speed or wait to quote, one plain cell instead.
    if (x.fits === false) return '<td colspan="3"><b>cannot carry the peak</b></td>';
    const r = reply(x.tps, x.ttft, x.outputTokens);
    const wait = has(x.pWait)
      ? pct(x.pWait)
      : typeof x.waitText === 'string' && x.waitText.trim()
        ? esc(x.waitText.trim())
        : '?';
    return (
      `<td>${has(x.tps) ? `${fmtTps(x.tps)} tok/s` : '?'}</td>` +
      `<td>${wait}</td>` +
      `<td>${has(r) ? `${r.toFixed(1)} s` : '?'}</td>`
    );
  };
  return (
    `<p class="pk-h">Peak load <span class="pk-est">est.</span></p>` +
    `<p class="pk-sub">${esc(p.title)}</p>` +
    `<table class="pk-t"><thead><tr><th scope="col"></th><th scope="col">Speed per user</th><th scope="col">Chance of a wait</th><th scope="col">Full reply</th></tr></thead><tbody>` +
    `<tr><th scope="row">At peak</th>${col(p.peak)}</tr>` +
    (p.down !== undefined ? `<tr><th scope="row">One node down</th>${col(p.down)}</tr>` : '') +
    `</tbody></table>` +
    `<p class="pk-note">${esc(p.note)}</p>`
  );
}
