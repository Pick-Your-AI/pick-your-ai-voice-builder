// Opt-in conversation recording for training (docs/PRIVACY.md), the page's side. The first time
// the visitor talks or types, one question: "Help improve the demo: save my conversation for
// training?", Yes and No side by side, neither preselected, nothing saved until Yes. The answer and
// a random session ID stay in this browser (localStorage `vb.recording`); More → Recording and
// privacy changes the answer, deletes what was saved and shows the notice. No takes effect at once.
// app.js hands every trace record to send(); nothing reaches /api/trace without a yes.
import { CONSENT_VERSION, newSessionId, newTraceSequence } from './recording-policy.js';

const KEY = 'vb.recording';
const NOTICE_URL =
  'https://github.com/Pick-Your-AI/pick-your-ai-voice-builder/blob/main/docs/PRIVACY.md';
const CONTACT = 'lars@pickyour.ai';

const NOTICE = `
  <p><b>What is saved.</b> Only after you say yes: the text of what you say or type (the transcript,
  never the audio), the written and spoken replies, the question on screen and the choices you
  make, with timings and errors. With it, the country Cloudflare reports and whether you use a
  phone, tablet or desktop. No IP address, no name, no account: a random ID kept in this browser
  ties your turns together.</p>
  <p><b>Why.</b> To improve and train the planner and the models behind it.</p>
  <p><b>Cleaned first.</b> Emails, phone numbers, card and bank account numbers and street
  addresses are removed from the text before it is stored, where they can be recognised.</p>
  <p><b>How long.</b> On the hosted demo, up to 12 months from when you first said yes for that
  session. The session and its recorded turns are then deleted automatically.</p>
  <p><b>Your choice.</b> No changes nothing else about the demo. You can change your answer here at
  any time: No stops saving at once, and Delete my data removes everything saved under your
  ID.</p>
  <p><b>Who handles it.</b> Cloudflare (hosting, and the saved text, kept in the EU). Whatever you
  answer, the demo itself sends your voice to ElevenLabs for speech to text and its replies to
  ElevenLabs to be spoken, and what you say to TypeSafe's Jev model to be understood; each keeps
  data under its own terms.</p>
  <p>Full notice: <a href="${NOTICE_URL}" target="_blank" rel="noopener">privacy notice</a>.
  Questions or requests: <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>`;

function load() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * `config()`: app.js's current config; its `recording` is 'opt-in' (ask), true (the local-dev
 * override: always record) or false (this deployment stores nothing). `conversationId()` names
 * the current local recording file. `onChange` runs after the answer changes; `onError(message)`
 * shows a failure.
 */
export function createRecording({
  config,
  conversationId,
  onChange = () => {},
  onError = () => {},
}) {
  let saved = load(); // { id, choice: 'yes' | 'no', version, expiresAt }
  let asking = null; // the pending ready() promise while the question is open
  let choosing = null; // the choice whose server request is still pending
  let dialog = null;
  let opener = null;
  const turnSeq = new Map(); // `${conversation}#${turn}` → seq of its stored turn

  const mode = () => config().recording;
  const deletionId = () => (mode() === true ? conversationId() : saved.id);
  function store(next) {
    saved = next;
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      // Storage unavailable (private mode or quota): the answer holds for this tab only.
    }
    onChange();
  }
  const expired = () => Number.isFinite(saved.expiresAt) && saved.expiresAt <= Date.now();
  const answered = () =>
    saved.version === CONSENT_VERSION &&
    Boolean(saved.choice) &&
    (saved.choice === 'no' || !expired());
  const allowed = () =>
    mode() === true || (mode() === 'opt-in' && answered() && saved.choice === 'yes');

  async function request(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  async function grant(choice) {
    const grantFor = (id) =>
      request('POST', '/api/consent', {
        session: id,
        granted: true,
        version: CONSENT_VERSION,
      });
    let id = expired() ? newSessionId() : (saved.id ?? newSessionId());
    let result;
    try {
      result = await grantFor(id);
      if (!choice.cancelled && result.status === 409 && result.data.expired === true) {
        id = newSessionId();
        result = await grantFor(id);
      }
    } catch (error) {
      if (!choice.cancelled) throw error;
    }
    if (choice.cancelled) {
      const withdrawal = await request('POST', '/api/consent', { session: id, granted: false });
      if (!withdrawal.ok)
        throw new Error(withdrawal.data.error ?? 'Could not withdraw the cancelled consent');
      return;
    }
    const { ok, data } = result;
    if (!ok) throw new Error(data.error ?? 'Could not turn recording on');
    if (id !== saved.id) turnSeq.clear();
    store({ id, choice: 'yes', version: CONSENT_VERSION, expiresAt: data.expiresAt ?? null });
  }

  // No: recorded locally first, so nothing more is sent from this moment; then the server stops
  // accepting this ID even from another tab.
  async function withdraw() {
    const wasOn = saved.choice === 'yes' && saved.id;
    store({ ...saved, choice: 'no', version: CONSENT_VERSION });
    if (wasOn)
      await request('POST', '/api/consent', { session: saved.id, granted: false }).catch(() => {});
  }

  async function deleteData() {
    const id = deletionId();
    if (!id) return { turns: 0 };
    const local = mode() === true;
    const path = `/api/session/${encodeURIComponent(id)}${local ? '?conversation=1' : ''}`;
    const { ok, status, data } = await request('DELETE', path);
    if (!ok && status !== 404) throw new Error(data.error ?? `Delete failed (${status})`);
    if (!local) store({ choice: 'no', version: CONSENT_VERSION });
    turnSeq.clear();
    return data.deleted ?? { turns: 0 };
  }

  /** Stamp each tab's trace independently and retain the matching turn ID for timings. */
  function stamp(record) {
    if (mode() === true || !saved.id || saved.choice !== 'yes') return record;
    const seq = newTraceSequence();
    const key = `${record.session}#${record.turn}`;
    if (record.type === 'turn') turnSeq.set(key, seq);
    const ref = record.type === 'turn' ? undefined : turnSeq.get(key);
    return { ...record, sid: saved.id, seq, ...(ref ? { ref } : {}) };
  }

  /** Send one trace record if recording is allowed; resolves true once the server stored it. */
  async function send(record) {
    if (!allowed()) return false;
    const trace = stamp(record);
    const { ok, status, data } = await request('POST', '/api/trace', trace);
    if (status === 403 && data.consent === false) {
      // The server no longer holds this consent (deleted, expired, withdrawn elsewhere): ask again.
      if (trace.sid === saved.id) store({ ...saved, choice: null });
      return false;
    }
    if (!ok) throw new Error(data.error ?? `/api/trace failed (${status})`);
    return data.stored !== false;
  }

  // ---------- the dialog: the first question, and More → Recording and privacy ----------
  function build() {
    dialog = document.createElement('dialog');
    dialog.id = 'recording';
    dialog.className = 'rec';
    dialog.setAttribute('aria-labelledby', 'rec-title');
    dialog.setAttribute('aria-describedby', 'rec-lead');
    dialog.innerHTML = `
      <h2 id="rec-title" class="rec-title" tabindex="-1" autofocus></h2>
      <p id="rec-lead" class="rec-lead"></p>
      <p class="rec-state" role="status"></p>
      <p class="rec-id"></p>
      <div class="rec-choice" role="group" aria-labelledby="rec-lead">
        <button type="button" data-choice="yes">Yes, save it</button>
        <button type="button" data-choice="no">No, don't save</button>
      </div>
      <details class="rec-notice"><summary>Privacy notice: what is saved and why</summary>${NOTICE}</details>
      <div class="rec-manage">
        <button type="button" data-act="delete">Delete my data</button>
        <button type="button" data-act="close">Close</button>
      </div>`;
    document.body.append(dialog);
    dialog.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.dataset.choice) choose(button.dataset.choice === 'yes');
      else if (button.dataset.act === 'delete') remove();
      else if (button.dataset.act === 'close') close();
    });
    // Escape: in the first question it is the same as No (nothing is saved without a yes).
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      if (dialog.dataset.view === 'ask') choose(false);
      else close();
    });
  }
  const q = (sel) => dialog.querySelector(sel);
  const say = (text) => (q('.rec-state').textContent = text);

  function render(view) {
    dialog.dataset.view = view;
    const settings = view === 'settings';
    q('#rec-title').textContent = settings ? 'Recording and privacy' : 'Help improve the demo';
    q('#rec-lead').textContent = settings
      ? 'Save my conversation for training (text only, kept 12 months):'
      : 'Save my conversation for training? Only the text, never audio or your IP address, kept for 12 months. You can change this or delete it later under More.';
    for (const b of dialog.querySelectorAll('[data-choice]')) {
      if (settings && mode() === 'opt-in')
        b.setAttribute(
          'aria-pressed',
          String(answered() && (b.dataset.choice === 'yes') === (saved.choice === 'yes')),
        );
      else b.removeAttribute('aria-pressed');
      b.disabled = Boolean(choosing) || (settings && mode() !== 'opt-in');
    }
    q('.rec-manage').hidden = !settings;
    // The ID a deletion or access request by email can name.
    const id = deletionId();
    const local = mode() === true;
    const idLabel = local ? 'conversation' : 'session';
    q('.rec-id').textContent = settings && id ? `Your ${idLabel} ID: ${id}` : '';
    const deleteButton = q('[data-act="delete"]');
    deleteButton.textContent = local ? 'Delete this conversation' : 'Delete my data';
    deleteButton.disabled = Boolean(choosing) || !id;
    if (settings)
      say(
        mode() === true
          ? 'Local development: every conversation is recorded (VOICE_RECORD_WITHOUT_CONSENT).'
          : mode() !== 'opt-in'
            ? 'This deployment does not save conversations.'
            : allowed()
              ? 'On: your conversation is being saved for training.'
              : 'Off: nothing is being saved.',
      );
    else say('');
  }

  function open(view) {
    if (!dialog) build();
    opener = document.activeElement;
    render(view);
    q('.rec-notice').open = false;
    if (!dialog.open) dialog.showModal();
    q('#rec-title').focus();
  }

  function close() {
    dialog.close();
    // The More menu item that opened it is hidden again: back to the More button.
    const back = opener?.isConnected && opener.offsetParent !== null ? opener : null;
    (back ?? document.getElementById('more-tools'))?.focus();
    opener = null;
  }

  function finishQuestion() {
    close();
    const done = asking;
    asking = null;
    done?.resolve();
  }

  function cancelGrant() {
    choosing.cancelled = true;
    if (dialog.open && dialog.dataset.view === 'ask') finishQuestion();
  }

  async function choose(yes) {
    const view = dialog.dataset.view;
    if (choosing) {
      if (!yes && choosing.yes && !choosing.cancelled && view === 'ask') {
        store({ ...saved, choice: 'no', version: CONSENT_VERSION });
        cancelGrant();
      }
      return;
    }
    const choice = { yes, cancelled: false };
    choosing = choice;
    const wasOn = allowed();
    const buttons = dialog.querySelectorAll('button');
    buttons.forEach((b) => (b.disabled = true));
    try {
      if (yes) await grant(choice);
      else await withdraw();
    } catch (error) {
      onError(error.message);
      if (view === 'ask' && !choice.cancelled) store({ ...saved, choice: null });
    } finally {
      choosing = null;
      buttons.forEach((b) => (b.disabled = false));
    }
    if (choice.cancelled) {
      if (dialog.open) render(dialog.dataset.view);
      return;
    }
    if (view === 'ask') {
      finishQuestion();
      return;
    }
    render('settings');
    if (wasOn && !yes && saved.id) {
      say('Off: nothing more is saved. Delete what was already saved?');
      q('[data-act="delete"]').focus();
    }
  }

  async function remove() {
    const button = q('[data-act="delete"]');
    button.disabled = true;
    try {
      const deleted = await deleteData();
      render('settings');
      const count = deleted.turns ?? 0;
      const plural = count === 1 ? '' : 's';
      say(
        mode() === true
          ? `Deleted: ${count} saved record${plural}. Local development saves each new turn.`
          : `Deleted: ${count} saved turn${plural} and your session ID. Recording is off.`,
      );
    } catch (error) {
      button.disabled = false;
      say(`Could not delete: ${error.message}. Try again, or write to ${CONTACT}.`);
    }
  }

  document.getElementById('recording-settings')?.addEventListener('click', () => open('settings'));
  addEventListener('storage', (event) => {
    if (event.key !== KEY && event.key !== null) return;
    const updated = load();
    if (updated.id !== saved.id) turnSeq.clear();
    saved = updated;
    if (updated.choice === 'no' && choosing?.yes && !choosing.cancelled) cancelGrant();
    onChange();
  });

  return {
    allowed,
    send,
    /** Resolves once recording is decided: asks the first question when it is still open. */
    ready() {
      if (mode() !== 'opt-in' || answered()) return Promise.resolve();
      if (!asking) {
        let resolve;
        asking = new Promise((r) => (resolve = r));
        asking.resolve = resolve;
        open('ask');
      }
      return asking;
    },
    /** One line for the diagnostics drawer. */
    status(conversation) {
      if (mode() === true)
        return `Recording this conversation to app/sessions/${conversation}.jsonl`;
      if (mode() !== 'opt-in') return 'This deployment does not save conversations.';
      return allowed()
        ? 'Saving this conversation for training (More → Recording and privacy).'
        : 'Not saving this conversation (More → Recording and privacy).';
    },
  };
}
