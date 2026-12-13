// @vitest-environment node
import { isDeepStrictEqual } from "node:util";
import {
  createStore, evaluate, evaluateRoot, isElementNode, isReactiveAssign, jsonToOpenUI,
  parseStructuredRules, validate,
  type ActionStep, type EvaluationContext, type OpenUIError, type ParseResult,
} from "@openuidev/lang-core";
import { describe, expect, it } from "vitest";
import { mergeStatements } from "../../src/core/patch";
import { createProgramParser } from "../../src/core/program";
import { cases, fixtureJSON, hasFixture, library, readFixture, spec } from "./fixtures";

type Dictionary = Record<string, unknown>;
const parser = createProgramParser(library);
const functions = Object.fromEntries(Object.entries(spec.schema.functions ?? {}).map(([name, schema]) => {
  const fn = library.functions[name]?.fn;
  if (!fn) throw new Error(`Missing fixture function ${name}`);
  return [name, { ...schema, fn }];
}));

function action(step: ActionStep, ctx: EvaluationContext) {
  switch (step.type) {
    case "continue_conversation":
      return { action: "ToAssistant", args: step.context == null ? [step.message] : [step.message, step.context] };
    case "open_url":
      return { action: "OpenUrl", args: [step.url] };
    case "set":
      return { action: "Set", args: [step.target, step.valueAST ? evaluate(step.valueAST, ctx) ?? null : null] };
    case "reset":
      return { action: "Reset", args: step.targets };
    case "run":
      return { action: "Run", args: [step.statementId] };
    case "custom_action": {
      const keys = Object.keys(spec.schema.actions?.[step.name]?.params.properties ?? step.params ?? {});
      return { action: step.name, args: keys.map((key) => summarize(step.params?.[key], ctx)) };
    }
  }
}

function summarize(value: unknown, ctx: EvaluationContext): unknown {
  if (value == null || typeof value !== "object") return value ?? null;
  if (Array.isArray(value)) return value.map((item) => summarize(item, ctx));
  if (isElementNode(value)) {
    const props = Object.entries(value.props)
      .map(([key, prop]) => [key, summarize(prop, ctx)])
      .filter(([, prop]) => prop !== null);
    return { type: value.typeName, props: Object.fromEntries(props) };
  }
  if ("steps" in value && Array.isArray(value.steps)) return { actions: value.steps.map((step) => action(step, ctx)) };
  if (isReactiveAssign(value)) return { $binding: value.target };
  return Object.fromEntries(Object.entries(value).map(([key, prop]) => [key, summarize(prop, ctx)]));
}

function evaluateProgram(result: ParseResult) {
  const state = result.stateDeclarations ?? {};
  const store = createStore();
  store.initialize(state, {});
  const ctx: EvaluationContext = {
    getState: (key) => store.get(key) ?? null,
    resolveRef: (id) => {
      const query = result.queryStatements.find(({ statementId }) => statementId === id);
      if (query) return query.defaultsAST ? evaluate(query.defaultsAST, ctx) : null;
      if (result.mutationStatements.some(({ statementId }) => statementId === id)) {
        return { status: "idle", data: null, error: null };
      }
      return null;
    },
    functions,
    actions: spec.schema.actions,
  };
  const runtimeErrors: OpenUIError[] = [];
  try {
    const tree = evaluateRoot(result, { ctx, library, store, errors: runtimeErrors });
    const root = summarize(tree, ctx);
    const errorObjects = [
      ...result.meta.errors.map((error) => ({ source: "parser", ...error, path: error.path || undefined })),
      ...runtimeErrors.map((error) => ({ ...error })),
    ];
    return { root, tree, state, errorObjects };
  } finally {
    store.dispose();
  }
}

function expectEntries(expected: Dictionary[], actual: Dictionary[], label: string) {
  const remaining = [...actual];
  // Match specific entries first. A missing statementId in an error matches any statement.
  const ordered = [...expected].sort((a, b) => Object.keys(b).length - Object.keys(a).length);
  for (const entry of ordered) {
    const match = remaining.findIndex((candidate) => Object.entries(entry)
      .every(([key, value]) => isDeepStrictEqual(candidate[key] ?? null, value)));
    expect(match, `${label} missing ${JSON.stringify(entry)} in ${JSON.stringify(remaining)}`).toBeGreaterThanOrEqual(0);
    remaining.splice(match, 1);
  }
}

interface ExpectedProgram {
  root: unknown;
  errors: Dictionary[];
  unresolved: string[];
  orphans: string[];
  incomplete: boolean;
  state?: Dictionary;
  statements?: string[];
  errorObjects?: Dictionary[];
}

function check(result: ParseResult, expected: ExpectedProgram, label: string) {
  const actual = evaluateProgram(result);
  expect(actual.root, `${label} root`).toEqual(expected.root);
  expect(new Set(result.meta.unresolved), `${label} unresolved`).toEqual(new Set(expected.unresolved));
  expect(new Set(result.meta.orphaned), `${label} orphans`).toEqual(new Set(expected.orphans));
  expect(result.meta.incomplete, `${label} incomplete`).toBe(expected.incomplete);
  if (expected.state) expect(actual.state, `${label} state`).toEqual(expected.state);

  const errors = actual.errorObjects.map(({ code, statementId }) => ({ code, statementId }));
  expect(errors, `${label} errors`).toHaveLength(expected.errors.length);
  expectEntries(expected.errors, errors, `${label} errors`);
  if (expected.errorObjects) expectEntries(expected.errorObjects, actual.errorObjects, `${label} error objects`);
  return actual.tree;
}

describe("OpenUI 1.0 L1 programs", () => {
  it.each(cases)("%s", (id) => {
    if (hasFixture(id, "validation.json")) {
      const { cases: entries } = fixtureJSON<{ cases: { rules: unknown; value: unknown; valid: boolean }[] }>(id, "validation.json");
      for (const { rules, value, valid } of entries) {
        expect(validate(value, parseStructuredRules(rules)) === undefined, JSON.stringify({ rules, value })).toBe(valid);
      }
      return;
    }

    const expected = fixtureJSON<ExpectedProgram>(id, "expected.json");
    if (hasFixture(id, "chunks.json")) {
      const chunks = fixtureJSON<string[]>(id, "chunks.json");
      const stream = parser.stream();
      for (const chunk of chunks) stream.push(chunk);
      check(stream.end(), expected, "streamed");
      check(parser.parse(chunks.join("")), expected, "batch");
      return;
    }

    const source = readFixture(id, "input.oui");
    const merged = hasFixture(id, "patch.oui") ? mergeStatements(source, readFixture(id, "patch.oui")) : source;
    if (expected.statements) {
      const statements = Array.from(merged.matchAll(/^(\$?\w+)\s*=(?!=)/gm), (match) => match[1]);
      expect(statements).toEqual(expected.statements);
    }
    const tree = check(parser.parse(merged), expected, "batch");
    if (id.includes("-roundtrip-")) {
      expect(tree).not.toBeNull();
      expect(evaluateProgram(parser.parse(jsonToOpenUI(tree!, library))).root).toEqual(expected.root);
    }
  });
});
