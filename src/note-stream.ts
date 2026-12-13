import { EditorSelection, Transaction, type ChangeDesc } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { editorInfoField, Notice, type Editor, type MarkdownFileInfo } from "obsidian";
import { mergeGeneratedPatch, mergeStatements } from "./core/patch";
import { fenceFor, fencePadding, findOpenUIFence, type OpenUIFence } from "./fence";
import { IncompleteCompletion, safeErrorMessage } from "./llm";
import { streamInBatches } from "./stream";
import type OpenUIPlugin from "./main";

export interface NoteDraft {
  path: string;
  line: number;
  source: string;
  finalKey?: string;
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

interface EditTarget extends OpenUIFence {
  editor: EditorView;
  note: MarkdownFileInfo;
  file: NonNullable<MarkdownFileInfo["file"]>;
  text: string;
}

export class NoteStreams {
  private active?: DraftRange;
  private finishing?: NoteDraft;
  private edit?: { target: EditTarget; controller: AbortController };
  private readonly editors = new Set<EditorView>();
  readonly extension = this.listenToEditors();

  constructor(
    private readonly plugin: OpenUIPlugin,
    private readonly refresh: (draft: NoteDraft, streaming: boolean, publish: boolean) => void,
  ) {}

  get draft(): NoteDraft | undefined { return this.active ?? this.finishing; }
  get running() { return !!(this.active || this.edit); }

  hasEditor(path: string) {
    return [...this.editors].some(view => view.state.field(editorInfoField, false)?.file?.path === path);
  }

  private editorView(editor: Editor) {
    return [...this.editors].find((view) => view.state.field(editorInfoField, false)?.editor === editor);
  }

  canStart(editor: Editor, note: MarkdownFileInfo) {
    return !this.running && !!note.file && !!this.editorView(editor);
  }

  editTarget(editor: Editor, note: MarkdownFileInfo): EditTarget | undefined {
    const view = this.editorView(editor);
    if (this.running || !view || view.state.readOnly || !note.file) return;
    const fence = findOpenUIFence(view.state.doc, view.state.selection.main.head);
    if (fence) return { ...fence, editor: view, note, file: note.file, text: view.state.doc.sliceString(fence.from, fence.to) };
  }

  applyPatch(target: EditTarget, patch: string, generated = false) {
    const { editor, from, to, note, file } = target;
    if (!this.editors.has(editor) || editor.state.readOnly || note.file !== file ||
      editor.state.doc.sliceString(from, to) !== target.text) {
      new Notice("The OpenUI block changed before the patch could be applied.");
      return;
    }
    let source: string;
    if (generated) {
      const result = mergeGeneratedPatch(target.source, patch, (text) => this.plugin.parseProgram(text));
      if (result.error !== undefined) throw new IncompleteCompletion("stop", result.error);
      source = result.source;
    } else source = mergeStatements(target.source, patch);
    if (source === target.source) return;
    const fence = fenceFor(source, "", "", target.tag).text;
    const line = editor.state.doc.lineAt(from).number - 1;
    editor.dispatch({
      changes: { from, to, insert: fence },
      selection: EditorSelection.cursor(from + fence.length + (to < editor.state.doc.length ? 1 : 0)),
      annotations: [isolateHistory.of("full"), Transaction.userEvent.of("input.openui.patch")],
    });
    this.refresh({ path: file.path, line, source }, false, true);
  }

  async streamPatch(target: EditTarget, prompt: string) {
    if (this.running || !this.editors.has(target.editor) || target.note.file !== target.file ||
      target.editor.state.doc.sliceString(target.from, target.to) !== target.text) {
      new Notice("The OpenUI block changed before the patch request started.");
      return;
    }
    const controller = new AbortController();
    const edit = this.edit = { target, controller };
    let patch = "";
    try {
      for await (const token of this.plugin.complete([
        { role: "user", content: "Here is the current OpenUI program from my note." },
        { role: "assistant", content: target.source },
        { role: "user", content: prompt },
      ], controller.signal, true)) patch += token;
      if (!controller.signal.aborted && this.edit === edit) {
        this.edit = undefined;
        if (!patch.trim()) throw new Error("The response contained no OpenUI patch.");
        this.applyPatch(target, patch, true);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof IncompleteCompletion) {
          this.offerRetry(target.editor.dom.ownerDocument, "edit", error, () => {
            void this.streamPatch(target, prompt);
          });
        } else new Notice("OpenUI patch request failed. " + safeErrorMessage(error, this.plugin.settings.apiKey));
      }
    } finally {
      if (this.edit === edit) this.edit = undefined;
    }
  }

  async start(editor: Editor, note: MarkdownFileInfo, prompt: string) {
    const view = this.editorView(editor);
    const file = note.file;
    const path = file?.path;
    if (this.running || !path || !view || view.state.readOnly) {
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
    let commit = true;
    try {
      view.dispatch({
        changes: { from, insert: fence.text },
        annotations: draftAnnotations,
        // Live Preview can render the widget as soon as the caret leaves its lines.
        selection: EditorSelection.cursor(from + fence.text.length),
      });
      await streamInBatches(this.plugin.complete([{ role: "user", content: prompt }], signal),
        draft.controller, settings.renderThrottleMs, (chunk) => this.append(draft, chunk));
      if (!signal.aborted) {
        if (!draft.source.trim()) throw new Error("The response contained no OpenUI source.");
        this.checkCompletion(draft.source);
      }
    } catch (error) {
      if (this.active === draft && (!signal.aborted || signal.reason !== error)) {
        if (error instanceof IncompleteCompletion) {
          commit = false;
          this.offerRetry(view.dom.ownerDocument, "note response", error, () => {
            if (note.file === file) void this.start(editor, note, prompt);
          });
        } else new Notice("OpenUI note stream failed. " + safeErrorMessage(error, settings.apiKey));
      }
    } finally {
      if (this.active === draft) this.finish(draft, commit);
    }
  }

  private checkCompletion(source: string) {
    if (this.plugin.isIncomplete(source)) throw new IncompleteCompletion("stop", "unfinished statement");
  }

  private offerRetry(doc: Document, operation: string, error: IncompleteCompletion, retry: () => void) {
    const message = doc.createDocumentFragment();
    message.append("OpenUI " + operation + " incomplete (" + error.message + "). ");
    const button = doc.createElement("button");
    button.textContent = "Retry";
    message.append(button);
    const notice = new Notice(message, 10000);
    button.addEventListener("click", () => {
      notice.hide();
      if (this.editors.size) retry();
    }, { once: true });
  }

  cancel(finalize = false) {
    if (this.edit) {
      this.edit.controller.abort();
      this.edit = undefined;
      return true;
    }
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

  private finish(draft: DraftRange, commit = true) {
    this.active = undefined;
    const { editor, from, fence } = draft;
    if (!this.isCurrent(draft)) {
      this.refresh(draft, false, false);
      return;
    }
    // The final undo-group dispatch can itself unload and recreate the
    // preview. Keep the draft addressable without tracking it as a user edit.
    this.finishing = draft;
    try {
      const before = editor.state;
      const remove = before.update({
        changes: { from, to: from + fence.text.length },
        annotations: Transaction.addToHistory.of(false),
      });
      // Both transactions are applied in one view update. The second records the
      // completed fence as a single insertion in Obsidian's CodeMirror history.
      if (commit && draft.source.trim()) {
        const insert = remove.state.update({
          changes: { from, insert: fence.text }, selection: before.selection,
          annotations: Transaction.userEvent.of("openui"),
        });
        editor.dispatch([remove, insert]);
      } else editor.dispatch(remove);
    } catch {
      new Notice("OpenUI could not group the streamed block into one undo step.");
    } finally {
      this.finishing = undefined;
      if (commit) {
        draft.finalKey = this.plugin.blockKeys(editor.state.doc.toString()).get(draft.line)?.key;
        this.refresh(draft, false, true);
      } else this.refresh(draft, false, false);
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

  private trackPatch(update: ViewUpdate) {
    const edit = this.edit;
    if (!edit || edit.target.editor !== update.view || !update.docChanged) return;
    const { target } = edit;
    if (touches(update.changes, target.from, target.to)) {
      this.cancel();
      new Notice("OpenUI stopped editing because the target block changed.");
      return;
    }
    target.from = update.changes.mapPos(target.from, 1);
    target.to = update.changes.mapPos(target.to, -1);
  }

  private listenToEditors() {
    const manager = this;
    return ViewPlugin.fromClass(class {
      constructor(private readonly view: EditorView) { manager.editors.add(view); }

      update(update: ViewUpdate) {
        if (!update.docChanged || update.transactions.every((transaction) => transaction.isUserEvent("openui.draft"))) return;
        manager.trackPatch(update);
        const draft = manager.active;
        const path = this.view.state.field(editorInfoField, false)?.file?.path;
        if (!draft || draft.editor !== this.view) {
          if (path) manager.plugin.syncEditor(path, update);
          return;
        }

        const to = draft.from + draft.fence.text.length;
        if (touches(update.changes, draft.from, to)) {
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
        const path = this.view.state.field(editorInfoField, false)?.file?.path;
        if (path && !manager.hasEditor(path)) manager.plugin.clearPreviewState(path);
        if (manager.active?.editor === this.view) manager.interrupt(manager.active);
        if (manager.edit?.target.editor === this.view) manager.cancel();
      }
    });
  }
}

function touches(changes: ChangeDesc, start: number, end: number) {
  let intersects = false;
  changes.iterChangedRanges((from, to) => { intersects ||= from < end && to > start; });
  return intersects;
}
