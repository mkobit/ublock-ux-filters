/// <reference lib="dom" />

import type {
  BundleSelection,
  FilterId,
  Tag,
} from "../../schema/src/domain.ts";
import {
  EMPTY_BUNDLE,
  parseBaseUrl,
  parseBundleSelection,
  parseFilterId,
  parseTag,
} from "../../schema/src/domain.ts";
import { parseJson } from "../../schema/src/readers.ts";
import type { LoadedSelection } from "./address.ts";
import {
  buildAddress,
  loadSelection,
  namesFor,
  parseAddress,
  parsePageCatalog,
  toQuery,
} from "./address.ts";

function byId<T extends HTMLElement>(id: string, type: { new (): T }): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing element #${id}`);
  return element;
}

const rawCatalog = parseJson(
  byId("catalog-data", window.HTMLElement).textContent ?? "",
);
const catalog = parsePageCatalog(rawCatalog);
function readBaseUrl() {
  const parsed = parseBaseUrl(
    document.documentElement.dataset.baseUrl || location.href,
  );
  if (parsed === null) throw new Error("Invalid catalog base URL");
  return parsed;
}
const baseUrl = readBaseUrl();

const search = byId("catalog-search", window.HTMLInputElement);
const visibleCount = byId("catalog-count", window.HTMLElement);
const selectedCount = byId("selected-count", window.HTMLElement);
const futureNote = byId("future-note", window.HTMLElement);
const address = byId("list-address", window.HTMLInputElement);
const copyButton = byId("copy-address", window.HTMLButtonElement);
const copyStatus = byId("copy-status", window.HTMLElement);
const loadForm = byId("load-form", window.HTMLFormElement);
const loadInput = byId("load-address", window.HTMLInputElement);
const loadStatus = byId("load-status", window.HTMLElement);

const cards = [...document.querySelectorAll<HTMLElement>(".variant-card")];
const ticks = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="filter"]'),
].flatMap((input): Array<{ input: HTMLInputElement; id: FilterId }> => {
  const id = parseFilterId(input.value);
  return id === null ? [] : [{ input, id }];
});
const starts = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="bundle"]'),
].flatMap(
  (input): Array<{ input: HTMLInputElement; bundle: BundleSelection }> => {
    const bundle = parseBundleSelection(input.value);
    return bundle === null ? [] : [{ input, bundle }];
  },
);
const tagButtons = [
  ...document.querySelectorAll<HTMLButtonElement>(".tag-filter"),
].flatMap((button): Array<{ button: HTMLButtonElement; tag: Tag | null }> => {
  const tagText = button.dataset.tag ?? "";
  return [{ button, tag: tagText === "" ? null : parseTag(tagText) }];
});

const startingBundle =
  starts.find(({ input }) => input.defaultChecked)?.bundle ?? EMPTY_BUNDLE;
let activeTag: Tag | null = null;

const currentBundle = () =>
  starts.find(({ input }) => input.checked)?.bundle ?? EMPTY_BUNDLE;
const currentIds = () =>
  ticks.filter(({ input }) => input.checked).map(({ id }) => id);

function showSelection() {
  const bundle = currentBundle();
  const ids = currentIds();
  const empty = ids.length === 0;
  selectedCount.textContent = empty
    ? "Select at least one filter."
    : `${ids.length} ${ids.length === 1 ? "filter" : "filters"} selected`;
  futureNote.textContent =
    empty || bundle === EMPTY_BUNDLE
      ? ""
      : `New filters in ${bundle} are included automatically.`;
  address.value = empty
    ? ""
    : buildAddress(baseUrl, namesFor(catalog, bundle, ids));
  copyButton.disabled = empty;
  copyStatus.textContent = "";
}

function showMatches() {
  const query = search.value.trim().toLowerCase();
  for (const card of cards) {
    const tags = (card.dataset.tags ?? "").split(",");
    card.hidden = !(
      (card.dataset.search ?? "").includes(query) &&
      (activeTag === null || tags.includes(activeTag))
    );
  }
  const visible = cards.filter((card) => !card.hidden).length;
  visibleCount.textContent = `Showing ${visible} of ${cards.length} filters`;
}

function setTag(tagText: string) {
  const tag =
    tagButtons.find(({ button }) => button.dataset.tag === tagText)?.tag ??
    null;
  activeTag = tagButtons.some(({ tag: buttonTag }) => buttonTag === tag)
    ? tag
    : null;
  for (const { button, tag: buttonTag } of tagButtons) {
    button.setAttribute("aria-pressed", String(buttonTag === activeTag));
  }
}

function applySelection(selection: Pick<LoadedSelection, "bundle" | "ids">) {
  for (const { input, bundle } of starts)
    input.checked = bundle === selection.bundle;
  for (const { input, id } of ticks) input.checked = selection.ids.includes(id);
  showSelection();
}

// Keeps the choices in the page address, so a reload or a bookmark restores them.
function savePageState() {
  if (location.protocol === "file:") return;
  const params = new URLSearchParams();
  if (search.value.trim()) params.set("q", search.value.trim());
  if (activeTag !== null) params.set("tag", activeTag);
  const bundle = currentBundle();
  if (bundle !== startingBundle) params.set("bundle", bundle);
  const query = [
    params.toString(),
    toQuery(namesFor(catalog, bundle, currentIds())),
  ]
    .filter(Boolean)
    .join("&");
  history.replaceState(
    null,
    "",
    `${location.pathname}${query ? `?${query}` : ""}${location.hash}`,
  );
}

function restorePageState() {
  const params = new URLSearchParams(location.search);
  search.value = params.get("q") ?? "";
  setTag(params.get("tag") ?? "");
  showMatches();
  const requestedText = params.get("bundle") ?? startingBundle;
  const requested = parseBundleSelection(requestedText);
  const loaded =
    requested === null ? undefined : loadSelection(catalog, requested, params);
  applySelection(
    loaded ?? {
      bundle: startingBundle,
      ids:
        startingBundle === EMPTY_BUNDLE
          ? []
          : [...(catalog.bundles.get(startingBundle) ?? [])],
    },
  );
}

search.addEventListener("input", () => {
  showMatches();
  savePageState();
});
for (const { button } of tagButtons) {
  button.addEventListener("click", () => {
    setTag(button.dataset.tag ?? "");
    showMatches();
    savePageState();
  });
}
for (const { input } of starts) {
  input.addEventListener("change", () => {
    const bundle = starts.find((item) => item.input === input)?.bundle ?? null;
    if (bundle === null) return;
    applySelection({
      bundle,
      ids:
        bundle === EMPTY_BUNDLE ? [] : [...(catalog.bundles.get(bundle) ?? [])],
    });
    savePageState();
  });
}
for (const { input } of ticks) {
  input.addEventListener("change", () => {
    showSelection();
    savePageState();
  });
}

address.addEventListener("focus", () => address.select());
copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(address.value);
    copyStatus.textContent = "Copied. Now import it in uBlock Origin.";
  } catch {
    address.focus();
    address.select();
    copyStatus.textContent =
      "The browser did not allow the copy. The address is selected, so copy it yourself.";
  }
});

loadForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const loaded = parseAddress(catalog, loadInput.value);
  if (!loaded) {
    loadStatus.textContent =
      "This is not a list address from this page. It must contain /bundles/ and a known bundle name.";
    return;
  }
  // Show all filters, so that the search does not hide a part of the loaded list.
  search.value = "";
  setTag("");
  showMatches();
  applySelection(loaded);
  savePageState();
  const skipped =
    loaded.unknown.length > 0
      ? ` These names are not in the catalog now: ${loaded.unknown.join(", ")}.`
      : "";
  loadStatus.textContent = `Loaded ${loaded.ids.length} ${loaded.ids.length === 1 ? "filter" : "filters"}.${skipped} Change the selections above, then copy the new address.`;
});

restorePageState();
window.addEventListener("popstate", restorePageState);
