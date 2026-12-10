import type { App as ObsidianApp, Component as ObsidianComponent } from "obsidian";
import { App, Component } from "./mocks/obsidian";
import { OpenUIRenderer, type RendererOptions } from "../src/render";

export function mountRenderer(options: Partial<RendererOptions> = {}) {
  const app = new App();
  const owner = new Component();
  owner.load();
  const el = document.body.createDiv();
  const renderer = new OpenUIRenderer(el, {
    app: app as unknown as ObsidianApp,
    owner: owner as unknown as ObsidianComponent,
    sourcePath: "Example.md",
    ...options,
  });
  return { renderer, el, app, owner, dispose() { renderer.dispose(); owner.unload(); el.remove(); } };
}

export function enter(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
