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
