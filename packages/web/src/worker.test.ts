import { describe, expect, it } from "bun:test";
import type { BuildManifest } from "../../schema/src/index.ts";
import worker, {
  handleCustomListRequest,
  MAX_FETCHED_FRAGMENTS,
  MAX_REQUESTED_IDS,
  type WorkerEnv,
} from "./worker.ts";

function createManifest(): BuildManifest {
  return {
    version: "abc1234",
    generatedAt: "2026-11-27T00:00:00.000Z",
    expires: "1 day",
    hosts: {
      "example.com": {
        displayName: "Example",
        defaultVariant: "minimal",
        variants: ["minimal"],
      },
      "other.com": {
        displayName: "Other",
        defaultVariant: "clean",
        variants: ["clean"],
      },
    },
    sets: {},
    aliases: {},
    entries: {
      "example.com/minimal": {
        id: "example.com/minimal",
        host: "example.com",
        variant: "minimal",
        description: "Minimal example",
        tags: [],
        resolvedIncludes: [],
        fragmentPath: "fragments/example.com/minimal.txt",
        ruleCount: 1,
        sha256: "111",
      },
      "other.com/clean": {
        id: "other.com/clean",
        host: "other.com",
        variant: "clean",
        description: "Clean other",
        tags: [],
        resolvedIncludes: [],
        fragmentPath: "fragments/other.com/clean.txt",
        ruleCount: 1,
        sha256: "222",
      },
    },
  };
}

function createEnv(
  assets: Record<
    string,
    { body: string; status?: number; contentType?: string }
  >,
): {
  env: WorkerEnv;
  requests: string[];
} {
  const requests: string[] = [];
  const env: WorkerEnv = {
    ASSETS: {
      async fetch(input: Request | string): Promise<Response> {
        const url = typeof input === "string" ? input : input.url;
        const pathname = new URL(url).pathname;
        requests.push(pathname);
        const asset = assets[pathname];
        if (!asset) {
          return new Response("Not Found", { status: 404 });
        }
        return new Response(asset.body, {
          status: asset.status ?? 200,
          headers: {
            "Content-Type": asset.contentType ?? "text/plain; charset=utf-8",
          },
        });
      },
    },
  };
  return { env, requests };
}

describe("worker", () => {
  it("delegates non-custom requests to ASSETS", async () => {
    const { env, requests } = createEnv({
      "/index.html": { body: "<h1>Catalog</h1>", contentType: "text/html" },
    });

    const response = await worker.fetch(
      new Request("https://filters.example/index.html"),
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>Catalog</h1>");
    expect(requests).toEqual(["/index.html"]);
  });

  it("composes a uBlock Origin filter list for GET /custom.txt", async () => {
    const manifest = createManifest();
    const { env } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
      "/fragments/example.com/minimal.txt": {
        body: "[Adblock Plus 2.0]\n! Title: example.com/minimal\n! Expires: 1 day\nexample.com##.banner\n",
      },
      "/fragments/other.com/clean.txt": {
        body: "! Title: other.com/clean\nother.com##.sidebar\n",
      },
    });

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=other.com/clean,%20example.com/minimal,other.com/clean",
      ),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toBe(
      [
        "! Title: ublock-ux-filters (custom)",
        "! Expires: 1 day",
        "! Includes: example.com/minimal, other.com/clean",
        "",
        "! --- example.com/minimal ---",
        "example.com##.banner",
        "",
        "! --- other.com/clean ---",
        "other.com##.sidebar",
        "",
      ].join("\n"),
    );
  });

  it("returns headers with an empty body for HEAD /custom.txt", async () => {
    const manifest = createManifest();
    const { env } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
      "/fragments/example.com/minimal.txt": {
        body: "example.com##.banner\n",
      },
    });

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
        { method: "HEAD" },
      ),
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toBe("");
  });

  it("returns 400 when include is missing or empty", async () => {
    const { env, requests } = createEnv({});

    const missingResponse = await handleCustomListRequest(
      new Request("https://filters.example/custom.txt"),
      env,
    );
    const emptyResponse = await handleCustomListRequest(
      new Request("https://filters.example/custom.txt?include=%20,%20"),
      env,
    );

    expect(missingResponse.status).toBe(400);
    expect(missingResponse.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(emptyResponse.status).toBe(400);
    expect(emptyResponse.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(requests).toEqual([]);
  });

  it("selects the default variant for a bare host", async () => {
    const { env } = createEnv({
      "/manifest.json": { body: JSON.stringify(createManifest()) },
      "/fragments/example.com/minimal.txt": { body: "example.com##.banner\n" },
      "/fragments/other.com/clean.txt": { body: "other.com##.sidebar\n" },
    });

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=other.com,example.com,example.com/minimal",
      ),
      env,
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("! Includes: example.com/minimal, other.com/clean");
    expect(body.match(/example\.com##\.banner/g)).toHaveLength(1);
    expect(body).toContain("other.com##.sidebar");
  });

  it("returns 400 for a bare host that has no default variant", async () => {
    const manifest = createManifest();
    delete manifest.hosts["other.com"]?.defaultVariant;
    const { env } = createEnv({
      "/manifest.json": { body: JSON.stringify(manifest) },
    });

    const response = await handleCustomListRequest(
      new Request("https://filters.example/custom.txt?include=other.com"),
      env,
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("Unknown filter IDs: other.com\n");
  });

  it("returns 400 listing unknown entry IDs", async () => {
    const manifest = createManifest();
    const { env } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
    });

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal,bad.example/one,toString",
      ),
      env,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    const body = await response.text();
    expect(body).toContain("bad.example/one");
    expect(body).toContain("toString");
  });

  it("returns 500 when manifest.json is missing from ASSETS", async () => {
    const { env } = createEnv({});

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
      ),
      env,
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("returns 405 Method Not Allowed for POST and PUT on /custom.txt", async () => {
    const { env, requests } = createEnv({});

    for (const method of ["POST", "PUT"]) {
      const response = await handleCustomListRequest(
        new Request(
          "https://filters.example/custom.txt?include=example.com/minimal",
          { method },
        ),
        env,
      );

      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe("GET, HEAD");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    }

    expect(requests).toEqual([]);
  });

  it("sets no-store and nosniff on 400 error responses", async () => {
    const { env } = createEnv({});

    const response = await handleCustomListRequest(
      new Request("https://filters.example/custom.txt"),
      env,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("returns 500 when ASSETS.fetch throws during manifest fetch", async () => {
    const env: WorkerEnv = {
      ASSETS: {
        async fetch(): Promise<Response> {
          throw new Error("manifest fetch failed");
        },
      },
    };

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
      ),
      env,
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("returns 500 when ASSETS.fetch throws during fragment fetch", async () => {
    const manifest = createManifest();
    const env: WorkerEnv = {
      ASSETS: {
        async fetch(input: Request | string): Promise<Response> {
          const url = typeof input === "string" ? input : input.url;
          if (new URL(url).pathname === "/manifest.json") {
            return new Response(JSON.stringify(manifest), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          throw new Error("fragment fetch failed");
        },
      },
    };

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
      ),
      env,
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("returns 502 when ASSETS.fetch throws for non-custom requests", async () => {
    const env: WorkerEnv = {
      ASSETS: {
        async fetch(): Promise<Response> {
          throw new Error("asset fetch failed");
        },
      },
    };

    const response = await handleCustomListRequest(
      new Request("https://filters.example/index.html"),
      env,
    );

    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("resolves aliases before deduplicating and emits canonical IDs", async () => {
    const manifest = createManifest();
    manifest.aliases = {
      "example.com/default": "example.com/minimal",
    };
    const { env, requests } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
      "/fragments/example.com/minimal.txt": {
        body: "example.com##.banner\n",
      },
    });

    const response = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/default,example.com/minimal",
      ),
      env,
    );

    expect(response.status).toBe(200);
    expect(requests).toEqual([
      "/manifest.json",
      "/fragments/example.com/minimal.txt",
    ]);
    expect(await response.text()).toBe(
      [
        "! Title: ublock-ux-filters (custom)",
        "! Expires: 1 day",
        "! Includes: example.com/minimal",
        "",
        "! --- example.com/minimal ---",
        "example.com##.banner",
        "",
      ].join("\n"),
    );
  });

  it("returns 400 before fetching manifest when raw requested IDs exceed MAX_REQUESTED_IDS", async () => {
    const { env, requests } = createEnv({});
    const tooMany = Array.from(
      { length: MAX_REQUESTED_IDS + 1 },
      () => "example.com/minimal",
    ).join(",");

    const response = await handleCustomListRequest(
      new Request(`https://filters.example/custom.txt?include=${tooMany}`),
      env,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toContain(String(MAX_REQUESTED_IDS));
    expect(requests).toEqual([]);
  });

  it("returns 400 when resolved fragments exceed MAX_FETCHED_FRAGMENTS", async () => {
    const manifest = createManifest();
    manifest.entries = {};
    const ids: string[] = [];
    for (let i = 0; i < MAX_FETCHED_FRAGMENTS + 1; i++) {
      const id = `host-${i}.example/minimal`;
      ids.push(id);
      manifest.entries[id] = {
        id,
        host: `host-${i}.example`,
        variant: "minimal",
        description: "Test",
        tags: [],
        resolvedIncludes: [],
        fragmentPath: `fragments/host-${i}.example/minimal.txt`,
        ruleCount: 1,
        sha256: "abc",
      };
    }

    const { env, requests } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
    });

    const response = await handleCustomListRequest(
      new Request(
        `https://filters.example/custom.txt?include=${ids.join(",")}`,
      ),
      env,
    );

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toContain(String(MAX_FETCHED_FRAGMENTS));
    expect(requests).toEqual(["/manifest.json"]);
  });

  it("uses manifest.expires in the Expires header and falls back to 1 day when empty", async () => {
    const manifest = createManifest();
    manifest.expires = " 12 hours ";
    const { env } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
      "/fragments/example.com/minimal.txt": {
        body: "example.com##.banner\n",
      },
    });

    const customExpiresResponse = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
      ),
      env,
    );
    expect(customExpiresResponse.status).toBe(200);
    expect(await customExpiresResponse.text()).toContain("! Expires: 12 hours");

    manifest.expires = "   ";
    const { env: fallbackEnv } = createEnv({
      "/manifest.json": {
        body: JSON.stringify(manifest),
        contentType: "application/json",
      },
      "/fragments/example.com/minimal.txt": {
        body: "example.com##.banner\n",
      },
    });
    const fallbackResponse = await handleCustomListRequest(
      new Request(
        "https://filters.example/custom.txt?include=example.com/minimal",
      ),
      fallbackEnv,
    );
    expect(fallbackResponse.status).toBe(200);
    expect(await fallbackResponse.text()).toContain("! Expires: 1 day");
  });
});
