// Navigation said in a few words, read without Jev: reopen a step ("change the machine", "go back
// to the model", "back"), turn a page of options ("more", "next", "previous") and the mode
// ("advanced", "simpler"). Only a whole short utterance counts, so a sentence that also makes a
// choice ("change the machine to a 5090") still goes to Jev. The words are data
// (phrasebook.json `nav.*`, `step.words.*`, `step.name.*`).
import { phrases } from './domain.js';

/** A phrasebook list ("a|b|c") as lower-case alternatives. */
const words = (key) =>
  phrases.has(key)
    ? phrases
        .say(key)
        .toLowerCase()
        .split('|')
        .map((w) => w.trim())
        .filter(Boolean)
    : [];

/** Lower case, punctuation gone, filler words ("please", "the", "can you") dropped. */
function bare(text) {
  let t = ` ${String(text ?? '')
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
  const fillers = words('nav.filler').sort((a, b) => b.length - a.length);
  for (let before = ''; before !== t;) {
    before = t;
    for (const f of fillers) t = t.replaceAll(` ${f} `, ' ');
  }
  return t.trim();
}

/** The names a step answers to: its words and its short name. */
const namesOf = (slot) => [...words(`step.words.${slot}`), ...words(`step.name.${slot}`)];

/**
 * What a short utterance asks of the navigation, or null when it is not one (Jev reads it).
 * `steps`: the step bar's slots in order (the decisions so far, then the question on screen); a
 * step name that fits several ("model": the family and the model) means the latest of them.
 * @returns {{type:'revisit', slot:string} | {type:'back'} | {type:'page', delta:number} |
 *   {type:'mode', mode:'simple'|'advanced'} | null}
 */
export function navCommand(text, steps = []) {
  const t = bare(text);
  if (!t) return null;
  const is = (key) => words(key).includes(t);
  if (is('nav.cue.advanced')) return { type: 'mode', mode: 'advanced' };
  if (is('nav.cue.simple')) return { type: 'mode', mode: 'simple' };
  if (is('nav.cue.back')) return { type: 'back' };
  if (is('nav.cue.next_page')) return { type: 'page', delta: 1 };
  if (is('nav.cue.prev_page')) return { type: 'page', delta: -1 };
  const cues = words('nav.cue.revisit').sort((a, b) => b.length - a.length);
  for (const cue of cues) {
    if (!t.startsWith(`${cue} `)) continue;
    const rest = t.slice(cue.length + 1).trim();
    const slot = steps.findLast((s) => namesOf(s).includes(rest));
    if (slot) return { type: 'revisit', slot };
  }
  return null;
}

/**
 * The step "back" reopens: the decision before the one reopened (`now` among `decided`), else
 * the latest decision; null when nothing is decided yet.
 */
export function previousStep(decided, now) {
  const i = decided.indexOf(now);
  if (i > 0) return decided[i - 1];
  if (i === 0) return null;
  return decided.at(-1) ?? null;
}
