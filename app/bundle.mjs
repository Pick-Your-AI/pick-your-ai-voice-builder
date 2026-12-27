// The page's bundles, built from the browser modules (esbuild): app.js with everything it imports,
// the cloud and engine workers, and app.css with the stylesheets it imports.
// Minified, dynamic imports split into hashed chunks loaded when asked for. JSON data stays out of
// the code: each file is served on its own (/data/<name>-<hash>.json) and parsed by the JSON parser
// as it arrives (see dataModules). app/server.mjs builds them in memory and rebuilds whenever a
// source changes; scripts/build-dist.mjs builds them once into dist/ for the static host. Both
// serve index.html as pageOf makes it. The sources stay the modules the Node checks import.
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';
import { lateData } from './late-data.js';

const ENTRY_POINTS = ['app.js', 'cloud.worker.js', 'engine.worker.js', 'app.css'];

// Start-up in short tasks: every module of the page ends by yielding to the event loop (a
// top-level await), so evaluating the bundle (parsing its data, deriving its tables) runs as many
// short tasks the page can paint and answer input between, not one long one. scheduler.yield()
// resumes ahead of other queued tasks; a message-channel hop where it is missing (no 4 ms timer
// clamping). Only the bundle does this; the sources the Node checks import are untouched.
const YIELD =
  '\n;await (globalThis.scheduler?.yield?.() ?? new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }));\n';

const hashOf = (text) => createHash('sha1').update(text).digest('base64url').slice(0, 10);

// The files the opening counts (cloud-census.js censusOf), by input path as the build names them.
const CENSUS_FILES = {
  catalog: 'catalog.json',
  plans: 'offers/plans.json',
  api: 'offers/api.json',
  endpoints: 'offers/endpoints.json',
  rentals: 'offers/rentals.json',
  onprem: 'offers/onprem.json',
};
const esc = (s) => s.replace(/[&<>]/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt' }[c]};`);

/**
 * The opening the page paints before any script runs (pageOf puts it in index.html): the cloud's
 * first frame as a poster (cloud.js posterSvg) and its caption (cloud-census.js cloudCaption with
 * nothing decided), both counted from this build's data, so they say what the page will. The two
 * modules are imported afresh whenever their source changes. Null while a file is missing.
 */
async function openingOf(dir, data) {
  const files = Object.entries(CENSUS_FILES).map(([key, input]) => [key, data.get(input)?.text]);
  if (files.some(([, text]) => text == null)) return null;
  const modules = ['cloud.js', 'cloud-census.js'];
  const v = hashOf(
    (await Promise.all(modules.map((m) => readFile(join(dir, m), 'utf8')))).join(''),
  );
  const [{ posterSvg }, { censusOf, cloudCaption }] = await Promise.all(
    modules.map((m) => import(`${pathToFileURL(join(dir, m)).href}?v=${v}`)),
  );
  const census = censusOf(Object.fromEntries(files.map(([key, text]) => [key, JSON.parse(text)])));
  const { head, parts } = cloudCaption({}, null, '', census);
  return {
    poster: posterSvg(census),
    caption: `<p class="cloud-caption is-opening" aria-hidden="true"><b>${esc(head)}</b><span>${esc(parts.join(' · '))}</span></p>`,
  };
}

/**
 * JSON modules as data, out of the code: a module's value is its file's text parsed by JSON.parse
 * when the module runs (the same values), not a string literal V8 scans with the code. The data
 * the first view reads comes as one file (firstData: one request, one compression window, so it
 * packs as tightly as inside the code), fetched by the boot script before any code runs
 * (`globalThis.__vbData(input)`); the data the first question does without (LATE_DATA) is a
 * holder filled once the late file is in (`globalThis.__vbLate`, late-data.js); any other JSON (a
 * chunk loaded later) fetches its own file, /data/<name>-<hash>.json. `files` collects
 * { text, url } by input path (as the metafile names them).
 */
function dataModules(dir, files) {
  return {
    name: 'json-data',
    setup(build) {
      build.onLoad({ filter: /\.json$/ }, async (args) => {
        const text = JSON.stringify(JSON.parse(await readFile(args.path, 'utf8')));
        const input = relative(dir, args.path).split(sep).join('/');
        const url = `/data/${basename(args.path, '.json')}-${hashOf(text)}.json`;
        files.set(input, { text, url });
        const k = JSON.stringify(input);
        const u = JSON.stringify(url);
        return {
          contents: `export default ${LATE_DATA.has(input) ? `globalThis.__vbLate?.hold(${k}) ?? ` : ''}await (globalThis.__vbData?.(${k}) ?? fetch(${u}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(\`\${r.status} \${r.url}\`)))));${YIELD}`,
          loader: 'js',
        };
      });
    },
  };
}

/**
 * The first view's data as one file (the texts of `inputs` back to back) and the boot code that
 * starts it: `globalThis.__vbData(input)` is a promise of that input's value (its slice parsed
 * when its module asks), undefined for data not in the file. `globalThis.__vbFirst`
 * ({ spans, text: a promise of the file }) lets the page hand the same text to the engine worker.
 */
function firstData(inputs, files) {
  const { url, body, spans } = packed('first', inputs, files);
  const code = `{const s=${JSON.stringify(spans)};const t=fetch(${JSON.stringify(url)}).then((r)=>r.ok?r.text():Promise.reject(new Error(r.status+' '+r.url)));globalThis.__vbFirst={spans:s,text:t};globalThis.__vbData=(p)=>Object.hasOwn(s,p)?t.then((d)=>JSON.parse(d.slice(s[p][0],s[p][1]))):undefined;}`;
  return { url, body, code };
}
/** Inputs' texts back to back as one file: its URL, body and each input's [start, end]. */
function packed(name, inputs, files) {
  const spans = {};
  let at = 0;
  for (const input of inputs) spans[input] = [at, (at += files.get(input).text.length)];
  const text = inputs.map((input) => files.get(input).text).join('');
  return { url: `/data/${name}-${hashOf(text)}.txt`, body: Buffer.from(text), spans };
}

/**
 * The data the first question does without (late-data.js): fetched as one file once it is usable
 * (app.js), never in the first file. Its modules make their tables from it once it is in.
 */
export const LATE_DATA = new Set([
  'knowledge.json',
  'quality.json',
  'measured.json',
  'offers/models-dev.json',
  'offers/team-admin.json',
  'offers/compliance.json',
  'offers/facility.json',
  'offers/checklists.json',
  'offers/colo.json',
  'offers/price-history.json',
]);
/**
 * The late data as one file, and the boot code that makes its runtime (`globalThis.__vbLate`,
 * late-data.js lateData) before any code runs; `globalThis.__vbLateFile` ({ spans, url }) lets
 * the page hand the same file to the engine worker.
 */
function lateFile(inputs, files) {
  const { url, body, spans } = packed('late', inputs, files);
  const run = esbuild.transformSync(
    `globalThis.__vbLateFile={spans:${JSON.stringify(spans)},url:${JSON.stringify(url)}};globalThis.__vbLate=(${lateData})(globalThis.__vbLateFile.spans,globalThis.__vbLateFile.url);`,
    { minify: true },
  ).code;
  return { url, body, code: `{${run.trim()}}` };
}

/** The page's own modules, each with a yield after its top level (see YIELD). */
const yieldAfterModules = {
  name: 'yield-after-modules',
  setup(build) {
    build.onLoad({ filter: /\.js$/ }, async (args) => {
      if (/[\\/]node_modules[\\/]/.test(args.path)) return null;
      return { contents: `${await readFile(args.path, 'utf8')}${YIELD}`, loader: 'js' };
    });
  },
};

/** The one build both callers run, for the modules in `dir`; `data` collects its JSON files. */
const options = (dir, data, plugins = []) => ({
  absWorkingDir: dir,
  entryPoints: ENTRY_POINTS,
  outdir: dir,
  bundle: true,
  splitting: true,
  format: 'esm',
  // No down-levelling: the browser runs the sources' own syntax.
  target: 'esnext',
  minify: true,
  sourcemap: 'linked',
  // Stylesheets keep their own URLs (images, fonts): only the imports are followed.
  external: ['*.svg', '*.png', '*.woff2'],
  chunkNames: '[name]-[hash]',
  write: false,
  metafile: true,
  logLevel: 'silent',
  plugins: [dataModules(dir, data), yieldAfterModules, ...plugins],
});

/**
 * A finished build as the page needs it:
 * - `outputs`: its files by URL path ('/app.js', '/chunk-….js', '/app.js.map', '/data/….json' …)
 *   as { body, hashed, build };
 * - `preloads`: the URL paths of the chunks app.js imports statically (and theirs), which the page
 *   asks for up front;
 * - `head`: what index.html starts with: the first view's data, fetched from the page's first
 *   bytes, and the boot script that hands it to the code (firstData, lateFile). An external,
 *   hashed script rather than an inline one, so the production CSP keeps `script-src 'self'`;
 * - `opening`: the opening's markup (openingOf), { poster, caption }, or null.
 */
async function collect(dir, result, data, build) {
  const outputs = new Map();
  for (const file of result.outputFiles) {
    const path = `/${relative(dir, file.path).split(sep).join('/')}`;
    outputs.set(path, {
      body: Buffer.from(file.contents),
      // Chunks carry a content hash in their name: cacheable for good.
      hashed: !ENTRY_POINTS.includes(path.slice(1).replace(/\.map$/, '')),
      build,
    });
  }
  // The data files this build's modules read: hashed like the chunks.
  for (const [input, { text, url }] of data)
    if (result.metafile.inputs[input])
      outputs.set(url, { body: Buffer.from(text), hashed: true, build });
  // The chunks app.js imports statically (and theirs): the page asks for them up front…
  const meta = result.metafile.outputs;
  const seen = new Set();
  const walk = (out) => {
    for (const i of meta[out]?.imports ?? []) {
      if (i.kind !== 'import-statement' || seen.has(i.path)) continue;
      seen.add(i.path);
      walk(i.path);
    }
  };
  walk('app.js');
  // …and the data those read, as one file fetched from the first byte of the page; the late data
  // (LATE_DATA) any of the build's code reads, as another fetched after it.
  const first = [
    ...new Set(
      ['app.js', ...seen].flatMap((out) =>
        Object.keys(meta[out]?.inputs ?? {}).filter(
          (input) => data.has(input) && !LATE_DATA.has(input),
        ),
      ),
    ),
  ];
  const late = [...LATE_DATA].filter((input) => data.has(input) && result.metafile.inputs[input]);
  let head = '';
  let boot = '';
  for (const [inputs, make] of [
    [first, firstData],
    [late, lateFile],
  ]) {
    if (!inputs.length) continue;
    const { url, body, code } = make(inputs, data);
    outputs.set(url, { body, hashed: true, build });
    boot += code;
    // The first view's data starts downloading as the page's first bytes are read; the boot
    // script's fetch takes that response.
    if (make === firstData) head += `<link rel="preload" href="${url}" as="fetch" crossorigin />`;
  }
  if (boot) {
    const url = `/data/boot-${hashOf(boot)}.js`;
    outputs.set(url, { body: Buffer.from(boot), hashed: true, build });
    head += `<script src="${url}"></script>`;
  }
  // The opening the page paints with its first bytes, from this build's data.
  const opening = await openingOf(dir, data).catch((error) => {
    console.error(`Opening not built: ${error.message}`);
    return null;
  });
  return { outputs, preloads: [...seen].map((p) => `/${p}`), head, opening };
}

/** Build `dir`'s bundles once: { outputs, preloads, head, opening } as collect() describes. */
export async function buildBundles(dir) {
  const data = new Map();
  return collect(dir, await esbuild.build(options(dir, data)), data, 1);
}

// A page loaded before a rebuild still imports the chunks of its own build (the data sheet, the
// tour …): hashed files a rebuild drops stay addressable for this many later builds.
const KEEP_BUILDS = 50;

/**
 * Build `dir`'s bundles (resolves after the first build) and keep them current. `get(urlPath)`
 * answers a bundle file as { body, hashed }, or as { error } while the sources do not build; null
 * for a path that is not a bundle output. `page()` is the latest build for pageOf.
 * `onBuild(outputs)` hears every successful build's own files (the server compresses them ahead
 * of requests).
 */
export async function createBundler(dir, { onBuild = () => {} } = {}) {
  let outputs = new Map();
  let page = { preloads: [], head: '', opening: null };
  const data = new Map(); // input path → { text, url } (dataModules)
  let failure = null;
  let builds = 0;
  const record = {
    name: 'record',
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length) {
          failure = result.errors.map((e) => esbuild.formatMessagesSync([e], { kind: 'error' })[0]);
          console.error(`Bundle failed:\n${failure.join('\n')}`);
          return;
        }
        failure = null;
        builds += 1;
        const { outputs: built, ...next } = await collect(dir, result, data, builds);
        // One swap: a request sees the whole old build or the whole new one, plus the hashed
        // files of recent builds (see KEEP_BUILDS).
        const kept = new Map(built);
        for (const [path, out] of outputs)
          if (out.hashed && !kept.has(path) && builds - out.build < KEEP_BUILDS)
            kept.set(path, out);
        outputs = kept;
        page = next;
        onBuild(built);
      });
    },
  };
  const context = await esbuild.context(options(dir, data, [record]));
  await context.rebuild().catch(() => {});
  await context.watch();
  return {
    get(path) {
      if (failure && ENTRY_POINTS.includes(basename(path))) return { error: failure.join('\n') };
      return outputs.get(path) ?? null;
    },
    /** The latest build's { preloads, head, opening } (collect), for pageOf. */
    page: () => page,
  };
}

/**
 * index.html as the page is served: the build's head first (a script after a stylesheet would
 * wait for it), the chunks app.js imports named so they load beside it rather than after it, and
 * the opening round the cloud's canvas (its poster under it, its caption after it, where cloud.js
 * keeps them), so the first paint already shows the cloud.
 */
export function pageOf(html, { preloads, head, opening }) {
  const links = preloads.map((p) => `<link rel="modulepreload" href="${p}" />`).join('');
  let page = html
    .replace('<head>', () => `<head>${head}`)
    .replace('</head>', () => `${links}</head>`);
  if (opening)
    page = page.replace(
      /<canvas id="cloud"[^>]*><\/canvas>/,
      (canvas) => `${opening.poster}${canvas}${opening.caption}`,
    );
  return page;
}

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** `body` at the smallest setting for `encoding` ('br' or 'gzip'): served or written ahead. */
export function compressBest(body, encoding) {
  return encoding === 'br'
    ? brotli(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } })
    : gzipAsync(body, { level: 9 });
}
