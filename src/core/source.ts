import { autoClose, split, tokenize } from "@openuidev/lang-core";

// Extract before inspecting assignments. Keep an unfinished last block while
// streaming, but require a closing fence for an atomic generated edit.
export function programBody(source: string): string;
export function programBody(source: string, requireClosed: true): string | undefined;
export function programBody(source: string, requireClosed = false) {
  if (!/^[ \t]*(?:`{3,}|~{3,})/m.test(source)) return source;
  const blocks: string[] = [];
  const outside: string[] = [];
  const assignment = /^\s*\$?[A-Za-z_]\w*\s*=(?!=)/;
  let marker = "";
  let quoted = false;
  let body: string[] | undefined;
  for (const line of source.split(/\r?\n/)) {
    const match = quoted ? null : /^[ \t]*(`{3,}|~{3,})[ \t]*(.*)$/.exec(line);
    // Fence-looking lines inside multiline strings are program text.
    if (!match && (body || quoted || assignment.test(line))) {
      for (let i = 0; i < line.length; i++) {
        if (quoted && line[i] === "\\") i++;
        else if (line[i] === '"') quoted = !quoted;
        else if (!quoted && (line[i] === "#" || line.startsWith("//", i))) break;
      }
    }
    if (marker) {
      // The spec lets any bare fence line close an open block.
      if (match && !match[2].trim()) {
        if (body) blocks.push(body.join("\n"));
        marker = "";
        body = undefined;
      } else body?.push(line);
    } else if (match && !match[2].includes(match[1])) {
      marker = match[1];
      const info = assignment.test(match[2]) ? match[2] : match[2].replace(/^[\w.+-]+\s+/, "");
      if (!/^openui-js(?:\s|$)/i.test(match[2])) body = assignment.test(info) ? [info] : [];
    } else outside.push(line);
  }
  if (marker && requireClosed) return;
  if (body) blocks.push(body.join("\n"));
  const startsProgram = (block: string) => assignment.test(block.replace(/^(\s*(?:\/\/|#)[^\n]*\n)+/, ""));
  if (blocks.some(startsProgram)) return blocks.join("\n");
  return outside.some(line => assignment.test(line)) || !blocks.length ? outside.join("\n") : blocks.join("\n");
}

const [colon, newline] = tokenize(":\n");

// Core 1.3 ends a top-level ternary at the colon. Join continuation
// lines using lexer positions so quoted newlines and offsets stay intact.
export function joinBranches(source: string) {
  if (!/:[ \t]*(?:(?:#|\/\/)[^\n]*)?\r?\n/.test(source)) return source;
  // A continued operand must not become part of a preceding line comment.
  source = source.replace(/"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|(?:#|\/\/)[^\n]*/g,
    match => match.startsWith("#") || match.startsWith("//") ? "" : match);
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

// Core accepts a bare identifier as a complete reference, even when it
// is just the start of a replacement component name.
export function streamingSource(source: string) {
  const pending = /(?:^|\n)[ \t]*(\$?\w+)\s*=\s*[@A-Za-z_$]\w*$/.exec(source);
  if (!pending || !pending.index) return source;
  const before = source.slice(0, pending.index);
  return split(tokenize(before)).some(({ id }) => id === pending[1]) ? before : source;
}

// The runtime uses a streaming parser even at completion. Preserve batch
// insertion order, closing a moved tail so it cannot absorb the next line.
export function settledSource(source: string) {
  const statements = split(tokenize(source));
  const latest = new Map(statements.map(statement => [statement.id, statement]));
  if (latest.size === statements.length) return { source, closedTail: false };
  const tail = statements.at(-1)!;
  let closedTail = false;
  const parts: string[] = [];
  let offset = 0;
  for (const statement of statements) {
    parts.push(source.slice(offset, statement.start));
    const last = latest.get(statement.id);
    if (last) {
      const raw = source.slice(last.start, last.end);
      if (last === tail && statement !== tail) {
        const closed = autoClose(raw.trimEnd());
        closedTail = closed.wasIncomplete;
        parts.push(closed.text);
      } else parts.push(raw);
      latest.delete(statement.id);
    }
    offset = statement.end ?? source.length;
  }
  return { source: parts.join("") + source.slice(offset), closedTail };
}
