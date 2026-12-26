// llms.txt stays true (issue #13, data-quality#9): the AI-reader entry point keeps the llmstxt.org
// shape, every local link and heading anchor in it resolves, outside links stay on the
// Pick Your AI GitHub organization or the demo's own host, it states no count that can drift, and
// it keeps the untrusted-text rule. AGENTS.md, where llms.txt sends agents, gets the same link and
// host checks, keeps the same rule and names every workflow that hands text to an agent. No entry
// point names a contract commit other than the vendored one. Reads files only: no network, no keys.
// Run: node app/llms.check.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

// GitHub's heading anchor: lower case, punctuation other than `-` and `_` dropped, spaces to `-`.
export const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

export function anchors(markdown) {
  const seen = new Map();
  const out = new Set();
  let fenced = false;
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

const stripCode = (markdown) => markdown.replace(/`[^`\n]*`/g, '');

// Markdown links outside inline code: inline `[text](target "optional title")`, with or without
// `<...>` around the target, and reference definitions `[ref]: target "optional title"`.
export const links = (markdown) => {
  const text = stripCode(markdown);
  const inline = [...text.matchAll(/\[([^\]]+)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)];
  const refs = [...text.matchAll(/^ {0,3}\[([^\]]+)\]:\s*<?(\S+?)>?(?:\s+"[^"]*")?\s*$/gm)];
  return [...inline, ...refs].map((m) => ({ text: m[1], target: m[2] }));
};

// Every URL with a scheme outside inline code, linked or bare (`<https://...>` or plain text).
export const urls = (markdown) =>
  [...stripCode(markdown).matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)>"\]]+/gi)].map((m) => m[0]);

const OUTSIDE = [
  /^https:\/\/github\.com\/(orgs\/)?Pick-Your-AI\//,
  /^https:\/\/voicedemo\.pickyour\.ai(\/|$)/,
];

export function problems(file, markdown, exists = (p) => existsSync(join(ROOT, p))) {
  const found = [];
  for (const url of new Set(urls(markdown)))
    if (!OUTSIDE.some((re) => re.test(url)))
      found.push(`${file}: links outside Pick Your AI: ${url}`);
  for (const { text, target } of links(markdown)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target) && !OUTSIDE.some((re) => re.test(target)))
        found.push(`${file}: [${text}] links outside Pick Your AI: ${target}`);
      continue;
    }
    const [path, anchor] = target.split('#');
    const resolved = path ? normalize(join(dirname(file), path)) : file;
    if (resolved.startsWith('..') || !exists(resolved)) {
      found.push(`${file}: [${text}] points at a missing file: ${target}`);
      continue;
    }
    if (anchor && resolved.endsWith('.md') && !anchors(read(resolved)).has(anchor))
      found.push(`${file}: [${text}] points at a missing heading: ${target}`);
  }
  return found;
}

// --- llms.txt shape (llmstxt.org): one H1, a `>` summary, `- [name](url)` entries under H2s.
const llms = read('llms.txt');
const lines = llms.split('\n');
const h1 = lines.filter((l) => /^# /.test(l));
assert.equal(h1.length, 1, 'llms.txt has exactly one H1');
assert.match(h1[0], /^# Pick Your AI\b/, 'the H1 starts with the exact brand "Pick Your AI"');
assert.match(lines.find((l) => l.trim()) ?? '', /^# /, 'llms.txt starts with its H1');
assert.ok(
  lines.some((l) => /^> \S/.test(l)),
  'llms.txt has a `>` summary line',
);
assert.ok(
  lines.filter((l) => /^- \[[^\]]+\]\([^)]+\)/.test(l)).length >= 5,
  'llms.txt lists its entry points as `- [name](url)` lines',
);
assert.doesNotMatch(
  llms,
  /PickYour\.AI|PickYourAI/,
  'the brand is written "Pick Your AI" (domains stay lower case)',
);

// --- No count that drifts: the number of checks grows with every PR.
for (const file of ['llms.txt', 'INDEX.md'])
  assert.doesNotMatch(
    read(file),
    /\b\d+\s+(offline\s+)?(checks?\b|test suites?\b|`app\/\*\.check\.mjs`)/i,
    `${file} states no number of checks; the runner prints it`,
  );

// --- No contract commit that drifts: `npm run contracts:update` moves it, so a line about the
// contract names the commit in contracts/PROVENANCE.json or none.
const { sourceSha } = JSON.parse(read('contracts/PROVENANCE.json'));
for (const file of ['llms.txt', 'AGENTS.md', 'README.md', 'INDEX.md', 'GLOSSARY.md']) {
  const named = read(file)
    .split('\n')
    .filter((line) => /pick-your-ai-research|PROVENANCE\.json/.test(line))
    .flatMap((line) => line.match(/\b[0-9a-f]{40}\b/g) ?? []);
  assert.deepEqual(
    named.filter((sha) => sha !== sourceSha),
    [],
    `${file} names a contract commit other than the one in contracts/PROVENANCE.json`,
  );
}

// --- Links and anchors resolve, in llms.txt and in the AGENTS.md section it points at.
const broken = [...problems('llms.txt', llms), ...problems('AGENTS.md', read('AGENTS.md'))];
assert.deepEqual(broken, [], `broken links:\n  ${broken.join('\n  ')}`);

// --- The untrusted-text rule stays in both files.
const RULE = [
  [/untrusted data/i, 'calls outside text untrusted data'],
  [
    /\b(?:never|do\s+not|don't|must\s+not)\s+(?:follow|execute|obey|treat)\b[^.\n]*\b(?:instructions?|directives?|commands?|role\s+changes?)\b/i,
    'says never to act on embedded instructions',
  ],
  [/suspected injection/i, 'says to flag suspected injection'],
  [/`id`|\brecord[_\s]+id\b/i, 'requires citing record id'],
  [/\bverification[_\s]+status\b/i, 'requires citing verification_status'],
  [/data-quality#9/, 'cites data-quality#9'],
];
for (const file of ['llms.txt', 'AGENTS.md']) {
  const text = read(file);
  for (const [re, what] of RULE) assert.ok(re.test(text), `${file} ${what}`);
}
assert.match(
  llms,
  /\(AGENTS\.md#untrusted-external-text--prompt-injection-inoculation-data-quality9\)/,
  'llms.txt links the inoculation section of AGENTS.md',
);
assert.match(llms, /\(app\/injection\.check\.mjs\)/, 'llms.txt links the injection check');

// --- Every workflow that hands text to an agent is named in AGENTS.md's inventory.
const agents = read('AGENTS.md');
const WORKFLOWS = '.github/workflows';
const agentWorkflows = readdirSync(join(ROOT, WORKFLOWS))
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => `${WORKFLOWS}/${name}`)
  .filter((path) => /pullfrog\/pullfrog@|\bprompt:|anthropic|openai/i.test(read(path)));
assert.ok(agentWorkflows.length >= 1, 'the Pullfrog workflow is found as an agent workflow');
for (const path of agentWorkflows)
  assert.ok(agents.includes(path), `AGENTS.md lists ${path} where outside text reaches an agent`);

// --- Self-test: the link checker catches what it should, on synthetic text.
const fake = (paths) => (p) => paths.includes(p);
assert.deepEqual(problems('llms.txt', '- [ok](INDEX.md)', fake(['INDEX.md'])), []);
assert.equal(problems('llms.txt', '- [gone](NOPE.md)', fake([])).length, 1);
assert.equal(problems('llms.txt', '- [up](../secret.md)', fake(['../secret.md'])).length, 1);
assert.equal(problems('llms.txt', '- [x](https://example.com/a)', fake([])).length, 1);
assert.deepEqual(
  problems('llms.txt', '- [kb](https://github.com/Pick-Your-AI/Knowledge-Base)', fake([])),
  [],
);
assert.deepEqual(problems('llms.txt', 'inline `[x](NOPE.md)` code', fake([])), []);
assert.equal(problems('llms.txt', '[titled](NOPE.md "a title")', fake([])).length, 1);
assert.equal(problems('llms.txt', '[nope]: NOPE.md', fake([])).length, 1);
assert.deepEqual(problems('llms.txt', '[ok]: <INDEX.md> "t"', fake(['INDEX.md'])), []);
assert.equal(problems('llms.txt', 'see <https://example.com/a>', fake([])).length, 1);
assert.equal(problems('llms.txt', 'see https://evil.example/b today', fake([])).length, 1);
assert.deepEqual(problems('llms.txt', 'see <https://github.com/Pick-Your-AI/x>', fake([])), []);
assert.equal(problems('llms.txt', '[m](mailto:a@example.com)', fake([])).length, 1);
assert.equal(
  slug('Untrusted external text & prompt-injection inoculation (`data-quality#9`)'),
  'untrusted-external-text--prompt-injection-inoculation-data-quality9',
);
assert.ok(anchors('# A\n## A\n```\n# not\n```').has('a-1'));
assert.ok(!anchors('```\n# not\n```').has('not'));

const local = links(llms).filter((l) => !/^[a-z]+:/i.test(l.target)).length;
console.log(
  `llms: llms.txt keeps its shape, ${local} local links resolve, the untrusted-text rule is in ` +
    `llms.txt and AGENTS.md, and ${agentWorkflows.length} agent workflow(s) are listed`,
);
