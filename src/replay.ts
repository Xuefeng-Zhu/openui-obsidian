import { Modal, Setting, type App } from "obsidian";
import tasks from "../examples/task-dashboard.openui?raw";
import books from "../examples/reading-list.openui?raw";
import projects from "../examples/project-tracker.openui?raw";
import tags from "../examples/tag-explorer.openui?raw";
import metadata from "../examples/recordings.json";

export const replayLabel = "Replay — recorded stream, no model call";

const sources: Record<string, string> = {
  "task-dashboard": tasks,
  "reading-list": books,
  "project-tracker": projects,
  "tag-explorer": tags,
};
export const recordings = metadata.map((entry) => ({ ...entry, source: sources[entry.id] }));
export type Recording = (typeof recordings)[number];

export async function* replay(recording: Recording, signal: AbortSignal) {
  let offset = 0;
  for (const [delay, length] of recording.frames) {
    if (signal.aborted) return;
    if (delay) await waitForFrame(delay, signal);
    if (signal.aborted) return;
    const chunk = recording.source.slice(offset, offset + length);
    if (!chunk) return;
    yield chunk;
    offset += length;
  }
  if (offset < recording.source.length && !signal.aborted) yield recording.source.slice(offset);
}

function waitForFrame(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export class ReplayGallery extends Modal {
  constructor(app: App, private readonly play: (recording: Recording) => void) { super(app); }

  onOpen() {
    this.setTitle("OpenUI replay gallery");
    this.contentEl.createEl("p", { cls: "openui-replay-banner", text: replayLabel });
    for (const recording of recordings) {
      new Setting(this.contentEl).setName(recording.title).setDesc(recording.description)
        .addButton((button) => button.setButtonText("Play").setTooltip("Replay " + recording.title).onClick(() => {
          this.close();
          this.play(recording);
        }));
    }
  }

  onClose() { this.contentEl.empty(); }
}
