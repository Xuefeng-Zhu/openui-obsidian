import { expect, it } from "vitest";
import { mergeGeneratedPatch, mergeStatements } from "../src/core/patch";
import { createProgramParser } from "../src/core/program";

const { parse } = createProgramParser();

it("keeps independent tools and their dependency chains in manual and generated edits", () => {
  const tools = 'n = 8\nargs = {n:n}\nq = Query("read", args, {})\nm = Mutation("save", {n:n})';
  const original = tools + '\nunused = TextContent("old")\nroot = Stack([unused])';
  const patch = 'root = TextContent("new")';
  const expected = tools + "\n" + patch;
  expect(mergeStatements(original, patch)).toBe(expected);
  expect(mergeGeneratedPatch(original, patch, parse)).toEqual({ source: expected });
  expect(mergeStatements(expected, "q = null\nm = null")).toBe(patch);
});

it("applies replacements and deletions to an empty base", () => {
  const patch = 'root = TextContent("old")\nq = null\nroot = TextContent("new")';
  expect(mergeStatements("", patch)).toBe('root = TextContent("new")');
});

it("accepts a multiline false branch and rejects a missing operand", () => {
  const start = 'root = false ? TextContent("yes") :\n';
  const patch = start + 'TextContent("no")';
  expect(mergeGeneratedPatch("", patch, parse)).toEqual({ source: patch.replace("\n", " ") });
  expect(mergeGeneratedPatch("", start, parse)).toEqual({ error: "unfinished statement" });
});
