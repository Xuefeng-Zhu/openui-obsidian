import { describe, expect, it, vi } from "vitest";
import { App, Component, Setting } from "./obsidian";

describe("Obsidian test environment", () => {
  it("loads children once and removes registered resources on unload", () => {
    const parent = new Component();
    const child = new Component();
    const load = vi.spyOn(child, "onload");
    const cleanup = vi.fn();
    parent.addChild(child);
    parent.load();
    parent.load();
    child.register(cleanup);
    parent.removeChild(child);
    parent.unload();
    expect(load).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it("emits changes from settings controls on user input", () => {
    const host = document.createElement("div");
    const change = vi.fn();
    new Setting(host).setName("Provider").addText((text) => text.setValue("default").onChange(change));
    const input = host.querySelector("input")!;
    expect(input.value).toBe("default");
    expect(change).not.toHaveBeenCalled();
    input.value = "custom";
    input.dispatchEvent(new Event("input"));
    expect(change).toHaveBeenCalledWith("custom");
  });

  it("shares in-memory files and metadata between APIs", async () => {
    const app = new App();
    const file = await app.vault.create("Example.md", "Content");
    await app.fileManager.processFrontMatter(file, (data) => { data.project = "OpenUI"; });
    await app.fileManager.renameFile(file, "Renamed.md");
    expect(app.vault.getMarkdownFiles()).toEqual([file]);
    expect(await app.vault.read(file)).toBe('---\n"project": "OpenUI"\n---\nContent');
    expect(app.metadataCache.getFileCache(file)?.frontmatter).toEqual({ project: "OpenUI" });
  });
});
