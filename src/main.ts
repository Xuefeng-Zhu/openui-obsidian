import {
  Component, MarkdownRenderChild, MarkdownView, Notice, Plugin, TFile,
  type MarkdownFileInfo, type MarkdownPostProcessorContext,
} from "obsidian";
import type { ViewUpdate } from "@codemirror/view";
import { BuiltinActionType, type ActionEvent } from "@openuidev/lang-core";
import { OpenUIRenderer, type RendererOptions } from "./render";
import { webUrl } from "./render/dom";
import { BlockStateStore, indexBlockStateKeys, sourceHash } from "./state";
import { ExtensionRegistry } from "./core/extensions";
import { ConfirmWriteModal, PromptModal, SystemPromptModal } from "./modals";
import { ChatView, chatViewType } from "./chat";
import { createProgramParser } from "./core/program";
import { findOpenUIFence, openUIFenceTags, replayFenceTag } from "./fence";
import { streamCompletion, type ChatMessage } from "./llm";
import { NoteStreams, type NoteDraft } from "./note-stream";
import { ReplayGallery, recordings, replay, replayLabel, type Recording } from "./replay";
import { streamInBatches } from "./stream";
import { registerVaultTools } from "./vault-tools";
import { loadSettings, OpenUISettingTab, type OpenUISettings } from "./settings";

export type { OpenUIApi } from "./core/extensions";

type BlockLocation = { path: string; key: string; docId: string; line?: number; legacyKeys?: readonly string[] };

class OpenUIBlock extends Component {
  private readonly element: HTMLElement;
  private renderer?: OpenUIRenderer;
  private streaming = false;
  private draft?: NoteDraft;
  private draftEdited = false;
  private playback?: AbortController;
  private banner?: HTMLElement;
  private focused?: HTMLElement;

  constructor(
    el: HTMLElement,
    private readonly plugin: OpenUIPlugin,
    readonly location: BlockLocation,
    private readonly state: BlockStateStore,
    private source: string,
    readonly isReplay: boolean,
  ) {
    super();
    this.element = el.createDiv("openui-block-host");
  }

  onload() {
    const { key, path, legacyKeys } = this.location;
    // Capture the stored state once. In-progress changes already live in this runtime.
    const draft = this.plugin.noteStreams.draft;
    if (draft && this.matchesDraft(draft)) {
      this.draft = draft;
      this.location.line = draft.line;
    }
    const saved = !this.draft && this.plugin.settings.persistState ? this.state.get(path, key, legacyKeys) : undefined;
    const local = !this.draft && this.plugin.takePreviewState(this.location);
    const initial = local ? { ...saved, ...local } : saved;
    this.registerDomEvent(this.element, "focusin", (event) => {
      if (event.target instanceof HTMLElement) this.focused = event.target;
    });
    this.registerDomEvent(this.element, "focusout", (event) => {
      if (event.relatedTarget || this.element.isConnected) this.focused = undefined;
    });
    this.renderer = this.plugin.createRenderer(this.element, this, path, {
      initialState: () => initial,
      callbacks: () => ({
        onAction: (event) => this.action(event),
        onStateUpdate: (values) => {
          const { path, key } = this.location;
          if (this.draft) this.draftEdited = true;
          else if (path && this.plugin.settings.persistState) this.state.set(path, key, values);
        },
      }),
    });
    if (this.isReplay) {
      this.playReplay();
      return;
    }
    if (draft && this.matchesDraft(draft)) {
      this.source = draft.source;
      this.streaming = true;
    }
    this.renderer.replace(this.source, this.streaming);
  }

  rename(path: string) {
    this.location.path = path;
    this.renderer?.setSourcePath(path);
  }

  reattach(host: HTMLElement) {
    const doc = host.ownerDocument;
    const focus = this.focused;
    const scroll = [...this.element.querySelectorAll<HTMLElement>("*")]
      .filter((el) => el.scrollTop || el.scrollLeft)
      .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
    const selection = focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement
      ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection] as const : undefined;
    host.append(this.element);
    if (focus?.isConnected && (!doc.activeElement || doc.activeElement === doc.body) && !focus.closest("[hidden]")) {
      focus.focus({ preventScroll: true });
      if ((focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) &&
        selection && selection[0] !== null && selection[1] !== null) {
        focus.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
      }
    }
    for (const { el, top, left } of scroll) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
  }

  syncEditor(update: ViewUpdate, draft?: NoteDraft) {
    const { line } = this.location;
    const previous = update.startState.doc;
    if (this.isReplay || line === undefined || line >= previous.lines) return;
    const before = previous.line(line + 1);
    const oldFence = findOpenUIFence(previous, before.from, before.number);
    if (!oldFence || oldFence.source.trim() !== this.source.trim()) return;
    const doc = update.state.doc;
    const start = update.changes.mapPos(oldFence.from, 1);
    const end = update.changes.mapPos(oldFence.to, -1);
    const after = doc.lineAt(start);
    if (start !== after.from || start >= end) return;
    const fence = findOpenUIFence(doc, after.from, after.number);
    if (!fence || fence.to > end) return;
    this.location.line = after.number - 1;
    if (draft && this.matchesDraft(draft, fence.source)) this.update(draft.source, true);
    else this.update(fence.source);
  }

  matchesDraft(draft: NoteDraft, source = this.source) {
    return this.draft === draft || !this.isReplay && this.location.path === draft.path &&
      (this.location.line === undefined ? source.trim() === draft.source.trim() : this.location.line === draft.line);
  }

  update(source: string, streaming = false) {
    if (this.source === source && this.streaming === streaming) return;
    this.source = source;
    this.streaming = streaming;
    if (this.isReplay) this.playReplay();
    else this.renderer?.replace(source, streaming);
  }

  refreshDraft(draft: NoteDraft, streaming: boolean, publish: boolean) {
    if (this.draft && this.draft !== draft || !this.matchesDraft(draft)) return;
    if (!streaming && this.draft === draft) {
      this.draft = undefined;
      if (draft.finalKey) this.location.key = draft.finalKey;
      if (publish && this.draftEdited && this.plugin.settings.persistState && this.renderer) {
        this.state.set(draft.path, this.location.key, this.renderer.state);
      }
      this.draftEdited = false;
    }
    if (this.draft === draft) this.location.line = draft.line;
    if (!publish && !streaming) {
      this.renderer?.interrupt();
      return;
    }
    this.update(publish ? draft.source : this.source, streaming);
  }

  private playReplay() {
    const renderer = this.renderer;
    if (!renderer) return;
    this.playback?.abort();
    const recording = recordings.find(({ id }) => id === this.source.trim());
    this.banner ??= this.element.createDiv({ cls: "openui-replay-banner", prepend: true, text: replayLabel });
    renderer.replace("", !!recording);
    if (!recording) {
      renderer.announce("Choose a replay: " + recordings.map(({ id }) => id).join(", "));
      return;
    }
    const playback = this.playback = new AbortController();
    renderer.announce("Streaming…");
    void streamInBatches(replay(recording, playback.signal), playback, this.plugin.settings.renderThrottleMs, (chunk) => {
      if (!playback.signal.aborted) renderer.push(chunk);
    }).then(() => {
      if (!playback.signal.aborted) {
        renderer.end();
        renderer.announce("Done");
      }
    }).catch(() => {
      if (this.playback === playback && this.renderer === renderer) {
        renderer.end();
        renderer.announce("Error — Could not replay this recording.");
      }
    });
  }

  reset() {
    this.renderer?.reset();
    this.renderer?.announce("OpenUI state reset.");
  }

  onunload() {
    this.playback?.abort();
    this.banner?.remove();
    if (this.renderer) {
      if (!this.isReplay && !this.draft) this.plugin.savePreviewState(this.location, this.renderer.state);
      this.plugin.disposeRenderer(this.renderer);
    }
    this.renderer = undefined;
    this.focused = undefined;
    this.element.remove();
  }

  private action(action: ActionEvent) {
    this.plugin.handleAction(this.element, action, this.location.path, this.renderer?.state ?? {},
      (this.isReplay ? recordings.find(({ id }) => id === this.source.trim())?.source : this.source) ?? "");
  }
}

class BlockMount extends MarkdownRenderChild {
  constructor(el: HTMLElement, private readonly block: OpenUIBlock, private readonly release: () => void) { super(el); }
  onload() { this.block.load(); }
  onunload() { this.release(); }
}

export default class OpenUIPlugin extends Plugin {
  private readonly blocks = new Map<HTMLElement, OpenUIBlock>();
  private readonly pendingReleases = new Map<HTMLElement, () => void>();
  private readonly previews = new Map<string, { location: BlockLocation; fields: Record<string, unknown> }>();
  private readonly renderers = new Set<OpenUIRenderer>();
  private readonly extensions = new ExtensionRegistry(() => {
    if (this.stopped) return;
    for (const renderer of this.renderers) renderer.setLibrary(this.extensions.library);
    this.promptModal?.refresh();
  }, message => { new Notice(message); });
  readonly api = this.extensions.api;
  private readonly writeModals = new Set<ConfirmWriteModal>();
  private vaultRefresh?: ReturnType<typeof setTimeout>;
  private state!: BlockStateStore;
  private stateIndex?: { note: string; keys: ReturnType<typeof indexBlockStateKeys> };
  private stopped = false;
  settings = loadSettings(undefined);
  private savedSettings?: OpenUISettings;
  private blockData: ReturnType<BlockStateStore["snapshot"]> = { version: 1, files: {} };
  private writes = Promise.resolve();
  private openingChat?: Promise<ChatView | undefined>;
  private promptModal?: SystemPromptModal;
  private askModal?: PromptModal;
  private replayGallery?: ReplayGallery;
  readonly noteStreams = new NoteStreams(this, (draft, streaming, publish) => {
    for (const block of this.blocks.values()) block.refreshDraft(draft, streaming, publish);
    if (!this.noteStreams.draft) {
      for (const [el, release] of this.pendingReleases) {
        // Allow the final widget replacement to claim the renderer first.
        queueMicrotask(() => { if (this.pendingReleases.get(el) === release) release(); });
      }
    }
  });

  get noteEditor(): MarkdownFileInfo | undefined {
    const { workspace } = this.app;
    const active = workspace.activeEditor;
    if (active?.editor && (!(active instanceof MarkdownView) || active.getMode() === "source")) return active;
    const view = workspace.getMostRecentLeaf(workspace.rootSplit)?.view;
    return view instanceof MarkdownView && view.getMode() === "source" && view.editor && view.file ? view : undefined;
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

  private async play(recording: Recording) {
    const path = this.noteEditor?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "";
    const chat = await this.openChat();
    await chat?.showResponse(recording.title, path, (signal) => replay(recording, signal), undefined, replayLabel);
  }

  complete(messages: ChatMessage[], signal: AbortSignal, editMode = false) {
    const prompt = editMode ? this.extensions.library.prompt({ editMode: true }) : this.systemPrompt;
    return streamCompletion(this.settings, [{ role: "system", content: prompt }, ...messages], signal);
  }

  createRenderer(
    container: HTMLElement, owner: Component, sourcePath: string,
    options: Pick<RendererOptions, "callbacks" | "initialState"> = {},
  ) {
    const renderer = new OpenUIRenderer(container, {
      app: this.app, owner, sourcePath, ...options, library: this.extensions.library,
      dispatchTool: this.extensions.dispatchTool,
      registrationError: name => this.extensions.registrationError(name),
    });
    this.renderers.add(renderer);
    return renderer;
  }

  disposeRenderer(renderer: OpenUIRenderer) {
    if (this.renderers.delete(renderer)) renderer.dispose();
  }

  // Keep unbound fields in memory only while the note is open. A preview
  // can be absent for the entire time the cursor is inside its fence.
  private previewKey({ path, docId, key }: BlockLocation) { return JSON.stringify([path, docId, key]); }

  savePreviewState(location: BlockLocation, state: Record<string, unknown>) {
    if (this.stopped || !this.noteStreams.hasEditor(location.path)) return;
    const fields = Object.fromEntries(Object.entries(state).filter(([key]) => !key.startsWith("$")));
    if (Object.keys(fields).length) this.previews.set(this.previewKey(location), { location, fields });
  }

  takePreviewState(location: BlockLocation) {
    const key = this.previewKey(location);
    const entry = this.previews.get(key);
    this.previews.delete(key);
    return entry?.fields;
  }

  clearPreviewState(path: string) {
    for (const [key, entry] of this.previews) if (entry.location.path === path) this.previews.delete(key);
  }

  syncEditor(path: string, update: ViewUpdate) {
    const blocks = [...this.blocks.values()].filter((block) => block.location.path === path);
    const keys = new Map<string, string>();
    const previews = [...this.previews.values()].filter(entry => entry.location.path === path);
    if (blocks.length || previews.length || (this.settings.persistState && this.state.has(path))) {
      const { changes, startState, state: { doc } } = update;
      const before = this.blockKeys(startState.doc.toString());
      const after = this.blockKeys(doc.toString());
      const replacements = new Map<number, { to: number; fromAfter: number; toAfter: number }>();
      changes.iterChangedRanges((from, to, fromAfter, toAfter) => {
        replacements.set(from, { to, fromAfter, toAfter });
      });
      const fenceAt = (from: number, to: number) => {
        const fence = after.get(doc.lineAt(from).number - 1);
        if (fence?.from === from && fence.to === to) return fence;
      };
      for (const { key, from, to } of before.values()) {
        if (!key.startsWith("fence:")) continue;
        // An ordinary edit maps the old fence inward. A patch replaces the entire fence.
        const replacement = replacements.get(from);
        const next = fenceAt(changes.mapPos(from, 1), changes.mapPos(to, -1)) ??
          (replacement?.to === to ? fenceAt(replacement.fromAfter, replacement.toAfter) : undefined);
        if (next?.key.startsWith("fence:") && next.key !== key) keys.set(key, next.key);
      }
      for (const { location } of previews) this.previews.delete(this.previewKey(location));
      for (const entry of previews) {
        entry.location.key = keys.get(entry.location.key) ?? entry.location.key;
        this.previews.set(this.previewKey(entry.location), entry);
      }
      if (this.settings.persistState && keys.size) this.state.remap(path, keys);
    }
    for (const block of blocks) {
      block.location.key = keys.get(block.location.key) ?? block.location.key;
      block.syncEditor(update, this.noteStreams.draft);
    }
  }

  parseProgram(source: string) {
    return createProgramParser(this.extensions.library).parse(source);
  }

  isIncomplete(source: string) { return this.parseProgram(source).meta.incomplete; }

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
    this.state = new BlockStateStore(saved, (data) => {
      this.blockData = data;
      this.savePluginData();
    });
    this.blockData = this.state.snapshot();
    this.addSettingTab(new OpenUISettingTab(this));
    this.registerView(chatViewType, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("messages-square", "OpenUI: Open chat", () => { void this.openChat(); });
    this.registerEditorExtension(this.noteStreams.extension);
    this.addCommand({
      id: "ask-into-note", name: "Ask into current note",
      editorCheckCallback: (checking, editor, note) => {
        if (!this.noteStreams.canStart(editor, note)) return false;
        if (!checking) {
          this.askModal?.close();
          const target = note.file;
          this.askModal = new PromptModal(this.app, (prompt) => {
            if (note.file === target) void this.noteStreams.start(editor, note, prompt);
            else new Notice("The target note changed before the OpenUI request started.");
          });
          this.askModal.open();
        }
        return true;
      },
    });
    this.addCommand({
      id: "cancel-note-stream", name: "Cancel stream into note",
      checkCallback: (checking) => checking ? this.noteStreams.running : this.noteStreams.cancel(),
    });
    for (const mode of ["edit", "patch"] as const) {
      const streaming = mode === "edit";
      const title = streaming ? "Edit OpenUI block with a prompt" : "Apply patch to OpenUI block";
      this.addCommand({
        id: mode + "-note-block", name: title,
        editorCheckCallback: (checking, editor, note) => {
          const target = this.noteStreams.editTarget(editor, note);
          if (!target) return false;
          if (!checking) {
            this.askModal?.close();
            this.askModal = new PromptModal(this.app, (input) => {
              if (streaming) void this.noteStreams.streamPatch(target, input);
              else this.noteStreams.applyPatch(target, input);
            }, { title, input: streaming ? "Prompt" : "OpenUI patch", submit: streaming ? "Edit" : "Apply patch" });
            this.askModal.open();
          }
          return true;
        },
      });
    }
    this.addCommand({ id: "open-chat", name: "Open chat", callback: () => { void this.openChat(); } });
    this.addCommand({
      id: "replay-gallery", name: "Open replay gallery", callback: () => {
        this.replayGallery?.close();
        this.replayGallery = new ReplayGallery(this.app, (recording) => { void this.play(recording); });
        this.replayGallery.open();
      },
    });
    this.addCommand({
      id: "show-system-prompt", name: "Show system prompt", callback: () => {
        this.promptModal?.close();
        this.promptModal = new SystemPromptModal(this.app, () => this.systemPrompt);
        this.promptModal.open();
      },
    });
    registerVaultTools(this.app, this.api, this.confirmWrite);
    this.registerEvent(this.app.metadataCache.on("changed", this.refreshVaultQueries));
    this.registerEvent(this.app.metadataCache.on("resolved", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("create", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("modify", this.refreshVaultQueries));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile) {
        this.state.rename(oldPath, file.path);
        for (const block of this.blocks.values()) if (block.location.path === oldPath) block.rename(file.path);
      }
      this.refreshVaultQueries();
    }));
    this.registerEvent(this.app.vault.on("delete", this.refreshVaultQueries));
    for (const tag of openUIFenceTags) {
      this.registerMarkdownCodeBlockProcessor(tag, (source, el, context) => this.processBlock(source, el, context));
    }
    this.registerMarkdownCodeBlockProcessor(replayFenceTag, (source, el, context) => this.processBlock(source, el, context, true));
    this.addCommand({
      id: "reset-note-state",
      name: "Reset OpenUI state in current note",
      checkCallback: (checking) => {
        const path = this.app.workspace.getActiveFile()?.path;
        if (!path) return false;
        if (!checking) {
          this.state.reset(path);
          this.clearPreviewState(path);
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
    this.askModal?.close();
    this.replayGallery?.close();
    this.noteStreams.cancel(true);
    for (const leaf of this.app.workspace.getLeavesOfType(chatViewType)) {
      if (leaf.view instanceof ChatView) leaf.view.unload();
    }
    for (const modal of this.writeModals) modal.close();
    for (const block of this.blocks.values()) block.unload();
    this.blocks.clear();
    this.previews.clear();
    this.pendingReleases.clear();
    for (const renderer of this.renderers) this.disposeRenderer(renderer);
  }

  private processBlock(source: string, el: HTMLElement, context: MarkdownPostProcessorContext, replayBlock = false) {
    const location = this.locationOf(source, el, context, replayBlock);
    const draft = this.noteStreams.draft;
    const current = this.pendingReleases.has(el) ? undefined : this.blocks.get(el);
    const hasId = location.key.startsWith("id:");
    const matches = (block: OpenUIBlock | undefined): block is OpenUIBlock => {
      if (!block || block.location.path !== location.path || block.location.docId !== location.docId ||
        block.isReplay !== replayBlock) return false;
      // Only a successfully indexed fence can supersede a previously known marker.
      const hadId = block.location.key.startsWith("id:");
      return hasId || (hadId && location.legacyKeys) ? block.location.key === location.key : true;
    };
    let block = matches(current) ? current : undefined;
    if (!block) {
      current?.unload();
      const detached = Array.from(this.blocks).find(([host, candidate]) => (!host.isConnected || this.pendingReleases.has(host)) &&
        host.ownerDocument === el.ownerDocument && matches(candidate) &&
        (hasId || (location.line !== undefined && candidate.location.line === location.line) ||
          (draft && candidate.matchesDraft(draft) && source.trim() === draft.source.trim())));
      if (detached) {
        this.blocks.delete(detached[0]);
        this.pendingReleases.delete(detached[0]);
        block = detached[1];
        block.reattach(el);
      } else block = new OpenUIBlock(el, this, location, this.state, source, replayBlock);
      const mounted = block;
      this.blocks.set(el, mounted);
      context.addChild(new BlockMount(el, mounted, () => {
        const release = () => {
          this.pendingReleases.delete(el);
          if (this.blocks.get(el) !== mounted) return;
          this.blocks.delete(el);
          mounted.unload();
        };
        // A preview update can replace its host and unload the old child in either order.
        const active = this.noteStreams.draft;
        if (!this.stopped && active && mounted.matchesDraft(active) && this.blocks.get(el) === mounted) {
          this.pendingReleases.set(el, release);
        } else if (el.isConnected || this.stopped) release();
        else queueMicrotask(release);
      }));
    }
    if (location.line !== undefined) block.location.line = location.line;
    if (draft && block.matchesDraft(draft, source)) block.update(draft.source, true);
    else block.update(source);
  }

  private locationOf(source: string, el: HTMLElement, context: MarkdownPostProcessorContext, replay: boolean): BlockLocation {
    const { sourcePath: path, docId } = context;
    const section = context.getSectionInfo(el);
    if (section && section.lineStart >= 0) {
      const { lineStart: line, text: note } = section;
      const fence = this.blockKeys(note).get(line);
      if (fence && fence.replay === replay && fence.source === source.replace(/\r\n/g, "\n").trim()) {
        return { path, docId, line, key: fence.key, legacyKeys: fence.legacyKeys };
      }
      return { path, docId, line, key: "line:" + line };
    }

    const hash = sourceHash(source);
    const siblings = new Set(Array.from(this.blocks.values())
      .filter(({ location }) => location.path === path && location.docId === docId)
      .map(({ location }) => location.key));
    let index = 0;
    while (siblings.has("source:" + hash + ":" + index)) index++;
    return { path, docId, key: "source:" + hash + ":" + index };
  }

  blockKeys(note: string) {
    if (this.stateIndex?.note !== note) this.stateIndex = { note, keys: indexBlockStateKeys(note) };
    return this.stateIndex.keys;
  }
}
