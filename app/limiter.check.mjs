// The voice's limiter and level control (limiter-worklet.js, loudness.js) on synthetic audio: peaks
// at +6 dBFS come out at or under the -1 dBFS ceiling, also between samples; audio under the ceiling
// passes untouched; the level gain settles a too loud and a too quiet voice near the target.
// Run: node app/limiter.check.mjs
import assert from 'node:assert/strict';
import { CEILING_DB, PeakLimiter } from './limiter-worklet.js';
import { createLevelControl, DEFAULT_VOLUME, volumeSettings } from './loudness.js';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

const RATE = 48000;
const BLOCK = 128; // an AudioWorklet render quantum
const CEILING = 10 ** (CEILING_DB / 20);
const dB = (x) => 20 * Math.log10(x);

/** Deterministic noise in -1..1. */
function noise(seed = 1) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}

/** Runs `signal` (Float32Array) through `limiter` in render quanta; returns the output. */
function run(limiter, signal) {
  const out = new Float32Array(signal.length);
  for (let i = 0; i < signal.length; i += BLOCK) {
    const n = Math.min(BLOCK, signal.length - i);
    limiter.process([signal.subarray(i, i + n)], [out.subarray(i, i + n)], n);
  }
  return out;
}

/** True peak by 8x oversampling with a long windowed sinc (independent of the limiter's own). */
function truePeak(x) {
  const HALF = 32;
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    peak = Math.max(peak, Math.abs(x[i]));
    for (let f = 1; f < 8; f++) {
      const t = f / 8;
      let v = 0;
      for (let k = -HALF + 1; k <= HALF; k++) {
        const j = i + k;
        if (j < 0 || j >= x.length) continue;
        const d = k - t;
        v +=
          x[j] *
          (Math.sin(Math.PI * d) / (Math.PI * d)) *
          (0.5 + 0.5 * Math.cos((Math.PI * d) / HALF));
      }
      peak = Math.max(peak, Math.abs(v));
    }
  }
  return peak;
}

/** Hot speech-like audio: harmonic bursts, single-sample clicks and inter-sample peaks to +6 dBFS. */
function hotSignal() {
  const rand = noise(7);
  const x = new Float32Array(RATE); // 1 s
  for (let i = 0; i < x.length; i++) {
    const t = i / RATE;
    const syllable = Math.max(0, Math.sin(2 * Math.PI * 4 * t)) ** 2;
    x[i] =
      syllable *
      (0.9 * Math.sin(2 * Math.PI * 180 * t) +
        0.6 * Math.sin(2 * Math.PI * 360 * t + 1) +
        0.4 * Math.sin(2 * Math.PI * 1100 * t) +
        0.1 * rand());
  }
  for (const at of [9000, 21000, 33000]) x[at] = at % 2 ? 2 : -2; // clicks at +6 dBFS
  // Samples at 0.707 of a +6 dBFS fs/4 sine: the waveform peaks between them.
  for (let i = 40000; i < 40400; i++) x[i] = 2 * Math.sin((Math.PI / 2) * i + Math.PI / 4);
  return x;
}

check('peaks at +6 dBFS come out at or under -1 dBFS, sample and true peak', () => {
  const x = hotSignal();
  assert.ok(dB(Math.max(...x.map(Math.abs))) > 5.9, 'the input really peaks at +6 dBFS');
  const y = run(new PeakLimiter(RATE), x);
  const samplePeak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  // Float32 output: the ceiling itself rounds to within 1e-7 of -1 dBFS.
  assert.ok(samplePeak <= Math.fround(CEILING), `sample peak ${dB(samplePeak).toFixed(3)} dBFS`);
  const tp = truePeak(y);
  assert.ok(dB(tp) <= CEILING_DB + 0.1, `true peak ${dB(tp).toFixed(3)} dBTP`);
});

check('audio under the ceiling passes unchanged, only delayed by the lookahead', () => {
  const limiter = new PeakLimiter(RATE);
  const x = new Float32Array(RATE / 2);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE);
  const y = run(limiter, x);
  for (let i = limiter.latency; i < x.length; i++)
    assert.ok(Math.abs(y[i] - x[i - limiter.latency]) < 1e-7, `sample ${i} changed`);
});

check('the gain reaches its lowest before a click and recovers smoothly after it', () => {
  const limiter = new PeakLimiter(RATE);
  const x = new Float32Array(RATE).fill(0.25);
  const at = 6000;
  x[at] = 2;
  const y = run(limiter, x);
  const gain = (i) => y[i + limiter.latency] / x[i];
  assert.ok(gain(at) <= CEILING / 2 + 1e-6, 'the click is limited');
  let largestStep = 0;
  for (let i = at - 1000; i < at + 10000; i++)
    largestStep = Math.max(largestStep, Math.abs(gain(i + 1) - gain(i)));
  // A 7 dB dip ramped over the 5 ms lookahead: no sample-to-sample jump anywhere near the dip.
  assert.ok(largestStep < 0.01, `gain step ${largestStep.toFixed(4)}`);
  assert.ok(gain(at - 300) > 0.99, 'untouched well before the lookahead');
  assert.ok(gain(at + 0.5 * RATE * 0.08) < 0.99, 'still recovering 40 ms later (release)');
  assert.ok(gain(at + 0.45 * RATE) > 0.99, 'recovered after the release');
});

/** A voice of 1.2 s phrases and 0.4 s pauses at `level` (linear), through level gain → limiter. */
function speak(level, phrases, control, targetDb) {
  const rand = noise(3);
  const limiter = new PeakLimiter(RATE, {
    onMeter: (m) => {
      const next = control.meter(m, targetDb);
      if (next !== null) gainDb = next;
    },
  });
  let gainDb = control.gainDb;
  const loudness = [];
  const gains = [];
  let peak = 0;
  const phrase = new Float32Array(1.6 * RATE);
  const out = new Float32Array(BLOCK);
  for (let p = 0; p < phrases; p++) {
    for (let i = 0; i < phrase.length; i++) {
      const t = i / RATE;
      const voiced = t < 1.2 ? Math.max(0, Math.sin(2 * Math.PI * 3.3 * t)) ** 1.5 : 0;
      phrase[i] =
        level *
        voiced *
        (Math.sin(2 * Math.PI * 150 * t) + 0.5 * Math.sin(2 * Math.PI * 450 * t) + 0.2 * rand());
    }
    const gain = 10 ** (gainDb / 20);
    let energy = 0;
    let n = 0;
    for (let i = 0; i < phrase.length; i += BLOCK) {
      const block = phrase.subarray(i, i + BLOCK).map((v) => v * gain);
      limiter.process([block], [out], block.length);
      for (const v of block) if (v) ((energy += v * v), n++);
      for (const v of out) peak = Math.max(peak, Math.abs(v));
    }
    loudness.push(10 * Math.log10(energy / n));
    gains.push(gainDb);
  }
  return { loudness, gains, peak };
}

/** The level gain stopped moving (within one step) inside its range, the voice near the target. */
function settled({ loudness, gains }, targetDb) {
  const last = gains.slice(-10);
  assert.ok(Math.max(...last) - Math.min(...last) <= 1, `still moving: ${last}`);
  assert.ok(Math.abs(last.at(-1)) < 12, `pinned at the end of the range: ${last}`);
  for (const l of loudness.slice(-5)) assert.ok(Math.abs(l - targetDb) <= 1.5, `${l} dB`);
}

check('a voice peaking at +6 dBFS settles near the target without clipping', () => {
  const { targetDb } = volumeSettings(DEFAULT_VOLUME);
  const voice = speak(1.2, 30, createLevelControl(), targetDb);
  assert.ok(voice.peak <= Math.fround(CEILING), 'never over the ceiling');
  for (let i = 1; i < voice.gains.length; i++)
    assert.ok(voice.gains[i - 1] - voice.gains[i] <= 1, `at most 1 dB down per phrase`);
  settled(voice, targetDb);
});

check('a quiet voice is brought up to the target, slowly', () => {
  const { targetDb } = volumeSettings(DEFAULT_VOLUME);
  const voice = speak(0.12, 40, createLevelControl(), targetDb);
  for (let i = 1; i < voice.gains.length; i++)
    assert.ok(voice.gains[i] - voice.gains[i - 1] <= 0.5, `at most 0.5 dB up per phrase`);
  settled(voice, targetDb);
});

check(
  'the volume control: silent at 0, never louder after the limiter, louder by compression',
  () => {
    assert.equal(volumeSettings(0).trim, 0);
    let last = -Infinity;
    for (let v = 0; v <= 1.0001; v += 0.05) {
      const s = volumeSettings(v);
      const loudness = s.targetDb + 20 * Math.log10(s.trim);
      assert.ok(s.trim <= 1, 'the trim after the limiter only turns down');
      assert.ok(loudness >= last, `louder at ${v.toFixed(2)}`);
      last = loudness;
    }
    const loudest = volumeSettings(1);
    const normal = volumeSettings(DEFAULT_VOLUME);
    assert.ok(loudest.ratio > normal.ratio && loudest.threshold < normal.threshold);
  },
);

let failed = 0;
for (const [name, fn] of checks) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${name}\n     ${error.stack.split('\n').slice(0, 4).join('\n     ')}`);
  }
}
process.exit(failed ? 1 : 0);
