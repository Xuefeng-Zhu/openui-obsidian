import { ButtonComponent, loadPrism, setIcon, TFile } from "obsidian";
import { ACTION_STEPS, isElementNode, isReactiveAssign, resolveStateField } from "@openuidev/lang-core";
import { copyText } from "../modals";
import { actionPlan, onAction } from "./actions";
import {
  array, attr, domId, elements, enumValue, iconName, KeyedList, record, setDialogOpen, setText, text, webUrl,
  type Builder, type DomNode, type Props, type Scope,
} from "./dom";

export const markdown: Builder = (node) => {
  const body = node.el.createDiv("openui-markdown");
  const write = node.markdown(body);
  return (props) => {
    attr(node.el, "data-size", text(props.size) || null);
    attr(node.el, "data-variant", text(props.variant) || null);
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
    attr(node.el, "data-size", text(props.size) || null);
    label.classList.toggle("openui-numeric", props.variant === "number");
    setText(label, props.value ?? props.text);
    const subtext = text(props.subtext);
    const metric = props.subtextVariant === "metric";
    sub.classList.toggle("openui-numeric", metric || props.subtextVariant === "number");
    attr(sub, "data-tone", metric && subtext.startsWith("+") ? "positive" :
      metric && subtext.startsWith("-") ? "negative" : null);
    setText(sub, subtext);
    attr(sub, "hidden", subtext ? null : "");
  };
};

type PrismToken = string | { type: string; content: PrismToken | PrismToken[]; alias?: string | string[] };
interface Prism {
  languages: Record<string, unknown>;
  tokenize(source: string, grammar: unknown): PrismToken[];
}

function appendCode(parent: HTMLElement, tokens: PrismToken[]) {
  for (const token of tokens) {
    if (typeof token === "string") parent.append(token);
    else {
      const span = parent.createSpan("token");
      const aliases = Array.isArray(token.alias) ? token.alias : [token.alias];
      span.classList.add(...[token.type, ...aliases].filter((name): name is string => !!name && /^[\w-]+$/.test(name)));
      appendCode(span, Array.isArray(token.content) ? token.content : [token.content]);
    }
  }
}

export const code: Builder = (node) => {
  const toolbar = node.el.createDiv("openui-code-toolbar");
  const label = toolbar.createSpan("openui-hint");
  const copy = new ButtonComponent(toolbar).setIcon("copy").buttonEl;
  copy.type = "button";
  attr(copy, "aria-label", "Copy code");
  const pre = node.el.createEl("pre");
  const code = pre.createEl("code");
  let source = "";
  let language = "";
  let revision = 0;
  node.on(copy, "click", () => { void copyText(source, "OpenUI code copied."); });
  node.cleanup(() => { revision++; });
  return (props) => {
    const next = text(props.codeString);
    const lang = text(props.language);
    if (source === next && language === lang) return;
    source = next;
    language = lang;
    const current = ++revision;
    const valid = /^[-a-z0-9_+]+$/i.test(lang);
    attr(code, "class", valid ? "language-" + lang : null);
    setText(label, lang);
    setText(code, next);
    if (!valid || !next) return;
    void (loadPrism() as Promise<Prism>).then((prism) => {
      if (current !== revision || !Object.hasOwn(prism.languages, lang)) return;
      const tokens = prism.tokenize(next, prism.languages[lang]);
      code.empty();
      appendCode(code, tokens);
    }).catch(() => {});
  };
};

export const icon: Builder = (node) => {
  const host = node.el.createSpan("openui-icon");
  host.setAttribute("aria-hidden", "true");
  let previous: string | undefined;
  return (props) => {
    const name = iconName(props);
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
  const dialog = node.el.createEl("dialog", { cls: ["openui-dialog", "openui-gallery-dialog"] });
  const toolbar = dialog.createDiv("openui-dialog-header");
  const title = toolbar.createEl("h3", { text: "Image preview" });
  title.id = domId();
  attr(dialog, "aria-labelledby", title.id);
  const close = new ButtonComponent(toolbar).setIcon("x").buttonEl;
  const figure = dialog.createEl("figure");
  const fullImage = figure.createEl("img", { cls: "openui-image" });
  const details = figure.createEl("figcaption");
  const navigation = dialog.createDiv("openui-carousel-nav");
  const previous = new ButtonComponent(navigation).setIcon("chevron-left").buttonEl;
  const status = navigation.createSpan({ attr: { "aria-live": "polite" } });
  const next = new ButtonComponent(navigation).setIcon("chevron-right").buttonEl;
  for (const [button, label] of [[close, "Close preview"], [previous, "Previous image"], [next, "Next image"]] as const) {
    button.type = "button";
    attr(button, "aria-label", label);
  }
  let items: Props[] = [];
  let selected = -1;
  let opener: HTMLButtonElement | undefined;
  const show = (index: number) => {
    const item = items[index];
    if (!item) return;
    selected = index;
    updateImage(node, fullImage, item.src, item.alt);
    setText(details, item.details);
    details.hidden = !details.textContent;
    previous.disabled = index === 0;
    next.disabled = index === items.length - 1;
    navigation.hidden = items.length <= 1;
    setText(status, (index + 1) + " / " + items.length);
  };
  const dismiss = () => {
    setDialogOpen(dialog, false);
    selected = -1;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    opener = undefined;
  };
  node.on(close, "click", dismiss);
  node.on(previous, "click", () => show(selected - 1));
  node.on(next, "click", () => show(selected + 1));
  node.on(dialog, "click", (event) => { if (event.target === dialog) dismiss(); });
  node.on(dialog, "cancel", (event) => { event.preventDefault(); dismiss(); });
  node.on(dialog, "keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); dismiss(); }
    if (event.key === "ArrowLeft") { event.preventDefault(); show(selected - 1); }
    if (event.key === "ArrowRight") { event.preventDefault(); show(selected + 1); }
  });
  const images = new KeyedList(host, (item: Props, index) => text(item.src) || String(index), () => {
    const el = host.ownerDocument.createElement("figure");
    const button = el.createEl("button", { cls: "openui-gallery-thumbnail", type: "button" });
    const img = button.createEl("img", { cls: "openui-image" });
    img.loading = "lazy";
    const caption = el.createEl("figcaption", { cls: "openui-hint" });
    let item: Props;
    button.onclick = () => {
      opener = button;
      show(items.indexOf(item));
      setDialogOpen(dialog, true);
      close.focus();
    };
    return { el, update(value) {
      item = value;
      updateImage(node, img, value.src, value.alt);
      attr(button, "aria-label", text(value.alt) ? "Preview " + text(value.alt) : "Preview image " + (items.indexOf(value) + 1));
      setText(caption, value.details);
      caption.hidden = !caption.textContent;
    } };
  });
  node.cleanup(() => { setDialogOpen(dialog, false); images.dispose(); });
  return (props) => {
    const current = items[selected]?.src;
    items = array(props.images).filter((item) => item != null).map(record);
    images.update(items);
    if (selected < 0) return;
    if (items.length) {
      const index = items.findIndex((item) => item.src === current);
      show(index < 0 ? Math.min(selected, items.length - 1) : index);
    } else dismiss();
  };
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
    list.update(array(props.tags).filter((item) => item != null));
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
    attr(action.buttonEl, "hidden", props.action == null ? "" : null);
    setText(action.buttonEl, text(props.actionLabel) || "›");
    attr(action.buttonEl, "aria-label", label || "Open item");
    click(text(props.title), scope, props.action);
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
    const large = node.el.dataset.component === "ImageTextLarge";
    row.dataset.layout = large ? "banner" : text(props.layout);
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
    title.classList.toggle("openui-strong", props.bold === true || (large && props.bold !== false));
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
  const select = new ButtonComponent(card);
  select.buttonEl.type = "button";
  select.buttonEl.classList.add("openui-card-select");
  const activate = onAction(node, select);
  card.onclick = (event) => {
    if (!select.buttonEl.hidden && event.target instanceof Element &&
      !event.target.closest("button, a, input, select, textarea, summary, [contenteditable]")) {
      select.buttonEl.click();
    }
  };
  return (props, scope) => {
    const selection = scope.cardActions?.get(props);
    attr(select.buttonEl, "hidden", selection ? null : "");
    setText(select.buttonEl, selection ? "Select " + selection.label : "");
    activate(selection?.label ?? "", scope, selection?.action);
    if (!selection && !select.buttonEl.disabled) select.setDisabled(true);
    card.classList.toggle("openui-card-clickable", !!selection && !node.host.view.isStreaming);
    attr(node.el, "data-item-id", text(props.id) || null);
    attr(card, "data-variant", props.bgColor === "gray" ? "sunk" : "card");
    updateImage(node, image, props.bgImageSrc, props.bgImageAlt);
    attr(card, "data-image", image.hasAttribute("src") ? "true" : null);
    node.slot(header, [props.header, props.title, props.lhs, props.top, props.tag], scope);
    node.slot(body, props.body, scope);
    const extra = record(props.footer);
    node.slot(footer, [props.rhs, props.bottom, extra.price, extra.button], scope);
    header.hidden = !header.childElementCount;
    body.hidden = !body.childElementCount;
    footer.hidden = !footer.childElementCount;
  };
};

function cardAction(action: unknown, props: Props, index: number) {
  const media = record(record(props.lhs ?? props.top ?? props.header).props);
  const title = text(props.title) || text(record(record(props.title).props).text) || text(media.title ?? media.value);
  const body = record(record(props.body).props);
  const label = title || text(body.value) || text(props.id) || "item " + (index + 1);
  const plan = actionPlan(action);
  if (!plan) return { label, action };
  const context = "Selected item: " + JSON.stringify({
    itemIndex: index, itemId: props.id, itemTitle: title || undefined,
    itemSubtitle: media.subtitle ?? media.subtext, itemValue: record(record(props.rhs).props).value,
    itemMetricValue: record(record(props.bottom).props).value,
    itemBody: typeof props.body === "string" ? props.body : body.value,
    itemBodySubtext: body.subtext, itemTag: record(record(props.tag).props).text,
    itemBgColor: props.bgColor, itemBgImageSrc: props.bgImageSrc, itemBgImageAlt: props.bgImageAlt,
  });
  return { label, action: { steps: plan.steps.map((step) => {
    if (step.type !== ACTION_STEPS.ToAssistant) return step;
    const previous = typeof step.context === "string" ? step.context : JSON.stringify(step.context);
    return { ...step, context: previous ? previous + "\n" + context : context };
  }) } };
}

export const cardBlock: Builder = (node) => {
  const track = node.el.createDiv();
  const maxColumns = ["SnippetCardBlock", "CompositeCardBlock"].includes(node.el.dataset.component!) ? 2 : 3;
  return (props, parent) => {
    const cardActions = new Map<Props, ReturnType<typeof cardAction>>();
    const items = elements(props.items).map((item, index) => {
      if (props.action == null) return item;
      const viewProps = { ...item.props };
      cardActions.set(viewProps, cardAction(props.action, viewProps, index));
      return { ...item, props: viewProps };
    });
    const scrolling = props.layout === "carousel";
    track.classList.toggle("openui-card-grid", !scrolling);
    track.classList.toggle("openui-card-carousel", scrolling);
    attr(track, "data-columns", String(Math.min(maxColumns, items.length)));
    attr(track, "data-responsive", String(props.responsive !== false));
    attr(track, "tabindex", scrolling && items.length > 1 ? "0" : null);
    attr(track, "role", scrolling && items.length > 1 ? "region" : null);
    attr(track, "aria-label", scrolling && items.length > 1 ? "Scrollable cards" : null);
    const gap = props.gap;
    const spacing = enumValue(gap, ["none", "xs", "s", "m", "l", "xl", "2xl"], "");
    const length = typeof gap === "number" ? Math.max(0, gap) + "px" : spacing ? "" : text(gap);
    attr(track, "data-gap", spacing || null);
    if (track.style.gap !== length) {
      track.style.removeProperty("gap");
      if (length) track.style.gap = length;
    }
    node.slot(track, items, { ...parent, cardActions });
  };
};

export const followUps: Builder = (node) => {
  const host = node.el.createDiv("openui-buttons");
  return (props, scope) => node.slot(host, props.items, scope);
};
