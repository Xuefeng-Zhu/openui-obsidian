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

it("extracts both merge inputs and keeps inline and multiple program blocks", () => {
  const original = 'picked = TextContent("outside")\n```openui\nroot = Stack([picked,other])\nother = TextContent("before")\n```';
  const patch = 'q = Query("outside", {})\n```openui other = TextContent("after")\n```\n```openui\nread = Query("inside", {})\n```';
  const source = 'root = Stack([picked,other])\nother = TextContent("after")\nread = Query("inside", {})';
  expect(mergeStatements(original, patch)).toBe(source);
  expect(mergeGeneratedPatch(original, patch, parse)).toEqual({ source });
  expect(mergeGeneratedPatch(original, patch.slice(0, -3), parse)).toEqual({ error: "unfinished statement" });
});

it.each(['root = TextContent("bad")]','root = TextContent("bad"),','root = TextContent("bad") "ignored"'])(
  "rejects extra tokens after a generated assignment %s", patch => {
    expect(mergeGeneratedPatch('root = TextContent("old")', patch, parse)).toEqual({ error: "unfinished statement" });
  });

it("joins a conditional after a comment without consuming the fallback or its URL", () => {
  const patch = 'root = false ? TextContent("yes") : // otherwise\nTextContent("https://example.org/#no")';
  const result = mergeGeneratedPatch("", patch, parse);
  expect(result.source).toBe('root = false ? TextContent("yes") :  TextContent("https://example.org/#no")');
});
