import type { OpenUIError } from "@openuidev/lang-core";
import type { RendererView } from "@openuidev/lang-core/runtime";

export type ToolKind = "query" | "mutation";
type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;
export type DispatchTool = (kind: ToolKind, name: string, args: Record<string, unknown>) => Promise<unknown>;

function splitToolName(key: string): { kind: ToolKind; name: string } | undefined {
  const separator = key.indexOf(":");
  const kind = key.slice(0, separator);
  if (separator >= 0 && (kind === "query" || kind === "mutation")) {
    return { kind, name: key.slice(separator + 1) };
  }
}

/**
 * Lang Core 1.3 sends both operations through a single name-only function map.
 * Tag names at the two registration entry points, including computed names, so
 * a query can never select a write handler. Keep the wire names inside this adapter.
 */
export function createToolAdapter(dispatch: DispatchTool) {
  const configured = new WeakSet<RendererView["queryManager"]>();
  // Resolve names when Core calls a tool so registry changes and misses reach dispatch.
  const handlers = new Proxy<Record<string, ToolHandler>>({}, {
    get(_target, key: string | symbol): ToolHandler | undefined {
      const tool = typeof key === "string" ? splitToolName(key) : undefined;
      if (tool) return (args) => dispatch(tool.kind, tool.name, args);
    },
  });

  return {
    provider: () => handlers,
    attach(queryManager: RendererView["queryManager"]) {
      if (configured.has(queryManager)) return;
      configured.add(queryManager);
      const { evaluateStatements, registerMutations } = queryManager;
      queryManager.evaluateStatements = (statements, context, options) => {
        const extraDeps = options?.extraDeps;
        evaluateStatements(statements.map((statement) => ({
          ...statement,
          toolAST: {
            k: "BinOp", op: "+", left: { k: "Str", v: "query:" },
            right: statement.toolAST ?? { k: "Str", v: "" },
          },
        })), context, extraDeps && { extraDeps: (key) => extraDeps(splitToolName(key)?.name ?? key) });
      };
      queryManager.registerMutations = (nodes) => registerMutations(nodes.map((node) => ({
        ...node, toolName: "mutation:" + node.toolName,
      })));
    },
    publicError(error: OpenUIError): OpenUIError {
      const tool = error.toolName === undefined ? undefined : splitToolName(error.toolName);
      if (!tool || tool.kind !== error.source) return error;
      return { ...error, toolName: tool.name, message: error.message.replace(`"${error.toolName}"`, () => `"${tool.name}"`) };
    },
  };
}
