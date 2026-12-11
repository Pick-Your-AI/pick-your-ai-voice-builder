// The voice's limiter and level control (limiter-worklet.js, loudness.js) on synthetic audio: peaks
// at +6 dBFS come out at or under the -1 dBTP ceiling, also between samples and near half the sample
// rate; audio under the ceiling passes untouched; the level gain settles a too loud and a too quiet
// voice near the target.
// Run: node app/limiter.check.mjs
import assert from 'node:assert/strict';
import {
  CEILING_DB,
  PeakLimiter,
  TRUE_PEAK_BAND,
  TRUE_PEAK_MARGIN_DB,
  TRUE_PEAK_PHASES,
} from './limiter-worklet.js';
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

/**
 * Runs `signal` (Float32Array) and then `latency` samples of silence through `limiter` in render
 * quanta, so all of the signal comes out; returns the output (`latency` samples late).
 */
function run(limiter, signal) {
  const input = new Float32Array(signal.length + limiter.latency);
  input.set(signal);
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += BLOCK) {
    const n = Math.min(BLOCK, input.length - i);
    limiter.process([input.subarray(i, i + n)], [out.subarray(i, i + n)], n);
  }
  return out;
}

/** Modified Bessel function of the first kind, order 0 (the Kaiser window). */
function besselI0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > 1e-12 * sum; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

// The reference: 32x oversampling, each point by a 128-tap Kaiser-windowed sinc.
const OVER = 32;
const REF_HALF = 64;
const REFERENCE = Array.from({ length: OVER - 1 }, (_, f) => {
  const c = new Float64Array(2 * REF_HALF);
  for (let k = 0; k < c.length; k++) {
    const d = k - REF_HALF + 1 - (f + 1) / OVER;
    const r = d / REF_HALF;
    c[k] =
      ((Math.sin(Math.PI * d) / (Math.PI * d)) * besselI0(8 * Math.sqrt(1 - r * r))) / besselI0(8);
  }
  return c;
});

/**
 * The most the true peak of `x` can be, independently of the limiter's detector: the reference's
 * largest reading, raised by the most a peak between two 32x points can be missed by below half
 * the sample rate (cos(pi / 64), 0.01 dB). Silence is assumed before and after `x`.
 */
function truePeak(x) {
  const padded = new Float64Array(x.length + 2 * REF_HALF);
  padded.set(x, REF_HALF);
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    peak = Math.max(peak, Math.abs(x[i]));
    // The points between x[i] and x[i + 1]; tap k is x[i + k - REF_HALF + 1].
    for (const c of REFERENCE) {
      let v = 0;
      for (let k = 0; k < c.length; k++) v += c[k] * padded[i + 1 + k];
      peak = Math.max(peak, Math.abs(v));
    }
  }
  return peak / Math.cos(Math.PI / (2 * OVER));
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

check('a full lookahead window retains the lowest live gain', () => {
  const limiter = new PeakLimiter(RATE);
  for (let n = 0; n <= limiter.window; n += 1) limiter.nextGain(0.1 + n / 1000);
  assert.equal(limiter.minSize, limiter.window);
  assert.equal(limiter.minValues[limiter.minHead], 0.101);
  assert.ok(Math.abs(limiter.released - (0.1 + 0.001 * limiter.releaseCoef)) < 1e-12);
});

check('peaks at +6 dBFS come out at or under -1 dBFS, sample and true peak', () => {
  const x = hotSignal();
  assert.ok(dB(Math.max(...x.map(Math.abs))) > 5.9, 'the input really peaks at +6 dBFS');
  const y = run(new PeakLimiter(RATE), x);
  const samplePeak = y.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  // Float32 output: the ceiling itself rounds to within 1e-7 of -1 dBFS.
  assert.ok(samplePeak <= Math.fround(CEILING), `sample peak ${dB(samplePeak).toFixed(3)} dBFS`);
  const tp = truePeak(y);
  assert.ok(dB(tp) <= CEILING_DB, `true peak ${dB(tp).toFixed(3)} dBTP`);
});

check(
  'near half the sample rate the true peak stays at or under -1 dBTP, wherever it falls',
  () => {
    // +6 dBFS steady tones (with a 3-point detector 12 kHz came out at +0.01 dBTP) over a sweep of
    // phases, and 1 ms bursts, a few large peaks that can land midway between two 4x points, over a
    // sweep of positions within a sample.
    const signals = [];
    const fade = 0.005 * RATE;
    for (const f of [0.25, 0.375, 0.42, TRUE_PEAK_BAND])
      for (let p = 0; p < 8; p++) {
        const x = new Float32Array(0.03 * RATE);
        for (let i = 0; i < x.length; i++)
          x[i] =
            2 *
            Math.min(1, i / fade, (x.length - 1 - i) / fade) ** 2 *
            Math.sin(2 * Math.PI * f * i + (p / 8) * Math.PI);
        signals.push([`${f * RATE} Hz tone, phase ${p}/8 pi`, x]);
      }
    for (const f of [0.38, 0.4])
      for (let q = 0; q < 16; q++) {
        const x = new Float32Array(1024);
        const center = 500 + q / 16;
        for (let i = 0; i < x.length; i++) {
          const d = (i - center) / (0.001 * RATE);
          if (Math.abs(d) < 0.5)
            x[i] = 2 * Math.cos(Math.PI * d) ** 2 * Math.cos(2 * Math.PI * f * (i - center));
        }
        signals.push([`${f * RATE} Hz burst, peak at +${q}/16`, x]);
      }
    for (const [name, x] of signals) {
      const y = run(new PeakLimiter(RATE), x);
      const tp = truePeak(y);
      assert.ok(dB(tp) <= CEILING_DB, `${name}: true peak ${dB(tp).toFixed(3)} dBTP`);
    }
  },
);

check('the true-peak margin covers what 4x oversampling can miss, up to TRUE_PEAK_BAND', () => {
  // A sine of frequency f peaking at `at` (0..1 of the way from one sample to the next), read only
  // at the two 4x points either side of its peak; the worst reading over f and `at`.
  const half = TRUE_PEAK_PHASES[0].length / 2;
  let worst = 1;
  for (let s = 1; s <= 180; s++) {
    const w = 2 * Math.PI * TRUE_PEAK_BAND * (s / 180);
    // Each point's response to e^(i w t) about its sample: the sample itself, then the phases.
    const points = [[1, 0]];
    for (const c of TRUE_PEAK_PHASES) {
      let re = 0;
      let im = 0;
      c.forEach((v, k) => {
        re += v * Math.cos(w * (k - half + 1));
        im += v * Math.sin(w * (k - half + 1));
      });
      points.push([re, im]);
    }
    for (let at = 0; at < 1; at += 1 / 128) {
      let reading = 0;
      for (let g = Math.floor(at * 4); g <= Math.floor(at * 4) + 1; g++) {
        const [re, im] = points[g % 4];
        const a = w * (Math.floor(g / 4) - at); // the sine cos(w (t - at)) at the point's sample
        reading = Math.max(reading, Math.abs(Math.cos(a) * re - Math.sin(a) * im));
      }
      worst = Math.min(worst, reading);
    }
  }
  assert.ok(-dB(worst) <= TRUE_PEAK_MARGIN_DB, `reads up to ${(-dB(worst)).toFixed(3)} dB low`);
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
