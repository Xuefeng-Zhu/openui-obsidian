import { MarkdownRenderChild, Notice, Plugin, type MarkdownPostProcessorContext } from "obsidian";
import { BuiltinActionType, type ActionEvent } from "@openuidev/lang-core";
import { OpenUIRenderer } from "./render";
import { webUrl } from "./render/dom";
import { BlockStateStore, sourceHash } from "./state";
import { loadSettings, OpenUISettingTab, type OpenUISettings } from "./settings";

type BlockLocation = { path: string; key: string; docId: string };
const noTools: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = Object.create(null);

class OpenUIBlock extends MarkdownRenderChild {
  private renderer?: OpenUIRenderer;

  constructor(
    el: HTMLElement,
    private readonly plugin: OpenUIPlugin,
    readonly location: BlockLocation,
    private readonly state: BlockStateStore,
    private source: string,
    private readonly detach: () => void,
  ) {
    super(el);
  }

  onload() {
    const { key, path } = this.location;
    // Capture the stored state once. In-progress changes already live in this runtime.
    const initial = this.plugin.settings.persistState ? this.state.get(path, key) : undefined;
    this.renderer = new OpenUIRenderer(this.containerEl, {
      app: this.plugin.app,
      sourcePath: path,
      owner: this,
      initialState: () => initial,
      toolProvider: () => noTools,
      callbacks: () => ({
        onAction: (event) => this.action(event),
        onStateUpdate: (values) => { if (path && this.plugin.settings.persistState) this.state.set(path, key, values); },
      }),
    });
    this.renderer.replace(this.source);
  }

  update(source: string) {
    if (this.source === source) return;
    this.source = source;
    this.renderer?.replace(source);
  }

  reset() {
    this.renderer?.reset();
    this.renderer?.announce("OpenUI state reset.");
  }

  onunload() {
    this.renderer?.dispose();
    this.renderer = undefined;
    this.detach();
  }

  private action(action: ActionEvent) {
    const event = new CustomEvent<ActionEvent>("openui-action", { detail: action, bubbles: true, cancelable: true });
    if (!this.containerEl.dispatchEvent(event)) return;
    if (action.type === BuiltinActionType.OpenUrl) {
      const url = webUrl(action.params?.url, true);
      if (url) this.containerEl.ownerDocument.defaultView?.open(url, "_blank", "noopener,noreferrer");
    }
  }
}

export default class OpenUIPlugin extends Plugin {
  private readonly blocks = new Map<HTMLElement, OpenUIBlock>();
  private state!: BlockStateStore;
  private stopped = false;
  settings = loadSettings(undefined);
  private savedSettings?: OpenUISettings;
  private blockData: object = { version: 1, files: {} };
  private writes = Promise.resolve();

  updateSettings(update: Partial<OpenUISettings>) {
    this.settings = loadSettings({ ...this.settings, ...update });
    this.savedSettings = this.settings;
    this.savePluginData();
  }

  private savePluginData() {
    const snapshot = { ...this.blockData, ...(this.savedSettings && { settings: this.savedSettings }) };
    this.writes = this.writes.then(() => this.saveData(snapshot)).catch(() => {
      new Notice("OpenUI could not save plugin data.");
    });
    return this.writes;
  }

  async onload() {
    this.stopped = false;
    let saved: unknown;
    try {
      saved = await this.loadData();
    } catch {
      new Notice("OpenUI could not load saved block state.");
    }
    if (this.stopped) return;
    const savedSettings = saved && typeof saved === "object" && "settings" in saved ? saved.settings : undefined;
    this.settings = loadSettings(savedSettings);
    if (savedSettings !== undefined) this.savedSettings = this.settings;
    const stateData = saved && typeof saved === "object" && "files" in saved ? { version: 1, files: saved.files } : undefined;
    if (stateData) this.blockData = stateData;
    this.state = new BlockStateStore(saved, (data) => {
      this.blockData = data;
      return this.savePluginData();
    });
    this.addSettingTab(new OpenUISettingTab(this));
    this.registerMarkdownCodeBlockProcessor("openui", (source, el, context) => this.processBlock(source, el, context));
    this.addCommand({
      id: "reset-note-state",
      name: "Reset OpenUI state in current note",
      checkCallback: (checking) => {
        const path = this.app.workspace.getActiveFile()?.path;
        if (!path) return false;
        if (!checking) {
          this.state.reset(path);
          for (const block of this.blocks.values()) if (block.location.path === path) block.reset();
        }
        return true;
      },
    });
  }

  onunload() {
    this.stopped = true;
    for (const block of this.blocks.values()) block.unload();
    this.blocks.clear();
  }

  private processBlock(source: string, el: HTMLElement, context: MarkdownPostProcessorContext) {
    const current = this.blocks.get(el);
    if (current?.location.path === context.sourcePath) {
      current.update(source);
      return;
    }
    current?.unload();
    const location = this.locationOf(source, el, context);
    const block = new OpenUIBlock(el, this, location, this.state, source, () => {
      if (this.blocks.get(el) === block) this.blocks.delete(el);
    });
    this.blocks.set(el, block);
    context.addChild(block);
  }

  private locationOf(source: string, el: HTMLElement, context: MarkdownPostProcessorContext): BlockLocation {
    const { sourcePath: path, docId } = context;
    const section = context.getSectionInfo(el);
    if (section && section.lineStart >= 0) return { path, docId, key: "line:" + section.lineStart };

    const hash = sourceHash(source);
    const siblings = new Set(Array.from(this.blocks.values())
      .filter(({ location }) => location.path === path && location.docId === docId)
      .map(({ location }) => location.key));
    let index = 0;
    while (siblings.has("source:" + hash + ":" + index)) index++;
    return { path, docId, key: "source:" + hash + ":" + index };
  }
}
