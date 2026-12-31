import type { FilterId, FilterName, Host } from "./domain.ts";
import { filterIdParts, formatFilterName } from "./domain.ts";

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
