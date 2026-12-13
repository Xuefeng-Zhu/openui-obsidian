import { describe, expect, it, vi } from "vitest";
import type { DispatchTool } from "../src/core/tool-adapter";
import { flush, mountRenderer } from "./render-helper";

describe("Tool failures and retry", () => {
  it.each(["mutation", "query"])("cancels the later %s in a plan when streaming restarts", async (kind) => {
    let release!: (value: string) => void;
    const first = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const second = vi.fn().mockResolvedValue("second");
    const { renderer, el, dispose } = mountRenderer({ toolProvider: () => ({ first, second }) });
    try {
      renderer.replace('root = Stack([Button("Run", Action([@Run(first), @Run(second)]))])' +
        '\nfirst = Mutation("first", {})\nsecond = ' + (kind === "mutation" ? 'Mutation("second", {})' : 'Query("second", {}, "")'));
      if (kind === "query") await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
      second.mockClear();
      el.querySelector("button")!.click();
      expect(first).toHaveBeenCalledOnce();
      renderer.push("\n");
      release("first");
      await flush();
      expect(second).not.toHaveBeenCalled();
      renderer.end();
      await flush();
      expect(second).not.toHaveBeenCalled();

      el.querySelector("button")!.click();
      release("first again");
      await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
    } finally {
      dispose();
    }
  });

  it("delays a dependent query until an in-flight read finishes and the stream settles", async () => {
    let release!: (value: { id: string }) => void;
    const lookup = vi.fn(() => new Promise<{ id: string }>((resolve) => { release = resolve; }));
    const detail = vi.fn().mockResolvedValue("Done");
    const { renderer, el, dispose } = mountRenderer({ toolProvider: () => ({ lookup, detail }) });
    try {
      renderer.replace('root = Stack([TextContent(result)])\n' +
        'first = Query("lookup", {}, null)\nresult = Query("detail", {id: first.id}, "Waiting")');
      expect(lookup).toHaveBeenCalledOnce();
      renderer.push("\n");
      release({ id: "123" });
      await flush();
      expect(detail).not.toHaveBeenCalled();
      renderer.end();
      await vi.waitFor(() => expect(el.textContent).toContain("Done"));
      expect(detail).toHaveBeenCalledExactlyOnceWith({ id: "123" });
    } finally {
      dispose();
    }
  });

  it.each(["provider", "registry"])("pauses settled %s polling while streaming and resumes with cached data", async (kind) => {
    vi.useFakeTimers();
    const lookup = vi.fn().mockResolvedValue("Cached");
    const dispatchTool = vi.fn<DispatchTool>(() => lookup());
    const { el, renderer, dispose } = mountRenderer(kind === "registry"
      ? { dispatchTool } : { toolProvider: () => ({ lookup }) });
    try {
      const source = 'root = Stack([TextContent(data), TextContent(duplicate)])\n' +
        'data = Query("look" + "up", {}, "Waiting", 0.05)\nduplicate = Query("lookup", {}, "Waiting")';
      renderer.replace(source);
      await vi.advanceTimersByTimeAsync(50);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(el.querySelector(".openui-content")?.textContent).toBe("CachedCached");
      renderer.push("\n");
      await vi.advanceTimersByTimeAsync(150);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(el.querySelector(".openui-content")?.textContent).toBe("CachedCached");
      renderer.end();
      expect(lookup).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(50);
      expect(lookup).toHaveBeenCalledTimes(3);
      if (kind === "registry") expect(dispatchTool.mock.calls).toEqual(Array.from({ length: 3 }, () => ["query", "lookup", {}]));
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it("waits for stream end, shows defaults through failure, and retries only the failed query", async () => {
    const offline = new Error("Offline");
    const fetch = vi.fn().mockRejectedValueOnce(offline).mockResolvedValueOnce({ name: "Online" });
    const independent = vi.fn().mockResolvedValue({ name: "Independent" });
    const follow = vi.fn().mockResolvedValue({ name: "Followed" });
    const { el, renderer, dispose } = mountRenderer({ toolProvider: () => ({ fetch, independent, follow }) });
    const report = vi.spyOn(console, "error").mockImplementationOnce(() => {});
    try {
      renderer.push(`root = Stack([label, TextContent(other.name), TextContent(dependent.name)])
label = TextContent(data.name)
data = Query("fetch", {id: 7}, {name: "Waiting"})
other = Query("independent", {}, {name: "Other"})
dependent = Query("follow", {name: data.name}, {name: "Dependent"})`);
      const label = el.querySelector('[data-statement="label"]');
      const alert = el.querySelector<HTMLElement>('[role="alert"]')!;
      await flush();
      expect(fetch).not.toHaveBeenCalled();
      expect(independent).not.toHaveBeenCalled();
      expect(follow).not.toHaveBeenCalled();
      renderer.end();
      await vi.waitFor(() => expect(alert.textContent).toContain("Offline"));
      expect(report).toHaveBeenCalledExactlyOnceWith('Query "fetch" failed:', offline);
      expect(alert.hidden).toBe(false);
      expect(label?.textContent).toBe("Waiting");
      expect(follow).not.toHaveBeenCalled();
      expect(independent).toHaveBeenCalledTimes(1);

      el.querySelector<HTMLButtonElement>('button[aria-label="Retry query data"]')!.click();
      await vi.waitFor(() => expect(el.querySelector(".openui-content")?.textContent).toBe("OnlineIndependentFollowed"));
      expect(el.querySelector('[data-statement="label"]')).toBe(label);
      expect(alert.hidden).toBe(true);
      expect(fetch.mock.calls).toEqual([[{ id: 7 }], [{ id: 7 }]]);
      expect(independent).toHaveBeenCalledTimes(1);
      expect(follow).toHaveBeenCalledExactlyOnceWith({ name: "Online" });
    } finally {
      report.mockRestore();
      dispose();
    }
  });

  it("retries a failed mutation through its own control and displays the result in place", async () => {
    let resolve!: (result: { id: number }) => void;
    const saving = new Promise<{ id: number }>((done) => { resolve = done; });
    const save = vi.fn().mockRejectedValueOnce(new Error("Write failed")).mockReturnValueOnce(saving);
    const onAction = vi.fn();
    const { el, renderer, dispose } = mountRenderer({ toolProvider: () => ({ save }), callbacks: () => ({ onAction }) });
    try {
      renderer.replace(`root = Stack([submit, result])
submit = Button("Save", Action([@Run(write), @ToAssistant("Saved")]))
result = TextContent(write.status + ": " + write.data.id)
write = Mutation("save", {title: "Draft"})`);
      const result = el.querySelector('[data-statement="result"]');
      const alert = el.querySelector<HTMLElement>('[role="alert"]')!;
      expect(save).not.toHaveBeenCalled();
      el.querySelector<HTMLButtonElement>('[data-statement="submit"] button')!.click();
      await vi.waitFor(() => expect(alert.textContent).toContain("Write failed"));
      expect(onAction).not.toHaveBeenCalled();

      const retry = el.querySelector<HTMLButtonElement>('button[aria-label="Retry mutation write"]')!;
      retry.click();
      await vi.waitFor(() => expect(el.textContent).toContain("Running write…"));
      expect(el.querySelector(".openui-content")?.getAttribute("aria-busy")).toBe("true");
      expect(retry.disabled).toBe(true);
      retry.click();
      resolve({ id: 9 });
      await vi.waitFor(() => expect(result?.textContent).toMatch(/success: 9/));
      expect(el.textContent).toContain("Completed: write");
      expect(el.querySelector(".openui-content")?.hasAttribute("aria-busy")).toBe(false);
      expect(el.querySelector('[data-statement="result"]')).toBe(result);
      expect(alert.hidden).toBe(true);
      expect(save.mock.calls).toEqual([[{ title: "Draft" }], [{ title: "Draft" }]]);
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("refetches a state-dependent query with the last good result visible", async () => {
    let resolve!: (value: string) => void;
    const latest = new Promise<string>((done) => { resolve = done; });
    const lookup = vi.fn().mockResolvedValueOnce("First result").mockReturnValueOnce(latest);
    const { el, renderer, dispose } = mountRenderer({ toolProvider: () => ({ lookup }) });
    try {
      renderer.replace(`root = Stack([result, next])
$id = 1
result = TextContent(data)
next = Button("Next", @Set($id, 2))
data = Query("lookup", {id: $id}, "Waiting")`);
      const result = el.querySelector('[data-statement="result"]');
      expect(result?.textContent).toBe("Waiting");
      expect(el.textContent).toContain("Loading data…");
      await vi.waitFor(() => expect(result?.textContent).toBe("First result"));
      el.querySelector<HTMLButtonElement>("button")!.click();
      await vi.waitFor(() => expect(el.textContent).toContain("Refreshing data…"));
      expect(result?.textContent).toBe("First result");
      resolve("Second result");
      await vi.waitFor(() => expect(result?.textContent).toBe("Second result"));
      expect(lookup.mock.calls).toEqual([[{ id: 1 }], [{ id: 2 }]]);
    } finally {
      dispose();
    }
  });
});

it.each(["removed", "changed"])("drops a deferred read when its declaration is %s", async (edit) => {
  let release!: (data: { x: number }) => void;
  const lookup = vi.fn(() => new Promise<{ x: number }>((resolve) => { release = resolve; }));
  const detail = vi.fn().mockResolvedValue("ready");
  const { renderer, dispose } = mountRenderer({ toolProvider: () => ({ lookup, detail }) });
  try {
    const source = 'root = TextContent(result)\nfirst = Query("lookup", {}, null)\nresult = Query("detail", {id: first.x}, "…")';
    renderer.replace(source);
    renderer.replace(edit === "removed" ? 'root = TextContent("done")' : source.replace("first.x", "first.x + 1"), true);
    release({ x: 123 });
    await flush();
    expect(detail).not.toHaveBeenCalled();
    renderer.end();
    await flush();
    expect(detail.mock.calls).toEqual(edit === "removed" ? [] : [[{ id: 124 }]]);
  } finally { dispose(); }
});

it("shows defaults through loading and retains the last success across overlapping reads", async () => {
  const replies: ((data: { text: string }) => void)[] = [];
  const read = vi.fn(() => new Promise<{ text: string }>((resolve) => replies.push(resolve)));
  const { renderer, el, dispose } = mountRenderer({ toolProvider: () => ({ read }) });
  try {
    const source = (id: number) => `root = TextContent(q.text)\nq = Query("read", {id:${id}}, {text:"default"})`;
    const text = () => el.querySelector(".openui-content")?.textContent;
    renderer.push(source(1));
    expect(text()).toBe("default");
    expect(read).not.toHaveBeenCalled();
    renderer.end();
    expect(text()).toBe("default");
    replies[0]({ text: "A" });
    await flush();
    expect(text()).toBe("A");
    renderer.replace(source(2));
    renderer.replace(source(3));
    expect(text()).toBe("A");
    replies[1]({ text: "B" });
    await flush();
    expect(text()).toBe("A");
    replies[2]({ text: "C" });
    await flush();
    expect(text()).toBe("C");
    expect(read).toHaveBeenCalledTimes(3);
  } finally { dispose(); }
});

it("evaluates missing entries and shadowed iterators consistently across defaults, reads and writes", async () => {
  const read = vi.fn().mockResolvedValue({});
  const save = vi.fn().mockResolvedValue({});
  const { renderer, el, dispose } = mountRenderer({ toolProvider: () => ({ read, save }) });
  const each = '@Each([1,2],"x",@Each([8,9],"x",x))';
  const args = `{n: @Count([a,b]), values: ${each}, withNull: @Count([a,b,null])}`;
  try {
    renderer.replace(`root = Stack([TextContent("n="+@Count([a,b])+"/"+$n),Button("Go",@Run(write))])
$n = @Count([a,b])
$values = ${each}
a = 1
fetch = Query("read", ${args})
write = Mutation("save", ${args})`);
    const expected = { n: 1, values: [[8,9],[8,9]], withNull: 2 };
    expect(renderer.state).toMatchObject({ $n: 1, $values: expected.values });
    expect(el.querySelector(".openui-content")?.textContent).toBe("n=1/1Go");
    el.querySelector("button")!.click();
    await flush();
    expect(read).toHaveBeenCalledExactlyOnceWith(expected);
    expect(save).toHaveBeenCalledExactlyOnceWith(expected);
  } finally { dispose(); }
});
