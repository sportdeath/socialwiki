export type SerializedError = { name: string; message: string; constraint?: string };

// DOMException fields and OverconstrainedError.constraint can be lost in structured clones.
export function serializeError(error: unknown): SerializedError {
  const value = error as Partial<SerializedError> | null;
  return { name: value?.name || "NotReadableError", message: value?.message || "Device request failed.",
    ...(typeof value?.constraint === "string" ? { constraint: value.constraint } : {}) };
}

export function restoreError({ name, message, constraint }: SerializedError): Error {
  if (name === "TypeError") return new TypeError(message);
  if (name === "RangeError") return new RangeError(message);
  if (name === "OverconstrainedError" && globalThis.OverconstrainedError?.prototype instanceof DOMException) {
    return new OverconstrainedError(constraint ?? "", message);
  }
  const result = new DOMException(message, name);
  if (constraint !== undefined) Object.defineProperty(result, "constraint", { value: constraint });
  return result;
}
