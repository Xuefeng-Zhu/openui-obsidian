import { autoClose, split, tokenize } from "@openuidev/lang-core";

const [colon, newline] = tokenize(":\n");

// Core 1.3 ends a top-level ternary at the colon. Join continuation
// lines using lexer positions so quoted newlines and offsets stay intact.
export function joinBranches(source: string) {
  if (!/:\s*\n/.test(source)) return source;
  const chars = source.split("");
  let afterColon = false;
  for (const token of tokenize(source)) {
    if (token.t === newline.t) {
      // A prose introduction can end in a colon. Core recognizes Markdown
      // fences only at the start of a line, including after indentation.
      if (afterColon && token.start !== undefined && !/^[ \t]*```/.test(source.slice(token.start + 1))) {
        chars[token.start] = " ";
      }
    } else afterColon = token.t === colon.t;
  }
  return chars.join("");
}

// Core's streaming parser protects previous definitions even on its final
// pass. Present each name once, in first-definition order as in batch mode.
export function settledSource(source: string) {
  const statements = split(tokenize(source));
  const latest = new Map(statements.map((statement) => [statement.id, statement]));
  if (latest.size === statements.length) return source;
  // Keep a potentially unfinished final statement at the tail. Otherwise
  // its unclosed quotes or brackets could swallow intervening statements.
  const tail = autoClose(source).wasIncomplete ? statements.at(-1) : undefined;
  const parts: string[] = [];
  let offset = 0;
  for (const statement of statements) {
    parts.push(source.slice(offset, statement.start));
    const last = latest.get(statement.id);
    if (last && (last !== tail || statement === tail)) {
      parts.push(source.slice(last.start, last.end));
      latest.delete(statement.id);
    }
    offset = statement.end ?? source.length;
  }
  return parts.join("") + source.slice(offset);
}
