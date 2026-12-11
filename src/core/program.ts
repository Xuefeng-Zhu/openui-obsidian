import { ACTION_STEPS, createParser, createStreamingParser, evaluate, type Library } from "@openuidev/lang-core";
import {
  createRendererRuntime,
  type RendererOptions, type RendererRuntime, type RendererTree, type RendererView, type TriggerAction,
} from "@openuidev/lang-core/runtime";
import { defaultLibrary } from "./library";
import { createToolAdapter, type DispatchTool } from "./tool-adapter";

export function createProgramParser(library: Library = defaultLibrary) {
  const schema = library.toJSONSchema();
  const parser = createParser(schema, library.root);
  return {
    parse: (source: string) => parser.parse(source),
    stream() {
      const stream = createStreamingParser(schema, library.root);
      return {
        push: (chunk: string) => stream.push(chunk),
        end: () => stream.getResult(true),
      };
    },
  };
}

export interface ProgramFrame {
  view: RendererView;
  tree: RendererTree;
}

export interface ProgramOptions extends Omit<RendererOptions, "library"> {
  library?: Library;
  dispatchTool?: DispatchTool;
  draw(frame: ProgramFrame): void;
}

export class ProgramSession {
  private runtime: RendererRuntime;
  private unsubscribe: () => void;
  private frame?: ProgramFrame;
  private rawFrame?: ProgramFrame;
  private blocked = false;
  private pendingVaultRefresh = false;
  private revision = 0;
  private lifetime = 0;
  private readonly waitingTools = new Set<(cancel: boolean) => void>();
  private source = "";
  private streaming = false;
  private queued = false;
  private mounted = false;
  private disposed = false;
  private initialState: ProgramOptions["initialState"];
  private readonly pausePolling = new WeakMap<RendererView["queryManager"], () => void>();
  private readonly tools?: ReturnType<typeof createToolAdapter>;

  constructor(private readonly options: ProgramOptions) {
    this.initialState = options.initialState;
    if (options.dispatchTool) this.tools = createToolAdapter(options.dispatchTool);
    this.runtime = this.createRuntime();
    this.unsubscribe = this.runtime.subscribe(() => this.schedule());
  }

  replace(source: string, streaming = false) {
    if (this.source !== source || this.streaming !== streaming) this.revision++;
    this.source = source;
    this.streaming = streaming;
    this.render();
  }

  push(chunk: string) { this.replace(this.source + chunk, true); }
  end() { this.replace(this.source); }
  get state() { return this.frame?.view.store.getSnapshot() ?? {}; }
  get parseResult() { return this.runtime.getParseResult(); }

  setLibrary(library: Library) {
    if (this.disposed || this.options.library === library) return;
    if (this.frame) {
      const state = this.state;
      this.initialState = () => state;
    }
    this.options.library = library;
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

  retryMutation(statementId: string) {
    const view = this.frame?.view;
    if (this.blocked || !view || view.queryManager.getMutationResult(statementId)?.status !== "error") return;
    return view.triggerAction("", undefined, {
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
    const tools = this.tools;
    return createRendererRuntime({
      library: this.options.library ?? defaultLibrary,
      initialState: () => this.initialState?.(),
      toolProvider: () => this.guardProvider(tools?.provider() ?? this.options.toolProvider?.()),
      callbacks: () => {
        const callbacks = this.options.callbacks?.() ?? {};
        const { onError } = callbacks;
        return tools && onError ? { ...callbacks, onError: (errors) => onError(errors.map(tools.publicError)) } : callbacks;
      },
    });
  }

  private release() {
    this.lifetime++;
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
        return (...args: unknown[]) => this.startTool(() => Reflect.apply(handler, target, args));
      },
    });
  }

  private async startTool(run: () => unknown, lifetime = this.lifetime): Promise<unknown> {
    if (this.disposed || lifetime !== this.lifetime) throw new Error("The OpenUI tool request was cancelled.");
    if (this.blocked || this.streaming) {
      await new Promise<void>((resolve, reject) => {
        const finish = (cancel: boolean) => {
          this.waitingTools.delete(finish);
          if (cancel) reject(new Error("The OpenUI tool request was cancelled."));
          else resolve();
        };
        this.waitingTools.add(finish);
      });
      return this.startTool(run, lifetime);
    }
    return run();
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

  private updatePolling({ queryManager }: RendererView) {
    let pause = this.pausePolling.get(queryManager);
    if (!pause) {
      const evaluate = queryManager.evaluateStatements;
      let last: Parameters<typeof evaluate> | undefined;
      queryManager.evaluateStatements = (...args) => {
        last = args;
        evaluate(...args);
      };
      pause = () => {
        if (!last) return;
        const [statements, context, options] = last;
        last = undefined;
        if (statements.some(({ refreshAST }) => refreshAST)) {
          // Re-register the settled queries with polling disabled. Cache keys and
          // dependency tracking are unchanged. The settled commit restores intervals.
          evaluate(statements.map((statement) => ({ ...statement, refreshAST: null })), context, options);
        }
      };
      this.pausePolling.set(queryManager, pause);
    }
    if (this.streaming) pause();
  }

  private render() {
    if (this.disposed) return;
    this.queued = false;
    const { view } = this.runtime.render(this.source, this.streaming);
    this.blocked = view.isStreaming;
    this.tools?.attach(view.queryManager);
    this.updatePolling(view);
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
    const current = this.runtime.render(this.source, this.streaming);
    if (!this.blocked) for (const finish of this.waitingTools) finish(false);
    if (this.rawFrame === current) return;
    this.rawFrame = current;
    this.frame = { ...current, view: { ...current.view, triggerAction: this.gateActions(current.view) } };
    this.options.draw(this.frame);
  }
}
