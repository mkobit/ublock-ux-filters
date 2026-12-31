export function invalid(field: string, expected: string): never {
  throw new TypeError(`${field} must be ${expected}`);
}

/** Parse JSON once at the boundary. Callers must validate the unknown value. */
export function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}

export async function readJson(source: {
  text(): Promise<string>;
}): Promise<unknown> {
  return parseJson(await source.text());
}

export function readRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return invalid(field, "a table");
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid(field, "a table");
  }
  const record: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(value)) record[key] = Reflect.get(value, key);
  return record;
}

export function readText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(field, "a nonempty string");
  }
  return value;
}

export function readList<T>(
  value: unknown,
  field: string,
  readItem: (value: unknown, field: string) => T,
): T[] {
  if (!Array.isArray(value)) {
    return invalid(field, "an array");
  }
  return Array.from(value, (item: unknown, index) =>
    readItem(item, `${field}[${index}]`),
  );
}
