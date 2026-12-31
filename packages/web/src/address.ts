import type {
  BaseUrl,
  BundleSelection,
  FilterId,
  FilterName,
  Host,
} from "../../schema/src/domain.ts";
import {
  EMPTY_BUNDLE,
  filterIdParts,
  formatFilterName,
  parseBundleSelection,
  parseFilterName,
} from "../../schema/src/domain.ts";
import type { PageCatalog } from "../../schema/src/page-catalog.ts";
import type { SelectionCatalog } from "../../schema/src/selection.ts";
import { selectFilters } from "../../schema/src/selection.ts";

export type { PageCatalog } from "../../schema/src/page-catalog.ts";
export { parsePageCatalog } from "../../schema/src/page-catalog.ts";

export interface AddressNames {
  bundle: BundleSelection;
  include: Array<Host | FilterId>;
  exclude: Array<Host | FilterId>;
}

export interface LoadedSelection {
  bundle: BundleSelection;
  ids: FilterId[];
  unknown: string[];
}

function membersOf(
  catalog: PageCatalog,
  bundle: BundleSelection,
): readonly FilterId[] | undefined {
  return bundle === EMPTY_BUNDLE ? [] : catalog.bundles.get(bundle);
}

/** Finds the shortest names that turn a bundle into the selected filters. */
export function namesFor(
  catalog: PageCatalog,
  bundle: BundleSelection,
  selected: Iterable<FilterId>,
): AddressNames {
  const members = new Set(membersOf(catalog, bundle));
  const wanted = new Set(selected);
  const wantedHosts = new Set([...wanted].map((id) => filterIdParts(id).host));

  const include = [...wanted]
    .filter((id) => !members.has(id))
    .map((id) => {
      const { host } = filterIdParts(id);
      return catalog.defaults.get(host) === id ? host : id;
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

export function buildAddress(baseUrl: BaseUrl, names: AddressNames): string {
  const query = toQuery(names);
  return new URL(
    `bundles/${names.bundle}${query ? `?${query}` : ""}`,
    baseUrl,
  ).toString();
}

export function readNames(
  params: URLSearchParams,
  key: "include" | "exclude",
): string[] {
  return params
    .getAll(key)
    .flatMap((value) => value.split(","))
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Selects the same filters as the list address. Undefined means an unknown bundle. */
export function loadSelection(
  catalog: PageCatalog,
  bundle: BundleSelection,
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
  catalog: SelectionCatalog,
  members: readonly FilterId[],
  include: readonly string[],
  exclude: readonly string[],
): { ids: FilterId[]; unknown: string[] } {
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
    catalog,
    members,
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
  const url = URL.parse(text.trim());
  if (!url) return undefined;
  const name = url.pathname.match(/\/bundles\/([^/]+)$/)?.[1];
  const bundle = name === undefined ? null : parseBundleSelection(name);
  return bundle === null
    ? undefined
    : loadSelection(catalog, bundle, url.searchParams);
}
