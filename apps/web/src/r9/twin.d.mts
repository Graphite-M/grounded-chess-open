export interface R9Engine {
  command(line: string): boolean;
}

export interface R9Host {
  now(): number;
  emit(line: string): void;
}

export declare class TwinR9 {
  static load(
    wasm: BufferSource,
    tables: Uint8Array,
    host: R9Host,
  ): Promise<R9Engine>;
}
