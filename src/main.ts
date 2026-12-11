import {
  MarkdownRenderChild, MarkdownView, Notice, Plugin,
  type Component, type MarkdownFileInfo, type MarkdownPostProcessorContext,
} from "obsidian";
import { BuiltinActionType, type ActionEvent } from "@openuidev/lang-core";
import { OpenUIRenderer, type RendererOptions } from "./render";
import { webUrl } from "./render/dom";
import { BlockStateStore, sourceHash } from "./state";
import { ExtensionRegistry } from "./core/extensions";
import { ConfirmWriteModal, SystemPromptModal } from "./modals";
import { ChatView, chatViewType } from "./chat";
import { streamCompletion, type ChatMessage } from "./llm";
import { registerVaultTools } from "./vault-tools";
import { loadSettings, OpenUISettingTab, type OpenUISettings } from "./settings";

type BlockLocation = { path: string; key: string; docId: string };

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
    this.renderer = this.plugin.createRenderer(this.containerEl, this, path, {
      initialState: () => initial,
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
    if (this.renderer) this.plugin.disposeRenderer(this.renderer);
    this.renderer = undefined;
    this.detach();
  }

  private action(action: ActionEvent) {
    this.plugin.handleAction(this.containerEl, action, this.location.path, this.renderer?.state ?? {}, this.source);
  }
}

export default class OpenUIPlugin extends Plugin {
  private readonly blocks = new Map<HTMLElement, OpenUIBlock>();
  private readonly renderers = new Set<OpenUIRenderer>();
  private readonly extensions = new ExtensionRegistry(() => {
    if (this.stopped) return;
    for (const renderer of this.renderers) renderer.setLibrary(this.extensions.library);
  });
  readonly api = this.extensions.api;
  private readonly writeModals = new Set<ConfirmWriteModal>();
  private vaultRefresh?: ReturnType<typeof setTimeout>;
  private state!: BlockStateStore;
  private stopped = false;
  settings = loadSettings(undefined);
  private savedSettings?: OpenUISettings;
  private blockData: object = { version: 1, files: {} };
  private writes = Promise.resolve();
  private openingChat?: Promise<ChatView | undefined>;
  private promptModal?: SystemPromptModal;

  get noteEditor(): MarkdownFileInfo | undefined {
    const { workspace } = this.app;
    if (workspace.activeEditor?.editor) return workspace.activeEditor;
    const view = workspace.getMostRecentLeaf(workspace.rootSplit)?.view;
    return view instanceof MarkdownView && view.editor && view.file ? view : undefined;
  }

  openChat() {
    if (this.stopped) return Promise.resolve(undefined);
    return this.openingChat ??= this.revealChat().catch(() => {
      new Notice("OpenUI could not open the chat pane.");
      return undefined;
    }).finally(() => { this.openingChat = undefined; });
  }

  private async revealChat() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(chatViewType)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) throw new Error("No workspace leaf available.");
      leaf = right;
      await leaf.setViewState({ type: chatViewType, active: true });
    }
    if (this.stopped) {
      leaf.detach();
      return;
    }
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof ChatView ? leaf.view : undefined;
  }

  complete(messages: ChatMessage[], signal: AbortSignal) {
    return streamCompletion(this.settings, [{ role: "system", content: this.systemPrompt }, ...messages], signal);
  }

  createRenderer(
    container: HTMLElement, owner: Component, sourcePath: string,
    options: Pick<RendererOptions, "callbacks" | "initialState"> = {},
  ) {
    const renderer = new OpenUIRenderer(container, {
      app: this.app, owner, sourcePath, ...options, library: this.extensions.library,
      distinguishToolKinds: true, toolProvider: this.extensions.toolProvider,
    });
    this.renderers.add(renderer);
    return renderer;
  }

  disposeRenderer(renderer: OpenUIRenderer) {
    if (this.renderers.delete(renderer)) renderer.dispose();
  }

  get systemPrompt() { return this.extensions.library.prompt(); }

  handleAction(
    container: HTMLElement, action: ActionEvent, path: string, state: Record<string, unknown>, source: string,
    chat?: ChatView,
  ) {
    const event = new CustomEvent<ActionEvent>("openui-action", { detail: action, bubbles: true, cancelable: true });
    if (!container.dispatchEvent(event)) return;
    if (action.type === BuiltinActionType.OpenUrl) {
      const url = webUrl(action.params?.url, true);
      if (url) container.ownerDocument.defaultView?.open(url, "_blank", "noopener,noreferrer");
    } else if (action.type === BuiltinActionType.ContinueConversation) {
      if (chat) chat.followUp(action, state, path, source);
      else void this.openChat().then((view) => view?.followUp(action, state, path, source));
    } else {
      const handler = this.extensions.getAction(action.type);
      if (handler) {
        void Promise.resolve().then(() => handler(action, { app: this.app, sourcePath: path, state }))
          .catch(() => new Notice("The OpenUI action " + action.type + " failed."));
      }
    }
  }

  private confirmWrite = (operation: string, path: string) => {
    if (this.stopped) return Promise.resolve(false);
    if (!this.settings.confirmVaultWrites) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const modal = new ConfirmWriteModal(this.app, operation, path, (accepted) => {
        this.writeModals.delete(modal);
        resolve(accepted && !this.stopped);
      });
      this.writeModals.add(modal);
      modal.open();
    });
  };

  private refreshVaultQueries = () => {
    clearTimeout(this.vaultRefresh);
    this.vaultRefresh = setTimeout(() => {
      for (const renderer of this.renderers) renderer.invalidateQueries();
    }, 150);
  };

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
    this.registerView(chatViewType, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("messages-square", "OpenUI: Open chat", () => { void this.openChat(); });
    this.addCommand({ id: "open-chat", name: "Open chat", callback: () => { void this.openChat(); } });
    this.addCommand({
      id: "show-system-prompt", name: "Show system prompt", callback: () => {
        this.promptModal?.close();
        this.promptModal = new SystemPromptModal(this.app, this.systemPrompt);
        this.promptModal.open();
      },
    });
    registerVaultTools(this.app, this.api, this.confirmWrite);
    this.registerEvent(this.app.metadataCache.on("changed", this.refreshVaultQueries));
    this.registerEvent(this.app.metadataCache.on("resolved", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("create", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("rename", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("delete", this.refreshVaultQueries));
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
    clearTimeout(this.vaultRefresh);
    this.promptModal?.close();
    for (const leaf of this.app.workspace.getLeavesOfType(chatViewType)) leaf.detach();
    for (const modal of this.writeModals) modal.close();
    for (const block of this.blocks.values()) block.unload();
    this.blocks.clear();
    for (const renderer of this.renderers) this.disposeRenderer(renderer);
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
