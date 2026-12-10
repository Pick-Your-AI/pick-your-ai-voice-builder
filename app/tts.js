// Talk back: ElevenLabs text to speech through the local server (/api/tts), one utterance at a time;
// a reply longer than one request allows is said as consecutive parts, split between sentences.
// stop() cuts the voice immediately (barge-in). echoSources() says what the microphone may be hearing
// from the speakers right now, anchored at the current playback position, for hearing.js to drop.
// Ask it once when a speech segment starts: if nothing is playing then, the segment is not echo.
//
// Playback streams: where MediaSource takes mp3 (Chrome, Edge, Firefox) the audio starts with the
// first bytes while the rest downloads. Elsewhere (Safari, iOS), or when streaming fails before the
// audio starts, the whole mp3 is downloaded and then played. Either way it plays through one chain
// (loudness.js) that keeps the voice at a steady loudness and its peaks under -1 dBFS.
import { levelOf } from './stt.js';
import { createLevelControl, DEFAULT_VOLUME, volumeSettings } from './loudness.js';

const ECHO_TAIL_MS = 500; // a segment that starts this soon after playback ended may still be echo
const LATENCY_WORDS = 8; // the recognizer reports words some time after they were played
// Whether MediaSource takes mp3. Asked once audio has arrived, never while the page loads: the
// first media query of a fresh tab starts the browser's media stack, a long task of 50-500 ms.
let streams = null;
const streaming = () =>
  (streams ??= Boolean(globalThis.MediaSource?.isTypeSupported?.('audio/mpeg')));
const STREAM_START_MS = 2500; // no sound by then: fall back to the downloaded file
const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
const SMOOTH_S = 0.03; // volume changes glide over about this long (no zipper noise)
const LEVEL_SMOOTH_S = 0.1; // the level control's 1 dB steps, likewise

const timeout = (ms, message) =>
  new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms));

/** Most characters one /api/tts request takes (server.mjs enforces it). */
export const TTS_MAX_CHARS = 1000;

/**
 * A reply as parts of at most `max` characters, split between sentences (a sentence longer than
 * that between words), in order. Short replies are one part.
 */
export function splitSpeech(text, max = TTS_MAX_CHARS) {
  const parts = [];
  let current = '';
  const add = (piece) => {
    if (!current) current = piece;
    else if (current.length + 1 + piece.length <= max) current += ` ${piece}`;
    else {
      parts.push(current);
      current = piece;
    }
  };
  for (const sentence of String(text)
    .trim()
    .split(/(?<=[.!?…])\s+/)) {
    if (sentence.length <= max) add(sentence);
    else
      for (const word of sentence.split(/\s+/))
        for (let i = 0; i < word.length; i += max) add(word.slice(i, i + max));
  }
  if (current) parts.push(current);
  return parts;
}
export function createVoice({ onState, onError = () => {} }) {
  const audio = new Audio();
  let controller = null;
  let speaking = '';
  let queue = []; // the parts of the reply still to say after the one playing
  let recent = { text: '', until: 0 };
  let url = null;

  // Every reply plays through one chain (diagram in loudness.js): level gain, a gentle compressor,
  // makeup gain, the brick-wall limiter of limiter-worklet.js, then the volume trim. Where
  // AudioWorklet is missing, a fast hard compressor and a 1 dB margin stand in for the limiter:
  // quieter and less steady (no level control: it needs the limiter's reports, so a quiet reply is
  // not brought up), and the fastest transients can pass the compressor. The analyser for the
  // voice animation listens after the limiter. The AudioContext is made once the frame after the
  // first user gesture (or the first say()) is painted: making it is a long task (about 150 ms),
  // and the autoplay policy lets it start only after a gesture. The element is routed into the
  // chain only once the context runs, so a context the browser keeps suspended never silences the
  // voice; until then the volume control turns the element itself down.
  let chain = null; // false: no Web Audio in this browser
  let volume = DEFAULT_VOLUME;
  const levelControl = createLevelControl();

  function chainContext() {
    if (chain !== null) return chain;
    chain = false;
    if (!AudioCtx) return chain;
    try {
      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      const data = new Float32Array(analyser.fftSize);
      // `worklet` is undefined while the limiter's module loads, then whether it loaded.
      chain = { ctx, analyser, data, worklet: undefined, nodes: null };
      const loaded = ctx.audioWorklet
        ? ctx.audioWorklet.addModule('limiter-worklet.js').then(
            () => true,
            () => false,
          )
        : Promise.resolve(false);
      loaded.then((worklet) => {
        chain.worklet = worklet;
        attach();
      });
      ctx.addEventListener?.('statechange', attach);
    } catch {
      chain = false;
    }
    return chain;
  }

  const afterPaint = (fn) =>
    globalThis.requestAnimationFrame
      ? globalThis.requestAnimationFrame(() => setTimeout(fn))
      : setTimeout(fn);

  function wake() {
    if (chain && chain.ctx.state !== 'running') chain.ctx.resume().catch(() => {});
  }

  /** The limiter as `[first, last]` node: the worklet (it feeds the level control), or a stand-in. */
  function limiterNodes(ctx, level) {
    if (chain.worklet) {
      const node = new AudioWorkletNode(ctx, 'voice-limiter');
      node.port.onmessage = ({ data }) => {
        const next = levelControl.meter(data, volumeSettings(volume).targetDb);
        if (next !== null)
          level.gain.setTargetAtTime(10 ** (next / 20), ctx.currentTime, LEVEL_SMOOTH_S);
      };
      return [node, node];
    }
    const hard = ctx.createDynamicsCompressor();
    hard.threshold.value = -3;
    hard.knee.value = 0;
    hard.ratio.value = 20;
    hard.attack.value = 0;
    hard.release.value = 0.08;
    const margin = ctx.createGain();
    margin.gain.value = 10 ** (-1 / 20);
    hard.connect(margin);
    return [hard, margin];
  }

  function attach() {
    if (!chain || chain.nodes !== null || chain.worklet === undefined) return;
    const { ctx, analyser } = chain;
    if (ctx.state !== 'running') return;
    let trim = null;
    let source = null;
    try {
      trim = ctx.createGain();
      trim.connect(ctx.destination);
      const level = ctx.createGain();
      level.gain.value = 10 ** (levelControl.gainDb / 20);
      const compressor = ctx.createDynamicsCompressor();
      compressor.knee.value = 12;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.15;
      const makeup = ctx.createGain();
      const [limiterIn, limiterOut] = limiterNodes(ctx, level);
      level.connect(compressor).connect(makeup).connect(limiterIn);
      limiterOut.connect(analyser);
      limiterOut.connect(trim);
      // Last: from here on the element is heard only through the graph.
      source = ctx.createMediaElementSource(audio);
      source.connect(level);
      chain.nodes = { compressor, makeup, trim };
    } catch {
      // The voice stays audible. Not rerouted yet: the element plays as it comes, the volume
      // control turning the element itself down. Rerouted: straight to the speakers through the
      // trim alone (and the analyser).
      if (!source) {
        chain.nodes = false;
        return;
      }
      source.disconnect();
      source.connect(trim);
      source.connect(analyser);
      chain.nodes = { trim };
    }
    audio.volume = 1;
    applyVolume(0);
  }

  function applyVolume(glide = SMOOTH_S) {
    const s = volumeSettings(volume);
    if (!chain?.nodes) {
      audio.volume = s.trim;
      return;
    }
    const { compressor, makeup, trim } = chain.nodes;
    const t = chain.ctx.currentTime;
    const set = (param, value) =>
      glide ? param.setTargetAtTime(value, t, glide) : param.setValueAtTime(value, t);
    if (compressor) {
      set(compressor.threshold, s.threshold);
      set(compressor.ratio, s.ratio);
      set(makeup.gain, s.makeup);
    }
    set(trim.gain, s.trim);
  }

  /** Volume 0..1 (loudness.js): DEFAULT_VOLUME is the reference loudness; 0 is silent. */
  function setVolume(value) {
    volume = value;
    applyVolume();
  }

  function onGesture() {
    if (chain === null)
      afterPaint(() => {
        chainContext();
        wake();
      });
    else wake();
  }

  for (const type of ['pointerdown', 'keydown', 'touchend'])
    globalThis.addEventListener?.(type, onGesture, { capture: true, passive: true });
  audio.addEventListener('playing', attach);

  /** Current playback loudness 0..1 (0 when silent, paused, or no analyser is available). */
  function level() {
    if (!chain?.nodes || !speaking || audio.paused || chain.ctx.state !== 'running') return 0;
    chain.analyser.getFloatTimeDomainData(chain.data);
    let e = 0;
    for (const v of chain.data) e += v * v;
    return levelOf(Math.sqrt(e / chain.data.length));
  }

  // While streaming, the element's duration is unknown (Infinity): what is buffered so far stands
  // in for it.
  function playedWords() {
    const words = speaking.split(/\s+/);
    const { buffered } = audio;
    const duration =
      audio.duration > 0 && Number.isFinite(audio.duration)
        ? audio.duration
        : buffered.length
          ? buffered.end(buffered.length - 1)
          : 0;
    const progress = duration > 0 ? Math.min(1, audio.currentTime / duration) : 1;
    return Math.ceil(progress * words.length);
  }

  function played() {
    return speaking.split(/\s+/).slice(0, playedWords()).join(' ');
  }

  function release() {
    if (url) URL.revokeObjectURL(url);
    url = null;
  }

  function finish(text) {
    if (text) recent = { text, until: performance.now() + ECHO_TAIL_MS };
    speaking = '';
    onState('idle');
  }

  // What a stop() cut off, from the start of the sentence being spoken: "go on" resumes there.
  let unplayed = '';

  function rest() {
    const words = speaking.split(/\s+/);
    let from = audio.paused ? 0 : Math.max(0, playedWords() - 1);
    while (from > 0 && !/[.!?]$/.test(words[from - 1])) from -= 1;
    return words.slice(from).join(' ');
  }

  function stop() {
    controller?.abort();
    controller = null;
    const heardSoFar = speaking && !audio.paused ? played() : '';
    if (speaking) unplayed = [rest(), ...queue].join(' ');
    queue = [];
    audio.pause();
    release();
    if (speaking) finish(heardSoFar);
  }

  audio.addEventListener('ended', () => {
    const text = speaking;
    release();
    if (!queue.length) return finish(text);
    // The next part of the same reply: the part just heard can still echo for a moment.
    recent = { text, until: performance.now() + ECHO_TAIL_MS };
    speakPart(queue.shift()).catch((error) => {
      queue = [];
      onError(error);
    });
  });

  /** Plays `stream` through MediaSource; resolves once audio plays, the rest keeps streaming in. */
  async function playStreaming(stream) {
    const source = new MediaSource();
    url = URL.createObjectURL(source);
    audio.src = url;
    await Promise.race([
      new Promise((resolve) => source.addEventListener('sourceopen', resolve, { once: true })),
      timeout(STREAM_START_MS, 'MediaSource did not open'),
    ]);
    const buffer = source.addSourceBuffer('audio/mpeg');
    buffer.mode = 'sequence';
    const append = (chunk) =>
      new Promise((resolve, reject) => {
        const done = () => {
          buffer.removeEventListener('error', fail);
          resolve();
        };
        const fail = () => {
          buffer.removeEventListener('updateend', done);
          reject(new Error('Could not stream the speech'));
        };
        buffer.addEventListener('updateend', done, { once: true });
        buffer.addEventListener('error', fail, { once: true });
        buffer.appendBuffer(chunk);
      });
    const reader = stream.getReader();
    const pumped = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await append(value);
      }
      if (source.readyState === 'open') source.endOfStream();
    })();
    const playing = audio.play();
    try {
      // Whichever comes first: sound, a streaming failure, or nothing for too long.
      await Promise.race([
        playing,
        pumped.then(() => playing),
        timeout(STREAM_START_MS, 'Streaming speech did not start'),
      ]);
    } catch (error) {
      playing.catch(() => {});
      pumped.catch(() => {});
      reader.cancel().catch(() => {});
      throw error;
    }
    // After the start, a broken or stopped stream just ends playback where the data ends.
    pumped.catch(() => {
      if (source.readyState === 'open') source.endOfStream();
    });
  }

  /** Say a reply: its first part now, the rest as each part ends (stop() drops them). */
  async function say(text) {
    stop();
    unplayed = '';
    if (!text) return null;
    const [first, ...more] = splitSpeech(text);
    queue = more;
    return speakPart(first);
  }

  async function speakPart(text) {
    // Making the chain's AudioContext is a long task the first time (about 150 ms): made once
    // this frame is painted, still inside the gesture's activation, so the next question shows
    // first. Every use of the chain waits for it (no chain reads as no level yet).
    afterPaint(() => {
      chainContext();
      wake();
    });
    const ctl = new AbortController();
    controller = ctl;
    speaking = text;
    onState('thinking');
    // Timings in ms from the request: response headers, (when not streamed) the whole mp3
    // downloaded, audio playing; `at` is the performance.now() when playback started.
    const t0 = performance.now();
    const started = (timings) => {
      onState('speaking');
      const at = performance.now();
      return { ...timings, playing: at - t0, at };
    };
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: ctl.signal,
        redirect: 'manual',
      });
      const firstByte = performance.now() - t0;
      if (res.type === 'opaqueredirect' || res.status === 401)
        throw new Error('Session expired — reload the page to sign in again.');
      if (!res.ok) {
        // A proxy or a stub may answer in plain text: the status still says what failed.
        const why = await res.json().catch(() => ({}));
        throw new Error(why.error ?? `Text to speech failed (${res.status})`);
      }
      // The chain's AudioContext is made after the first gesture's frame is painted (speakPart,
      // above). There is audio now, so it may run: resume it where a browser holds it suspended.
      wake();
      let body = res.body;
      if (body && streaming()) {
        const [live, spare] = body.tee(); // `spare` keeps every byte for the fallback
        try {
          await playStreaming(live);
          spare.cancel().catch(() => {});
          return started({ firstByte, streamed: true });
        } catch (error) {
          if (ctl.signal.aborted) throw error;
          audio.pause();
          release();
          body = spare;
        }
      }
      const blob = await new Response(body).blob();
      const downloaded = performance.now() - t0;
      url = URL.createObjectURL(blob);
      audio.src = url;
      await audio.play();
      return started({ firstByte, downloaded, streamed: false });
    } catch (error) {
      if (error.name === 'AbortError' || ctl.signal.aborted) return null;
      speaking = '';
      onState('idle');
      throw error;
    }
  }

  function echoSources() {
    const out = [];
    if (speaking && !audio.paused)
      out.push({
        text: speaking,
        from: Math.max(0, playedWords() - LATENCY_WORDS),
        window: LATENCY_WORDS + 4,
      });
    if (performance.now() < recent.until && recent.text) {
      const n = recent.text.split(/\s+/).length;
      out.push({
        text: recent.text,
        from: Math.max(0, n - LATENCY_WORDS - 4),
        window: LATENCY_WORDS + 4,
      });
    }
    return out;
  }

  return { say, stop, echoSources, level, setVolume, unplayed: () => unplayed };
}
