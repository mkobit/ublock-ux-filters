import * as z from "zod/mini";
import { parseFilterId, parseSha256 } from "./domain.ts";
import {
  domainMap,
  domainText,
  nonemptyText,
  nonnegativeCount,
  parseSchema,
} from "./json-schema.ts";

const sha256Schema = domainText(parseSha256, "a SHA-256 digest");
const filterIdSchema = domainText(parseFilterId, "a host/variant ID");

const cachedVariantSchema = z.object({
  source: sha256Schema,
  ruleCount: nonnegativeCount,
});

const incrementalCacheSchema = z.object({
  version: z.literal(1),
  shared: sha256Schema,
  key: nonemptyText,
  variants: domainMap(filterIdSchema, cachedVariantSchema),
});

export type CachedVariant = z.output<typeof cachedVariantSchema>;
export type IncrementalCache = z.output<typeof incrementalCacheSchema>;

export function parseIncrementalCache(value: unknown): IncrementalCache {
  return parseSchema(incrementalCacheSchema, value, "cache");
}

const lockOwnerSchema = z.object({
  pid: nonnegativeCount,
  startedAt: nonemptyText,
  hostname: nonemptyText,
});

export type LockOwner = z.output<typeof lockOwnerSchema>;

export function parseLockOwner(value: unknown): LockOwner {
  return parseSchema(lockOwnerSchema, value, "lock owner");
}
