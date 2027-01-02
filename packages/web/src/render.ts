import { join } from "node:path";
import type {
  BaseUrl,
  BuildManifest,
  ManifestBundle,
  ManifestEntry,
  ManifestHost,
} from "../../schema/src/index.ts";
import { EMPTY_BUNDLE, parseBaseUrl } from "../../schema/src/index.ts";
import { buildAddress } from "./address.ts";
import { REPOSITORY_URL } from "./links.ts";

export type { BuildManifest, ManifestBundle, ManifestEntry, ManifestHost };

export interface VariantCatalogItem {
  entry: ManifestEntry;
  displayName: string;
  isDefault: boolean;
  rulesText: string;
  assets: string[];
}

export interface RenderCatalogInput {
  manifest: BuildManifest;
  variants: VariantCatalogItem[];
  baseUrl: BaseUrl;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function normalizeBaseUrl(baseUrl: string): BaseUrl {
  const trimmed = baseUrl.trim();
  if (!trimmed) throw new Error("Base URL must not be empty.");
  const scheme = /^([a-z][a-z0-9+.-]*:)/i.exec(trimmed)?.[1];
  if (scheme && scheme !== "http:" && scheme !== "https:") {
    throw new Error(
      `Invalid base URL protocol "${scheme}". Expected http: or https:.`,
    );
  }
  const parsed = parseBaseUrl(baseUrl);
  if (!parsed) {
    throw new Error("Base URL must not be empty.");
  }
  return parsed;
}

function collectTags(variants: readonly VariantCatalogItem[]): string[] {
  const tags = new Set<string>();
  for (const item of variants) {
    for (const tag of item.entry.tags) {
      tags.add(tag);
    }
  }
  return [...tags].sort((left, right) => left.localeCompare(right));
}

function countFilters(count: number): string {
  return count === 1 ? "1 filter" : `${count} filters`;
}

function renderStart(
  name: string,
  description: string,
  detail: string,
  checked: boolean,
): string {
  return [
    `<label class="choice">`,
    `  <input type="radio" name="bundle" value="${escapeHtml(name)}"${checked ? " checked" : ""}>`,
    `  <span><strong>${escapeHtml(name)}</strong> <span class="muted">${escapeHtml(detail)}</span><br>${escapeHtml(description)}</span>`,
    `</label>`,
  ].join("\n");
}

function renderAssetGallery(
  assets: readonly string[],
  displayName: string,
): string {
  if (assets.length === 0) return "";
  const images = assets.map((assetPath) => {
    const fileName = assetPath.split("/").pop() ?? assetPath;
    return `    <figure class="asset-item"><img src="${escapeHtml(assetPath)}" alt="${escapeHtml(`${displayName} preview (${fileName})`)}" loading="lazy"></figure>`;
  });
  return [`  <div class="asset-gallery">`, ...images, `  </div>`].join("\n");
}

function renderVariantCard(item: VariantCatalogItem, checked: boolean): string {
  const { entry, displayName, isDefault, rulesText, assets } = item;
  const ruleLabel =
    entry.ruleCount === 1 ? "1 rule" : `${entry.ruleCount} rules`;
  const searchBlob = [
    displayName,
    entry.host,
    entry.variant,
    entry.description,
    ...entry.tags,
  ]
    .join(" ")
    .toLowerCase();
  const tagsHtml = entry.tags
    .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
    .join("");
  const needs = entry.resolvedIncludes.map(
    (id) => `<code>${escapeHtml(id)}</code>`,
  );

  return [
    `<article class="card variant-card" data-tags="${escapeHtml(entry.tags.join(","))}" data-search="${escapeHtml(searchBlob)}">`,
    `  <header class="card-header">`,
    `    <h3 class="card-heading">`,
    `      <label class="choice">`,
    `        <input type="checkbox" name="filter" value="${escapeHtml(entry.id)}"${checked ? " checked" : ""}>`,
    `        <span class="card-title-group">`,
    `          <span class="card-title">${escapeHtml(displayName)}</span>`,
    `          <code class="filter-id">${escapeHtml(entry.id)}</code>`,
    `        </span>`,
    `      </label>`,
    `    </h3>`,
    isDefault ? `    <span class="default-label">Default</span>` : "",
    `  </header>`,
    `  <div class="card-body">`,
    `    <p>${escapeHtml(entry.description)}</p>`,
    needs.length > 0
      ? `    <p class="muted">Also adds ${needs.join(", ")}.</p>`
      : "",
    renderAssetGallery(assets, displayName),
    tagsHtml ? `    <div class="tag-list">${tagsHtml}</div>` : "",
    `  </div>`,
    `  <footer class="card-footer">`,
    `    <details class="rules-details">`,
    `      <summary>View ${escapeHtml(ruleLabel)}</summary>`,
    `      <pre tabindex="0"><code>${escapeHtml(rulesText)}</code></pre>`,
    `    </details>`,
    `    <a class="source-link" href="${escapeHtml(`${REPOSITORY_URL}/tree/main/filters/${entry.host}`)}">Source on GitHub<span class="sr-only"> for ${escapeHtml(displayName)}</span></a>`,
    `  </footer>`,
    `</article>`,
  ]
    .filter(Boolean)
    .join("\n");
}

export function renderHtml(input: RenderCatalogInput): string {
  const { manifest, variants, baseUrl } = input;
  const bundles = [...manifest.bundles.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  const tags = collectTags(variants);
  const normalizedBaseUrl = baseUrl;
  const start =
    bundles.find((bundle) => bundle.name === "all-defaults") ?? bundles[0];
  const startName = start?.name ?? EMPTY_BUNDLE;
  const startMembers = new Set(start?.members);

  const catalog = {
    ids: [...manifest.entries.keys()],
    defaults: Object.fromEntries(
      variants
        .filter((item) => item.isDefault)
        .map(({ entry }) => [entry.host, entry.id]),
    ),
    aliases: Object.fromEntries(manifest.aliases),
    bundles: Object.fromEntries(
      bundles.map((bundle) => [bundle.name, bundle.members]),
    ),
  };
  const startAddress =
    startMembers.size > 0
      ? buildAddress(normalizedBaseUrl, {
          bundle: startName,
          include: [],
          exclude: [],
        })
      : "";

  const tagButtons = [
    `<button type="button" class="tag-filter" data-tag="" aria-pressed="true">All</button>`,
    ...tags.map(
      (tag) =>
        `<button type="button" class="tag-filter" data-tag="${escapeHtml(tag)}" aria-pressed="false">${escapeHtml(tag)}</button>`,
    ),
  ].join("\n          ");

  const startsHtml = [
    ...bundles.map((bundle) =>
      renderStart(
        bundle.name,
        bundle.description,
        countFilters(bundle.members.length),
        bundle.name === startName,
      ),
    ),
    renderStart(
      EMPTY_BUNDLE,
      "Only the filters you select",
      "",
      startName === EMPTY_BUNDLE,
    ),
  ].join("\n");

  const variantsHtml =
    variants.length > 0
      ? variants
          .map((item) =>
            renderVariantCard(item, startMembers.has(item.entry.id)),
          )
          .join("\n")
      : `<p>No filters are available.</p>`;

  return `<!DOCTYPE html>
<html lang="en" data-base-url="${escapeHtml(normalizedBaseUrl.toString())}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>uBlock UX filters</title>
  <meta name="description" content="Filter lists for uBlock Origin that change how websites look and behave.">
  <link rel="stylesheet" href="styles.css">
  <script src="app.js" defer></script>
</head>
<body>
  <header class="site-header">
    <div class="container">
      <h1>uBlock UX filters</h1>
      <p>Filter lists for <a href="https://github.com/gorhill/uBlock#ublock-origin">uBlock Origin</a> that adjust how websites look and behave, such as adding dark themes or hiding sign-in prompts. Select your filters, then add the generated address to uBlock Origin.</p>
      <nav aria-label="Project">
        <a href="${REPOSITORY_URL}">Code on GitHub</a>
        <a href="${REPOSITORY_URL}/releases">Releases</a>
        <a href="${REPOSITORY_URL}/blob/main/LICENSE">MIT License</a>
      </nav>
    </div>
  </header>

  <main class="container">
    <noscript><p class="notice">This page needs JavaScript to build a custom address. You can still use the address below, which includes the ${escapeHtml(startName)} filters.</p></noscript>

    <section aria-labelledby="choose-heading">
      <h2 id="choose-heading">1. Choose filters</h2>
      <fieldset class="starts">
        <legend>Start with</legend>
        ${startsHtml}
      </fieldset>
      <div class="catalog-controls" role="search">
        <label for="catalog-search">Search filters</label>
        <input id="catalog-search" type="search" placeholder="Site, name, or description" autocomplete="off">
        <div class="tag-filters" role="group" aria-label="Show filters with tag">
          ${tagButtons}
        </div>
        <p id="catalog-count" class="muted" aria-live="polite">Showing ${variants.length} of ${variants.length} filters</p>
      </div>
      <div class="grid">
        ${variantsHtml}
      </div>
    </section>

    <section class="address-bar" aria-labelledby="address-heading">
      <h2 id="address-heading">2. Copy your address</h2>
      <p><span id="selected-count" aria-live="polite">${countFilters(startMembers.size)} selected</span> <span id="future-note" class="muted"></span></p>
      <div class="field">
        <input id="list-address" type="text" readonly spellcheck="false" aria-label="List address" value="${escapeHtml(startAddress)}">
        <button type="button" id="copy-address" class="button">Copy</button>
      </div>
      <p id="copy-status" role="status"></p>
    </section>

    <section aria-labelledby="add-heading">
      <h2 id="add-heading">3. Add it to uBlock Origin</h2>
      <ol>
        <li>Open the uBlock Origin dashboard and select <strong>Filter lists</strong>.</li>
        <li>Scroll to the bottom, expand <strong>Custom</strong>, and select <strong>Import...</strong></li>
        <li>Paste the address and select <strong>Apply changes</strong>.</li>
        <li>Reload the site that you want to change.</li>
      </ol>
    </section>

    <section aria-labelledby="manage-heading">
      <h2 id="manage-heading">Manage a list</h2>
      <h3>Change the filters</h3>
      <form id="load-form">
        <label for="load-address">Paste the address that you use now</label>
        <div class="field">
          <input id="load-address" type="text" inputmode="url" autocomplete="off" spellcheck="false" required>
          <button type="submit" class="button">Load</button>
        </div>
        <p id="load-status" role="status"></p>
      </form>
      <p>A different selection produces a different address. Import the new address in uBlock Origin, then remove the old one.</p>
      <h3>Update</h3>
      <p>uBlock Origin updates the list every ${escapeHtml(manifest.expires)}. To update it now, select the clock icon next to the list, then select <strong>Update now</strong>.</p>
      <h3>Remove</h3>
      <p>In <strong>Filter lists</strong>, select the trash icon next to the list, then select <strong>Apply changes</strong>.</p>
      <h3>Keep a fixed version</h3>
      <p>The addresses on this page always serve the latest filters. Each <a href="${REPOSITORY_URL}/releases">release</a> includes lists that do not change.</p>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container">
      <p>Your selections stay in the page address. Version <code>${escapeHtml(manifest.version)}</code> · Catalog data: <a href="manifest.json">manifest.json</a></p>
    </div>
  </footer>
  <script type="application/json" id="catalog-data">${JSON.stringify(catalog).replaceAll("<", "\\u003c")}</script>
</body>
</html>
`;
}

export function renderCss(): string {
  return `:root {
  color-scheme: light dark;
  --bg: #ffffff;
  --surface: #f6f8fa;
  --surface-raised: #ffffff;
  --surface-selected: #f0f6ff;
  --border: #d0d7de;
  --border-subtle: #e5e9ee;
  --control-border: #6e7781;
  --text: #1f2328;
  --text-muted: #59636e;
  --accent: #0969da;
  --accent-hover: #0757b5;
  --accent-text: #ffffff;
  --focus: #0969da;
  --code-bg: #eff1f3;
  --tag-bg: #eff1f3;
  --shadow-bar: 0 -4px 16px rgb(31 35 40 / 0.08);
  accent-color: var(--accent);
}

@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117;
    --surface: #161b22;
    --surface-raised: #161b22;
    --surface-selected: #132030;
    --border: #30363d;
    --border-subtle: #21262d;
    --control-border: #768390;
    --text: #e6edf3;
    --text-muted: #9198a1;
    --accent: #4493f8;
    --accent-hover: #64a8ff;
    --accent-text: #0d1117;
    --focus: #58a6ff;
    --code-bg: #1c2128;
    --tag-bg: #21262d;
    --shadow-bar: 0 -4px 16px rgb(0 0 0 / 0.35);
  }
}

/* Keep focused controls visible above the sticky address bar. */
html {
  scroll-padding-block-end: 11rem;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  line-height: 1.5;
  background-color: var(--bg);
  color: var(--text);
}

a {
  color: var(--accent);
  text-underline-offset: 0.15em;
}

a:hover {
  text-decoration-thickness: 2px;
}

h1,
h2,
h3,
p {
  margin: 0;
}

h1,
h2,
h3 {
  text-wrap: balance;
}

p,
li {
  text-wrap: pretty;
}

h1 {
  font-size: clamp(1.625rem, 1.35rem + 1vw, 2.125rem);
  line-height: 1.2;
  letter-spacing: -0.02em;
}

h2 {
  font-size: 1.25rem;
  line-height: 1.3;
  letter-spacing: -0.01em;
}

h3 {
  font-size: 1rem;
  line-height: 1.35;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.8125rem;
  overflow-wrap: anywhere;
}

.muted {
  color: var(--text-muted);
  font-size: 0.875rem;
}

.container {
  max-inline-size: 62rem;
  margin-inline: auto;
  padding-inline: 1.25rem;
}

.site-header {
  border-block-end: 1px solid var(--border);
  background-color: var(--surface);
  padding-block: 2rem 1.75rem;
}

.site-header .container {
  display: grid;
  gap: 0.75rem;
}

.site-header p,
main ol,
main section > p {
  max-inline-size: 62ch;
}

nav {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  padding-block-start: 0.25rem;
}

nav a {
  display: inline-flex;
  align-items: center;
  min-block-size: 1.5rem;
  font-size: 0.9375rem;
  font-weight: 500;
}

main.container {
  padding-block: 2rem 3rem;
  display: grid;
  gap: 2.5rem;
}

section {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.875rem;
}

ol {
  margin: 0;
  padding-inline-start: 1.5rem;
}

p + h3,
form + h3 {
  margin-block-start: 0.75rem;
}

li + li {
  margin-block-start: 0.375rem;
}

.notice {
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background-color: var(--surface);
}

.starts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(15rem, 100%), 1fr));
  gap: 0.625rem;
  margin: 0;
  padding: 0;
  border: 0;
  min-inline-size: 0;
}

.starts legend {
  padding: 0;
  margin-block-end: 0.5rem;
  font-weight: 600;
  font-size: 0.9375rem;
}

.choice {
  display: flex;
  gap: 0.625rem;
  align-items: flex-start;
  cursor: pointer;
  min-inline-size: 0;
}

.choice input {
  flex: none;
  inline-size: 1.125rem;
  block-size: 1.125rem;
  margin: 0.15rem 0 0;
  accent-color: var(--accent);
}

.starts .choice {
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background-color: var(--surface-raised);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.starts .choice:hover {
  border-color: var(--control-border);
}

.starts .choice:has(input[type="radio"]:checked) {
  background-color: var(--surface-selected);
  border-color: var(--accent);
}

.catalog-controls {
  display: grid;
  gap: 0.625rem;
  margin-block-start: 0.5rem;
}

label {
  font-weight: 600;
}

.starts label {
  font-weight: 400;
}

input[type="search"],
input[type="text"] {
  inline-size: 100%;
  min-inline-size: 0;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--control-border);
  border-radius: 0.375rem;
  background-color: var(--surface-raised);
  color: var(--text);
  font: inherit;
}

input[type="search"] {
  max-inline-size: 26rem;
}

.field {
  display: flex;
  gap: 0.5rem;
  max-inline-size: 44rem;
  margin-block: 0.25rem;
}

.address-bar .field {
  max-inline-size: none;
  margin-block-end: 0;
}

.button {
  flex: none;
  min-block-size: 2.375rem;
  padding: 0.5rem 1.25rem;
  border-radius: 0.375rem;
  border: 1px solid var(--accent);
  background-color: var(--accent);
  color: var(--accent-text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.button:hover:not(:disabled) {
  background-color: var(--accent-hover);
  border-color: var(--accent-hover);
}

.button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.tag-filters {
  display: flex;
  flex-wrap: wrap;
  flex-wrap: balance;
  gap: 0.375rem;
}

.tag-filter {
  min-block-size: 2rem;
  padding: 0.25rem 0.75rem;
  border-radius: 999px;
  border: 1px solid var(--control-border);
  background-color: var(--bg);
  color: var(--text);
  font: inherit;
  font-size: 0.875rem;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.tag-filter:hover:not([aria-pressed="true"]) {
  background-color: var(--surface);
}

.tag-filter[aria-pressed="true"] {
  background-color: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(22rem, 100%), 1fr));
  align-items: stretch;
  gap: 1rem;
}

.card {
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background-color: var(--surface-raised);
  padding: 1rem 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-inline-size: 0;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.card[hidden] {
  display: none;
}

.card:hover {
  border-color: var(--control-border);
}

.card:has(input:checked) {
  background-color: var(--surface-selected);
}

.card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
}

.card-heading {
  min-inline-size: 0;
}

.card-title-group {
  display: grid;
  gap: 0.125rem;
  min-inline-size: 0;
}

.card-title {
  font-weight: 600;
  font-size: 1rem;
  line-height: 1.3;
}

.filter-id {
  font-weight: 400;
  font-size: 0.8125rem;
  color: var(--text-muted);
}

.default-label {
  flex: none;
  font-size: 0.75rem;
  color: var(--text-muted);
  padding-block-start: 0.125rem;
}

.card-body {
  display: grid;
  gap: 0.625rem;
  min-inline-size: 0;
}

.tag-list {
  display: flex;
  flex-wrap: wrap;
  flex-wrap: balance;
  gap: 0.375rem;
}

.tag {
  padding: 0.125rem 0.5rem;
  border-radius: 0.25rem;
  font-size: 0.75rem;
  color: var(--text-muted);
  background-color: var(--tag-bg);
}

.card-footer {
  margin-block-start: auto;
  display: grid;
  gap: 0.625rem;
  border-block-start: 1px solid var(--border-subtle);
  padding-block-start: 0.75rem;
}

.source-link {
  font-size: 0.875rem;
  justify-self: start;
}

.address-bar {
  position: sticky;
  inset-block-end: 0;
  z-index: 10;
  gap: 0.375rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--border);
  border-block-start: 2px solid var(--accent);
  border-radius: 0.5rem 0.5rem 0 0;
  background-color: var(--surface);
  box-shadow: var(--shadow-bar);
}

.address-bar h2 {
  font-size: 1.0625rem;
}

.address-bar #copy-status:empty {
  display: none;
}

/* Short viewports have no room for a persistent bar. */
@media (max-height: 34rem) {
  html {
    scroll-padding-block-end: 0;
  }

  .address-bar {
    position: static;
    border-radius: 0.5rem;
    box-shadow: none;
  }
}

.asset-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
  gap: 0.5rem;
}

.asset-item {
  margin: 0;
}

.asset-item img {
  display: block;
  inline-size: 100%;
  block-size: auto;
  border-radius: 0.375rem;
  border: 1px solid var(--border);
}

.rules-details summary {
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 600;
  min-block-size: 1.5rem;
}

.rules-details pre {
  margin: 0.625rem 0 0;
  padding: 0.75rem;
  border-radius: 0.375rem;
  border: 1px solid var(--border-subtle);
  background-color: var(--code-bg);
  overflow-x: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  font-size: 0.8125rem;
  line-height: 1.45;
  max-block-size: 20rem;
}

.site-footer {
  border-block-start: 1px solid var(--border);
  padding-block: 1.5rem;
  color: var(--text-muted);
  font-size: 0.875rem;
}

.sr-only:where(:not(:focus-within, :active)) {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  inline-size: 1px !important;
  block-size: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

:focus-visible {
  outline: 3px solid var(--focus);
  outline-offset: 2px;
}

@media (pointer: coarse) {
  .tag-filter {
    min-block-size: 2.5rem;
    padding-inline: 0.875rem;
  }

  .button {
    min-block-size: 2.75rem;
  }
}

@media (forced-colors: active) {
  .starts .choice:has(input[type="radio"]:checked),
  .card:has(input:checked) {
    border-color: Highlight;
  }

  .tag-filter[aria-pressed="true"] {
    background-color: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;
}

export async function renderAppJs(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, "app.ts")],
    target: "browser",
    format: "iife",
  });
  const [output] = result.outputs;
  if (!output) throw new Error("The page script has no output.");
  return output.text();
}
