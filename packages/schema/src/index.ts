import type {
  BundleName,
  FilterId,
  FilterName,
  Host,
  HttpsUrl,
  Tag,
  VariantName,
} from "./domain.ts";
import {
  EMPTY_BUNDLE,
  filterId,
  filterIdParts,
  formatFilterName,
  hostLabel,
  parseBundleName,
  parseFilterId,
  parseFilterName,
  parseHost,
  parseHttpsUrl,
  parseTag,
  parseVariantName,
  slug,
} from "./domain.ts";

export * from "./domain.ts";

export interface VariantMeta {
  file: string;
  description: string;
  tags: Tag[];
  includes?: FilterId[];
}

export interface PreviewTargetMeta {
  url: HttpsUrl;
  label: string;
  ci?: boolean;
  wait_for?: string;
}

export interface PreviewMeta {
  ci?: boolean;
  targets: PreviewTargetMeta[];
}

export interface HostMeta {
  host: Host;
  display_name: string;
  allowed_domains: string[];
  default_variant?: VariantName;
  variants: ReadonlyMap<VariantName, VariantMeta>;
  aliases?: ReadonlyArray<readonly [FilterId, FilterId]>;
  preview?: PreviewMeta;
}

export interface BundleMeta {
  name: BundleName;
  description: string;
  mode: "all-defaults" | "tag" | "explicit";
  tag?: Tag;
  include?: FilterName[];
  exclude?: FilterName[];
}

export interface ManifestHost {
  displayName: string;
  defaultVariant?: string;
  variants: string[];
}

export interface ManifestBundle {
  name: string;
  description: string;
  path: string;
  members: string[];
}

export interface ManifestEntry {
  id: string;
  host: string;
  variant: string;
  description: string;
  tags: string[];
  resolvedIncludes: string[];
  fragmentPath: string;
  ruleCount: number;
  sha256: string;
}

export interface BuildManifest {
  version: string;
  generatedAt: string;
  expires: string;
  hosts: Record<string, ManifestHost>;
  bundles: Record<string, ManifestBundle>;
  aliases: Record<string, string>;
  entries: Record<string, ManifestEntry>;
}

export function stripFragmentHeaders(fragment: string): string {
  return fragment
    .replace(/^\uFEFF/, "")
    .replaceAll(/\r\n?/g, "\n")
    .replace(
      /^(?:\[Adblock[^\n]*\]|!\s*(?:Title|Expires|Version|Homepage):[^\n]*)\n/gim,
      "",
    );
}

const HOST_KEYS = new Set([
  "host",
  "display_name",
  "allowed_domains",
  "default_variant",
  "variants",
  "aliases",
  "preview",
]);
const VARIANT_KEYS = new Set(["file", "description", "tags", "includes"]);
const PREVIEW_KEYS = new Set(["ci", "targets"]);
const PREVIEW_TARGET_KEYS = new Set(["url", "label", "ci", "wait_for"]);
const BUNDLE_KEYS = new Set([
  "name",
  "description",
  "mode",
  "tag",
  "include",
  "exclude",
]);

function isAllowedDomainPattern(value: string): boolean {
  if (value.endsWith(".*")) {
    const prefix = value.slice(0, -2);
    return prefix !== "" && parseHost(prefix) !== null;
  }
  return value.includes(".") && parseHost(value) !== null;
}

function invalid(field: string, expected: string): never {
  throw new TypeError(`${field} must be ${expected}`);
}

function assertAllowedKeys(
  raw: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  field: string,
): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      invalid(`${field}.${key}`, "a known field");
    }
  }
}

function readRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return invalid(field, "a table");
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return invalid(field, "a table");
  }
  return value as Record<string, unknown>;
}

function readText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    return invalid(field, "a nonempty string");
  }
  return value;
}

function readAllowedDomain(value: unknown, field: string): string {
  const pattern = readText(value, field);
  if (!isAllowedDomainPattern(pattern)) {
    return invalid(field, "a domain or wildcard domain pattern");
  }
  return pattern;
}

function readList<T>(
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

function readFilterToken(value: unknown, field: string): FilterName {
  return (
    parseFilterName(readText(value, field)) ??
    invalid(field, "a host or host/variant")
  );
}

function readInclude(value: unknown, field: string): FilterId {
  return (
    parseFilterId(readText(value, field)) ?? invalid(field, "a host/variant")
  );
}

function readTag(value: unknown, field: string): Tag {
  return (
    parseTag(readText(value, field)) ??
    invalid(field, "a lowercase slug identifier")
  );
}

function readVariant(value: unknown, field: string): VariantMeta {
  const raw = readRecord(value, field);
  assertAllowedKeys(raw, VARIANT_KEYS, field);
  const file = readText(raw.file, `${field}.file`);
  if (
    !file.endsWith(".ubo") ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentionally reject ASCII control characters in file paths
    /[\\:\u0000-\u001f]/.test(file) ||
    file.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return invalid(
      `${field}.file`,
      "a relative .ubo path inside the host directory",
    );
  }

  const result: VariantMeta = {
    file,
    description: readText(raw.description, `${field}.description`),
    tags: readList(raw.tags, `${field}.tags`, readTag),
  };
  if (raw.includes !== undefined) {
    result.includes = readList(raw.includes, `${field}.includes`, readInclude);
  }
  return result;
}

function readBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    return invalid(field, "a boolean");
  }
  return value;
}

function isTldSuffix(tld: string): boolean {
  const labels = tld.split(".");
  return (
    labels.length >= 1 &&
    labels.length <= 2 &&
    labels.every((label) => hostLabel.test(label))
  );
}

export function matchesAllowedDomain(
  hostname: string,
  pattern: string,
): boolean {
  const host = hostname.toLowerCase();
  const normalized = pattern.toLowerCase();
  if (normalized.endsWith(".*")) {
    const prefix = normalized.slice(0, -2);
    if (prefix === "") {
      return false;
    }
    if (host.endsWith(".*")) {
      return host === normalized || host.endsWith(`.${normalized}`);
    }
    if (host.startsWith(`${prefix}.`)) {
      return isTldSuffix(host.slice(prefix.length + 1));
    }
    const marker = `.${prefix}.`;
    const idx = host.lastIndexOf(marker);
    if (idx !== -1) {
      return isTldSuffix(host.slice(idx + marker.length));
    }
    return false;
  }
  if (host.endsWith(".*")) {
    return false;
  }
  return host === normalized || host.endsWith(`.${normalized}`);
}

function readPreviewTarget(
  value: unknown,
  field: string,
  allowedDomains: string[],
  seenLabels: Set<string>,
): PreviewTargetMeta {
  const raw = readRecord(value, field);
  assertAllowedKeys(raw, PREVIEW_TARGET_KEYS, field);
  const urlText = readText(raw.url, `${field}.url`);
  const parsed = parseHttpsUrl(urlText);
  if (parsed === null) {
    return invalid(`${field}.url`, "a valid https URL");
  }
  if (
    !allowedDomains.some((pattern) =>
      matchesAllowedDomain(parsed.url.hostname, pattern),
    )
  ) {
    return invalid(
      `${field}.url`,
      "a URL whose hostname matches allowed_domains",
    );
  }

  const label = readText(raw.label, `${field}.label`);
  if (!slug.test(label)) {
    return invalid(`${field}.label`, "a lowercase slug identifier");
  }
  if (seenLabels.has(label)) {
    return invalid(`${field}.label`, "a unique label within the host");
  }
  seenLabels.add(label);

  const result: PreviewTargetMeta = { url: parsed.text, label };
  if (raw.ci !== undefined) {
    result.ci = readBoolean(raw.ci, `${field}.ci`);
  }
  if (raw.wait_for !== undefined) {
    result.wait_for = readText(raw.wait_for, `${field}.wait_for`);
  }
  return result;
}

function readPreview(value: unknown, allowedDomains: string[]): PreviewMeta {
  const raw = readRecord(value, "preview");
  assertAllowedKeys(raw, PREVIEW_KEYS, "preview");
  const seenLabels = new Set<string>();
  const targets = readList(raw.targets, "preview.targets", (item, itemField) =>
    readPreviewTarget(item, itemField, allowedDomains, seenLabels),
  );
  if (targets.length === 0) {
    return invalid("preview.targets", "an array with at least one target");
  }
  const result: PreviewMeta = { targets };
  if (raw.ci !== undefined) {
    result.ci = readBoolean(raw.ci, "preview.ci");
  }
  return result;
}

function readAlias(value: unknown, field: string, host: Host): FilterId {
  const alias = readText(value, field);
  const variant = parseVariantName(alias);
  return variant === null
    ? (parseFilterId(alias) ?? invalid(field, "a variant or host/variant"))
    : filterId(host, variant);
}

export function parseHostMeta(value: unknown, dirHost: string): HostMeta {
  const raw = readRecord(value, "Host descriptor");
  assertAllowedKeys(raw, HOST_KEYS, "Host descriptor");
  const host = parseHost(readText(raw.host, "host"));
  if (host === null || host !== dirHost) {
    return invalid("host", "a hostname that matches its directory name");
  }

  const entries = Object.entries(readRecord(raw.variants, "variants"));
  if (entries.length === 0) {
    return invalid("variants", "a table with at least one variant");
  }
  const variants = new Map(
    entries
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, variant]) => {
        const parsed = parseVariantName(name);
        if (parsed === null) {
          return invalid(`variants.${name}`, "a lowercase variant identifier");
        }
        return [parsed, readVariant(variant, `variants.${name}`)];
      }),
  );

  const allowedDomains = readList(
    raw.allowed_domains,
    "allowed_domains",
    readAllowedDomain,
  );
  if (allowedDomains.length === 0) {
    return invalid("allowed_domains", "an array with at least one domain");
  }
  const result: HostMeta = {
    host,
    display_name: readText(raw.display_name, "display_name"),
    allowed_domains: allowedDomains,
    variants,
  };
  if (raw.default_variant !== undefined) {
    const name = parseVariantName(
      readText(raw.default_variant, "default_variant"),
    );
    if (name === null || !variants.has(name)) {
      return invalid("default_variant", "a variant in this descriptor");
    }
    result.default_variant = name;
  }
  if (raw.aliases !== undefined) {
    result.aliases = Object.entries(readRecord(raw.aliases, "aliases"))
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([source, target]) => [
        readAlias(source, `aliases.${source}`, host),
        readAlias(target, `aliases.${source}`, host),
      ]);
  }
  if (raw.preview !== undefined) {
    result.preview = readPreview(raw.preview, allowedDomains);
  }
  return result;
}

export function parseBundleMeta(value: unknown, fileStem: string): BundleMeta {
  const raw = readRecord(value, "Bundle descriptor");
  assertAllowedKeys(raw, BUNDLE_KEYS, "Bundle descriptor");
  const name = parseBundleName(readText(raw.name, "name"));
  if (name === null || name !== fileStem) {
    return invalid(
      "name",
      `a lowercase bundle identifier that matches its file name and is not ${EMPTY_BUNDLE}`,
    );
  }

  const mode = raw.mode;
  if (mode !== "all-defaults" && mode !== "tag" && mode !== "explicit") {
    return invalid("mode", "all-defaults, tag, or explicit");
  }

  const result: BundleMeta = {
    name,
    description: readText(raw.description, "description"),
    mode,
  };
  if (mode === "tag") {
    result.tag = readTag(raw.tag, "tag");
  } else if (raw.tag !== undefined) {
    return invalid("tag", "omitted unless mode is tag");
  }
  if (mode === "explicit") {
    const include = readList(raw.include, "include", readFilterToken);
    if (include.length === 0) {
      return invalid("include", "a nonempty array when mode is explicit");
    }
    result.include = include;
  } else if (raw.include !== undefined) {
    result.include = readList(raw.include, "include", readFilterToken);
  }
  if (raw.exclude !== undefined) {
    result.exclude = readList(raw.exclude, "exclude", readFilterToken);
  }
  return result;
}

export interface SelectionCatalog {
  ids: ReadonlySet<FilterId>;
  defaults: ReadonlyMap<Host, FilterId>;
  aliases: ReadonlyMap<FilterId, FilterId>;
}

export interface Selection {
  ids: FilterId[];
  unknown: FilterName[];
}

/**
 * Selects filters with set math, so the order of names does not matter:
 *
 *   result = (bundle + include) - exclude
 *
 * A name is `host/variant`, or `host`. In `include`, a host means its default filter.
 * In `exclude`, a host means all its filters.
 */
export function selectFilters(
  catalog: SelectionCatalog,
  bundle: Iterable<FilterId>,
  include: readonly FilterName[] = [],
  exclude: readonly FilterName[] = [],
): Selection {
  const unknown = new Map<Host | FilterId, FilterName>();
  const current = (id: FilterId) => {
    const target = catalog.aliases.get(id) ?? id;
    return catalog.ids.has(target) ? [target] : [];
  };
  const resolve = (
    names: readonly FilterName[],
    idsOfHost: (host: Host) => FilterId[],
  ) => {
    const ids = new Set<FilterId>();
    for (const name of names) {
      const found =
        name.kind === "filter" ? current(name.id) : idsOfHost(name.host);
      if (found.length === 0) unknown.set(formatFilterName(name), name);
      for (const id of found) ids.add(id);
    }
    return ids;
  };

  const included = resolve(include, (host) => {
    const id = catalog.defaults.get(host);
    return id === undefined ? [] : [id];
  });
  const excluded = resolve(exclude, (host) =>
    [...catalog.ids].filter((id) => filterIdParts(id).host === host),
  );
  const ids = [...new Set([...bundle, ...included])]
    .filter((id) => !excluded.has(id))
    .sort();
  return {
    ids,
    unknown: [...unknown.keys()]
      .sort()
      .flatMap((key) => unknown.get(key) ?? []),
  };
}
