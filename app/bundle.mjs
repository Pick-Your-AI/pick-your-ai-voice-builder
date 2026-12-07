// The page's bundles, built from the browser modules (esbuild): app.js with everything it imports,
// the cloud worker, and app.css with the stylesheets it imports. Minified, JSON data inlined as
// JSON.parse strings (faster to parse than object literals), dynamic imports split into hashed
// chunks loaded when asked for. app/server.mjs builds them in memory and rebuilds whenever a source
// changes; scripts/build-dist.mjs builds them once into dist/ for the static host. The sources stay
// the modules the Node checks import.
import * as esbuild from 'esbuild';
import { readFile } from 'node:fs/promises';
import { basename, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';

const ENTRY_POINTS = ['app.js', 'cloud.worker.js', 'app.css'];

/** JSON modules as `JSON.parse('…')`: the same values, parsed by the JSON parser, not as JS. */
const jsonAsParse = {
  name: 'json-parse',
  setup(build) {
    build.onLoad({ filter: /\.json$/ }, async (args) => {
      const text = JSON.stringify(JSON.parse(await readFile(args.path, 'utf8')));
      return { contents: `export default JSON.parse(${JSON.stringify(text)});`, loader: 'js' };
    });
  },
};

/** The one build both callers run, for the modules in `dir`. */
const options = (dir, plugins = []) => ({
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
  plugins: [jsonAsParse, ...plugins],
});

/**
 * A finished build's files by URL path ('/app.js', '/chunk-….js', '/app.js.map' …) as
 * { body, hashed }, and the URL paths of the chunks app.js imports statically (and theirs): the
 * page asks for those up front.
 */
function collect(dir, result) {
  const outputs = new Map();
  for (const file of result.outputFiles) {
    const path = `/${relative(dir, file.path).split(sep).join('/')}`;
    outputs.set(path, {
      body: Buffer.from(file.contents),
      // Chunks carry a content hash in their name: cacheable for good.
      hashed: !ENTRY_POINTS.includes(path.slice(1).replace(/\.map$/, '')),
    });
  }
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
  return { outputs, preloads: [...seen].map((p) => `/${p}`) };
}

/** Build `dir`'s bundles once: { outputs, preloads } as collect() describes; throws on errors. */
export async function buildBundles(dir) {
  return collect(dir, await esbuild.build(options(dir)));
}

/**
 * Build `dir`'s bundles (resolves after the first build) and keep them current. `get(urlPath)`
 * answers a bundle file as { body, hashed }, or as { error } while the sources do not build; null
 * for a path that is not a bundle output. `onBuild(outputs)` hears every successful build (the
 * server compresses them ahead of requests).
 */
export async function createBundler(dir, { onBuild = () => {} } = {}) {
  let outputs = new Map();
  let preloads = [];
  let failure = null;
  const record = {
    name: 'record',
    setup(build) {
      build.onEnd((result) => {
        if (result.errors.length) {
          failure = result.errors.map((e) => esbuild.formatMessagesSync([e], { kind: 'error' })[0]);
          console.error(`Bundle failed:\n${failure.join('\n')}`);
          return;
        }
        failure = null;
        ({ outputs, preloads } = collect(dir, result));
        onBuild(outputs);
      });
    },
  };
  const context = await esbuild.context(options(dir, [record]));
  await context.rebuild().catch(() => {});
  await context.watch();
  return {
    get(path) {
      if (failure && ENTRY_POINTS.includes(basename(path))) return { error: failure.join('\n') };
      return outputs.get(path) ?? null;
    },
    /** URL paths of the chunks app.js needs before it runs. */
    preloads: () => preloads,
  };
}

/** index.html naming the chunks app.js imports, so they load beside it rather than after it. */
export function withPreloads(html, preloads) {
  const links = preloads.map((p) => `<link rel="modulepreload" href="${p}" />`).join('');
  return html.replace('</head>', `${links}</head>`);
}

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** `body` at the smallest setting for `encoding` ('br' or 'gzip'): served or written ahead. */
export function compressBest(body, encoding) {
  return encoding === 'br'
    ? brotli(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11 } })
    : gzipAsync(body, { level: 9 });
}
