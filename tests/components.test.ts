import { describe, expect, it, vi } from "vitest";
import type { DefaultComponent } from "../src/core/library";
import { mountRenderer } from "./render-helper";

const series = '["Mon", "Tue"], [Series("Orders", [2, 4])]';
const slices = '["Mon", "Tue"], [2, 4]';
const photo = '"https://example.com/photo.png"';

type Example = [expression: string, selector: string, text?: string];
const examples = {
  Stack: ['Stack(["One", "Two"], "row")', '.openui-stack[data-direction="row"]', "OneTwo"],
  Card: ['Card([TextContent("Body")], "sunk")', '.openui-card[data-variant="sunk"]', "Body"],
  CardHeader: ['CardHeader("Report", "Today")', "h3", "Report"],
  InlineHeader: ['InlineHeader("Report", "Today")', "h4", "Report"],
  TextContent: ['TextContent("**Bold**")', ".openui-markdown p", "**Bold**"],
  MarkDownRenderer: ['MarkDownRenderer("# Heading", "card")', ".openui-markdown p", "# Heading"],
  Text: ['Text("number", "42")', "span.openui-numeric", "42"],
  BoldText: ['BoldText("text", "Total")', "strong", "Total"],
  Label: ['Label("Name")', "span", "Name"],
  Callout: ['Callout("warning", "Heads up", "Check the inputs")', '[data-callout="warning"] .callout-title-inner', "Heads up"],
  TextCallout: ['TextCallout("success", "Done", "All set")', '[data-callout="success"] .callout-content', "All set"],
  CodeBlock: ['CodeBlock("js", "let n = 1;")', "pre code.language-js", "let n = 1;"],
  Image: [`Image("A photo", ${photo})`, 'img[src="https://example.com/photo.png"][alt="A photo"]'],
  ImageBlock: [`ImageBlock(${photo}, "A photo")`, 'img[alt="A photo"]'],
  ImageGallery: [`ImageGallery([{src: ${photo}, alt: "One", details: "Caption"}])`, "figure figcaption", "Caption"],
  Separator: ['Separator("vertical")', 'hr[aria-orientation="vertical"]'],
  Table: ['Table([Col("Orders", [2, 4], "number")])', "tbody tr:nth-child(2) td.openui-numeric", "4"],
  Col: ['Table([Col("Orders", [2, 4])])', 'th[scope="col"]', "Orders"],
  EditableTable: ['EditableTable("Orders", [{type: "number", key: "qty", header: "Qty"}], [{id: "row1", values: [2]}])', 'td input[type="number"][aria-label="Qty, row1"]'],
  BarChart: [`BarChart(${series})`, 'svg[role="img"][aria-label*="Orders: 2, 4"] rect'],
  LineChart: [`LineChart(${series})`, "svg path.openui-chart-line"],
  AreaChart: [`AreaChart(${series})`, "svg path.openui-chart-area"],
  RadarChart: [`RadarChart(${series})`, "svg polygon.openui-chart-radar"],
  HorizontalBarChart: [`HorizontalBarChart(${series})`, 'svg[aria-label^="Horizontal Bar Chart"] rect'],
  Series: [`BarChart(${series})`, "figcaption span", "Orders"],
  PieChart: [`PieChart(${slices})`, 'svg[aria-label="Pie Chart. 2, 4"] path'],
  RadialChart: [`RadialChart(${slices})`, 'svg[aria-label="Radial Chart. 2, 4"] path.openui-chart-ring'],
  SingleStackedBarChart: [`SingleStackedBarChart(${slices})`, 'svg[aria-label="Single Stacked Bar Chart. 2, 4"] rect'],
  Slice: ['Slice("Mon", 2)', "span", "Mon"],
  ScatterChart: ['ScatterChart([ScatterSeries("Orders", [Point(3, 4)])])', 'svg[aria-label*="Orders: (3, 4)"] circle'],
  ScatterSeries: ['ScatterChart([ScatterSeries("Orders", [Point(3, 4)])])', "figcaption span", "Orders"],
  Point: ['Point(3, 4, 5)', ":scope > div > span:first-child", "3"],
  Form: ['Form("contact", Buttons([Button("Send")]), [FormControl("Name", Input("name"))])', 'form[aria-label="contact"] .openui-form-actions button', "Send"],
  FormControl: ['FormControl("Name", Input("name"), "Full name")', "label[for]", "Name"],
  Input: ['Input("name", "Full name", "text", {required: true})', 'input[placeholder="Full name"][aria-required="true"]'],
  TextArea: ['TextArea("notes", "Notes", 5)', 'textarea[rows="5"][placeholder="Notes"]'],
  Select: ['Select("city", [SelectItem("a", "Athens")], "Choose")', 'select[aria-label="city"] option[value=""]', "Choose"],
  SelectItem: ['Select("city", [SelectItem("a", "Athens")])', 'select option[value="a"]', "Athens"],
  DatePicker: ['DatePicker("travel", "range")', '.openui-date input[type="date"][aria-label="travel End"]:not([hidden])'],
  Slider: ['Slider("qty", "discrete", 0, 10, 1, [4], "Quantity")', '.openui-ranges input[type="range"][max="10"][step="1"]'],
  CheckBoxGroup: ['CheckBoxGroup("fruits", [CheckBoxItem("Apple", "Local", "apple", true)])', 'input[type="checkbox"]:checked'],
  CheckBoxItem: ['CheckBoxGroup("fruits", [CheckBoxItem("Apple", "Local", "apple")])', ".openui-choice-content", "AppleLocal"],
  RadioGroup: ['RadioGroup("color", [RadioItem("Blue", "Dark blue", "b")], "b")', '[role="radiogroup"] input:checked'],
  RadioItem: ['RadioGroup("color", [RadioItem("Blue", "Dark blue", "b")])', ".openui-choice-content", "BlueDark blue"],
  SwitchGroup: ['SwitchGroup("prefs", [SwitchItem("Reminders", "Daily", "reminders", true)])', '[role="group"] [role="switch"]'],
  SwitchItem: ['SwitchGroup("prefs", [SwitchItem("Reminders", "Daily", "reminders")])', ".openui-choice-content", "RemindersDaily"],
  Chips: ['Chips("filters", "multiple", [ChipItem("new", "New")], null, ["new"])', '.openui-chips button[aria-pressed="true"]', "New"],
  ChipItem: ['Chips("filters", "single", [ChipItem("new", "New", null, true)])', "button:disabled", "New"],
  OptionCards: ['OptionCards("choice", "single", [OptionCard("a", "First")], null, "a")', '.openui-choice-cards button[aria-pressed="true"]', "First"],
  OptionCard: ['OptionCards("choice", "single", [OptionCard("a", "First", "Details", Icon("star"))])', '.openui-option-visual [data-icon="star"]'],
  Button: ['Button("Send", null, "primary")', "button.mod-cta", "Send"],
  Buttons: ['Buttons([Button("Send")], "column")', '.openui-buttons[data-direction="column"] button', "Send"],
  IconButton: ['IconButton("Add", Icon("plus"))', 'button[aria-label="Add"][data-icon="plus"]'],
  Icon: ['Icon("star")', '[data-icon="star"][aria-hidden="true"]'],
  Tabs: ['Tabs([TabItem("one", "First", [TextContent("Tab body")])])', '[role="tab"][aria-selected="true"]', "First"],
  TabItem: ['Tabs([TabItem("one", "First", [TextContent("Tab body")])])', '[role="tabpanel"]:not([hidden]) p', "Tab body"],
  Accordion: ['Accordion([AccordionItem("one", "First", [TextContent("Body")])])', ".openui-accordion details[open]"],
  AccordionItem: ['Accordion([AccordionItem("one", "First", [TextContent("Body")])])', "summary", "First"],
  Steps: ['Steps([StepsItem("Start", "Go")])', '.openui-steps[role="list"]'],
  StepsItem: ['Steps([StepsItem("Start", "Go")])', '[role="listitem"] strong', "Start"],
  Carousel: ['Carousel([[TextContent("First")], [TextContent("Second")]])', 'section[aria-roledescription="slide"]:not([hidden])', "First"],
  TagBlock: ['TagBlock(["new", "sale"], "sm")', '.openui-tags[data-size="sm"] .openui-tag:last-child', "sale"],
  Tag: ['Tag("Published", null, "md", "success")', '.openui-tag[data-variant="success"]', "Published"],
  EntityList: ['EntityList([{left: "Orders", right: "42", rightVariant: "number"}])', ".openui-entity-row .openui-numeric", "42"],
  ListBlock: ['ListBlock([ListItem("First", "Details")], "number")', '.openui-list[data-variant="number"][role="list"]'],
  ListItem: ['ListBlock([ListItem("First", "Details")])', '[role="listitem"] strong', "First"],
  IconText: ['IconText(Icon("star"), "info", "sm", "Favorite")', '.openui-media-text [data-icon="star"]'],
  ImageText: [`ImageText(${photo}, "A photo", "Title")`, '.openui-media-text img[alt="A photo"]'],
  ImageTextLarge: [`ImageTextLarge(${photo}, "A photo", "Title")`, '.openui-media-text img[alt="A photo"]'],
  MetricIndicatorInline: ['MetricIndicatorInline("42", "Orders", {direction: "up", value: 2})', '.openui-trend[data-direction="up"]', "↑ 2"],
  MetricIndicatorWithStrikethrough: ['MetricIndicatorWithStrikethrough("42", "Orders", "40")', "del", "40"],
  SnippetCardBlock: ['SnippetCardBlock([SnippetCardItem("a", IconText(Icon("star"), null, null, "Title"))])', ".openui-card-grid article"],
  SnippetCardItem: ['SnippetCardItem("a", IconText(Icon("star"), null, null, "Title"), BoldText("text", "Right"))', "article .openui-card-footer", "Right"],
  OverviewCardBlock: ['OverviewCardBlock([OverviewCardItem("a", Text("text", "Title"))], "carousel")', ".openui-card-carousel article"],
  OverviewCardItem: ['OverviewCardItem("a", Text("text", "Title"), MetricIndicatorInline("42"))', "article .openui-card-footer strong", "42"],
  ContextCardBlock: ['ContextCardBlock([ContextCardItem("a", "Title", "Details")])', ".openui-card-grid article"],
  ContextCardItem: ['ContextCardItem("a", "Title", "Details", "gray")', 'article[data-variant="sunk"] .openui-card-body', "Details"],
  CompositeCardBlock: ['CompositeCardBlock([CompositeCardItem("a", Text("text", "Title"))])', ".openui-card-grid article"],
  CompositeCardItem: ['CompositeCardItem("a", Text("text", "Title"), [BoldText("text", "Body")], {button: Button("Save")})', "article .openui-card-footer button", "Save"],
  VisualCardBlock: ['VisualCardBlock([VisualCardItem(BoldText("text", "Body"), "a")])', ".openui-card-grid article"],
  VisualCardItem: ['VisualCardItem(BoldText("text", "Body"), "a", null, Tag("Featured"))', "article .openui-card-top .openui-tag", "Featured"],
  Modal: ['Modal("Details", true, [TextContent("Dialog body")])', "dialog[open] h3", "Details"],
  FollowUpBlock: ['FollowUpBlock([FollowUpItem("Continue")])', ".openui-buttons button", "Continue"],
  FollowUpItem: ['FollowUpItem("Continue")', "button", "Continue"],
} satisfies Record<DefaultComponent, Example>;

describe("Default library DOM", () => {
  it.each(Object.entries<Example>(examples))("renders %s", async (_name, [expression, selector, text]) => {
    const { el, renderer, dispose } = mountRenderer();
    try {
      renderer.replace(`root = Stack([subject])\nsubject = ${expression}`);
      await Promise.resolve();
      const diagnostic = el.querySelector("details.openui-diagnostics:not([hidden])");
      expect(diagnostic, diagnostic?.textContent ?? "Parser diagnostic").toBeNull();
      const element = el.querySelector('[data-statement="subject"]')?.querySelector(selector);
      expect(element, selector).not.toBeNull();
      if (text !== undefined) expect(element?.textContent).toBe(text);
    } finally {
      dispose();
    }
  });

  it("previews gallery images with keyboard navigation, captions and restored focus", () => {
    const { el, renderer, dispose } = mountRenderer();
    try {
      renderer.replace(`root = Stack([ImageGallery([{src: ${photo}, alt: "First", details: "Caption one"},
        {src: "https://example.com/two.png", alt: "Second", details: "Caption two"}])])`);
      const thumbnail = el.querySelector<HTMLButtonElement>('[aria-label="Preview First"]')!;
      const dialog = el.querySelector("dialog")!;
      thumbnail.click();
      expect(dialog.open).toBe(true);
      expect(dialog.querySelector("figcaption")?.textContent).toBe("Caption one");
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Close preview");
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      expect(dialog.querySelector("img")?.alt).toBe("Second");
      expect(dialog.querySelector("figcaption")?.textContent).toBe("Caption two");
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(dialog.open).toBe(false);
      expect(document.activeElement).toBe(thumbnail);
    } finally {
      dispose();
    }
  });

  it("renders icon category fallbacks and the text, banner and surface variations", () => {
    const { el, renderer, dispose } = mountRenderer();
    try {
      renderer.replace(`root = Stack([icon, button, metric, banner, carousel, switches])
icon = Icon("not-in-obsidian", "finance")
button = IconButton("Add", Icon("not-in-obsidian", "finance"))
metric = Text("number", "42", "+12", "metric")
banner = ImageTextLarge(${photo}, "Photo", "Title", null, false)
carousel = Carousel([[TextContent("Panel")]], "sunk")
switches = SwitchGroup("prefs", [SwitchItem("Reminder", "Daily", "reminder")], "card")`);
      expect(el.querySelector('[data-statement="icon"] [data-icon="dollar-sign"]')).not.toBeNull();
      expect(el.querySelector('[data-statement="button"] button[data-icon="dollar-sign"]')).not.toBeNull();
      expect(el.querySelector('[data-statement="metric"] .openui-numeric[data-tone="positive"]')?.textContent).toBe("+12");
      expect(el.querySelector('[data-statement="banner"] [data-layout="banner"] .openui-strong')).toBeNull();
      expect(el.querySelector('[data-component="Carousel"][data-variant="sunk"]')).not.toBeNull();
      expect(el.querySelector('[data-component="SwitchGroup"] .openui-field[data-variant="card"]')).not.toBeNull();
    } finally {
      dispose();
    }
  });

  it("honors card gap and responsiveness and attaches the selected card context", () => {
    const onAction = vi.fn();
    const { el, renderer, dispose } = mountRenderer({ callbacks: () => ({ onAction }) });
    try {
      renderer.replace(`root = Stack([overview, context])
overview = OverviewCardBlock([OverviewCardItem("north", Text("text", "North", "Region"), MetricIndicatorInline("42"))],
  "grid", false, @ToAssistant("Explain", "Report"), 12)
context = ContextCardBlock([ContextCardItem("south", "South", "Region details")],
  "carousel", true, @ToAssistant("Explain"), "1rem")`);
      const grid = el.querySelector<HTMLElement>('[data-statement="overview"] .openui-card-grid')!;
      const carousel = el.querySelector<HTMLElement>('[data-statement="context"] .openui-card-carousel')!;
      expect(grid.dataset.responsive).toBe("false");
      expect(grid.style.gap).toBe("12px");
      expect(carousel.style.gap).toBe("1rem");
      grid.querySelector("article")!.click();
      const message = onAction.mock.calls[0]?.[0].params.context as string;
      expect(message).toMatch(/^Report\nSelected item: /);
      expect(JSON.parse(message.slice(message.indexOf("{")))).toMatchObject({
        itemIndex: 0, itemId: "north", itemTitle: "North", itemSubtitle: "Region", itemMetricValue: "42",
      });
      carousel.querySelector<HTMLButtonElement>(".openui-card-select")!.click();
      expect(onAction.mock.calls[1]?.[0].params.context).toContain('"itemBody":"Region details"');
    } finally {
      dispose();
    }
  });

  it("paginates long tables and exposes chart values without color", () => {
    const { el, renderer, dispose } = mountRenderer();
    try {
      const values = Array.from({ length: 12 }, (_, index) => index + 1);
      renderer.replace(`root = Stack([Table([Col("Numbers", ${JSON.stringify(values)})]), BarChart(${series})])`);
      const table = el.querySelector("table")!;
      expect(table.querySelectorAll("tbody tr")).toHaveLength(10);
      const next = el.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!;
      next.focus();
      next.click();
      expect([...table.querySelectorAll("tbody tr")].map((row) => row.textContent)).toEqual(["11", "12"]);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Previous page");
      const details = el.querySelector<HTMLDetailsElement>(".openui-chart-data")!;
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
      expect([...details.querySelectorAll("tr")].map((row) => row.textContent)).toEqual(["CategoryOrders", "Mon2", "Tue4"]);
    } finally {
      dispose();
    }
  });

  it("keeps card nodes when a shared layout changes from a grid to a scrollable carousel", () => {
    const { el, renderer, dispose } = mountRenderer();
    const source = `root = Stack([results])
results = OverviewCardBlock([OverviewCardItem("a", Text("text", "First")),
  OverviewCardItem("b", Text("text", "Second"))], "grid", true, null, "l")`;
    try {
      renderer.replace(source);
      const first = el.querySelector('[data-item-id="a"]');
      expect(first).not.toBeNull();
      renderer.replace(source.replace('"grid"', '"carousel"'));
      const track = el.querySelector('.openui-card-carousel[role="region"]')!;
      expect(track.getAttribute("data-gap")).toBe("l");
      expect(track.getAttribute("tabindex")).toBe("0");
      expect(track.querySelector('[data-item-id="a"]')).toBe(first);
      expect(track.querySelectorAll("article")).toHaveLength(2);
    } finally {
      dispose();
    }
  });

  it("names individual date and slider controls and associates choice descriptions", () => {
    const { el, renderer, dispose } = mountRenderer();
    try {
      renderer.replace(`root = Stack([DatePicker("arrival"), Slider("qty", "discrete", 0, 10, 1, [2, 4], "Quantity"),
        FormControl("Options", CheckBoxGroup("options", [CheckBoxItem("One", "Explanation", "one")]), "Choose one")])`);
      expect(el.querySelector('input[type="date"]')?.getAttribute("aria-label")).toBe("arrival");
      expect([...el.querySelectorAll('input[type="range"]')].map((input) => input.getAttribute("aria-label")))
        .toEqual(["Quantity 1", "Quantity 2"]);
      const checkbox = el.querySelector('input[type="checkbox"]')!;
      const descriptions = checkbox.getAttribute("aria-describedby")?.split(" ").map((id) => document.getElementById(id)?.textContent);
      expect(descriptions).toEqual(["Explanation", "Choose one"]);
    } finally {
      dispose();
    }
  });

  it("highlights code through Obsidian and copies the raw source as text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { el, renderer, dispose } = mountRenderer();
    try {
      const source = 'const s = "<img src=x onerror=alert(1)>";';
      renderer.push('root = Stack([CodeBlock("js", "let pending');
      renderer.replace(`root = Stack([CodeBlock("js", ${JSON.stringify(source)})])`);
      await Promise.resolve();
      expect(el.querySelector("pre .token.keyword")?.textContent).toBe("const");
      expect(el.querySelector("pre code")?.textContent).toBe(source);
      expect(el.querySelector("pre img")).toBeNull();
      el.querySelector<HTMLButtonElement>('button[aria-label="Copy code"]')!.click();
      expect(writeText).toHaveBeenCalledExactlyOnceWith(source);
    } finally {
      dispose();
      vi.unstubAllGlobals();
    }
  });
});
