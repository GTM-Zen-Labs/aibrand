import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const watch = process.argv.includes("--watch");
const outDir = "dist";

const entries = [
  ["src/background/index.ts", "background.js"],
  ["src/content/index.ts", "content.js"],
  ["src/bridge.ts", "bridge.js"],
  ["src/page_hook.ts", "page_hook.js"],
  ["src/popup.ts", "popup.js"]
];

const staticFiles = ["manifest.json", "popup.html"];

fs.mkdirSync(outDir, { recursive: true });
for (const file of staticFiles) {
  fs.copyFileSync(file, path.join(outDir, file));
}

const contexts = await Promise.all(
  entries.map(([entry, outfile]) =>
    esbuild.context({
      entryPoints: [entry],
      outfile: path.join(outDir, outfile),
      bundle: true,
      format: "iife",
      target: "chrome120",
      legalComments: "none"
    })
  )
);

if (watch) {
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  console.log("Watching radar-app/extension/src -> dist/...");
} else {
  await Promise.all(contexts.map((ctx) => ctx.rebuild()));
  await Promise.all(contexts.map((ctx) => ctx.dispose()));
  console.log(`Built ${entries.length} extension bundles into ${outDir}/.`);
}
