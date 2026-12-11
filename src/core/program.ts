import { ACTION_STEPS, createParser, createStreamingParser, type Library } from "@openuidev/lang-core";
import {
  createRendererRuntime,
  type RendererOptions, type RendererRuntime, type RendererTree, type RendererView,
} from "@openuidev/lang-core/runtime";
import { defaultLibrary } from "./library";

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
  distinguishToolKinds?: boolean;
  draw(frame: ProgramFrame): void;
}

export class ProgramSession {
  private runtime: RendererRuntime;
  private unsubscribe: () => void;
  private frame?: ProgramFrame;
  private source = "";
  private streaming = false;
  private queued = false;
  private mounted = false;
  private disposed = false;
  private initialState: ProgramOptions["initialState"];
  private readonly pausePolling = new WeakMap<RendererView["queryManager"], () => void>();
  private readonly configuredManagers = new WeakSet<RendererView["queryManager"]>();

  constructor(private readonly options: ProgramOptions) {
    this.initialState = options.initialState;
    this.runtime = this.createRuntime();
    this.unsubscribe = this.runtime.subscribe(() => this.schedule());
  }

  replace(source: string, streaming = false) {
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

  invalidateQueries() {
    if (!this.streaming) this.frame?.view.queryManager.invalidate();
  }

  retryQueries() {
    if (!this.streaming) this.runtime.retry();
  }

  retryMutation(statementId: string) {
    const view = this.frame?.view;
    if (this.streaming || !view || view.queryManager.getMutationResult(statementId)?.status !== "error") return;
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
    return createRendererRuntime({
      library: this.options.library ?? defaultLibrary,
      initialState: () => this.initialState?.(),
      toolProvider: this.options.toolProvider,
      callbacks: this.options.callbacks,
    });
  }

  private release() {
    this.unsubscribe();
    this.runtime.unmount();
    this.frame?.view.store.dispose();
    this.frame = undefined;
    this.mounted = false;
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

  private configureTools({ queryManager }: RendererView) {
    if (!this.options.distinguishToolKinds || this.configuredManagers.has(queryManager)) return;
    this.configuredManagers.add(queryManager);
    // Lang Core uses one provider for both operations. Prefix the evaluated tool name
    // in each entry point so even a computed Query name cannot resolve to a write.
    const { evaluateStatements, registerMutations } = queryManager;
    queryManager.evaluateStatements = (statements, context, options) => evaluateStatements(
      statements.map((statement) => ({
        ...statement,
        toolAST: { k: "BinOp", op: "+", left: { k: "Str", v: "query:" }, right: statement.toolAST ?? { k: "Null" } },
      })), context, options,
    );
    queryManager.registerMutations = (nodes) => registerMutations(nodes.map((node) => ({
      ...node, toolName: "mutation:" + node.toolName,
    })));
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
    this.configureTools(view);
    this.updatePolling(view);
    if (this.mounted) this.runtime.commit();
    else {
      this.mounted = true;
      this.runtime.mount();
    }
    // Initialization and query registration can change the frame during commit.
    const current = this.runtime.render(this.source, this.streaming);
    if (this.frame === current) return;
    this.frame = current;
    this.options.draw(current);
  }
}
