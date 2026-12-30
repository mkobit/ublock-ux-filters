export type CanonicalFilterId = `${string}::${string}`;

export interface VariantMeta {
  file: string;
  description: string;
  tags: string[];
  includes?: CanonicalFilterId[];
}

export interface PreviewTargetMeta {
  url: string;
  label: string;
  ci?: boolean;
  wait_for?: string;
}

export interface PreviewMeta {
  ci?: boolean;
  targets: PreviewTargetMeta[];
}

export interface HostMeta {
  host: string;
  display_name: string;
  allowed_domains: string[];
  default_variant?: string;
  variants: Record<string, VariantMeta>;
  aliases?: Record<string, string>;
  preview?: PreviewMeta;
}

export interface BundleMeta {
  name: string;
  description: string;
  mode: "all-defaults" | "tag" | "explicit";
  tag?: string;
  include?: string[];
  exclude?: string[];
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

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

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

function isHost(value: string): boolean {
  return (
    value.length <= 253 &&
    value.split(".").every((label) => hostLabel.test(label))
  );
}

function isAllowedDomainPattern(value: string): boolean {
  if (value.endsWith(".*")) {
    const prefix = value.slice(0, -2);
    return prefix !== "" && isHost(prefix);
  }
  return value.includes(".") && isHost(value);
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

function readSlug(value: unknown, field: string): string {
  const text = readText(value, field);
  if (!slug.test(text)) {
    return invalid(field, "a lowercase slug identifier");
  }
  return text;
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

export function splitFilterToken(
  raw: string,
): { host: string; variant?: string } | null {
  const [host, variant, extra] = raw.split("::");
  if (host === undefined || !isHost(host) || extra !== undefined) {
    return null;
  }
  if (variant === undefined) {
    return { host };
  }
  return slug.test(variant) ? { host, variant } : null;
}

function readFilterToken(value: unknown, field: string): string {
  const token = readText(value, field);
  if (splitFilterToken(token) === null) {
    return invalid(field, "a host or host::variant");
  }
  return token;
}

function readInclude(value: unknown, field: string): CanonicalFilterId {
  const token = splitFilterToken(readText(value, field));
  if (token?.variant === undefined) {
    return invalid(field, "a host::variant");
  }
  return `${token.host}::${token.variant}`;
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
    tags: readList(raw.tags, `${field}.tags`, readSlug),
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
  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    return invalid(`${field}.url`, "a valid https URL");
  }
  if (parsed.protocol !== "https:") {
    return invalid(`${field}.url`, "an https URL");
  }
  if (
    !allowedDomains.some((pattern) =>
      matchesAllowedDomain(parsed.hostname, pattern),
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

  const result: PreviewTargetMeta = { url: urlText, label };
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

function readAlias(value: unknown, field: string): string {
  const alias = readText(value, field);
  if (!slug.test(alias) && splitFilterToken(alias)?.variant === undefined) {
    return invalid(field, "a variant or host::variant");
  }
  return alias;
}

export function parseHostMeta(value: unknown, dirHost: string): HostMeta {
  const raw = readRecord(value, "Host descriptor");
  assertAllowedKeys(raw, HOST_KEYS, "Host descriptor");
  const host = readText(raw.host, "host");
  if (!isHost(host) || host !== dirHost) {
    return invalid("host", "a hostname that matches its directory name");
  }

  const entries = Object.entries(readRecord(raw.variants, "variants"));
  if (entries.length === 0) {
    return invalid("variants", "a table with at least one variant");
  }
  const variants = Object.fromEntries(
    entries.map(([name, variant]) => {
      if (!slug.test(name)) {
        return invalid(`variants.${name}`, "a lowercase variant identifier");
      }
      return [name, readVariant(variant, `variants.${name}`)];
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
    const name = readText(raw.default_variant, "default_variant");
    if (!Object.hasOwn(variants, name)) {
      return invalid("default_variant", "a variant in this descriptor");
    }
    result.default_variant = name;
  }
  if (raw.aliases !== undefined) {
    result.aliases = Object.fromEntries(
      Object.entries(readRecord(raw.aliases, "aliases")).map(
        ([source, target]) => [
          readAlias(source, `aliases.${source}`),
          readAlias(target, `aliases.${source}`),
        ],
      ),
    );
  }
  if (raw.preview !== undefined) {
    result.preview = readPreview(raw.preview, allowedDomains);
  }
  return result;
}

export function parseBundleMeta(value: unknown, fileStem: string): BundleMeta {
  const raw = readRecord(value, "Bundle descriptor");
  assertAllowedKeys(raw, BUNDLE_KEYS, "Bundle descriptor");
  const name = readText(raw.name, "name");
  if (!slug.test(name) || name !== fileStem || name === EMPTY_BUNDLE) {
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
    result.tag = readSlug(raw.tag, "tag");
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

// The bundle that starts with no filters. It has no descriptor.
export const EMPTY_BUNDLE = "none";

export interface SelectionCatalog {
  ids: ReadonlySet<string>;
  // Host to the ID of its default filter.
  defaults: ReadonlyMap<string, string>;
  // Retired ID to current ID.
  aliases: ReadonlyMap<string, string>;
}

export interface Selection {
  ids: string[];
  unknown: string[];
}

function siteOf(id: string): string {
  return id.split("::", 1)[0] ?? id;
}

/**
 * Selects filters with set math, so the order of names does not matter:
 *
 *   result = ((bundle - sites(include)) + include) - exclude
 *
 * A name is `host::variant`, or `host`. In `include`, a host means its default filter.
 * In `exclude`, a host means all its filters. `sites(include)` is every filter of
 * each site that `include` names, so an included filter replaces the bundle's choice.
 */
export function selectFilters(
  catalog: SelectionCatalog,
  bundle: Iterable<string>,
  include: readonly string[] = [],
  exclude: readonly string[] = [],
): Selection {
  const unknown = new Set<string>();
  const current = (id: string) => {
    const target = catalog.aliases.get(id) ?? id;
    return catalog.ids.has(target) ? [target] : [];
  };
  const resolve = (
    names: readonly string[],
    idsOfHost: (host: string) => string[],
  ) => {
    const ids = new Set<string>();
    for (const name of names) {
      const found = name.includes("::") ? current(name) : idsOfHost(name);
      if (found.length === 0) unknown.add(name);
      for (const id of found) ids.add(id);
    }
    return ids;
  };

  const included = resolve(include, (host) => {
    const id = catalog.defaults.get(host);
    return id === undefined ? [] : [id];
  });
  const excluded = resolve(exclude, (host) =>
    [...catalog.ids].filter((id) => siteOf(id) === host),
  );
  const replacedSites = new Set([...included].map(siteOf));
  const kept = [...bundle].filter((id) => !replacedSites.has(siteOf(id)));
  const ids = [...new Set([...kept, ...included])]
    .filter((id) => !excluded.has(id))
    .sort();
  return { ids, unknown: [...unknown].sort() };
}
