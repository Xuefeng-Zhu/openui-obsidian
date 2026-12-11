import type { App as ObsidianApp } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../manifest.json";
import OpenUIPlugin from "../src/main";
import { App, Component, type Plugin } from "./mocks/obsidian";
import { enter, flush } from "./render-helper";

const program = `root = Stack([note, echo])
$note = "Draft"
note = Input("note", "Note", "text", null, $note)
echo = TextContent($note)`;

const disposables: (() => void)[] = [];
afterEach(() => { disposables.splice(0).forEach((dispose) => dispose()); });

async function loadPlugin(app = new App()) {
  const plugin = new OpenUIPlugin(app as unknown as ObsidianApp, manifest);
  const mock = plugin as unknown as Plugin;
  plugin.load();
  await vi.waitFor(() => expect(mock.codeBlocks.has("openui")).toBe(true));
  disposables.push(() => plugin.unload());
  return { plugin, mock, app, process: mock.codeBlocks.get("openui")! };
}

function context(path: string, line: number | null, docId = "doc") {
  const owner = new Component();
  owner.load();
  disposables.push(() => owner.unload());
  return {
    docId,
    sourcePath: path,
    frontmatter: null,
    getSectionInfo: () => line === null ? null : { text: "", lineStart: line, lineEnd: line + 5 },
    addChild: (child: unknown) => { owner.addChild(child as Component); },
    owner,
  };
}

function container() {
  const el = document.body.createDiv();
  disposables.push(() => el.remove());
  return el;
}

describe("Obsidian code blocks", () => {
  it("persists state per note and section across a plugin reload and resets only the active note", async () => {
    const first = await loadPlugin();
    const path = "Reports/One.md";
    const other = "Reports/Two.md";
    const file = await first.app.vault.create(path, "");
    await first.app.workspace.getLeaf().openFile(file);
    const block = container();
    const secondBlock = container();
    const otherBlock = container();
    first.process(program, block, context(path, 0));
    first.process(program, secondBlock, context(path, 30));
    first.process(program, otherBlock, context(other, 0));
    enter(block.querySelector("input")!, "Updated");
    enter(otherBlock.querySelector("input")!, "Independent");
    await flush();
    expect(secondBlock.querySelector("input")?.value).toBe("Draft");
    expect(block.querySelector('[data-statement="echo"]')?.textContent).toBe("Updated");
    first.plugin.unload();
    expect(block.childElementCount).toBe(0);

    const reloaded = await loadPlugin(first.app);
    reloaded.process(program, block, context(path, 0));
    reloaded.process(program, otherBlock, context(other, 0));
    expect(block.querySelector("input")?.value).toBe("Updated");
    expect(otherBlock.querySelector("input")?.value).toBe("Independent");
    const command = reloaded.mock.commands.get("reset-note-state")!;
    expect(command.checkCallback?.(true)).toBe(true);
    expect(command.checkCallback?.(false)).toBe(true);
    expect(block.querySelector("input")?.value).toBe("Draft");
    await flush();
    expect(await reloaded.mock.loadData()).toEqual({
      version: 1, files: { [other]: { "line:0": { $note: "Independent" } } },
    });
  });

  it("uses independent fallback identities for identical blocks and releases removed render children", async () => {
    const { process } = await loadPlugin();
    const ctx = context("Preview.md", null);
    const first = container();
    const second = container();
    process(program, first, ctx);
    process(program, second, ctx);
    enter(second.querySelector("input")!, "Second");
    await flush();
    expect(first.querySelector("input")?.value).toBe("Draft");
    expect(second.querySelector("input")?.value).toBe("Second");
    ctx.owner.unload();
    expect(first.childElementCount + second.childElementCount).toBe(0);
  });

  it("patches an existing block and displays parser diagnostics in a collapsible footer", async () => {
    const { process } = await loadPlugin();
    const el = container();
    const ctx = context("Preview.md", 5);
    process(program, el, ctx);
    const input = el.querySelector("input");
    process(program.replace("TextContent($note)", 'TextContent("Changed")'), el, ctx);
    expect(el.querySelector("input")).toBe(input);
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("Changed");
    process(program.replace("note, echo", "note, echo, bad") + "\nbad = UnknownComponent()", el, ctx);
    const details = el.querySelector<HTMLDetailsElement>("details.openui-diagnostics")!;
    const summary = details.querySelector("summary")!;
    expect(el.querySelector(".openui-content")?.nextElementSibling).toBe(details);
    expect(details.hidden).toBe(false);
    expect(details.open).toBe(false);
    expect(summary.textContent).toBe("1 OpenUI diagnostic");
    summary.click();
    expect(details.open).toBe(true);
    expect(details.querySelector("li code")?.textContent).toBe("unknown-component");
    expect(details.querySelector("li span")?.textContent).toContain("bad");
    expect(details.querySelector("li .openui-hint")?.textContent).toContain("Available components");
    expect(el.querySelector("input")).toBe(input);

    process(program, el, ctx);
    expect(details.hidden).toBe(true);
    expect(details.open).toBe(false);
    expect(details.querySelector("li")).toBeNull();
    expect(el.querySelector("input")).toBe(input);
  });
});

describe("OpenUI settings", () => {
  it("uses native settings rows and saves settings alongside existing block state", async () => {
    const { plugin, mock, process, app } = await loadPlugin();
    const el = container();
    process(program, el, context("Demo.md", 0));
    enter(el.querySelector("input")!, "Saved value");
    const tab = mock.settingTabs[0];
    tab.display();
    const rows = [...tab.containerEl.querySelectorAll(".setting-item")];
    expect(rows.map((row) => row.querySelector(".setting-item-name")?.textContent)).toEqual([
      "Base URL", "API key", "Model", "Temperature", "Max tokens", "Confirm before vault writes", "Persist state", "Render throttle (ms)",
    ]);
    const key = rows[1].querySelector("input")!;
    expect(key.type).toBe("password");
    enter(key, "test-only");
    enter(rows[3].querySelector("input")!, "1.2");
    enter(rows[4].querySelector("input")!, "-10");
    await flush();
    expect(plugin.settings.maxTokens).toBe(8192);
    expect(plugin.settings.temperature).toBe(1.2);
    expect(await mock.loadData()).toMatchObject({
      files: { "Demo.md": { "line:0": { $note: "Saved value" } } },
      settings: { apiKey: "test-only", temperature: 1.2 },
    });
    rows[6].querySelector<HTMLElement>('[role="checkbox"]')!.click();
    enter(el.querySelector("input")!, "Unsaved value");
    await flush();
    plugin.unload();
    const reloaded = await loadPlugin(app);
    reloaded.process(program, el, context("Demo.md", 0));
    expect(el.querySelector("input")?.value).toBe("Draft");
    expect(reloaded.plugin.settings.apiKey).toBe("test-only");
    expect(await reloaded.mock.loadData()).toMatchObject({
      files: { "Demo.md": { "line:0": { $note: "Saved value" } } },
      settings: { persistState: false },
    });
  });
});
