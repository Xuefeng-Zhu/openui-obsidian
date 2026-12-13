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

it("submits only the current form's fields before and after bound and unbound edits", async () => {
  const onAction = vi.fn();
  const { renderer, el, dispose } = mountRenderer({ callbacks: () => ({ onAction }) });
  try {
    renderer.replace(`$page = "private"
$title = "initial"
root = Stack([a, b])
a = Form("a", Buttons([Button("Send")]), [FormControl("Title", Input("title", null, null, null, $title)), FormControl("Note", Input("note"))])
b = Form("b", Buttons([Button("Other")]), [FormControl("Secret", Input("secret"))])`);
    const [title, note, secret] = el.querySelectorAll("input");
    const send = el.querySelector<HTMLButtonElement>("form button")!;
    enter(secret, "private");
    await flush();
    send.click();
    expect(onAction.mock.calls[0][0].formState).toEqual({ a: {
      title: { value: "initial", componentType: "input" },
      note: { value: undefined, componentType: "input" },
    } });
    enter(title, "edited");
    enter(note, "local");
    send.click();
    expect(onAction.mock.calls[1][0].formState).toEqual({ a: {
      title: { value: "edited", componentType: "input" },
      note: { value: "local", componentType: "input" },
    } });
  } finally { dispose(); }
});

it.each(["primary", "secondary"])("validates %s mutation submissions and retries with live values", async (variant) => {
  const save = vi.fn().mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce("ok");
  const { renderer, el, dispose } = mountRenderer({ toolProvider: () => ({ save }) });
  try {
    renderer.replace(`$title = ""
root = Form("ticket", Buttons([Button("Save", @Run(write), "${variant}"), Button("Cancel", @Reset($title), "secondary")]), [FormControl("Title", Input("title", null, null, {required: true}, $title))])
write = Mutation("save", {title: $title})`);
    const input = el.querySelector("input")!;
    const [submit, cancel] = el.querySelectorAll<HTMLButtonElement>("form button");
    submit.click();
    expect(save).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    enter(input, "first");
    submit.click();
    submit.click();
    await flush();
    expect(save).toHaveBeenCalledExactlyOnceWith({ title: "first" });
    cancel.click();
    await flush();
    expect(input.value).toBe("");
    const retry = el.querySelector<HTMLButtonElement>('[aria-label="Retry mutation write"]')!;
    retry.click();
    expect(save).toHaveBeenCalledOnce();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    enter(input, "corrected");
    retry.click();
    await flush();
    expect(save.mock.calls).toEqual([[{ title: "first" }], [{ title: "corrected" }]]);
  } finally { dispose(); }
});

it.each(["primary", "secondary", "tertiary"])("validates %s sends and separates page and named fields", async (variant) => {
  const onAction = vi.fn();
  const { renderer, el, dispose } = mountRenderer({ callbacks: () => ({ onAction }) });
  try {
    renderer.replace(`root = Stack([contact, Input("name",null,null,null,$alias), Button("Page")])
$alias = "before"
contact = Form("f", Buttons([Button("Send", @ToAssistant("send"), "${variant}")]), [FormControl("Name", Input("name",null,null,{required:true}))])`);
    const [inside, outside] = el.querySelectorAll("input");
    const [send, page] = el.querySelectorAll("button");
    send.click();
    expect(inside.getAttribute("aria-invalid")).toBe("true");
    expect(onAction).not.toHaveBeenCalled();
    enter(inside, "Ada");
    enter(outside, "after");
    await flush();
    send.click();
    page.click();
    expect(onAction.mock.calls.map(([event]) => event.formState)).toEqual([
      { f: { name: { componentType: "input", value: "Ada" } } },
      { $alias: "after", name: { componentType: "input", value: "after" } },
    ]);
  } finally { dispose(); }
});
