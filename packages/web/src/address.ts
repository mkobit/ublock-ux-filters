import type { SelectionCatalog } from "../../schema/src/index.ts";
import { EMPTY_BUNDLE, selectFilters } from "../../schema/src/index.ts";

export interface PageCatalog {
  ids: string[];
  // Host to the ID of its default filter.
  defaults: Record<string, string>;
  // Retired ID to current ID.
  aliases: Record<string, string>;
  // Bundle name to its filter IDs.
  bundles: Record<string, string[]>;
}

export interface AddressNames {
  bundle: string;
  include: string[];
  exclude: string[];
}

export interface LoadedSelection {
  bundle: string;
  ids: string[];
  unknown: string[];
}

function hostOf(id: string): string {
  return id.split("/", 1)[0] ?? id;
}

function membersOf(catalog: PageCatalog, bundle: string): string[] | undefined {
  if (bundle === EMPTY_BUNDLE) return [];
  return Object.hasOwn(catalog.bundles, bundle)
    ? catalog.bundles[bundle]
    : undefined;
}

/** Finds the shortest names that turn a bundle into the selected filters. */
export function namesFor(
  catalog: PageCatalog,
  bundle: string,
  selected: Iterable<string>,
): AddressNames {
  const members = new Set(membersOf(catalog, bundle));
  const wanted = new Set(selected);
  const wantedHosts = new Set([...wanted].map(hostOf));

  const include = [...wanted]
    .filter((id) => !members.has(id))
    .map((id) => (catalog.defaults[hostOf(id)] === id ? hostOf(id) : id));
  const exclude = [...members]
    .filter((id) => !wanted.has(id))
    .map((id) => (wantedHosts.has(hostOf(id)) ? id : hostOf(id)));
  return {
    bundle,
    include: [...new Set(include)].sort(),
    exclude: [...new Set(exclude)].sort(),
  };
}

// Names have no characters that need an escape, so the address stays easy to read.
export function toQuery(names: Pick<AddressNames, "include" | "exclude">) {
  return [
    ...(names.include.length > 0 ? [`include=${names.include.join(",")}`] : []),
    ...(names.exclude.length > 0 ? [`exclude=${names.exclude.join(",")}`] : []),
  ].join("&");
}

export function buildAddress(baseUrl: string, names: AddressNames): string {
  const query = toQuery(names);
  return new URL(
    `bundles/${names.bundle}${query ? `?${query}` : ""}`,
    baseUrl,
  ).toString();
}

function readNames(params: URLSearchParams, key: string): string[] {
  return params
    .getAll(key)
    .flatMap((value) => value.split(","))
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Selects the same filters as the list address. Undefined means an unknown bundle. */
export function loadSelection(
  catalog: PageCatalog,
  bundle: string,
  params: URLSearchParams,
): LoadedSelection | undefined {
  const members = membersOf(catalog, bundle);
  if (!members) return undefined;
  const selection: SelectionCatalog = {
    ids: new Set(catalog.ids),
    defaults: new Map(Object.entries(catalog.defaults)),
    aliases: new Map(Object.entries(catalog.aliases)),
  };
  return {
    bundle,
    ...selectFilters(
      selection,
      members,
      readNames(params, "include"),
      readNames(params, "exclude"),
    ),
  };
}

export function parseAddress(
  catalog: PageCatalog,
  text: string,
): LoadedSelection | undefined {
  if (!URL.canParse(text.trim())) return undefined;
  const url = new URL(text.trim());
  const bundle = url.pathname.match(/\/bundles\/([^/]+)$/)?.[1];
  return bundle === undefined
    ? undefined
    : loadSelection(catalog, bundle, url.searchParams);
}
