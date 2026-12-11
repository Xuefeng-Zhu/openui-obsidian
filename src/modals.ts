import { Modal, Notice, Setting, type App } from "obsidian";

export class ConfirmWriteModal extends Modal {
  private accepted = false;

  constructor(
    app: App,
    private readonly operation: string,
    private readonly path: string,
    private readonly finish: (accepted: boolean) => void,
  ) { super(app); }

  onOpen() {
    this.setTitle(this.operation);
    this.contentEl.createEl("p", { text: this.path });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText("Confirm write").setWarning().onClick(() => {
        this.accepted = true;
        this.close();
      }));
  }

  onClose() {
    this.contentEl.empty();
    this.finish(this.accepted);
  }
}

export class PromptModal extends Modal {
  constructor(
    app: App,
    private readonly submit: (prompt: string) => void,
    private readonly labels = { title: "Ask into current note", input: "Prompt", submit: "Ask" },
  ) { super(app); }

  onOpen() {
    this.setTitle(this.labels.title);
    const input = this.contentEl.createDiv("openui-prompt");
    let prompt = "";
    const run = (event?: KeyboardEvent) => {
      if (event && (event.key !== "Enter" || (!event.ctrlKey && !event.metaKey))) return;
      if (!prompt.trim()) return;
      event?.preventDefault();
      this.close();
      this.submit(prompt.trim());
    };
    new Setting(input).setName(this.labels.input).addTextArea((field) => {
      field.inputEl.setAttribute("aria-label", this.labels.input);
      field.inputEl.addEventListener("keydown", run);
      field.onChange((value) => { prompt = value; });
      field.inputEl.focus();
    });
    new Setting(this.contentEl)
      .addButton((button) => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((button) => button.setButtonText(this.labels.submit).setCta().onClick(() => run()));
  }

  onClose() { this.contentEl.empty(); }
}

export class SystemPromptModal extends Modal {
  private source?: HTMLTextAreaElement;

  constructor(app: App, private readonly prompt: () => string) { super(app); }

  onOpen() {
    this.setTitle("OpenUI system prompt");
    const source = this.source = this.contentEl.createEl("textarea", {
      cls: "openui-prompt-source", attr: { "aria-label": "System prompt" },
    });
    source.readOnly = true;
    this.refresh();
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Copy prompt")
      .onClick(() => copyText(source.value, "System prompt copied.")));
  }

  refresh() {
    if (this.source) this.source.value = this.prompt();
  }

  onClose() {
    this.source = undefined;
    this.contentEl.empty();
  }
}

export async function copyText(source: string, success: string) {
  try {
    await navigator.clipboard.writeText(source);
    new Notice(success);
  } catch {
    new Notice("OpenUI could not access the clipboard.");
  }
}
