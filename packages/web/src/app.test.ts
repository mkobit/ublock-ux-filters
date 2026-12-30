import { beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { selectFilters } from "../../schema/src/index.ts";
import type { PageCatalog } from "./address.ts";
import {
  buildAddress,
  loadSelection,
  namesFor,
  parseAddress,
} from "./address.ts";
import type { BuildManifest, VariantCatalogItem } from "./render.ts";
import { renderAppJs, renderHtml } from "./render.ts";

const BASE = "https://lists.example.test/";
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
const catalog: PageCatalog = {
  ids,
  defaults,
  aliases: { "alpha.com/old": "alpha.com/light" },
  bundles,
};

describe("list addresses", () => {
  const subsets = Array.from({ length: 2 ** ids.length }, (_, bits) =>
    ids.filter((_id, index) => bits & (1 << index)),
  );

  test.each(["none", ...Object.keys(bundles)])(
    "an address from %s selects exactly the filters that were chosen",
    (bundle) => {
      for (const chosen of subsets) {
        const url = new URL(
          buildAddress(BASE, namesFor(catalog, bundle, chosen)),
        );
        const names = (key: string) =>
          url.searchParams.get(key)?.split(",") ?? [];
        const served = selectFilters(
          {
            ids: new Set(ids),
            defaults: new Map(Object.entries(defaults)),
            aliases: new Map(),
          },
          bundles[bundle] ?? [],
          names("include"),
          names("exclude"),
        );
        expect(served).toEqual({ ids: chosen, unknown: [] });
        expect(parseAddress(catalog, url.href)).toEqual({
          bundle,
          ...served,
        });
      }
    },
  );

  test("an address uses a site name when it means the same", () => {
    const address = (bundle: string, chosen: string[]) =>
      buildAddress(BASE, namesFor(catalog, bundle, chosen));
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
    expect(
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
      expect(parseAddress(catalog, text)).toBeUndefined();
    },
  );

  test("does not take a bundle name from the object prototype", () => {
    expect(
      loadSelection(catalog, "constructor", new URLSearchParams()),
    ).toBeUndefined();
  });
});

describe("page", () => {
  let html: string;
  let script: string;

  beforeAll(async () => {
    const variants: VariantCatalogItem[] = ids.map((id) => {
      const [host = "", variant = ""] = id.split("/");
      return {
        entry: {
          id: id as VariantCatalogItem["entry"]["id"],
          host,
          variant,
          description: `${variant} rules`,
          tags: tagsById[id] ?? [],
          resolvedIncludes: [],
          fragmentPath: `raw/${id}.txt`,
          ruleCount: 1,
          sha256: "0",
        },
        displayName: host,
        isDefault: defaults[host] === id,
        rulesText: `${host}##.ad`,
        assets: [],
      };
    });
    const manifest: BuildManifest = {
      version: "abc1234",
      generatedAt: "2026-01-01T00:00:00.000Z",
      expires: "4 days",
      hosts: {},
      bundles: Object.fromEntries(
        Object.entries(bundles).map(([name, members]) => [
          name,
          {
            name,
            description: name,
            path: `bundles/${name}.txt`,
            members: members as VariantCatalogItem["entry"]["id"][],
          },
        ]),
      ),
      aliases: {},
      entries: Object.fromEntries(
        variants.map(({ entry }) => [entry.id, entry]),
      ),
    };
    html = renderHtml({ manifest, variants, baseUrl: BASE });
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

    const input = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Missing ${selector}`);
      return element as unknown as HTMLInputElement;
    };
    return {
      window,
      copied,
      blockCopy: () => {
        copyWorks = false;
      },
      input,
      click: (selector: string) => input(selector).click(),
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
        input(selector).dispatchEvent(
          new window.Event("input", { bubbles: true }) as unknown as Event,
        );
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
    expect(page.input("#copy-address").disabled).toBe(true);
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
