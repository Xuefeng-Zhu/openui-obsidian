import { ButtonComponent } from "obsidian";
import { isElementNode, resolveStateField } from "@openuidev/lang-core";
import {
  array, attr, domId, elements, enumValue, KeyedList, setDialogOpen, setText, text,
  type Builder, type DomNode, type Scope,
} from "./dom";

export const stack: Builder = (node) => {
  const card = node.el.dataset.component === "Card";
  const body = node.el.createDiv({ cls: card ? ["openui-stack", "openui-card"] : "openui-stack" });
  return (props, scope) => {
    attr(body, "data-direction", props.direction === "row" ? "row" : "column");
    attr(body, "data-gap", enumValue(props.gap, ["none", "xs", "s", "m", "l", "xl", "2xl"], "m"));
    attr(body, "data-align", enumValue(props.align, ["start", "center", "end", "stretch", "baseline"], "stretch"));
    attr(body, "data-justify", enumValue(props.justify, ["start", "center", "end", "between", "around", "evenly"], "start"));
    attr(body, "data-wrap", String(props.wrap === true));
    if (card) attr(body, "data-variant", enumValue(props.variant, ["card", "sunk", "clear"], "card"));
    node.slot(body, props.children, scope);
  };
};

export const buttons: Builder = (node) => {
  const host = node.el.createDiv("openui-buttons");
  return (props, scope) => {
    host.dataset.direction = props.direction === "column" ? "column" : "row";
    node.slot(host, props.buttons, scope);
  };
};

export const separator: Builder = (node) => {
  const line = node.el.createEl("hr", { cls: "openui-separator" });
  return (props) => {
    const vertical = props.orientation === "vertical";
    line.dataset.orientation = vertical ? "vertical" : "horizontal";
    attr(line, "aria-orientation", props.decorative === true ? null : line.dataset.orientation);
    attr(line, "aria-hidden", props.decorative === true ? "true" : null);
  };
};

export const tabs: Builder = (node) => {
  const bar = node.el.createDiv("openui-tab-list");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", "Tabs");
  const panels = node.el.createDiv("openui-tab-panels");
  const group = domId();
  const ids = new Map<string, string>();
  let active = "";
  let scope: Scope = {};
  let entries: { key: string; id: string; item: ReturnType<typeof elements>[number] }[] = [];
  let controls: HTMLButtonElement[] = [];
  const buttons = new KeyedList(bar, (entry: typeof entries[number]) => entry.key, () => {
    const wrapper = bar.ownerDocument.createElement("div");
    wrapper.setAttribute("role", "presentation");
    const button = new ButtonComponent(wrapper).buttonEl;
    button.type = "button";
    button.setAttribute("role", "tab");
    let key = "";
    button.onclick = () => { active = key; sync(); };
    button.onkeydown = (event) => {
      const index = entries.findIndex((entry) => entry.key === key);
      const length = entries.length;
      const next = { ArrowLeft: (index + length - 1) % length, ArrowRight: (index + 1) % length, Home: 0, End: length - 1 }
        [event.key as "ArrowLeft" | "ArrowRight" | "Home" | "End"];
      if (next === undefined) return;
      event.preventDefault();
      active = entries[next].key;
      sync();
      controls[next].focus();
    };
    return {
      el: wrapper,
      update(entry) {
        key = entry.key;
        attr(button, "id", entry.id + "-tab");
        attr(button, "tabindex", active === key ? "0" : "-1");
        attr(button, "aria-selected", String(active === key));
        attr(button, "aria-controls", entry.id);
        setText(button, entry.item.props.trigger ?? entry.item.props.label);
        controls.push(button);
      },
    };
  });
  const panes = new KeyedList(panels, (entry: typeof entries[number]) => entry.key, () => {
    const el = panels.ownerDocument.createElement("div");
    return {
      el,
      update(entry) {
        el.hidden = active !== entry.key;
        el.id = entry.id;
        attr(el, "role", "tabpanel");
        attr(el, "aria-labelledby", entry.id + "-tab");
        el.tabIndex = el.hidden ? -1 : 0;
        node.slot(el, entry.item, { ...scope, tab: { active: !el.hidden, trigger: entry.id + "-tab" } });
      },
      dispose: () => node.disposeSlot(el),
    };
  });
  const sync = () => {
    controls = [];
    buttons.update(entries);
    panes.update(entries);
  };
  node.cleanup(() => { buttons.dispose(); panes.dispose(); });
  return (props, nextScope) => {
    scope = nextScope;
    const seen = new Set<string>();
    entries = elements(props.items).map((item, index) => {
      const value = text(item.props.value) || String(index);
      const key = seen.has(value) ? JSON.stringify([value, item.componentId ?? index]) : value;
      seen.add(key);
      const id = ids.get(key) ?? group + "-" + domId();
      ids.set(key, id);
      return { key, id, item };
    });
    for (const key of ids.keys()) if (!seen.has(key)) ids.delete(key);
    if (!seen.has(active)) active = entries[0]?.key ?? "";
    sync();
  };
};

export const tabItem: Builder = (node) => {
  const heading = node.el.createEl("h4");
  const content = node.el.createDiv();
  return (props, scope) => {
    heading.hidden = !!scope.tab;
    setText(heading, props.trigger);
    node.slot(content, props.content, { ...scope, tab: undefined });
  };
};

export const accordion: Builder = (node) => {
  const contents = node.el.createDiv("openui-accordion");
  let previousCount = 0;
  let interacted = false;
  node.on(contents, "click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("summary")?.parentElement : undefined;
    if (!(target instanceof HTMLDetailsElement) || target.parentElement?.parentElement !== contents) return;
    event.preventDefault();
    interacted = true;
    const open = !target.open;
    for (const item of contents.children) {
      const details = item.firstElementChild;
      if (details instanceof HTMLDetailsElement && details !== target && details.open) details.open = false;
    }
    target.open = open;
  });
  node.on(contents, "toggle", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLDetailsElement) || !target.open ||
      target.parentElement?.parentElement !== contents) return;
    for (const item of contents.children) {
      const details = item.firstElementChild;
      if (details instanceof HTMLDetailsElement && details !== target && details.open) details.open = false;
    }
  }, true);
  return (props, scope) => {
    node.slot(contents, props.items, scope);
    const count = contents.children.length;
    if (!interacted && count > previousCount) {
      const kept = [...contents.children].find((item) => item.firstElementChild?.hasAttribute("open"));
      const target = (previousCount && !node.host.view.isStreaming && kept
        ? kept : contents.children[previousCount ? count - 1 : 0])?.firstElementChild;
      for (const item of contents.children) {
        const details = item.firstElementChild;
        if (details instanceof HTMLDetailsElement) details.open = details === target;
      }
    }
    previousCount = count;
  };
};

export const accordionItem: Builder = (node) => {
  const el = node.el.createEl("details");
  const summary = el.createEl("summary");
  const contents = el.createDiv("openui-accordion-content");
  return (props, scope) => {
    attr(el, "data-value", text(props.value) || null);
    setText(summary, props.trigger ?? props.label);
    node.slot(contents, props.content, scope);
  };
};

export const steps: Builder = (node) => {
  const list = node.el.createDiv({ cls: "openui-steps", attr: { role: "list" } });
  return (props, scope) => node.slot(list, props.items, scope);
};

export const stepsItem: Builder = (node) => {
  node.el.setAttribute("role", "listitem");
  const title = node.el.createEl("strong");
  const body = node.el.createDiv();
  const markdown = node.markdown(body);
  return (props) => {
    setText(title, props.title);
    markdown(props.details);
  };
};

export function carousel(node: DomNode, host = node.el) {
  const slidesEl = host.createDiv("openui-slides");
  const navigation = host.createDiv("openui-carousel-nav");
  const prev = new ButtonComponent(navigation).setIcon("chevron-left").buttonEl;
  const status = navigation.createEl("span", { attr: { "aria-live": "polite" } });
  const next = new ButtonComponent(navigation).setIcon("chevron-right").buttonEl;
  prev.type = next.type = "button";
  prev.setAttribute("aria-label", "Previous slide");
  next.setAttribute("aria-label", "Next slide");
  let active = 0;
  let entries: { slide: unknown; index: number; scope: Scope }[] = [];
  const slides = new KeyedList(slidesEl, ({ slide, index }: typeof entries[number]) => {
    const first = Array.isArray(slide) ? slide.find(isElementNode) : slide;
    return isElementNode(first) && first.componentId ? first.componentId : String(index);
  }, () => {
    const el = slidesEl.ownerDocument.createElement("section");
    el.setAttribute("role", "group");
    el.setAttribute("aria-roledescription", "slide");
    return {
      el,
      update({ slide, index, scope }) {
        el.hidden = index !== active;
        attr(el, "aria-label", (index + 1) + " of " + entries.length);
        node.slot(el, slide, scope);
      },
      dispose: () => node.disposeSlot(el),
    };
  });
  const sync = () => {
    slides.update(entries);
    navigation.hidden = entries.length <= 1;
    attr(prev, "disabled", active === 0 ? "" : null);
    attr(next, "disabled", active >= entries.length - 1 ? "" : null);
    setText(status, entries.length ? (active + 1) + " / " + entries.length : "");
  };
  node.on(prev, "click", () => { if (active > 0) active--; sync(); });
  node.on(next, "click", () => { if (active < entries.length - 1) active++; sync(); });
  node.cleanup(() => slides.dispose());
  return (value: unknown, scope: Scope) => {
    entries = array(value).map((slide, index) => ({ slide, index, scope }));
    active = Math.max(0, Math.min(active, entries.length - 1));
    sync();
  };
}

export const carouselComponent: Builder = (node) => {
  node.el.setAttribute("role", "region");
  node.el.setAttribute("aria-label", "Carousel");
  const update = carousel(node);
  return (props, scope) => {
    attr(node.el, "data-variant", enumValue(props.variant, ["card", "sunk"], "card"));
    update(props.children, scope);
  };
};

export const modal: Builder = (node) => {
  const el = node.el.createEl("dialog", { cls: "openui-dialog" });
  const header = el.createDiv("openui-dialog-header");
  const title = header.createEl("h3");
  title.id = domId();
  const close = new ButtonComponent(header).setIcon("x").buttonEl;
  close.type = "button";
  close.setAttribute("aria-label", "Close dialog");
  el.setAttribute("aria-labelledby", title.id);
  const contents = el.createDiv();
  let dismiss = () => {};
  let bound = false;
  let last = false;
  let dismissed = false;
  node.on(close, "click", () => dismiss());
  node.on(el, "cancel", (event) => { event.preventDefault(); dismiss(); });
  node.on(el, "click", (event) => { if (event.target === el) dismiss(); });
  const toggle = (open: boolean) => setDialogOpen(el, open);
  node.cleanup(() => toggle(false));
  return (props, scope) => {
    const view = node.host.view;
    const field = resolveStateField("open", props.open, view.store, view.evaluationContext,
      () => undefined, () => {});
    const visible = field.value === true || field.value === "true";
    if (last !== visible || bound !== field.isReactive) dismissed = false;
    last = visible;
    bound = field.isReactive;
    dismiss = () => {
      dismissed = true;
      if (field.isReactive) field.setValue(false);
      toggle(false);
    };
    setText(title, props.title);
    el.dataset.size = enumValue(props.size, ["sm", "md", "lg"], "md");
    node.slot(contents, props.children, scope);
    const open = visible && !dismissed;
    if (open && !el.isConnected) queueMicrotask(() => { if (el.isConnected && last && !dismissed) toggle(true); });
    else toggle(open);
  };
};
