# Privacy notice: the hosted voice demo

This notice covers the public demo at **`https://voicedemo.pickyour.ai`**. The page shows the same
text under **More → Recording and privacy** (`app/recording.js`). Last changed **2026-12-08**
(consent version `2026-12-08`; a new version asks every visitor again).

## In short

- Using the demo, your voice goes to ElevenLabs to be transcribed, and the transcript goes to
  TypeSafe's Jev to be understood. This happens whatever you answer below.
- **Saving your conversation for training is opt-in.** The first time you talk or type, the demo
  asks: _Help improve the demo: save my conversation for training?_ Nothing is saved unless you
  say yes. No is the default: closing the question (Escape) counts as no.
- If you say yes, we keep the **text** of the conversation for **12 months**, then it is deleted
  automatically. **Never audio, never your IP address.**
- You can change your answer, or delete what was saved, at any time under **More → Recording and
  privacy**.

## What is saved, only after you say yes

| Saved                       | Details                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What you said or typed      | The transcript (text) of each turn, or the text you typed, or which option you clicked; for "That's wrong" corrections, your optional note                                      |
| What the demo answered      | The written reply and, separately, the line it spoke aloud                                                                                                                      |
| The screen and your choices | The question on screen, the actions and changes the demo made, and your build's choices before and after each turn                                                              |
| Timings and errors          | How long each stage took (milliseconds) and any error message                                                                                                                   |
| Anonymous session details   | A random session ID made in your browser; when you said yes and to which notice version; the country Cloudflare reports for the request (two letters); phone, tablet or desktop |
| **Not saved**               | Audio; your IP address; your browser's User-Agent string; your name, account or any login (the demo has none); anything from before you said yes or after you said no           |

Before anything is stored, emails (also spoken ones such as "name at example dot com"), phone
numbers, card-like numbers, IBANs and street addresses are replaced by placeholders such as
`[email]` (`app/recording-policy.js`). This works where they can be recognised in text; it is not
guaranteed, so please do not say or type personal details you do not want kept.

The random session ID is kept in your browser's local storage (`vb.recording`), with your answer.
It is what ties your turns together and what **Delete my data** uses. Clearing the site's storage
forgets the ID: we then cannot find your data from your browser, but you can still write to us.

## Why

To improve and train the planner (how the demo understands requests and picks components) and the
models behind it: finding misheard words, wrong answers and slow steps, and building training and
evaluation data from real conversations. The legal basis is your consent.

## How long

Up to 365 days from the first consent for a hosted recording session. Recording stops when the
session expires. A daily job removes the expired session, its country and device details, and
all of its turns. You can start a new session by choosing Yes again. Deleted data can remain in
Cloudflare D1's point-in-time recovery (Time Travel) for up to 30 days.

## Your choices

- **Say no, or change your mind:** More → Recording and privacy → _No, don't save_. Saving stops
  at once (your browser stops sending, and the server refuses further turns for your ID).
  Withdrawing also clears the hosted session's country and device details. You can still delete
  the retained turns.
- **Delete:** More → Recording and privacy → _Delete my data_ removes every turn and the consent
  record stored under your session ID (`DELETE /api/session/<id>`). After that, a new yes starts
  with a new ID.
- **Anything else** (access, a copy, deletion without the browser you used): write to the contact
  below with your session ID if you have it (More → Recording and privacy shows it).

## Who handles the data

| Processor          | What it receives                                                                                                                              | Its own retention                                                                                                                                                                                                                                                                                                                                                |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cloudflare**     | Every request to the demo (it is the network and runs the API Worker); with your yes, the saved text, in a D1 database in the EU jurisdiction | Saved text: 12 months as above. Request logs of the API Worker (Workers Logs: event name, route, status; never what you said, never your session ID) are kept for Cloudflare's log retention period (days). Cloudflare's own handling of request data (such as IP addresses at the edge): [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/) |
| **ElevenLabs**     | Your voice while the microphone is on (speech to text, Scribe realtime), and the demo's replies (text to speech)                              | Retained by default under [its privacy policy](https://elevenlabs.io/privacy-policy) to improve its services, troubleshoot and secure them; [Zero Retention Mode](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode) is an enterprise option the demo does not use                                                                             |
| **TypeSafe (Jev)** | The text of what you said or typed, with the state of your build, to work out what you meant                                                  | No fixed retention period published: kept "as long as reasonably necessary", deletion on request, zero data retention available on request; not used to train Jev ([TypeSafe help](https://help.typesafe.ai/articles/5974925716-how-is-submitted-data-used-or-retained)); processed in the United States                                                         |
| **GoDaddy**        | Requests for the page itself (HTML, scripts, images), as the web host                                                                         | Its server logs under [GoDaddy's privacy policy](https://www.godaddy.com/legal/agreements/privacy-policy)                                                                                                                                                                                                                                                        |

ElevenLabs and TypeSafe receive your voice and text to make the demo work at all, whether or not
you say yes to saving; the yes only decides whether **we** keep the text.

## Contact

**lars@pickyour.ai** <!-- TODO(legal): no other pickyour.ai contact exists in this repository or on pickyour.ai; confirm the controller's legal name, postal address and privacy contact. -->

## For maintainers

- Storage: D1 database `voicedemo-training` (binding `TRAINING_DB`, schema
  `worker/migrations/0001_training.sql`), written only by `worker/src/training.js`.
- The consent version, limits, retention and PII scrubber live in one module shared by the Worker,
  the local server and the page: `app/recording-policy.js`. Changing what is stored or why: update
  this notice and the in-app text, and bump `CONSENT_VERSION`.
- Never log turn content or session IDs; never copy rows into issues, PRs or this public
  repository (see AGENTS.md).
- Locally, `npm start` asks the same question and writes to `app/sessions/` (gitignored);
  `VOICE_RECORD_WITHOUT_CONSENT=1` records without asking, for development on your own speech.
  In that mode, **Delete this conversation** removes the current conversation file.
