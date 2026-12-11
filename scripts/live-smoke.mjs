import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const apiKey = process.env.NEBIUS_API_KEY?.trim();
if (!apiKey) {
  console.log("Skipped Nebius live smoke test because NEBIUS_API_KEY is unset.");
} else {
  try {
    const bundle = await build({
      stdin: {
        contents: `
          export { streamCompletion } from "./src/llm";
          export { defaultLibrary, defaultPromptOptions } from "./src/core/library";
          export { createProgramParser } from "./src/core/program";
        `,
        resolveDir: fileURLToPath(new URL("../", import.meta.url)),
      },
      platform: "node",
      format: "esm",
      bundle: true,
      write: false,
    });
    const { defaultLibrary, defaultPromptOptions, createProgramParser, streamCompletion } =
      await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
    const settings = {
      baseUrl: "https://api.tokenfactory.nebius.com/v1",
      model: process.env.NEBIUS_MODEL?.trim() || "Qwen/Qwen3-30B-A3B-Instruct-2507",
      apiKey,
      temperature: 0,
      maxTokens: 2048,
    };
    const messages = [
      { role: "system", content: defaultLibrary.prompt({ ...defaultPromptOptions, bindings: true }) },
      { role: "user", content: 'Create a Stack containing one TextContent that reads "OpenUI smoke test".' },
    ];
    const parser = createProgramParser(defaultLibrary);
    const streaming = parser.stream();
    let source = "";
    let chunks = 0;
    for await (const chunk of streamCompletion(settings, messages, AbortSignal.timeout(90000))) {
      source += chunk;
      chunks++;
      streaming.push(chunk);
    }
    const batch = parser.parse(source);
    const final = streaming.end();
    if (!final.root || final.root.typeName !== "Stack" || final.meta.incomplete || final.meta.errors.length || batch.meta.errors.length ||
      JSON.stringify(final.root) !== JSON.stringify(batch.root) || !source.includes("OpenUI smoke test")) {
      throw new Error("Nebius did not produce the expected valid OpenUI program.");
    }
    console.log("Nebius live smoke test passed with " + chunks + " streamed chunks.");
  } catch (error) {
    console.error((error instanceof Error ? error.message : "Nebius live smoke test failed.").replaceAll(apiKey, "[redacted]"));
    process.exitCode = 1;
  }
}
