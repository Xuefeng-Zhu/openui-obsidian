import {
  createLibrary, defineComponent, defineFunction, generatePrompt, markReactive,
  type LibraryJSONSchema, type LibrarySpec, type PromptOptions,
} from "@openuidev/lang-core";
import { any, object } from "zod/v4";
import catalog from "./default-library/spec.json";

export type ProgramLibrarySpec = LibrarySpec & { schema: LibraryJSONSchema };
export const defaultLibrarySpec: ProgramLibrarySpec = catalog;
export const defaultPromptOptions = catalog.promptOptions;
export type DefaultComponent = keyof typeof catalog.components;

type FunctionImplementation = (args: Record<string, unknown>) => unknown;

export function libraryFromSpec(
  spec: ProgramLibrarySpec,
  implementations: Record<string, FunctionImplementation> = {},
) {
  const library = createLibrary({
    root: spec.root,
    componentGroups: spec.componentGroups,
    components: Object.entries(spec.components).map(([name, { signature, description }]) => {
      const bindings = new Set(Array.from(signature.matchAll(/(\w+)\??: \$binding</g), (match) => match[1]));
      const props = Object.keys(spec.schema.$defs?.[name]?.properties ?? {});
      const shape = Object.fromEntries(props.map((key) => {
        const schema = any();
        if (bindings.has(key)) markReactive(schema);
        return [key, schema];
      }));
      return defineComponent({ name, description: description ?? "", props: object(shape), component: null });
    }),
    functions: Object.entries(spec.schema.functions ?? {}).flatMap(([name, { params, description }]) => {
      const fn = implementations[name];
      if (!fn) return [];
      const shape = Object.fromEntries(Object.keys(params.properties ?? {}).map((key) => [key, any()]));
      return [defineFunction({ name, description: description ?? "", params: object(shape), returns: any(), fn })];
    }),
  });
  return {
    ...library,
    toJSONSchema: () => spec.schema,
    toSpec: () => spec,
    prompt: (options?: PromptOptions) => generatePrompt({ ...spec, ...options }),
  };
}

export const defaultLibrary = libraryFromSpec(defaultLibrarySpec);
