import { ButtonComponent, setIcon, TFile } from "obsidian";
import { ACTION_STEPS, isElementNode, isReactiveAssign, resolveStateField } from "@openuidev/lang-core";
import { actionPlan, onAction } from "./actions";
import {
  array, attr, elements, enumValue, KeyedList, record, setText, text, webUrl,
  type Builder, type DomNode, type Props, type Scope,
} from "./dom";
import { carousel } from "./layout";

export const markdown: Builder = (node) => {
  const body = node.el.createDiv("openui-markdown");
  const write = node.markdown(body);
  return (props) => {
    node.el.dataset.size = text(props.size);
    node.el.dataset.variant = text(props.variant);
    write(props.textMarkdown ?? props.text);
  };
};

export const heading: Builder = (node) => {
  const title = node.el.createEl(node.el.dataset.component === "CardHeader" ? "h3" : "h4");
  const subtitle = node.el.createDiv("openui-hint");
  return (props) => {
    setText(title, props.title ?? props.heading);
    setText(subtitle, props.subtitle ?? props.description);
    title.hidden = !title.textContent;
    subtitle.hidden = !subtitle.textContent;
  };
};

export const plain: Builder = (node) => {
  const label = node.el.createEl(node.el.dataset.component === "BoldText" ? "strong" : "span");
  const sub = node.el.createDiv("openui-hint");
  return (props) => {
    node.el.dataset.size = text(props.size);
    if (props.variant === "number") label.classList.add("openui-numeric");
    else label.classList.remove("openui-numeric");
    setText(label, props.value ?? props.text);
    setText(sub, props.subtext);
    sub.hidden = !sub.textContent;
  };
};

export const code: Builder = (node) => {
  const pre = node.el.createEl("pre");
  const code = pre.createEl("code");
  return (props) => {
    const language = text(props.language);
    attr(code, "class", /^[-a-z0-9_+]+$/i.test(language) ? "language-" + language : null);
    setText(code, props.codeString);
  };
};

export const icon: Builder = (node) => {
  const host = node.el.createSpan("openui-icon");
  host.setAttribute("aria-hidden", "true");
  let previous: string | undefined;
  return (props) => {
    const name = text(props.name);
    if (name === previous) return;
    previous = name;
    host.empty();
    if (name) setIcon(host, name);
  };
};

function updateImage(node: DomNode, image: HTMLImageElement, value: unknown, alt: unknown) {
  let src = webUrl(value);
  const path = text(value);
  if (!src && path && !/^[a-z][a-z0-9+.-]*:/i.test(path)) {
    const file = node.host.app.metadataCache.getFirstLinkpathDest(path, node.host.sourcePath);
    if (file instanceof TFile) src = node.host.app.vault.getResourcePath(file);
  }
  attr(image, "src", src);
  attr(image, "alt", text(alt));
  image.hidden = !src && !text(alt);
}

export const image: Builder = (node) => {
  const img = node.el.createEl("img", { cls: "openui-image" });
  img.loading = "lazy";
  return (props) => updateImage(node, img, props.src, props.alt);
};

export const gallery: Builder = (node) => {
  const host = node.el.createDiv("openui-gallery");
  const images = new KeyedList(host, (item: Props, index) => text(item.src) || String(index), () => {
    const el = host.ownerDocument.createElement("figure");
    const img = el.createEl("img", { cls: "openui-image" });
    img.loading = "lazy";
    const caption = el.createEl("figcaption", { cls: "openui-hint" });
    return { el, update(item) {
      updateImage(node, img, item.src, item.alt);
      setText(caption, item.details);
      caption.hidden = !caption.textContent;
    } };
  });
  node.cleanup(() => images.dispose());
  return (props) => images.update(array(props.images).map(record));
};

export const callout: Builder = (node) => {
  const box = node.el.createDiv("callout");
  const title = box.createDiv("callout-title");
  const pictogram = title.createDiv("callout-icon");
  const label = title.createDiv("callout-title-inner");
  const content = box.createDiv("callout-content");
  const renderContent = node.markdown(content);
  let lastVariant = "";
  let lastTarget = "";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let dismiss = () => {};
  node.cleanup(() => clearTimeout(timeout));
  return (props, scope) => {
    const variant = enumValue(props.variant, ["neutral", "info", "warning", "success", "error", "danger"], "info");
    const kind = { neutral: "note", error: "danger" }[variant] ?? variant;
    attr(box, "data-callout", kind);
    if (variant !== lastVariant) {
      lastVariant = variant;
      pictogram.empty();
      setIcon(pictogram, { neutral: "pencil", info: "info", warning: "triangle-alert", success: "check", error: "zap", danger: "zap" }[variant]!);
    }
    title.hidden = !text(props.title);
    setText(label, props.title);
    renderContent(props.description);
    const view = node.host.view;
    const field = resolveStateField("visible", props.visible, view.store, view.evaluationContext,
      (key) => view.getFieldValue(scope.form?.name, key), () => {});
    const visible = !field.isReactive || field.value === true || field.value === "true";
    box.hidden = !visible;
    const target = isReactiveAssign(props.visible) && visible && !view.isStreaming ? props.visible.target : "";
    dismiss = () => field.setValue(false);
    if (target !== lastTarget) {
      lastTarget = target;
      clearTimeout(timeout);
      if (target) timeout = setTimeout(() => dismiss(), 3000);
    }
  };
};

export const tag: Builder = (node) => {
  const el = node.el.createSpan("openui-tag");
  const icon = el.createSpan();
  const label = el.createSpan();
  return (props, scope) => {
    el.dataset.variant = text(props.variant) || "neutral";
    el.dataset.size = text(props.size) || "md";
    setText(label, props.text);
    node.slot(icon, props.icon, scope);
    icon.hidden = !isElementNode(props.icon);
  };
};

export const tags: Builder = (node) => {
  const host = node.el.createDiv("openui-tags");
  const list = new KeyedList(host, (_, index) => String(index), () => {
    const el = host.ownerDocument.createElement("span");
    el.className = "openui-tag";
    return { el, update(label: unknown) { setText(el, label); } };
  });
  node.cleanup(() => list.dispose());
  return (props) => {
    host.dataset.size = text(props.size) || "md";
    list.update(array(props.tags));
  };
};

export const entityList: Builder = (node) => {
  const host = node.el.createDiv("openui-entity-list");
  const header = host.createDiv("openui-entity-heading");
  const content = host.createDiv();
  const footer = host.createDiv("openui-entity-heading");
  function row(el: HTMLElement) {
    el.classList.add("openui-entity-row");
    const left = el.createEl("span");
    const right = el.createEl("span");
    return (item: Props) => {
      setText(left, item.left);
      setText(right, item.right);
      right.classList.toggle("openui-numeric", item.rightVariant === "number");
    };
  }
  const updateHeader = row(header);
  const updateFooter = row(footer);
  const rows = new KeyedList(content, (_, index) => String(index), () => {
    const el = host.ownerDocument.createElement("div");
    return { el, update: row(el) };
  });
  node.cleanup(() => rows.dispose());
  return (props) => {
    const small = props.size === "small";
    host.dataset.size = small ? "small" : "default";
    header.hidden = small || props.header == null;
    footer.hidden = small || props.footer == null;
    updateHeader(record(props.header));
    updateFooter(record(props.footer));
    rows.update(array(props.rows).map(record));
  };
};

export const list: Builder = (node) => {
  const body = node.el.createDiv("openui-list");
  body.setAttribute("role", "list");
  return (props, scope) => {
    body.dataset.variant = text(props.variant) || "number";
    body.dataset.size = text(props.size);
    node.slot(body, props.items, scope);
  };
};

export const listItem: Builder = (node) => {
  node.el.setAttribute("role", "listitem");
  const row = node.el.createDiv("openui-list-item");
  const img = row.createEl("img");
  img.loading = "lazy";
  const content = row.createDiv();
  const title = content.createEl("strong");
  const subtitle = content.createDiv("openui-hint");
  const action = new ButtonComponent(row);
  action.buttonEl.type = "button";
  const click = onAction(node, action);
  return (props, scope) => {
    setText(title, props.title);
    setText(subtitle, props.subtitle);
    subtitle.hidden = !subtitle.textContent;
    const image = record(props.image);
    updateImage(node, img, image.src, image.alt);
    const label = text(props.actionLabel) || text(props.title);
    action.buttonEl.hidden = props.action == null && props.actionLabel == null;
    setText(action.buttonEl, label);
    click(label, scope, props.action);
  };
};

export const mediaText: Builder = (node) => {
  const row = node.el.createDiv("openui-media-text");
  const icon = row.createDiv();
  const img = row.createEl("img");
  const content = row.createDiv();
  const title = content.createEl("span");
  const sub = content.createDiv("openui-hint");
  return (props, scope) => {
    row.dataset.layout = text(props.layout);
    row.dataset.iconVariant = text(props.iconVariant);
    row.dataset.iconSize = text(props.iconSize);
    icon.hidden = !isElementNode(props.icon);
    node.slot(icon, props.icon, scope);
    updateImage(node, img, props.src, props.alt);
    if (typeof props.imageSize === "number" && Number.isFinite(props.imageSize) && props.imageSize > 0) {
      attr(img, "width", String(Math.round(props.imageSize)));
      attr(img, "height", String(Math.round(props.imageSize)));
    } else {
      attr(img, "width", null);
      attr(img, "height", null);
    }
    title.classList.toggle("openui-strong", props.bold === true || node.el.dataset.component === "ImageTextLarge");
    setText(title, props.title);
    setText(sub, props.subtitle);
    sub.hidden = !sub.textContent;
  };
};

export const metric: Builder = (node) => {
  const value = node.el.createEl("strong", { cls: "openui-numeric" });
  const previous = node.el.createEl("del", { cls: "openui-hint" });
  const trend = node.el.createEl("span", { cls: "openui-trend" });
  const sub = node.el.createDiv("openui-hint");
  return (props) => {
    setText(value, props.value);
    setText(previous, props.previousValue);
    previous.hidden = !previous.textContent;
    setText(sub, props.subtext);
    sub.hidden = !sub.textContent;
    const change = record(props.trend);
    trend.hidden = change.direction !== "up" && change.direction !== "down";
    trend.dataset.direction = text(change.direction);
    setText(trend, (change.direction === "up" ? "↑ " : "↓ ") + text(change.value));
  };
};

export const cardItem: Builder = (node) => {
  const card = node.el.createEl("article", { cls: ["openui-card", "openui-result-card"] });
  const image = card.createEl("img", { cls: "openui-card-image" });
  const header = card.createDiv("openui-card-top");
  const body = card.createDiv("openui-card-body");
  const footer = card.createDiv("openui-card-footer");
  return (props, scope) => {
    if (props.id != null) node.el.dataset.itemId = text(props.id);
    else delete node.el.dataset.itemId;
    card.dataset.variant = text(props.bgColor) === "gray" ? "sunk" : "card";
    updateImage(node, image, props.bgImageSrc, props.bgImageAlt);
    node.slot(header, [props.header, props.title, props.lhs, props.top, props.tag], scope);
    node.slot(body, props.body, scope);
    const extra = record(props.footer);
    node.slot(footer, [props.rhs, props.bottom, extra.price, extra.button], scope);
    header.hidden = !header.childElementCount;
    body.hidden = !body.childElementCount;
    footer.hidden = !footer.childElementCount;
  };
};

export const cardBlock: Builder = (node) => {
  const grid = node.el.createDiv("openui-card-grid");
  const scroller = node.el.createDiv("openui-card-carousel");
  const makeCarousel = carousel(node, scroller);
  const buttons = node.el.createDiv("openui-card-actions");
  let scope: Scope = {};
  let action: unknown;
  const list = new KeyedList(buttons,
    (item: { id: string; title: string; index: number }) => item.id || String(item.index),
    () => {
      const el = buttons.ownerDocument.createElement("div");
      const component = new ButtonComponent(el);
      component.buttonEl.type = "button";
      const click = onAction(node, component);
      return {
        el,
        update({ title, id, index }) {
          const label = title ? "Select " + title : "Select item " + (index + 1);
          setText(component.buttonEl, label);
          const plan = actionPlan(action);
          let contextual = action;
          if (plan) contextual = {
            steps: plan.steps.map((step) => step.type === ACTION_STEPS.ToAssistant
              ? { ...step, context: "Selected item: " + JSON.stringify({ itemIndex: index, itemId: id || undefined, itemTitle: title || undefined }) +
                  (step.context == null ? "" : "\n" + (typeof step.context === "string" ? step.context : JSON.stringify(step.context))) }
              : step),
          };
          click(label, scope, contextual);
        },
      };
    });
  node.cleanup(() => list.dispose());
  return (props, currentScope) => {
    scope = currentScope;
    action = props.action;
    const items = elements(props.items);
    const scrolling = props.layout === "carousel";
    grid.hidden = scrolling;
    scroller.hidden = !scrolling;
    grid.dataset.responsive = String(props.responsive !== false);
    grid.dataset.gap = enumValue(props.gap, ["none", "xs", "s", "m", "l", "xl", "2xl"], "m");
    node.slot(grid, scrolling ? [] : items, scope);
    makeCarousel(scrolling ? items : [], scope);
    list.update(action == null ? [] : items.map(({ props }, index) => ({
      id: text(props.id),
      title: text(props.title) || text(record(record(props.header).props).title),
      index,
    })));
  };
};

export const followUps: Builder = (node) => {
  const host = node.el.createDiv("openui-buttons");
  return (props, scope) => node.slot(host, props.items, scope);
};
