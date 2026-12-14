import { ButtonComponent, type App, type Component } from "obsidian";
import {
  resolveStateField, type ElementNode, type InferStateFieldValue, type Library, type OpenUIError, type StateField,
} from "@openuidev/lang-core";
import type { RendererView } from "@openuidev/lang-core/runtime";
import { ProgramSession, type ProgramFrame, type ProgramOptions } from "../core/program";
import type { OpenUILibrary } from "../core/extensions";
import type { DefaultComponent } from "../core/library";
import { isCancelledVaultWrite, vaultWriteCancelled } from "../vault-tools";
import { button, dispatchAction, followUp, validateForm } from "./actions";
import { chart, chartDatum } from "./charts";
import {
  callout, cardBlock, cardItem, code, entityList, followUps, gallery, heading, icon,
  image, list, listItem, markdown, mediaText, metric, plain, tag, tags,
} from "./content";
import { DomNode, KeyedList, attr, noScope, setText, type Builder, type DomHost, type FormScope } from "./dom";
import { choiceGroup, datePicker, form, formControl, input, select, selectableCards, slider } from "./forms";
import { accordion, accordionItem, buttons, carouselComponent, modal, separator, stack, steps, stepsItem, tabItem, tabs } from "./layout";
import { column, editableTable, table } from "./tables";

const builders = {
  Accordion: accordion, AccordionItem: accordionItem, AreaChart: chart, BarChart: chart,
  BoldText: plain, Button: button, Buttons: buttons, Callout: callout, Card: stack, CardHeader: heading,
  Carousel: carouselComponent, CheckBoxGroup: choiceGroup, CheckBoxItem: option,
  ChipItem: option, Chips: selectableCards, CodeBlock: code, Col: column,
  CompositeCardBlock: cardBlock, CompositeCardItem: cardItem, ContextCardBlock: cardBlock, ContextCardItem: cardItem,
  DatePicker: datePicker, EditableTable: editableTable, EntityList: entityList,
  FollowUpBlock: followUps, FollowUpItem: followUp, Form: form, FormControl: formControl, HorizontalBarChart: chart,
  Icon: icon, IconButton: button, IconText: mediaText, Image: image, ImageBlock: image,
  ImageGallery: gallery, ImageText: mediaText, ImageTextLarge: mediaText, InlineHeader: heading,
  Input: input, Label: plain, LineChart: chart, ListBlock: list, ListItem: listItem,
  MarkDownRenderer: markdown, MetricIndicatorInline: metric, MetricIndicatorWithStrikethrough: metric,
  Modal: modal, OptionCard: option, OptionCards: selectableCards, OverviewCardBlock: cardBlock,
  OverviewCardItem: cardItem, PieChart: chart, Point: chartDatum, RadarChart: chart, RadialChart: chart,
  RadioGroup: choiceGroup, RadioItem: option, ScatterChart: chart, ScatterSeries: chartDatum,
  Select: select, SelectItem: option, Separator: separator, Series: chartDatum, SingleStackedBarChart: chart,
  Slice: chartDatum, Slider: slider, SnippetCardBlock: cardBlock, SnippetCardItem: cardItem,
  Stack: stack, Steps: steps, StepsItem: stepsItem, SwitchGroup: choiceGroup, SwitchItem: option,
  TabItem: tabItem, Table: table, Tabs: tabs, Tag: tag, TagBlock: tags, Text: plain,
  TextArea: input, TextCallout: callout, TextContent: markdown, VisualCardBlock: cardBlock, VisualCardItem: cardItem,
} satisfies Record<DefaultComponent, Builder>;

const streamMemoBuilders = new Set<Builder>([button, followUp, heading, input, markdown, plain, separator]);

function option(node: DomNode): ReturnType<Builder> {
  const label = node.el.createEl("span");
  const details = node.el.createDiv("openui-hint");
  return (props) => {
    setText(label, props.label ?? props.title ?? props.name ?? props.value);
    setText(details, props.description ?? props.subtitle);
    details.hidden = !details.textContent;
  };
}

function createNode(host: DomHost, element: ElementNode, library?: Library) {
  const name = element.typeName;
  const builder = Object.hasOwn(builders, name) ? builders[name as DefaultComponent] : custom;
  function custom(node: DomNode): ReturnType<Builder> {
    const extension = (library as OpenUILibrary | undefined)?.components[name]?.component;
    if (!extension) return option(node);
    let active = true;
    node.cleanup(() => { active = false; });
    return (props, scope) => {
      const slots = new Map<HTMLElement, unknown>();
      const view = host.view;
      const formName = scope.form?.name;
      extension({
        el: node.el, app: host.app, sourcePath: host.sourcePath, streaming: view.isStreaming,
        bindField<T = unknown>(field: string, value?: T): StateField<InferStateFieldValue<T>> {
          const binding = resolveStateField<InferStateFieldValue<T>>(field, value, view.store, view.evaluationContext,
            (key) => view.getFieldValue(formName, key),
            (key, next) => view.setFieldValue(formName, name, key, next));
          let current = binding.value;
          (scope.form?.values ?? host.pageFields).set(field, { componentType: name, read: () => current });
          return {
            ...binding,
            setValue(next) {
              if (!active) return;
              current = next;
              binding.setValue(next);
            },
          };
        },
        async dispatchAction(label, action, options) {
          if (active) await dispatchAction(node, scope, label, action, options?.submit);
        },
      }, props, (parent, value = props.children) => { slots.set(parent, value); });
      for (const [parent, value] of slots) node.slot(parent, value, scope);
    };
  }
  const mode = builder === custom ? "extension" : streamMemoBuilders.has(builder) ? "stream-memo" : "native";
  return new DomNode(host, element, builder, mode);
}

export interface RendererOptions extends Omit<ProgramOptions, "draw"> {
  app: App;
  owner: Component;
  sourcePath: string;
  registrationError?(name: string): string | undefined;
}

export class OpenUIRenderer {
  private readonly mount: HTMLElement;
  private readonly content: HTMLElement;
  private readonly status: HTMLElement;
  private readonly toolStatus: HTMLElement;
  private readonly failures: HTMLElement;
  private readonly diagnostic: HTMLDetailsElement;
  private readonly summary: HTMLElement;
  private readonly diagnosticItems: KeyedList<OpenUIError>;
  private readonly failureItems: KeyedList<OpenUIError>;
  private readonly root: KeyedList<ElementNode>;
  private readonly host: DomHost;
  private readonly session: ProgramSession;
  private frame?: ProgramFrame;
  private readonly forms = new Map<string, FormScope>();
  private externalStatus = "";
  private interrupted = false;
  private programErrors: OpenUIError[] = [];
  private renderErrors: OpenUIError[] = [];
  private diagnosticsKey = "[]";

  constructor(container: HTMLElement, private readonly options: RendererOptions) {
    this.mount = container.createDiv("openui-block");
    this.status = this.mount.createDiv({
      cls: "openui-status",
      attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });
    this.toolStatus = this.mount.createDiv({
      cls: "openui-status",
      attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });
    this.failures = this.mount.createDiv("openui-failures");
    this.failures.setAttribute("role", "alert");
    this.content = this.mount.createDiv("openui-content");
    this.diagnostic = this.mount.createEl("details", { cls: "openui-diagnostics" });
    this.diagnostic.hidden = true;
    this.summary = this.diagnostic.createEl("summary");
    const list = this.diagnostic.createEl("ul");
    this.diagnosticItems = new KeyedList(list, errorKey, () => {
      const el = list.ownerDocument.createElement("li");
      const code = el.createEl("code");
      const message = el.createSpan();
      const hint = el.createDiv("openui-hint");
      return { el, update(error) {
        setText(code, error.code);
        const location = [error.statementId, error.component, error.path].filter(Boolean).join(" · ");
        setText(message, " " + (location ? location + " — " : "") + error.message);
        setText(hint, error.hint);
        hint.hidden = !error.hint;
      } };
    });

    this.failureItems = new KeyedList(this.failures, errorKey, () => {
      const el = this.failures.ownerDocument.createElement("div");
      const label = el.createEl("span");
      const retry = new ButtonComponent(el).setButtonText("Retry");
      retry.buttonEl.type = "button";
      let current: OpenUIError;
      retry.onClick(() => {
        if (current.source === "mutation" && current.statementId) void this.session.retryMutation(current.statementId);
        else if (current.statementId) this.session.invalidateQueries([current.statementId]);
        else this.session.retryQueries();
      });
      return { el, update: (error) => {
        current = error;
        const message = (error.source === "mutation" ? "Mutation" : "Query") +
          (error.statementId ? " " + error.statementId : "") + " failed. " + error.message;
        setText(label, message);
        attr(retry.buttonEl, "aria-label", "Retry " + error.source + (error.statementId ? " " + error.statementId : ""));
        attr(retry.buttonEl, "hidden", error.code === "query-cycle" ? "" : null);
        const view = this.frame?.view;
        const id = error.statementId;
        const pending = id && (error.source === "mutation"
          ? view?.queryManager.getMutationResult(id)?.status === "loading"
          : view?.queryManager.isLoading(id));
        const disabled = !!view?.isStreaming || !!pending;
        if (retry.buttonEl.disabled !== disabled) retry.setDisabled(disabled);
      } };
    });

    const renderer = this;
    this.host = {
      app: options.app,
      owner: options.owner,
      get sourcePath() { return options.sourcePath; },
      document: container.ownerDocument,
      get view(): RendererView { return renderer.frame!.view; },
      pageFields: new Map(),
      registerForm: (form) => this.forms.set(form.name, form),
      report: (error) => this.renderErrors.push(error),
      create: (element) => createNode(this.host, element, this.options.library),
    };
    this.root = new KeyedList(this.content, (element) =>
      JSON.stringify([element.typeName, element.componentId ?? element.statementId ?? "root"]), (element) => {
      const node = this.host.create(element);
      return { get el() { return node.mountedElement; }, update: (element) => node.render(element, noScope), dispose: () => node.dispose() };
    });
    this.session = new ProgramSession({
      ...options,
      validateRetry: (name) => {
        const form = this.forms.get(name);
        return !!form && validateForm({ form });
      },
      callbacks: () => ({
        ...options.callbacks?.(),
        onAction: (event) => {
          const handler = options.callbacks?.().onAction;
          const name = event.formName;
          const fields = name ? this.forms.get(name)?.values ?? [] : this.host.pageFields;
          const payload = Object.fromEntries([...fields].map(([key, field]) =>
            [key, { componentType: field.componentType, value: field.read() }]));
          const formState = name ? { [name]: payload } : {
            ...Object.fromEntries(Object.entries(this.state).filter(([key]) => key.startsWith("$"))),
            ...payload,
          };
          handler?.({ ...event, formState });
        },
        onError: (errors) => {
          this.programErrors = errors.filter(error => !isCancelledVaultWrite(error)).map(error => {
            const reason = error.code === "unknown-component" && error.component &&
              options.registrationError?.(error.component);
            return reason ? { ...error, message: reason } : error;
          });
        },
      }),
      draw: (frame) => this.draw(frame),
    });
  }

  setSourcePath(path: string) { this.options.sourcePath = path; }

  replace(source: string, streaming = false) {
    this.interrupted = false;
    this.session.replace(source, streaming);
  }
  push(chunk: string) { this.interrupted = false; this.session.push(chunk); }
  end() { this.session.end(); }
  reset() {
    this.diagnosticsKey = "";
    this.programErrors = [];
    this.session.reset();
  }
  invalidateQueries() { this.session.invalidateQueries(); }
  setLibrary(library: Library) {
    if (this.options.library === library) return;
    this.diagnosticsKey = "";
    this.programErrors = [];
    this.options.library = library;
    this.session.setLibrary(library);
  }
  get state() { return this.session.state; }

  // Keep partial controls gated without announcing an ongoing load.
  interrupt() {
    this.interrupted = true;
    attr(this.content, "aria-busy", null);
  }

  announce(message: string) {
    this.externalStatus = message;
    this.updateStatus();
  }

  dispose() {
    this.session.dispose();
    this.root.dispose();
    this.forms.clear();
    this.diagnosticItems.dispose();
    this.failureItems.dispose();
    this.mount.remove();
  }

  private showDiagnostics(errors: OpenUIError[]) {
    const key = JSON.stringify(errors);
    if (this.diagnosticsKey === key) return;
    this.diagnosticsKey = key;
    this.diagnostic.hidden = errors.length === 0;
    if (this.diagnostic.hidden) this.diagnostic.open = false;
    setText(this.summary, this.diagnostic.hidden ? "" :
      errors.length + (errors.length === 1 ? " OpenUI diagnostic" : " OpenUI diagnostics"));
    this.diagnosticItems.update(errors);
    this.options.callbacks?.().onError?.(errors);
  }

  private updateStatus() {
    const frame = this.frame;
    const message = this.externalStatus || (frame?.view.isStreaming ? "Rendering OpenUI…" : "");
    setText(this.status, message);
  }

  private draw(frame: ProgramFrame) {
    const active = this.host.document.activeElement;
    const focus = active instanceof HTMLElement && this.content.contains(active) ? active : null;
    const selection = focus instanceof HTMLTextAreaElement || focus instanceof HTMLInputElement
      ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection] as const : undefined;
    this.frame = frame;
    const { tree, view } = frame;
    this.renderErrors = [];
    this.forms.clear();
    this.host.pageFields.clear();
    this.root.update(tree.root ? [tree.root] : [], true);
    this.showDiagnostics(view.isStreaming ? this.programErrors : [...this.programErrors, ...this.renderErrors]);
    const { __openui_errors: errors, __openui_refetching: refetching } = view.queryManager.getSnapshot();
    const toolErrors = errors.filter(({ source }) => source === "query" || source === "mutation")
      .map(this.session.publicError);
    this.failureItems.update(toolErrors.filter(error => !isCancelledVaultWrite(error)));
    attr(this.failures, "hidden", this.failures.childElementCount ? null : "");
    const mutations = this.session.parseResult?.mutationStatements ?? [];
    const loading: string[] = [];
    const completed: string[] = [];
    for (const { statementId } of mutations) {
      const status = view.queryManager.getMutationResult(statementId)?.status;
      if (status === "loading") loading.push(statementId);
      else if (status === "success") completed.push(statementId);
    }
    const toolMessage = [
      tree.isQueryLoading && (refetching.length ? "Refreshing data…" : "Loading data…"),
      loading.length && "Running " + loading.join(", ") + "…",
      toolErrors.some(error => error.statementId && !loading.includes(error.statementId) && isCancelledVaultWrite(error)) && vaultWriteCancelled,
      completed.length && "Completed: " + completed.join(", "),
    ].filter(Boolean).join(" ");
    setText(this.toolStatus, toolMessage);
    attr(this.content, "aria-busy", !this.interrupted && (view.isStreaming || tree.isQueryLoading || loading.length) ? "true" : null);
    if (focus?.isConnected && this.host.document.activeElement !== focus && !focus.closest("[hidden]")) {
      focus.focus({ preventScroll: true });
      if ((focus instanceof HTMLInputElement || focus instanceof HTMLTextAreaElement) &&
        selection && selection[0] !== null && selection[1] !== null) {
        focus.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
      }
    }
    this.updateStatus();
  }
}

function errorKey(error: OpenUIError) {
  return JSON.stringify([error.source, error.code, error.statementId, error.path, error.component]);
}
