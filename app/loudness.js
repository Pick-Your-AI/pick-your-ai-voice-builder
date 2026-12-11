// How loud the voice is (tts.js builds the chain these numbers drive):
//
//   <audio> → level gain → compressor → makeup gain → limiter (limiter-worklet.js) → volume trim
//   → speakers
//
// volumeSettings: what the volume control sets. Up to the default it only turns the voice down,
// after the limiter. Above the default it makes the voice louder by compressing harder (lower
// threshold, higher ratio) and adding makeup gain in front of the limiter, so the peaks never go
// over the limiter's ceiling however loud it is set: the loudest setting is about 4 dB louder and
// denser, not clipped.
//
// createLevelControl: the slow part. After every phrase it moves the level gain toward the target
// loudness by at most 1 dB down or 0.5 dB up (up only when the limiter barely worked), and down
// by 1 dB when the limiter took off more than 3 dB for a quarter of the phrase, so loud replies
// settle without spikes and quiet ones are not lost. Loudness is the RMS level at the limiter's
// input over the phrase's speech, close to the short-term LUFS of a voice.

/** The volume control's starting position: the voice at the reference loudness. */
export const DEFAULT_VOLUME = 0.7;
const REFERENCE_DB = -16; // target loudness at the default volume (dBFS RMS of speech, about LUFS)
const MAX_BOOST_DB = 4; // loudest setting: this much over the reference, by compression
// The compressor adds makeup gain of its own (Web Audio's DynamicsCompressorNode). With it,
// ElevenLabs speech (-19 to -23 dBFS RMS as it arrives) still comes out 2 to 4 dB under the
// reference: measured in Chrome on real replies. This much more puts it there before the level
// control has heard a phrase.
const MAKEUP_DB = 3;

const dB = (power) => 10 * Math.log10(power);

/**
 * The chain's settings for a volume 0..1: `trim` (linear, after the limiter; 0 is silent),
 * the compressor's `threshold` (dB) and `ratio`, `makeup` (linear, before the limiter) and the
 * loudness the level control aims at (`targetDb`).
 */
export function volumeSettings(volume) {
  const v = Math.min(1, Math.max(0, volume));
  const boost =
    v > DEFAULT_VOLUME ? ((v - DEFAULT_VOLUME) / (1 - DEFAULT_VOLUME)) * MAX_BOOST_DB : 0;
  const targetDb = REFERENCE_DB + boost;
  return {
    trim: v < DEFAULT_VOLUME ? (v / DEFAULT_VOLUME) ** 2 : 1,
    threshold: -18 - 1.5 * boost,
    ratio: 3 + 0.75 * boost,
    makeup: 10 ** ((MAKEUP_DB + boost) / 20),
    targetDb,
  };
}

const GATE_DB = -50; // quieter than this at the limiter's input is a pause
const PAUSE_S = 0.25; // a pause this long ends a phrase
const LONGEST_PHRASE_S = 3; // speech without such a pause is judged at least this often
const SHORTEST_PHRASE_S = 0.3; // shorter phrases are not judged
const HARD_LIMITING_DB = 3; // the limiter working hard: more gain reduction than this
const STEP_DOWN_DB = 1;
const STEP_UP_DB = 0.5;
const DEADBAND_DB = 1; // closer than this to the target is close enough (no hunting)
const RANGE_DB = 12;

const freshPhrase = () => ({ seconds: 0, energy: 0, hard: 0, limited: 0 });

/** The level gain in dB, moved once per phrase from the limiter's meter reports. */
export function createLevelControl({ gainDb = 0 } = {}) {
  let gain = gainDb;
  let phrase = freshPhrase();
  let pause = 0;

  function judge(targetDb) {
    const p = phrase;
    phrase = freshPhrase();
    pause = 0;
    if (p.seconds < SHORTEST_PHRASE_S) return null;
    let step;
    if (p.hard / p.seconds >= 0.25) step = -STEP_DOWN_DB;
    else {
      const error = targetDb - dB(p.energy / p.seconds);
      // Up only with headroom: the limiter barely touched this phrase.
      const up = p.limited / p.seconds < 0.1 ? STEP_UP_DB : 0;
      step = Math.abs(error) < DEADBAND_DB ? 0 : Math.max(-STEP_DOWN_DB, Math.min(up, error));
    }
    const next = Math.max(-RANGE_DB, Math.min(RANGE_DB, gain + step));
    if (next === gain) return null;
    gain = next;
    return gain;
  }

  return {
    get gainDb() {
      return gain;
    },
    /**
     * One limiter meter report (limiter-worklet.js) and the current target loudness: the new
     * level gain in dB when this ends a phrase and moves it, else null.
     */
    meter({ seconds, inMs, minGain }, targetDb) {
      if (!inMs || dB(inMs) < GATE_DB) {
        pause += seconds;
        return pause >= PAUSE_S ? judge(targetDb) : null;
      }
      pause = 0;
      phrase.seconds += seconds;
      phrase.energy += inMs * seconds;
      const reduction = -20 * Math.log10(minGain);
      if (reduction > HARD_LIMITING_DB) phrase.hard += seconds;
      if (reduction > 0.1) phrase.limited += seconds;
      return phrase.seconds >= LONGEST_PHRASE_S ? judge(targetDb) : null;
    },
  };
}
