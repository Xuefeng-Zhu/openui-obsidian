import { ButtonComponent, ItemView, Notice, TextAreaComponent, type WorkspaceLeaf } from "obsidian";
import { parseMessage, type ActionEvent } from "@openuidev/lang-core";
import type OpenUIPlugin from "./main";
import { insertProgram } from "./fence";
import { IncompleteCompletion, safeErrorMessage, type ChatMessage } from "./llm";
import { copyText } from "./modals";
import type { OpenUIRenderer } from "./render";
import { streamInBatches } from "./stream";

export const chatViewType = "openui-chat";

export class ChatView extends ItemView {
  private readonly history: ChatMessage[] = [];
  private readonly renderers = new Set<OpenUIRenderer>();
  private transcript!: HTMLElement;
  private prompt!: TextAreaComponent;
  private send!: ButtonComponent;
  private stop!: ButtonComponent;
  private controller?: AbortController;
  private closed = false;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: OpenUIPlugin) { super(leaf); }

  getViewType() { return chatViewType; }
  getDisplayText() { return "OpenUI chat"; }
  getIcon() { return "messages-square"; }

  async onOpen() {
    this.closed = false;
    this.contentEl.empty();
    this.contentEl.addClass("openui-chat");
    this.transcript = this.contentEl.createDiv({ cls: "openui-transcript", attr: { "aria-label": "Chat transcript" } });
    const composer = this.contentEl.createDiv("openui-composer");
    this.prompt = new TextAreaComponent(composer).setPlaceholder("Ask OpenUI");
    this.prompt.inputEl.setAttribute("aria-label", "Prompt");
    this.registerDomEvent(this.prompt.inputEl, "keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        this.submitPrompt();
      }
    });
    const controls = composer.createDiv("openui-chat-controls");
    this.send = new ButtonComponent(controls).setButtonText("Send").setCta().onClick(() => this.submitPrompt());
    this.stop = new ButtonComponent(controls).setButtonText("Stop").setDisabled(true).onClick(() => this.controller?.abort());
  }

  async onClose() { this.disposeChat(); }
  onunload() { this.disposeChat(); }

  private disposeChat() {
    this.closed = true;
    this.controller?.abort();
    this.controller = undefined;
    for (const renderer of this.renderers) this.plugin.disposeRenderer(renderer);
    this.renderers.clear();
    this.history.length = 0;
    this.contentEl.empty();
  }

  private submitPrompt() {
    const text = this.prompt.getValue().trim();
    if (!text || this.controller) return;
    this.prompt.setValue("");
    void this.ask(text, text, this.plugin.noteEditor?.file?.path ?? this.app.workspace.getActiveFile()?.path ?? "");
  }

  followUp(event: ActionEvent, state: Record<string, unknown>, path: string, source: string) {
    if (this.controller) {
      new Notice("Stop the current OpenUI response before starting a follow-up.");
      return;
    }
    const text = event.humanFriendlyMessage.trim() || "Continue";
    const context = JSON.stringify({ sourcePath: path, source, state, form: event.formState, context: event.params.context });
    void this.ask(text, text + "\n\nOpenUI block context (JSON):\n" + context, path);
  }

  private ask(label: string, content: string, path: string) {
    const user = { role: "user", content } as const;
    return this.showResponse(label, path, (signal) => this.plugin.complete([...this.history, user], signal), (source) => {
      this.history.push(user, { role: "assistant", content: source });
    }, undefined, () => { void this.ask(label, content, path); });
  }

  async showResponse(
    label: string,
    path: string,
    tokens: (signal: AbortSignal) => AsyncIterable<string>,
    remember?: (source: string) => void,
    banner?: string,
    retry?: () => void,
  ) {
    if (this.closed) return;
    if (this.controller) {
      new Notice("Stop the current OpenUI response before starting another.");
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.send.setDisabled(true);
    this.stop.setDisabled(false);
    if (label) this.transcript.createDiv({ cls: "openui-chat-user", text: label });
    const answer = this.transcript.createDiv("openui-chat-assistant");
    if (banner) answer.createDiv({ cls: "openui-replay-banner", text: banner });
    let source = "";
    const renderer = this.plugin.createRenderer(answer, this, path, {
      callbacks: () => ({
        onAction: (event) => this.plugin.handleAction(answer, event, path, renderer.state, source, this),
      }),
    });
    this.renderers.add(renderer);
    renderer.announce("Streaming…");
    const actions = answer.createDiv("openui-chat-controls");
    const insert = new ButtonComponent(actions).setButtonText("Insert into note").setDisabled(true).onClick(() => {
      const editor = this.plugin.noteEditor?.editor;
      if (editor) insertProgram(editor, source);
      else new Notice("Open a Markdown editor to insert this OpenUI block.");
    });
    const copy = new ButtonComponent(actions).setButtonText("Copy source").setDisabled(true)
      .onClick(() => copyText(source, "OpenUI source copied."));
    const reveal = () => { this.transcript.scrollTop = this.transcript.scrollHeight; };
    reveal();
    const settings = this.plugin.settings;
    let status = "Stopped";
    let completed = false;
    try {
      await streamInBatches(tokens(controller.signal), controller, settings.renderThrottleMs, (chunk) => {
        if (this.controller !== controller) return;
        const atEnd = this.transcript.scrollHeight - this.transcript.scrollTop - this.transcript.clientHeight < 36;
        source += chunk;
        renderer.push(chunk);
        if (atEnd) reveal();
      });
      if (!controller.signal.aborted) {
        source = parseMessage(source).content;
        if (!source.trim()) throw new Error("The response contained no OpenUI source.");
        if (retry && this.plugin.isIncomplete(source)) throw new IncompleteCompletion("stop", "unfinished statement");
        renderer.end();
        completed = true;
        status = "Done";
      }
    } catch (error) {
      if (!controller.signal.aborted || error !== controller.signal.reason) {
        status = error instanceof IncompleteCompletion ? "OpenUI response incomplete (" + safeErrorMessage(error, settings.apiKey) + ")."
          : "Error — " + safeErrorMessage(error, settings.apiKey);
      }
    } finally {
      if (this.controller === controller) {
        this.controller = undefined;
        if (completed) remember?.(source);
        else {
          renderer.interrupt();
          source = parseMessage(source, { streaming: true }).content;
        }
        renderer.announce(status);
        insert.setDisabled(!completed);
        if (!completed && retry) new ButtonComponent(actions).setButtonText("Retry").onClick(retry);
        copy.setDisabled(!source.trim());
        this.send.setDisabled(false);
        this.stop.setDisabled(true);
      }
    }
  }
}
