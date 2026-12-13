import { Component, MarkdownRenderer, getIcon, type App } from "obsidian";
import { isElementNode, type ElementNode, type OpenUIError, type ParsedRule } from "@openuidev/lang-core";
import { rendersSame, type RendererView } from "@openuidev/lang-core/runtime";

export type Props = Record<string, unknown>;
export const text = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const record = (value: unknown): Props =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Props : {};
export const elements = (value: unknown): ElementNode[] => array(value).filter(isElementNode);
export const number = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;
export const enumValue = (value: unknown, choices: readonly string[], fallback: string) =>
  typeof value === "string" && choices.includes(value) ? value : fallback;

export function setText(el: HTMLElement, value: unknown) {
  const next = text(value);
  if (el.textContent !== next) el.textContent = next;
}

export function attr(el: Element, name: string, value: string | null) {
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

export function webUrl(value: unknown, link = false): string | null {
  try {
    const url = new URL(text(value));
    if (url.protocol === "https:" || url.protocol === "http:" || (link && url.protocol === "mailto:")) {
      return url.href;
    }
  } catch {
    return null;
  }
  return null;
}

const categoryIcons = new Map(Object.entries({
  accessibility: "accessibility", account: "user", animals: "cat", arrows: "arrow-right",
  brands: "box", buildings: "building", charts: "chart-line", communication: "message-square",
  connectivity: "wifi", cursors: "mouse-pointer", design: "palette", development: "code",
  devices: "smartphone", emoji: "smile", files: "file", finance: "dollar-sign",
  "food-beverage": "cooking-pot", gaming: "gamepad", home: "house", layout: "layout",
  mail: "mail", math: "calculator", medical: "heart-pulse", multimedia: "music",
  nature: "tree-pine", navigation: "map-pin", notifications: "bell", people: "users",
  photography: "camera", science: "microscope", seasons: "sun", security: "shield",
  shapes: "circle", shopping: "shopping-cart", social: "share-2", sports: "trophy",
  sustainability: "leaf", text: "type", time: "clock", tools: "wrench", transportation: "car",
  travel: "plane", weather: "cloud",
}));

export function iconName(props: Props) {
  const name = text(props.name);
  if (!name || getIcon(name)) return name;
  const fallback = categoryIcons.get(text(props.category).trim().toLowerCase());
  return fallback && getIcon(fallback) ? fallback : "circle-dot";
}

export function setDialogOpen(dialog: HTMLDialogElement, open: boolean) {
  if (!dialog.isConnected || typeof dialog.showModal !== "function") {
    attr(dialog, "open", open ? "" : null);
    return;
  }
  if (dialog.open === open) return;
  if (open) dialog.showModal();
  else dialog.close();
}

export interface FieldValidation {
  rules: ParsedRule[];
  getValue(): unknown;
  showError(error: string | undefined): void;
  focus(): void;
}
export interface FormScope {
  name: string;
  fields: Set<FieldValidation>;
  values: Map<string, { componentType: string; read(): unknown }>;
}
export interface FieldLabel {
  id: string;
  text: string;
  hintId: string;
  controlId?: string;
}
export interface Scope {
  form?: FormScope;
  label?: FieldLabel;
  tab?: { trigger: string; active: boolean };
  cardActions?: ReadonlyMap<Props, { label: string; action: unknown }>;
}
export const noScope: Scope = {};

export interface Item<T> {
  el: HTMLElement | undefined;
  update(value: T): void;
  dispose?(): void;
}

export class KeyedList<T> {
  private entries = new Map<string, Item<T>>();

  constructor(
    private readonly host: HTMLElement,
    private readonly key: (value: T, index: number) => string,
    private readonly mount: (value: T) => Item<T>,
  ) {}

  update(values: readonly T[], retainOnFailure = false) {
    const duplicates = new Map<string, number>();
    const entries = new Map<string, Item<T>>();
    for (const [index, value] of values.entries()) {
      const key = this.key(value, index);
      const occurrence = duplicates.get(key) ?? 0;
      duplicates.set(key, occurrence + 1);
      const id = JSON.stringify([key, occurrence]);
      const item = this.entries.get(id) ?? this.mount(value);
      item.update(value);
      // A failed replacement must not evict the last working root.
      if (retainOnFailure && !item.el && !this.entries.has(id)) {
        item.dispose?.();
        return;
      }
      entries.set(id, item);
    }

    for (const [id, item] of this.entries) {
      if (entries.has(id)) continue;
      item.dispose?.();
      item.el?.remove();
    }

    let cursor = this.host.firstElementChild;
    for (const { el } of entries.values()) {
      if (!el) continue;
      if (cursor === el) cursor = cursor.nextElementSibling;
      else this.host.insertBefore(el, cursor);
    }
    this.entries = entries;
  }

  dispose() { this.update([]); }
}

export type Builder = (node: DomNode) => (props: Props, scope: Scope) => void;

export interface DomHost {
  app: App;
  sourcePath: string;
  owner: Component;
  document: Document;
  view: RendererView;
  create(element: ElementNode): DomNode;
  pageFields: FormScope["values"];
  registerForm(form: FormScope): void;
  report(error: OpenUIError): void;
}

interface SlotEntry { element: ElementNode | string; scope: Scope }
type RenderMode = "native" | "stream-memo" | "extension";
interface StreamUpdate {
  props: Props;
  state: ReturnType<RendererView["store"]["getSnapshot"]>;
  queries: ReturnType<RendererView["queryManager"]["getSnapshot"]>;
  evaluation: RendererView["evaluationContext"];
}

export class DomNode {
  readonly el: HTMLElement;
  private update?: ReturnType<Builder>;
  private rendered = false;
  private streamUpdate?: StreamUpdate;
  private readonly slots = new Map<HTMLElement, KeyedList<SlotEntry>>();
  private readonly cleaners: (() => void)[] = [];
  private events?: Component;

  constructor(readonly host: DomHost, element: ElementNode, private readonly builder: Builder,
    private readonly mode: RenderMode = "native") {
    this.el = host.document.createElement("div");
    this.el.classList.add("openui-node");
    this.el.dataset.component = element.typeName;
    if (element.statementId) this.el.dataset.statement = element.statementId;
    if (element.componentId) this.el.dataset.componentId = element.componentId;
  }

  get mountedElement() { return this.rendered ? this.el : undefined; }

  render(element: ElementNode, scope: Scope) {
    // Scoped controls can register with a form or label on every update.
    const view = this.mode === "stream-memo" && scope === noScope ? this.host.view : undefined;
    const next = view?.isStreaming ? {
      props: element.props, state: view.store.getSnapshot(), queries: view.queryManager.getSnapshot(),
      evaluation: view.evaluationContext,
    } : undefined;
    const previous = this.streamUpdate;
    if (next && previous && previous.state === next.state && previous.queries === next.queries &&
      previous.evaluation === next.evaluation && rendersSame(previous.props, next.props)) return;
    this.streamUpdate = undefined;

    const restoreInteraction = this.rendered && this.mode === "extension"
      ? snapshotInteractiveDOM(this.el) : undefined;
    const observer = this.rendered ? new MutationObserver(() => {}) : undefined;
    observer?.observe(this.el, {
      subtree: true, childList: true, attributes: true, attributeOldValue: true,
      characterData: true, characterDataOldValue: true,
    });
    try {
      this.update ??= this.builder(this);
      this.update(element.props, scope);
      this.rendered = true;
      this.streamUpdate = next;
    } catch (error) {
      const changes = observer?.takeRecords();
      observer?.disconnect();
      if (changes) {
        restoreDOM(changes);
        restoreInteraction?.();
      } else {
        this.dispose();
        this.el.replaceChildren();
        this.update = undefined;
      }
      this.host.report({
        source: "runtime", code: "render-error", component: element.typeName, statementId: element.statementId,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      observer?.disconnect();
    }
  }
  cleanup(callback: () => void) { this.cleaners.push(callback); }

  on<K extends keyof HTMLElementEventMap>(
    el: HTMLElement, type: K, callback: (event: HTMLElementEventMap[K]) => void, options?: boolean | AddEventListenerOptions,
  ) {
    this.events ??= this.host.owner.addChild(new Component());
    this.events.registerDomEvent(el, type, callback, options);
  }

  slot(parent: HTMLElement, value: unknown, scope: Scope) {
    let list = this.slots.get(parent);
    if (!list) {
      list = new KeyedList(parent,
        ({ element }, index) => {
          if (typeof element === "string") return "text:" + index;
          const { typeName, props, componentId, statementId } = element;
          const key = typeName === "AccordionItem" ? text(props.value) :
            typeName.endsWith("CardItem") ? text(props.id) : "";
          return JSON.stringify([typeName, key || componentId || statementId || index]);
        },
        ({ element }) => {
          if (typeof element === "string") {
            const el = parent.ownerDocument.createElement("span");
            return { el, update: ({ element }) => setText(el, element) };
          }
          const child = this.host.create(element);
          return {
            get el() { return child.mountedElement; },
            update: ({ element, scope }) => child.render(element as ElementNode, scope),
            dispose: () => child.dispose(),
          };
        },
      );
      this.slots.set(parent, list);
    }
    const values = Array.isArray(value) ? value.flat(Infinity) : [value];
    list.update(values.flatMap((element): SlotEntry[] => {
      if (isElementNode(element)) return [{ element, scope }];
      if (typeof element === "string" || typeof element === "number" || typeof element === "boolean") {
        return [{ element: text(element), scope }];
      }
      // The parser omits unresolved array references. Null and pending values have no DOM node.
      return [];
    }));
  }

  disposeSlot(parent: HTMLElement) {
    this.slots.get(parent)?.dispose();
    this.slots.delete(parent);
  }

  markdown(parent: HTMLElement) {
    let source: string | undefined;
    let owner: Component | undefined;
    const retire = () => {
      if (owner) this.host.owner.removeChild(owner);
      owner = undefined;
    };
    this.cleanup(retire);
    return (value: unknown) => {
      const next = text(value);
      if (source === next) return;
      source = next;
      retire();
      const content = parent.ownerDocument.createElement("div");
      parent.replaceChildren(content);
      if (!next) return;
      // Work on a new container so a late Markdown render cannot overwrite a newer chunk.
      owner = this.host.owner.addChild(new Component());
      void MarkdownRenderer.render(this.host.app, next, content, this.host.sourcePath, owner)
        .catch(() => setText(content, next));
    };
  }

  dispose() {
    for (const slot of this.slots.values()) slot.dispose();
    this.slots.clear();
    if (this.events) this.host.owner.removeChild(this.events);
    this.events = undefined;
    for (const cleanup of this.cleaners.splice(0)) cleanup();
  }
}

function restoreDOM(changes: MutationRecord[]) {
  for (const change of changes.reverse()) {
    const { target, attributeName, oldValue } = change;
    if (change.type === "attributes" && attributeName) {
      attr(target as Element, attributeName, oldValue);
    } else if (change.type === "characterData") {
      target.nodeValue = oldValue;
    } else if (change.type === "childList") {
      for (const child of change.addedNodes) if (child.parentNode === target) target.removeChild(child);
      for (const child of change.removedNodes) target.insertBefore(child, change.nextSibling);
    }
  }
}

function eventHandlers(el: Element) {
  const handlers = new Map<string, unknown>();
  for (const name in el) {
    if (!name.startsWith("on")) continue;
    const handler: unknown = Reflect.get(el, name);
    if (typeof handler === "function") handlers.set(name, handler);
  }
  return handlers;
}

function snapshotTextControl(el: HTMLInputElement | HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd, selectionDirection } = el;
  return () => {
    if (el.value !== value) el.value = value;
    if (selectionStart !== null && selectionEnd !== null &&
      (el.selectionStart !== selectionStart || el.selectionEnd !== selectionEnd ||
        el.selectionDirection !== selectionDirection)) {
      el.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
  };
}

function snapshotControl(el: Element, win: Window & typeof globalThis) {
  if (el instanceof win.HTMLInputElement) {
    const { checked, indeterminate, files } = el;
    const restoreText = snapshotTextControl(el);
    return () => {
      if (el.type === "file") {
        if (files && el.files !== files) el.files = files;
      } else restoreText();
      if (el.checked !== checked) el.checked = checked;
      if (el.indeterminate !== indeterminate) el.indeterminate = indeterminate;
    };
  }
  if (el instanceof win.HTMLTextAreaElement) return snapshotTextControl(el);
  if (el instanceof win.HTMLSelectElement) {
    const { selectedIndex } = el;
    if (!el.multiple) return () => { if (el.selectedIndex !== selectedIndex) el.selectedIndex = selectedIndex; };
    const options = Array.from(el.options, (option) => ({ option, selected: option.selected }));
    return () => {
      for (const { option, selected } of options) if (option.selected !== selected) option.selected = selected;
    };
  }
}

function snapshotInteractiveDOM(root: HTMLElement) {
  const win = root.ownerDocument.defaultView;
  const snapshots = [root, ...root.querySelectorAll("*")].map((el) => ({
    el, handlers: eventHandlers(el), restoreControl: win ? snapshotControl(el, win) : undefined,
  }));
  return () => {
    for (const { el, handlers, restoreControl } of snapshots) {
      const current = eventHandlers(el);
      for (const name of current.keys()) if (!handlers.has(name)) Reflect.set(el, name, null);
      for (const [name, handler] of handlers) if (current.get(name) !== handler) Reflect.set(el, name, handler);
      restoreControl?.();
    }
  };
}

let nextId = 0;
export function domId() { return "openui-" + ++nextId; }
