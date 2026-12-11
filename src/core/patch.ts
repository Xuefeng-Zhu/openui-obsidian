import { isElementNode, parseExpression, split, tokenize, type ParseResult } from "@openuidev/lang-core";

// Core's parser recovers missing expressions as null and skips unfinished statements.
// Validate the token structure before letting merge interpret null as a deletion.
const tokensFor = (source: string) => tokenize(source)[0].t;
const newline = tokensFor("\n");
const eof = tokensFor("");
const equals = tokensFor("=");
const keys = new Set(["name", "Name", "$name", '"key"', "1"].map(tokensFor));
const atoms = new Set([...keys, ...["true", "false", "null", "@Function"].map(tokensFor)]);
const binary = new Set("+ - * / % == != < > <= >= && ||".split(" ").map(tokensFor));
const [leftParen, rightParen, leftBracket, rightBracket, leftBrace, rightBrace, comma, colon, question, dot, not, minus, state, component, builtin] =
  ["(", ")", "[", "]", "{", "}", ",", ":", "?", ".", "!", "-", "$name", "Name", "@Function"].map(tokensFor);
type Token = ReturnType<typeof tokenize>[number];

function completeExpression(tokens: Token[]): boolean {
  let index = 0;
  const take = (kind: Token["t"]) => {
    if (tokens[index]?.t !== kind) return false;
    index++;
    return true;
  };

  function list(close: Token["t"], item: () => boolean): boolean {
    if (take(close)) return true;
    while (item()) {
      if (take(close)) return true;
      if (!take(comma)) return false;
      if (take(close)) return true;
    }
    return false;
  }

  function operand(): boolean {
    if (take(not) || take(minus)) return operand();
    if (take(leftParen)) return expression() && take(rightParen);
    if (take(leftBracket)) return list(rightBracket, expression);
    if (take(leftBrace)) return list(rightBrace, () => keys.has(tokens[index++]?.t) && take(colon) && expression());
    const token = tokens[index++];
    if (!token || !atoms.has(token.t) || (typeof token.v === "number" && !Number.isFinite(token.v))) return false;
    if (token.t === state && take(equals)) return expression();
    return (token.t !== component && token.t !== builtin) || !take(leftParen) || list(rightParen, expression);
  }

  function expression(): boolean {
    if (!operand()) return false;
    while (index < tokens.length) {
      if (take(question)) return expression() && take(colon) && expression();
      if (take(dot)) {
        if (!keys.has(tokens[index++]?.t)) return false;
      } else if (take(leftBracket)) {
        if (!expression() || !take(rightBracket)) return false;
      } else if (binary.has(tokens[index].t)) {
        index++;
        if (!operand()) return false;
      } else break;
    }
    return true;
  }

  return expression() && index === tokens.length;
}

function visibleStatements({ root, rootExpression }: ParseResult, source: string): Set<string> {
  const statements = new Set(split(tokenize(source)).map(({ id }) => id));
  const visible = new Set<string>();
  const seen = new Set<unknown>();
  const pending: unknown[] = [root, rootExpression];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);
    if (isElementNode(node) && node.statementId && statements.has(node.statementId)) visible.add(node.statementId);
    if ("componentId" in node && typeof node.componentId === "string" && statements.has(node.componentId)) {
      visible.add(node.componentId);
    }
    for (const child of Object.values(node)) pending.push(child);
  }
  return visible;
}

export function checkGeneratedPatch(
  original: string, patch: string, merged: string, parse: (source: string) => ParseResult,
): string | undefined {
  const body = patch.trim().replace(/^```[^\n]*\n([\s\S]+)\n[ \t]*```$/, "$1");
  const tokens = tokenize(body);
  const statements = split(tokens);
  const tokenCount = tokens.filter(({ t }) => t !== newline && t !== eof).length;
  if (parse(patch).meta.incomplete || !statements.length ||
    statements.reduce((sum, { tokens }) => sum + 2 + tokens.length, 0) !== tokenCount ||
    statements.some(({ tokens }) => !completeExpression(tokens))) {
    return "unfinished statement";
  }

  const next = parse(merged);
  if (!next.root && !next.rootExpression) return "the merged block has no usable entry";
  const visible = visibleStatements(next, merged);
  const replacements = new Map(statements.map(({ id, tokens }) => [id, parseExpression(tokens)]));
  for (const id of visibleStatements(parse(original), original)) {
    if (!visible.has(id) && replacements.get(id)?.k !== "Null") {
      return "the merged block would remove " + id + " without an explicit deletion";
    }
  }
}
