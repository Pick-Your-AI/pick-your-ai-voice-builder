// The local server's side of opt-in recording (server.mjs): the same consent rules and PII
// scrubber as the hosted Worker (recording-policy.js), on files in the gitignored sessions folder.
//   consent.json            session ID → { version, created, device, withdrawnAt }
//   <conversation>.jsonl    one scrubbed JSON line per record, as eval.mjs reads them
// `withoutConsent` is the local-dev override (VOICE_RECORD_WITHOUT_CONSENT=1): every record is
// kept, as before opt-in existed.
import { appendFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CONSENT_VERSION,
  RETENTION_MS,
  deviceClass,
  isSessionId,
  parseConsent,
  scrubDeep,
  traceKey,
} from './recording-policy.js';

// Conversation files from the original local recorder used this timestamp as their name.
const LEGACY_CONVERSATION = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

function httpError(status, message, fields) {
  const error = Object.assign(new Error(message), { status }, fields);
  if (fields) error.body = { error: message, ...fields };
  return error;
}

function isFresh(entry, now) {
  return Boolean(
    entry &&
    typeof entry === 'object' &&
    !Array.isArray(entry) &&
    Number.isFinite(entry.created) &&
    entry.created > now - RETENTION_MS,
  );
}

export function createRecordingStore({ dir, withoutConsent = false }) {
  const consentFile = join(dir, 'consent.json');
  // One write at a time: consent, traces and deletions read-modify-write the same files.
  let queue = Promise.resolve();
  const serial = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  };

  async function consents() {
    try {
      return JSON.parse(await readFile(consentFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }
  async function writeConsents(all) {
    await mkdir(dir, { recursive: true });
    await writeFile(consentFile, `${JSON.stringify(all, null, 2)}\n`);
  }
  async function consented(id, now = Date.now()) {
    const all = await consents();
    const c = Object.hasOwn(all, id) ? all[id] : null;
    return Boolean(c && c.withdrawnAt == null && c.version === CONSENT_VERSION && isFresh(c, now));
  }

  return {
    /** What /api/config reports: true with the override, otherwise 'opt-in'. */
    recording: withoutConsent ? true : 'opt-in',

    consent: (body, { userAgent } = {}) =>
      serial(async () => {
        const { session, granted, version } = parseConsent(body);
        const now = Date.now();
        const all = await consents();
        const hasSession = Object.hasOwn(all, session);
        const existing = hasSession ? all[session] : null;
        if (granted) {
          if (hasSession && !isFresh(existing, now))
            throw httpError(409, 'Recording consent expired', { expired: true });
          const created = hasSession ? existing.created : now;
          all[session] = {
            version,
            created,
            device: deviceClass(userAgent),
            withdrawnAt: null,
          };
          await writeConsents(all);
          return {
            ok: true,
            recording: true,
            version: CONSENT_VERSION,
            expiresAt: created + RETENTION_MS,
          };
        }
        if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
          existing.withdrawnAt ??= now;
          existing.device = null;
          await writeConsents(all);
        }
        return { ok: true, recording: false, version: CONSENT_VERSION };
      }),

    trace: (record) =>
      serial(async () => {
        if (!/^[\w-]{1,64}$/.test(record?.session ?? ''))
          throw httpError(400, 'Invalid session id');
        const sid = withoutConsent ? null : traceKey(record).session;
        const now = Date.now();
        if (sid && !(await consented(sid, now)))
          throw httpError(403, 'No recording consent for this session', { consent: false });
        await mkdir(dir, { recursive: true });
        const stored = scrubDeep({ ...record, savedAt: new Date(now).toISOString() });
        // Keep the validated key used by remove(), even if its digits look like a phone number.
        if (sid) stored.sid = sid;
        const line = JSON.stringify(stored);
        await appendFile(join(dir, `${record.session}.jsonl`), `${line}\n`);
        return { ok: true, stored: true };
      }),

    /** Every line recorded under session ID `id`, and its consent entry. */
    remove: (id) =>
      serial(async () => {
        if (!isSessionId(id)) throw httpError(400, 'Invalid session id');
        let turns = 0;
        let files = [];
        try {
          files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        for (const f of files) {
          const path = join(dir, f);
          const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean);
          const keep = lines.filter((l) => {
            try {
              return JSON.parse(l).sid !== id;
            } catch {
              return true;
            }
          });
          if (keep.length === lines.length) continue;
          turns += lines.length - keep.length;
          if (keep.length) await writeFile(path, `${keep.join('\n')}\n`);
          else await unlink(path);
        }
        const all = await consents();
        const session = Object.hasOwn(all, id) ? 1 : 0;
        if (session) {
          delete all[id];
          await writeConsents(all);
        }
        return { ok: true, deleted: { turns, session } };
      }),

    /** Local override records belong to the conversation file. */
    removeConversation: (id) =>
      serial(async () => {
        if (!withoutConsent) throw httpError(403, 'Local development recording is off');
        if (!isSessionId(id) && !LEGACY_CONVERSATION.test(id))
          throw httpError(400, 'Invalid conversation id');
        const path = join(dir, `${id}.jsonl`);
        let turns = 0;
        try {
          turns = (await readFile(path, 'utf8')).split('\n').filter(Boolean).length;
          await unlink(path);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        return { ok: true, deleted: { turns, session: 0 } };
      }),
  };
}
