import type { GraffitiObject, GraffitiObjectBase, JSONSchema } from "@graffiti-garden/api";
import { isTimestamp, timestampSchema } from "./timestamps";

/** Guarded decisions need confirmation; records predating provenance still work. */
export const confirmationSchema = {
  anyOf: [
    { properties: { "confirm with guard": { const: true } }, required: ["confirm with guard"] },
    { not: { required: ["via site"] } },
  ],
} as const satisfies JSONSchema;

/** Match the discovery rule when narrowing mixed results or reading records directly. */
export function isConfirmedOrLegacy(value: Record<string, unknown>) {
  return value["confirm with guard"] === true || !Object.hasOwn(value, "via site");
}

export function protectionSchema(siteName: string) {
  return {
    properties: {
      value: {
        type: "object",
        allOf: [confirmationSchema],
        properties: {
          "site name": { const: siteName },
          time: timestampSchema,
        },
        required: ["site name", "time"],
        anyOf: [
          {
            properties: { action: { const: "Protect site" } },
            required: ["action"],
          },
          {
            properties: {
              action: { const: "Remove site protection" },
              "protection removed": { type: "string" },
            },
            required: ["action", "protection removed"],
          },
        ],
      },
    },
    required: ["value"],
  } as const satisfies JSONSchema;
}

export type ProtectionSchema = ReturnType<typeof protectionSchema>;
export type ProtectionObject = GraffitiObject<ProtectionSchema>;

export function trustSchema(actor?: string) {
  return {
    properties: {
      value: {
        type: "object",
        allOf: [confirmationSchema],
        properties: {
          activity: { const: "Trust" },
          account: { type: "string" },
          time: timestampSchema,
        },
        required: ["activity", "account", "time"],
      },
      ...(actor !== undefined ? { actor: { const: actor } } : {}),
    },
    required: ["value"],
  } as const satisfies JSONSchema;
}

export type TrustSchema = ReturnType<typeof trustSchema>;
export type TrustObject = GraffitiObject<TrustSchema>;

/** Narrow results from a site-state union query. */
export function isProtectionObject(object: GraffitiObjectBase): object is ProtectionObject {
  const value = object.value as Record<string, unknown>;
  return (
    isConfirmedOrLegacy(value) &&
    typeof value["site name"] === "string" &&
    isTimestamp(value.time) &&
    (value.action === "Protect site" ||
      (value.action === "Remove site protection" &&
        typeof value["protection removed"] === "string"))
  );
}
