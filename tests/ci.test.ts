// @vitest-environment node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
// GitHub's default Linux shell is bash -e {0}.
const shell = workflow.match(/^ +shell: (.+)$/m)?.[1] ?? "bash -e {0}";
const [command, ...args] = shell.replace("{0}", "-s").split(" ");

it.each([
  ["echo 'SCRIPT ERROR: probe' >&2", 1],
  ["echo 'ERROR: probe'", 1],
  ["exit 7", 7],
  ["echo 'WARNING: probe'", 0],
] as const)("checks CI step %s", (input, expected) => {
  const result = spawnSync(command, args, { input, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(expected);
  if (input.includes("probe")) expect(result.stdout + result.stderr).toContain("probe");
});

it("diffs the vendored fixtures against a pinned OpenUI checkout", () => {
  expect(workflow).toContain("repository: thesysdev/openui");
  expect(workflow).toContain("ref: 1d57534909714a1006ad5614444a6bfb3532dc1d");
  const path = workflow.match(/^ +path: (.+)$/m)?.[1];
  expect(workflow).toMatch(new RegExp(`OPENUI_FIXTURES: ${path}/spec/fixtures/1\\.0`));
});
