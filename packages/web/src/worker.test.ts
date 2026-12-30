import { describe, expect, it } from "bun:test";
import { MAX_FILTERS, MAX_NAMES } from "./limits.ts";
import worker, { type WorkerEnv } from "./worker.ts";

const ORIGIN = "https://filters.example";
const RELEASE_FILE = "! Title: dark\nshop.example##.dark\n";

function entry(host: string, variant: string, resolvedIncludes: string[] = []) {
  return {
    id: `${host}/${variant}`,
    host,
    variant,
    description: variant,
    tags: [],
    resolvedIncludes,
    fragmentPath: `raw/${host}/${variant}.txt`,
    ruleCount: 1,
    sha256: "a".repeat(64),
  };
}

function createManifest(
  entries = [
    entry("news.example", "clean"),
    entry("news.example", "dark", ["shared.example/base"]),
    entry("shared.example", "base"),
    entry("shop.example", "dark"),
  ],
) {
  const customEntries =
    entries.length > 0 && entries[0]?.host !== "news.example";
  return {
    version: "abc1234",
    generatedAt: "2026-01-01T00:00:00.000Z",
    expires: "1 day",
    hosts: customEntries
      ? Object.fromEntries(
          entries.map((item) => [
            item.host,
            { displayName: item.host, variants: [item.variant] },
          ]),
        )
      : {
          "news.example": {
            displayName: "News",
            defaultVariant: "clean",
            variants: ["clean", "dark"],
          },
          "shared.example": { displayName: "Shared", variants: ["base"] },
          "shop.example": {
            displayName: "Shop",
            defaultVariant: "dark",
            variants: ["dark"],
          },
        },
    bundles: customEntries
      ? {}
      : {
          dark: {
            name: "dark",
            description: "Dark",
            path: "bundles/dark.txt",
            members: ["shop.example/dark"],
          },
        },
    aliases: customEntries ? {} : { "shop.example/black": "shop.example/dark" },
    entries: Object.fromEntries(entries.map((item) => [item.id, item])),
  };
}

function createEnv(
  options: {
    manifest?: unknown;
    without?: string;
    files?: Record<string, string>;
  } = {},
) {
  const manifest = options.manifest ?? createManifest();
  const assets: Record<string, string> = {
    "/index.html": "<h1>Catalog</h1>",
    "/manifest.json":
      typeof manifest === "string" ? manifest : JSON.stringify(manifest),
    "/bundles/dark.txt": RELEASE_FILE,
    "/raw/news.example/clean.txt":
      "! Title: Clean\n! Expires: 9 days\nnews.example##.clean\n",
    "/raw/news.example/dark.txt": "news.example##.dark\n",
    "/raw/shared.example/base.txt": "shared.example##.base\n",
    "/raw/shop.example/dark.txt": "shop.example##.dark\n",
    ...options.files,
  };
  if (options.without) delete assets[options.without];
  const env: WorkerEnv = {
    ASSETS: {
      async fetch(input) {
        const url = typeof input === "string" ? input : input.url;
        const body = assets[new URL(url).pathname];
        return new Response(body ?? "Not Found", {
          status: body === undefined ? 404 : 200,
        });
      },
    },
  };
  return env;
}

function get(path: string, env = createEnv(), init?: RequestInit) {
  return worker.fetch(new Request(`${ORIGIN}${path}`, init), env);
}

async function rules(path: string) {
  const response = await get(path);
  expect(response.status).toBe(200);
  return (await response.text())
    .split("\n")
    .filter((line) => line.includes("##"));
}

describe("bundle endpoint", () => {
  it("serves the release file for a bundle with no query", async () => {
    const response = await get("/bundles/dark");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(RELEASE_FILE);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("ignores the parameter that uBlock Origin adds", async () => {
    const response = await get("/bundles/dark?_=12");
    expect(await response.text()).toBe(RELEASE_FILE);
  });

  it("adds, removes, and combines filters", async () => {
    expect(await rules("/bundles/none?include=news.example")).toEqual([
      "news.example##.clean",
    ]);
    expect(await rules("/bundles/dark?include=news.example")).toEqual([
      "news.example##.clean",
      "shop.example##.dark",
    ]);
    expect(
      await rules(
        "/bundles/dark?include=news.example/clean&exclude=shop.example",
      ),
    ).toEqual(["news.example##.clean"]);
  });

  it("adds a second filter to a site that already has one", async () => {
    expect(
      await rules("/bundles/none?include=news.example/clean,news.example/dark"),
    ).toEqual([
      "news.example##.clean",
      "shared.example##.base",
      "news.example##.dark",
    ]);
  });

  it("answers 304 when the client has the same rules", async () => {
    const paths = [
      "/bundles/dark",
      "/bundles/none?include=news.example,shop.example",
    ];
    for (const path of paths) {
      const etag = (await get(path)).headers.get("ETag") ?? "";
      expect(etag).toMatch(/^W\/"[0-9a-f]{64}"$/);
      for (const sent of [etag, `"old", ${etag}`, etag.slice(2)]) {
        const again = await get(path, createEnv(), {
          headers: { "If-None-Match": sent },
        });
        expect(again.status).toBe(304);
        expect(await again.text()).toBe("");
        expect(again.headers.get("ETag")).toBe(etag);
        expect(again.headers.get("Cache-Control")).toBe("public, max-age=300");
      }
      const changed = await get(path, createEnv(), {
        headers: { "If-None-Match": '"old"' },
      });
      expect(changed.status).toBe(200);
    }
  });

  it("changes the ETag with the rules, not with the version", async () => {
    const tag = async (env: WorkerEnv) =>
      (await get("/bundles/none?include=news.example", env)).headers.get(
        "ETag",
      );
    const before = await tag(createEnv());
    expect(
      await tag(
        createEnv({ manifest: { ...createManifest(), version: "new" } }),
      ),
    ).toBe(before);
    expect(
      await tag(
        createEnv({ files: { "/raw/news.example/clean.txt": "x##.y\n" } }),
      ),
    ).not.toBe(before);
  });

  it("keeps an excluded filter that a selected filter needs", async () => {
    expect(
      await rules(
        "/bundles/none?include=news.example/dark&exclude=shared.example",
      ),
    ).toEqual(["shared.example##.base", "news.example##.dark"]);
  });

  it("gives the same ETag when only the order of names changes", async () => {
    const tag = async (query: string) =>
      (await get(`/bundles/none?${query}`)).headers.get("ETag");
    expect(await tag("include=news.example,shop.example")).toBe(
      await tag("_=5&include=shop.example&include=news.example,news.example"),
    );
  });

  it("puts the filters that a filter needs before it", async () => {
    expect(await rules("/bundles/none?include=news.example/dark")).toEqual([
      "shared.example##.base",
      "news.example##.dark",
    ]);
  });

  it("reads encoded names, repeated parameters, and retired names", async () => {
    const both = ["news.example##.clean", "shop.example##.dark"];
    expect(
      await rules(
        "/bundles/none?include=news.example%2Fclean%2C%20shop.example",
      ),
    ).toEqual(both);
    expect(
      await rules(
        "/bundles/none?include=news.example&include=shop.example/black",
      ),
    ).toEqual(both);
  });

  it("writes one header and removes the headers of each filter", async () => {
    const text = await (await get("/bundles/none?include=news.example")).text();
    expect(text).toBe(
      [
        "! Title: none (custom)",
        "! Expires: 1 day",
        "! Version: abc1234",
        "! Homepage: https://github.com/mkobit/ublock-ux-filters",
        "! Included: news.example/clean",
        "",
        "news.example##.clean",
        "",
      ].join("\n"),
    );
  });

  it("skips unknown names and lists them, so updates continue", async () => {
    const text = await (
      await get(
        "/bundles/dark?include=gone.example,news.example/old&exclude=x.example",
      )
    ).text();
    expect(text).toContain(
      "! Skipped unknown names: gone.example, news.example/old, x.example\n",
    );
    expect(text).toContain("shop.example##.dark");
  });

  it("never writes text from the address as a rule", async () => {
    const attack = encodeURIComponent("x\nbank.example##body");
    const text = await (await get(`/bundles/dark?include=${attack}`)).text();
    expect(text).not.toContain("bank.example");
    expect(text).toContain("! Skipped unknown names: (invalid name)");

    const failed = await get(`/bundles/none?include=${attack}`);
    expect(failed.status).toBe(400);
    expect(await failed.text()).not.toContain("bank.example");
  });

  it("returns 400 when no filters are left", async () => {
    for (const path of [
      "/bundles/none",
      "/bundles/none?include=%20,",
      "/bundles/none?include=toString,__proto__",
      "/bundles/none?include=shared.example",
      "/bundles/dark?exclude=shop.example",
    ]) {
      const response = await get(path);
      expect(response.status).toBe(400);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.text()).toContain("No filters are selected");
    }
  });

  it("returns 404 for an unknown bundle and names the bundles", async () => {
    for (const name of ["missing", "dark.txt", "", "toString", "dark/x"]) {
      const response = await get(`/bundles/${name}`);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Unknown bundle. Use: dark, none\n");
    }
  });

  it("limits the number of names and filters", async () => {
    const names = Array.from(
      { length: MAX_NAMES + 1 },
      (_, i) => `s${i}.example`,
    );
    const tooManyNames = await get(`/bundles/none?include=${names.join(",")}`);
    expect(tooManyNames.status).toBe(400);
    expect(await tooManyNames.text()).toContain(`maximum ${MAX_NAMES}`);

    const entries = names.slice(0, MAX_FILTERS + 1).map((n) => entry(n, "a"));
    const include = entries.map((item) => item.id).join(",");
    const tooManyFilters = await get(
      `/bundles/none?include=${include}`,
      createEnv({ manifest: createManifest(entries) }),
    );
    expect(tooManyFilters.status).toBe(400);
    expect(await tooManyFilters.text()).toContain(`maximum ${MAX_FILTERS}`);
  });

  it("answers HEAD with no body and rejects other methods", async () => {
    for (const path of [
      "/bundles/dark",
      "/bundles/none?include=news.example",
    ]) {
      const head = await get(path, createEnv(), { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("Content-Type")).toBe(
        "text/plain; charset=utf-8",
      );
      expect(await head.text()).toBe("");
    }
    const post = await get("/bundles/dark", createEnv(), { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("Allow")).toBe("GET, HEAD");
  });

  it("returns 500 when build files are missing or not valid", async () => {
    const custom = "/bundles/none?include=news.example";
    for (const [path, env] of [
      [custom, createEnv({ without: "/manifest.json" })],
      [custom, createEnv({ manifest: "{not-json" })],
      [custom, createEnv({ manifest: { entries: {} } })],
      [custom, createEnv({ without: "/raw/news.example/clean.txt" })],
      ["/bundles/dark", createEnv({ without: "/bundles/dark.txt" })],
    ] as const) {
      const response = await get(path, env);
      expect(response.status).toBe(500);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("reports the field path for an invalid nested manifest field", async () => {
    const manifest = createManifest();
    const invalidManifest: unknown = {
      ...manifest,
      entries: {
        ...manifest.entries,
        "news.example/clean": {
          ...manifest.entries["news.example/clean"],
          ruleCount: "one",
        },
      },
    };

    const response = await get(
      "/bundles/none?include=news.example",
      createEnv({ manifest: invalidManifest }),
    );

    expect(response.status).toBe(500);
    expect(await response.text()).toBe(
      "Failed to load filter manifest. entries.news.example/clean.ruleCount must be a nonnegative integer\n",
    );
  });
});

describe("other paths", () => {
  it("serves static files", async () => {
    const response = await get("/index.html");
    expect(await response.text()).toBe("<h1>Catalog</h1>");
  });

  it("returns 502 when static files are not available", async () => {
    const env: WorkerEnv = {
      ASSETS: { fetch: () => Promise.reject(new Error("offline")) },
    };
    expect((await get("/index.html", env)).status).toBe(502);
  });
});
