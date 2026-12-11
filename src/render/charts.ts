import { array, attr, elements, number, setText, text, type Builder, type Props } from "./dom";

const SVG = "http://www.w3.org/2000/svg";
const WIDTH = 560;
const LEFT = 64;
const RIGHT = WIDTH - 28;
const TOP = 22;
const TAU = 2 * Math.PI;
const COLORS = 6;

interface Mark {
  key: string;
  tag: keyof SVGElementTagNameMap;
  attrs: Record<string, string | number>;
  label?: string;
  title?: string;
}

function mark(tag: Mark["tag"], key: string, attrs: Mark["attrs"], label?: string, title?: string): Mark {
  return { tag, key, attrs, label, title };
}

function seriesClass(index: number) { return "openui-chart-series openui-chart-series-" + index % COLORS; }

function extent(values: Iterable<number>): [number, number] {
  let min = 0, max = 0;
  for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); }
  return min === max ? [min, max + 1] : [min, max];
}

function domain(min: number, max: number, from: number, to: number) {
  // Normalizing first keeps the range finite with very large values of opposite sign.
  const magnitude = Math.max(Math.abs(min), Math.abs(max), 1);
  const lower = min / magnitude;
  const range = max / magnitude - lower || 1;
  return (value: number) => from + (value / magnitude - lower) / range * (to - from);
}

function axis(key: string, x1: number, y1: number, x2: number, y2: number) {
  return mark("line", key, { x1, y1, x2, y2, class: "openui-chart-axis" });
}

function label(key: string, x: number, y: number, value: string, anchor = "middle") {
  return mark("text", key, { x, y, "text-anchor": anchor, class: "openui-chart-label" }, value);
}

interface Series { name: string; values: number[]; }

function readSeries(props: Props): Series[] {
  return elements(props.series).map(({ props }) => ({ name: text(props.category), values: array(props.values).map((value) => number(value)) }));
}

function cartesian(component: string, props: Props, height: number): Mark[] {
  const series = readSeries(props);
  const labels = array(props.labels).map(text);
  const count = Math.max(labels.length, ...series.map(({ values }) => values.length), 1);
  const bar = component === "BarChart" || component === "HorizontalBarChart";
  const horizontal = component === "HorizontalBarChart";
  const stacked = bar && props.variant === "stacked";
  const positive = Array<number>(count).fill(0);
  const negative = Array<number>(count).fill(0);
  if (stacked) {
    for (const data of series) data.values.forEach((value, index) => {
      if (value >= 0) positive[index] += value;
      else negative[index] += value;
    });
  }
  const [min, max] = extent(stacked ? [...positive, ...negative] : series.flatMap(({ values }) => values));
  const bottom = height - 58;
  const scale = horizontal ? domain(min, max, LEFT, RIGHT) : domain(min, max, bottom, TOP);
  const slot = (horizontal ? bottom - TOP : RIGHT - LEFT) / count;
  const category = (index: number) => bar
    ? (horizontal ? TOP : LEFT) + slot * (index + 0.5)
    : count <= 1 ? (LEFT + RIGHT) / 2 : LEFT + (RIGHT - LEFT) * index / (count - 1);
  const baseline = scale(0);
  const marks: Mark[] = [horizontal
    ? axis("zero", baseline, TOP, baseline, bottom)
    : axis("zero", LEFT, baseline, RIGHT, baseline)];
  const tickCount = 4;
  for (let index = 0; index <= tickCount; index++) {
    const value = min * (1 - index / tickCount) + max * (index / tickCount);
    const tick = scale(value);
    const precision = Number(value.toPrecision(3)).toString();
    if (horizontal) {
      marks.push(axis("tick-" + index, tick, TOP, tick, bottom), label("scale-" + index, tick, bottom + 18, precision));
    } else {
      marks.push(axis("tick-" + index, LEFT, tick, RIGHT, tick), label("scale-" + index, LEFT - 6, tick + 4, precision, "end"));
    }
  }
  for (const [index, value] of labels.entries()) {
    const every = Math.max(1, Math.ceil(count / (horizontal ? 14 : 8)));
    if (index % every !== 0) continue;
    marks.push(horizontal ? label("label-" + index, LEFT - 7, category(index) + 4, value, "end")
      : label("label-" + index, category(index), bottom + 18, value));
  }
  marks.push(label("x-label", (LEFT + RIGHT) / 2, height - 12, text(props.xLabel)));
  if (props.yLabel) {
    const yLabel = label("y-label", 14, (TOP + bottom) / 2, text(props.yLabel));
    yLabel.attrs.transform = "rotate(-90 14 " + (TOP + bottom) / 2 + ")";
    marks.push(yLabel);
  }
  positive.fill(0);
  negative.fill(0);
  for (const [index, data] of series.entries()) {
    const cls = seriesClass(index);
    if (bar) {
      const width = slot * 0.76 / (stacked ? 1 : Math.max(1, series.length));
      data.values.forEach((value, position) => {
        const sums = value >= 0 ? positive : negative;
        const previous = stacked ? sums[position] : 0;
        if (stacked) sums[position] += value;
        const start = scale(previous);
        const end = scale(previous + value);
        const offset = category(position) - slot * 0.38 + (stacked ? 0 : index * width);
        const attrs = horizontal
          ? { x: Math.min(start, end), y: offset, width: Math.abs(end - start), height: width }
          : { x: offset, y: Math.min(start, end), width, height: Math.abs(end - start) };
        marks.push(mark("rect", "bar-" + index + "-" + position, { ...attrs, class: cls },
          undefined, [data.name, labels[position], value].filter((part) => part !== "").join(" · ")));
      });
    } else {
      const points = data.values.map((value, position) => [category(position), scale(value)] as const);
      if (!points.length) continue;
      let d = "M " + points[0].join(" ");
      for (let j = 1; j < points.length; j++) {
        const [x, y] = points[j];
        const [lastX, lastY] = points[j - 1];
        const middle = (x + lastX) / 2;
        if (props.variant === "step") d += " H " + middle + " V " + y + " H " + x;
        else if (props.variant === "natural") d += " C " + [middle, lastY, middle, y, x, y].join(" ");
        else d += " L " + x + " " + y;
      }
      if (component === "AreaChart") {
        marks.push(mark("path", "area-" + index, {
          d: d + " L " + points[points.length - 1][0] + " " + baseline + " H " + points[0][0] + " Z",
          class: cls + " openui-chart-area",
        }));
      }
      marks.push(mark("path", "line-" + index, { d, class: cls + " openui-chart-line" }, undefined, data.name));
      points.forEach(([cx, cy], j) => marks.push(mark("circle", "point-" + index + "-" + j,
        { cx, cy, r: 3, class: cls }, undefined, [data.name, labels[j], data.values[j]].filter((part) => part !== "").join(" · "))));
    }
  }
  return marks;
}

function polar(cx: number, cy: number, radius: number, angle: number): [number, number] {
  return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
}

function arc(cx: number, cy: number, radius: number, start: number, sweep: number) {
  const from = polar(cx, cy, radius, start);
  const end = polar(cx, cy, radius, start + sweep);
  const command = " A " + radius + " " + radius + " 0 ";
  if (sweep >= TAU - 1e-7) {
    const half = polar(cx, cy, radius, start + Math.PI);
    return "M " + from.join(" ") + command + "0 1 " + half.join(" ") + command + "0 1 " + end.join(" ");
  }
  return "M " + from.join(" ") + command + (sweep > Math.PI ? 1 : 0) + " 1 " + end.join(" ");
}

function composition(component: string, props: Props, height: number): Mark[] {
  const values = array(props.values).map((value) => Math.max(0, number(value)));
  const labels = array(props.labels).map(text);
  const max = values.reduce((max, value) => Math.max(max, value), 0);
  if (!max) return [label("empty", WIDTH / 2, height / 2, "No values")];
  const sum = values.reduce((total, value) => total + value / max, 0);
  const semi = props.appearance === "semiCircular";
  const cx = WIDTH / 2, cy = semi ? height * 0.76 : height / 2;
  const radius = Math.min(cy - 18, (semi ? cy : height - cy) - 16);
  let offset = 0;
  return values.flatMap((value, index) => {
    if (!value) return [];
    const share = value / max / sum;
    const cls = seriesClass(index);
    const title = (labels[index] || "Series " + (index + 1)) + " · " + value;
    const marks: Mark[] = [];
    if (component === "SingleStackedBarChart") {
      const x = LEFT + offset * (RIGHT - LEFT);
      marks.push(mark("rect", "slice-" + index, { x, y: 40, width: share * (RIGHT - LEFT), height: 30, class: cls }, undefined, title));
    } else if (component === "RadialChart") {
      const ring = radius * (1 - 0.72 * index / values.length);
      const stroke = 0.68 * radius / values.length;
      marks.push(mark("circle", "track-" + index, { cx, cy, r: ring, class: "openui-chart-track", "stroke-width": stroke }));
      marks.push(mark("path", "slice-" + index, { d: arc(cx, cy, ring, -Math.PI / 2, TAU * value / max),
        class: cls + " openui-chart-ring", "stroke-width": stroke }, undefined, title));
    } else {
      const start = semi ? -Math.PI : -Math.PI / 2;
      const total = semi ? Math.PI : TAU;
      const donut = props.variant === "donut";
      const d = arc(cx, cy, donut ? radius * 0.75 : radius, start + offset * total, share * total);
      marks.push(mark("path", "slice-" + index, donut
        ? { d, class: cls + " openui-chart-ring", "stroke-width": radius * 0.45 }
        : { d: d + " L " + cx + " " + cy + " Z", class: cls }, undefined, title));
    }
    offset += share;
    return marks;
  });
}

function radar(props: Props, height: number): Mark[] {
  const labels = array(props.labels).map(text);
  const series = readSeries(props);
  const count = Math.max(labels.length, ...series.map(({ values }) => values.length), 0);
  if (!count) return [];
  const max = extent(series.flatMap(({ values }) => values))[1];
  const cx = WIDTH / 2, cy = height / 2;
  const radius = cy - 26;
  const position = (index: number, fraction: number) => polar(cx, cy, radius * fraction, -Math.PI / 2 + index / count * TAU);
  const marks = [0.25, 0.5, 0.75, 1].map((fraction, index) => mark("polygon", "ring-" + index,
    { points: Array.from({ length: count }, (_, i) => position(i, fraction).join(",")).join(" "), class: "openui-chart-ring-guide" }));
  for (let index = 0; index < count; index++) {
    const [x, y] = position(index, 1);
    const [tx, ty] = position(index, 1.13);
    marks.push(axis("axis-" + index, cx, cy, x, y), label("label-" + index, tx, ty + 4, labels[index] ?? ""));
  }
  for (const [index, data] of series.entries()) {
    const points = Array.from({ length: count }, (_, i) => position(i, Math.max(0, data.values[i] ?? 0) / max).join(","));
    marks.push(mark("polygon", "series-" + index, { points: points.join(" "),
      class: seriesClass(index) + " openui-chart-radar" }, undefined, data.name + " · " + data.values.join(", ")));
  }
  return marks;
}

function scatter(props: Props, height: number): Mark[] {
  const datasets = elements(props.datasets).map(({ props }) => ({
    name: text(props.name),
    points: elements(props.points).map(({ props }) => [number(props.x), number(props.y), number(props.z, 9)] as const),
  }));
  const points = datasets.flatMap(({ points }) => points);
  const bottom = height - 44;
  const x = domain(...extent(points.map((point) => point[0])), LEFT, RIGHT);
  const y = domain(...extent(points.map((point) => point[1])), bottom, TOP);
  const marks: Mark[] = [
    axis("x-axis", LEFT, y(0), RIGHT, y(0)), axis("y-axis", x(0), TOP, x(0), bottom),
    label("x-label", WIDTH / 2, height - 12, text(props.xLabel)),
    label("y-label", LEFT, 16, text(props.yLabel)),
  ];
  datasets.forEach(({ name, points }, index) => points.forEach(([px, py, weight], j) => marks.push(
    mark("circle", "point-" + index + "-" + j, { cx: x(px), cy: y(py), r: Math.max(3, Math.min(12, Math.sqrt(Math.abs(weight)))),
      class: seriesClass(index) }, undefined, name + " · (" + px + ", " + py + ")"),
  )));
  return marks;
}

export const chart: Builder = (node) => {
  const figure = node.el.createEl("figure", { cls: "openui-chart" });
  const doc = node.el.ownerDocument;
  const svg = doc.createElementNS(SVG, "svg");
  svg.setAttribute("role", "img");
  figure.append(svg);
  const legend = figure.createEl("figcaption", { cls: "openui-chart-legend" });
  const details = node.el.createEl("details", { cls: "openui-chart-data" });
  details.createEl("summary", { text: "Chart data" });
  const table = details.createDiv("openui-table-scroll").createEl("table", { cls: "openui-table" });
  let headings: string[] = [];
  let rows: string[][] = [];
  let dirty = true;
  const showData = () => {
    if (!details.open || !dirty) return;
    dirty = false;
    table.empty();
    const head = table.createEl("thead").createEl("tr");
    headings.forEach((heading) => head.createEl("th", { text: heading, attr: { scope: "col" } }));
    const body = table.createEl("tbody");
    for (const values of rows) {
      const tr = body.createEl("tr");
      values.forEach((value) => tr.createEl("td", { text: value }));
    }
  };
  node.on(details, "toggle", showData);
  const component = node.el.dataset.component!;
  let previous = "";
  let retained = new Map<string, SVGElement>();

  return (props) => {
    const signature = JSON.stringify(props);
    if (signature === previous) return;
    previous = signature;
    const compact = component === "SingleStackedBarChart";
    const requestedHeight = number(props.height);
    const height = compact ? 102 : Math.max(180, Math.min(480, requestedHeight > 0 ? requestedHeight : 280));
    const oneDimensional = ["PieChart", "RadialChart", "SingleStackedBarChart"].includes(component);
    const series = readSeries(props);
    const labels = oneDimensional ? array(props.labels).map(text) : component === "ScatterChart"
      ? elements(props.datasets).map(({ props }) => text(props.name)) : series.map(({ name }) => name);
    const data = oneDimensional ? array(props.values).map(text).join(", ") : component === "ScatterChart"
      ? elements(props.datasets).map(({ props }) => text(props.name) + ": " + elements(props.points)
        .map(({ props }) => "(" + text(props.x) + ", " + text(props.y) + ")").join(", ")).join("; ")
      : series.map(({ name, values }) => name + ": " + values.join(", ")).join("; ");
    if (component === "ScatterChart") {
      headings = ["Series", text(props.xLabel) || "X", text(props.yLabel) || "Y", "Size"];
      rows = elements(props.datasets).flatMap(({ props }) => elements(props.points)
        .map((point) => [text(props.name), text(point.props.x), text(point.props.y), text(point.props.z)]));
    } else if (oneDimensional) {
      headings = ["Category", "Value"];
      const values = array(props.values);
      rows = values.map((value, index) => [labels[index] || String(index + 1), text(value)]);
    } else {
      headings = [text(props.xLabel) || "Category", ...labels];
      const categories = array(props.labels);
      const count = Math.max(categories.length, ...series.map(({ values }) => values.length));
      rows = Array.from({ length: count }, (_, index) => [
        text(categories[index]) || String(index + 1), ...series.map(({ values }) => text(values[index])),
      ]);
    }
    dirty = true;
    details.hidden = !rows.length;
    showData();
    attr(svg, "viewBox", "0 0 " + WIDTH + " " + height);
    attr(svg, "height", requestedHeight > 0 ? String(requestedHeight) : null);
    attr(svg, "aria-label", component.replace(/([a-z])([A-Z])/g, "$1 $2") + (data ? ". " + data : ""));
    const marks = oneDimensional ? composition(component, props, height)
      : component === "RadarChart" ? radar(props, height)
        : component === "ScatterChart" ? scatter(props, height)
          : cartesian(component, props, height);

    const next = new Map<string, SVGElement>();
    for (const item of marks) {
      const el = retained.get(item.key) ?? doc.createElementNS(SVG, item.tag);
      for (const [key, value] of Object.entries(item.attrs)) attr(el, key, String(value));
      if (item.label !== undefined && el.textContent !== item.label) el.textContent = item.label;
      if (item.title !== undefined) {
        const title = el.firstElementChild ?? doc.createElementNS(SVG, "title");
        if (!title.parentNode) el.append(title);
        if (title.textContent !== item.title) title.textContent = item.title;
      }
      next.set(item.key, el);
    }
    for (const [key, el] of retained) if (!next.has(key)) el.remove();
    let cursor = svg.firstElementChild;
    for (const el of next.values()) {
      if (cursor === el) cursor = cursor.nextElementSibling;
      else svg.insertBefore(el, cursor);
    }
    retained = next;
    labels.forEach((item, index) => {
      let entry = legend.children[index] as HTMLElement | undefined;
      if (!entry) {
        entry = legend.createSpan();
        entry.dataset.series = String(index % COLORS);
      }
      setText(entry, item);
    });
    while (legend.children.length > labels.length) legend.lastElementChild?.remove();
    legend.hidden = labels.length === 0;
  };
};

export const chartDatum: Builder = (node) => {
  const label = node.el.createEl("span");
  const contents = node.el.createDiv();
  return (props, scope) => {
    setText(label, props.category ?? props.name);
    node.slot(contents, props.points ?? props.values ?? props.value ?? [props.x, props.y, props.z], scope);
  };
};
