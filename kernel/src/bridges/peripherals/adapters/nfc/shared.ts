export type TagRecord = {
  id: string | null;
  recordType: string;
  mediaType: string | null;
  encoding: string | null;
  lang: string | null;
  data: DataView | null;
  children?: TagRecord[] | null;
};
export type TagUpdate = { type: "ready" | "readingerror" } |
  { type: "reading"; serialNumber: string; records: TagRecord[] };

export type NativeRecord = TagRecord & { toRecords(): NativeRecord[] | null };
export type NativeReader = EventTarget & {
  scan(options: { signal: AbortSignal }): Promise<void>;
  write(message: unknown, options: { signal: AbortSignal; overwrite: boolean }): Promise<void>;
  makeReadOnly?(options: { signal: AbortSignal }): Promise<void>;
};
