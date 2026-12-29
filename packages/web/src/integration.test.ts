import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildWebCatalog, createLocalWebHandler } from "./index.ts";
import type { BuildManifest } from "./render.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const EXPLICIT_BASE_URL = "https://example.com";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("@ubdf/web end-to-end integration", () => {
  let outDir = "";
  let manifest: BuildManifest;
  let firstId = "";
  let secondId = "";
  let firstFragmentPath = "";
  let handler: (request: Request) => Promise<Response>;
  let server: ReturnType<typeof Bun.serve>;
  let origin = "";

  beforeAll(async () => {
    const buildResult = Bun.spawnSync(["bun", "run", "build"], {
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    if (buildResult.exitCode !== 0) {
      throw new Error(
        `bun run build failed (exit ${buildResult.exitCode}): ${buildResult.stderr.toString()}`,
      );
    }

    const workDir = await makeTempDir("ubdf-web-integration-");
    outDir = join(workDir, "dist-web");

    await buildWebCatalog({
      distDir: join(REPO_ROOT, "dist"),
      outDir,
      baseUrl: EXPLICIT_BASE_URL,
      filtersDir: join(REPO_ROOT, "filters"),
    });

    manifest = (await Bun.file(
      join(outDir, "manifest.json"),
    ).json()) as BuildManifest;
    const sortedEntryIds = Object.keys(manifest.entries).sort((a, b) =>
      a.localeCompare(b),
    );
    const id0 = sortedEntryIds[0];
    const id1 = sortedEntryIds[1];
    if (!id0 || !id1) {
      throw new Error(
        `Expected at least 2 manifest entries, found ${sortedEntryIds.length}.`,
      );
    }
    const entry0 = manifest.entries[id0];
    if (!entry0) {
      throw new Error(`Missing manifest entry for ${id0}.`);
    }
    firstId = id0;
    secondId = id1;
    firstFragmentPath = entry0.fragmentPath;

    handler = createLocalWebHandler(outDir);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: handler,
    });
    origin = server.url.origin;
  });

  afterAll(async () => {
    server?.stop(true);
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  test("serves static index.html, sets/*.txt, raw/*/*.txt, and manifest.json with expected content types", async () => {
    const rootResponse = await fetch(`${origin}/`);
    expect(rootResponse.status).toBe(200);
    expect(rootResponse.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    const rootHtml = await rootResponse.text();
    expect(rootHtml).toContain(`data-base-url="${EXPLICIT_BASE_URL}/"`);
    expect(rootHtml).toContain("<main");

    const indexResponse = await fetch(`${origin}/index.html`);
    expect(indexResponse.status).toBe(200);
    expect(await indexResponse.text()).toBe(rootHtml);

    const cssResponse = await fetch(`${origin}/styles.css`);
    expect(cssResponse.status).toBe(200);
    expect(cssResponse.headers.get("content-type")).toBe(
      "text/css; charset=utf-8",
    );

    const jsResponse = await fetch(`${origin}/app.js`);
    expect(jsResponse.status).toBe(200);
    expect(jsResponse.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8",
    );

    const manifestResponse = await fetch(`${origin}/manifest.json`);
    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    const servedManifest = (await manifestResponse.json()) as BuildManifest;
    expect(Object.keys(servedManifest.entries)).toEqual(
      Object.keys(manifest.entries),
    );

    for (const setMeta of Object.values(manifest.sets)) {
      const setResponse = await fetch(`${origin}/${setMeta.setPath}`);
      expect(setResponse.status).toBe(200);
      expect(setResponse.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      const setText = await setResponse.text();
      expect(setText.length).toBeGreaterThan(0);
    }

    for (const entry of Object.values(manifest.entries)) {
      const rawResponse = await fetch(`${origin}/${entry.fragmentPath}`);
      expect(rawResponse.status).toBe(200);
      expect(rawResponse.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      const rawText = await rawResponse.text();
      expect(rawText.length).toBeGreaterThan(0);
    }

    const notFound = await fetch(`${origin}/does-not-exist.txt`);
    expect(notFound.status).toBe(404);
  });

  test("emits _headers with security and CORS directives", async () => {
    const headersPath = join(outDir, "_headers");
    expect(await Bun.file(headersPath).exists()).toBe(true);
    const headersContent = await Bun.file(headersPath).text();
    expect(headersContent).toContain("X-Content-Type-Options: nosniff");
    expect(headersContent).toContain("X-Frame-Options: DENY");
    expect(headersContent).toContain("Referrer-Policy: no-referrer");
    expect(headersContent).toContain(
      "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self';",
    );
    expect(headersContent).toContain(
      "Strict-Transport-Security: max-age=31536000",
    );
    expect(headersContent).toContain(
      "/*.txt\n  Access-Control-Allow-Origin: *",
    );
    expect(headersContent).toContain(
      "/manifest.json\n  Access-Control-Allow-Origin: *",
    );

    const servedHeaders = await fetch(`${origin}/_headers`);
    expect(servedHeaders.status).toBe(200);
    expect(await servedHeaders.text()).toBe(headersContent);
  });

  test("serves /custom.txt for valid single and multiple filter IDs in canonical sorted order", async () => {
    const singleResponse = await fetch(
      `${origin}/custom.txt?include=${encodeURIComponent(firstId)}`,
    );
    expect(singleResponse.status).toBe(200);
    expect(singleResponse.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(singleResponse.headers.get("access-control-allow-origin")).toBe("*");
    expect(singleResponse.headers.get("x-content-type-options")).toBe(
      "nosniff",
    );
    expect(singleResponse.headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(singleResponse.headers.get("strict-transport-security")).toBe(
      "max-age=31536000",
    );
    expect(singleResponse.headers.get("cache-control")).toBe(
      "public, max-age=300",
    );
    const singleBody = await singleResponse.text();
    expect(singleBody).toContain("! Title: ublock-ux-filters (custom)");
    expect(singleBody).toContain(`! Includes: ${firstId}`);
    expect(singleBody).toContain(`! --- ${firstId} ---`);

    // Request in reverse order with whitespace and a duplicate ID
    const multiQuery = `${secondId}, ${firstId}, ${secondId}`;
    const multiResponse = await fetch(
      `${origin}/custom.txt?include=${encodeURIComponent(multiQuery)}`,
    );
    expect(multiResponse.status).toBe(200);
    const multiBody = await multiResponse.text();
    expect(multiBody).toContain(`! Includes: ${firstId}, ${secondId}`);
    const firstMarkerIndex = multiBody.indexOf(`! --- ${firstId} ---`);
    const secondMarkerIndex = multiBody.indexOf(`! --- ${secondId} ---`);
    expect(firstMarkerIndex).toBeGreaterThan(-1);
    expect(secondMarkerIndex).toBeGreaterThan(firstMarkerIndex);
  });

  test("resolves manifest aliases on /custom.txt against real catalog output", async () => {
    const aliasDir = await makeTempDir("ubdf-web-alias-");
    await cp(outDir, aliasDir, { recursive: true });

    const updatedManifest: BuildManifest = {
      ...manifest,
      aliases: {
        ...manifest.aliases,
        "legacy-alias": firstId,
      },
    };
    await Bun.write(
      join(aliasDir, "manifest.json"),
      JSON.stringify(updatedManifest, null, 2),
    );

    const aliasHandler = createLocalWebHandler(aliasDir);
    const response = await aliasHandler(
      new Request(
        `${EXPLICIT_BASE_URL}/custom.txt?include=legacy-alias,${encodeURIComponent(firstId)}`,
      ),
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(`! Includes: ${firstId}\n`);
    const escapedId = firstId.replaceAll(".", "\\.");
    expect(body.match(new RegExp(`! --- ${escapedId} ---`, "g"))).toHaveLength(
      1,
    );
  });

  test("supports HEAD requests with empty body on static assets and /custom.txt", async () => {
    const staticHead = await fetch(`${origin}/`, { method: "HEAD" });
    expect(staticHead.status).toBe(200);
    expect(staticHead.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(await staticHead.text()).toBe("");

    const customHead = await fetch(
      `${origin}/custom.txt?include=${encodeURIComponent(firstId)}`,
      { method: "HEAD" },
    );
    expect(customHead.status).toBe(200);
    expect(customHead.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(customHead.headers.get("access-control-allow-origin")).toBe("*");
    expect(await customHead.text()).toBe("");
  });

  test("returns 405 Method Not Allowed for non-GET/HEAD methods on /custom.txt", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await fetch(
        `${origin}/custom.txt?include=${encodeURIComponent(firstId)}`,
        { method },
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  test("returns 400 Bad Request for missing, empty, or unknown include parameters", async () => {
    const missing = await fetch(`${origin}/custom.txt`);
    expect(missing.status).toBe(400);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.text()).toContain("Missing or empty 'include'");

    const empty = await fetch(`${origin}/custom.txt?include=%20,%20`);
    expect(empty.status).toBe(400);
    expect(await empty.text()).toContain("Missing or empty 'include'");

    const unknown = await fetch(
      `${origin}/custom.txt?include=nonexistent.example::missing`,
    );
    expect(unknown.status).toBe(400);
    expect(unknown.headers.get("cache-control")).toBe("no-store");
    const unknownText = await unknown.text();
    expect(unknownText).toContain("Unknown filter IDs:");
    expect(unknownText).toContain("nonexistent.example::missing");
  });

  test("returns 500 when manifest.json is missing, invalid, or a referenced fragment is missing", async () => {
    // 1. Missing manifest.json
    const missingManifestDir = await makeTempDir("ubdf-web-no-manifest-");
    await cp(outDir, missingManifestDir, { recursive: true });
    await rm(join(missingManifestDir, "manifest.json"));
    const noManifestHandler = createLocalWebHandler(missingManifestDir);
    const noManifestRes = await noManifestHandler(
      new Request(
        `${EXPLICIT_BASE_URL}/custom.txt?include=${encodeURIComponent(firstId)}`,
      ),
    );
    expect(noManifestRes.status).toBe(500);
    expect(noManifestRes.headers.get("cache-control")).toBe("no-store");
    expect(await noManifestRes.text()).toContain(
      "Failed to load filter manifest.",
    );

    // 2. Corrupt manifest.json
    const corruptManifestDir = await makeTempDir("ubdf-web-bad-manifest-");
    await cp(outDir, corruptManifestDir, { recursive: true });
    await Bun.write(join(corruptManifestDir, "manifest.json"), "{not-json");
    const badManifestHandler = createLocalWebHandler(corruptManifestDir);
    const badManifestRes = await badManifestHandler(
      new Request(
        `${EXPLICIT_BASE_URL}/custom.txt?include=${encodeURIComponent(firstId)}`,
      ),
    );
    expect(badManifestRes.status).toBe(500);
    expect(badManifestRes.headers.get("cache-control")).toBe("no-store");
    expect(await badManifestRes.text()).toContain(
      "Failed to load filter manifest.",
    );

    // 3. Missing fragment referenced by manifest.json
    const missingFragmentDir = await makeTempDir("ubdf-web-no-fragment-");
    await cp(outDir, missingFragmentDir, { recursive: true });
    await rm(join(missingFragmentDir, firstFragmentPath));
    const noFragmentHandler = createLocalWebHandler(missingFragmentDir);
    const noFragmentRes = await noFragmentHandler(
      new Request(
        `${EXPLICIT_BASE_URL}/custom.txt?include=${encodeURIComponent(firstId)}`,
      ),
    );
    expect(noFragmentRes.status).toBe(500);
    expect(noFragmentRes.headers.get("cache-control")).toBe("no-store");
    expect(await noFragmentRes.text()).toContain(
      `Failed to load filter fragment for ${firstId}.`,
    );
  });
});
