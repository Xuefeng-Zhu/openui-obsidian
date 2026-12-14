import { ButtonComponent, DropdownComponent, SliderComponent, TextAreaComponent, TextComponent, ToggleComponent, setIcon } from "obsidian";
import { parseStructuredRules, resolveStateField, validate, type ParsedRule, type StateField } from "@openuidev/lang-core";
import {
  array, attr, domId, elements, enumValue, KeyedList, number, record, setText, text,
  type Builder, type DomNode, type FieldLabel, type FieldValidation, type FormScope, type Props, type Scope,
} from "./dom";

export const form: Builder = (node) => {
  const el = node.el.createEl("form", { cls: "openui-form" });
  el.noValidate = true;
  const fields = el.createDiv("openui-fields");
  const buttons = el.createDiv("openui-form-actions");
  const scope: FormScope = { name: "", fields: new Set(), values: new Map() };
  const primaryButton = 'button[data-variant="primary"]:not(:disabled)';
  node.on(el, "submit", (event) => {
    event.preventDefault();
    buttons.querySelector<HTMLButtonElement>(primaryButton)?.click();
  });
  node.on(buttons, "mousedown", (event) => {
    // A blur error can move the submit button out from under the pointer before the click.
    if (event.button === 0 && fields.contains(el.ownerDocument.activeElement) &&
      event.target instanceof Element && event.target.closest(primaryButton)) event.preventDefault();
  });
  node.on(el, "keydown", (event) => {
    const target = event.target;
    if (event.key === "Enter" && !event.isComposing && target instanceof HTMLInputElement &&
      ["text", "email", "password", "number", "url"].includes(target.type)) {
      event.preventDefault();
      el.requestSubmit();
    }
  });
  return (props, parent) => {
    scope.name = text(props.name);
    attr(el, "aria-label", scope.name || "Form");
    scope.fields.clear();
    scope.values.clear();
    node.host.registerForm(scope);
    const context = { ...parent, form: scope };
    node.slot(fields, props.fields ?? props.children, context);
    node.slot(buttons, props.buttons, context);
  };
};

export const formControl: Builder = (node) => {
  const label = node.el.createEl("label", { cls: "openui-field-label" });
  label.id = domId();
  const contents = node.el.createDiv("openui-control");
  const hint = node.el.createDiv("openui-hint");
  hint.id = domId();
  const info: FieldLabel = { id: label.id, text: "", hintId: "" };
  return (props, scope) => {
    info.text = text(props.label);
    setText(label, info.text);
    hint.hidden = !text(props.hint);
    setText(hint, props.hint);
    info.hintId = hint.hidden ? "" : hint.id;
    info.controlId = undefined;
    node.slot(contents, props.input, { ...scope, label: info });
    attr(label, "for", info.controlId ?? null);
  };
};

export function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: unknown) {
  const next = text(value);
  if (el.value === next) return false;
  el.value = next;
  return true;
}

class Field implements FieldValidation {
  readonly container: HTMLElement;
  readonly id = domId();
  rules: ParsedRule[] = [];
  private state?: StateField;
  private label?: FieldLabel;
  private name = "";
  private value: unknown;
  private currentError?: string;
  private controls: HTMLElement[] = [];
  private readonly errorEl: HTMLElement;
  private readonly errorText: HTMLElement;

  constructor(private readonly node: DomNode, private readonly componentType: string, private readonly group = false) {
    this.container = node.el.createDiv("openui-field");
    this.errorEl = node.el.createDiv("openui-field-error");
    this.errorEl.id = domId();
    this.errorEl.setAttribute("aria-live", "polite");
    this.errorEl.hidden = true;
    const icon = this.errorEl.createSpan("openui-field-error-icon");
    icon.setAttribute("aria-hidden", "true");
    setIcon(icon, "alert-circle");
    this.errorText = this.errorEl.createSpan();
    if (group) this.container.setAttribute("role", "group");
  }

  configure(props: Props, scope: Scope, defaultValue?: unknown) {
    const view = this.node.host.view;
    const name = text(props.name) || this.id;
    if (this.name !== name) this.showError(undefined);
    this.name = name;
    this.label = scope.label;
    this.rules = parseStructuredRules(props.rules);
    if (scope.form && this.rules.length) scope.form.fields.add(this);
    if (!this.rules.length) this.showError(undefined);

    const form = scope.form?.name;
    this.state = resolveStateField(name, props.value, view.store, view.evaluationContext,
      (key) => view.getFieldValue(form, key),
      (key, value) => view.setFieldValue(form, this.componentType, key, value));
    const fallback = props.value == null ? defaultValue : undefined;
    this.value = this.state.value ?? (this.state.isReactive ? defaultValue : fallback);
    (scope.form?.values ?? this.node.host.pageFields).set(name, { componentType: this.componentType, read: () => this.getValue() });
    return this.value;
  }

  connect(controls: HTMLElement[], labels?: string[], groupLabel = this.name) {
    this.controls = controls;
    const target = this.group ? this.container : controls[0];
    if (!target) return;
    if (!this.group) {
      attr(target, "id", this.id);
      if (this.label) this.label.controlId = this.id;
    }
    attr(target, "aria-labelledby", this.label?.id ?? null);
    attr(target, "aria-label", this.label ? null : groupLabel);
    if (labels) controls.forEach((control, index) => {
      attr(control, "aria-label", [this.label?.text || groupLabel, labels[index]].filter(Boolean).join(" "));
      if (control === target) attr(control, "aria-labelledby", null);
    });
    this.syncAria();
  }

  getValue() { return this.value; }
  change = (value: unknown) => {
    this.value = value;
    this.state?.setValue(value);
    this.showError(undefined);
  };
  blur = () => this.showError(validate(this.getValue(), this.rules));
  focus() { this.controls[0]?.focus(); }

  showError(error: string | undefined) {
    this.currentError = error;
    attr(this.errorEl, "hidden", error ? null : "");
    setText(this.errorText, error);
    this.syncAria();
  }

  private syncAria() {
    for (const control of this.controls) {
      const description = [control.dataset.description, this.label?.hintId, this.currentError && this.errorEl.id]
        .filter(Boolean).join(" ");
      attr(control, "aria-invalid", this.currentError ? "true" : null);
      attr(control, "aria-describedby", description || null);
      attr(control, "aria-required", this.rules.some((rule) => rule.type === "required") ? "true" : null);
    }
  }
}

export const input: Builder = (node) => {
  const multiline = node.el.dataset.component === "TextArea";
  const field = new Field(node, multiline ? "textarea" : "input");
  const component = multiline ? new TextAreaComponent(field.container) : new TextComponent(field.container);
  const el = component.inputEl;
  // A primary action keeps focus on the field. If it clears the value,
  // leaving that reset field is not a new attempt to fill it in.
  let clearedWhileFocused = false;
  component.onChange((value) => {
    clearedWhileFocused = false;
    field.change(value);
  });
  node.on(el, "blur", () => {
    if (!clearedWhileFocused) field.blur();
    clearedWhileFocused = false;
  });
  return (props, scope) => {
    const value = field.configure(props, scope);
    const placeholder = text(props.placeholder);
    if (el.placeholder !== placeholder) component.setPlaceholder(placeholder);
    if (el instanceof HTMLInputElement) {
      const type = enumValue(props.type, ["text", "email", "password", "number", "url"], "text");
      if (el.type !== type) el.type = type;
    } else attr(el, "rows", String(Math.max(1, Math.min(100, number(props.rows, 3)))));
    if (setInputValue(el, value)) {
      clearedWhileFocused = el.ownerDocument.activeElement === el && el.value === "";
      field.showError(undefined);
    }
    field.connect([el]);
  };
};

export function selectOptions(el: HTMLSelectElement, choices: readonly [string, string][]) {
  const existing = Array.from(el.options, (option) => [option.value, option.textContent]);
  if (JSON.stringify(existing) !== JSON.stringify(choices)) {
    el.replaceChildren(...choices.map(([value, label]) => {
      const option = el.ownerDocument.createElement("option");
      option.value = value;
      setText(option, label);
      return option;
    }));
  }
}

export const select: Builder = (node) => {
  const field = new Field(node, "select");
  const component = new DropdownComponent(field.container).onChange(field.change);
  node.on(component.selectEl, "blur", field.blur);
  return (props, scope) => {
    const value = field.configure(props, scope);
    const choices: [string, string][] = elements(props.items).map(({ props }) => [text(props.value), text(props.label)]);
    if (value == null || text(props.placeholder)) choices.unshift(["", text(props.placeholder) || "Select…"]);
    attr(component.selectEl, "data-size", text(props.size));
    selectOptions(component.selectEl, choices);
    setInputValue(component.selectEl, value);
    field.connect([component.selectEl]);
  };
};

function dateValue(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  return text(value).slice(0, 10);
}

export const datePicker: Builder = (node) => {
  const field = new Field(node, "datepicker", true);
  field.container.addClass("openui-date");
  const from = new TextComponent(field.container);
  const to = new TextComponent(field.container);
  from.inputEl.type = to.inputEl.type = "date";
  let range = false;
  const change = () => field.change(range
    ? (from.getValue() || to.getValue() ? { from: from.getValue(), to: to.getValue() } : null)
    : from.getValue() || null);
  from.onChange(change);
  to.onChange(change);
  node.on(from.inputEl, "blur", field.blur);
  node.on(to.inputEl, "blur", field.blur);
  return (props, scope) => {
    const value = field.configure(props, scope);
    range = props.mode === "range";
    attr(to.inputEl, "hidden", range ? null : "");
    setInputValue(from.inputEl, dateValue(range ? record(value).from : value));
    setInputValue(to.inputEl, dateValue(record(value).to));
    attr(to.inputEl, "min", range && from.getValue() ? from.getValue() : null);
    field.connect(range ? [from.inputEl, to.inputEl] : [from.inputEl], range ? ["Start", "End"] : [""]);
  };
};

export const slider: Builder = (node) => {
  const field = new Field(node, "slider", true);
  const label = field.container.createEl("span");
  const ranges = field.container.createDiv("openui-ranges");
  let min = 0, max = 100, step = 1;
  let values: number[] = [];
  const controls: HTMLInputElement[] = [];
  const sliders = new KeyedList(ranges, (_, index) => String(index), () => {
    const el = ranges.ownerDocument.createElement("div");
    const control = new SliderComponent(el).setDynamicTooltip();
    const valueEl = el.createEl("output");
    let index = 0;
    control.onChange((value) => {
      values[index] = value;
      field.change([...values]);
      setText(valueEl, value);
    });
    control.sliderEl.onblur = field.blur;
    return {
      el,
      update(item: { index: number; value: number }) {
        index = item.index;
        attr(control.sliderEl, "min", String(min));
        attr(control.sliderEl, "max", String(max));
        attr(control.sliderEl, "step", step > 0 ? String(step) : "any");
        if (control.getValue() !== item.value) control.setValue(item.value);
        setText(valueEl, control.getValue());
        controls.push(control.sliderEl);
      },
    };
  });
  node.cleanup(() => sliders.dispose());
  return (props, scope) => {
    min = number(props.min);
    max = Math.max(min, number(props.max, 100));
    step = number(props.step, props.variant === "discrete" ? 1 : 0);
    const value = field.configure(props, scope, props.defaultValue);
    const entries = array(value);
    values = entries.filter((item) => item != null)
      .map((item) => Math.min(max, Math.max(min, number(item, min))));
    if (!entries.length) values.push(min);
    const caption = text(props.label) || text(props.name);
    setText(label, caption);
    controls.length = 0;
    sliders.update(values.map((value, index) => ({ index, value })));
    field.connect(controls, values.map((_, index) => values.length > 1 ? String(index + 1) : ""), caption);
  };
};

export const choiceGroup: Builder = (node) => {
  const kind = node.el.dataset.component!;
  const radio = kind === "RadioGroup";
  const switches = kind === "SwitchGroup";
  const field = new Field(node, kind.toLowerCase(), true);
  const name = domId();
  let aggregate: Props = {};
  let current: unknown;
  const controls: HTMLElement[] = [];
  const list = new KeyedList(field.container,
    (item: Props, index) => text(radio ? item.value : item.name) || String(index),
    () => {
      const el = node.el.ownerDocument.createElement(radio || !switches ? "label" : "div");
      el.classList.add("openui-choice");
      const toggle = switches ? new ToggleComponent(el) : undefined;
      const input = toggle ? undefined : el.createEl("input", { type: radio ? "radio" : "checkbox" });
      const control = toggle?.toggleEl ?? input!;
      const content = el.createDiv("openui-choice-content");
      const label = content.createDiv();
      label.id = domId();
      const description = content.createDiv("openui-hint");
      description.id = domId();
      let key = "";
      const change = (checked: boolean) => {
        if (radio) field.change(key);
        else {
          aggregate = { ...aggregate, [key]: checked };
          field.change(aggregate);
        }
      };
      if (input) {
        input.name = name;
        input.onchange = () => change(input.checked);
      }
      toggle?.onChange(change);
      control.onblur = field.blur;
      attr(control, "aria-labelledby", label.id);
      return {
        el,
        update(item) {
          key = text(radio ? item.value : item.name);
          setText(label, item.label ?? key);
          setText(description, item.description);
          description.hidden = !text(item.description);
          attr(control, "data-description", description.hidden ? null : description.id);
          const checked = radio ? current === key : aggregate[key] === true;
          if (input && input.checked !== checked) input.checked = checked;
          if (toggle && toggle.getValue() !== checked) toggle.setValue(checked);
          if (switches) attr(control, "role", "switch");
          controls.push(control);
        },
      };
    });
  node.cleanup(() => list.dispose());
  return (props, scope) => {
    const items = elements(props.items).map((item) => item.props);
    if (switches) attr(field.container, "data-variant", enumValue(props.variant, ["clear", "card", "sunk"], "clear"));
    const defaults = Object.fromEntries(items.map((item) => [text(item.name), item.defaultChecked === true]));
    current = field.configure(props, scope, radio ? props.defaultValue : defaults);
    aggregate = { ...defaults, ...record(current) };
    controls.length = 0;
    list.update(items);
    field.connect(controls);
    attr(field.container, "role", radio ? "radiogroup" : "group");
  };
};

export const selectableCards: Builder = (node) => {
  const cards = node.el.dataset.component === "OptionCards";
  const field = new Field(node, cards ? "optioncards" : "chips", true);
  field.container.classList.add(cards ? "openui-choice-cards" : "openui-chips");
  let multiple = false;
  let selection: string[] = [];
  const controls: HTMLElement[] = [];
  const list = new KeyedList(field.container, ({ item }: { item: Props; scope: Scope }) => text(item.value), () => {
    const el = node.el.ownerDocument.createElement("div");
    const component = new ButtonComponent(el);
    component.buttonEl.type = "button";
    const visual = component.buttonEl.createSpan("openui-option-visual");
    const title = component.buttonEl.createSpan();
    const subtitle = component.buttonEl.createSpan("openui-hint");
    let choice = "";
    let parentScope: Scope = {};
    component.onClick(() => {
      if (multiple) {
        selection = selection.includes(choice) ? selection.filter((value) => value !== choice) : [...selection, choice];
        field.change(selection);
      } else field.change(choice);
    });
    return {
      el,
      update({ item, scope }: { item: Props; scope: Scope }) {
        parentScope = scope;
        choice = text(item.value);
        const pressed = selection.includes(choice);
        if (component.buttonEl.disabled !== (item.disabled === true)) component.setDisabled(item.disabled === true);
        attr(component.buttonEl, "aria-pressed", String(pressed));
        component.buttonEl.classList.toggle("mod-cta", pressed);
        setText(title, item.title ?? item.label);
        setText(subtitle, item.subtitle);
        subtitle.hidden = !text(item.subtitle);
        node.slot(visual, cards ? item.topContent : item.icon, parentScope);
        controls.push(component.buttonEl);
      },
      dispose: () => node.disposeSlot(visual),
    };
  });
  node.cleanup(() => list.dispose());
  return (props, scope) => {
    multiple = props.type === "multiple";
    const value = field.configure(props, scope, props.defaultValue);
    selection = Array.isArray(value) ? value.map(text) : typeof value === "string" ? [value] : [];
    controls.length = 0;
    list.update(elements(props.items).map(({ props: item }) => ({ item, scope })));
    field.connect(controls);
  };
};
