// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { fixtures } from "./fixtures";

// CI sets OPENUI_FIXTURES to a pinned OpenUI checkout so the diff always runs.
const required = !!process.env.OPENUI_FIXTURES;
const upstream = process.env.OPENUI_FIXTURES
  ?? fileURLToPath(new URL("../../../openui/spec/fixtures/1.0/", import.meta.url));

function files(directory: string) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)))
    .sort();
}

it.skipIf(!required && !existsSync(upstream))("keeps the vendored fixtures byte-identical to upstream", () => {
  const upstreamFiles = files(upstream);
  expect(files(fixtures)).toEqual(upstreamFiles);
  for (const file of upstreamFiles) {
    expect(readFileSync(join(fixtures, file)).equals(readFileSync(join(upstream, file))), file).toBe(true);
  }
}, 120_000); // reads 288 files; slow shared filesystems need more than the default 5 s
