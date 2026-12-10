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
  private useInitialState = true;

  constructor(private readonly options: ProgramOptions) {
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
    this.release();
    this.useInitialState = false;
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
      initialState: () => this.useInitialState ? this.options.initialState?.() : undefined,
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

  private render() {
    if (this.disposed) return;
    this.queued = false;
    this.runtime.render(this.source, this.streaming);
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
