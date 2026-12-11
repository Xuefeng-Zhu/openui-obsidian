import type { Editor } from "obsidian";
import type { Text } from "@codemirror/state";

export const openUIFenceTags = ["openui", "openui-lang"] as const;
type OpenUIFenceTag = typeof openUIFenceTags[number];

export interface OpenUIFence {
  tag: OpenUIFenceTag;
  from: number;
  to: number;
  source: string;
}

export function findOpenUIFence(doc: Text, offset: number, searchFromLine = 1): OpenUIFence | undefined {
  const cursorLine = doc.lineAt(offset).number;
  let opening: { marker: string; line: number; from: number; body: number; tag?: OpenUIFenceTag } | undefined;
  for (let number = searchFromLine; number <= doc.lines; number++) {
    const line = doc.line(number);
    if (!opening) {
      if (number > cursorLine) return;
      const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line.text);
      if (match && (match[1][0] === "~" || !match[2].includes("`"))) {
        const info = match[2].trim();
        opening = { marker: match[1], line: number, from: line.from, body: line.to + 1,
          tag: openUIFenceTags.find((tag) => tag === info) };
      }
      continue;
    }
    const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line.text)?.[1];
    if (!closing || closing[0] !== opening.marker[0] || closing.length < opening.marker.length) continue;
    if (opening.tag && cursorLine >= opening.line && cursorLine <= number) {
      return { tag: opening.tag, from: opening.from, to: line.to, source: doc.sliceString(opening.body, Math.max(opening.body, line.from - 1)) };
    }
    opening = undefined;
  }
}

export function fenceFor(source: string, prefix = "", suffix = "", tag: OpenUIFenceTag = openUIFenceTags[0]) {
  let size = 3;
  for (const match of source.matchAll(/^\s*(`{3,})/gm)) size = Math.max(size, match[1].length + 1);
  const backticks = "`".repeat(size);
  const opening = prefix + backticks + tag + "\n";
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
