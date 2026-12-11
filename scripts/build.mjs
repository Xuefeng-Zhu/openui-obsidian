import { build } from "esbuild";
import { webviewOptions } from "./webview-build.mjs";

await build({
  ...webviewOptions,
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  bundle: true,
  format: "cjs",
  platform: "browser",
  external: ["obsidian", "@codemirror/*"],
  loader: { ".openui": "text" },
  minify: true,
  legalComments: "eof",
});
