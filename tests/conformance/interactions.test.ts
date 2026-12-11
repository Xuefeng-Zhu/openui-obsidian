import { isDeepStrictEqual } from "node:util";
import type { ActionEvent } from "@openuidev/lang-core";
import { describe, expect, it } from "vitest";
import { enter, flush, mountRenderer } from "../render-helper";
import { cases, fixtureJSON, hasFixture, library, readFixture } from "./fixtures";

type Dictionary = Record<string, unknown>;
type ToolCall = { tool: string; args: Dictionary };
type Step = { click: string } | { type: [string, string] } | { tool: string; result: unknown };
interface InteractionFixture {
  interactions: Step[];
  expected: { events: Dictionary[]; state?: Dictionary; toolCalls?: ToolCall[] };
}

const interactionCases = cases.filter((id) => hasFixture(id, "interactions.json"));

describe("OpenUI 1.0 L2 native interactions", () => {
  it.each(interactionCases)("%s", async (id) => {
    const { interactions, expected } = fixtureJSON<InteractionFixture>(id, "interactions.json");
    const events: ActionEvent[] = [];
    const calls: ToolCall[] = [];
    const tools: Record<string, (args: Dictionary) => Promise<unknown>> = Object.create(null);
    const setTool = ({ tool, result }: Extract<Step, { tool: string }>) => {
      tools[tool] = async (args) => {
        calls.push({ tool, args: structuredClone(args) });
        return structuredClone(result);
      };
    };
    let firstInteraction = 0;
    for (const step of interactions) {
      if (!("tool" in step)) break;
      setTool(step);
      firstInteraction++;
    }

    const { el, renderer, dispose } = mountRenderer({
      library,
      toolProvider: () => tools,
      callbacks: () => ({ onAction: (event) => { events.push(event); } }),
    });
    try {
      renderer.replace(readFixture(id, "input.oui"));
      await flush();
      for (const step of interactions.slice(firstInteraction)) {
        if ("tool" in step) {
          setTool(step);
        } else if ("type" in step) {
          const [statement, value] = step.type;
          const input = el.querySelector<HTMLInputElement>(`[data-statement="${statement}"] input`);
          expect(input, `Input ${statement}`).not.toBeNull();
          enter(input!, value);
        } else {
          const button = el.querySelector<HTMLButtonElement>(`[data-statement="${step.click}"] button`);
          expect(button, `Button ${step.click}`).not.toBeNull();
          expect(button!.disabled, `Button ${step.click} is enabled`).toBe(false);
          button!.click();
        }
        await flush();
      }

      expect(events).toHaveLength(expected.events.length);
      expected.events.forEach((event, index) => {
        // Fixture event objects list only the keys to compare. Missing and null are equivalent.
        const actual = Object.fromEntries(Object.entries(events[index]));
        for (const [key, value] of Object.entries(event)) expect(actual[key] ?? null, `event ${index} ${key}`).toEqual(value);
      });
      for (const [key, value] of Object.entries(expected.state ?? {})) expect(renderer.state[key], key).toEqual(value);
      if (expected.toolCalls) {
        const distinctCalls = calls.filter((call, index) => index === 0 || !isDeepStrictEqual(call, calls[index - 1]));
        expect(distinctCalls).toEqual(expected.toolCalls);
      }
    } finally {
      dispose();
    }
  });
});
