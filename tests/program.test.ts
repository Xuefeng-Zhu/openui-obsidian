// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createProgramParser, ProgramSession, type ProgramFrame } from "../src/core/program";

describe("program sessions", () => {
  it("matches batch parsing and adopts a completed state default", () => {
    const parser = createProgramParser();
    const stream = parser.stream();
    const chunks = ['root = Stack([text])\ntext = TextContent($title)\n$title = "one', ' two"'];
    for (const chunk of chunks) stream.push(chunk);
    expect(stream.end()).toEqual(parser.parse(chunks.join("")));

    let frame: ProgramFrame | undefined;
    const session = new ProgramSession({ draw: (next) => { frame = next; } });
    session.push(chunks[0]);
    expect(session.state.$title).toBe("one");
    session.push(chunks[1]);
    session.end();
    expect(frame?.tree.root?.props.children).toMatchObject([{ props: { text: "one two" } }]);
    session.dispose();
  });

  it("runs queries at stream end and dispatches host actions", async () => {
    const tool = vi.fn(async () => ({ title: "Ready" }));
    const onAction = vi.fn();
    let frame: ProgramFrame | undefined;
    const session = new ProgramSession({
      draw: (next) => { frame = next; },
      toolProvider: () => ({ load: tool }),
      callbacks: () => ({ onAction }),
    });
    session.push('root = Stack([TextContent(data.title)])\ndata = Query("load", {}, {title: "Waiting"})');
    expect(tool).not.toHaveBeenCalled();
    session.end();
    await vi.waitFor(() => expect(frame?.tree.root?.props.children).toMatchObject([{ props: { text: "Ready" } }]));
    await frame?.view.triggerAction("Continue");
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ humanFriendlyMessage: "Continue" }));
    session.dispose();
  });
});
