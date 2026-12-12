import { Text } from "@codemirror/state";
import { mergeStatements, parseExpression, split, tokenize, walkAST, type ParseResult } from "@openuidev/lang-core";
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

export function mergeGeneratedPatch(original: string, patch: string, parse: (source: string) => ParseResult) {
  const body = patchBody(patch.trim());
  if (body === undefined) return { error: "unfinished statement" };
  const tokens = tokenize(body);
  const statements = split(tokens);
  const tokenCount = tokens.filter(({ t }) => t !== newline.t && t !== eof.t).length;
  if (!statements.length || parse(body).meta.incomplete ||
    statements.reduce((sum, { tokens }) => sum + 2 + tokens.length, 0) !== tokenCount ||
    statements.some(({ tokens }) => !completeExpression(tokens))) {
    return { error: "unfinished statement" };
  }

  const source = mergeStatements(original, body);
  const next = parse(source);
  if (next.meta.incomplete) return { error: "unfinished statement" };
  if (!next.root && !next.rootExpression) return { error: "the merged block has no usable entry" };
  return { source };
}
