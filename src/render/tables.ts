import { ButtonComponent, DropdownComponent, TextComponent } from "obsidian";
import { array, attr, elements, KeyedList, record, setText, text, type Builder, type Props, type Scope } from "./dom";
import { selectOptions, setInputValue } from "./forms";

interface Column { key: string; label: string; type: string; options: [string, string][]; width: number | null; }
interface TableRow { id: string; values: unknown[]; }

function tableElements(host: HTMLElement) {
  const scroll = host.createDiv("openui-table-scroll");
  const table = scroll.createEl("table", { cls: "openui-table" });
  const headings = table.createEl("thead").createEl("tr");
  const columns = new KeyedList(headings, (column: Column) => column.key, () => {
    const el = headings.ownerDocument.createElement("th");
    el.scope = "col";
    return { el, update(column) {
      setText(el, column.label);
      el.style.width = column.width === null ? "" : column.width + "px";
    } };
  });
  return { table, columns, body: table.createEl("tbody") };
}

export const table: Builder = (node) => {
  const { columns, body } = tableElements(node.el);
  const navigation = node.el.createDiv("openui-table-pages");
  const previous = new ButtonComponent(navigation).setIcon("chevron-left").buttonEl;
  const status = navigation.createSpan({ attr: { "aria-live": "polite" } });
  const next = new ButtonComponent(navigation).setIcon("chevron-right").buttonEl;
  previous.type = next.type = "button";
  attr(previous, "aria-label", "Previous page");
  attr(next, "aria-label", "Next page");
  const pageSize = 10;
  let page = 0;
  let rowCount = 0;
  let data: unknown[][] = [];
  let col: Column[] = [];
  let scope: Scope = {};
  const rows = new KeyedList(body, (row: TableRow) => row.id, () => {
    const el = body.ownerDocument.createElement("tr");
    const cells = new KeyedList(el, (item: { column: Column; value: unknown }) => item.column.key, () => {
      const td = el.ownerDocument.createElement("td");
      return { el: td, update({ column, value }) {
        td.classList.toggle("openui-numeric", column.type === "number");
        td.classList.toggle("openui-action-cell", column.type === "action");
        node.slot(td, value, scope);
      }, dispose: () => node.disposeSlot(td) };
    });
    return { el, update(row) {
      cells.update(col.map((column, index) => ({ column, value: row.values[index] })));
    }, dispose: () => cells.dispose() };
  });
  const showPage = () => {
    const pageCount = Math.ceil(rowCount / pageSize);
    page = Math.max(0, Math.min(page, pageCount - 1));
    const start = page * pageSize;
    rows.update(Array.from({ length: Math.min(pageSize, rowCount - start) }, (_, offset) => {
      const index = start + offset;
      return { id: String(index), values: data.map((column) => column[index]) };
    }));
    navigation.hidden = pageCount <= 1;
    const focused = node.host.document.activeElement;
    attr(previous, "disabled", page === 0 ? "" : null);
    attr(next, "disabled", page >= pageCount - 1 ? "" : null);
    setText(status, pageCount > 1 ? (page + 1) + " / " + pageCount : "");
    if (next.disabled && focused === next && !previous.disabled) previous.focus();
    if (previous.disabled && focused === previous && !next.disabled) next.focus();
  };
  node.on(previous, "click", () => { page--; showPage(); });
  node.on(next, "click", () => { page++; showPage(); });
  node.cleanup(() => { columns.dispose(); rows.dispose(); });
  return (props, currentScope) => {
    scope = currentScope;
    const values = elements(props.columns);
    col = values.map(({ componentId, props }, index) => ({
      key: componentId ?? String(index), label: text(props.label), type: text(props.type), options: [], width: null,
    }));
    columns.update(col);
    data = values.map(({ props }) => array(props.data));
    rowCount = data.reduce((max, values) => Math.max(max, values.length), 0);
    showPage();
  };
};

export const editableTable: Builder = (node) => {
  const { table, columns, body } = tableElements(node.el);
  const actions = node.el.createDiv("openui-buttons");
  const reset = new ButtonComponent(actions).setButtonText("Reset");
  const save = new ButtonComponent(actions).setButtonText("Save changes").setCta();
  reset.buttonEl.type = save.buttonEl.type = "button";
  const status = actions.createSpan({ attr: { "aria-live": "polite" } });
  let name = "";
  let col: Column[] = [];
  let data: TableRow[] = [];
  const drafts = new Map<string, Map<string, unknown>>();

  function updateActions() {
    const changes = Array.from(drafts.values()).reduce((count, row) => count + row.size, 0);
    setText(status, changes ? changes + (changes === 1 ? " changed cell" : " changed cells") : "");
    if (reset.buttonEl.disabled !== (changes === 0)) reset.setDisabled(changes === 0);
    const disabled = changes === 0 || node.host.view.isStreaming;
    if (save.buttonEl.disabled !== disabled) save.setDisabled(disabled);
  }

  const rows = new KeyedList(body, (row: TableRow) => row.id, () => {
    const el = body.ownerDocument.createElement("tr");
    type Cell = { row: TableRow; column: Column; index: number };
    const cells = new KeyedList(el, ({ column }: Cell) => JSON.stringify([column.key, column.type]), ({ column }) => {
      const td = el.ownerDocument.createElement("td");
      const control = column.type === "select" ? new DropdownComponent(td) : new TextComponent(td);
      const input = control instanceof DropdownComponent ? control.selectEl : control.inputEl;
      if (input instanceof HTMLInputElement) {
        input.type = { number: "number", "date-single": "date", url: "url" }[column.type] ?? "text";
      }
      let current: Cell;
      control.onChange((value) => {
        const { row, column, index } = current;
        const parsed = column.type === "number" && value && Number.isFinite(Number(value)) ? Number(value) : value;
        const draft = drafts.get(row.id) ?? new Map<string, unknown>();
        if (Object.is(parsed, row.values[index]) || (parsed === "" && row.values[index] == null)) draft.delete(column.key);
        else draft.set(column.key, parsed);
        if (draft.size) drafts.set(row.id, draft);
        else drafts.delete(row.id);
        updateActions();
      });
      return {
        el: td,
        update(cell) {
          current = cell;
          const { row, column, index } = cell;
          attr(input, "aria-label", (column.label || "Column " + (index + 1)) + ", " + row.id);
          if (input instanceof HTMLSelectElement) {
            const choices: [string, string][] = [["", ""], ...column.options];
            selectOptions(input, choices);
          }
          setInputValue(input, drafts.get(row.id)?.get(column.key) ?? row.values[index]);
        },
      };
    });
    return { el, update(row) {
      cells.update(col.map((column, index) => ({ row, column, index })));
    }, dispose: () => cells.dispose() };
  });

  reset.onClick(() => {
    drafts.clear();
    rows.update(data);
    updateActions();
  });
  save.onClick(() => {
    const view = node.host.view;
    if (view.isStreaming || !drafts.size) return;
    const result = data.map(({ id, values }) => ({
      id, values: col.map(({ key }, index) => drafts.get(id)?.get(key) ?? values[index] ?? ""),
    }));
    drafts.clear();
    data = result;
    view.setFieldValue(name, "EditableTable", name, result);
    void view.triggerAction("Save Changes", name);
    updateActions();
  });
  node.cleanup(() => { columns.dispose(); rows.dispose(); });
  return (props) => {
    const nextName = text(props.name) || "Editable table";
    if (name !== nextName) drafts.clear();
    name = nextName;
    attr(table, "aria-label", name);
    col = array(props.columns).map((value, index) => {
      const column = record(value);
      return {
        key: text(column.key) || String(index), type: text(column.type),
        label: text(column.header ?? column.key),
        options: array(column.options).map((value) => [text(record(value).value), text(record(value).label)]),
        width: typeof column.width === "number" && Number.isFinite(column.width) && column.width > 0 ? column.width : null,
      };
    });
    data = array(node.host.view.getFieldValue(name, name) ?? props.data).map((value, index) => {
      const row = record(value);
      return { id: text(row.id) || String(index + 1), values: array(row.values) };
    });
    const rowIds = new Set(data.map(({ id }) => id));
    const columnKeys = new Set(col.map(({ key }) => key));
    for (const [id, draft] of drafts) {
      for (const key of draft.keys()) if (!columnKeys.has(key)) draft.delete(key);
      if (!rowIds.has(id) || !draft.size) drafts.delete(id);
    }
    columns.update(col);
    rows.update(data);
    updateActions();
  };
};

export const column: Builder = (node) => {
  const label = node.el.createEl("strong");
  const content = node.el.createDiv();
  return (props, scope) => {
    setText(label, props.label);
    node.slot(content, props.data, scope);
  };
};
