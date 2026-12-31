// Until existing records have been migrated, read both date-time strings
// and Unix timestamps in milliseconds.
export const timestampSchema = {
  type: ["string", "number"],
  format: "date-time",
} as const;

export type Timestamp = string | number;

export function milliseconds(time: Timestamp) {
  return typeof time === "number" ? time : Date.parse(time);
}

export function isTimestamp(time: unknown): time is Timestamp {
  return (typeof time === "string" || typeof time === "number") &&
    Number.isFinite(milliseconds(time));
}
