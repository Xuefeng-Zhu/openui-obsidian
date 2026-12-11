import type { App as ObsidianApp } from "obsidian";
import { expect, it, vi } from "vitest";
import { ExtensionRegistry } from "../src/core/extensions";
import { notePath, registerVaultTools } from "../src/vault-tools";
import { App } from "./mocks/obsidian";

it.each(["../secret.md", "/root.md", "a/../b.md", "C:/escape.md", "\\server\\file.md", "a//b.md", "a/./b.md", "a/ .. /b.md", "a.txt", "file.md\0"])(
  "rejects unsafe or non-Markdown paths (%s)", (path) => { expect(() => notePath(path)).toThrow("vault-relative"); },
);

it("reads indexed notes, frontmatter, Markdown tasks and tags, and writes only to confirmed paths", async () => {
  const app = new App();
  const registry = new ExtensionRegistry(() => {});
  const confirm = vi.fn(async () => true);
  registerVaultTools(app as unknown as ObsidianApp, registry.api, confirm);
  const dispatch = registry.dispatchTool;
  const file = await app.vault.create("Book.md", "# Title\r\n- [ ] Read book\r\n- [x] Reserve copy");
  const pos = (line: number) => ({ start: { line, col: 0, offset: 0 }, end: { line, col: 0, offset: 0 } });
  app.metadataCache.setFileCache(file, {
    tags: [{ tag: "#reading/next" }], frontmatter: { title: "The Book", tags: ["reading/next"] },
    listItems: [{ task: " ", parent: -1, position: pos(1) }, { task: "x", parent: -1, position: pos(2) }],
  });

  expect(await dispatch("query", "search_notes", { query: "read book", limit: 1 })).toMatchObject([{ path: file.path }]);
  expect(await dispatch("query", "search_notes", { query: "#reading" })).toMatchObject([{ path: file.path }]);
  expect(await dispatch("query", "read_note", { path: file.path })).toMatchObject({ content: expect.stringContaining("Title") });
  expect(await dispatch("query", "get_frontmatter", { path: file.path })).toMatchObject({ title: "The Book" });
  expect(await dispatch("query", "list_tasks", { path: file.path, query: "book", status: "open" })).toEqual([
    { path: file.path, line: 2, text: "Read book", completed: false },
  ]);
  expect(await dispatch("query", "recent_notes", {})).toMatchObject([{ path: file.path, title: "Book" }]);
  expect(await dispatch("query", "list_tags", {})).toEqual([{ tag: "#reading/next", count: 1 }]);
  await expect(dispatch("mutation", "create_note", { path: "../bad.md", content: "" })).rejects.toThrow("vault-relative");
  expect(confirm).not.toHaveBeenCalled();

  expect(await dispatch("mutation", "toggle_task", { path: file.path, line: 2 })).toMatchObject({ completed: true });
  expect(await app.vault.read(file)).toBe("# Title\r\n- [x] Read book\r\n- [x] Reserve copy");
  await dispatch("mutation", "set_frontmatter", { path: file.path, key: "status", value: "done" });
  expect(await dispatch("query", "get_frontmatter", { path: file.path })).toMatchObject({ status: "done" });
  await dispatch("mutation", "create_note", { path: "New.md", content: "# New" });
  expect(await app.vault.read(app.vault.getFileByPath("New.md")!)).toBe("# New");
  expect(confirm.mock.calls).toEqual([
    ["Toggle task on line 2", "Book.md"], ["Set frontmatter property status", "Book.md"], ["Create note", "New.md"],
  ]);
});
