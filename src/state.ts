type BlockState = Record<string, unknown>;
type StateWriter = (data: unknown) => Promise<void>;

function isRecord(value: unknown): value is BlockState {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function bindings(state: BlockState) {
  return Object.fromEntries(Object.entries(state).filter(([key]) => key.startsWith("$")));
}

export class BlockStateStore {
  private readonly entries = new Map<string, Map<string, BlockState>>();
  private writes = Promise.resolve();

  constructor(saved: unknown, private readonly write: StateWriter, private readonly onError: () => void) {
    if (!isRecord(saved) || saved.version !== 1 || !isRecord(saved.files)) return;
    for (const [path, blocks] of Object.entries(saved.files)) {
      if (!isRecord(blocks)) continue;
      const state = new Map<string, BlockState>();
      for (const [key, values] of Object.entries(blocks)) if (isRecord(values)) state.set(key, bindings(values));
      if (state.size) this.entries.set(path, state);
    }
  }

  get(path: string, key: string) { return this.entries.get(path)?.get(key); }

  set(path: string, key: string, state: BlockState) {
    const values = bindings(state);
    const previous = this.get(path, key) ?? {};
    if (JSON.stringify(previous) === JSON.stringify(values)) return;
    const blocks = this.entries.get(path) ?? new Map<string, BlockState>();
    if (Object.keys(values).length) blocks.set(key, values);
    else blocks.delete(key);
    if (blocks.size) this.entries.set(path, blocks);
    else this.entries.delete(path);
    this.save();
  }

  reset(path: string) {
    if (this.entries.delete(path)) this.save();
  }

  private save() {
    const files = Object.fromEntries(Array.from(this.entries, ([file, blocks]) => [file, Object.fromEntries(blocks)]));
    const snapshot = { version: 1, files };
    this.writes = this.writes.then(() => this.write(snapshot)).catch(this.onError);
  }
}

export function sourceHash(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
