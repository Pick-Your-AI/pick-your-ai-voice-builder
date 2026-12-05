// The one switch for non-commercial data (DATA_SOURCES.md §1b). Pick Your AI is non-commercial for
// now (owner decision, 2026-12-05), so data licensed for non-commercial use only is shown: every
// such record carries `rights: 'nc'` and its licence id. If the project goes commercial, set
// NC_ALLOWED to false: quality.js drops every record flagged 'nc' (the SWE-bench leaderboard) and
// parts.js stops loading parts.buildcores.json (BuildCores OpenDB).
export const NC_ALLOWED = true;

/** Whether a record may be shown: anything not flagged non-commercial, or 'nc' while allowed. */
export const allowed = (record, allowNc = NC_ALLOWED) => allowNc || record?.rights !== 'nc';
