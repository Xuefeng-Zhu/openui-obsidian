import { describe, expect, it, vi } from "vitest";
import { enter, flush, mountRenderer } from "./render-helper";

const rules = [
  ["required", true, "", "ready"],
  ["email", true, "invalid", "a@b.co"],
  ["url", true, "example.com", "https://example.com/"],
  ["numeric", true, "abc", "12abc"],
  ["minLength", 3, "ab", "abc"],
  ["maxLength", 3, "abcd", "abc"],
  ["min", 5, "4", "5"],
  ["max", 5, "6", "5"],
  ["pattern", "^[A-Z]{2}\\d{3}$", "ab123", "AB123"],
] as const;

describe("Native form validation", () => {
  it.each(rules)("blocks submission for %s and accepts the corrected value", async (name, value, invalid, valid) => {
    const onAction = vi.fn();
    const { el, renderer, dispose } = mountRenderer({ callbacks: () => ({ onAction }) });
    try {
      renderer.replace(`root = Stack([Form("contact", Buttons([Button("Send", @ToAssistant("Send"))]), [field])])
field = FormControl("Value", Input("entry", null, "text", {${name}: ${JSON.stringify(value)}}), "Hint")`);
      const input = el.querySelector("input")!;
      const button = el.querySelector("button")!;
      const error = el.querySelector<HTMLElement>(".openui-field-error")!;
      const hint = el.querySelector<HTMLElement>(".openui-control + .openui-hint")!;
      expect(el.querySelector<HTMLLabelElement>("label")?.htmlFor).toBe(input.id);
      expect(input.getAttribute("aria-describedby")).toBe(hint.id);

      enter(input, invalid);
      button.click();
      expect(onAction).not.toHaveBeenCalled();
      expect(error.hidden).toBe(false);
      expect(error.textContent).toBeTruthy();
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual([hint.id, error.id]);
      expect(document.activeElement).toBe(input);

      enter(input, valid);
      expect(error.hidden).toBe(true);
      expect(input.hasAttribute("aria-invalid")).toBe(false);
      expect(input.getAttribute("aria-describedby")).toBe(hint.id);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await flush();
      expect(onAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        formName: "contact",
        formState: { contact: { entry: { value: valid, componentType: "input" } } },
      }));
    } finally {
      dispose();
    }
  });

  it("marks each invalid field in the submitted form and focuses the first one", () => {
    const onAction = vi.fn();
    const { el, renderer, dispose } = mountRenderer({ callbacks: () => ({ onAction }) });
    try {
      renderer.replace(`root = Stack([first, second])
first = Form("first", Buttons([Button("Save")]), [FormControl("Name", Input("name", null, null, {required: true})), FormControl("Note", TextArea("note", null, 2, {required: true}))])
second = Form("second", Buttons([Button("Send")]), [FormControl("Name", Input("name", null, null, {required: true}))])`);
      const first = el.querySelector('form[aria-label="first"]')!;
      const second = el.querySelector('form[aria-label="second"]')!;
      first.querySelector("button")!.click();
      const invalid = [...first.querySelectorAll('[aria-invalid="true"]')];
      expect(invalid).toEqual([first.querySelector("input"), first.querySelector("textarea")]);
      for (const control of invalid) {
        const description = control.getAttribute("aria-describedby");
        expect(description).toBeTruthy();
        const message = document.getElementById(description ?? "");
        expect(message?.classList.contains("openui-field-error")).toBe(true);
        expect(message?.hidden).toBe(false);
        expect(message?.textContent).toBe("This field is required");
        expect(control.closest(".openui-field")?.nextElementSibling).toBe(message);
      }
      expect(second.querySelectorAll('[aria-invalid="true"]')).toHaveLength(0);
      expect(document.activeElement).toBe(first.querySelector("input"));
      expect(onAction).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });
});
