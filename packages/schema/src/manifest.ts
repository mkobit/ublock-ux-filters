import * as z from "zod/mini";
import type { BundleName, FilterId, Host, VariantName } from "./domain.ts";
import {
  filterId,
  filterIdParts,
  parseBuildVersion,
  parseBundleName,
  parseFilterId,
  parseHost,
  parseSha256,
  parseTag,
  parseVariantName,
} from "./domain.ts";
import {
  domainMap,
  domainText,
  nonemptyText,
  nonnegativeCount,
  parseSchema,
} from "./json-schema.ts";
import { invalid } from "./readers.ts";

const hostSchema = z.object({
  displayName: nonemptyText,
  defaultVariant: z.optional(domainText(parseVariantName, "a variant name")),
  variants: z.array(domainText(parseVariantName, "a variant name")),
});

const bundleSchema = z.object({
  name: nonemptyText,
  description: nonemptyText,
  path: nonemptyText,
  members: z.array(domainText(parseFilterId, "a host/variant ID")),
});

const entrySchema = z.object({
  // The duplicated ID, host, and variant fields are compared with the typed
  // entries key below. The key establishes their brands without reparsing.
  id: nonemptyText,
  host: nonemptyText,
  variant: nonemptyText,
  description: nonemptyText,
  tags: z.array(domainText(parseTag, "a tag")),
  resolvedIncludes: z.array(domainText(parseFilterId, "a host/variant ID")),
  fragmentPath: nonemptyText,
  ruleCount: nonnegativeCount,
  sha256: domainText(parseSha256, "a SHA-256 digest"),
});

const manifestSchema = z.object({
  version: domainText(parseBuildVersion, "a build version"),
  generatedAt: nonemptyText,
  expires: nonemptyText,
  hosts: domainMap(domainText(parseHost, "a host"), hostSchema),
  bundles: domainMap(
    domainText(parseBundleName, "a bundle name"),
    bundleSchema,
  ),
  aliases: domainMap(
    domainText(parseFilterId, "a host/variant ID"),
    domainText(parseFilterId, "a host/variant ID"),
  ),
  entries: domainMap(
    domainText(parseFilterId, "a host/variant ID"),
    entrySchema,
  ),
});

export type ManifestHost = Omit<
  z.output<typeof hostSchema>,
  "defaultVariant"
> & {
  defaultVariant?: VariantName;
};

export type ManifestBundle = Omit<z.output<typeof bundleSchema>, "name"> & {
  name: BundleName;
};

export type ManifestEntry = Omit<
  z.output<typeof entrySchema>,
  "id" | "host" | "variant"
> & { id: FilterId; host: Host; variant: VariantName };

export type BuildManifest = Omit<
  z.output<typeof manifestSchema>,
  "hosts" | "bundles" | "aliases" | "entries"
> & {
  hosts: ReadonlyMap<Host, ManifestHost>;
  bundles: ReadonlyMap<BundleName, ManifestBundle>;
  aliases: ReadonlyMap<FilterId, FilterId>;
  entries: ReadonlyMap<FilterId, ManifestEntry>;
};

function checkManifestReferences(manifest: BuildManifest): void {
  const listed = new Set<FilterId>();
  for (const [host, meta] of manifest.hosts) {
    meta.variants.forEach((variant, index) => {
      const id = filterId(host, variant);
      if (!manifest.entries.has(id))
        invalid(
          `hosts.${host}.variants[${index}]`,
          "a variant with a manifest entry",
        );
      listed.add(id);
    });
    if (
      meta.defaultVariant !== undefined &&
      !meta.variants.includes(meta.defaultVariant)
    ) {
      invalid(`hosts.${host}.defaultVariant`, "a variant listed for this host");
    }
  }
  for (const [id, entry] of manifest.entries) {
    if (!listed.has(id))
      invalid(`entries.${id}.id`, "a filter listed under its host");
    entry.resolvedIncludes.forEach((include, index) => {
      if (!manifest.entries.has(include))
        invalid(
          `entries.${id}.resolvedIncludes[${index}]`,
          "an existing filter ID",
        );
    });
  }
  for (const [name, bundle] of manifest.bundles) {
    bundle.members.forEach((id, index) => {
      if (!manifest.entries.has(id))
        invalid(`bundles.${name}.members[${index}]`, "an existing filter ID");
    });
  }
  for (const [source, target] of manifest.aliases) {
    if (!manifest.entries.has(target))
      invalid(`aliases.${source}`, "an existing filter ID");
  }
}

export function parseBuildManifest(value: unknown): BuildManifest {
  const parsed = parseSchema(manifestSchema, value, "manifest");

  const hosts = new Map<Host, ManifestHost>();
  for (const [host, raw] of parsed.hosts) {
    hosts.set(host, {
      displayName: raw.displayName,
      variants: raw.variants,
      ...(raw.defaultVariant === undefined
        ? {}
        : { defaultVariant: raw.defaultVariant }),
    });
  }

  const bundles = new Map<BundleName, ManifestBundle>();
  for (const [name, raw] of parsed.bundles) {
    if (raw.name !== name) invalid(`bundles.${name}.name`, "the bundle name");
    const path = `bundles/${name}.txt`;
    if (raw.path !== path) invalid(`bundles.${name}.path`, path);
    bundles.set(name, { ...raw, name, path });
  }

  const entries = new Map<FilterId, ManifestEntry>();
  for (const [id, raw] of parsed.entries) {
    const { host, variant } = filterIdParts(id);
    if (raw.id !== id) invalid(`entries.${id}.id`, "the entry ID");
    if (raw.host !== host)
      invalid(`entries.${id}.host`, "the host from the entry ID");
    if (raw.variant !== variant)
      invalid(`entries.${id}.variant`, "the variant from the entry ID");
    const fragmentPath = `raw/${id}.txt`;
    if (raw.fragmentPath !== fragmentPath)
      invalid(`entries.${id}.fragmentPath`, fragmentPath);
    entries.set(id, { ...raw, id, host, variant, fragmentPath });
  }

  const manifest: BuildManifest = {
    version: parsed.version,
    generatedAt: parsed.generatedAt,
    expires: parsed.expires,
    hosts,
    bundles,
    aliases: parsed.aliases,
    entries,
  };
  checkManifestReferences(manifest);
  return manifest;
}

export function serializeBuildManifest(manifest: BuildManifest): string {
  return `${JSON.stringify(
    {
      ...manifest,
      hosts: Object.fromEntries(manifest.hosts),
      bundles: Object.fromEntries(manifest.bundles),
      aliases: Object.fromEntries(manifest.aliases),
      entries: Object.fromEntries(manifest.entries),
    },
    null,
    2,
  )}\n`;
}
