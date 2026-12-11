import { afterEach, describe, expect, it, vi } from "vitest";
import { enter, flush, mountRenderer } from "./render-helper";

let mounted: ReturnType<typeof mountRenderer> | undefined;
afterEach(() => { mounted?.dispose(); mounted = undefined; });

describe("Native streaming reconciliation", () => {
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

  it("shows query failure and retries in place", async () => {
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({ name: "Online" });
    const { el, renderer } = mounted = mountRenderer({ toolProvider: () => ({ fetch }) });
    renderer.replace('root = Stack([label])\nlabel = TextContent(data.name)\ndata = Query("fetch", {}, {name: "Waiting"})');
    const label = el.querySelector('[data-statement="label"]');
    await vi.waitFor(() => expect(el.querySelector('[role="alert"]')?.textContent).toContain("Offline"));
    el.querySelector<HTMLButtonElement>('button[aria-label="Retry query data"]')!.click();
    await vi.waitFor(() => expect(label?.textContent).toBe("Online"));
    expect(el.querySelector('[data-statement="label"]')).toBe(label);
    expect(el.querySelector<HTMLElement>('[role="alert"]')?.hidden).toBe(true);
  });
});
