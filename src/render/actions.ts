import { ButtonComponent, setIcon } from "obsidian";
import { ACTION_STEPS, isElementNode, type ActionPlan } from "@openuidev/lang-core";
import { validate } from "@openuidev/lang-core";
import { attr, enumValue, iconName, setText, text, type Builder, type DomNode, type Scope } from "./dom";

export function actionPlan(value: unknown): ActionPlan | undefined {
  if (value && typeof value === "object" && "steps" in value && Array.isArray(value.steps)) return value as ActionPlan;
  return undefined;
}

export function validateForm(scope: Scope): boolean {
  let invalid;
  for (const field of scope.form?.fields ?? []) {
    const error = validate(field.getValue(), field.rules);
    field.showError(error);
    if (error && !invalid) invalid = field;
  }
  invalid?.focus();
  return !invalid;
}

export async function dispatchAction(node: DomNode, scope: Scope, label: string, action?: unknown, primary = false) {
  const plan = actionPlan(action);
  // A plain list of actions is data. It must never be executed as a plan.
  if (node.host.view.isStreaming || (action != null && !plan)) return;
  const submits = !plan || plan.steps.some((step) => step.type === ACTION_STEPS.ToAssistant ||
    step.type === "custom_action");
  const writes = plan?.steps.some((step) => step.type === ACTION_STEPS.Run && step.refType === "mutation");
  if ((writes || (primary && submits)) && !validateForm(scope)) return;
  return node.host.view.triggerAction(label, scope.form?.name, plan);
}

export function onAction(node: DomNode, button: ButtonComponent) {
  let activate = () => {};
  node.on(button.buttonEl, "click", () => activate());
  return (label: string, scope: Scope, action?: unknown, primary = false) => {
    if (button.buttonEl.disabled !== node.host.view.isStreaming) button.setDisabled(node.host.view.isStreaming);
    activate = () => { void dispatchAction(node, scope, label, action, primary); };
  };
}

export const button: Builder = (node) => {
  const component = new ButtonComponent(node.el);
  component.buttonEl.type = "button";
  const iconOnly = node.el.dataset.component === "IconButton";
  const click = onAction(node, component);
  let lastIcon = "";
  return (props, scope) => {
    const label = text(iconOnly ? props.name : props.label);
    const variant = enumValue(props.variant, ["primary", "secondary", "tertiary"], iconOnly ? "secondary" : "primary");
    const el = component.buttonEl;
    attr(el, "data-variant", variant);
    el.classList.toggle("mod-cta", variant === "primary");
    el.classList.toggle("mod-warning", props.type === "destructive");
    attr(el, "data-size", text(props.size) || "medium");
    if (iconOnly) {
      const icon = isElementNode(props.icon) ? iconName(props.icon.props) : "";
      attr(el, "aria-label", label || "Action");
      attr(el, "title", label || null);
      attr(el, "data-shape", enumValue(props.shape, ["square", "circle"], "square"));
      if (icon !== lastIcon) {
        el.empty();
        if (icon) setIcon(el, icon);
        else setText(el, label);
        lastIcon = icon;
      } else if (!icon) setText(el, label);
    } else setText(el, label);
    click(label, scope, props.action, !iconOnly && variant === "primary");
  };
};

export const followUp: Builder = (node) => {
  const btn = new ButtonComponent(node.el);
  btn.buttonEl.type = "button";
  const click = onAction(node, btn);
  return (props, scope) => {
    const label = text(props.text);
    setText(btn.buttonEl, label);
    click(label, scope);
  };
};
