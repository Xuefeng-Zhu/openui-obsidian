import { z } from "zod/v4";
import { execFileSync } from "node:child_process";
import { isolateHistory, undoDepth } from "@codemirror/commands";
import { reactive } from "@openuidev/lang-core/runtime";
import type { App as ObsidianApp } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../manifest.json";
import { ExtensionRegistry } from "../src/core/extensions";
import OpenUIPlugin from "../src/main";
import { App, Component, MarkdownView, type Plugin } from "./mocks/obsidian";
import { enter, flush } from "./render-helper";

const program = `root = Stack([note, echo])
$note = "Draft"
note = Input("note", "Note", "text", null, $note)
echo = TextContent($note)`;

const disposables: (() => void)[] = [];
afterEach(() => {
  disposables.splice(0).forEach((dispose) => dispose());
  document.querySelectorAll(".notice").forEach((notice) => notice.remove());
});

async function loadPlugin(app = new App()) {
  const plugin = new OpenUIPlugin(app as unknown as ObsidianApp, manifest);
  const mock = plugin as unknown as Plugin;
  plugin.load();
  await vi.waitFor(() => expect(mock.codeBlocks.has("openui")).toBe(true));
  disposables.push(() => plugin.unload());
  return { plugin, mock, app, process: mock.codeBlocks.get("openui")! };
}

function context(path: string, line: number | null, docId = "doc", text = "") {
  const owner = new Component();
  owner.load();
  disposables.push(() => owner.unload());
  return {
    docId,
    sourcePath: path,
    frontmatter: null,
    getSectionInfo: () => line === null ? null : { text, lineStart: line, lineEnd: line + 5 },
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
  it.each([false, true])("contains native component failures and recovers (streaming %s)", async (streaming) => {
    const { plugin } = await loadPlugin();
    plugin.api.registerComponent("FlakyWidget", {
      description: "A label that can fail to render.",
      props: z.object({ label: z.string() }),
      render({ el }, { label }) {
        const child = el.querySelector("strong") ?? el.createEl("strong");
        child.setText(label);
        if (label === "broken") throw new Error("Widget rejected the label");
      },
    });
    const el = container();
    const owner = new Component();
    owner.load();
    disposables.push(() => owner.unload());
    const onError = vi.fn();
    const renderer = plugin.createRenderer(el, owner as never, "Errors.md", { callbacks: () => ({ onError }) });
    const render = (label: string) => renderer.replace(
      `root = Stack([TextContent("Before"), widget, TextContent("After")])\nwidget = FlakyWidget("${label}")`,
      streaming,
    );
    const diagnostic = el.querySelector("details")!;
    const content = el.querySelector(".openui-content")!;
    renderer.replace('root = Stack([TextContent("Before"), widget, TextContent("After")])\nwidget = FlakyWidget("broken")');
    expect(content.textContent).toBe("BeforeAfter");
    expect(content.querySelector('[data-statement="widget"]')).toBeNull();
    expect(diagnostic.textContent).toContain("render-error");
    expect(diagnostic.textContent).toContain("Widget rejected the label");
    if (streaming) {
      onError.mockClear();
      renderer.push("\n");
      expect(content.textContent).toBe("BeforeAfter");
      expect(diagnostic.hidden).toBe(true);
      expect(onError.mock.calls).toEqual([[[]]]);
    }
    render("Working");
    const label = content.querySelector("strong");
    expect(label?.textContent).toBe("Working");
    expect(diagnostic.hidden).toBe(true);
    render("broken");
    expect(content.querySelector("strong")).toBe(label);
    expect(content.textContent).toBe("BeforeWorkingAfter");
    expect(diagnostic.hidden).toBe(streaming);
    render("Recovered");
    if (streaming) renderer.end();
    expect(content.querySelector("strong")).toBe(label);
    expect(content.textContent).toBe("BeforeRecoveredAfter");
    expect(diagnostic.hidden).toBe(true);
    if (streaming) {
      expect(onError.mock.calls).toEqual([[[]]]);
      render("broken");
      expect(diagnostic.hidden).toBe(true);
      renderer.end();
      expect(diagnostic.textContent).toContain("render-error");
      expect(onError).toHaveBeenCalledTimes(2);
    }
  });

  it("keeps the last working controls and handlers when a widget update throws", async () => {
    const { plugin } = await loadPlugin();
    const workingInput = vi.fn();
    const brokenInput = vi.fn();
    const brokenClick = vi.fn();
    plugin.api.registerComponent("FlakyControls", {
      description: "Interactive controls that can fail to update.",
      props: z.object({ label: z.string() }),
      render({ el }, { label }) {
        const input = el.querySelector<HTMLInputElement>('input[type="text"]') ??
          el.createEl("input", { attr: { type: "text" } });
        const check = el.querySelector<HTMLInputElement>('input[type="checkbox"]') ??
          el.createEl("input", { attr: { type: "checkbox" } });
        const select = el.querySelector("select") ?? el.createEl("select");
        if (!select.options.length) {
          select.createEl("option", { text: "First" });
          select.createEl("option", { text: "Second" });
        }
        input.value = label;
        input.oninput = label === "broken" ? brokenInput : workingInput;
        if (label === "broken") {
          input.onclick = brokenClick;
          check.checked = false;
          check.indeterminate = false;
          select.selectedIndex = 0;
          throw new Error("Widget update failed");
        }
        check.checked = true;
        check.indeterminate = true;
        select.selectedIndex = 1;
      },
    });
    const el = container();
    const owner = new Component();
    owner.load();
    disposables.push(() => owner.unload());
    const renderer = plugin.createRenderer(el, owner as never, "Errors.md");
    const render = (label: string) => renderer.replace(
      `root = Stack([TextContent("Before"), widget, TextContent("After")])\nwidget = FlakyControls("${label}")`,
    );
    render("Working");
    const input = el.querySelector<HTMLInputElement>('input[type="text"]')!;
    const check = el.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const select = el.querySelector("select")!;
    input.focus();
    input.setSelectionRange(1, 4, "backward");
    render("broken");

    expect(el.querySelector('input[type="text"]')).toBe(input);
    expect(input.value).toBe("Working");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([1, 4, "backward"]);
    expect(check.checked).toBe(true);
    expect(check.indeterminate).toBe(true);
    expect(select.selectedIndex).toBe(1);
    expect(el.querySelector(".openui-content")?.textContent).toContain("BeforeFirstSecondAfter");
    expect(el.querySelector("details")?.textContent).toContain("Widget update failed");
    input.click();
    enter(input, "Still interactive");
    expect(workingInput).toHaveBeenCalledOnce();
    expect(brokenInput).not.toHaveBeenCalled();
    expect(brokenClick).not.toHaveBeenCalled();

    render("Recovered");
    expect(input.value).toBe("Recovered");
    expect(el.querySelector("details")?.hidden).toBe(true);
  });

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

  it("migrates line-based state and restores it after a closed note moves down", async () => {
    const path = "Migrated.md";
    const note = "```openui\n" + program + "\n```";
    const first = await loadPlugin();
    const file = await first.app.vault.create(path, note);
    await first.mock.saveData({ version: 1, files: { [path]: { "line:0": { $note: "Legacy" } } } });
    first.plugin.unload();

    const { process, mock } = await loadPlugin(first.app);
    const el = container();
    const original = context(path, 0, "original", note);
    process(program, el, original);
    expect(el.querySelector("input")?.value).toBe("Legacy");
    original.owner.unload();
    await flush();
    const saved = z.object({ files: z.record(z.string(), z.record(z.string(), z.unknown())) })
      .parse(await mock.loadData());
    expect(saved.files[path]).not.toHaveProperty("line:0");
    expect(Object.values(saved.files[path])).toEqual([{ $note: "Legacy" }]);

    const moved = "# Heading\n\n" + note;
    await first.app.vault.modify(file, moved);
    process(program, el, context(path, 2, "reopened", moved));
    expect(el.querySelector("input")?.value).toBe("Legacy");
  });

  it("restores identical fences separately after moving and renaming the note", async () => {
    const { app, process, plugin } = await loadPlugin();
    const note = "```openui\n" + program + "\n```";
    const secondLine = note.split("\n").length + 1;
    const before = note + "\n\n" + note;
    const file = await app.vault.create("Old.md", before);
    const first = container();
    const second = container();
    const firstContext = context(file.path, 0, "original", before);
    const secondContext = context(file.path, secondLine, "original", before);
    process(program, second, secondContext);
    process(program, first, firstContext);
    enter(first.querySelector("input")!, "First");
    enter(second.querySelector("input")!, "Second");
    await flush();

    const oldPath = file.path;
    await app.vault.rename(file, "Renamed.md");
    enter(second.querySelector("input")!, "Second after rename");
    firstContext.owner.unload();
    secondContext.owner.unload();
    const after = "# Heading\n\n" + before;
    await app.vault.modify(file, after);
    await flush();
    plugin.unload();

    const reloaded = await loadPlugin(app);
    reloaded.process(program, first, context(file.path, 2, "reopened", after));
    reloaded.process(program, second, context(file.path, secondLine + 2, "reopened", after));
    expect(first.querySelector("input")?.value).toBe("First");
    expect(second.querySelector("input")?.value).toBe("Second after rename");
    expect(await reloaded.mock.loadData()).not.toHaveProperty(["files", oldPath]);
  });

  it.each(["hash", "line"])("migrates %s state to a marker and restores the counter after a label edit", async (legacy) => {
    const { app, plugin, mock, process } = await loadPlugin();
    const source = `root = Stack([readout, Button("Add", Action([@Set($count, $count + 1)]))])
$count = 0
readout = TextContent("Count: " + $count)`;
    const fence = (body: string) => "```openui\n" + body + "\n```";
    const marker = "\n%% openui-id: counter %%";
    const file = await app.vault.create("Counter.md", fence(source));
    const el = container();
    if (legacy === "line") {
      await mock.saveData({ version: 1, files: { [file.path]: { "line:0": { $count: 1 } } } });
    } else {
      process(source, el, context(file.path, 0, "unmarked", fence(source)));
      el.querySelector("button")?.click();
      await flush();
      expect(el.querySelector('[data-statement="readout"]')?.textContent).toBe("Count: 1");
    }
    plugin.unload();

    const marked = await loadPlugin(app);
    await app.vault.modify(file, fence(source) + marker);
    marked.process(source, el, context(file.path, 0, "marked", await app.vault.read(file)));
    expect(el.querySelector('[data-statement="readout"]')?.textContent).toBe("Count: 1");
    await flush();
    expect(await marked.mock.loadData()).toEqual({
      version: 1, files: { [file.path]: { "id:counter": { $count: 1 } } },
    });
    marked.plugin.unload();

    const edited = source.replace("Count:", "Current count:");
    await app.vault.modify(file, fence(edited) + marker);
    const reopened = await loadPlugin(app);
    reopened.process(edited, el, context(file.path, 0, "reopened", await app.vault.read(file)));
    expect(el.querySelector('[data-statement="readout"]')?.textContent).toBe("Current count: 1");
  });

  it.each([true, false])("keeps identical fences independent with unique or duplicate markers (unique %s)", async (unique) => {
    const { app, plugin, process } = await loadPlugin();
    const fence = (id: string) => "```openui\n" + program + "\n```\n%% openui-id: " + id + " %%";
    const a = fence("first");
    const b = fence(unique ? "second" : "first");
    const secondLine = a.split("\n").length + 1;
    const before = a + "\n\n" + b;
    const file = await app.vault.create("Twins.md", before);
    const first = container();
    const second = container();
    process(program, first, context(file.path, 0, "original", before));
    process(program, second, context(file.path, secondLine, "original", before));
    enter(first.querySelector("input")!, "First");
    enter(second.querySelector("input")!, "Second");
    await flush();
    plugin.unload();

    const after = b + "\n\n" + a;
    await app.vault.modify(file, after);
    const reopened = await loadPlugin(app);
    reopened.process(program, first, context(file.path, 0, "reopened", after));
    reopened.process(program, second, context(file.path, secondLine, "reopened", after));
    expect(first.querySelector("input")?.value).toBe(unique ? "Second" : "First");
    expect(second.querySelector("input")?.value).toBe(unique ? "First" : "Second");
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

  it("releases registered DOM and vault listeners and tool timers across 50 block lifecycles", async () => {
    const { plugin, process, app } = await loadPlugin();
    const action = vi.fn();
    plugin.api.registerAction("Probe", action);
    const read = vi.fn().mockResolvedValue("Loaded");
    const { z } = await import("zod/v4");
    plugin.api.registerTool("probe_query", { schema: z.object({}), description: "Probe", kind: "query", run: read });
    const source = `root = Stack([Button("Probe", @Probe()), Callout("info", "Notice", "Body", $visible), TextContent(data)])
$visible = true
data = Query("probe_query", {}, "Pending", 1)`;
    expect(app.vault.listenerCount()).toBe(4);
    expect(app.metadataCache.listenerCount()).toBe(2);
    vi.useFakeTimers();
    try {
      const el = container();
      for (let index = 0; index < 50; index++) {
        const ctx = context("Lifecycle.md", 0);
        process(source, el, ctx);
        const detached = el.querySelector<HTMLButtonElement>("button")!;
        await vi.advanceTimersByTimeAsync(0);
        expect(el.textContent).toContain("Loaded");
        expect(vi.getTimerCount()).toBeGreaterThanOrEqual(2);
        ctx.owner.unload();
        detached.click();
        expect(el.childElementCount).toBe(0);
        expect(vi.getTimerCount()).toBe(0);
      }
      app.vault.trigger("modify");
      expect(vi.getTimerCount()).toBe(1);
      plugin.unload();
      expect(app.vault.listenerCount()).toBe(0);
      expect(app.metadataCache.listenerCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(read).toHaveBeenCalledTimes(50);
      expect(action).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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

describe("active library and vault tools", () => {
  it("binds custom inputs and submits the nearest form from a custom button", async () => {
    const { plugin, process } = await loadPlugin();
    plugin.api.registerComponent("WidgetInput", {
      props: z.object({ name: z.string(), value: reactive(z.string().optional()) }),
      description: "An extension text field.",
      render(ctx, props) {
        const input = ctx.el.querySelector("input") ?? ctx.el.createEl("input");
        const field = ctx.bindField(props.name, props.value);
        const value = field.value ?? "";
        if (input.value !== value) input.value = value;
        input.oninput = () => field.setValue(input.value);
      },
    });
    plugin.api.registerComponent("WidgetSubmit", {
      props: z.object({ action: z.unknown() }),
      description: "An extension submit button.",
      render(ctx, props) {
        const button = ctx.el.querySelector("button") ?? ctx.el.createEl("button", { text: "Send" });
        button.type = "button";
        button.onclick = () => { void ctx.dispatchAction("Send", props.action, { submit: true }); };
      },
    });
    const submit = vi.fn();
    plugin.api.registerAction("SaveWidget", submit);
    const el = container();
    const ctx = context("Widgets.md", 0);
    process(`root = Stack([bound, echo, left, right])
$message = "Draft"
bound = WidgetInput("message", $message)
echo = TextContent($message)
left = Form("left", Buttons([]), [FormControl("Entry", WidgetInput("entry"))])
right = Form("right", Buttons([WidgetSubmit(@SaveWidget())]), [
  FormControl("Entry", WidgetInput("entry")),
  FormControl("Required", Input("required", "", "text", {required: true}))
])`, el, ctx);

    const bound = el.querySelector<HTMLInputElement>('[data-statement="bound"] input')!;
    expect(bound.value).toBe("Draft");
    enter(bound, "Updated");
    await flush();
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("Updated");

    const left = el.querySelector<HTMLInputElement>('[data-statement="left"] input')!;
    const right = el.querySelector<HTMLInputElement>('[data-statement="right"] [data-component="WidgetInput"] input')!;
    const required = el.querySelector<HTMLInputElement>('[data-statement="right"] [data-component="Input"] input')!;
    const button = el.querySelector<HTMLButtonElement>('[data-component="WidgetSubmit"] button')!;
    enter(left, "Other form");
    await flush();
    expect(right.value).toBe("");
    enter(right, "Current form");
    button.click();
    await flush();
    expect(submit).not.toHaveBeenCalled();
    expect(required.getAttribute("aria-invalid")).toBe("true");

    enter(required, "Valid");
    button.click();
    await flush();
    expect(submit).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      formName: "right",
      formState: { right: {
        entry: { value: "Current form", componentType: "WidgetInput" },
        required: { value: "Valid", componentType: "input" },
      } },
    }), expect.anything());
    ctx.owner.unload();
    button.click();
    await flush();
    expect(submit).toHaveBeenCalledOnce();
  });

  it("binds inputs from a separately bundled consumer and includes the bindings in the prompt", async () => {
    const { plugin } = await loadPlugin();
    const consumer = `
      import { reactive } from "@openuidev/lang-core/runtime";
      import { z } from "zod/v4";
      export function install(api) {
        for (const [name, value, bindingProps] of [
          ["ForeignInput", reactive(z.string()), ["value"]],
          ["HostInput", api.reactive(z.string()), []]
        ]) {
          api.registerComponent(name, {
            props: z.object({ value }),
            bindingProps,
            description: "A bundled input.",
            render(ctx, props) {
              const input = ctx.el.querySelector("input") ?? ctx.el.createEl("input");
              const field = ctx.bindField(name, props.value);
              if (input.value !== field.value) input.value = field.value;
              input.oninput = () => field.setValue(input.value);
            }
          });
        }
      }
    `;
    const bundle = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { build } from "esbuild";
      const result = await build({
        stdin: { contents: ${JSON.stringify(consumer)}, resolveDir: process.cwd() },
        bundle: true, format: "iife", globalName: "Consumer", write: false, minify: true
      });
      process.stdout.write(result.outputFiles[0].text);
    `], { encoding: "utf8" });
    const install = new Function(bundle + "\nreturn Consumer.install;")() as
      (api: typeof plugin.api) => void;
    install(plugin.api);

    const el = container();
    const renderer = plugin.createRenderer(el, plugin, "Bundled.md");
    disposables.push(() => renderer.dispose());
    renderer.replace('root = Stack([ForeignInput($x), HostInput($x), echo])\n$x = "Old"\necho = TextContent($x)');
    const [foreign, host] = el.querySelectorAll("input");
    expect(foreign.value).toBe("Old");
    enter(foreign, "New");
    await flush();
    expect(renderer.state.$x).toBe("New");
    expect(host.value).toBe("New");
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("New");
    expect(plugin.systemPrompt).toContain("ForeignInput(value: $binding<string>)");
    expect(plugin.systemPrompt).toContain("HostInput(value: $binding<string>)");
  }, 15000);

  it("registers typed functions in live blocks and the prompt until disposed", async () => {
    const { plugin, process } = await loadPlugin();
    const el = container();
    process(`root = Stack([TextContent("Default: " + @Percent(3)),
  TextContent("Explicit: " + @Percent(3, 4)),
  TextContent("Bad arg: " + (@Percent("bad", 4) == null ? "rejected" : "accepted")),
  TextContent("Bad return: " + (@Percent(3, 0) == null ? "rejected" : "accepted"))])`, el, context("Functions.md", 0));
    const fn = vi.fn(({ part, total }: { part: number; total: number }) =>
      total === 0 ? (123 as unknown as string) : Math.round(100 * part / total) + "%");
    const remove = plugin.api.registerFunction("Percent", {
      params: z.object({ part: z.number(), total: z.number().default(10) }),
      returns: z.string(),
      description: "Format part divided by total as a percentage.",
      fn,
    });
    const content = el.querySelector(".openui-content")!;
    expect(plugin.systemPrompt).toContain("Percent(part: number");
    expect(content.textContent).toContain("Default: 30%Explicit: 75%Bad arg: rejectedBad return: rejected");
    expect(fn).toHaveBeenCalledWith({ part: 3, total: 10 });
    expect(fn).not.toHaveBeenCalledWith({ part: "bad", total: 4 });
    expect(fn).toHaveBeenCalledWith({ part: 3, total: 0 });
    remove();
    expect(plugin.systemPrompt).not.toContain("Percent(part: number");
    expect(content.textContent).not.toContain("30%");
    expect(el.querySelector("details")?.textContent).toContain("unknown-function");
  });

  it.each(["inventorySlot", "_Inventory"])("rejects %s before publishing a component", (name) => {
    const changed = vi.fn();
    const registry = new ExtensionRegistry(changed);
    const original = registry.library;
    const slot = {
      props: z.object({ item: z.string() }),
      description: "An inventory slot.",
      render() {},
    };

    expect(() => registry.api.registerComponent(name, slot)).toThrow(name);
    expect(changed).not.toHaveBeenCalled();
    expect(registry.library).toBe(original);
    expect(registry.library.components).not.toHaveProperty(name);

    registry.api.registerComponent("InventorySlot", slot);
    expect(changed).toHaveBeenCalledOnce();
    expect(registry.library.components).toHaveProperty("InventorySlot");
  });

  it("registers a component, typed action and query in mounted blocks and the system prompt", async () => {
    const { plugin, process } = await loadPlugin();
    const { z } = await import("zod/v4");
    const el = container();
    process(`root = Stack([panel, go])
$label = "Live"
panel = SamplePanel(data.name, [TextContent($label)])
data = Query("sample_data", {name: "Vault data"}, {name: ""})
go = Button("Run action", @SampleAction($label))`, el, context("Demo.md", 0));
    const run = vi.fn(({ name }: { name: string }) => ({ name }));
    const action = vi.fn();
    const removeComponent = plugin.api.registerComponent("SamplePanel", {
      props: z.object({ title: z.string(), children: z.array(z.unknown()) }),
      description: "A native sample panel.",
      render(ctx, props, children) {
        const title = ctx.el.querySelector("h3") ?? ctx.el.createEl("h3");
        title.setText(props.title ?? "");
        children(ctx.el.querySelector("section") ?? ctx.el.createEl("section"));
      },
    });
    const removeTool = plugin.api.registerTool("sample_data", {
      schema: z.object({ name: z.string() }), output: z.object({ name: z.string() }),
      kind: "query", description: "Sample tool for the active library.", run,
    });
    const removeAction = plugin.api.registerAction("SampleAction", action, {
      schema: z.object({ label: z.string() }), description: "An action from an extension.",
    });
    expect(plugin.systemPrompt).toContain("SamplePanel(title: string");
    expect(plugin.systemPrompt).toContain("SampleAction(label: string)");
    expect(plugin.systemPrompt).toContain("sample_data(name: string)");
    expect(plugin.systemPrompt).toContain("search_notes(query: string");
    await vi.waitFor(() => expect(el.querySelector("h3")?.textContent).toBe("Vault data"));
    expect(run).toHaveBeenCalledWith({ name: "Vault data" });
    expect(el.querySelector("section")?.textContent).toBe("Live");
    el.querySelector<HTMLButtonElement>('[data-statement="go"] button')!.click();
    await flush();
    expect(action).toHaveBeenCalledWith(expect.objectContaining({
      type: "SampleAction", params: { label: "Live" },
    }), expect.objectContaining({ sourcePath: "Demo.md", state: { $label: "Live" } }));

    removeAction();
    el.querySelector<HTMLButtonElement>('[data-statement="go"] button')!.click();
    await flush();
    expect(action).toHaveBeenCalledOnce();
    removeTool();
    removeComponent();
    expect(el.querySelector("h3")).toBeNull();
    expect(plugin.systemPrompt).not.toMatch(/SampleAction|SamplePanel|sample_data/);
    expect(el.querySelector(".openui-diagnostics")?.textContent).toContain("unknown-component");
  });

  it("unregisters mutation tools and keeps newer registrations when an old disposer runs again", async () => {
    const { plugin, process } = await loadPlugin();
    const { z } = await import("zod/v4");
    const run = vi.fn();
    const tool = { schema: z.object({ label: z.string() }), description: "Record a label.", kind: "mutation", run } as const;
    expect(() => plugin.api.registerAction("continue_conversation", vi.fn())).toThrow("reserves the action name");
    expect(() => plugin.api.registerAction("OpenUrl", vi.fn())).toThrow();
    const dispose = plugin.api.registerTool("record_label", tool);
    expect(() => plugin.api.registerTool("record_label", tool)).toThrow("already registered");
    const el = container();
    const ctx = context("Demo.md", 0);
    const code = `root = Stack([Button("Record", @Run(save))])
save = Mutation("record_label", {label: "Keep"})`;
    const click = () => el.querySelector<HTMLButtonElement>('[data-component="Button"] button')!.click();
    process(code.replace('"Keep"', '42'), el, ctx);
    click();
    await vi.waitFor(() => expect(el.textContent).toContain("Invalid arguments for record_label"));
    expect(run).not.toHaveBeenCalled();

    dispose();
    expect(plugin.systemPrompt).not.toContain("record_label");
    process(code, el, ctx);
    click();
    await vi.waitFor(() => expect(el.textContent).toContain("Mutation save failed"));
    expect(run).not.toHaveBeenCalled();

    const disposeReplacement = plugin.api.registerTool("record_label", tool);
    dispose();
    expect(plugin.systemPrompt).toContain("record_label(label: string)");
    click();
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith({ label: "Keep" }));
    disposeReplacement();
  });

  it("blocks mutation tools invoked through Query, including computed names", async () => {
    const { plugin, process, app } = await loadPlugin();
    plugin.updateSettings({ confirmVaultWrites: false });
    const el = container();
    process(`root = Stack([TextContent(bad.path)])
$tool = "create_note"
bad = Query($tool, {path: "Unexpected.md", content: "oops"}, {path: ""})`, el, context("Demo.md", 0));
    await vi.waitFor(() => expect(el.querySelector(".openui-failures")?.textContent).toContain("Query bad failed"));
    expect(app.vault.getFileByPath("Unexpected.md")).toBeNull();
  });

  it("reports the original missing tool names and keeps reads out of Mutation", async () => {
    const { plugin } = await loadPlugin();
    const read = vi.fn();
    plugin.api.registerTool("widget_lookup", {
      kind: "query", schema: z.object({}), description: "Look up widget data.", run: read,
    });
    const onError = vi.fn();
    const el = container();
    const renderer = plugin.createRenderer(el, plugin, "Tools.md", { callbacks: () => ({ onError }) });
    renderer.replace(`root = Stack([TextContent(result.label), Button("Run", @Run(attempt))])
$tool = "mutation:unregistered"
result = Query($tool, {}, {label: "Waiting"})
attempt = Mutation("widget_lookup", {})`);
    await vi.waitFor(() => expect(onError).toHaveBeenLastCalledWith(expect.arrayContaining([
      expect.objectContaining({
        source: "query", code: "tool-not-found", toolName: "mutation:unregistered",
        message: 'Query tool "mutation:unregistered" not found',
        hint: expect.stringContaining("widget_lookup"),
      }),
    ])));
    el.querySelector<HTMLButtonElement>('[data-component="Button"] button')!.click();
    await vi.waitFor(() => expect(onError).toHaveBeenLastCalledWith(expect.arrayContaining([
      expect.objectContaining({
        source: "mutation", code: "tool-not-found", toolName: "widget_lookup",
        message: 'Mutation tool "widget_lookup" not found',
      }),
    ])));
    for (const selector of ["details", ".openui-failures"]) {
      const messages = el.querySelector(selector)?.textContent;
      expect(messages).toContain('Query tool "mutation:unregistered" not found');
      expect(messages).toContain('Mutation tool "widget_lookup" not found');
      expect(messages).not.toMatch(/query:mutation:unregistered|mutation:widget_lookup/);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("refreshes queries on direct vault writes and coalesces vault and metadata events", async () => {
    const app = new App();
    const file = await app.vault.create("Demo.md", "Initial");
    const { process } = await loadPlugin(app);
    const read = vi.spyOn(app.vault, "cachedRead");
    const el = container();
    process(`root = Stack([TextContent(source.content), TextContent(meta.status)])
source = Query("read_note", {path: "Demo.md"}, {content: ""})
meta = Query("get_frontmatter", {path: "Demo.md"}, {})`, el, context("Demo.md", 0));
    await vi.waitFor(() => expect(el.textContent).toContain("Initial"));
    expect(read).toHaveBeenCalledOnce();

    vi.useFakeTimers();
    try {
      await app.vault.modify(file, "Edited without a metadata event");
      await vi.advanceTimersByTimeAsync(150);
      expect(el.textContent).toContain("Edited without a metadata event");
      expect(read).toHaveBeenCalledTimes(2);

      await app.vault.modify(file, "Latest text");
      await vi.advanceTimersByTimeAsync(100);
      app.metadataCache.setFileCache(file, { frontmatter: { status: "Indexed status" } });
      app.metadataCache.trigger("resolved");
      await vi.advanceTimersByTimeAsync(149);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(3);
      expect(el.textContent).toContain("Latest text");
      expect(el.textContent).toContain("Indexed status");
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes one deferred vault refresh after a non-polling query settles", async () => {
    const app = new App();
    const file = await app.vault.create("Demo.md", "Initial");
    const { plugin } = await loadPlugin(app);
    const read = vi.spyOn(app.vault, "cachedRead");
    const el = container();
    const renderer = plugin.createRenderer(el, plugin, "Demo.md");
    renderer.replace('root = Stack([TextContent(source.content)])\n' +
      'source = Query("read_note", {path: "Demo.md"}, {content: ""})');
    await vi.waitFor(() => expect(el.textContent).toContain("Initial"));

    vi.useFakeTimers();
    try {
      renderer.push("\n");
      await app.vault.modify(file, "Intermediate");
      await vi.advanceTimersByTimeAsync(150);
      await app.vault.modify(file, "Latest");
      await vi.advanceTimersByTimeAsync(150);
      expect(read).toHaveBeenCalledOnce();
      expect(el.textContent).toContain("Initial");
      renderer.end();
      await vi.advanceTimersByTimeAsync(300);
      expect(read).toHaveBeenCalledTimes(2);
      expect(el.textContent).toContain("Latest");
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires confirmation, reports cancellation, and refreshes queries on metadata changes", async () => {
    const { process, app } = await loadPlugin();
    const file = await app.vault.create("Demo.md", "Initial");
    const el = container();
    process(`root = Stack([TextContent(read.content), Button("Add text", @Run(append))])
read = Query("read_note", {path: "Demo.md"}, {content: ""})
append = Mutation("append_to_note", {path: "Demo.md", text: " updated"})`, el, context("Demo.md", 0));
    await vi.waitFor(() => expect(el.textContent).toContain("Initial"));
    const add = el.querySelector<HTMLButtonElement>('[data-component="Button"] button')!;
    add.click();
    const dialog = () => document.querySelector('[role="dialog"]');
    expect(dialog()?.textContent).toContain("Demo.md");
    expect(await app.vault.read(file)).toBe("Initial");
    [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click();
    await vi.waitFor(() => expect(el.textContent).toContain("Vault write cancelled"));
    expect(el.textContent).not.toContain("failed");
    expect(el.querySelector('[aria-label="Retry mutation append"]')).toBeNull();
    expect(el.querySelector("details.openui-diagnostics:not([hidden])")).toBeNull();
    expect(await app.vault.read(file)).toBe("Initial");
    add.click();
    [...dialog()!.querySelectorAll("button")].find((button) => button.textContent === "Confirm write")!.click();
    await vi.waitFor(async () => expect(await app.vault.read(file)).toBe("Initial updated"));
    await vi.waitFor(() => expect(el.textContent).toContain("Initial updated"));
    expect(el.textContent).not.toContain("Vault write cancelled");
    await app.vault.modify(file, "Updated elsewhere");
    app.metadataCache.trigger("changed", file);
    app.metadataCache.trigger("resolved");
    await vi.waitFor(() => expect(el.textContent).toContain("Updated elsewhere"));
  });

  it("rejects a confirmed write if the note at the displayed path was replaced", async () => {
    const { plugin, process, app } = await loadPlugin();
    const file = await app.vault.create("Demo.md", "Original");
    const el = container();
    process(`root = Stack([Button("Add text", @Run(append))])
append = Mutation("append_to_note", {path: "Demo.md", text: " updated"})`, el, context("Demo.md", 0));
    const add = el.querySelector<HTMLButtonElement>('[data-component="Button"] button')!;
    add.click();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Append to note");
    await app.vault.rename(file, "Moved.md");
    const replacement = await app.vault.create("Demo.md", "Replacement");
    [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Confirm write")!.click();
    await vi.waitFor(() => expect(el.textContent).toContain("The target note changed before the write."));
    expect(await app.vault.read(file)).toBe("Original");
    expect(await app.vault.read(replacement)).toBe("Replacement");

    add.click();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    plugin.unload();
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(await app.vault.read(replacement)).toBe("Replacement");
  });
});

describe("OpenUI system prompt", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows the active prompt, updates with registrations, and copies the displayed source", async () => {
    const { plugin, mock } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    mock.commands.get("show-system-prompt")!.callback!();
    const dialog = document.querySelector('[role="dialog"]')!;
    const source = dialog.querySelector("textarea")!;
    expect(source.readOnly).toBe(true);
    expect(source.value).toBe(plugin.systemPrompt);
    expect(source.value).not.toContain("test-only");
    const dispose = plugin.api.registerAction("PreviewGreeting", vi.fn());
    expect(source.value).toContain("@PreviewGreeting()");
    dialog.querySelector("button")!.click();
    expect(writeText).toHaveBeenCalledWith(plugin.systemPrompt);
    dispose();
    expect(source.value).not.toContain("PreviewGreeting");
  });
});

describe("OpenUI chat pane", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(["end", "error", "stop"])("shows decoded deltas and completes only on clean end (%s)", async (outcome) => {
    const { plugin } = await loadPlugin();
    plugin.updateSettings({ renderThrottleMs: 0 });
    const chat = (await plugin.openChat())!;
    const pane = chat.contentEl;
    const remember = vi.fn();
    const chunks = ['root = Stack([title])\n', 'title = TextContent("Online', ' now")'];
    const frames: unknown[] = [];
    const busy = () => pane.querySelector(".openui-content")?.getAttribute("aria-busy");
    await chat.showResponse("Status", "", async function* () {
      for (const chunk of chunks) {
        yield chunk;
        frames.push([pane.querySelector(".openui-stack")?.textContent, busy(), remember.mock.calls.length]);
      }
      if (outcome === "error") throw new Error("Disconnected");
      if (outcome === "stop") [...pane.querySelectorAll("button")].find((el) => el.textContent === "Stop")!.click();
    }, remember);
    expect(frames).toEqual([["", "true", 0], ["Online", "true", 0], ["Online now", "true", 0]]);
    expect(pane.querySelector(".openui-stack")?.textContent).toBe("Online now");
    const status = pane.querySelector('[aria-live="polite"]')?.textContent;
    if (outcome === "end") {
      expect(status).toBe("Done");
      expect(remember).toHaveBeenCalledExactlyOnceWith(chunks.join(""));
      expect(busy()).toBeNull();
    } else {
      expect(status).toBe(outcome === "stop" ? "Stopped" : "Error — Disconnected");
      expect(remember).not.toHaveBeenCalled();
      expect(busy()).toBeNull();
    }
  });

  it("completes only the active program after a decoded content replacement", async () => {
    const { plugin } = await loadPlugin();
    plugin.updateSettings({ renderThrottleMs: 0 });
    const chat = (await plugin.openChat())!;
    const remember = vi.fn();
    const source = 'root = TextContent("Café ✨")';
    await chat.showResponse("Status", "", async function* () {
      yield ']]>openui:content?library=test\r\nroot = TextContent("Old version")';
      yield "]]>openui:content\n" + source;
      yield '\n]]>openui:context\n{"internal":true}\n]]>openui:end\n';
    }, remember);
    expect(chat.contentEl.querySelector(".openui-content")?.textContent).toBe("Café ✨");
    expect(remember).toHaveBeenCalledExactlyOnceWith(source);
  });

  it("opens from ribbon and command, streams via the native renderer, and follows up with state", async () => {
    const { plugin, mock, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const encoder = new TextEncoder();
    let response!: ReadableStreamDefaultController<Uint8Array>;
    const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(new ReadableStream({
      start(controller) { response = controller; },
    })));
    vi.stubGlobal("fetch", request);
    mock.ribbonIcons[0].click();
    mock.commands.get("open-chat")?.callback?.();
    await vi.waitFor(() => expect(app.workspace.getLeavesOfType("openui-chat")).toHaveLength(1));
    const pane = app.workspace.getLeavesOfType("openui-chat")[0].view!.contentEl;
    const button = (label: string) => [...pane.querySelectorAll("button")].find((el) => el.textContent === label)!;
    const send = (content: string) => response.enqueue(encoder.encode("data: " + JSON.stringify({
      choices: [{ delta: { content } }],
    }) + "\n\n"));
    const finish = () => response.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    enter(pane.querySelector("textarea")!, "Build a tracker");
    button("Send").click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const first = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(first.messages[0].content).toBe(plugin.systemPrompt);
    expect(first.messages[0].content).toContain("search_notes");
    expect(first.messages[1]).toEqual({ role: "user", content: "Build a tracker" });
    send('root = Stack([title, field, form])\ntitle = TextContent("Tracker")\n$label = "Defaults"\n');
    await vi.waitFor(() => expect(pane.textContent).toContain("Tracker"));
    const title = pane.querySelector('[data-statement="title"]');
    expect(pane.querySelector('[aria-live="polite"]')?.textContent).toBe("Streaming…");
    send(`field = Input("label", "Label", "text", null, $label)
form = Form("tracker", Buttons([next]), [FormControl("Notes", Input("notes"))])
next = Button("Continue", @ToAssistant("Refine it", "tracker"))`);
    finish();
    await vi.waitFor(() => expect(pane.querySelector('[aria-live="polite"]')?.textContent).toBe("Done"));
    expect(pane.querySelector('[data-statement="title"]')).toBe(title);

    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    button("Copy source").click();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('TextContent("Tracker")'));
    enter(pane.querySelector<HTMLInputElement>('input[aria-label="label"]')!, "Edited");
    enter(pane.querySelector("form input")!, "From the form");
    button("Continue").click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const second = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(second.messages[2]).toMatchObject({ role: "assistant", content: expect.stringContaining("root = Stack") });
    const [message, block] = second.messages[3].content.split("\n\nOpenUI block context (JSON):\n");
    expect(message).toBe("Refine it");
    expect(JSON.parse(block)).toMatchObject({
      state: { $label: "Edited" }, form: { tracker: { notes: { value: "From the form" } } }, context: "tracker",
    });
    const partial = 'root = Stack([Button("Resume", @ToAssistant("Keep going"))])\n';
    send(partial);
    await vi.waitFor(() => expect(button("Resume")).toBeDefined());
    button("Stop").click();
    await vi.waitFor(() => expect(pane.textContent).toContain("Stopped"));
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(button("Resume").disabled).toBe(true);
    enter(pane.querySelector("textarea")!, "Keep going");
    button("Send").click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    const third = JSON.parse(String(request.mock.calls[2][1]?.body));
    expect(third.messages.slice(3)).toEqual([
      { role: "user", content: "Keep going" },
    ]);
    send('root = Stack([TextContent("Resumed")])');
    finish();
    await vi.waitFor(() => expect(pane.textContent).toContain("Resumed"));
  });

  it("opens chat from a note action with its current program and bound state", async () => {
    const { plugin, process, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const content = 'root = Stack([TextContent("Expanded note")])';
    const response = "data: " + JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n";
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(response));
    vi.stubGlobal("fetch", request);
    const code = program.replace("note, echo", "note, echo, next") + '\nnext = Button("Follow up", @ToAssistant("Expand this note"))';
    const el = container();
    process(code, el, context("Notes/Report.md", 0));
    enter(el.querySelector("input")!, "Current value");
    el.querySelector<HTMLButtonElement>('[data-statement="next"] button')!.click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    const send = JSON.parse(String(request.mock.calls[0][1]?.body)).messages[1].content;
    const [message, block] = send.split("\n\nOpenUI block context (JSON):\n");
    expect(message).toBe("Expand this note");
    expect(JSON.parse(block)).toMatchObject({ sourcePath: "Notes/Report.md", source: code, state: { $note: "Current value" } });
    const leaves = app.workspace.getLeavesOfType("openui-chat");
    expect(leaves).toHaveLength(1);
    await vi.waitFor(() => expect(leaves[0].view?.contentEl.textContent).toContain("Expanded note"));
  });

  it("shows provider failures through an aria-live status", async () => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":{"message":"test-only invalid"}}', { status: 401 })));
    const view = await plugin.openChat();
    const pane = app.workspace.getLeavesOfType("openui-chat")[0].view!.contentEl;
    expect(view).toBeDefined();
    enter(pane.querySelector("textarea")!, "Generate");
    [...pane.querySelectorAll("button")].find((el) => el.textContent === "Send")!.click();
    await vi.waitFor(() => expect(pane.querySelector('[aria-live="polite"]')?.textContent).toContain("Error — HTTP 401"));
    expect(pane.textContent).not.toContain("test-only");
  });

  it("cancels chat and releases its controls on unload while preserving the workspace pane", async () => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const cancel = vi.fn();
    const response = new ReadableStream<Uint8Array>({ cancel });
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(response));
    vi.stubGlobal("fetch", request);
    const view = (await plugin.openChat())!;
    const leaf = app.workspace.getLeavesOfType("openui-chat")[0];
    const prompt = view.contentEl.querySelector("textarea")!;
    enter(prompt, "Generate");
    view.contentEl.querySelector<HTMLButtonElement>("button")!.click();
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    plugin.unload();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(app.workspace.getLeavesOfType("openui-chat")).toEqual([leaf]);
    expect(leaf.view).toBe(view);
    expect(view.contentEl.childElementCount).toBe(0);
    prompt.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(request).toHaveBeenCalledOnce();
  });
});

describe("streaming into a Markdown editor", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  async function openEditor(app: App, path: string, source: string) {
    const leaf = app.workspace.getLeaf();
    await leaf.openFile(await app.vault.create(path, source));
    const note = new MarkdownView(leaf);
    leaf.view = note;
    note.load();
    const editor = note.editor!;
    editor.setValue(source);
    disposables.push(() => leaf.detach());
    return { editor, note };
  }

  function provider() {
    const encoder = new TextEncoder();
    let response!: ReadableStreamDefaultController<Uint8Array>;
    const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(new ReadableStream({
      start(controller) { response = controller; },
    })));
    vi.stubGlobal("fetch", request);
    return {
      request,
      send(content: string) {
        response.enqueue(encoder.encode("data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n"));
      },
      finish(reason: string | null = "stop", done = true) {
        if (reason) response.enqueue(encoder.encode("data: " + JSON.stringify({
          choices: [{ finish_reason: reason }],
        }) + "\n\n"));
        if (done) response.enqueue(encoder.encode("data: [DONE]\n\n"));
        response.close();
      },
    };
  }

  it("keeps both inputs through a delayed draft host swap and final undo grouping", async () => {
    const { plugin, app, process } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const path = "Growing.md";
    const { editor, note } = await openEditor(app, path, "");
    const network = provider();
    const task = plugin.noteStreams.start(...[editor, note, "Build"] as unknown as Parameters<typeof plugin.noteStreams.start>);
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    const source = 'root = Stack([bound,local,extra])\n$x = "init"\nbound = Input("Name",null,null,null,$x)\nlocal = Input("Note")\n';
    network.send(source);
    await vi.waitFor(() => expect(editor.getValue()).toContain(source));
    const first = container();
    const ctx = context(path, 0, "preview", editor.getValue());
    process(source, first, ctx);
    const [bound, local] = first.querySelectorAll("input");
    enter(bound, "changed");
    enter(local, "local");
    local.focus();
    local.setSelectionRange(1, 3);
    first.remove();
    ctx.owner.unload();
    await flush();
    const extra = 'extra = TextContent("Added")';
    network.send(extra);
    await vi.waitFor(() => expect(editor.getValue()).toContain(extra));
    const replacement = container();
    process(source + extra, replacement, context(path, 0, "preview", editor.getValue()));
    expect(replacement.querySelector("input")).toBe(bound);
    expect(document.activeElement).toBe(local);
    network.finish();
    await task;
    expect([...replacement.querySelectorAll("input")].map(field => field.value)).toEqual(["changed", "local"]);
    expect([local.selectionStart, local.selectionEnd]).toEqual([1, 3]);
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe("");
  });

  it("restores an unbound field across source mode, a patch and undo", async () => {
    const { plugin, app, process } = await loadPlugin();
    const path = "Transient.md";
    const source = 'root = Stack([Input("note"),label])\nlabel = TextContent("Original")';
    const { editor, note } = await openEditor(app, path, "```openui\n" + source + "\n```\n");
    const mount = (code: string) => {
      const el = container();
      const ctx = context(path, 0, "preview", editor.getValue());
      process(code, el, ctx);
      return { input: el.querySelector("input")!, owner: ctx.owner };
    };
    const first = mount(source);
    enter(first.input, "local");
    first.owner.unload();
    await flush();
    editor.setCursor({ line: 1, ch: 0 });
    const args = [editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>;
    plugin.noteStreams.applyPatch(plugin.noteStreams.editTarget(...args)!, 'label = TextContent("Changed")');
    const second = mount(source.replace("Original", "Changed"));
    expect(second.input.value).toBe("local");
    second.owner.unload();
    expect(editor.undo()).toBe(true);
    expect(mount(source).input.value).toBe("local");
  });

  it("keeps the live preview controls and open sections through editor changes and a host replacement", async () => {
    const { app, process } = await loadPlugin();
    const path = "Preview.md";
    const source = `root = Stack([tabs, sections])
tabs = Tabs([first, second])
first = TabItem("first", "First", [TextContent("Overview")])
second = TabItem("second", "Second", [label, Form("entry", Buttons([]), [FormControl("Note", field)])])
label = TextContent("Original")
field = Input("note")
sections = Accordion([AccordionItem("one", "One", [TextContent("First body")]),
  AccordionItem("two", "Two", [TextContent("Second body")])])`;
    const { editor } = await openEditor(app, path, "```openui\n" + source + "\n```\n");
    const original = container();
    const originalContext = context(path, 0, "live-preview");
    process(source, original, originalContext);
    const tabs = [...original.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[0].focus();
    tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(tabs[1]);
    const [, openSection] = [...original.querySelectorAll<HTMLDetailsElement>(".openui-accordion details")];
    openSection.querySelector("summary")!.click();
    expect(openSection.open).toBe(true);
    const input = original.querySelector("input")!;
    enter(input, "Remember me");
    input.focus();
    input.setSelectionRange(1, 4);
    const pane = input.closest<HTMLElement>('[role="tabpanel"]')!;
    pane.scrollTop = 32;
    const index = editor.getValue().indexOf("Original");
    editor.cm.dispatch({ changes: [{ from: 0, insert: "Title\n" }, { from: index, to: index + 8, insert: "Updated" }] });
    expect(original.querySelector('[data-statement="label"]')?.textContent).toBe("Updated");
    expect(original.querySelector("input")).toBe(input);

    original.remove();
    originalContext.owner.unload();
    const replacement = container();
    process(source.replace("Original", "Updated"), replacement, context(path, 1, "live-preview"));
    await flush();
    expect(replacement.querySelector("input")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["Remember me", 1, 4]);
    expect(pane.scrollTop).toBe(32);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(replacement.querySelector('details[data-value="two"]')).toBe(openSection);
    expect(openSection.open).toBe(true);
  });

  it.each(["typing", "patch"])("retains state after editing one of two identical unmarked fences (%s)", async (mode) => {
    const { app, plugin, process } = await loadPlugin();
    const path = "Counters.md";
    const source = `root = Stack([readout, Button("Add", @Set($count, $count + 1))])
$count = 0
readout = TextContent("Total: " + $count)`;
    const updated = source.replace("Total:", "Updated:");
    const fence = "```openui\n" + source + "\n```";
    const markdown = fence + "\n\n" + fence;
    const secondLine = fence.split("\n").length + 1;
    const { editor, note } = await openEditor(app, path, markdown);
    const first = container();
    const second = container();
    const firstContext = context(path, 0, "live-preview", markdown);
    const secondContext = context(path, secondLine, "live-preview", markdown);
    process(source, second, secondContext);
    process(source, first, firstContext);
    first.querySelector("button")!.click();
    second.querySelector("button")!.click();
    second.querySelector("button")!.click();
    firstContext.owner.unload();
    secondContext.owner.unload();

    if (mode === "patch") {
      editor.setCursor({ line: 2, ch: 0 });
      const args = [editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>;
      plugin.noteStreams.applyPatch(plugin.noteStreams.editTarget(...args)!, 'readout = TextContent("Updated: " + $count)');
    } else {
      const from = markdown.indexOf("Total:");
      editor.cm.dispatch({ changes: { from, to: from + "Total:".length, insert: "Updated:" } });
    }
    const edited = editor.getValue();
    expect(edited).toBe(markdown.replace("Total:", "Updated:"));

    process(source, second, context(path, secondLine, "live-preview", edited));
    process(updated, first, context(path, 0, "live-preview", edited));
    expect(first.textContent).toContain("Updated: 1");
    expect(second.textContent).toContain("Total: 2");
    await flush();
    plugin.unload();

    const reopened = await loadPlugin(app);
    reopened.process(updated, first, context(path, 0, "reopened", edited));
    reopened.process(source, second, context(path, secondLine, "reopened", edited));
    expect(first.textContent).toContain("Updated: 1");
    expect(second.textContent).toContain("Total: 2");
  });

  it("opens the editor prompt, renders a partial fence, preserves other edits, and undoes the completed fence together", async () => {
    const { plugin, mock, process, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const { note, editor } = await openEditor(app, "Draft.md", "Before\nAfter");
    editor.setCursor({ line: 1, ch: 0 });
    const network = provider();
    const ask = mock.commands.get("ask-into-note")!.editorCheckCallback!;
    const targets = [editor, note] as unknown as Parameters<typeof ask> extends [boolean, ...infer T] ? T : never;
    expect(ask(true, ...targets)).toBe(true);
    expect(ask(false, ...targets)).toBe(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    enter(dialog.querySelector("textarea")!, "Build a counter");
    [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Ask")!.click();
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    expect(editor.getValue()).toBe("Before\n```openui\n\n```\nAfter");

    const code = 'root = Stack([title, controls])\ntitle = TextContent("Counter")';
    network.send(code);
    await vi.waitFor(() => expect(editor.getValue()).toContain(code));
    const el = container();
    process(code, el, context("Draft.md", 1));
    expect(el.querySelector('[data-statement="title"]')?.textContent).toBe("Counter");
    expect(el.querySelector('[role="status"]')?.textContent).toBe("Rendering OpenUI…");

    editor.cm.dispatch({ changes: { from: 0, insert: "Intro\n" } });
    network.send('\r\ncontrols = Button("Go", @ToAssistant("Continue"))');
    network.finish();
    await vi.waitFor(() => expect(plugin.noteStreams.draft).toBeUndefined());
    expect(editor.getValue()).toBe("Intro\nBefore\n```openui\n" + code +
      '\ncontrols = Button("Go", @ToAssistant("Continue"))\n```\nAfter');
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe("Intro\nBefore\nAfter");
    expect(editor.redo()).toBe(true);
    expect(editor.getValue()).toContain(code);
  });

  it("batches editor changes and stops if the user edits inside the draft", async () => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 60 });
    const { editor, note } = await openEditor(app, "Draft.md", "");
    const network = provider();
    const args = [editor, note, "Build a UI"] as unknown as Parameters<typeof plugin.noteStreams.start>;
    const dispatch = vi.spyOn(editor.cm, "dispatch");
    const task = plugin.noteStreams.start(...args);
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send("root = ");
    network.send('Stack([TextContent("Preview")])');
    await vi.waitFor(() => expect(editor.getValue()).toContain("Preview"));
    expect(dispatch).toHaveBeenCalledTimes(2);

    const from = editor.getValue().indexOf("Preview");
    editor.cm.dispatch({ changes: { from, to: from + 7, insert: "User edit" } });
    await task;
    expect(editor.getValue()).toContain("User edit");
    expect(plugin.noteStreams.draft).toBeUndefined();
    expect(network.request.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });

  it.each(["openui", "openui-lang"])("applies a pasted §7 patch to the live block, retains field state and supports one undo (%s)", async (tag) => {
    const { mock, app } = await loadPlugin();
    const source = program.replace("note, echo", "note, echo, gone") + '\ngone = TextContent("Remove me")';
    const markdown = "Before\n```" + tag + "\n" + source + "\n```\nAfter";
    const { editor, note } = await openEditor(app, "Patch.md", markdown);
    const el = container();
    mock.codeBlocks.get(tag)!(source, el, context("Patch.md", 1));
    const input = el.querySelector("input")!;
    enter(input, "Keep this");
    editor.setCursor({ line: 3, ch: 0 });

    const patch = mock.commands.get("patch-note-block")!.editorCheckCallback!;
    const targets = [editor, note] as unknown as Parameters<typeof patch> extends [boolean, ...infer T] ? T : never;
    expect(patch(false, ...targets)).toBe(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    enter(dialog.querySelector("textarea")!,
      '```openui-lang\nroot = Stack([note, echo, added])\necho = TextContent("Changed")\nadded = TextContent($note)\ngone = null\n```');
    [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Apply patch")!.click();
    expect(el.querySelector("input")).toBe(input);
    expect(input.value).toBe("Keep this");
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("Changed");
    expect(el.querySelector('[data-statement="added"]')?.textContent).toBe("Keep this");
    expect(el.querySelector('[data-statement="gone"]')).toBeNull();
    expect(editor.getValue()).toContain('\nadded = TextContent($note)\n```\nAfter');
    expect(editor.getValue()).not.toContain("gone");
    expect(editor.getValue()).toContain("\n```" + tag + "\n");
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe(markdown);
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("Keep this");
    expect(el.querySelector("input")).toBe(input);
  });

  it("keeps a streamed note answer live while an edit patch arrives and merges only at stream end", async () => {
    const { plugin, mock, app, process } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const { editor, note } = await openEditor(app, "Streamed.md", "");
    const network = provider();
    const args = [editor, note, "Build an editable note"] as unknown as Parameters<typeof plugin.noteStreams.start>;
    const original = plugin.noteStreams.start(...args);
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send(program);
    await vi.waitFor(() => expect(editor.getValue()).toContain(program));
    const el = container();
    process(program, el, context("Streamed.md", 0));
    network.finish();
    await original;
    const input = el.querySelector("input")!;
    enter(input, "Saved during editing");

    editor.setCursor({ line: 2, ch: 0 });
    const edit = mock.commands.get("edit-note-block")!.editorCheckCallback!;
    expect(edit(false, ...args.slice(0, 2) as unknown as Parameters<typeof edit> extends [boolean, ...infer T] ? T : never)).toBe(true);
    const dialog = document.querySelector('[role="dialog"]')!;
    enter(dialog.querySelector("textarea")!, "Add a second field.");
    [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Edit")!.click();
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(2));
    const { messages } = JSON.parse(String(network.request.mock.calls[1][1]?.body));
    expect(messages[0].content).toMatch(/patch/i);
    expect(messages[2]).toEqual({ role: "assistant", content: program });

    network.send("root = Stack([note, echo, later])\n");
    await flush();
    expect(editor.getValue()).toContain(program);
    expect(el.querySelector('[data-statement="echo"]')?.textContent).toBe("Saved during editing");
    network.send('later = TextContent("Added")');
    network.finish();
    await vi.waitFor(() => expect(editor.getValue()).toContain('later = TextContent("Added")'));
    expect(el.querySelector('[data-statement="later"]')?.textContent).toBe("Added");
    expect(el.querySelector("input")).toBe(input);
    expect(input.value).toBe("Saved during editing");
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toContain(program);
  });

  it.each([
    ["length", true, "token limit"],
    ["content_filter", true, "content filter"],
    [null, true, "stream ended before completion"],
    [null, false, "stream ended before completion"],
    ["stop", true, "unfinished statement"],
  ] as const)("preserves the original fence and undo history on an incomplete patch (%s, DONE %s)",
    async (reason, done, detail) => {
      const { plugin, app } = await loadPlugin();
      plugin.updateSettings({ apiKey: "test-only" });
      const source = 'root = Stack([a, b])\na = TextContent("A")\nb = TextContent("B")';
      const markdown = "Before\n```openui\n" + source + "\n```\nAfter";
      const { editor, note } = await openEditor(app, "Patch.md", markdown);
      editor.setCursor({ line: 2, ch: 0 });
      const args = [editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>;
      const target = plugin.noteStreams.editTarget(...args)!;
      const network = provider();
      const dispatch = vi.spyOn(editor.cm, "dispatch");
      const pending = plugin.noteStreams.streamPatch(target, "Change A");
      await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
      network.send("root = Stack([a");
      network.finish(reason, done);
      await pending;

      expect(editor.getValue()).toBe(markdown);
      expect(dispatch).not.toHaveBeenCalled();
      const notice = Array.from(document.querySelectorAll(".notice"))
        .find((el) => el.textContent?.includes("edit incomplete (" + detail + ")"));
      expect(notice).toBeDefined();
      if (reason === "length") {
        notice!.querySelector("button")!.click();
        await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(2));
        network.send('a = TextContent("Changed A")');
        network.finish();
        await vi.waitFor(() => expect(editor.getValue()).toContain("Changed A"));
        expect(editor.undo()).toBe(true);
        expect(editor.getValue()).toBe(markdown);
      }
    });

  it.each([
    ["root = a ?", "unfinished statement"],
    ["root = 1", "no usable entry"],
    ['a = TextContent("Changed")\nb =', "unfinished statement"],
    ['a = TextContent($x ? "yes" :)', "unfinished statement"],
    ['a = TextContent("Changed") +', "unfinished statement"],
    ['a = TextContent("Changed") "ignored"', "unfinished statement"],
    ['a = TextContent(true ? "New" "Old")', "unfinished statement"],
    ['```openui\na = TextContent("Changed")\n```\n```openui\nroot = Stack([a', "unfinished statement"],
  ])("rejects a stopped generated edit before changing the document or history (%s)", async (patch, detail) => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const source = 'root = Stack([a, b])\na = TextContent("A")\nb = TextContent("B")';
    const markdown = "```openui\n" + source + "\n```\n";
    const { editor, note } = await openEditor(app, "Patch.md", markdown);
    editor.cm.dispatch({ changes: { from: 0, insert: "Before\n" }, annotations: isolateHistory.of("full") });
    const historyBefore = undoDepth(editor.cm.state);
    editor.setCursor({ line: 2, ch: 0 });
    const target = plugin.noteStreams.editTarget(...[editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>)!;
    const network = provider();
    const task = plugin.noteStreams.streamPatch(target, "Change A");
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send(patch);
    network.finish("stop", true);
    await task;
    expect(editor.getValue()).toBe("Before\n" + markdown);
    expect(undoDepth(editor.cm.state)).toBe(historyBefore);
    expect(Array.from(document.querySelectorAll(".notice"), (notice) => notice.textContent).join("\n")).toContain(detail);
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe(markdown);
  });

  it.each([
    ['a = TextContent(true ? "New" : "Old")\nb = null', 'root = Stack([a, b])\na = TextContent(true ? "New" : "Old")'],
    ['root = Stack([a])', 'root = Stack([a])\na = TextContent("A")'],
    ['Here is the change: 5" tall.\n```openui\na = TextContent("Changed")\n```',
      'root = Stack([a, b])\na = TextContent("Changed")\nb = TextContent("B")'],
    ['a = TextContent("Hello" "small")', 'root = Stack([a, b])\na = TextContent("Hello" "small")\nb = TextContent("B")'],
  ])("applies a complete generated patch in one undo step (%s)", async (patch, expected) => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const source = 'root = Stack([a, b])\na = TextContent("A")\nb = TextContent("B")';
    const markdown = "```openui\n" + source + "\n```\n";
    const { editor, note } = await openEditor(app, "Patch.md", markdown);
    editor.setCursor({ line: 2, ch: 0 });
    const historyBefore = undoDepth(editor.cm.state);
    const target = plugin.noteStreams.editTarget(...[editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>)!;
    const network = provider();
    const task = plugin.noteStreams.streamPatch(target, "Edit the block");
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send(patch);
    network.finish();
    await task;
    expect(editor.getValue()).toBe("```openui\n" + expected + "\n```\n");
    expect(undoDepth(editor.cm.state)).toBe(historyBefore + 1);
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe(markdown);
  });

  it("rolls back a token-limited note draft without adding an undo step", async () => {
    const { plugin, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const { editor, note } = await openEditor(app, "Draft.md", "Original");
    editor.cm.dispatch({ changes: { from: 8, insert: " text" }, annotations: isolateHistory.of("full") });
    const network = provider();
    const args = [editor, note, "Build a UI"] as unknown as Parameters<typeof plugin.noteStreams.start>;
    const task = plugin.noteStreams.start(...args);
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send("root = Stack([a");
    await vi.waitFor(() => expect(editor.getValue()).toContain("root = Stack([a"));
    network.finish("length");
    await task;
    expect(editor.getValue()).toBe("Original text");
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe("Original");
  });

  it("disables note insertion and lets chat retry a token-limited response", async () => {
    const { plugin } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const network = provider();
    const chat = (await plugin.openChat())!;
    const button = (label: string) => Array.from(chat.contentEl.querySelectorAll("button"))
      .find((el) => el.textContent === label)!;
    enter(chat.contentEl.querySelector("textarea")!, "Build a UI");
    button("Send").click();
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send("root = Stack([a");
    network.finish("length");
    await vi.waitFor(() => expect(chat.contentEl.textContent).toContain("incomplete (token limit)"));
    expect(button("Insert into note").disabled).toBe(true);
    button("Retry").click();
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledTimes(2));
    network.send('root = Stack([TextContent("Complete")])');
    network.finish();
    await vi.waitFor(() => expect(chat.contentEl.textContent).toContain("Complete"));
  });

  it("discards buffered edits when the target block changes during a patch request", async () => {
    const { plugin, app, process } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only" });
    const { editor, note } = await openEditor(app, "Patch.md", "```openui\n" + program + "\n```\n");
    const rendered = container();
    process(program, rendered, context("Patch.md", 0));
    editor.setCursor({ line: 2, ch: 0 });
    const args = [editor, note] as unknown as Parameters<typeof plugin.noteStreams.editTarget>;
    const target = plugin.noteStreams.editTarget(...args)!;
    const network = provider();
    const pending = plugin.noteStreams.streamPatch(target, "Change the text");
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    network.send('echo = TextContent("Provider patch")\n');
    await flush();
    const index = editor.getValue().indexOf("TextContent($note)");
    editor.cm.dispatch({ changes: { from: index, to: index + "TextContent($note)".length, insert: 'TextContent("Manual change")' } });
    await pending;
    expect(network.request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(editor.getValue()).not.toContain("Provider patch");
    expect(rendered.querySelector('[data-statement="echo"]')?.textContent).toBe("Manual change");
  });

  it("cancels streaming, leaves the partial fence intact, and inserts a chat response in a note", async () => {
    const { plugin, mock, app } = await loadPlugin();
    plugin.updateSettings({ apiKey: "test-only", renderThrottleMs: 0 });
    const { editor, note } = await openEditor(app, "Draft.md", "");
    const network = provider();
    const args = [editor, note, "Build a UI"] as unknown as Parameters<typeof plugin.noteStreams.start>;
    const task = plugin.noteStreams.start(...args);
    await vi.waitFor(() => expect(network.request).toHaveBeenCalledOnce());
    const code = 'root = Stack([TextContent("Partial")])';
    network.send(code);
    await vi.waitFor(() => expect(editor.getValue()).toContain(code));
    const cancel = mock.commands.get("cancel-note-stream")!.checkCallback!;
    expect(cancel(false)).toBe(true);
    await task;
    expect(network.request.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(editor.getValue()).toBe("```openui\n" + code + "\n```\n");
    expect(editor.undo()).toBe(true);
    expect(editor.getValue()).toBe("");

    const chat = (await plugin.openChat())!;
    await chat.showResponse("Recorded response", "Draft.md", async function* () { yield code; });
    const insert = [...chat.contentEl.querySelectorAll("button")].find((button) => button.textContent === "Insert into note")!;
    note.mode = "preview";
    insert.click();
    expect(editor.getValue()).toBe("");
    note.mode = "source";
    insert.click();
    expect(editor.getValue()).toBe("```openui\n" + code + "\n```");
  });
});

describe("recorded OpenUI streams", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows a gallery and plays a clearly labelled stream with no model request", async () => {
    const { mock, app } = await loadPlugin();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    mock.commands.get("replay-gallery")?.callback?.();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Replay — recorded stream, no model call");
    expect([...dialog.querySelectorAll(".setting-item-name")].map((el) => el.textContent)).toEqual([
      "Task dashboard", "Reading list", "Project tracker", "Tag explorer",
    ]);
    dialog.querySelector("button")!.click();
    await vi.waitFor(() => expect(app.workspace.getLeavesOfType("openui-chat")).toHaveLength(1));
    const pane = app.workspace.getLeavesOfType("openui-chat")[0].view!.contentEl;
    await vi.waitFor(() => expect(pane.querySelector(".openui-replay-banner")?.textContent).toBe("Replay — recorded stream, no model call"));
    await vi.waitFor(() => expect(pane.querySelector('[role="status"]')?.textContent).toBe("Done"), { timeout: 3000 });
    expect(pane.textContent).toContain("0 matching tasks");
    expect(request).not.toHaveBeenCalled();
  });

  it("uses singular labels for one tag and its one matching note", async () => {
    const { app, mock } = await loadPlugin();
    const file = await app.vault.create("Launch plan.md", "#project");
    app.metadataCache.setFileCache(file, { tags: [{ tag: "#project" }] });
    const el = container();
    mock.codeBlocks.get("openui-stream")!("tag-explorer", el, context("Showcase.md", 0));
    await vi.waitFor(() => expect(el.querySelector('[role="status"]')?.textContent).toBe("Done"), { timeout: 3000 });
    const count = () => el.querySelector('[data-statement="count"]')?.textContent;
    expect(count()).toBe("1 distinct tag");
    enter(el.querySelector("select")!, "#project");
    await vi.waitFor(() => expect(el.textContent).toContain("Launch plan.md"));
    expect(count()).toBe("1 matching note");
  });

  it("replays all four note blocks against real vault tool fixtures and submits the project form", async () => {
    const { app, mock, plugin } = await loadPlugin();
    plugin.updateSettings({ confirmVaultWrites: false });
    const book = await app.vault.create("Book.md", "- [ ] Read the chapter\n#reading");
    const project = await app.vault.create("Existing.md", "#project");
    app.metadataCache.setFileCache(book, {
      frontmatter: { title: "The Reading Book", author: "Mira Jones", status: "Started" },
      tags: [{ tag: "#reading" }],
      listItems: [{
        task: " ", parent: -1,
        position: { start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 18, offset: 18 } },
      }],
    });
    app.metadataCache.setFileCache(project, { tags: [{ tag: "#project" }] });
    const process = mock.codeBlocks.get("openui-stream")!;
    const blocks = ["task-dashboard", "reading-list", "project-tracker", "tag-explorer"].map((name, i) => {
      const el = container();
      process(name, el, context("Showcase.md", i * 5));
      return el;
    });
    await vi.waitFor(() => blocks.forEach((block) => {
      expect(block.querySelector('[role="status"]')?.textContent).toBe("Done");
      expect(block.querySelector("details.openui-diagnostics")?.hasAttribute("hidden")).toBe(true);
    }), { timeout: 3000 });
    expect(blocks[0].textContent).toContain("Read the chapter");
    expect(blocks[0].querySelector('[data-statement="summary"]')?.textContent).toBe("1 matching task");
    expect(blocks[1].textContent).toContain("1 book in the vault");
    expect(blocks[3].textContent).toContain("2 distinct tags");
    expect(blocks[1].textContent).toContain("The Reading Book");
    expect(blocks[1].textContent).toContain("Mira Jones");
    expect(blocks[2].textContent).toContain("Existing");
    const picker = blocks[3].querySelector("select")!;
    picker.value = "#reading";
    picker.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(blocks[3].textContent).toContain("Book.md"));

    [...blocks[0].querySelectorAll("button")].find((button) => button.textContent === "Complete")!.click();
    await vi.waitFor(async () => expect(await app.vault.read(book)).toContain("- [x] Read the chapter"));
    enter(blocks[2].querySelector("input")!, "Launch plan.md");
    const summary = blocks[2].querySelector("textarea")!;
    summary.focus();
    enter(summary, "Plan the release");
    [...blocks[2].querySelectorAll("button")].find((button) => button.textContent === "Create project")!.click();
    await vi.waitFor(() => expect(blocks[2].textContent).toContain("Created Launch plan.md"));
    expect(await app.vault.read(app.vault.getFileByPath("Launch plan.md")!)).toContain("Plan the release");
    expect(summary.value).toBe("");
    summary.blur();
    expect(summary.hasAttribute("aria-invalid")).toBe(false);
    expect(blocks[2].querySelector(".openui-field-error:not([hidden])")).toBeNull();
    summary.focus();
    enter(summary, "Another project");
    enter(summary, "");
    summary.blur();
    expect(summary.getAttribute("aria-invalid")).toBe("true");
  });
});

it.each([true, false])("reports initialized runtime errors once and clears them on repair (stream %s)", async streaming => {
  const { plugin } = await loadPlugin();
  plugin.api.registerFunction("Percent", {
    params: z.object({ n: z.number() }), returns: z.string(), description: "Format a percentage.",
    fn: ({ n }) => n + "%",
  });
  const onError = vi.fn();
  const renderer = plugin.createRenderer(container(), plugin, "Errors.md", { callbacks: () => ({ onError }) });
  const source = '$n = "bad"\nroot = TextContent("val:" + @Percent($n))';
  if (streaming) {
    renderer.push(source);
    expect(onError).not.toHaveBeenCalled();
    renderer.end();
  } else renderer.replace(source);
  renderer.replace(source);
  await flush();
  expect(onError.mock.calls).toEqual([[[expect.objectContaining({ code: "runtime-error" })]]]);
  renderer.replace(source.replace('"bad"', "3"));
  expect(onError).toHaveBeenLastCalledWith([]);
});

it("rejects reserved actions and reports failed component setup until repaired", async () => {
  const { plugin, process } = await loadPlugin();
  for (const word of ["null", "true", "false"]) expect(() => plugin.api.registerAction(word, vi.fn())).toThrow(word);
  expect(() => plugin.api.registerComponent("InventorySlot", {
    props: z.string() as never, description: "Broken", render() {},
  })).toThrow("InventorySlot");
  expect(document.querySelector(".notice")?.textContent).toContain("InventorySlot");
  const el = container();
  process('root = InventorySlot("Kit")', el, context("Setup.md", 0));
  expect(el.querySelector("details")?.textContent).toContain("Zod object schema");
  plugin.api.registerComponent("InventorySlot", {
    props: z.object({ item: z.string(), quantity: z.number().int().default(1) }), description: "Inventory",
    render({ el }, { item, quantity }) { el.setText(item + " x" + quantity); },
  });
  expect(el.querySelector(".openui-content")?.textContent).toBe("Kit x1");
  expect(el.querySelector("details")?.hidden).toBe(true);
});

it("keeps the last good root across a failed extension replacement", async () => {
  const { plugin } = await loadPlugin();
  plugin.api.registerComponent("BrokenRoot", {
    props: z.object({}), description: "Broken", render() { throw new Error("Unavailable"); },
  });
  const el = container();
  const onError = vi.fn();
  const renderer = plugin.createRenderer(el, plugin, "Root.md", { callbacks: () => ({ onError }) });
  renderer.replace('root = TextContent("OK")');
  const good = el.querySelector('[data-component="TextContent"]')!;
  renderer.replace("root = BrokenRoot()");
  renderer.replace("root = BrokenRoot()");
  expect(good.isConnected).toBe(true);
  expect(onError).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ code: "render-error" })]);
  renderer.replace('root = TextContent("fixed")');
  expect(good.textContent).toBe("fixed");
  expect(onError).toHaveBeenLastCalledWith([]);
});
