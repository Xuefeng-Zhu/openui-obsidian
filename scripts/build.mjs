import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts"],
  outfile: "main.js",
  bundle: true,
  format: "cjs",
  target: "es2018",
  external: ["obsidian", "electron", "@codemirror/*"],
  minify: true,
  legalComments: "eof",
});
