import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseBuildManifest } from "../../schema/src/index.ts";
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

    const raw: unknown = await Bun.file(join(outDir, "manifest.json")).json();
    manifest = parseBuildManifest(raw);
    const sortedEntryIds = [...manifest.entries.keys()].sort((a, b) =>
      a.localeCompare(b),
    );
    const id0 = sortedEntryIds[0];
    const id1 = sortedEntryIds[1];
    if (!id0 || !id1) {
      throw new Error(
        `Expected at least 2 manifest entries, found ${sortedEntryIds.length}.`,
      );
    }
    firstId = id0;
    secondId = id1;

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

  test("serves static index.html, raw/*/*.txt, and manifest.json with expected content types", async () => {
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
    const raw: unknown = await manifestResponse.json();
    const servedManifest = parseBuildManifest(raw);
    expect([...servedManifest.entries.keys()]).toEqual([
      ...manifest.entries.keys(),
    ]);

    for (const bundle of [...manifest.bundles.values()]) {
      const bundleResponse = await fetch(`${origin}/bundles/${bundle.name}`);
      expect(bundleResponse.status).toBe(200);
      expect(bundleResponse.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      const bundleText = await bundleResponse.text();
      expect(bundleText).toBe(
        await Bun.file(join(REPO_ROOT, "dist", bundle.path)).text(),
      );
    }

    for (const entry of manifest.entries.values()) {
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

  test("composes selected filters from the real build", async () => {
    const include = `${secondId}, ${firstId}, ${secondId}`;
    const response = await fetch(
      `${origin}/bundles/none?include=${encodeURIComponent(include)}`,
    );
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain(`! Included: ${firstId}, ${secondId}\n`);
    expect(body).toContain("##");
  });

  test("a bundle that names all its members again has the same rules", async () => {
    const [bundle] = [...manifest.bundles.values()];
    if (!bundle) throw new Error("Expected a bundle.");
    const body = (text: string) => text.slice(text.indexOf("\n\n"));
    const release = await (
      await fetch(`${origin}/bundles/${bundle.name}`)
    ).text();
    const custom = await (
      await fetch(`${origin}/bundles/none?include=${bundle.members.join(",")}`)
    ).text();
    expect(body(custom)).toBe(body(release));
  });
});
