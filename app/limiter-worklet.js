// AudioWorklet: the last stage of the voice (tts.js), a lookahead brick-wall peak limiter. Nothing
// it outputs goes above the ceiling (-1 dBTP, true peak) for content up to TRUE_PEAK_BAND of the
// sample rate: a 4x oversampled true-peak detector reads each sample and three points between it
// and the next, a margin covers what 4x can miss, the gain reaches its lowest value before the peak
// arrives (5 ms lookahead) and recovers over about 80 ms, without steps. About 50 ms at a time it
// reports what it did, for the slow level control in loudness.js.
//
// PeakLimiter is plain DSP with no Web Audio in it (limiter.check.mjs runs it in Node); the
// processor below registers only inside an AudioWorkletGlobalScope.

export const CEILING_DB = -1;
const LOOKAHEAD_S = 0.005;
const RELEASE_S = 0.08;
const METER_S = 0.05;
const QUIET_REPORTS = 10; // about half a second: longer than the pauses loudness.js waits for

// True peaks, in the manner of ITU-R BS.1770 (Annex 2): 4x oversampling by a polyphase FIR. Each
// sample is one point; the points 1/4, 2/4 and 3/4 of the way to the next sample are interpolated by
// a Kaiser-windowed sinc over the TAPS samples around them (one phase each, unity gain at DC).
// A peak can still fall between two of those points: for content up to TRUE_PEAK_BAND of the sample
// rate (19.8 kHz at 44.1 kHz, 21.6 kHz at 48 kHz) the reading is at most TRUE_PEAK_MARGIN_DB low (a
// sine at the band edge peaking midway between two points: cos(pi * 0.45 / 4) = -0.55 dB, with the
// kernel's ripple), so the limiter acts on the reading raised by that much. Above the band (nothing a
// voice has; at half the sample rate the samples no longer fix the peak at all) it reads low.
const TAPS = 32;
const HALF = TAPS / 2;
const KAISER_BETA = 4;
export const TRUE_PEAK_BAND = 0.45;
export const TRUE_PEAK_MARGIN_DB = 0.56;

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

/** The interpolation phases at 1/4, 2/4 and 3/4 of the way from tap HALF - 1 to tap HALF. */
export const TRUE_PEAK_PHASES = [0.25, 0.5, 0.75].map((frac) => {
  const c = new Float64Array(TAPS);
  let sum = 0;
  for (let k = 0; k < TAPS; k++) {
    const d = k - HALF + 1 - frac; // distance from the point to the tap's sample
    const r = d / HALF;
    const window = besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / besselI0(KAISER_BETA);
    c[k] = (Math.sin(Math.PI * d) / (Math.PI * d)) * window;
    sum += c[k];
  }
  return c.map((v) => v / sum);
});
const [P1, P2, P3] = TRUE_PEAK_PHASES;

/**
 * Largest magnitude of the 4x points from hist[at + HALF - 1] to hist[at + HALF] (both included).
 * `hist` holds the last TAPS samples twice in a row, so hist[at .. at + TAPS - 1] is all of them,
 * oldest first.
 */
function intervalPeak(hist, at) {
  let a = 0;
  let b = 0;
  let c = 0;
  for (let k = 0; k < TAPS; k++) {
    const x = hist[at + k];
    a += P1[k] * x;
    b += P2[k] * x;
    c += P3[k] * x;
  }
  return Math.max(
    Math.abs(hist[at + HALF - 1]),
    Math.abs(hist[at + HALF]),
    Math.abs(a),
    Math.abs(b),
    Math.abs(c),
  );
}

/** One meter report: limiter input and output over the last ~50 ms. */
const emptyMeter = () => ({ frames: 0, inPeak: 0, inSum: 0, outSum: 0, minGain: 1 });

export class PeakLimiter {
  /**
   * @param {number} sampleRate
   * @param {{ ceilingDb?: number, lookahead?: number, release?: number,
   *   onMeter?: (meter: { seconds: number, inPeak: number, inMs: number, outMs: number,
   *   minGain: number }) => void }} [options]
   *   Meter values are linear: the input's true peak (the 4x reading, without the margin), mean
   *   squares and the lowest gain applied. Digital silence is reported (zero `inMs`) for about half
   *   a second, then not until sound returns.
   */
  constructor(sampleRate, options = {}) {
    this.ceiling = 10 ** ((options.ceilingDb ?? CEILING_DB) / 20);
    this.margin = 10 ** (TRUE_PEAK_MARGIN_DB / 20);
    this.window = Math.max(1, Math.round((options.lookahead ?? LOOKAHEAD_S) * sampleRate));
    this.releaseCoef = 1 - Math.exp(-1 / ((options.release ?? RELEASE_S) * sampleRate));
    this.meterFrames = Math.round(METER_S * sampleRate);
    this.sampleRate = sampleRate;
    this.onMeter = options.onMeter ?? null;
    // Every sample leaves HALF (detection) + window - 1 (hold and smoothing) samples late.
    this.latency = HALF + this.window - 1;
    this.channels = [];
    this.lastInterval = 0;
    // Sliding minimum of the gain each sample needs, over `window` samples (monotonic queue).
    this.minValues = new Float64Array(this.window);
    this.minIndex = new Float64Array(this.window);
    this.minHead = 0;
    this.minSize = 0;
    this.count = 0;
    this.released = 1;
    // Moving average of the released gain over `window` samples: a ramp down that ends at the peak.
    this.box = new Float64Array(this.window).fill(1);
    this.boxAt = 0;
    this.boxSum = this.window;
    this.meter = emptyMeter();
    this.quiet = QUIET_REPORTS; // nothing to say about the silence before the first sound
  }

  channel(i) {
    this.channels[i] ??= {
      hist: new Float64Array(2 * TAPS),
      delay: new Float64Array(this.latency + 1),
    };
    return this.channels[i];
  }

  /** The gain the sample at the detector needs (at most 1), through hold, release and ramp. */
  nextGain(needed) {
    const { window, minValues, minIndex } = this;
    const n = this.count++;
    if (this.minSize && minIndex[this.minHead] <= n - window) {
      this.minHead = (this.minHead + 1) % window;
      this.minSize--;
    }
    while (this.minSize && minValues[(this.minHead + this.minSize - 1) % window] >= needed)
      this.minSize--;
    const tail = (this.minHead + this.minSize) % window;
    minValues[tail] = needed;
    minIndex[tail] = n;
    this.minSize++;
    const held = minValues[this.minHead];
    // Down at once (the ramp below smooths it), back up over RELEASE_S; never above `held`.
    this.released =
      held < this.released ? held : this.released + (held - this.released) * this.releaseCoef;
    this.boxSum += this.released - this.box[this.boxAt];
    this.box[this.boxAt] = this.released;
    this.boxAt = (this.boxAt + 1) % window;
    if (this.boxAt === 0) this.boxSum = this.box.reduce((a, b) => a + b, 0); // no float drift
    return this.boxSum / window;
  }

  /**
   * Limits `frames` samples of every channel in `inputs` (Float32Array each) into `outputs`, all
   * channels with the same gain. Output lags input by `latency` samples.
   */
  process(inputs, outputs, frames = inputs[0]?.length ?? 0) {
    const n = Math.min(inputs.length, outputs.length);
    if (!n) return;
    const { ceiling, margin, latency, meter } = this;
    const states = [];
    for (let c = 0; c < n; c++) states.push(this.channel(c));
    const at = this.count % TAPS; // ring position for this block's first sample
    const slot = this.count % (latency + 1);
    for (let i = 0; i < frames; i++) {
      const pos = (at + i) % TAPS;
      const dpos = (slot + i) % (latency + 1);
      // Detector: the peak between the samples HALF and HALF - 1 back, either side of the sample.
      let interval = 0;
      for (let c = 0; c < n; c++) {
        const x = inputs[c][i];
        const s = states[c];
        s.hist[pos] = x;
        s.hist[pos + TAPS] = x;
        s.delay[dpos] = x;
        meter.inSum += x * x;
        const p = intervalPeak(s.hist, pos + 1);
        if (p > interval) interval = p;
      }
      const peak = Math.max(interval, this.lastInterval);
      this.lastInterval = interval;
      if (peak > meter.inPeak) meter.inPeak = peak;
      const bound = peak * margin; // the most the true peak can be
      const gain = this.nextGain(bound > ceiling ? ceiling / bound : 1);
      if (gain < meter.minGain) meter.minGain = gain;
      const from = (dpos + 1) % (latency + 1); // `latency` samples ago
      for (let c = 0; c < n; c++) {
        let y = states[c].delay[from] * gain;
        // Float rounding only: the gain already keeps every sample at or under the ceiling.
        if (y > ceiling) y = ceiling;
        else if (y < -ceiling) y = -ceiling;
        outputs[c][i] = y;
        meter.outSum += y * y;
      }
    }
    meter.frames += frames;
    if (meter.frames >= this.meterFrames) this.flush(n);
  }

  flush(channels) {
    const { meter } = this;
    this.meter = emptyMeter();
    // Digital silence is reported for its first QUIET_REPORTS windows (pauses between phrases),
    // then no more until sound comes back (paused, between replies).
    this.quiet = meter.inSum ? 0 : this.quiet + 1;
    if (!this.onMeter || this.quiet > QUIET_REPORTS) return;
    const samples = meter.frames * channels;
    this.onMeter({
      seconds: meter.frames / this.sampleRate,
      inPeak: meter.inPeak,
      inMs: meter.inSum / samples,
      outMs: meter.outSum / samples,
      minGain: meter.minGain,
    });
  }
}

if (typeof registerProcessor === 'function')
  registerProcessor(
    'voice-limiter',
    class extends AudioWorkletProcessor {
      constructor() {
        super();
        // `sampleRate` is a global of the AudioWorkletGlobalScope.
        this.limiter = new PeakLimiter(sampleRate, {
          onMeter: (meter) => this.port.postMessage(meter),
        });
      }

      process([input], [output]) {
        if (input?.length) this.limiter.process(input, output);
        return true;
      }
    },
  );
