import { Text } from "@codemirror/state";
import { markdownFences, openUIFenceTags, replayFenceTag } from "./fence";

type BlockState = Record<string, unknown>;
type StoredBlockState = { version: 1; files: Record<string, Record<string, BlockState>> };
type StateWriter = (data: StoredBlockState) => void;

function isRecord(value: unknown): value is BlockState {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function bindings(state: BlockState) {
  return Object.fromEntries(Object.entries(state).filter(([key]) => key.startsWith("$")));
}

export class BlockStateStore {
  private readonly entries = new Map<string, Map<string, BlockState>>();

  constructor(saved: unknown, private readonly write: StateWriter) {
    if (!isRecord(saved) || saved.version !== 1 || !isRecord(saved.files)) return;
    for (const [path, blocks] of Object.entries(saved.files)) {
      if (!isRecord(blocks)) continue;
      const state = new Map<string, BlockState>();
      for (const [key, values] of Object.entries(blocks)) if (isRecord(values)) state.set(key, bindings(values));
      if (state.size) this.entries.set(path, state);
    }
  }

  get(path: string, key: string, legacyKey?: string) {
    const blocks = this.entries.get(path);
    const latest = blocks?.get(key);
    if (latest || !blocks || legacyKey === undefined) return latest;
    const legacy = blocks.get(legacyKey);
    if (legacy) {
      blocks.delete(legacyKey);
      blocks.set(key, legacy);
      this.write(this.snapshot());
    }
    return legacy;
  }

  set(path: string, key: string, state: BlockState) {
    const values = bindings(state);
    const previous = this.get(path, key) ?? {};
    if (JSON.stringify(previous) === JSON.stringify(values)) return;
    const blocks = this.entries.get(path) ?? new Map<string, BlockState>();
    if (Object.keys(values).length) blocks.set(key, values);
    else blocks.delete(key);
    if (blocks.size) this.entries.set(path, blocks);
    else this.entries.delete(path);
    this.write(this.snapshot());
  }

  reset(path: string) {
    if (this.entries.delete(path)) this.write(this.snapshot());
  }

  rename(from: string, to: string) {
    if (from === to) return;
    const blocks = this.entries.get(from);
    if (!blocks && !this.entries.has(to)) return;
    this.entries.delete(from);
    if (blocks) this.entries.set(to, blocks);
    else this.entries.delete(to);
    this.write(this.snapshot());
  }

  snapshot(): StoredBlockState {
    const files = Object.fromEntries(Array.from(this.entries, ([file, blocks]) => [file, Object.fromEntries(blocks)]));
    return { version: 1, files };
  }
}

export function indexBlockStateKeys(note: string) {
  const counts = new Map<string, number>();
  const keys = new Map<number, { key: string; source: string; replay: boolean }>();
  for (const fence of markdownFences(Text.of(note.split(/\r?\n/)))) {
    const replay = fence.tag === replayFenceTag;
    if (!replay && !openUIFenceTags.some((tag) => tag === fence.tag)) continue;
    const source = fence.source.trim();
    const prefix = (replay ? "replay:" : "fence:") + sourceHash(source);
    const occurrence = counts.get(prefix) ?? 0;
    counts.set(prefix, occurrence + 1);
    keys.set(fence.line, { key: prefix + ":" + occurrence, source, replay });
  }
  return keys;
}

export function sourceHash(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
