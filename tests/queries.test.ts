import { describe, expect, it, vi } from "vitest";
import { flush, mountRenderer } from "./render-helper";

describe("Tool failures and retry", () => {
  it("pauses settled polling while streaming and resumes with cached data", async () => {
    vi.useFakeTimers();
    const lookup = vi.fn().mockResolvedValue("Cached");
    const { el, renderer, dispose } = mountRenderer({ toolProvider: () => ({ lookup }) });
    try {
      const source = 'root = Stack([TextContent(data)])\ndata = Query("lookup", {}, "Waiting", 0.05)';
      renderer.replace(source);
      await vi.advanceTimersByTimeAsync(50);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(el.querySelector(".openui-content")?.textContent).toBe("Cached");
      renderer.push("\n");
      await vi.advanceTimersByTimeAsync(150);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(el.querySelector(".openui-content")?.textContent).toBe("Cached");
      renderer.end();
      expect(lookup).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(50);
      expect(lookup).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
      vi.useRealTimers();
    }
  });

  it("waits for stream end, shows defaults through failure, and retries only the failed query", async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({ name: "Online" });
    const independent = vi.fn().mockResolvedValue({ name: "Independent" });
    const follow = vi.fn().mockResolvedValue({ name: "Followed" });
    const { el, renderer, dispose } = mountRenderer({ toolProvider: () => ({ fetch, independent, follow }) });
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
