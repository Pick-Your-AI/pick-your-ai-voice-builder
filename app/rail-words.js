// Pure wording rules of the option rail (rail.js), kept apart from the DOM so the checks can run them.

/** A size in GB found in a label ("130 GB file"); a rate ("63 GB/s") is a speed, not a size. */
export const gbOf = (s) => {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*GB(?!\s*\/)/i.exec(s ?? '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
};

/** A split (or an add/remove edit) under "device only" is blocked when any leg is off this device. */
export const legsBlockedOnDevice = (deviceOnly, legs) =>
  Boolean(deviceOnly) && (legs ?? []).some((l) => l.route !== 'own_device');

/** A leg's cost in words: a blocked leg says so; else its cost (`c`: costText), unknown as such. */
export const legCostWords = (leg, c) =>
  leg.blocked
    ? 'Cost blocked: not used under device only'
    : c.unknown
      ? `Cost ${c.sub.replace(/^./, (ch) => ch.toLowerCase())}`
      : `${c.main}${c.period ?? ''}${c.partial ? ` · ${c.sub}` : ''}`;

/** A kind in front of a machine's name that does not tell two machines apart ("Desktop · "). */
const GENERIC_KIND = /^(?:Desktop|Workstation|Server|Mini PC|Mini workstation)\s*·\s*/;

/**
 * A pick as its step chip shows it: the value only, without a "Kind: " lead-in, the step's name
 * (`name`) or a generic kind in front, so the part that tells it apart shows ("RTX 5090", not
 * "Desktop · RTX 50…"; "32K", not "Context 32K").
 */
export const chipText = (label, name = '') => {
  let s = String(label ?? '').replace(/^[^:]{1,16}:\s+/, '');
  const k = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (k) s = s.replace(new RegExp(`^${k}\\s*:?\\s+`, 'i'), '') || s;
  return s.replace(GENERIC_KIND, '').replace(/\s+·\s+/g, ' ');
};

/** A machine's name on its row: a generic kind ("Desktop") becomes its small line. */
export const machineName = (l1) => {
  const s = String(l1 ?? '');
  const generic = GENERIC_KIND.exec(s)?.[0] ?? '';
  return {
    name: s.slice(generic.length).replace(/\s+·\s+/g, ' '),
    kind: generic.replace(/\s*·\s*$/, ''),
  };
};
