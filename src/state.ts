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

  get(path: string, key: string, legacyKeys: readonly string[] = []) {
    const blocks = this.entries.get(path);
    const latest = blocks?.get(key);
    if (latest || !blocks) return latest;
    for (const legacyKey of legacyKeys) {
      const legacy = blocks.get(legacyKey);
      if (!legacy) continue;
      blocks.delete(legacyKey);
      blocks.set(key, legacy);
      this.write(this.snapshot());
      return legacy;
    }
  }

  has(path: string) { return this.entries.has(path); }

  remap(path: string, keys: ReadonlyMap<string, string>) {
    const blocks = this.entries.get(path);
    if (!blocks) return;
    const moves = Array.from(keys, ([from, to]) => ({ from, to, state: blocks.get(from) }));
    if (!moves.some(({ to, state }) => state || blocks.has(to))) return;
    // A later identical fence can take the edited fence's old occurrence key.
    for (const { from } of moves) blocks.delete(from);
    for (const { to, state } of moves) {
      if (state) blocks.set(to, state);
      else blocks.delete(to);
    }
    if (!blocks.size) this.entries.delete(path);
    this.write(this.snapshot());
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
  const doc = Text.of(note.split(/\r?\n/));
  const counts = new Map<string, number>();
  const idCounts = new Map<string, number>();
  const candidates = new Map<number, {
    hashKey: string; source: string; replay: boolean; from: number; to: number; id?: string;
  }>();
  for (const fence of markdownFences(doc)) {
    const replay = fence.tag === replayFenceTag;
    if (!replay && !openUIFenceTags.some((tag) => tag === fence.tag)) continue;
    const source = fence.source.trim();
    const prefix = (replay ? "replay:" : "fence:") + sourceHash(source);
    const occurrence = counts.get(prefix) ?? 0;
    counts.set(prefix, occurrence + 1);
    const markerLine = doc.lineAt(fence.to).number + 1;
    const id = markerLine <= doc.lines
      ? /^ {0,3}%%[ \t]+openui-id:[ \t]+([a-zA-Z0-9_-]+)[ \t]+%%[ \t]*$/.exec(doc.line(markerLine).text)?.[1]
      : undefined;
    if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
    candidates.set(fence.line, { hashKey: prefix + ":" + occurrence, source, replay, id, from: fence.from, to: fence.to });
  }
  return new Map(Array.from(candidates, ([line, { hashKey, id, ...fence }]) => {
    const lineKey = "line:" + line;
    const identity = id && idCounts.get(id) === 1
      ? { key: "id:" + id, legacyKeys: [hashKey, lineKey] }
      : { key: hashKey, legacyKeys: [lineKey] };
    return [line, { ...identity, ...fence }];
  }));
}

export function sourceHash(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
