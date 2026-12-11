import type { Editor } from "obsidian";

export function fenceFor(source: string, prefix = "", suffix = "") {
  let size = 3;
  for (const match of source.matchAll(/^\s*(`{3,})/gm)) size = Math.max(size, match[1].length + 1);
  const backticks = "`".repeat(size);
  const opening = prefix + backticks + "openui\n";
  return { opening, text: opening + source + (source.endsWith("\n") ? "" : "\n") + backticks + suffix };
}

export function fencePadding(doc: string, offset: number, trailingLine = false) {
  return {
    prefix: offset === 0 || doc[offset - 1] === "\n" ? "" : "\n",
    suffix: trailingLine || (offset !== doc.length && doc[offset] !== "\n") ? "\n" : "",
  };
}

export function insertProgram(editor: Editor, source: string) {
  const cursor = editor.getCursor();
  const { prefix, suffix } = fencePadding(editor.getValue(), editor.posToOffset(cursor));
  editor.transaction({ changes: [{ from: cursor, text: fenceFor(source, prefix, suffix).text }] }, "input.openui");
}
