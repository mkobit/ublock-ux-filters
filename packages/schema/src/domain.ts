declare const domain: unique symbol;
type Brand<Name extends string> = string & { readonly [domain]: Name };

export type Host = Brand<"Host">;
export type VariantName = Brand<"VariantName">;
export type FilterId = Brand<"FilterId">;
export type BundleName = Brand<"BundleName">;
export type Tag = Brand<"Tag">;
export type PreviewLabel = Brand<"PreviewLabel">;
export type HttpsUrl = Brand<"HttpsUrl">;
export type BaseUrl = URL & { readonly [domain]: "BaseUrl" };
export type GitSha = Brand<"GitSha">;
export type BuildVersion = Brand<"BuildVersion">;
export type GitRef = Brand<"GitRef">;
export type Sha256 = Brand<"Sha256">;

// Branded text assertions below follow predicates that establish each brand's invariant.

export const EMPTY_BUNDLE = "none";
export type BundleSelection = BundleName | typeof EMPTY_BUNDLE;

export function parseBundleSelection(text: string): BundleSelection | null {
  return text === EMPTY_BUNDLE ? EMPTY_BUNDLE : parseBundleName(text);
}

export type FilterName =
  | { kind: "site"; host: Host }
  | { kind: "filter"; id: FilterId };

export const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function parseHost(text: string): Host | null {
  return text.length <= 253 &&
    text.split(".").every((label) => hostLabel.test(label))
    ? // The predicate validates host length and every label.
      (text as Host)
    : null;
}

export function parseVariantName(text: string): VariantName | null {
  return slug.test(text) ? (text as VariantName) : null;
}

export function parseBundleName(text: string): BundleName | null {
  return text !== EMPTY_BUNDLE && slug.test(text) ? (text as BundleName) : null;
}

export function parseTag(text: string): Tag | null {
  return slug.test(text) ? (text as Tag) : null;
}

export function parsePreviewLabel(text: string): PreviewLabel | null {
  return slug.test(text) ? (text as PreviewLabel) : null;
}

export function filterId(host: Host, variant: VariantName): FilterId {
  // Validated Host and VariantName inputs establish both FilterId components.
  return `${host}/${variant}` as FilterId;
}

export function splitFilterToken(
  raw: string,
):
  | { kind: "site"; host: Host }
  | { kind: "filter"; host: Host; variant: VariantName; id: FilterId }
  | null {
  const separator = raw.indexOf("/");
  if (separator === -1) {
    const host = parseHost(raw);
    return host === null ? null : { kind: "site", host };
  }
  const host = parseHost(raw.slice(0, separator));
  const variant = parseVariantName(raw.slice(separator + 1));
  return host === null || variant === null
    ? null
    : { kind: "filter", host, variant, id: filterId(host, variant) };
}

export function parseFilterName(text: string): FilterName | null {
  const token = splitFilterToken(text);
  return token?.kind === "filter" ? { kind: "filter", id: token.id } : token;
}

export function parseFilterId(text: string): FilterId | null {
  const token = splitFilterToken(text);
  return token?.kind === "filter" ? token.id : null;
}

export function filterIdParts(id: FilterId): {
  host: Host;
  variant: VariantName;
} {
  const separator = id.indexOf("/");
  return {
    // A FilterId is composed only from validated Host and VariantName values.
    host: id.slice(0, separator) as Host,
    variant: id.slice(separator + 1) as VariantName,
  };
}

export function formatFilterName(name: FilterName): Host | FilterId {
  return name.kind === "site" ? name.host : name.id;
}

export function parseHttpsUrl(
  text: string,
): { text: HttpsUrl; url: URL } | null {
  const url = URL.parse(text);
  // Preserve exact URL text after parsing confirms the HTTPS protocol.
  return url?.protocol === "https:" ? { text: text as HttpsUrl, url } : null;
}

/** Parses an HTTP(S) base address once, with a trailing slash for URL resolution. */
export function parseBaseUrl(text: string): BaseUrl | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed.endsWith("/") ? trimmed : `${trimmed}/`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    // The parsed URL and protocol check establish the BaseUrl invariant.
    return url as BaseUrl;
  } catch {
    return null;
  }
}

/** Accepts git revisions while preventing option injection and control characters. */
export function parseGitRef(text: string): GitRef | null {
  return text.trim() !== "" &&
    !text.startsWith("-") &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Git arguments must exclude ASCII control characters.
    !/[\x00-\x1f\x7f]/.test(text)
    ? // The predicate excludes empty, option-like, and control-character text.
      (text as GitRef)
    : null;
}

export function parseGitSha(text: string): GitSha | null {
  return /^[0-9a-f]{4,40}$/i.test(text) ? (text as GitSha) : null;
}

export function parseBuildVersion(text: string): BuildVersion | null {
  return /^[a-z0-9][a-z0-9.-]*$/.test(text) ? (text as BuildVersion) : null;
}

export function parseSha256(text: string): Sha256 | null {
  return /^[0-9a-f]{64}$/i.test(text) ? (text as Sha256) : null;
}
