// Session recording: one JSON line per turn in app/sessions/<session>.jsonl on the machine running
// the server (server.mjs). Two switches decide it: the server's VOICE_DEMO_RECORD (on unless it
// says off; the local demo records) and the visitor's "Record this session" in the More menu.

/** The visitor's choice in localStorage: "0" when turned off. */
export const RECORD_KEY = 'vb.record';

/** VOICE_DEMO_RECORD as the server reads it: on unless it is "0", "false", "off" or "no". */
export const recordFlag = (value) => !/^\s*(0|false|off|no)\s*$/i.test(value ?? '');

/** The visitor's stored choice: on unless they turned it off. */
export const visitorRecords = (stored) => stored !== '0';

/** A turn is sent to /api/trace only when the server records and the visitor has not opted out. */
export const records = (server, visitor) => server === true && visitor === true;

/** The relative path of a session's file, as the server writes it. */
export const sessionFile = (session) => `app/sessions/${session}.jsonl`;

/** The one-line notice shown the first time a turn is recorded: what is stored, and where. */
export const recordNotice = (session) =>
  `Recording on: what you say, type or tap, the build before and after, and each reply are saved on this computer in ${sessionFile(session)}. Turn it off under More › Record this session.`;

/** The Diagnostics line about recording; `failed` is the last save error, if any. */
export function recordStatus({ server, visitor, session, failed = null }) {
  if (!server) return 'Recording off on this server (VOICE_DEMO_RECORD): nothing is saved.';
  if (!visitor) return 'Recording off (More › Record this session): nothing is saved.';
  const on = `Recording this conversation to ${sessionFile(session)}`;
  return failed ? `${on}. The last save failed: ${failed}` : on;
}

/**
 * The page's record(entry): sends it with `post` only while `on()` holds, so with recording off
 * nothing is ever sent. Resolves true once stored, false when the save failed (`onFailed` gets
 * the error), null when recording is off. `onFirstTurn` runs once, after the first stored turn.
 */
export function createRecorder({ post, on, onFailed, onFirstTurn }) {
  let told = false;
  return (entry) => {
    if (!on()) return Promise.resolve(null);
    return post(entry).then(
      () => {
        if (entry.type === 'turn' && !told) {
          told = true;
          onFirstTurn(entry);
        }
        return true;
      },
      (error) => {
        onFailed(error);
        return false;
      },
    );
  };
}
