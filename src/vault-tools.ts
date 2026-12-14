import { getAllTags, normalizePath, type App, type TFile } from "obsidian";
import type { OpenUIError } from "@openuidev/lang-core";
import { z } from "zod/v4";
import type { ExtensionRegistry } from "./core/extensions";

const pathSchema = z.string().describe("Vault-relative Markdown path including .md");
const limitSchema = z.number().int().min(1).max(100).optional();
const noteInfo = z.object({ path: z.string(), title: z.string(), modified: z.number() });
const taskInfo = z.object({ path: z.string(), line: z.number(), text: z.string(), completed: z.boolean() });
const taskPattern = /^(\s*(?:>\s*)*(?:[-+*]|\d+[.)])\s+\[)([^\]\r\n])(\](?:[ \t]+|$))(.*)$/;

export function notePath(raw: string) {
  const path = raw.trim();
  if (!path || /[\\:\x00-\x1f\x7f]/.test(path) ||
    path.split("/").some((part) => !part.trim() || part.trim() === "." || part.trim() === "..") ||
    !/\.md$/i.test(path)) {
    throw new Error("Use a vault-relative Markdown path such as Projects/Plan.md.");
  }
  return normalizePath(path);
}

export type ConfirmWrite = (operation: string, path: string) => Promise<boolean>;

export const vaultWriteCancelled = "Vault write cancelled.";

// Core 1.3 converts rejected mutations to plain errors. Keep the rejection
// so the action stops before any follow-up steps (including form resets).
export function isCancelledVaultWrite(error: OpenUIError) {
  return error.source === "mutation" && error.code === "tool-error" &&
    ["create_note", "append_to_note", "set_frontmatter", "toggle_task"].includes(error.toolName ?? "") &&
    error.message === `Mutation "${error.toolName}" failed: ${vaultWriteCancelled}`;
}

export function registerVaultTools(app: App, api: ExtensionRegistry["api"], confirm: ConfirmWrite) {
  const { vault, metadataCache } = app;
  const register = api.registerTool;
  const info = (file: TFile) => ({ path: file.path, title: file.basename, modified: file.stat.mtime });
  const notes = () => vault.getMarkdownFiles().sort((a, b) => b.stat.mtime - a.stat.mtime || a.path.localeCompare(b.path));
  const fileAt = (path: string) => {
    const file = vault.getFileByPath(path);
    if (!file) throw new Error("Note not found: " + path);
    return file;
  };
  const frontmatter = (file: TFile) => {
    const { position: _position, ...fields } = metadataCache.getFileCache(file)?.frontmatter ?? {};
    return fields;
  };
  const tags = (file: TFile) => {
    const cache = metadataCache.getFileCache(file);
    return cache ? getAllTags(cache) ?? [] : [];
  };
  const write = async (operation: string, path: string, change: () => Promise<unknown>) => {
    if (!await confirm(operation, path)) throw new Error(vaultWriteCancelled);
    return change();
  };
  const writeToNote = (operation: string, rawPath: string, change: (file: TFile) => Promise<unknown>) => {
    const path = notePath(rawPath);
    const target = fileAt(path);
    return write(operation, path, () => {
      if (vault.getFileByPath(path) !== target) throw new Error("The target note changed before the write.");
      return change(target);
    });
  };

  register("search_notes", {
    kind: "query",
    description: "Search note paths and contents (case-insensitive substring). A #tag query matches that tag, including its subtags.",
    schema: z.object({ query: z.string(), limit: limitSchema }),
    output: z.array(noteInfo.extend({ excerpt: z.string(), frontmatter: z.record(z.string(), z.unknown()) })),
    async run({ query, limit = 20 }) {
      const needle = query.trim().toLowerCase();
      const results = [];
      for (const file of notes()) {
        const tagSearch = needle.startsWith("#");
        if (tagSearch && !tags(file).some((tag) => {
          const value = tag.toLowerCase();
          return value === needle || value.startsWith(needle + "/");
        })) continue;
        const source = await vault.cachedRead(file);
        const index = tagSearch ? 0 : source.toLowerCase().indexOf(needle);
        if (index < 0 && !file.path.toLowerCase().includes(needle)) continue;
        const start = Math.max(0, index - 50);
        results.push({
          ...info(file), excerpt: source.slice(start, start + 160).replace(/\s+/g, " ").trim(), frontmatter: frontmatter(file),
        });
        if (results.length >= limit) break;
      }
      return results;
    },
  });
  register("read_note", {
    kind: "query", description: "Read a Markdown note’s text.",
    schema: z.object({ path: pathSchema }),
    output: z.object({ path: z.string(), content: z.string() }),
    async run({ path }) {
      const file = fileAt(notePath(path));
      return { path: file.path, content: await vault.cachedRead(file) };
    },
  });
  register("get_frontmatter", {
    kind: "query", description: "Read the YAML frontmatter as a property object. Access fields as result.field.",
    schema: z.object({ path: pathSchema }), output: z.record(z.string(), z.unknown()),
    run({ path }) {
      return frontmatter(fileAt(notePath(path)));
    },
  });
  register("list_tasks", {
    kind: "query", description: "List Markdown tasks, optionally filtering by note path, search text and status. Lines are 1-based.",
    schema: z.object({
      path: pathSchema.optional(), query: z.string().optional(), status: z.enum(["all", "open", "done"]).optional(),
    }),
    output: z.array(taskInfo),
    async run({ path, query, status = "all" }) {
      const results = [];
      for (const file of path === undefined ? notes() : [fileAt(notePath(path))]) {
        const items = metadataCache.getFileCache(file)?.listItems?.filter((item) => item.task !== undefined);
        if (!items?.length) continue;
        const lines = (await vault.cachedRead(file)).split(/\r?\n/);
        for (const { position } of items) {
          const line = position.start.line;
          const task = taskPattern.exec(lines[line] ?? "");
          if (!task) continue;
          const completed = task[2] !== " ";
          if ((status === "done" && !completed) || (status === "open" && completed)) continue;
          const text = task[4];
          if (query && !text.toLowerCase().includes(query.toLowerCase())) continue;
          results.push({ path: file.path, line: line + 1, text, completed });
        }
      }
      return results;
    },
  });
  register("recent_notes", {
    kind: "query", description: "List recently modified Markdown notes, newest first. Modified is a Unix timestamp in milliseconds.",
    schema: z.object({ limit: limitSchema }), output: z.array(noteInfo),
    run({ limit = 10 }) { return notes().slice(0, limit).map(info); },
  });
  register("list_tags", {
    kind: "query", description: "List inline and frontmatter tags with their note counts.",
    schema: z.object({}), output: z.array(z.object({ tag: z.string(), count: z.number() })),
    run() {
      const counts = new Map<string, number>();
      for (const file of notes()) {
        for (const tag of new Set(tags(file).map((tag) => tag.toLowerCase()))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([tag, count]) => ({ tag, count }));
    },
  });
  register("create_note", {
    kind: "mutation", description: "Create a Markdown note in an existing vault folder. Fails if the file already exists.",
    schema: z.object({ path: pathSchema, content: z.string() }), output: noteInfo,
    run({ path, content }) {
      const safePath = notePath(path);
      return write("Create note", safePath, async () => info(await vault.create(safePath, content)));
    },
  });
  register("append_to_note", {
    kind: "mutation", description: "Append exact text to a Markdown note. Include any needed newlines.",
    schema: z.object({ path: pathSchema, text: z.string() }), output: noteInfo,
    run: ({ path, text }) => writeToNote("Append to note", path, async (file) => {
      await vault.process(file, (content) => content + text);
      return info(file);
    }),
  });
  register("set_frontmatter", {
    kind: "mutation", description: "Set a YAML frontmatter property on a Markdown note.",
    schema: z.object({
      path: pathSchema, key: z.string().trim().min(1).refine((key) => !Object.hasOwn(Object.prototype, key) && key !== "prototype"),
      value: z.json(),
    }),
    output: noteInfo,
    run: ({ path, key, value }) => writeToNote("Set frontmatter property " + key, path, async (file) => {
      await app.fileManager.processFrontMatter(file, (frontmatter) => { frontmatter[key] = value; });
      return info(file);
    }),
  });
  register("toggle_task", {
    kind: "mutation", description: "Toggle the Markdown checkbox on a 1-based line returned by list_tasks.",
    schema: z.object({ path: pathSchema, line: z.number().int().min(1) }), output: taskInfo,
    async run({ path: rawPath, line }) {
      const path = notePath(rawPath);
      const target = fileAt(path);
      const expected = (await vault.read(target)).split(/\r?\n/)[line - 1];
      const task = taskPattern.exec(expected ?? "");
      if (!task) throw new Error("No Markdown task on line " + line + ".");
      return write("Toggle task on line " + line, path, async () => {
        if (vault.getFileByPath(path) !== target) throw new Error("The target note changed before the write.");
        const completed = task[2] === " ";
        await vault.process(target, (source) => {
          const pieces = source.split(/(\r?\n)/);
          const index = (line - 1) * 2;
          if (pieces[index] !== expected) throw new Error("The task changed before the write.");
          pieces[index] = task[1] + (completed ? "x" : " ") + task[3] + task[4];
          return pieces.join("");
        });
        return { path: target.path, line, text: task[4], completed };
      });
    },
  });
}
