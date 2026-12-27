import { Validator, type Schema as ValidatorSchema } from "@cfworker/json-schema";
import draft7 from "ajv/dist/refs/json-schema-draft-07.json";
import { isObject, type Schema, type ToolDescription, type Tool } from "./shared";

export function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export function jsonObject(value: unknown) {
  const copy: unknown = JSON.parse(JSON.stringify(value));
  if (!isObject(copy)) throw new TypeError("Expected a JSON object.");
  return copy;
}

let schemaCheck: Validator | undefined;
export function describe(value: unknown): ToolDescription {
  if (!isObject(value)) throw new TypeError("Invalid tool definition.");
  const {
    name,
    title = "",
    description,
    inputSchema = { type: "object", additionalProperties: false },
    outputSchema,
    annotations = {},
  } = value;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    typeof title !== "string" ||
    typeof description !== "string" ||
    !description.trim() ||
    !isObject(annotations) ||
    !isObject(inputSchema) ||
    !isObject(outputSchema)
  )
    throw new TypeError(
      "A tool needs a name, description, outputSchema and valid optional fields.",
    );
  schemaCheck ??= new Validator(draft7 as ValidatorSchema, "7");
  for (const [key, schema] of Object.entries({ inputSchema, outputSchema })) {
    if (!schemaCheck.validate(schema).valid) throw new TypeError("Invalid " + key + " definition.");
  }
  return freeze({ name, title, description, inputSchema, outputSchema, annotations });
}

// Never interpret regexps, references or executable code supplied by another
// document. The owner checks both full contracts, including advanced schemas.
const structural = new Set([
  "type",
  "enum",
  "const",
  "title",
  "description",
  "default",
  "examples",
  "required",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);
function simple(schema: unknown): boolean {
  if (typeof schema === "boolean") return true;
  return (
    isObject(schema) &&
    Object.entries(schema).every(([key, value]) => {
      if (key === "properties") return isObject(value) && Object.values(value).every(simple);
      if (key === "items" || key === "additionalProperties") return simple(value);
      return structural.has(key);
    })
  );
}
export const validator = (schema: Schema, remote = false) =>
  remote && !simple(schema) ? undefined : new Validator(jsonObject(schema), "7");

export function checkInput(
  check: Validator | undefined,
  input: unknown,
): asserts input is Record<string, unknown> {
  if (!isObject(input) || (check && !check.validate(input).valid))
    throw new TypeError("Input does not match the tool schema.");
}
export function checkOutput(check: Validator | undefined, result: unknown) {
  if (result === undefined || (check && !check.validate(result).valid))
    throw new TypeError("Result does not match the tool schema.");
}

// A misspelled keyword must not turn a selective handoff into "share everything".
let watchCheck: Validator | undefined;
export function matching(schema: Schema) {
  if (!isObject(schema)) throw new TypeError("Expected a JSON Schema for the tool.");
  if (!Object.keys(schema).length) return () => true;
  watchCheck ??= new Validator({ ...draft7, additionalProperties: false } as ValidatorSchema, "7");
  const filter = jsonObject(schema);
  if (!watchCheck.validate(filter).valid)
    throw new TypeError(
      "Expected a draft-07 JSON Schema for the tool. Use properties to match fields.",
    );
  const check = new Validator(filter, "7");
  // Only enumerable fields are part of the description, even on a local registration.
  return (tool: Tool) => check.validate({ ...tool }).valid;
}
