import { evaluate, evaluateRoot, type ASTNode, type Library, type ParseResult } from "@openuidev/lang-core";
import type { RendererTree, RendererView } from "@openuidev/lang-core/runtime";

// Materialized props contain both ordinary values and expression nodes. Keep
// Core's shared args/mappedProps intact and never modify the parser's cache.
function normalizeExpressions<T>(root: T): T {
  function scope(names: Map<string, string>, depth = 0) {
    const seen = new WeakMap<object, unknown>();
    function visit(value: unknown): unknown {
      if (!value || typeof value !== "object") return value;
      if (seen.has(value)) return seen.get(value);
      const next = transform(value);
      seen.set(value, next);
      return next;
    }
    function transform(value: object): unknown {
      if (Array.isArray(value)) {
        const next = value.map(visit);
        return next.some((item, i) => item !== value[i]) ? next : value;
      }
      const node = value as ASTNode;
      if (node.k === "Arr" && Array.isArray(node.els)) {
        const items = node.els.filter((item) => item?.k !== "Ph");
        if (items.length !== node.els.length) return { ...node, els: items.map(visit) };
      }
      if ((node.k === "Member" || node.k === "Index") && node.obj?.k === "Comp" && node.obj.componentId) {
        return { k: "Null" };
      }
      if (node.k === "Ref") {
        const local = names.get(node.n);
        if (local && local !== node.n) return { ...node, n: local };
      }
      if (node.k === "Comp" && node.name === "Each" && Array.isArray(node.args) && node.args.length >= 3) {
        const [list, binding, template] = node.args;
        const name = binding?.k === "Str" ? binding.v : binding?.k === "Ref" ? binding.n : undefined;
        if (name) {
          // Core substitutes through nested templates. Rename only shadowing
          // iterators and leave the input list in the enclosing scope.
          const local = names.has(name) ? "#" + depth + ":" + name : name;
          const inner = scope(new Map(names).set(name, local), depth + 1);
          const items = visit(list);
          const body = inner(template);
          if (local === name && items === list && body === template) return node;
          return { ...node, args: [items, { k: "Str", v: local }, body] };
        }
      }
      const entries = Object.entries(value);
      const next = entries.map(([key, item]) => [key, visit(item)] as const);
      return next.some(([, item], i) => item !== entries[i][1]) ? Object.fromEntries(next) : value;
    }
    return visit;
  }
  return scope(new Map())(root) as T;
}

type Entry = Pick<ParseResult, "root" | "rootExpression">;
const entries = new WeakMap<ParseResult, Entry>();

export function displayTree(tree: RendererTree, view: RendererView, result: ParseResult | null,
  library: Library): RendererTree {
  if (!result) return tree;
  const defaults = new Map<string, unknown>();
  if (view.isStreaming) {
    for (const query of result.queryStatements) {
      if (query.defaultsAST && !view.queryManager.getCall?.(query.statementId)) {
        defaults.set(query.statementId, evaluate(query.defaultsAST, view.evaluationContext));
      }
    }
  }
  let normalized = entries.get(result);
  if (!normalized) {
    const entry = { root: result.root, rootExpression: result.rootExpression };
    normalized = result.root?.hasDynamicProps === false ? entry : normalizeExpressions(entry);
    entries.set(result, normalized);
  }
  if (!defaults.size && normalized.root === result.root && normalized.rootExpression === result.rootExpression) return tree;
  const { resolveRef } = view.evaluationContext;
  const ctx = { ...view.evaluationContext, resolveRef: (id: string) =>
    defaults.has(id) ? defaults.get(id) : resolveRef(id) };
  return { ...tree, root: evaluateRoot(normalized, { ctx, store: view.store, library }) };
}
