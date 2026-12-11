import { EditorState, StateField, type Extension } from "@codemirror/state";
import { history, redo, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import type {
  CachedMetadata, Command, EditorPosition, EditorTransaction, MarkdownPostProcessorContext, PluginManifest, RequestUrlParam,
  RequestUrlResponsePromise, ViewState,
} from "obsidian";

type Options = DomElementInfo | string;
function createElement<K extends keyof HTMLElementTagNameMap>(
  this: HTMLElement, tag: K, options?: Options, callback?: (el: HTMLElementTagNameMap[K]) => void,
) {
  const el = this.ownerDocument.createElement(tag);
  const { cls, text, attr, title, prepend, value, type, placeholder } =
    typeof options === "string" ? { cls: options } : options ?? {};
  if (cls) el.classList.add(...(typeof cls === "string" ? cls.split(/\s+/).filter(Boolean) : cls));
  if (typeof text === "string") el.textContent = text;
  else if (text) el.append(text);
  for (const [key, attribute] of Object.entries(attr ?? {})) if (attribute != null) el.setAttribute(key, String(attribute));
  for (const [key, attribute] of Object.entries({ title, value, type, placeholder })) {
    if (attribute != null) el.setAttribute(key, String(attribute));
  }
  if (prepend) this.prepend(el);
  else this.append(el);
  callback?.(el);
  return el;
}

if (typeof HTMLElement !== "undefined") Object.assign(HTMLElement.prototype, {
  createEl: createElement,
  createDiv(this: HTMLElement, options?: Options, callback?: (el: HTMLDivElement) => void) {
    return createElement.call(this, "div", options, callback as (el: HTMLElement) => void);
  },
  createSpan(this: HTMLElement, options?: Options, callback?: (el: HTMLSpanElement) => void) {
    return createElement.call(this, "span", options, callback as (el: HTMLElement) => void);
  },
  empty(this: HTMLElement) { this.replaceChildren(); },
  addClass(this: HTMLElement, ...classes: string[]) { this.classList.add(...classes); },
  removeClass(this: HTMLElement, ...classes: string[]) { this.classList.remove(...classes); },
  setText(this: HTMLElement, text: string | DocumentFragment) { this.replaceChildren(text); },
});

interface EventRef { off(): void }
export class Events {
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => unknown>>();
  on(name: string, callback: (...args: never[]) => unknown, context?: unknown): EventRef {
    const bound = callback.bind(context) as (...args: unknown[]) => unknown;
    const group = this.listeners.get(name) ?? new Set();
    this.listeners.set(name, group);
    group.add(bound);
    return { off: () => group.delete(bound) };
  }
  offref(ref: EventRef) { ref.off(); }
  trigger(name: string, ...args: unknown[]) { this.listeners.get(name)?.forEach((cb) => cb(...args)); }
  listenerCount() { return [...this.listeners.values()].reduce((count, group) => count + group.size, 0); }
}

export class Component {
  private loaded = false;
  private readonly children = new Set<Component>();
  private readonly cleanups: (() => unknown)[] = [];
  onload(): void | Promise<void> {}
  onunload(): void {}
  load(): void {
    if (this.loaded) return;
    this.loaded = true;
    void this.onload();
    for (const child of this.children) child.load();
  }
  unload(): void {
    if (!this.loaded) return;
    this.loaded = false;
    this.onunload();
    for (const child of this.children) child.unload();
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
  }
  addChild<T extends Component>(child: T): T {
    this.children.add(child);
    if (this.loaded) child.load();
    return child;
  }
  removeChild<T extends Component>(child: T): T {
    if (this.children.delete(child)) child.unload();
    return child;
  }
  register(callback: () => unknown) { this.cleanups.push(callback); }
  registerEvent(ref: EventRef) { this.register(() => ref.off()); }
  registerDomEvent<K extends keyof HTMLElementEventMap>(
    el: HTMLElement, type: K, callback: (this: HTMLElement, event: HTMLElementEventMap[K]) => unknown,
    options?: AddEventListenerOptions | boolean,
  ) {
    el.addEventListener(type, callback, options);
    this.register(() => el.removeEventListener(type, callback, options));
  }
  registerInterval(id: number) { this.register(() => window.clearInterval(id)); return id; }
}

export class TFile {
  path: string;
  get name() { return this.path.split("/").at(-1) ?? ""; }
  get extension() { return this.name.includes(".") ? this.name.split(".").at(-1)! : ""; }
  get basename() { return this.extension ? this.name.slice(0, -this.extension.length - 1) : this.name; }
  stat = { ctime: Date.now(), mtime: Date.now(), size: 0 };
  constructor(path: string) { this.path = path; }
}

export class Vault extends Events {
  private readonly files = new Map<string, { file: TFile; content: string }>();
  getFiles() { return [...this.files.values()].map(({ file }) => file); }
  getMarkdownFiles() { return this.getFiles().filter((file) => file.extension === "md"); }
  getAbstractFileByPath(path: string) { return this.files.get(path)?.file ?? null; }
  getFileByPath(path: string) { return this.getAbstractFileByPath(path); }
  getResourcePath(file: TFile) { return "app://vault/" + encodeURI(file.path); }
  async create(path: string, content: string) {
    if (this.files.has(path)) throw new Error("File already exists");
    const file = new TFile(path);
    file.stat.size = content.length;
    this.files.set(path, { file, content });
    this.trigger("create", file);
    return file;
  }
  async read(file: TFile) {
    const entry = this.files.get(file.path);
    if (!entry) throw new Error("File not found");
    return entry.content;
  }
  cachedRead(file: TFile) { return this.read(file); }
  async modify(file: TFile, content: string) {
    await this.read(file);
    this.files.set(file.path, { file, content });
    Object.assign(file.stat, { mtime: Date.now(), size: content.length });
    this.trigger("modify", file);
  }
  async process(file: TFile, transform: (content: string) => string) {
    const entry = this.files.get(file.path);
    if (!entry) throw new Error("File not found");
    const content = transform(entry.content);
    entry.content = content;
    Object.assign(file.stat, { mtime: Date.now(), size: content.length });
    this.trigger("modify", file);
    return content;
  }
  async append(file: TFile, content: string) { await this.process(file, (source) => source + content); }
  async delete(file: TFile) { this.files.delete(file.path); this.trigger("delete", file); }
  async rename(file: TFile, path: string) {
    if (this.files.has(path)) throw new Error("File already exists");
    const content = await this.read(file);
    const oldPath = file.path;
    this.files.delete(oldPath);
    file.path = path;
    this.files.set(path, { file, content });
    this.trigger("rename", file, oldPath);
  }
}

type Metadata = Pick<CachedMetadata, "listItems"> & { frontmatter?: Record<string, unknown>; tags?: { tag: string }[] };

export class MetadataCache extends Events {
  constructor(private readonly vault: Vault = new Vault()) { super(); }
  getFirstLinkpathDest(linkpath: string, sourcePath: string) {
    const folder = sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1);
    return this.vault.getFileByPath(linkpath) ?? this.vault.getFileByPath(folder + linkpath) ??
      this.vault.getFiles().find((file) => file.basename === linkpath || file.name === linkpath) ?? null;
  }
  private readonly cache = new WeakMap<TFile, Metadata>();
  getFileCache(file: TFile) { return this.cache.get(file) ?? null; }
  setFileCache(file: TFile, cache: Metadata) {
    this.cache.set(file, cache);
    this.trigger("changed", file);
  }
}

export class FileManager {
  constructor(private readonly app: App) {}
  renameFile(file: TFile, path: string) { return this.app.vault.rename(file, path); }
  async processFrontMatter(file: TFile, transform: (frontmatter: Record<string, unknown>) => void) {
    const frontmatter = { ...this.app.metadataCache.getFileCache(file)?.frontmatter };
    transform(frontmatter);
    const content = await this.app.vault.read(file);
    // JSON is a YAML subset and preserves nested metadata in the in-memory note.
    const yaml = Object.entries(frontmatter).map(([key, value]) => JSON.stringify(key) + ": " + JSON.stringify(value));
    await this.app.vault.modify(file, "---\n" + yaml.join("\n") + "\n---\n" + content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""));
    this.app.metadataCache.setFileCache(file, { ...this.app.metadataCache.getFileCache(file), frontmatter });
  }
}

export class App {
  vault = new Vault();
  metadataCache = new MetadataCache(this.vault);
  fileManager = new FileManager(this);
  workspace = new Workspace(this);
  readonly pluginData = new Map<string, unknown>();
}

export class Workspace extends Events {
  private readonly leaves = new Set<WorkspaceLeaf>();
  private activeLeaf: WorkspaceLeaf | null = null;
  readonly factories = new Map<string, (leaf: WorkspaceLeaf) => ItemView>();
  readonly editorExtensions: Extension[] = [];
  constructor(readonly app: App) { super(); }
  getLeaf(_newLeaf?: boolean | string) {
    const leaf = new WorkspaceLeaf(this);
    this.leaves.add(leaf);
    this.activeLeaf = leaf;
    return leaf;
  }
  getRightLeaf(_split: boolean) { return this.getLeaf(); }
  getLeavesOfType(type: string) { return [...this.leaves].filter((leaf) => leaf.view?.getViewType() === type); }
  async revealLeaf(leaf: WorkspaceLeaf) { this.activeLeaf = leaf; }
  getActiveFile() { return this.activeLeaf?.file ?? null; }
  get activeEditor() { return this.activeLeaf?.view instanceof MarkdownView ? this.activeLeaf.view : null; }
  getMostRecentLeaf() { return [...this.leaves].reverse().find((leaf) => leaf.view instanceof MarkdownView) ?? null; }
}

export class WorkspaceLeaf {
  containerEl = document.createElement("div");
  view?: ItemView;
  file: TFile | null = null;
  constructor(readonly workspace: Workspace = new App().workspace) {}
  async setViewState(state: ViewState) {
    const creator = this.workspace.factories.get(state.type);
    if (!creator) throw new Error("Unknown view type " + state.type);
    this.detach();
    this.view = creator(this);
    this.view.load();
    await this.view.onOpen();
  }
  async openFile(file: TFile) { this.file = file; this.workspace.trigger("file-open", file); }
  detach() {
    if (this.view) { void this.view.onClose(); this.view.unload(); this.view.containerEl.remove(); }
    this.view = undefined;
  }
}

export abstract class ItemView extends Component {
  containerEl: HTMLElement;
  contentEl: HTMLElement;
  app: App;
  constructor(readonly leaf: WorkspaceLeaf) {
    super();
    this.app = leaf.workspace.app;
    this.containerEl = leaf.containerEl.createDiv("workspace-leaf-content");
    this.containerEl.createDiv("view-header");
    this.contentEl = this.containerEl.createDiv("view-content");
  }
  abstract getViewType(): string;
  abstract getDisplayText(): string;
  async onOpen() {}
  async onClose() {}
}

export class MarkdownView extends ItemView {
  editor?: MockEditor;
  mode: "source" | "preview" = "source";
  get file() { return this.leaf.file; }
  getMode() { return this.mode; }
  getViewType() { return "markdown"; }
  getDisplayText() { return this.file?.name ?? "Markdown"; }
  onload() {
    this.editor = new MockEditor(this, this.leaf.workspace.editorExtensions, this.contentEl);
  }
  onunload() { this.editor?.cm.destroy(); }
}

export const editorInfoField = StateField.define<MarkdownView | null>({
  create: () => null,
  update: (value) => value,
});

class MockEditor {
  readonly cm: EditorView;
  constructor(note: MarkdownView, extensions: Extension[], parent: HTMLElement) {
    this.cm = new EditorView({
      parent, state: EditorState.create({ extensions: [editorInfoField.init(() => note), history(), extensions] }),
    });
  }
  getValue() { return this.cm.state.doc.toString(); }
  getCursor() { return this.offsetToPos(this.cm.state.selection.main.head); }
  posToOffset(pos: EditorPosition) { return this.cm.state.doc.line(pos.line + 1).from + pos.ch; }
  offsetToPos(offset: number) {
    const line = this.cm.state.doc.lineAt(offset);
    return { line: line.number - 1, ch: offset - line.from };
  }
  setValue(source: string) {
    this.cm.dispatch({ changes: { from: 0, to: this.cm.state.doc.length, insert: source } });
  }
  setCursor(pos: EditorPosition) { this.cm.dispatch({ selection: { anchor: this.posToOffset(pos) } }); }
  transaction(tx: EditorTransaction) {
    this.cm.dispatch({ changes: tx.changes?.map(({ from, to, text }) => ({
      from: this.posToOffset(from), to: to && this.posToOffset(to), insert: text,
    })) });
  }
  undo() { return undo(this.cm); }
  redo() { return redo(this.cm); }
}

type Processor = (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void | Promise<void>;

export class Plugin extends Component {
  readonly codeBlocks = new Map<string, Processor>();
  readonly commands = new Map<string, Command>();
  readonly settingTabs: PluginSettingTab[] = [];
  readonly ribbonIcons: HTMLElement[] = [];
  addRibbonIcon(icon: string, title: string, callback: (event: MouseEvent) => unknown) {
    const button = document.createElement("button");
    button.dataset.icon = icon;
    button.title = title;
    button.onclick = callback;
    this.ribbonIcons.push(button);
    return button;
  }
  addSettingTab(tab: PluginSettingTab) { this.settingTabs.push(tab); }
  constructor(readonly app: App = new App(), manifest?: Pick<PluginManifest, "id">) {
    super();
    this.id = manifest?.id ?? "plugin";
  }
  private readonly id: string;
  registerMarkdownCodeBlockProcessor(language: string, processor: Processor) {
    this.codeBlocks.set(language, processor);
    this.register(() => this.codeBlocks.delete(language));
  }
  addCommand(command: Command) {
    this.commands.set(command.id, command);
    this.register(() => this.commands.delete(command.id));
    return command;
  }
  registerEditorExtension(extension: Extension) {
    this.app.workspace.editorExtensions.push(extension);
    this.register(() => this.app.workspace.editorExtensions.splice(this.app.workspace.editorExtensions.indexOf(extension), 1));
  }
  registerView(type: string, factory: (leaf: WorkspaceLeaf) => ItemView) {
    this.app.workspace.factories.set(type, factory);
    this.register(() => this.app.workspace.factories.delete(type));
  }
  async loadData() { return structuredClone(this.app.pluginData.get(this.id) ?? null); }
  async saveData(value: unknown) { this.app.pluginData.set(this.id, structuredClone(value)); }
}

export class MarkdownRenderChild extends Component {
  constructor(readonly containerEl: HTMLElement) { super(); }
}

export class MarkdownRenderer {
  static async render(_app: unknown, markdown: string, el: HTMLElement, _sourcePath: string, _owner: unknown) {
    // The mock records source and models the async boundary. Obsidian supplies Markdown parsing.
    el.createEl("p", { text: markdown });
  }
}

class BaseComponent<E extends HTMLElement> {
  constructor(readonly element: E) {}
  setDisabled(disabled: boolean) {
    if ("disabled" in this.element) this.element.disabled = disabled;
    this.element.classList.toggle("is-disabled", disabled);
    return this;
  }
}

abstract class TextValue<E extends HTMLInputElement | HTMLTextAreaElement> extends BaseComponent<E> {
  get inputEl() { return this.element; }
  getValue() { return this.inputEl.value; }
  setValue(value: string) { this.inputEl.value = value; return this; }
  setPlaceholder(value: string) { this.inputEl.placeholder = value; return this; }
  onChange(callback: (value: string) => unknown) {
    this.inputEl.oninput = () => callback(this.getValue());
    return this;
  }
}

export class TextComponent extends TextValue<HTMLInputElement> {
  constructor(el: HTMLElement) { super(el.createEl("input", { type: "text" })); }
}

export class TextAreaComponent extends TextValue<HTMLTextAreaElement> {
  constructor(el: HTMLElement) { super(el.createEl("textarea")); }
}

export class DropdownComponent extends BaseComponent<HTMLSelectElement> {
  constructor(el: HTMLElement) { super(el.createEl("select", { cls: "dropdown" })); }
  get selectEl() { return this.element; }
  addOption(value: string, label: string) { this.selectEl.add(new Option(label, value)); return this; }
  addOptions(options: Record<string, string>) {
    for (const [value, label] of Object.entries(options)) this.addOption(value, label);
    return this;
  }
  getValue() { return this.selectEl.value; }
  setValue(value: string) { this.selectEl.value = value; return this; }
  onChange(callback: (value: string) => unknown) {
    this.selectEl.onchange = () => callback(this.getValue());
    return this;
  }
}

export class ToggleComponent extends BaseComponent<HTMLDivElement> {
  private value = false;
  private callback?: (value: boolean) => unknown;
  constructor(el: HTMLElement) {
    super(el.createDiv("checkbox-container"));
    this.toggleEl.tabIndex = 0;
    this.toggleEl.setAttribute("role", "checkbox");
    this.setValue(false);
    this.toggleEl.onclick = () => this.toggle();
    this.toggleEl.onkeydown = (event) => { if (event.key === " ") { event.preventDefault(); this.toggle(); } };
  }
  get toggleEl() { return this.element; }
  getValue() { return this.value; }
  setValue(value: boolean) {
    this.value = value;
    this.toggleEl.classList.toggle("is-enabled", value);
    this.toggleEl.setAttribute("aria-checked", String(value));
    return this;
  }
  setDisabled(disabled: boolean) {
    this.toggleEl.tabIndex = disabled ? -1 : 0;
    this.toggleEl.setAttribute("aria-disabled", String(disabled));
    return super.setDisabled(disabled);
  }
  onChange(callback: (value: boolean) => unknown) { this.callback = callback; return this; }
  private toggle() {
    if (this.toggleEl.getAttribute("aria-disabled") === "true") return;
    this.setValue(!this.value);
    this.callback?.(this.value);
  }
}

export class SliderComponent extends BaseComponent<HTMLInputElement> {
  constructor(el: HTMLElement) { super(el.createEl("input", { type: "range", cls: "slider" })); }
  get sliderEl() { return this.element; }
  setLimits(min: number, max: number, step: number | "any") {
    Object.assign(this.sliderEl, { min: String(min), max: String(max), step: String(step) });
    return this;
  }
  setDynamicTooltip() { return this; }
  getValue() { return this.sliderEl.valueAsNumber; }
  setValue(value: number) { this.sliderEl.valueAsNumber = value; return this; }
  onChange(callback: (value: number) => unknown) {
    this.sliderEl.oninput = () => callback(this.getValue());
    return this;
  }
}

export function setIcon(parent: HTMLElement, name: string) { parent.dataset.icon = name; }
export function getIcon(name: string) {
  return ["star", "plus", "dollar-sign", "circle-dot"].includes(name)
    ? document.createElementNS("http://www.w3.org/2000/svg", "svg") : null;
}
export async function loadPrism() {
  return {
    languages: { js: {} },
    tokenize(source: string) {
      const match = /^(let|const)\b/.exec(source);
      return match ? [{ type: "keyword", content: match[0] }, source.slice(match[0].length)] : [source];
    },
  };
}

export class ButtonComponent extends BaseComponent<HTMLButtonElement> {
  constructor(el: HTMLElement) { super(el.createEl("button", { type: "button" })); }
  get buttonEl() { return this.element; }
  setButtonText(value: string) { this.buttonEl.setText(value); return this; }
  setIcon(value: string) { setIcon(this.buttonEl, value); return this; }
  setTooltip(value: string) { this.buttonEl.title = value; return this; }
  setCta() { this.buttonEl.addClass("mod-cta"); return this; }
  setWarning() { this.buttonEl.addClass("mod-warning"); return this; }
  onClick(callback: (event: MouseEvent) => unknown) { this.buttonEl.onclick = callback; return this; }
}

export class Setting {
  readonly settingEl: HTMLElement;
  readonly infoEl: HTMLElement;
  readonly nameEl: HTMLElement;
  readonly descEl: HTMLElement;
  readonly controlEl: HTMLElement;
  readonly components: BaseComponent<HTMLElement>[] = [];
  constructor(container: HTMLElement) {
    this.settingEl = container.createDiv("setting-item");
    this.infoEl = this.settingEl.createDiv("setting-item-info");
    this.nameEl = this.infoEl.createDiv("setting-item-name");
    this.descEl = this.infoEl.createDiv("setting-item-description");
    this.controlEl = this.settingEl.createDiv("setting-item-control");
  }
  setName(value: string | DocumentFragment) { this.nameEl.setText(value); return this; }
  setDesc(value: string | DocumentFragment) { this.descEl.setText(value); return this; }
  setClass(value: string) { this.settingEl.addClass(value); return this; }
  setHeading() { return this.setClass("setting-item-heading"); }
  setDisabled(value: boolean) { this.components.forEach((item) => item.setDisabled(value)); return this; }
  addButton(cb: (item: ButtonComponent) => unknown) { return this.add(ButtonComponent, cb); }
  addText(cb: (item: TextComponent) => unknown) { return this.add(TextComponent, cb); }
  addTextArea(cb: (item: TextAreaComponent) => unknown) { return this.add(TextAreaComponent, cb); }
  addDropdown(cb: (item: DropdownComponent) => unknown) { return this.add(DropdownComponent, cb); }
  addToggle(cb: (item: ToggleComponent) => unknown) { return this.add(ToggleComponent, cb); }
  addSlider(cb: (item: SliderComponent) => unknown) { return this.add(SliderComponent, cb); }
  then(cb: (setting: this) => unknown) { cb(this); return this; }
  clear() { this.controlEl.empty(); this.components.length = 0; return this; }
  private add<T extends BaseComponent<HTMLElement>>(Component: new (el: HTMLElement) => T, cb: (item: T) => unknown) {
    const item = new Component(this.controlEl);
    this.components.push(item);
    cb(item);
    return this;
  }
}

export class Notice {
  readonly noticeEl = document.body.createDiv("notice");
  private readonly timer: number | undefined;
  constructor(message: string | DocumentFragment, timeout = 5000) {
    this.setMessage(message);
    if (timeout > 0) this.timer = window.setTimeout(() => this.hide(), timeout);
  }
  setMessage(message: string | DocumentFragment) { this.noticeEl.replaceChildren(message); return this; }
  hide() { window.clearTimeout(this.timer); this.noticeEl.remove(); }
}

export function requestUrl(request: RequestUrlParam | string): RequestUrlResponsePromise {
  const params = typeof request === "string" ? { url: request } : request;
  const response = fetch(params.url, {
    method: params.method, body: params.body,
    headers: { ...(params.contentType && { "Content-Type": params.contentType }), ...params.headers },
  }).then(async (result) => {
    if (params.throw !== false && !result.ok) throw new Error("Request failed: " + result.status);
    const arrayBuffer = await result.arrayBuffer();
    const text = new TextDecoder().decode(arrayBuffer);
    return { status: result.status, headers: Object.fromEntries(result.headers), arrayBuffer, text,
      get json() { return JSON.parse(text); } };
  });
  // Create the projections on demand so callers only observe the rejection on the promise they await.
  return Object.defineProperties(response, {
    text: { get: () => response.then((value) => value.text) },
    json: { get: () => response.then((value) => value.json) },
    arrayBuffer: { get: () => response.then((value) => value.arrayBuffer) },
  }) as RequestUrlResponsePromise;
}

export class PluginSettingTab {
  readonly containerEl = document.createElement("div");
  constructor(readonly app: App, readonly plugin: Plugin) {}
  display() {}
}

export class Modal {
  readonly containerEl = document.createElement("div");
  readonly modalEl = this.containerEl.createDiv({ cls: "modal", attr: { role: "dialog" } });
  readonly titleEl = this.modalEl.createDiv("modal-title");
  readonly contentEl = this.modalEl.createDiv("modal-content");
  constructor(readonly app: App) {}
  setTitle(title: string) { this.titleEl.setText(title); return this; }
  open() { document.body.append(this.containerEl); this.onOpen(); }
  close() {
    if (!this.containerEl.isConnected) return;
    this.onClose();
    this.containerEl.remove();
  }
  onOpen() {}
  onClose() {}
}

export function normalizePath(path: string) { return path.normalize("NFC"); }

export function getAllTags(cache: Metadata) {
  const inline = cache.tags?.map(({ tag }) => tag) ?? [];
  const field = cache.frontmatter?.tags;
  const frontmatter = typeof field === "string" ? field.split(/[ ,]+/) : Array.isArray(field) ? field : [];
  return [...inline, ...frontmatter.map((tag: string) => tag.startsWith("#") ? tag : "#" + tag)];
}
