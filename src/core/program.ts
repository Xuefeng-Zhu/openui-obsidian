import { ACTION_STEPS, buildMessage, createParser, createStreamingParser, evaluate, type Library, type OpenUIError, parseMessage, type ParseResult } from "@openuidev/lang-core";
import {
  createRendererRuntime,
  type RendererOptions, type RendererRuntime, type RendererTree, type RendererView, type TriggerAction,
} from "@openuidev/lang-core/runtime";
import { displayTree, prepareExpressions } from "./expressions";
import { joinBranches, programBody, settledSource, streamingSource } from "./source";
import { defaultLibrary } from "./library";
import { createToolAdapter, hasCurrentRead, type DispatchTool } from "./tool-adapter";

export function createProgramParser(library: Library = defaultLibrary) {
  const schema = library.toJSONSchema();
  const parser = createParser(schema, library.root);
  const parse = (source: string) => {
    const program = joinBranches(programBody(source));
    return prepareExpressions(parser.parse(program), program);
  };
  return {
    parse,
    stream() {
      const stream = createStreamingParser(schema, library.root);
      let source = "";
      return {
        push(chunk: string) {
          source += chunk;
          const program = streamingSource(joinBranches(programBody(source)));
          return prepareExpressions(stream.set(program), program);
        },
        end: () => parse(source),
      };
    },
  };
}

// Settle only the winning content body, keeping its markers and context.
function settledFrame(source: string) {
  const message = parseMessage(source);
  const settled = settledSource(message.content);
  if (settled.source === message.content) return { source, closedTail: false };
  return { source: buildMessage({ ...message, content: settled.source }), closedTail: settled.closedTail };
}

export interface ProgramFrame {
  view: RendererView;
  tree: RendererTree;
}

export interface ProgramOptions extends Omit<RendererOptions, "library"> {
  library?: Library;
  dispatchTool?: DispatchTool;
  validateRetry?(form: string): boolean;
  draw(frame: ProgramFrame): void;
}

export class ProgramSession {
  private runtime: RendererRuntime;
  private unsubscribe: () => void;
  private frame?: ProgramFrame;
  private rawFrame?: ProgramFrame;
  private readonly mutationForms = new Map<string, string>();
  private blocked = false;
  private pendingVaultRefresh = false;
  private revision = 0;
  private lifetime = 0;
  private readonly waitingTools = new Set<(cancel: boolean) => void>();
  private source = "";
  private program = "";
  private batchResult?: ParseResult;
  private streaming = false;
  private queued = false;
  private mounted = false;
  private disposed = false;
  private initialState: ProgramOptions["initialState"];
  private readonly tools: ReturnType<typeof createToolAdapter>;

  constructor(private readonly options: ProgramOptions) {
    this.initialState = options.initialState;
    this.tools = createToolAdapter(options.dispatchTool);
    this.runtime = this.createRuntime();
    this.unsubscribe = this.runtime.subscribe(() => this.schedule());
  }

  replace(source: string, streaming = false) {
    if (this.source !== source || this.streaming !== streaming) this.revision++;
    this.source = source;
    // Let Core decode framed messages before interpreting any DSL.
    const framed = /^\]\]>openui:/m.test(source);
    const program = joinBranches(framed ? source : programBody(source));
    const prepared = streaming
      ? { source: framed ? program : streamingSource(program), closedTail: false }
      : framed ? settledFrame(program) : settledSource(program);
    this.program = prepared.source;
    // Retain Core's incomplete metadata and partial flags on a moved tail.
    this.batchResult = prepared.closedTail ? createProgramParser(this.options.library).parse(source) : undefined;
    this.streaming = streaming;
    this.render();
  }

  push(chunk: string) { this.replace(this.source + chunk, true); }
  end() { this.replace(this.source); }
  get state() { return this.frame?.view.store.getSnapshot() ?? {}; }
  get parseResult() { return this.batchResult ?? this.runtime.getParseResult(); }

  setLibrary(library: Library) {
    if (this.disposed || this.options.library === library) return;
    if (this.frame) {
      const state = this.state;
      this.initialState = () => state;
    }
    this.options.library = library;
    if (this.batchResult) this.batchResult = createProgramParser(library).parse(this.source);
    this.restart();
  }

  invalidateQueries(statementIds?: string[]) {
    if (this.blocked || this.streaming) {
      if (!statementIds) this.pendingVaultRefresh = true;
      return;
    }
    this.frame?.view.queryManager.invalidate(statementIds);
  }

  retryQueries() {
    if (!this.blocked) this.runtime.retry();
  }

  publicError = (error: OpenUIError) => this.options.dispatchTool ? this.tools.publicError(error) : error;

  retryMutation(statementId: string) {
    const view = this.frame?.view;
    if (this.blocked || !view || view.queryManager.getMutationResult(statementId)?.status !== "error") return;
    const form = this.mutationForms.get(statementId);
    if (form !== undefined && this.options.validateRetry?.(form) === false) return;
    return view.triggerAction("", form, {
      steps: [{ type: ACTION_STEPS.Run, refType: "mutation", statementId }],
    });
  }

  reset() {
    if (this.disposed) return;
    this.initialState = undefined;
    this.restart();
  }

  private restart() {
    this.release();
    this.runtime = this.createRuntime();
    this.unsubscribe = this.runtime.subscribe(() => this.schedule());
    this.render();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
  }

  private createRuntime() {
    return createRendererRuntime({
      library: this.options.library ?? defaultLibrary,
      // Replay persisted fields only on mount. Later declarations must respect live edits.
      initialState: () => this.mounted ? undefined : this.initialState?.(),
      toolProvider: () => this.guardProvider(this.tools.provider() ?? this.options.toolProvider?.()),
      callbacks: () => {
        const callbacks = { ...this.options.callbacks?.() };
        const { onParseResult } = callbacks;
        if (onParseResult && this.batchResult) callbacks.onParseResult = () => onParseResult(this.parseResult);
        const { onError } = callbacks;
        return this.options.dispatchTool && onError
          ? { ...callbacks, onError: (errors) => onError(errors.map(this.publicError)) } : callbacks;
      },
    });
  }

  private release() {
    this.lifetime++;
    this.mutationForms.clear();
    this.unsubscribe();
    this.runtime.unmount();
    this.frame?.view.store.dispose();
    for (const finish of this.waitingTools) finish(true);
    this.revision++;
    this.rawFrame = undefined;
    this.frame = undefined;
    this.mounted = false;
  }

  private guardProvider(provider: ReturnType<NonNullable<ProgramOptions["toolProvider"]>>) {
    if (!provider) return provider;
    return new Proxy(provider, {
      get: (target, key) => {
        const handler: unknown = Reflect.get(target, key);
        if (typeof handler !== "function") return handler;
        return (...args: unknown[]) => this.startTool(() => Reflect.apply(handler, target, args), key, args[0]);
      },
    });
  }

  private async startTool(run: () => unknown, key: PropertyKey, input: unknown): Promise<unknown> {
    if (this.disposed) return;
    if (!this.blocked && !this.streaming) return run();
    const lifetime = this.lifetime;
    while (this.blocked || this.streaming) {
      await new Promise<void>((resolve, reject) => {
        const finish = (cancel: boolean) => {
          this.waitingTools.delete(finish);
          if (cancel) reject(new Error("The OpenUI tool request was cancelled."));
          else resolve();
        };
        this.waitingTools.add(finish);
      });
      if (this.disposed || lifetime !== this.lifetime) return;
    }
    // Core discards a resolved fetch whose key no longer belongs to this reader.
    const manager = this.frame?.view.queryManager;
    const ids = this.parseResult?.queryStatements.map(({ statementId }) => statementId) ?? [];
    if (manager && hasCurrentRead(manager, ids, key, input)) return run();
  }

  private gateActions(view: RendererView): TriggerAction {
    return async (label, form, action) => {
      const revision = this.revision;
      const allowed = () => this.revision === revision && !this.blocked && !this.streaming &&
        this.frame?.view.store === view.store;
      if (!allowed()) return;
      if (!action || !("steps" in action)) return view.triggerAction(label, form, action);

      // A replacement invalidates the rest of a running plan, even if it settles
      // before an already-started mutation finishes.
      for (const step of action.steps) {
        if (!allowed()) return;
        if (step.type === ACTION_STEPS.Run && step.refType === "mutation") {
          if (view.queryManager.getMutationResult(step.statementId)?.status === "loading") return;
          if (form === undefined) this.mutationForms.delete(step.statementId);
          else this.mutationForms.set(step.statementId, form);
          const mutation = this.parseResult?.mutationStatements.find(({ statementId }) => statementId === step.statementId);
          const args = mutation?.argsAST ? evaluate(mutation.argsAST, view.evaluationContext) : undefined;
          if (!await view.queryManager.fireMutation(step.statementId, args && typeof args === "object" ? { ...args } : {})) return;
        } else await view.triggerAction(label, form, { steps: [step] });
      }
    };
  }

  private schedule() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      if (!this.queued) return;
      this.queued = false;
      this.render();
    });
  }

  private render() {
    if (this.disposed) return;
    this.queued = false;
    const { view } = this.runtime.render(this.program, this.streaming);
    const result = this.runtime.getParseResult();
    if (result) prepareExpressions(result, this.program);
    this.blocked = view.isStreaming;
    const queries = this.tools.attach(view);
    if (this.streaming) queries.pausePolling();
    if (this.mounted) this.runtime.commit();
    else {
      this.mounted = true;
      this.runtime.mount();
    }
    if (!this.blocked && this.pendingVaultRefresh) {
      this.pendingVaultRefresh = false;
      view.queryManager.invalidate();
    }
    // Initialization and query registration can change the frame during commit.
    const current = this.runtime.render(this.program, this.streaming);
    if (!this.blocked) for (const finish of this.waitingTools) finish(false);
    if (this.rawFrame === current) return;
    // Deliver diagnostics for the initialized frame that will actually be drawn.
    this.runtime.commit();
    this.rawFrame = current;
    const tree = displayTree(current.tree, current.view, this.parseResult,
      this.options.library ?? defaultLibrary);
    this.frame = { tree, view: { ...current.view, triggerAction: this.gateActions(current.view) } };
    this.options.draw(this.frame);
  }
}
