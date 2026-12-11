import { EditorSelection, Transaction } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { editorInfoField, Notice, type Editor, type MarkdownFileInfo } from "obsidian";
import { fenceFor, fencePadding } from "./fence";
import { safeErrorMessage } from "./llm";
import { streamInBatches } from "./stream";
import type OpenUIPlugin from "./main";

export interface NoteDraft {
  path: string;
  line: number;
  source: string;
}

const draftAnnotations = [Transaction.addToHistory.of(false), Transaction.userEvent.of("openui.draft")];

interface DraftRange extends NoteDraft {
  controller: AbortController;
  editor: EditorView;
  note: MarkdownFileInfo;
  from: number;
  prefix: string;
  suffix: string;
  fence: ReturnType<typeof fenceFor>;
  endedWithCR?: boolean;
}

export class NoteStreams {
  private active?: DraftRange;
  private readonly editors = new Set<EditorView>();
  readonly extension = this.listenToEditors();

  constructor(
    private readonly plugin: OpenUIPlugin,
    private readonly refresh: (draft: NoteDraft, streaming: boolean, publish: boolean) => void,
  ) {}

  get draft(): NoteDraft | undefined { return this.active; }

  private editorView(editor: Editor) {
    return [...this.editors].find((view) => view.state.field(editorInfoField, false)?.editor === editor);
  }

  canStart(editor: Editor, note: MarkdownFileInfo) {
    return !this.active && !!note.file && !!this.editorView(editor);
  }

  async start(editor: Editor, note: MarkdownFileInfo, prompt: string) {
    const view = this.editorView(editor);
    const path = note.file?.path;
    if (this.active || !path || !view || view.state.readOnly) {
      new Notice("Open a Markdown editor to stream an OpenUI block.");
      return;
    }

    const from = editor.posToOffset(editor.getCursor());
    const { prefix, suffix } = fencePadding(view.state.doc.toString(), from, true);
    const fence = fenceFor("", prefix, suffix);
    const draft: DraftRange = {
      path, controller: new AbortController(), editor: view, note, from, prefix, suffix, fence,
      source: "", line: view.state.doc.lineAt(from).number - 1 + (prefix ? 1 : 0),
    };
    this.active = draft;
    const { signal } = draft.controller;
    const settings = this.plugin.settings;
    try {
      view.dispatch({
        changes: { from, insert: fence.text },
        annotations: draftAnnotations,
        // Live Preview can render the widget as soon as the caret leaves its lines.
        selection: EditorSelection.cursor(from + fence.text.length),
      });
      await streamInBatches(this.plugin.complete([{ role: "user", content: prompt }], signal),
        draft.controller, settings.renderThrottleMs, (chunk) => this.append(draft, chunk));
      if (!signal.aborted && !draft.source.trim()) throw new Error("The response contained no OpenUI source.");
    } catch (error) {
      if (this.active === draft && (!signal.aborted || signal.reason !== error)) {
        new Notice("OpenUI note stream failed. " + safeErrorMessage(error, settings.apiKey));
      }
    } finally {
      if (this.active === draft) this.finish(draft);
    }
  }

  cancel(finalize = false) {
    if (!this.active) return false;
    this.active.controller.abort();
    if (finalize) this.finish(this.active);
    return true;
  }

  private append(draft: DraftRange, chunk: string) {
    if (this.active !== draft) return;
    if (!this.isCurrent(draft)) {
      this.interrupt(draft);
      return;
    }
    if (draft.endedWithCR && chunk.startsWith("\n")) chunk = chunk.slice(1);
    if (!chunk) return;
    draft.endedWithCR = chunk.endsWith("\r");
    chunk = chunk.replace(/\r\n?/g, "\n");
    const source = draft.source + chunk;
    const next = fenceFor(source, draft.prefix, draft.suffix);
    const { from, fence, editor } = draft;
    const start = from + fence.opening.length + draft.source.length;
    const changes = next.opening === fence.opening
      ? { from: start, to: start + (draft.source.endsWith("\n") ? 0 : 1), insert: chunk + (source.endsWith("\n") ? "" : "\n") }
      : { from, to: from + fence.text.length, insert: next.text };
    draft.source = source;
    draft.fence = next;
    editor.dispatch({ changes, annotations: draftAnnotations });
    this.refresh(draft, true, true);
  }

  private finish(draft: DraftRange) {
    this.active = undefined;
    const { editor, from, fence } = draft;
    if (!this.isCurrent(draft)) {
      this.refresh(draft, false, false);
      return;
    }
    try {
      const before = editor.state;
      const remove = before.update({
        changes: { from, to: from + fence.text.length },
        annotations: Transaction.addToHistory.of(false),
      });
      // Both transactions are applied in one view update. The second records the
      // completed fence as a single insertion in Obsidian's CodeMirror history.
      if (draft.source.trim()) {
        const insert = remove.state.update({
          changes: { from, insert: fence.text }, selection: before.selection,
          annotations: Transaction.userEvent.of("openui"),
        });
        editor.dispatch([remove, insert]);
      } else editor.dispatch(remove);
    } catch {
      new Notice("OpenUI could not group the streamed block into one undo step.");
    } finally {
      this.refresh(draft, false, true);
    }
  }

  private isCurrent(draft: DraftRange) {
    const { editor, from, fence, note, path } = draft;
    return this.editors.has(editor) && note.file?.path === path &&
      editor.state.doc.sliceString(from, from + fence.text.length) === fence.text;
  }

  private interrupt(draft: DraftRange) {
    this.active = undefined;
    draft.controller.abort();
    this.refresh(draft, false, false);
    new Notice("OpenUI stopped streaming because the target block or note changed.");
  }

  private listenToEditors() {
    const manager = this;
    return ViewPlugin.fromClass(class {
      constructor(private readonly view: EditorView) { manager.editors.add(view); }

      update(update: ViewUpdate) {
        const draft = manager.active;
        if (!draft || draft.editor !== this.view || !update.docChanged ||
          update.transactions.every((transaction) => transaction.isUserEvent("openui.draft"))) return;

        const to = draft.from + draft.fence.text.length;
        let touchesDraft = false;
        update.changes.iterChangedRanges((from, end) => { touchesDraft ||= from < to && end > draft.from; });
        if (touchesDraft) {
          manager.interrupt(draft);
          return;
        }
        const previousLine = draft.line;
        draft.from = update.changes.mapPos(draft.from, 1);
        draft.line = update.state.doc.lineAt(draft.from + draft.prefix.length).number - 1;
        if (previousLine !== draft.line) {
          manager.refresh({ ...draft, line: previousLine }, false, false);
          manager.refresh(draft, true, false);
        }
      }

      destroy() {
        manager.editors.delete(this.view);
        if (manager.active?.editor === this.view) manager.interrupt(manager.active);
      }
    });
  }
}
