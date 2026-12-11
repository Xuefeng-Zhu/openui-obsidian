import { describe, expect, it, vi } from "vitest";
import { flush, mountRenderer } from "./render-helper";

describe("Tool failures and retry", () => {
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
    const save = vi.fn().mockRejectedValueOnce(new Error("Write failed")).mockResolvedValueOnce({ id: 9 });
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

      el.querySelector<HTMLButtonElement>('button[aria-label="Retry mutation write"]')!.click();
      await vi.waitFor(() => expect(result?.textContent).toMatch(/success: 9/));
      expect(el.querySelector('[data-statement="result"]')).toBe(result);
      expect(alert.hidden).toBe(true);
      expect(save.mock.calls).toEqual([[{ title: "Draft" }], [{ title: "Draft" }]]);
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
