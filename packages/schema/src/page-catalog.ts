import * as z from "zod/mini";
import type { BundleName, FilterId } from "./domain.ts";
import {
  filterIdParts,
  parseBundleName,
  parseFilterId,
  parseHost,
} from "./domain.ts";
import { domainMap, domainText, parseSchema } from "./json-schema.ts";
import { invalid } from "./readers.ts";
import type { SelectionCatalog } from "./selection.ts";

export interface PageCatalog extends SelectionCatalog {
  bundles: ReadonlyMap<BundleName, readonly FilterId[]>;
}

const idSchema = domainText(parseFilterId, "a host/variant ID");
const pageCatalogSchema = z.object({
  ids: z.pipe(
    z.array(idSchema, "an array"),
    z.transform((ids) => new Set(ids)),
  ),
  defaults: domainMap(domainText(parseHost, "a host"), idSchema),
  aliases: domainMap(idSchema, idSchema),
  bundles: domainMap(
    domainText(parseBundleName, "a bundle name"),
    z.array(idSchema, "an array"),
  ),
});

export function parsePageCatalog(value: unknown): PageCatalog {
  const parsed = parseSchema(pageCatalogSchema, value, "catalog");
  const catalog: PageCatalog = {
    ids: parsed.ids,
    defaults: parsed.defaults,
    aliases: parsed.aliases,
    bundles: parsed.bundles,
  };
  for (const [host, id] of catalog.defaults) {
    if (!catalog.ids.has(id) || filterIdParts(id).host !== host) {
      invalid(`defaults.${host}`, "an existing filter ID for this host");
    }
  }
  for (const [source, target] of catalog.aliases) {
    if (!catalog.ids.has(target))
      invalid(`aliases.${source}`, "an existing filter ID");
  }
  for (const [bundle, members] of catalog.bundles) {
    members.forEach((id, index) => {
      if (!catalog.ids.has(id))
        invalid(`bundles.${bundle}[${index}]`, "an existing filter ID");
    });
  }
  return catalog;
}
