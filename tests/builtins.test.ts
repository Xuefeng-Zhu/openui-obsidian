import { expect, it } from "vitest";
import { mountRenderer } from "./render-helper";

it("renders evaluated results for all 14 OpenUI built-ins, including Each locals", () => {
  const { el, renderer, dispose } = mountRenderer();
  try {
    renderer.replace(`root = Stack([count, first, last, sum, avg, min, max, sorted, filtered, round, abs, floor, ceil, each])
numbers = [3, 1, 2]
count = TextContent("" + @Count(numbers))
first = TextContent("" + @First(numbers))
last = TextContent("" + @Last(numbers))
sum = TextContent("" + @Sum(numbers))
avg = TextContent("" + @Avg(numbers))
min = TextContent("" + @Min(numbers))
max = TextContent("" + @Max(numbers))
sorted = TextContent("" + @First(@Sort(numbers, "", "desc")))
filtered = TextContent("" + @Count(@Filter(numbers, "", ">=", 2)))
round = TextContent("" + @Last(@Round([0.22, 1.34], 1)))
abs = TextContent("" + @Abs(-2))
floor = TextContent("" + @Floor(-1.2))
ceil = TextContent("" + @Ceil(-1.2))
each = Stack(@Each(numbers, "entry", TextContent("Item " + entry)))`);
    const content = el.querySelector(".openui-stack")!;
    expect([...content.children].map((node) => node.textContent)).toEqual([
      "3", "3", "2", "6", "2", "1", "3", "3", "2", "1.3", "2", "-2", "-1", "Item 3Item 1Item 2",
    ]);
    expect(el.querySelector<HTMLElement>(".openui-diagnostics")?.hidden).toBe(true);
  } finally {
    dispose();
  }
});

it("omits unresolved array entries, preserves nulls and hides component members", () => {
  const { el, renderer, dispose } = mountRenderer();
  try {
    renderer.replace(`root = TextContent(@Count([foo,bar,null]) + "[" + a.typeName + "]")
foo = 1
a = TextContent("A")`);
    const content = el.querySelector(".openui-content")!;
    expect(content.textContent).toBe("2[]");
    renderer.push("\nbar = 2");
    renderer.end();
    expect(content.textContent).toBe("3[]");
  } finally { dispose(); }
});

it("scopes nested Each iterators to their own template", () => {
  const { el, renderer, dispose } = mountRenderer();
  try {
    renderer.replace('root = TextContent("" + @Each([1,2],"x",@Each([8,9],"x",x)))');
    expect(el.querySelector(".openui-content")?.textContent).toBe("8,9,8,9");
  } finally { dispose(); }
});

it("keeps component members opaque after list selection", () => {
  const { el, renderer, dispose } = mountRenderer();
  try {
    renderer.replace('root = TextContent("[" + @First([a]).typeName + "]")\na = TextContent("A")');
    expect(el.querySelector(".openui-content")?.textContent).toBe("[]");
  } finally { dispose(); }
});
