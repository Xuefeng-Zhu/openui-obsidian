import { evaluate, evaluateRoot, parseExpression, split, tokenize, walkAST, type ASTNode, type Library, type ParseResult } from "@openuidev/lang-core";
import type { RendererTree, RendererView } from "@openuidev/lang-core/runtime";

// Materialized props contain both ordinary values and expression nodes. Keep
// Core's shared args/mappedProps intact and never modify the parser's cache.
function componentValue(node: ASTNode): boolean {
  if (node?.k === "Comp" && node.componentId) return true;
  if (node?.k === "Comp" && (node.name === "First" || node.name === "Last")) {
    const list = node.args[0];
    if (list?.k === "Arr") {
      const items = list.els.filter(item => item.k !== "Ph");
      const selected = items.at(node.name === "First" ? 0 : -1);
      return !!selected && componentValue(selected);
    }
  }
  if (node?.k === "Index" && node.obj.k === "Arr" && node.index.k === "Num") {
    const selected = node.obj.els.filter(item => item.k !== "Ph")[node.index.v];
    return !!selected && componentValue(selected);
  }
  return false;
}

function normalizeExpressions<T>(root: T, symbols?: ReadonlyMap<string, ASTNode>): T {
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
        const items = node.els.filter(item => item?.k !== "Ph" &&
          !(symbols && item?.k === "Ref" && !names.has(item.n) && !symbols.has(item.n)));
        if (items.length !== node.els.length) return { ...node, els: items.map(visit) };
      }
      if ((node.k === "Member" || node.k === "Index") && componentValue(node.obj)) {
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

// Core exposes materialized tool expressions, but only the evaluated values
// of state declarations. Re-evaluate affected defaults in declaration order
// with Core's evaluator. Never read live edits or invoke registered functions.
function normalizeDefaults(result: ParseResult, source: string) {
  const defaults = result.stateDeclarations;
  if (!Object.keys(defaults).length || (!result.meta.unresolved.length && !/@Each[\s\S]*@Each/.test(source))) return;
  const symbols = new Map(split(tokenize(source)).map(({ id, tokens }) => [id, parseExpression(tokens)]));
  const declared = new Map<string, unknown>();
  const changed = new Set<string>();
  const expressions = new Map<string, ASTNode>();
  for (const [id, node] of symbols) {
    const expression = normalizeExpressions(node, symbols);
    expressions.set(id, expression);
    if (expression !== node) changed.add(id);
  }
  if (!changed.size) return;
  for (const [id, expression] of expressions) {
    if (!Object.hasOwn(defaults, id)) continue;
    let affected = changed.has(id);
    const refs = new Set<string>();
    const inspect = (node: ASTNode) => {
      if (node.k === "Ref") refs.add(node.n);
      if (node.k === "StateRef" && changed.has(node.n)) affected = true;
    };
    walkAST(expression, inspect);
    for (const ref of refs) {
      if (changed.has(ref)) affected = true;
      const target = expressions.get(ref);
      if (target) walkAST(target, inspect);
    }
    if (affected) {
      const values = new Map<string, unknown>();
      const context = {
        getState: (key: string) => declared.get(key) ?? null,
        resolveRef(key: string): unknown {
          const target = expressions.get(key);
          if (!target || values.has(key)) return values.get(key) ?? null;
          values.set(key, null);
          if (target.k !== "Comp" || !["Query", "Mutation"].includes(target.name)) {
            values.set(key, evaluate(target, context));
          }
          return values.get(key);
        },
      };
      defaults[id] = evaluate(expression, context);
      changed.add(id);
    }
    declared.set(id, defaults[id]);
  }
}

// A fresh result belongs to this parse. Adapt its commit inputs once, without
// modifying any shared AST nodes cached by the streaming parser.
const prepared = new WeakSet<ParseResult>();
export function prepareExpressions(result: ParseResult, source: string) {
  if (!prepared.has(result)) {
    prepared.add(result);
    result.queryStatements = normalizeExpressions(result.queryStatements);
    result.mutationStatements = normalizeExpressions(result.mutationStatements);
    normalizeDefaults(result, source);
  }
  return result;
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
