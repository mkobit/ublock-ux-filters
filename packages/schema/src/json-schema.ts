import * as z from "zod/mini";

export const nonemptyText = z
  .string("a nonempty string")
  .check(z.refine((text) => text.trim() !== "", "a nonempty string"));

export const nonnegativeCount = z
  .int("a nonnegative integer")
  .check(z.gte(0, "a nonnegative integer"));

export function domainText<T>(
  parse: (text: string) => T | null,
  expected: string,
) {
  return z.pipe(
    nonemptyText,
    z.transform((text, context) => {
      const value = parse(text);
      if (value !== null) return value;
      context.issues.push({ code: "custom", input: text, message: expected });
      return z.NEVER;
    }),
  );
}

export function domainMap<K extends string, V>(
  key: z.ZodMiniType<K, string>,
  value: z.ZodMiniType<V>,
) {
  // A Map keeps every own JSON key and preserves the key in validation paths.
  return z.pipe(
    z.transform((input, context) => {
      if (
        typeof input !== "object" ||
        input === null ||
        (Object.getPrototypeOf(input) !== Object.prototype &&
          Object.getPrototypeOf(input) !== null)
      ) {
        context.issues.push({ code: "custom", input, message: "a table" });
        return z.NEVER;
      }
      const entries: [string, unknown][] = Object.entries(input);
      return new Map(entries);
    }),
    z.map(key, value),
  );
}

export function parseSchema<S extends z.ZodMiniType>(
  schema: S,
  value: unknown,
  rootField: string,
): z.output<S> {
  const result = z.safeParse(schema, value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  if (issue === undefined) throw new TypeError(`${rootField} is invalid`);
  const field = issue.path
    .map((key, index) => {
      if (typeof key === "number") return `[${key}]`;
      return index === 0 ? String(key) : `.${String(key)}`;
    })
    .join("");
  const label = field || rootField;
  throw new TypeError(
    issue.message === "Invalid input"
      ? `${label} is invalid`
      : `${label} must be ${issue.message}`,
  );
}
