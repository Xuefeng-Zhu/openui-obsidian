import type { OpenUIError } from "@openuidev/lang-core";
import type { RendererView } from "@openuidev/lang-core/runtime";

export type ToolKind = "query" | "mutation";
type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;
export type DispatchTool = (kind: ToolKind, name: string, args: Record<string, unknown>) => Promise<unknown>;
type QueryManager = RendererView["queryManager"];
interface QueryLifecycle { pausePolling(): void }

function splitToolName(key: string): { kind: ToolKind; name: string } | undefined {
  const separator = key.indexOf(":");
  const kind = key.slice(0, separator);
  if (separator >= 0 && (kind === "query" || kind === "mutation")) {
    return { kind, name: key.slice(separator + 1) };
  }
}

/**
 * Lang Core 1.3 owns the manager and exposes a name-only tool provider. Adapt
 * its registration methods here so the rest of the host can deal in tool kinds
 * and pause polling without knowing how queries were registered.
 */
export function createToolAdapter(dispatch?: DispatchTool) {
  const lifecycles = new WeakMap<QueryManager, QueryLifecycle>();
  // Resolve names when Core calls a tool so registry changes and misses reach dispatch.
  const handlers = dispatch && new Proxy<Record<string, ToolHandler>>({}, {
    get(_target, key: string | symbol): ToolHandler | undefined {
      const tool = typeof key === "string" ? splitToolName(key) : undefined;
      if (tool) return (args) => dispatch(tool.kind, tool.name, args);
    },
  });

  return {
    provider: () => handlers,
    attach({ queryManager, evaluationContext, store }: RendererView): QueryLifecycle {
      const existing = lifecycles.get(queryManager);
      if (existing) return existing;

      // Named state is raw data. Only field access should unwrap {value, componentType}.
      const { getState, resolveRef } = evaluationContext;
      evaluationContext.getState = (name) => name.startsWith("$") ? store.get(name) : getState(name);

      // Core tracks one previous key. Keep the last settled value visible
      // when a second argument change overtakes an unfinished refresh.
      const settled = new Map<string, unknown>();
      evaluationContext.resolveRef = (id) => {
        const value = resolveRef(id);
        if (!queryManager.getCall?.(id)) return value;
        if (queryManager.isLoading(id)) return settled.has(id) ? settled.get(id) : value;
        if (!queryManager.getSnapshot().__openui_errors.some((error) => error.statementId === id)) {
          settled.set(id, value);
        }
        return value;
      };

      const { evaluateStatements, registerMutations } = queryManager;
      let last: Parameters<typeof evaluateStatements> | undefined;
      queryManager.evaluateStatements = (statements, context, options) => {
        const active = new Set(statements.map(({ statementId }) => statementId));
        for (const id of settled.keys()) if (!active.has(id)) settled.delete(id);
        const extraDeps = options?.extraDeps;
        const queries: typeof statements = dispatch ? statements.map((statement) => ({
          ...statement,
          toolAST: {
            k: "BinOp", op: "+", left: { k: "Str", v: "query:" },
            right: statement.toolAST ?? { k: "Str", v: "" },
          },
        })) : statements;
        const queryOptions = dispatch && extraDeps
          ? { extraDeps: (key: string) => extraDeps(splitToolName(key)?.name ?? key) } : options;
        last = [queries, context, queryOptions];
        evaluateStatements(...last);
      };
      if (dispatch) {
        queryManager.registerMutations = (nodes) => registerMutations(nodes.map((node) => ({
          ...node, toolName: "mutation:" + node.toolName,
        })));
      }
      const lifecycle: QueryLifecycle = {
        pausePolling() {
          if (!last) return;
          const [queries, context, options] = last;
          last = undefined;
          if (queries.some(({ refreshAST }) => refreshAST)) {
            // Keep the same cache keys and dependencies. Core restores intervals at settlement.
            evaluateStatements(queries.map((query) => ({ ...query, refreshAST: null })), context, options);
          }
        },
      };
      lifecycles.set(queryManager, lifecycle);
      return lifecycle;
    },
    publicError(error: OpenUIError): OpenUIError {
      const tool = error.toolName === undefined ? undefined : splitToolName(error.toolName);
      if (!tool || tool.kind !== error.source) return error;
      return { ...error, toolName: tool.name, message: error.message.replace(`"${error.toolName}"`, () => `"${tool.name}"`) };
    },
  };
}

// A dependent fetch can be queued by Core during an edit. By the time the
// queue drains, commit has installed the final calls (including MCP names).
export function hasCurrentRead(manager: QueryManager, ids: string[], key: PropertyKey, input: unknown) {
  const request = key === "callTool" ? input as { name: string; arguments: unknown } :
    { name: key, arguments: input };
  return ids.some((id) => {
    const call = manager.getCall?.(id);
    return call && call.toolName === request.name &&
      JSON.stringify(call.args ?? {}) === JSON.stringify(request.arguments);
  });
}
