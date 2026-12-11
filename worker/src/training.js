// Opt-in conversation recording for training (docs/PRIVACY.md), stored as text in the D1 database
// bound as TRAINING_DB (migrations/0001_training.sql):
//   POST   /api/consent       { session, granted, version }: grant or withdraw
//   POST   /api/trace         one record from app.js, stored only for a consenting session
//   DELETE /api/session/:id   everything stored under that session ID
// Same-origin browser requests only, bodies capped, text scrubbed of PII (app/recording-policy.js)
// before every insert. Nothing here logs what was said.
import {
  CONSENT_VERSION,
  LIMITS,
  RETENTION_MS,
  countryCode,
  deviceClass,
  isSessionId,
  parseConsent,
  storedRecord,
  traceKey,
} from '../../app/recording-policy.js';

const SESSION_PATH = /^\/api\/session\/([^/]+)$/;

export function isTrainingRoute(method, pathname) {
  if (method === 'DELETE') return SESSION_PATH.test(pathname);
  return method === 'POST' && (pathname === '/api/consent' || pathname === '/api/trace');
}

/** Logs name the route, never a session ID. */
export const routeName = (pathname) =>
  SESSION_PATH.test(pathname) ? '/api/session/:id' : pathname;

// The page itself, not a script or another site: browsers send Origin on every POST and DELETE
// (index.js already refused a foreign one), and Sec-Fetch-Site when they know it.
function fromThePage(request) {
  const site = request.headers.get('sec-fetch-site');
  return Boolean(request.headers.get('origin')) && (!site || site === 'same-origin');
}

async function consented(db, session, cutoff) {
  const row = await db
    .prepare(
      'SELECT id FROM sessions WHERE id = ?1 AND consent_version = ?2 AND withdrawn_at IS NULL AND created > ?3',
    )
    .bind(session, CONSENT_VERSION, cutoff)
    .first();
  return Boolean(row);
}

async function consent(request, db, { json, readBoundedJson }) {
  const { session, granted, version } = parseConsent(
    await readBoundedJson(request, LIMITS.consentBytes),
  );
  const now = Date.now();
  if (granted) {
    const row = await db
      .prepare(
        `INSERT INTO sessions (id, created, consent_version, country, device, withdrawn_at)
         VALUES (?1, ?2, ?3, ?4, ?5, NULL)
         ON CONFLICT (id) DO UPDATE SET consent_version = excluded.consent_version,
           country = excluded.country, device = excluded.device, withdrawn_at = NULL
         WHERE sessions.created > ?6
         RETURNING created`,
      )
      .bind(
        session,
        now,
        version,
        countryCode(request.cf?.country),
        deviceClass(request.headers.get('user-agent')),
        now - RETENTION_MS,
      )
      .first();
    if (!row) return json({ error: 'Recording consent expired', expired: true }, 409);
    return json({
      ok: true,
      recording: true,
      version: CONSENT_VERSION,
      expiresAt: row.created + RETENTION_MS,
    });
  }
  await db
    .prepare(
      'UPDATE sessions SET withdrawn_at = COALESCE(withdrawn_at, ?2), country = NULL, device = NULL WHERE id = ?1',
    )
    .bind(session, now)
    .run();
  return json({ ok: true, recording: false, version: CONSENT_VERSION });
}

async function trace(request, db, { json, readBoundedJson }) {
  const record = await readBoundedJson(request, LIMITS.traceBytes);
  const { session, seq } = traceKey(record);
  const now = Date.now();
  const cutoff = now - RETENTION_MS;
  const noConsent = () =>
    json({ error: 'No recording consent for this session', consent: false }, 403);
  if (!(await consented(db, session, cutoff))) return noConsent();
  const stored = storedRecord(record);
  if (stored.kind === 'turn') {
    const r = stored.row;
    const result = await db
      .prepare(
        `INSERT INTO turns (session_id, seq, ts, step, input_text, input_mode, reply_text,
           spoken_text, choices_json, timings_json, error)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 FROM sessions
         WHERE id = ?1 AND consent_version = ?12 AND withdrawn_at IS NULL AND created > ?13
         ON CONFLICT (session_id, seq) DO NOTHING`,
      )
      .bind(
        session,
        seq,
        now,
        r.step,
        r.input_text,
        r.input_mode,
        r.reply_text,
        r.spoken_text,
        r.choices_json,
        r.timings_json,
        r.error,
        CONSENT_VERSION,
        cutoff,
      )
      .run();
    if (result.meta.changes > 0) return json({ ok: true, stored: true });
    if (!(await consented(db, session, cutoff))) return noConsent();
    return json({ error: 'This recording turn already exists', stored: false }, 409);
  }
  if (stored.kind === 'timing') {
    const result = await db
      .prepare(
        `UPDATE turns SET timings_json = ?3 WHERE session_id = ?1 AND seq = ?2
         AND EXISTS (
           SELECT 1 FROM sessions WHERE id = ?1 AND consent_version = ?4
             AND withdrawn_at IS NULL AND created > ?5
         )`,
      )
      .bind(session, stored.ref, stored.timings, CONSENT_VERSION, cutoff)
      .run();
    if (!result.meta.changes && !(await consented(db, session, cutoff))) return noConsent();
    return json({ ok: true, stored: result.meta.changes > 0 });
  }
  return json({ ok: true, stored: false });
}

// A DELETE needs no body: one over `limit` bytes (declared or streamed) is refused.
async function bodyWithin(request, limit) {
  if (Number(request.headers.get('content-length') || 0) > limit) return false;
  const reader = request.body?.getReader();
  if (!reader) return true;
  for (let total = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return true;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      return false;
    }
  }
}

async function remove(request, db, id, { json }) {
  if (!isSessionId(id)) return json({ error: 'Invalid session id' }, 400);
  if (!(await bodyWithin(request, LIMITS.removeBytes)))
    return json({ error: 'Request body too large' }, 413);
  const [turns, sessions] = await db.batch([
    db.prepare('DELETE FROM turns WHERE session_id = ?1').bind(id),
    db.prepare('DELETE FROM sessions WHERE id = ?1').bind(id),
  ]);
  return json({ ok: true, deleted: { turns: turns.meta.changes, session: sessions.meta.changes } });
}

/** One of the routes isTrainingRoute() accepts; `deps` are index.js's json and body reader. */
export async function handleTraining(request, env, pathname, deps) {
  if (!fromThePage(request)) return deps.json({ error: 'Same-origin requests only' }, 403);
  const db = env.TRAINING_DB;
  if (!db) return deps.json({ error: 'Recording is not available on this deployment' }, 503);
  if (pathname === '/api/consent') return consent(request, db, deps);
  if (pathname === '/api/trace') return trace(request, db, deps);
  return remove(request, db, SESSION_PATH.exec(pathname)[1], deps);
}

/**
 * The daily purge removes expired sessions and all their turns. Older standalone turns also
 * expire at their own cutoff. Delete turns explicitly to count them in the scheduled job.
 */
export async function purgeExpired(db, now = Date.now()) {
  const cutoff = now - RETENTION_MS;
  const [turns, sessions] = await db.batch([
    db
      .prepare(
        `DELETE FROM turns WHERE ts <= ?1
       OR session_id IN (SELECT id FROM sessions WHERE created <= ?1)`,
      )
      .bind(cutoff),
    db.prepare('DELETE FROM sessions WHERE created <= ?1').bind(cutoff),
  ]);
  return { turns: turns.meta.changes, sessions: sessions.meta.changes };
}
