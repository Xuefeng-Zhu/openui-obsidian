// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createProgramParser, ProgramSession, type ProgramFrame } from "../src/core/program";
import { programBody } from "../src/core/source";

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

describe("statement boundaries", () => {
  it.each([
    ['root = TextContent("old")\n', 'root = TextContent("new', "old", "new"],
    ['root = TextContent($label)\n$label = "one"\n', '$label = "two', "one", "two"],
  ])("protects earlier definitions until completion for %s", (first, last, before, after) => {
    const parser = createProgramParser();
    const source = first + last;
    const expected = parser.parse(source);
    for (let cut = 1; cut < source.length; cut++) {
      const stream = parser.stream();
      stream.push(source.slice(0, cut));
      stream.push(source.slice(cut));
      expect(stream.end()).toEqual(expected);
    }
    let value: unknown;
    const session = new ProgramSession({ draw: ({ tree }) => { value = tree.root?.props.text; } });
    try {
      session.push(first);
      expect(value).toBe(before);
      session.push(last);
      expect(value).toBe(before);
      session.end();
      expect(value).toBe(after);
      expect(session.parseResult).toEqual(expected);
      const closed = source + (last.startsWith("root") ? '")' : '"');
      session.replace(closed);
      expect(session.parseResult).toEqual(parser.parse(closed));
    } finally { session.dispose(); }
  });

  it("keeps the false operand after a top-level colon across every cut", () => {
    const parser = createProgramParser();
    const source = 'root = false ? TextContent("yes") :\n  TextContent("no")';
    const expected = parser.parse(source.replace("\n", " "));
    expect(parser.parse(source)).toEqual(expected);
    for (let cut = 1; cut < source.length; cut++) {
      const stream = parser.stream();
      stream.push(source.slice(0, cut));
      expect(stream.push(source.slice(cut))).toEqual(expected);
      expect(stream.end()).toEqual(expected);
    }
    const draw = vi.fn();
    const session = new ProgramSession({ draw });
    try {
      session.replace(source);
      expect(draw.mock.lastCall?.[0].tree.root.props.text).toBe("no");
    } finally { session.dispose(); }
  });
});

it.each([
  ['```openui\nroot = TextContent("new")\n```\nroot = TextContent("old")\n', "new"],
  ['$x="old"\nroot = TextContent($y)\n$y=$x+"!"\n$x="new', "new!"],
])("settles mounted splits with batch defaults and metadata for %s", (source, expected) => {
  const batch = createProgramParser().parse(source);
  for (let cut = 1; cut < source.length; cut++) {
    let text: unknown;
    const session = new ProgramSession({ draw: ({ tree }) => { text = tree.root?.props.text; } });
    try {
      session.push(source.slice(0, cut));
      session.push(source.slice(cut));
      session.end();
      expect(text).toBe(expected);
      expect(session.state).toEqual(batch.stateDeclarations);
      expect(session.parseResult).toEqual(batch);
    } finally { session.dispose(); }
  }
});

it.each(["````openui\nroot = TextContent(\"a\")\n```\n", "```openui\nroot = TextContent(\"a\")\n~~~\n"])("closes a block at any bare fence line in %j", (source) => {
  expect(programBody(source, true)).toBe('root = TextContent("a")');
});
