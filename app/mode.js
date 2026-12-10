// The Advanced switch is a view setting, not a turn: it moves the engine's detail level silently.
// Simple is the engine's plainest detail level, advanced its fullest; "be more technical" said
// aloud lands on either side of the middle and moves the mode the same way.
export const DETAIL = { simple: 1, advanced: 5 };

/** The mode a state's detail level stands for. */
export const modeOf = (s) => ((s.detailOverride ?? DETAIL.simple) >= 3 ? 'advanced' : 'simple');

/** The same state at a mode's end of the detail range (no turn, no reply). */
export const withMode = (s, mode) => ({
  ...s,
  detailOverride: mode === 'advanced' ? DETAIL.advanced : DETAIL.simple,
});
