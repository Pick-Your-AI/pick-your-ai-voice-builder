// Pure wording rules of the option rail (rail.js), kept apart from the DOM so the checks can run them.

/** A size in GB found in a label ("130 GB file"); a rate ("63 GB/s") is a speed, not a size. */
export const gbOf = (s) => {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*GB(?!\s*\/)/i.exec(s ?? '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
};

/** A split (or an add/remove edit) under "device only" is blocked when any leg is off this device. */
export const legsBlockedOnDevice = (deviceOnly, legs) =>
  Boolean(deviceOnly) && (legs ?? []).some((l) => l.route !== 'own_device');

/**
 * A leg's cost in words: a blocked leg says so; a leg without a share or an option yet says what
 * the estimate waits for; inputs still to give are named ("Cost: needs requests per day"); else
 * its cost (`c`: costText), unknown as such ("Cost unknown: no published price").
 */
export const legCostWords = (leg, c) => {
  if (leg.blocked) return 'Cost blocked: not used under device only';
  if (leg.share == null) return 'Cost: set a share to estimate';
  if (!leg.candidate) return 'Cost: choose its option to estimate';
  if (!c.unknown) return `${c.main}${c.period ?? ''}${c.partial ? ` · ${c.sub}` : ''}`;
  const needs = /^Unknown:\s*(.+)$/.exec(c.sub ?? '');
  return needs
    ? `Cost: needs ${needs[1]}`
    : `Cost unknown: ${String(c.sub ?? '').replace(/^./, (ch) => ch.toLowerCase())}`;
};

/** A kind in front of a machine's name that does not tell two machines apart ("Desktop · "). */
const GENERIC_KIND = /^(?:Desktop|Workstation|Server|Mini PC|Mini workstation)\s*·\s*/;

/**
 * A pick as its step chip shows it: the value only, without a "Kind: " lead-in, the step's name
 * (`name`) or a generic kind in front, so the part that tells it apart shows ("RTX 5090", not
 * "Desktop · RTX 50…"; "32K", not "Context 32K"). The rest reads as its title does, "·" and all.
 * A plain lower-case word starts with a capital like every other chip ("Single sign-on"); a name
 * written in lower case on purpose keeps its catalog casing: its first word has a hyphen, a dot or
 * a digit ("gpt-oss", "llama.cpp", "gpt-oss-120b"), or the word after it a dot or a digit
 * ("gpt-oss 120b").
 */
export const chipText = (label, name = '') => {
  let s = String(label ?? '').replace(/^[^:]{1,16}:\s+/, '');
  const k = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (k) s = s.replace(new RegExp(`^${k}\\s*:?\\s+`, 'i'), '') || s;
  s = s.replace(GENERIC_KIND, '');
  const [first, next = ''] = s.split(/\s+/);
  return /^[a-z]+$/.test(first) && !/[\d.]/.test(next) ? s[0].toUpperCase() + s.slice(1) : s;
};

/** A machine's name on its row: a generic kind ("Desktop") becomes its small line. */
export const machineName = (l1) => {
  const s = String(l1 ?? '');
  const generic = GENERIC_KIND.exec(s)?.[0] ?? '';
  return {
    name: s.slice(generic.length),
    kind: generic.replace(/\s*·\s*$/, ''),
  };
};

/** Longest bracketed aside a row keeps on screen ("(est.)", "(8 GB)"); longer ones are qualifiers. */
const ASIDE_KEPT = 12;
/**
 * A figure's words for a card or a row (V-8): the figure and, after a price, what kind of price it
 * is; its qualifier chain in brackets is left for its popover, which shows the whole text.
 * "$1,599 (NVIDIA launch price, graphics card only, Sep 2022; dated, …)" → "$1,599 · NVIDIA launch
 * price"; "20 messages a day: covered (unlimited everyday text chats)" → "20 messages a day:
 * covered". A short
 * aside ("(est.)") stays. Words without a long aside come back as they are. Asides inside an aside
 * ("16 GB card ($379 for 8 GB)") go first, then the one around them.
 */
export const briefText = (s) => {
  // A kept aside's brackets stand aside while the ones around it are read.
  const KEPT = ['\u0001', '\u0002'];
  let out = String(s ?? '');
  for (let was = null; was !== out;) {
    was = out;
    out = out.replace(/\s\(([^()]*)\)/g, (whole, inner, at, all) => {
      if (inner.length <= ASIDE_KEPT) return ` ${KEPT[0]}${inner}${KEPT[1]}`;
      const lead = inner.split(/[,;:]\s/)[0];
      const priced = /[$€£][\d,.]+\+?$/.test(all.slice(0, at));
      return priced && lead.split(' ').length <= 4 ? ` · ${lead}` : '';
    });
  }
  return out.replaceAll(KEPT[0], '(').replaceAll(KEPT[1], ')').trim();
};
