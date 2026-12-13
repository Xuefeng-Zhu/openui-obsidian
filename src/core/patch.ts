import { Text } from "@codemirror/state";
import { parseExpression, split, tokenize, walkAST, type ParseResult } from "@openuidev/lang-core";
import { joinBranches } from "./source";
import { markdownFences, openUIFenceTags } from "../fence";

const [openArray, comma, closeArray] = tokenize("[,]");
const [newline, eof] = tokenize("\n");
const [nullLiteral, colon, dot] = tokenize("null : .");
const memberKeys = new Set(tokenize('name Name $name "key" 1').slice(0, -1).map(({ t }) => t));
const endMarker = { ...tokenize("0")[0], v: Infinity };
type Token = ReturnType<typeof tokenize>[number];

function completeExpression(tokens: Token[]): boolean {
  if (tokens.some(({ t, v }, index) =>
    (typeof v === "number" && !Number.isFinite(v)) || (t === dot.t && !memberKeys.has(tokens[index + 1]?.t)))) {
    return false;
  }

  // An array with a trailing marker exposes unconsumed tokens because Core parses each item.
  const wrapped = parseExpression([openArray, ...tokens, comma, endMarker, closeArray]);
  if (wrapped.k !== "Arr" || wrapped.els.length !== 2) return false;
  const [expression, end] = wrapped.els;
  if (end.k !== "Num" || end.v !== endMarker.v) return false;

  // Core recovers missing operands as null and tolerates missing colons. Check
  // that every null and object or ternary separator came from the source.
  let nulls = 0;
  let colons = 0;
  walkAST(expression, (node) => {
    if (node.k === "Null") nulls++;
    else if (node.k === "Ternary") colons++;
    else if (node.k === "Obj") colons += node.entries.length;
  });
  return nulls === tokens.filter(({ t }) => t === nullLiteral.t).length &&
    colons === tokens.filter(({ t }) => t === colon.t).length;
}

function patchBody(patch: string) {
  const doc = Text.of(patch.split(/\r?\n/));
  const fences = [...markdownFences(doc)];
  const last = fences.at(-1);
  // The Markdown scanner only yields closed fences. A later opener is still part of the reply.
  if (last && /^ {0,3}(?:`{3,}|~{3,})[ \t]*(?:openui(?:-lang)?)?[ \t]*$/m.test(doc.sliceString(last.to))) return;
  const openUI = fences.filter(({ tag }) => !tag || openUIFenceTags.some((known) => tag === known));
  if (openUI.length) return openUI.map(({ source }) => source).join("\n");
  const [fence] = fences;
  if (fence?.from === 0 && fence.to === doc.length && fence.tag !== "openui-js") return fence.source;
  return patch;
}

// In addition to the UI entry, tools and state declarations are independent
// entries. Follow their dependencies before removing unused definitions.
function mergeBody(original: string, patch: string) {
  const merged = new Map<string, { raw: string; ast: ReturnType<typeof parseExpression> }>();
  function apply(source: string, editing: boolean) {
    source = joinBranches(source);
    const statements = split(tokenize(source));
    for (const { id, tokens, start, end } of statements) {
      const ast = parseExpression(tokens);
      if (editing && ast.k === "Null") merged.delete(id);
      else merged.set(id, { raw: source.slice(start, end).trimEnd(), ast });
    }
    return statements.length;
  }
  apply(original, false);
  if (!apply(patch, true)) return original;

  const keep = new Set<string>();
  for (const [id, { ast }] of merged) {
    if (!merged.has("root") || id === "root" || id.startsWith("$") ||
      (ast.k === "Comp" && (ast.name === "Query" || ast.name === "Mutation"))) keep.add(id);
  }
  // Set iteration visits newly discovered references once, even in cycles.
  for (const id of keep) {
    const statement = merged.get(id);
    if (statement) walkAST(statement.ast, (node) => {
      if (node.k === "Ref" || node.k === "RuntimeRef") keep.add(node.n);
    });
  }
  return [...merged].filter(([id]) => keep.has(id)).map(([, { raw }]) => raw).join("\n");
}

export function mergeStatements(original: string, patch: string) {
  return mergeBody(original, patchBody(patch) ?? patch);
}

export function mergeGeneratedPatch(original: string, patch: string, parse: (source: string) => ParseResult) {
  const reply = patchBody(patch.trim());
  if (reply === undefined) return { error: "unfinished statement" };
  const body = joinBranches(reply);
  const tokens = tokenize(body);
  const statements = split(tokens);
  const tokenCount = tokens.filter(({ t }) => t !== newline.t && t !== eof.t).length;
  if (!statements.length || parse(body).meta.incomplete ||
    statements.reduce((sum, { tokens }) => sum + 2 + tokens.length, 0) !== tokenCount ||
    statements.some(({ tokens }) => !completeExpression(tokens))) {
    return { error: "unfinished statement" };
  }

  const source = mergeBody(original, body);
  const next = parse(source);
  if (next.meta.incomplete) return { error: "unfinished statement" };
  if (!next.root && !next.rootExpression) return { error: "the merged block has no usable entry" };
  return { source };
}
