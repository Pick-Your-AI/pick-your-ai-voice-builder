-- Migration number: 0001 	 2026-12-08
-- Opt-in conversation recording for training (docs/PRIVACY.md). Text only: no audio, no IP
-- address, no User-Agent string. Times are Unix milliseconds. The Worker's daily cron deletes
-- turns older than 365 days, and sessions older than that with no turns left
-- (worker/src/training.js purgeExpired).

-- One row per consenting browser: a random ID kept in its localStorage.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  -- when consent was (last) given
  created INTEGER NOT NULL,
  -- the notice version consented to (app/recording-policy.js CONSENT_VERSION)
  consent_version TEXT NOT NULL,
  -- Cloudflare's two-letter country code, or NULL
  country TEXT,
  -- phone, tablet or desktop, or NULL
  device TEXT,
  -- set when consent is withdrawn; nothing more is stored after it
  withdrawn_at INTEGER
);

CREATE INDEX IF NOT EXISTS sessions_created ON sessions (created);

-- One row per turn (and per ignored utterance, error, "That's wrong" flag or correction), already
-- scrubbed of emails, phone numbers, card numbers, IBANs and street addresses.
CREATE TABLE IF NOT EXISTS turns (
  session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  -- the question on screen when the turn was taken
  step TEXT,
  -- transcript, typed text, clicked action, or a correction's note
  input_text TEXT,
  -- speech, typed, click, correction or flag
  input_mode TEXT,
  -- the written reply and the line spoken aloud (NULL when nothing was spoken)
  reply_text TEXT,
  spoken_text TEXT,
  -- actions, engine events and the build's values before and after
  choices_json TEXT,
  -- per-stage latencies in ms (app.js timeTurn)
  timings_json TEXT,
  error TEXT,
  PRIMARY KEY (session_id, seq)
);

CREATE INDEX IF NOT EXISTS turns_ts ON turns (ts);
