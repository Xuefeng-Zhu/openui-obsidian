import { afterEach, describe, expect, it, vi } from "vitest";
import type { Builder } from "../src/render/dom";
import { streamInBatches } from "../src/stream";
import { enter, flush, mountRenderer } from "./render-helper";

const updates = vi.hoisted(() => ({ button: vi.fn(), input: vi.fn(), markdown: vi.fn() }));

function countUpdates(builder: Builder, count: () => void): Builder {
  return (node) => {
    const update = builder(node);
    return (props, scope) => {
      count();
      update(props, scope);
    };
  };
}

vi.mock("../src/render/actions", async (original) => {
  const module = await original<typeof import("../src/render/actions")>();
  return { ...module, button: countUpdates(module.button, updates.button) };
});

vi.mock("../src/render/forms", async (original) => {
  const module = await original<typeof import("../src/render/forms")>();
  return { ...module, input: countUpdates(module.input, updates.input) };
});

vi.mock("../src/render/content", async (original) => {
  const module = await original<typeof import("../src/render/content")>();
  return { ...module, markdown: countUpdates(module.markdown, updates.markdown) };
});

let mounted: ReturnType<typeof mountRenderer> | undefined;
afterEach(() => { mounted?.dispose(); mounted = undefined; });

describe("Native streaming reconciliation", () => {
  function streamBlock(block: string, checkWidgets: (el: HTMLElement) => void) {
    const { el, renderer } = mounted = mountRenderer();
    const check = () => {
      expect(el.querySelector(".openui-stack")?.textContent).toMatch(/OK$/);
      expect(el.querySelector("details.openui-diagnostics:not([hidden])")).toBeNull();
      checkWidgets(el);
    };
    renderer.push(`root = Stack([block, TextContent("OK")])\nblock = ${block}`);
    check();
    renderer.end();
    check();
    return { el, renderer };
  }

  it("skips null tags through completion", () => {
    streamBlock('TagBlock(["A", null, "B"])', (el) => {
      expect([...el.querySelectorAll(".openui-tag")].map((tag) => tag.textContent)).toEqual(["A", "B"]);
    });
  });

  it("skips null images in thumbnails and preview navigation", () => {
    const gallery = 'ImageGallery([{src:"https://example.org/a.jpg",alt:"A"}, null, {src:"https://example.org/b.jpg",alt:"B"}])';
    const { el } = streamBlock(gallery, (host) => {
      const buttons = host.querySelectorAll(".openui-gallery-thumbnail");
      expect([...buttons].map((button) => button.querySelector("img")?.alt)).toEqual(["A", "B"]);
    });
    el.querySelector<HTMLButtonElement>(".openui-gallery-thumbnail")!.click();
    el.querySelector<HTMLButtonElement>('[aria-label="Next image"]')!.click();
    expect(el.querySelector("dialog img")?.getAttribute("alt")).toBe("B");
    el.querySelector<HTMLButtonElement>('[aria-label="Previous image"]')!.click();
    expect(el.querySelector("dialog img")?.getAttribute("alt")).toBe("A");
  });

  it("keeps zero and skips a list containing only null slider values", () => {
    streamBlock('Stack([Slider("zero", "discrete", -5, 5, 1, [null, 0]), Slider("empty", "discrete", 0, 10, 1, [null])])', (el) => {
      expect([...el.querySelectorAll("output")].map((output) => output.textContent)).toEqual(["0"]);
    });
  });

  it("skips null slider values and saves edits in displayed order", () => {
    const ranges = (host: HTMLElement) => [...host.querySelectorAll<HTMLInputElement>('input[type="range"]')];
    const values = (host: HTMLElement) => ranges(host).map((input) => input.valueAsNumber);
    const { el, renderer } = streamBlock('Slider("score", "discrete", 0, 10, 1, [1, null, 3], "Scores")', (host) => {
      expect(values(host)).toEqual([1, 3]);
    });
    enter(ranges(el)[1], "4");
    expect(values(el)).toEqual([1, 4]);
    expect(renderer.state.score).toMatchObject({ value: [1, 4] });
  });

  it("omits unresolved references and inserts resolved children without moving existing DOM", () => {
    const { el, renderer } = mounted = mountRenderer();
    renderer.push('root = Stack([first, late, kept])\nfirst = TextContent("First")\nkept = TextContent("Kept")\n');
    const stack = el.querySelector(".openui-stack")!;
    const first = stack.firstElementChild;
    const kept = stack.lastElementChild;
    expect(stack.children).toHaveLength(2);
    expect(stack.textContent).toBe("FirstKept");

    const observer = new MutationObserver(() => {});
    observer.observe(stack, { childList: true });
    renderer.push('late = TextContent("Now');
    expect(stack.children).toHaveLength(3);
    expect(stack.firstElementChild).toBe(first);
    expect(stack.lastElementChild).toBe(kept);
    const [record] = observer.takeRecords();
    expect(record.addedNodes).toHaveLength(1);
    expect(record.removedNodes).toHaveLength(0);
    renderer.push(' ready")');
    renderer.end();
    expect(stack.textContent).toBe("FirstNow readyKept");
    expect(observer.takeRecords()).toHaveLength(0);
    observer.disconnect();
  });

  it("preserves inline and repeated nodes when omitted references resolve", () => {
    const { el, renderer } = mounted = mountRenderer();
    renderer.push('root = Stack([late, Text("text", "Inline"), kept, late, kept, missing])\n');
    renderer.push('kept = Text("text", "Kept")\n');
    const stack = el.querySelector(".openui-stack")!;
    const [inline, first, second] = stack.children;
    expect(Array.from(stack.children, (node) => node.textContent)).toEqual(["Inline", "Kept", "Kept"]);
    expect(first).not.toBe(second);

    const observer = new MutationObserver(() => {});
    observer.observe(stack, { childList: true });
    renderer.push('late = Text("text", "Now ready")\n');
    expect(Array.from(stack.children, (node) => node.textContent)).toEqual(["Now ready", "Inline", "Kept", "Now ready", "Kept"]);
    expect(stack.children[1]).toBe(inline);
    expect(stack.children[2]).toBe(first);
    expect(stack.children[4]).toBe(second);
    const changes = observer.takeRecords();
    expect(changes.flatMap((record) => Array.from(record.addedNodes))).toEqual([stack.children[0], stack.children[3]]);
    expect(changes.flatMap((record) => Array.from(record.removedNodes))).toEqual([]);
    renderer.end();
    expect(observer.takeRecords()).toEqual([]);
    expect(stack.children).toHaveLength(5);
    observer.disconnect();
  });

  it("produces the batch DOM after the last chunk, including a late code fence", () => {
    const streamed = mounted = mountRenderer();
    const chunks = [
      "Generating the report\n", "```openui\nroot = Stack([first, last])\n",
      'last = TextContent("Second")\nfirst = TextContent("Fir', 'st")\n```',
    ];
    for (const chunk of chunks) streamed.renderer.push(chunk);
    const status = streamed.el.querySelector('[role="status"]')!;
    const content = streamed.el.querySelector(".openui-content")!;
    const root = content.firstElementChild;
    const last = content.querySelector('[data-statement="last"]');
    expect(status.textContent).toBe("Rendering OpenUI…");
    expect(content.getAttribute("aria-busy")).toBe("true");
    streamed.renderer.end();
    expect(content.firstElementChild).toBe(root);
    expect(content.querySelector('[data-statement="last"]')).toBe(last);
    expect(content.textContent).toBe("FirstSecond");
    expect(status.textContent).toBe("");
    expect(content.hasAttribute("aria-busy")).toBe(false);

    const batch = mountRenderer();
    try {
      batch.renderer.replace(chunks.join(""));
      expect(content.isEqualNode(batch.el.querySelector(".openui-content"))).toBe(true);
      expect(streamed.renderer.state).toEqual(batch.renderer.state);
    } finally {
      batch.dispose();
    }
  });

  it("retains field edits, focus, and selection during streaming and statement reordering", async () => {
    const { el, renderer } = mounted = mountRenderer();
    renderer.push('root = Stack([label, field])\n$field = "one"\nlabel = TextContent($field)\nfield = Input("field", null, "text", null, $field)\n');
    const input = el.querySelector("input")!;
    expect(input.value).toBe("one");
    input.focus();
    enter(input, "typed");
    input.setSelectionRange(1, 3);
    renderer.push('detail = TextContent("Every chunk")');
    renderer.end();
    renderer.replace('root = Stack([field, label])\n$field = "new default"\nlabel = TextContent($field)\nfield = Input("field", null, "text", null, $field)');
    await flush();
    expect(el.querySelector("input")).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd, input.value]).toEqual([1, 3, "typed"]);
    expect(el.querySelector('[data-statement="label"]')?.textContent).toBe("typed");
  });

  it("coalesces 360 token deltas into 12 commits and inserts each streamed node once", async () => {
    const { el, renderer } = mounted = mountRenderer();
    for (const count of Object.values(updates)) count.mockClear();
    const names = Array.from({ length: 180 }, (_, index) => "item" + index);
    renderer.push("root = Stack([button, input, " + names.join(", ") + "])\n" +
      'button = Button("Continue", @ToAssistant("Continue"))\ninput = Input("draft", "Type here")\n');
    const stack = el.querySelector(".openui-stack")!;
    const controls = [...stack.children];
    const observer = new MutationObserver(() => {});
    observer.observe(stack, { childList: true, attributes: true, subtree: true });
    const controller = new AbortController();
    let commits = 0;
    const records: MutationRecord[] = [];
    vi.useFakeTimers();
    try {
      await streamInBatches((async function* () {
        for (const [index, name] of names.entries()) {
          yield name + ' = TextContent("';
          yield name + '")\n';
          if ((index + 1) % 15 === 0) await vi.advanceTimersByTimeAsync(20);
        }
      })(), controller, 20, (chunk) => {
        commits++;
        renderer.push(chunk);
        records.push(...observer.takeRecords());
      });
      records.push(...observer.takeRecords());
      expect(commits).toBe(12);
      expect(el.querySelector(".openui-stack")).toBe(stack);
      expect(stack.children).toHaveLength(names.length + controls.length);
      expect([...stack.children].slice(0, controls.length)).toEqual(controls);
      expect(records.flatMap(({ addedNodes }) => [...addedNodes])).toEqual([...stack.children].slice(controls.length));
      expect(records.flatMap(({ removedNodes }) => [...removedNodes])).toEqual([]);
      expect(records.filter(({ type }) => type === "attributes")).toHaveLength(0);
      expect(updates.button).toHaveBeenCalledTimes(1);
      expect(updates.input).toHaveBeenCalledTimes(1);
      expect(updates.markdown).toHaveBeenCalledTimes(names.length);
      renderer.end();
      expect(stack.querySelector("button")?.disabled).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      observer.disconnect();
      vi.useRealTimers();
    }
  });
});

it("restores persisted values once and keeps edits as new declarations stream in", async () => {
  const initial = { $draft: "saved", note: { value: "saved", componentType: "input" } };
  const { renderer, el } = mounted = mountRenderer({ initialState: () => initial });
  renderer.replace('root = Stack([Input("draft", null, null, null, $draft), Input("note")])\n$draft = "default"');
  const [draft, note] = el.querySelectorAll("input");
  enter(draft, "typed");
  enter(note, "local");
  await flush();
  renderer.push('\n$extra = "later"');
  renderer.end();
  expect(renderer.state).toMatchObject({ $draft: "typed", note: { value: "local" }, $extra: "later" });
  expect(draft.value).toBe("typed");
  expect(note.value).toBe("local");
});

it("preserves records with a value key through Set and Reset", async () => {
  const { renderer, el } = mounted = mountRenderer();
  renderer.replace(`$record = {value:"listed",label:"Ada"}
root = Stack([out, Button("Set", @Set($record, {value:"other",label:"Jo"})), Button("Reset", @Reset($record))])
out = TextContent($record.value + "/" + $record.label)`);
  const out = el.querySelector('[data-statement="out"]')!;
  const [set, reset] = el.querySelectorAll("button");
  expect(out.textContent).toBe("listed/Ada");
  set.click();
  await flush();
  expect(out.textContent).toBe("other/Jo");
  reset.click();
  await flush();
  expect(out.textContent).toBe("listed/Ada");
});

it("reports diagnostics again after reset and clears them when streaming resumes", () => {
  const onError = vi.fn();
  const { renderer } = mounted = mountRenderer({ callbacks: () => ({ onError }) });
  renderer.replace("root = MissingWidget()");
  expect(onError.mock.calls[0][0]).toContainEqual(expect.objectContaining({ code: "unknown-component" }));
  onError.mockClear();
  renderer.reset();
  expect(onError).toHaveBeenCalledOnce();
  renderer.replace('root = TextContent("ok")', true);
  expect(onError).toHaveBeenLastCalledWith([]);
  renderer.end();
  expect(onError).toHaveBeenCalledTimes(2);
});

it("keeps the prior root mounted while a replacement name grows", () => {
  const { renderer, el } = mounted = mountRenderer();
  renderer.push('root = TextContent("old")\n');
  const root = el.querySelector('[data-component="TextContent"]')!;
  for (const char of 'root = TextContent("new"') {
    renderer.push(char);
    expect(root.isConnected).toBe(true);
    expect(root.textContent).toBe("old");
  }
  renderer.push(")");
  renderer.end();
  expect(root.textContent).toBe("new");
});

it.each(["", "]]>openui:content\n"])("settles a redefined statement at every split with header %j", (header) => {
  const source = header + 'root = Stack([a, b])\na = TextContent("old a")\nb = TextContent("old b")\na = TextContent("new a"';
  for (let cut = 1; cut < source.length; cut++) {
    mounted?.dispose();
    const { renderer, el } = mounted = mountRenderer();
    renderer.push(source.slice(0, cut));
    renderer.push(source.slice(cut));
    renderer.end();
    expect(el.textContent, `split at ${cut}`).toBe("new aold b");
  }
});
