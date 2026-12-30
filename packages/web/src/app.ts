/// <reference lib="dom" />
import { EMPTY_BUNDLE } from "../../schema/src/index.ts";
import type { LoadedSelection, PageCatalog } from "./address.ts";
import {
  buildAddress,
  loadSelection,
  namesFor,
  parseAddress,
  toQuery,
} from "./address.ts";

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing element #${id}`);
  return element as T;
}

const catalog = JSON.parse(
  byId("catalog-data").textContent ?? "",
) as PageCatalog;
const baseUrl = document.documentElement.dataset.baseUrl || location.href;

const search = byId<HTMLInputElement>("catalog-search");
const visibleCount = byId("catalog-count");
const selectedCount = byId("selected-count");
const futureNote = byId("future-note");
const address = byId<HTMLInputElement>("list-address");
const copyButton = byId<HTMLButtonElement>("copy-address");
const copyStatus = byId("copy-status");
const loadForm = byId<HTMLFormElement>("load-form");
const loadInput = byId<HTMLInputElement>("load-address");
const loadStatus = byId("load-status");

const cards = [...document.querySelectorAll<HTMLElement>(".variant-card")];
const ticks = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="filter"]'),
];
const starts = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="bundle"]'),
];
const tagButtons = [
  ...document.querySelectorAll<HTMLButtonElement>(".tag-filter"),
];

const startingBundle =
  starts.find((input) => input.defaultChecked)?.value ?? EMPTY_BUNDLE;
let activeTag = "";

const currentBundle = () =>
  starts.find((input) => input.checked)?.value ?? EMPTY_BUNDLE;
const currentIds = () =>
  ticks.filter((input) => input.checked).map((input) => input.value);

function showSelection() {
  const bundle = currentBundle();
  const ids = currentIds();
  const empty = ids.length === 0;
  selectedCount.textContent = empty
    ? "Tick at least one filter."
    : `${ids.length} ${ids.length === 1 ? "filter" : "filters"} selected`;
  futureNote.textContent =
    empty || bundle === EMPTY_BUNDLE
      ? ""
      : `New filters in ${bundle} are added to this list for you.`;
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
      (activeTag === "" || tags.includes(activeTag))
    );
  }
  const visible = cards.filter((card) => !card.hidden).length;
  visibleCount.textContent = `Showing ${visible} of ${cards.length} filters`;
}

function setTag(tag: string) {
  activeTag = tagButtons.some((button) => button.dataset.tag === tag)
    ? tag
    : "";
  for (const button of tagButtons) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.tag === activeTag),
    );
  }
}

function applySelection(selection: Pick<LoadedSelection, "bundle" | "ids">) {
  const ids = new Set(selection.ids);
  for (const input of starts) input.checked = input.value === selection.bundle;
  for (const input of ticks) input.checked = ids.has(input.value);
  showSelection();
}

// Keeps the choices in the page address, so a reload or a bookmark restores them.
function savePageState() {
  if (location.protocol === "file:") return;
  const params = new URLSearchParams();
  if (search.value.trim()) params.set("q", search.value.trim());
  if (activeTag) params.set("tag", activeTag);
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
  applySelection(
    loadSelection(catalog, params.get("bundle") ?? startingBundle, params) ?? {
      bundle: startingBundle,
      ids: catalog.bundles[startingBundle] ?? [],
    },
  );
}

search.addEventListener("input", () => {
  showMatches();
  savePageState();
});
for (const button of tagButtons) {
  button.addEventListener("click", () => {
    setTag(button.dataset.tag ?? "");
    showMatches();
    savePageState();
  });
}
for (const input of starts) {
  input.addEventListener("change", () => {
    applySelection({
      bundle: input.value,
      ids: catalog.bundles[input.value] ?? [],
    });
    savePageState();
  });
}
for (const input of ticks) {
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
  loadStatus.textContent = `Loaded ${loaded.ids.length} ${loaded.ids.length === 1 ? "filter" : "filters"}.${skipped} Change the ticks above, then copy the new address.`;
});

restorePageState();
window.addEventListener("popstate", restorePageState);
