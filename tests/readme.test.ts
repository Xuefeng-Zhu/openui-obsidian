// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const readmeUrl = new URL("../README.md", import.meta.url);
const readme = readFileSync(readmeUrl, "utf8");

it("documents manual installation and Chromium dependencies for a standalone checkout", () => {
  expect(readme).toMatch(/Create .*\.obsidian\/plugins\/openui\//);
  expect(readme).toMatch(/Community plugins.*Turn on community plugins/);
  expect(readme).toMatch(/trust prompt/i);
  const development = readme.split("## Development")[1];
  expect(development).toContain("npx playwright install --with-deps chromium");
  for (const [, target] of readme.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(https?:|#)/.test(target)) continue;
    expect(existsSync(new URL(target, readmeUrl)), target).toBe(true);
  }
});

it("describes extension dispatch validation as on by default", () => {
  expect(readme).not.toContain("{ submit: true }");
  expect(readme).toContain("Pass `{ submit: false }` to skip validation for sends; mutations always validate.");
});
