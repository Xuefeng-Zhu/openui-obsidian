import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";
import { webviewOptions } from "../../scripts/webview-build.mjs";

const renderer = await build({
  ...webviewOptions,
  entryPoints: [fileURLToPath(new URL("./entry.ts", import.meta.url))],
  alias: { obsidian: fileURLToPath(new URL("../mocks/obsidian.ts", import.meta.url)) },
  bundle: true,
  write: false,
});
const stylesheet = await readFile(new URL("../../styles.css", import.meta.url), "utf8");
const hostStyles = `
  body {
    --size-2-1: 2px;
    --size-4-1: 4px; --size-4-2: 8px; --size-4-3: 12px; --size-4-4: 16px;
    --size-4-6: 24px; --size-4-8: 32px; --size-4-16: 64px;
    --input-height: 30px; --border-width: 1px;
    --radius-s: 4px; --radius-m: 8px; --radius-l: 12px;
    --font-semibold: 600; --font-ui-smaller: 12px; --font-ui-small: 13px; --font-ui-large: 18px;
    --interactive-accent: #5378aa;
    --text-error: #c32c43; --background-modifier-error: #fadadd;
    --background-modifier-hover: transparent;
    --code-background: var(--background-secondary);
    background: var(--background-primary);
  }
  input, button, select { font: inherit; padding: 6px 10px; border: 1px solid; }
  .surface { margin-inline: auto; }
  .openui-node, #unrelated { transition: opacity 1s; scroll-behavior: smooth; }
`;

// Resolved default surface tokens from Minimal 6d260b4 and AnuPpuccin a15aabc.
// https://github.com/kepano/obsidian-minimal/blob/6d260b4e0ce60e9563b2d9a268310b88934d0384/theme.css
// https://github.com/AnuPpuccin/AnuPpuccin/blob/a15aabc1cf14fea7f80c7ab5b348e31f5c213761/theme.css
const palettes = {
  "Minimal light": ["#ffffff", "#f5f5f5", "#0f0f0f", "#757575", "#e6e6e6"],
  "Minimal dark": ["#262626", "#212121", "#d1d1d1", "#999999", "#363636"],
  "AnuPpuccin light": ["#eff1f5", "#e6e9ef", "#4c4f69", "#7c7f93", "#bcc0cc"],
  "AnuPpuccin dark": ["#1e1e2e", "#181825", "#c6d0f5", "#8e95b3", "#313244"],
};

const cards = `[OverviewCardItem("one", Text("text", "One")),
  OverviewCardItem("two", Text("text", "Two")), OverviewCardItem("three", Text("text", "Three"))]`;
const source = `root = Stack([Card([TextContent("Summary"), tabs]), grid, fixed, carousel, table, actions, form, code,
  TagBlock(["Small"], "sm"), TagBlock(["Large"], "lg"), Button("Small action", null, "secondary", "normal", "small"),
  Button("Large action", null, "secondary", "normal", "large")])
tabs = Tabs([TabItem("one", "First", [TextContent("First panel")]),
  TabItem("two", "Second", [TextContent("Second panel")])])
grid = OverviewCardBlock(${cards}, "grid", true, null, "l")
fixed = OverviewCardBlock(${cards}, "grid", false)
carousel = OverviewCardBlock(${cards}, "carousel", true, null, 14)
table = EditableTable("Orders", [{type: "text", header: "Description"}, {type: "text", header: "Owner"},
  {type: "url", header: "Source"}, {type: "number", header: "Count"}, {type: "date-single", header: "Due"}],
  [{id: "First", values: ["Product", "Alice", "", 1, "2026-12-11"]}])
actions = Table([Col("Task", ["Check the ridge relay battery"]), Col("Note", ["Field Notes/Relay Survey.md"]),
  Col("Toggle", [Button("Complete", null, "secondary")], "action")])
form = Form("Contact", Buttons([Button("Send")]), [FormControl("Name", Input("name", "Name", "text", {required: true}), "Full name"),
  FormControl("City", Select("city", [SelectItem("Athens", "Athens")], null, null, null, "large")),
  FormControl("Summary", TextArea("summary", "Summary", 2, {required: true}))])
code = CodeBlock("text", ${JSON.stringify("Unbroken".repeat(48))})`;

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function closePage(page) {
  const errors = await page.pageErrors();
  await page.close();
  assert.deepEqual(errors, [], "Uncaught browser errors");
}

async function mount(page, program, width, surface, palette = palettes["Minimal light"]) {
  await page.setContent('<div id="unrelated"><button aria-selected="true">Other plugin</button></div>');
  const [background, card, foreground, muted, border] = palette;
  await page.addStyleTag({ content: hostStyles + `body {
    --background-primary: ${background}; --background-secondary: ${card};
    --background-primary-alt: ${card}; --text-normal: ${foreground};
    --text-muted: ${muted}; --background-modifier-border: ${border};
  }` });
  await page.addStyleTag({ content: stylesheet });
  await page.addScriptTag({ content: renderer.outputFiles[0].text });
  await page.evaluate(({ program, width, surface }) => {
    const host = globalThis.mountOpenUI();
    host.el.className = "surface " + surface;
    host.el.style.inlineSize = width;
    host.renderer.replace(program);
    globalThis.openUI = host.renderer;
  }, { program, width, surface });
  assert.equal(await page.locator(".openui-diagnostics:not([hidden])").count(), 0);
}

function contrast(first, second) {
  const luminance = (color) => {
    const channels = color.match(/\d+/g).slice(0, 3).map((channel) => {
      const value = Number(channel) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test("retains readable theme colors and confines overflow to cards, code and tables", async (t) => {
  const surfaces = [
    ["markdown-reading-view", "760px", 3, "Minimal light", 1024],
    ["markdown-preview-view", "540px", 2, "Minimal dark", 1024],
    ["workspace-leaf-content openui-chat", "300px", 1, "AnuPpuccin dark", 1024],
    ["markdown-reading-view is-mobile", "100%", 1, "AnuPpuccin light", 320],
  ];
  for (const [surface, width, columns, theme, viewport] of surfaces) {
    await t.test(theme + " · " + surface, async () => {
      const page = await browser.newPage({ viewport: { width: viewport, height: 740 } });
      try {
        await mount(page, source, width, surface, palettes[theme]);
        const measurements = await page.locator(".openui-block").evaluate((block) => {
          const find = (selector) => block.querySelector(selector);
          const count = (selector) => getComputedStyle(find(selector)).gridTemplateColumns.split(" ").length;
          const overflows = (selector) => {
            const el = find(selector);
            return el.scrollWidth > el.clientWidth;
          };
          const card = getComputedStyle(find(".openui-card"));
          const tab = getComputedStyle(find('[aria-selected="true"]'));
          const label = document.createRange();
          label.selectNodeContents(find(".openui-action-cell button"));
          return {
            columns: count('[data-statement="grid"] .openui-card-grid'),
            fixed: count('[data-statement="fixed"] .openui-card-grid'),
            gridGap: getComputedStyle(find(".openui-card-grid")).gap,
            carouselGap: getComputedStyle(find(".openui-card-carousel")).gap,
            carouselScrolls: overflows(".openui-card-carousel"),
            tableScrolls: overflows(".openui-table-scroll"),
            actionLabelLines: label.getClientRects().length,
            actionLabelWrap: getComputedStyle(find(".openui-action-cell button")).overflowWrap,
            codeScrolls: overflows("pre"),
            blockScrolls: block.scrollWidth > block.clientWidth,
            normal: card.color, background: card.backgroundColor,
            tabText: tab.color, selectedMark: tab.textDecorationLine,
            tagPadding: ["sm", "lg"].map((size) =>
              getComputedStyle(find(`.openui-tags[data-size="${size}"] .openui-tag`)).paddingInlineStart),
            buttonPadding: ["small", "large"].map((size) =>
              getComputedStyle(find(`button[data-size="${size}"]`)).paddingInlineStart),
          };
        });
        assert.equal(measurements.columns, columns);
        assert.equal(measurements.fixed, 3);
        assert.equal(measurements.gridGap, "12px");
        assert.equal(measurements.carouselGap, "14px");
        assert.equal(measurements.carouselScrolls, true);
        assert.equal(measurements.codeScrolls, true);
        if (columns === 1) assert.equal(measurements.tableScrolls, true);
        assert.equal(measurements.actionLabelLines, 1);
        assert.equal(measurements.actionLabelWrap, "normal");
        assert.equal(measurements.blockScrolls, false);
        assert.ok(contrast(measurements.normal, measurements.background) >= 4.5);
        assert.ok(contrast(measurements.tabText, measurements.background) >= 4.5);
        assert.equal(measurements.selectedMark, "underline");
        assert.deepEqual(measurements.tagPadding, ["4px", "12px"]);
        assert.deepEqual(measurements.buttonPadding, ["8px", "16px"]);
      } finally { await closePage(page); }
    });
  }
});

test("operates native keyboard controls, announces updates and honors reduced motion", async () => {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  try {
    await page.addInitScript(() => { delete Object.hasOwn; });
    await page.goto("about:blank");
    await mount(page, source, "300px", "openui-chat");
    assert.equal(await page.evaluate(() => typeof Object.hasOwn), "undefined");
    const first = page.getByRole("tab", { name: "First" });
    await first.focus();
    await first.press("ArrowRight");
    assert.equal(await page.getByRole("tab", { name: "Second", selected: true }).count(), 1);
    assert.equal(await page.getByRole("tabpanel", { name: "Second" }).isVisible(), true);
    const field = page.getByRole("textbox", { name: "Name" });
    await page.getByRole("textbox", { name: "Summary" }).focus();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    assert.equal(await field.getAttribute("aria-invalid"), "true");
    assert.equal(await field.evaluate((el) => el === document.activeElement), true);
    assert.equal(await field.evaluate((el) => getComputedStyle(el).borderTopColor), "rgb(195, 44, 67)");
    const fieldError = page.locator(".openui-field-error").filter({ hasText: "This field is required" }).first();
    assert.equal(await fieldError.isVisible(), true);
    assert.equal(await fieldError.evaluate((el) => getComputedStyle(el).fontWeight), "600");
    await page.getByRole("button", { name: "Send", exact: true }).press("Enter");
    assert.equal(await field.evaluate((el) => el === document.activeElement), true);
    const scroll = page.getByRole("region", { name: "Scrollable cards" });
    await scroll.focus();
    await scroll.press("ArrowRight");
    await page.waitForFunction(() => document.querySelector(".openui-card-carousel").scrollLeft > 0);
    assert.deepEqual(await scroll.evaluate((el) => {
      const style = getComputedStyle(el);
      return [style.transitionDuration, style.scrollBehavior];
    }), ["0s", "auto"]);
    assert.equal(await page.locator("#unrelated").evaluate((el) => getComputedStyle(el).transitionDuration), "1s");
    assert.equal(await page.locator("#unrelated button").evaluate((el) => getComputedStyle(el).textDecorationLine), "none");
    await page.evaluate(() => globalThis.openUI.replace(`root = Stack([Button("Show details", @Set($open, true)), dialog,
      BarChart(["Mon", "Tue"], [Series("Orders", [2, 4])], null, null, null, 142)])
    $open = false
    dialog = Modal("Details", $open, [TextContent("Dialog body")])`));
    const opener = page.getByRole("button", { name: "Show details" });
    await opener.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Details" });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole("button", { name: "Close dialog" }).evaluate((el) => el === document.activeElement), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await opener.evaluate((el) => el === document.activeElement), true);
    const chart = page.getByText("Chart data");
    assert.equal(Math.round((await page.getByRole("img", { name: /^Bar Chart/ }).boundingBox()).height), 142);
    await chart.press("Enter");
    const data = page.getByRole("table");
    await data.getByRole("row").last().waitFor();
    assert.deepEqual(await data.getByRole("row").allTextContents(), ["CategoryOrders", "Mon2", "Tue4"]);
    await page.evaluate(() => globalThis.openUI.replace('root = Stack([TextContent("Pending")])', true));
    assert.match(await page.getByRole("status").first().textContent(), /Rendering OpenUI…/);
    await page.evaluate(() => globalThis.openUI.end());
    assert.equal(await page.locator(".openui-content").getAttribute("aria-busy"), null);
  } finally { await closePage(page); }
});
