import { parseExpression, split, tokenize, walkAST, type ParseResult } from "@openuidev/lang-core";
import { programBody, joinBranches } from "./source";

const [openArray, comma, closeArray, openCall, closeCall, openObject, closeObject] = tokenize("[,](){}");
const pairs = new Map([[openArray.t, closeArray.t], [openCall.t, closeCall.t], [openObject.t, closeObject.t]]);
const closers = new Set(pairs.values());
const [newline, eof] = tokenize("\n");
const [nullLiteral, colon, dot] = tokenize("null : .");
const memberKeys = new Set(tokenize('name Name $name "key" 1').slice(0, -1).map(({ t }) => t));
type Token = ReturnType<typeof tokenize>[number];

function completeExpression(tokens: Token[]): boolean {
  if (tokens.some(({ t, v }, index) =>
    (typeof v === "number" && !Number.isFinite(v)) || (t === dot.t && !memberKeys.has(tokens[index + 1]?.t)))) {
    return false;
  }

  // A generated edit must be balanced and contain exactly one expression.
  // Core's single-expression parser silently ignores trailing tokens. Its
  // list parser consumes every item, including whitespace-separated items.
  const stack: Token["t"][] = [];
  for (const { t } of tokens) {
    const closing = pairs.get(t);
    if (closing !== undefined) stack.push(closing);
    else if (closers.has(t) && stack.pop() !== t) return false;
    else if (t === comma.t && !stack.length) return false;
  }
  if (stack.length) return false;
  const list = parseExpression([openArray, ...tokens, closeArray]);
  if (list.k !== "Arr" || list.els.length !== 1) return false;
  const [expression] = list.els;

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
  apply(programBody(original), false);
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
  return mergeBody(original, programBody(patch));
}

export function mergeGeneratedPatch(original: string, patch: string, parse: (source: string) => ParseResult) {
  const reply = programBody(patch.trim(), true);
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
