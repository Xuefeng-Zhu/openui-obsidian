import { fileURLToPath } from "node:url";

export const webviewOptions = {
  target: ["es2018", "ios15"],
  define: { "Object.hasOwn": "openUIHasOwn" },
  inject: [fileURLToPath(new URL("../src/core/has-own.ts", import.meta.url))],
};
