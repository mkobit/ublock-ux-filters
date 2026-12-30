import type {
  BuildVersion,
  BundleName,
  FilterId,
  Host,
  Sha256,
  Tag,
  VariantName,
} from "./domain.ts";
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
  invalid,
  readCount,
  readList,
  readMap,
  readParsed,
  readRecord,
  readText,
} from "./readers.ts";

export interface ManifestHost {
  displayName: string;
  defaultVariant?: VariantName;
  variants: VariantName[];
}

export interface ManifestBundle {
  name: BundleName;
  description: string;
  path: string;
  members: FilterId[];
}

export interface ManifestEntry {
  id: FilterId;
  host: Host;
  variant: VariantName;
  description: string;
  tags: Tag[];
  resolvedIncludes: FilterId[];
  fragmentPath: string;
  ruleCount: number;
  sha256: Sha256;
}

export interface BuildManifest {
  version: BuildVersion;
  generatedAt: string;
  expires: string;
  hosts: ReadonlyMap<Host, ManifestHost>;
  bundles: ReadonlyMap<BundleName, ManifestBundle>;
  aliases: ReadonlyMap<FilterId, FilterId>;
  entries: ReadonlyMap<FilterId, ManifestEntry>;
}

function readHost(value: unknown, field: string): ManifestHost {
  const raw = readRecord(value, field);
  const displayName = readText(raw.displayName, `${field}.displayName`);
  const variants = readList(raw.variants, `${field}.variants`, readVariantName);
  const defaultVariant =
    raw.defaultVariant === undefined
      ? undefined
      : readVariantName(raw.defaultVariant, `${field}.defaultVariant`);
  return {
    displayName,
    variants,
    ...(defaultVariant === undefined ? {} : { defaultVariant }),
  };
}

function readVariantName(value: unknown, field: string): VariantName {
  return readParsed(value, field, parseVariantName, "a variant name");
}

function readBundle(
  value: unknown,
  field: string,
  name: BundleName,
): ManifestBundle {
  const raw = readRecord(value, field);
  if (raw.name !== name) return invalid(`${field}.name`, "the bundle name");
  const path = `bundles/${name}.txt`;
  if (raw.path !== path) return invalid(`${field}.path`, path);
  return {
    name,
    description: readText(raw.description, `${field}.description`),
    path,
    members: readList(raw.members, `${field}.members`, readFilterId),
  };
}

function readFilterId(value: unknown, field: string): FilterId {
  return readParsed(value, field, parseFilterId, "a host/variant ID");
}

function readEntry(value: unknown, field: string, id: FilterId): ManifestEntry {
  const raw = readRecord(value, field);
  const { host, variant } = filterIdParts(id);
  if (raw.id !== id) return invalid(`${field}.id`, "the entry ID");
  if (raw.host !== host)
    return invalid(`${field}.host`, "the host from the entry ID");
  if (raw.variant !== variant)
    return invalid(`${field}.variant`, "the variant from the entry ID");
  const fragmentPath = `raw/${id}.txt`;
  if (raw.fragmentPath !== fragmentPath)
    return invalid(`${field}.fragmentPath`, fragmentPath);
  return {
    id,
    host,
    variant,
    description: readText(raw.description, `${field}.description`),
    tags: readList(raw.tags, `${field}.tags`, (item, path) =>
      readParsed(item, path, parseTag, "a tag"),
    ),
    resolvedIncludes: readList(
      raw.resolvedIncludes,
      `${field}.resolvedIncludes`,
      readFilterId,
    ),
    fragmentPath,
    ruleCount: readCount(raw.ruleCount, `${field}.ruleCount`),
    sha256: readParsed(
      raw.sha256,
      `${field}.sha256`,
      parseSha256,
      "a SHA-256 digest",
    ),
  };
}

function checkManifestReferences({
  hosts,
  bundles,
  aliases,
  entries,
}: BuildManifest): void {
  const listed = new Set<FilterId>();
  for (const [host, meta] of hosts) {
    meta.variants.forEach((variant, index) => {
      const id = filterId(host, variant);
      if (!entries.has(id))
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
  for (const [id, entry] of entries) {
    if (!listed.has(id))
      invalid(`entries.${id}.id`, "a filter listed under its host");
    entry.resolvedIncludes.forEach((include, index) => {
      if (!entries.has(include))
        invalid(
          `entries.${id}.resolvedIncludes[${index}]`,
          "an existing filter ID",
        );
    });
  }
  for (const [name, bundle] of bundles) {
    bundle.members.forEach((id, index) => {
      if (!entries.has(id))
        invalid(`bundles.${name}.members[${index}]`, "an existing filter ID");
    });
  }
  for (const [source, target] of aliases) {
    if (!entries.has(target))
      invalid(`aliases.${source}`, "an existing filter ID");
  }
}

export function parseBuildManifest(value: unknown): BuildManifest {
  const raw = readRecord(value, "manifest");
  const version = readText(raw.version, "version");
  const parsedVersion = parseBuildVersion(version);
  if (parsedVersion === null) return invalid("version", "a build version");
  const manifest: BuildManifest = {
    version: parsedVersion,
    generatedAt: readText(raw.generatedAt, "generatedAt"),
    expires: readText(raw.expires, "expires"),
    hosts: readMap(
      raw.hosts,
      "hosts",
      (key, field) => readParsed(key, field, parseHost, "a host"),
      readHost,
    ),
    bundles: readMap(
      raw.bundles,
      "bundles",
      (key, field) => readParsed(key, field, parseBundleName, "a bundle name"),
      readBundle,
    ),
    aliases: readMap(raw.aliases, "aliases", readFilterId, readFilterId),
    entries: readMap(raw.entries, "entries", readFilterId, readEntry),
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
