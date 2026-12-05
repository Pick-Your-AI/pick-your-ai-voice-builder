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
