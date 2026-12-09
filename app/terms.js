// Jargon a newcomer may not know ("est.", "tok/s", "GGUF", "4-bit", "context", "KV cache", engine
// names …), shown as a term: a word with a dotted underline that is a button. Tapping, clicking
// or Enter opens its plain explanation (knowledge.json `short`) in a small popover, with a way on
// to the full Explain panel. One affordance everywhere: the result, the reply, the gauge, and a
// question's "Words used here" line for terms inside its options (an option is a button itself).
import { entryOf } from './knowledge.js';
import { onLateData } from './late-data.js';

const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
  );

// [pattern, knowledge id]; the more specific first (a K-quant before "4-bit", MLX before Metal).
const RULES = [
  [String.raw`UD-Q\d\w*`, 'unsloth_dynamic'],
  [String.raw`IQ\d_\w+`, 'i_quants'],
  [String.raw`Q8_0`, 'q8_0'],
  [String.raw`Q\d_K(?:_[A-Z]{1,2})?`, 'k_quants'],
  [String.raw`GGUF`, 'gguf'],
  [String.raw`safetensors`, 'safetensors'],
  [String.raw`NVFP4`, 'nvfp4'],
  [String.raw`FP8`, 'fp8'],
  [String.raw`BF16|FP16|F16`, 'full_precision'],
  [String.raw`\d{1,2}-bit`, 'quantization'],
  [String.raw`KV[- ]cache`, 'kv_cache'],
  [String.raw`context(?: window)?`, 'context_window'],
  [String.raw`(?:4|8|16|32|64|128|256|512)K`, 'context_window'],
  [String.raw`tok/s`, 'tokens_per_second'],
  [String.raw`tokens`, 'tokens'],
  [String.raw`est\.`, 'estimate'],
  [String.raw`unified memory`, 'unified_memory'],
  [String.raw`VRAM`, 'vram'],
  [String.raw`(?:spills? (?:in)?to|in) (?:system )?RAM`, 'system_ram_offload'],
  [String.raw`GB/s`, 'memory_bandwidth'],
  [String.raw`llama\.cpp|llama-server`, 'llama_cpp'],
  [String.raw`Ollama`, 'ollama'],
  [String.raw`LM Studio`, 'lm_studio'],
  [String.raw`vLLM`, 'vllm'],
  [String.raw`mlx-lm|MLX`, 'mlx'],
  [String.raw`CUDA`, 'cuda'],
  [String.raw`Metal`, 'metal'],
  [String.raw`ROCm`, 'rocm'],
  [String.raw`Vulkan`, 'vulkan'],
  [String.raw`(?<=-)A\d+B`, 'active_parameters'],
  [String.raw`MoE`, 'mixture_of_experts'],
  [String.raw`PCIe`, 'pcie'],
  [String.raw`NVLink`, 'nvlink'],
  [String.raw`PUE`, 'pue'],
  [String.raw`colocation`, 'colocation'],
  [String.raw`BAA`, 'baa'],
  [String.raw`HIPAA`, 'hipaa_cloud'],
  [String.raw`SOC 2`, 'soc2'],
  [String.raw`TTFT`, 'ttft'],
  [String.raw`GDPR`, 'gdpr_processor'],
  [String.raw`DPA|data processing agreement`, 'dpa'],
  [String.raw`single sign-on|SSO`, 'sso'],
  [String.raw`SCIM|user provisioning`, 'scim'],
  [String.raw`audit logs?`, 'audit_logs'],
  [String.raw`retention controls`, 'retention_controls'],
  [String.raw`FedRAMP(?: Moderate)?`, 'fedramp'],
  [String.raw`open[- ]weights?`, 'open_weights'],
];

// Every rule names a concept (knowledge.check.mjs): the rules are not filtered on knowledge.json,
// which the page has only after the first question (late-data.js).
export const TERM_IDS = RULES.map(([, id]) => id);
const IDS = TERM_IDS;
// One pass over a text: each alternative is a group, so the matching group names the term. A
// term stands alone (no letter or digit glued to it), except "est." whose dot ends it. The guards
// sit once around the alternation (a position inside a word fails at once); a failed lookahead
// still backtracks into the next alternative, as with a guard on each.
const RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}_])(?:${RULES.map(([p]) => `(${p})`).join('|')})(?![\p{L}\p{N}_])`,
  'gu',
);

// Characters drawn where an underline runs (a low line): a term holding one has its underline
// drawn under them (rail.css .term-low), or the dots would read as them and hide them (Q4_K_M).
const LOW = /[_\u2017\uFF3F]/;

/** One term: a button with a dotted underline that opens the explanation of `id`. */
export function termHtml(text, id, cls = '') {
  const all = [cls, LOW.test(text) ? 'term-low' : ''].filter(Boolean).join(' ');
  return `<button type="button" class="term${all ? ` ${all}` : ''}" data-term="${esc(id)}" aria-haspopup="dialog" aria-expanded="false">${esc(text)}</button>`;
}

// The rail asks for the same texts on every fit: each text is scanned once (the latest kept).
const FOUND = new Map();
const FOUND_MAX = 64;

/** The terms in `text`, in order, each once: [knowledge id, the words as written]. */
export function termsIn(text) {
  const s = String(text);
  let pairs = FOUND.get(s);
  if (!pairs) {
    const found = new Map();
    for (const m of s.matchAll(RE)) {
      const id = IDS[m.slice(1).findIndex(Boolean)];
      if (!found.has(id)) found.set(id, m[0]);
    }
    pairs = [...found];
    if (FOUND.size >= FOUND_MAX) FOUND.delete(FOUND.keys().next().value);
    FOUND.set(s, pairs);
  }
  return pairs.map((p) => [...p]);
}

/**
 * `text` as HTML (escaped) with its terms as buttons. `seen`: ids already shown as a term nearby
 * (a summary's earlier rows); each is underlined once there, and added.
 */
export function termify(text, seen = new Set()) {
  const s = String(text ?? '');
  let out = '';
  let at = 0;
  for (const m of s.matchAll(RE)) {
    const id = IDS[m.slice(1).findIndex(Boolean)];
    if (seen.has(id)) continue;
    seen.add(id);
    const end = m.index + m[0].length;
    const before = s.slice(at, m.index);
    // A term keeps the punctuation after it on its line (a term is a button, so a line could
    // break between them and leave "." alone on the next), and a term in brackets keeps them:
    // "(est.)" never breaks (rail.css .term-nobr).
    const open = before.endsWith('(') && s[end] === ')' ? 1 : 0;
    const close = open + (/^[.,;:!?]+/.exec(s.slice(end + open))?.[0].length ?? 0);
    if (close) {
      out += `${esc(before.slice(0, before.length - open))}<span class="term-nobr">${open ? '(' : ''}${termHtml(m[0], id)}${esc(s.slice(end, end + close))}</span>`;
      at = end + close;
    } else {
      out += esc(before) + termHtml(m[0], id);
      at = end;
    }
  }
  return out + esc(s.slice(at));
}

/**
 * A row of terms ("Words used here: tok/s · est."), for words inside controls, each as written
 * there; '' when none. `terms`: termsIn's pairs.
 */
export function termsLine(terms, label = 'Words used here:') {
  if (!terms.length) return '';
  return (
    `<p class="terms-line"><span class="terms-k">${esc(label)}</span> ` +
    terms.map(([id, words]) => termHtml(words, id)).join('<span aria-hidden="true"> · </span>') +
    `</p>`
  );
}

/**
 * The popover every term opens (once per page). `onMore(id, term)`: open the full Explain panel
 * (`term`: the term it was opened from, for focus to go back to when that panel closes).
 * Escape, a tap outside or the term again closes it; focus returns to the term.
 */
export function installTerms({ onMore }) {
  const pop = document.createElement('div');
  pop.className = 'term-pop';
  pop.setAttribute('role', 'dialog');
  pop.hidden = true;
  pop.tabIndex = -1;
  document.body.append(pop);
  let from = null;

  function close({ focus = true } = {}) {
    if (pop.hidden) return;
    pop.hidden = true;
    from?.setAttribute('aria-expanded', 'false');
    if (focus && from?.isConnected) from.focus({ preventScroll: true });
    from = null;
  }
  function open(btn) {
    const e = entryOf(btn.dataset.term);
    // Tapped before knowledge.json is in (late-data.js): it opens once that is in.
    if (!e) return void onLateData(() => btn.isConnected && open(btn));
    if (from && from !== btn) from.setAttribute('aria-expanded', 'false');
    from = btn;
    btn.setAttribute('aria-expanded', 'true');
    const tid = 'term-pop-t';
    pop.setAttribute('aria-labelledby', tid);
    pop.innerHTML =
      `<p class="term-pop-t" id="${tid}">${esc(e.title)}</p>` +
      `<p class="term-pop-s">${esc(e.short)}</p>` +
      `<div class="term-pop-a"><button type="button" class="term-more" data-more="${esc(e.id)}">More about ${esc(e.title)}</button>` +
      `<button type="button" class="term-x">Close</button></div>`;
    pop.hidden = false;
    // Under the term, else above it; inside the window.
    const r = btn.getBoundingClientRect();
    const w = pop.offsetWidth;
    const h = pop.offsetHeight;
    const left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    const top = r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - h - 8);
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.focus({ preventScroll: true });
  }

  document.addEventListener(
    'click',
    (ev) => {
      const t = ev.target instanceof Element ? ev.target : null;
      const btn = t?.closest('.term[data-term]');
      if (btn) {
        ev.preventDefault();
        ev.stopPropagation();
        if (from === btn && !pop.hidden) close();
        else open(btn);
        return;
      }
      const more = t?.closest('.term-more');
      if (more) {
        // The term goes with it: the Explain panel hands focus back to it on Close (S2).
        const term = from;
        close({ focus: false });
        onMore(more.dataset.more, term);
        return;
      }
      if (t?.closest('.term-x')) return close();
      if (!pop.hidden && !pop.contains(t)) close({ focus: false });
    },
    true,
  );
  pop.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      close();
    }
  });
  // Focus leaving the popover (Tab past its buttons) closes it.
  pop.addEventListener('focusout', (ev) => {
    if (!pop.contains(ev.relatedTarget)) close({ focus: false });
  });
  addEventListener('resize', () => close({ focus: false }), { passive: true });
}
