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
    this.write(this.snapshot());
  }

  reset(path: string) {
    if (this.entries.delete(path)) this.write(this.snapshot());
  }

  snapshot(): StoredBlockState {
    const files = Object.fromEntries(Array.from(this.entries, ([file, blocks]) => [file, Object.fromEntries(blocks)]));
    return { version: 1, files };
  }
}

export function sourceHash(source: string) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
