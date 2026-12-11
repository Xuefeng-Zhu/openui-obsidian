import { Modal, Setting, type App } from "obsidian";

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
