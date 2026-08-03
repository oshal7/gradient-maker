// Build script for the Chroma AI Figma plugin.
//
// Figma plugins ship two artifacts:
//   1. dist/code.js  — the sandbox "main" thread (Figma API access, no DOM).
//   2. dist/ui.html  — a SINGLE self-contained HTML file for the iframe UI
//                      (DOM + <canvas>, no Figma API). All JS/CSS must be inlined.
//
// esbuild bundles src/code.ts and src/ui/ui.ts, then we inline the UI bundle
// into src/ui/ui.html and emit dist/ui.html.
import * as esbuild from "esbuild";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes("--watch");

const dist = resolve(__dirname, "dist");
await mkdir(dist, { recursive: true });

/** Bundle the UI TypeScript and inline it into the HTML shell. */
async function buildUi() {
  const result = await esbuild.build({
    entryPoints: [resolve(__dirname, "src/ui/ui.ts")],
    bundle: true,
    format: "iife",
    target: "es2020",
    write: false,
    minify: !watch,
    logLevel: "silent",
  });
  const js = result.outputFiles[0].text;
  const shell = await readFile(resolve(__dirname, "src/ui/ui.html"), "utf8");
  const html = shell.replace("/*__CHROMA_BUNDLE__*/", () => js);
  await writeFile(resolve(dist, "ui.html"), html);
}

/** Bundle the sandbox main thread. */
const codeCtx = await esbuild.context({
  entryPoints: [resolve(__dirname, "src/code.ts")],
  bundle: true,
  format: "iife",
  target: "es2020",
  outfile: resolve(dist, "code.js"),
  minify: !watch,
  logLevel: "info",
});

if (watch) {
  await codeCtx.watch();
  await buildUi();
  // Poll-rebuild the UI on change; esbuild's context watch only covers code.js.
  const { watch: fsWatch } = await import("node:fs");
  fsWatch(resolve(__dirname, "src/ui"), { recursive: true }, () => {
    buildUi().then(() => console.log("[chroma] rebuilt ui.html"));
  });
  console.log("[chroma] watching for changes…");
} else {
  await codeCtx.rebuild();
  await buildUi();
  await codeCtx.dispose();
  console.log("[chroma] build complete → dist/code.js, dist/ui.html");
}
