import { beforeAll, describe, expect, test } from "bun:test";
import type { Element } from "happy-dom";
import { Window } from "happy-dom";
import {
  filterIdParts,
  parseBaseUrl,
  parseBuildManifest,
  parseBundleSelection,
  parseFilterId,
} from "../../schema/src/index.ts";
import {
  buildAddress,
  loadSelection,
  namesFor,
  parseAddress,
  parsePageCatalog,
  selectAddressFilters,
} from "./address.ts";
import type { VariantCatalogItem } from "./render.ts";
import { renderAppJs, renderHtml } from "./render.ts";

const BASE = "https://lists.example.test/";
const baseUrl = parseBaseUrl(BASE);
if (baseUrl === null) throw new Error("Invalid test base URL");
const defaults: Record<string, string> = {
  "alpha.com": "alpha.com/dark",
  "beta.com": "beta.com/quiet",
};
const tagsById: Record<string, string[]> = {
  "alpha.com/dark": ["dark-mode"],
  "alpha.com/light": ["ux"],
  "beta.com/quiet": ["ux"],
  "gamma.com/dark": ["dark-mode"],
};
const ids = Object.keys(tagsById);
const bundles: Record<string, string[]> = {
  "all-defaults": ["alpha.com/dark", "beta.com/quiet"],
  "dark-mode": ["alpha.com/dark", "gamma.com/dark"],
};
const catalog = parsePageCatalog({
  ids,
  defaults,
  aliases: { "alpha.com/old": "alpha.com/light" },
  bundles,
});

function fixtureBundle(text: string) {
  const bundle = parseBundleSelection(text);
  if (bundle === null) throw new Error(`Invalid bundle fixture: ${text}`);
  return bundle;
}

function fixtureId(text: string) {
  const id = parseFilterId(text);
  if (id === null) throw new Error(`Invalid ID fixture: ${text}`);
  return id;
}

describe("list addresses", () => {
  test("reports the field path for an invalid embedded catalog shape", () => {
    expect(() =>
      parsePageCatalog({
        ids: [],
        defaults: {},
        aliases: {},
        bundles: { "all-defaults": ["alpha.com/dark", 42] },
      }),
    ).toThrow("bundles.all-defaults[1] must be a nonempty string");
  });

  const subsets = Array.from({ length: 2 ** ids.length }, (_, bits) =>
    ids.filter((_id, index) => bits & (1 << index)),
  );

  test.each(["none", ...Object.keys(bundles)])(
    "an address from %s selects exactly the filters that were chosen",
    (bundle) => {
      for (const chosen of subsets) {
        const url = new URL(
          buildAddress(
            baseUrl,
            namesFor(catalog, fixtureBundle(bundle), chosen.map(fixtureId)),
          ),
        );
        const names = (key: string) =>
          url.searchParams.get(key)?.split(",") ?? [];
        const served = selectAddressFilters(
          { ...catalog, aliases: new Map() },
          (bundles[bundle] ?? []).map(fixtureId),
          names("include"),
          names("exclude"),
        );
        expect<unknown>(served).toEqual({ ids: chosen, unknown: [] });
        expect<unknown>(parseAddress(catalog, url.href)).toEqual({
          bundle,
          ...served,
        });
      }
    },
  );

  test("an address uses a site name when it means the same", () => {
    const address = (bundle: string, chosen: string[]) =>
      buildAddress(
        baseUrl,
        namesFor(catalog, fixtureBundle(bundle), chosen.map(fixtureId)),
      );
    expect(address("none", ["beta.com/quiet", "alpha.com/light"])).toBe(
      `${BASE}bundles/none?include=alpha.com/light,beta.com`,
    );
    expect(address("all-defaults", ["beta.com/quiet"])).toBe(
      `${BASE}bundles/all-defaults?exclude=alpha.com`,
    );
    expect(address("all-defaults", ["alpha.com/light", "beta.com/quiet"])).toBe(
      `${BASE}bundles/all-defaults?include=alpha.com/light&exclude=alpha.com/dark`,
    );
  });

  test("loads encoded addresses, retired names, and reports unknown names", () => {
    expect<unknown>(
      parseAddress(
        catalog,
        ` ${BASE}bundles/none?include=alpha.com%2Fold%2Cgone.com `,
      ),
    ).toEqual({
      bundle: "none",
      ids: ["alpha.com/light"],
      unknown: ["gone.com"],
    });
  });

  test.each(["", "all-defaults", `${BASE}`, `${BASE}bundles/other`])(
    "rejects %p",
    (text) => {
      expect<unknown>(parseAddress(catalog, text)).toBeUndefined();
    },
  );

  test("does not take a bundle name from the object prototype", () => {
    expect(
      loadSelection(
        catalog,
        fixtureBundle("constructor"),
        new URLSearchParams(),
      ),
    ).toBeUndefined();
  });
});

describe("page", () => {
  let html: string;
  let script: string;

  beforeAll(async () => {
    const entries = ids.map((id) => {
      const { host, variant } = filterIdParts(fixtureId(id));
      return {
        id,
        host,
        variant,
        description: `${variant} rules`,
        tags: tagsById[id] ?? [],
        resolvedIncludes: [],
        fragmentPath: `raw/${id}.txt`,
        ruleCount: 1,
        sha256: "0".repeat(64),
      };
    });
    const manifest = parseBuildManifest({
      version: "abc1234",
      generatedAt: "2026-01-01T00:00:00.000Z",
      expires: "4 days",
      hosts: Object.fromEntries(
        [...new Set(entries.map((entry) => entry.host))].map((host) => {
          const defaultId = defaults[host];
          return [
            host,
            {
              displayName: host,
              variants: entries
                .filter((entry) => entry.host === host)
                .map((entry) => entry.variant),
              ...(defaultId === undefined
                ? {}
                : {
                    defaultVariant: filterIdParts(fixtureId(defaultId)).variant,
                  }),
            },
          ];
        }),
      ),
      bundles: Object.fromEntries(
        Object.entries(bundles).map(([name, members]) => [
          name,
          {
            name,
            description: name,
            path: `bundles/${name}.txt`,
            members,
          },
        ]),
      ),
      aliases: {},
      entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
    });
    const variants: VariantCatalogItem[] = [...manifest.entries.values()].map(
      (entry) => ({
        entry,
        displayName: entry.host,
        isDefault: defaults[entry.host] === entry.id,
        rulesText: `${entry.host}##.ad`,
        assets: [],
      }),
    );
    html = renderHtml({ manifest, variants, baseUrl });
    script = await renderAppJs();
  });

  function open(query = "") {
    const window = new Window({ url: `https://page.example.test/${query}` });
    const { document } = window;
    document.write(html.replace(/<script src="app\.js"[^>]*><\/script>/, ""));
    const copied: string[] = [];
    let copyWorks = true;
    const clipboard = {
      async writeText(text: string) {
        if (!copyWorks) throw new Error("denied");
        copied.push(text);
      },
    };
    new Function(
      "window",
      "document",
      "location",
      "history",
      "navigator",
      script,
    )(window, document, window.location, window.history, { clipboard });

    const element = <T extends Element>(
      selector: string,
      type: { new (): T },
    ): T => {
      const element = document.querySelector(selector);
      if (!(element instanceof type)) {
        throw new Error(`Missing expected element ${selector}`);
      }
      return element;
    };
    const input = (selector: string) =>
      element(selector, window.HTMLInputElement);
    return {
      window,
      copied,
      blockCopy: () => {
        copyWorks = false;
      },
      input,
      button: (selector: string) => element(selector, window.HTMLButtonElement),
      click: (selector: string) =>
        element(selector, window.HTMLElement).click(),
      text: (id: string) => document.getElementById(id)?.textContent ?? "",
      address: () => input("#list-address").value,
      ticked: () =>
        [...document.querySelectorAll('input[name="filter"]:checked')].map(
          (element) => element.getAttribute("value"),
        ),
      visible: () =>
        [...document.querySelectorAll(".variant-card:not([hidden])")].map(
          (card) => card.querySelector("input")?.getAttribute("value"),
        ),
      type: (selector: string, value: string) => {
        input(selector).value = value;
        const event = new window.Event("input", { bubbles: true });
        input(selector).dispatchEvent(event);
      },
    };
  }

  test("starts with an address that works", () => {
    const page = open();
    expect(page.ticked()).toEqual(["alpha.com/dark", "beta.com/quiet"]);
    expect(page.address()).toBe(`${BASE}bundles/all-defaults`);
    expect(page.text("selected-count")).toBe("2 filters selected");
    expect(page.text("future-note")).toContain("all-defaults");
  });

  test("changes the address with the ticks and copies it", async () => {
    const page = open();
    page.click('input[value="alpha.com/dark"]');
    expect(page.address()).toBe(
      `${BASE}bundles/all-defaults?exclude=alpha.com`,
    );
    page.click("#copy-address");
    await Bun.sleep(0);
    expect(page.copied).toEqual([page.address()]);
    expect(page.text("copy-status")).toStartWith("Copied");
  });

  test("tells the person when the browser blocks the copy", async () => {
    const page = open();
    page.blockCopy();
    page.click("#copy-address");
    await Bun.sleep(0);
    expect(page.text("copy-status")).toContain("copy it yourself");
  });

  test("gives no address when no filter is ticked", () => {
    const page = open();
    page.click('input[value="none"]');
    expect(page.ticked()).toEqual([]);
    expect(page.address()).toBe("");
    expect(page.button("#copy-address").disabled).toBe(true);
    page.click('input[value="beta.com/quiet"]');
    expect(page.address()).toBe(`${BASE}bundles/none?include=beta.com`);
    expect(page.text("selected-count")).toBe("1 filter selected");
    expect(page.text("future-note")).toBe("");
  });

  test("restores the choices from the page address", () => {
    const first = open();
    first.click('input[value="dark-mode"]');
    first.click('input[value="alpha.com/dark"]');
    first.type("#catalog-search", "gamma");
    first.click('button[data-tag="dark-mode"]');

    const second = open(first.window.location.search);
    expect(second.address()).toBe(first.address());
    expect(second.ticked()).toEqual(["gamma.com/dark"]);
    expect(second.visible()).toEqual(["gamma.com/dark"]);
  });

  test("ignores page values that it does not know", () => {
    const page = open("?bundle=other&tag=other&include=gone.com");
    expect(page.address()).toBe(`${BASE}bundles/all-defaults`);
    expect(page.visible()).toEqual(ids);
  });

  test("shows only the filters that match the search and the tag", () => {
    const page = open();
    page.type("#catalog-search", " DARK ");
    expect(page.visible()).toEqual(["alpha.com/dark", "gamma.com/dark"]);
    page.click('button[data-tag="ux"]');
    expect(page.visible()).toEqual([]);
    expect(page.text("catalog-count")).toBe("Showing 0 of 4 filters");
    page.type("#catalog-search", "");
    expect(page.visible()).toEqual(["alpha.com/light", "beta.com/quiet"]);
  });

  test("loads an address and shows all its filters", () => {
    const page = open("?q=nothing");
    page.input("#load-address").value =
      `${BASE}bundles/dark-mode?include=beta.com,gone.com&exclude=alpha.com`;
    page.click("#load-form button");
    expect(page.ticked()).toEqual(["beta.com/quiet", "gamma.com/dark"]);
    expect(page.visible()).toEqual(ids);
    expect(page.address()).toBe(
      `${BASE}bundles/dark-mode?include=beta.com&exclude=alpha.com`,
    );
    expect(page.text("load-status")).toContain("gone.com");
  });

  test("keeps the choices when a pasted address is not a list address", () => {
    const page = open();
    page.input("#load-address").value = "https://example.com/";
    page.click("#load-form button");
    expect(page.address()).toBe(`${BASE}bundles/all-defaults`);
    expect(page.text("load-status")).toContain("not a list address");
  });
});
