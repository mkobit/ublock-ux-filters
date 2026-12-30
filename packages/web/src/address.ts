import type { FilterId, FilterName, Host } from "../../schema/src/index.ts";
import {
  EMPTY_BUNDLE,
  filterIdParts,
  formatFilterName,
  parseFilterId,
  parseFilterName,
  parseHost,
  selectFilters,
} from "../../schema/src/index.ts";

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
  const members = new Set(
    (membersOf(catalog, bundle) ?? []).flatMap((id) => parseFilterId(id) ?? []),
  );
  const wanted = new Set(
    [...selected].flatMap((id) => parseFilterId(id) ?? []),
  );
  const wantedHosts = new Set([...wanted].map((id) => filterIdParts(id).host));

  const include = [...wanted]
    .filter((id) => !members.has(id))
    .map((id) => {
      const { host } = filterIdParts(id);
      return catalog.defaults[host] === id ? host : id;
    });
  const exclude = [...members]
    .filter((id) => !wanted.has(id))
    .map((id) => {
      const { host } = filterIdParts(id);
      return wantedHosts.has(host) ? id : host;
    });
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

export function readNames(params: URLSearchParams, key: string): string[] {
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
  return {
    bundle,
    ...selectAddressFilters(
      catalog,
      members,
      readNames(params, "include"),
      readNames(params, "exclude"),
    ),
  };
}

export function selectAddressFilters(
  catalog: Pick<PageCatalog, "ids" | "defaults" | "aliases">,
  members: readonly string[],
  include: readonly string[],
  exclude: readonly string[],
): { ids: FilterId[]; unknown: string[] } {
  const defaults = new Map<Host, FilterId>();
  for (const [key, value] of Object.entries(catalog.defaults)) {
    const host = parseHost(key);
    const id = parseFilterId(value);
    if (host !== null && id !== null) defaults.set(host, id);
  }
  const aliases = new Map<FilterId, FilterId>();
  for (const [key, value] of Object.entries(catalog.aliases)) {
    const source = parseFilterId(key);
    const target = parseFilterId(value);
    if (source !== null && target !== null) aliases.set(source, target);
  }
  const invalid = new Set<string>();
  const parseNames = (names: readonly string[]): FilterName[] =>
    names.flatMap((text) => {
      const name = parseFilterName(text);
      if (name === null) {
        invalid.add(text);
        return [];
      }
      return [name];
    });
  const { ids, unknown } = selectFilters(
    {
      ids: new Set(catalog.ids.flatMap((id) => parseFilterId(id) ?? [])),
      defaults,
      aliases,
    },
    members.flatMap((id) => parseFilterId(id) ?? []),
    parseNames(include),
    parseNames(exclude),
  );
  return {
    ids,
    unknown: [...unknown.map(formatFilterName), ...invalid].sort(),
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
