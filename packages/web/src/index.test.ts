import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalWebHandler, runCli } from "./index.ts";

const tempDirs: string[] = [];

async function makeTempWorkspace() {
  const dir = await mkdtemp(join(tmpdir(), "ubdf-web-test-"));
  tempDirs.push(dir);
  return dir;
}

async function writeFixture(
  rootDir: string,
  options?: {
    description?: string;
    rulesText?: string;
    includeAssets?: boolean;
  },
) {
  const distDir = join(rootDir, "dist");
  const description = options?.description ?? "Clean layout for example host";
  const rulesText =
    options?.rulesText ?? "! Title: Example\nexample.com##.banner\n";

  const manifest = {
    version: "abc1234",
    generatedAt: "2026-01-01T00:00:00.000Z",
    expires: "1 day",
    hosts: {
      "example.com": {
        displayName: "Example",
        defaultVariant: "clean",
        variants: ["clean"],
      },
    },
    bundles: {
      "all-defaults": {
        name: "all-defaults",
        description: "All default filters",
        path: "bundles/all-defaults.txt",
        members: ["example.com/clean"],
      },
    },
    aliases: {},
    entries: {
      "example.com/clean": {
        id: "example.com/clean",
        host: "example.com",
        variant: "clean",
        description,
        tags: ["ux", "clean"],
        resolvedIncludes: [],
        fragmentPath: "raw/example.com/clean.txt",
        ruleCount: 1,
        sha256: "d".repeat(64),
      },
    },
  };

  await Bun.write(
    join(distDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  await Bun.write(
    join(distDir, "bundles/all-defaults.txt"),
    "! Title: all-defaults\nexample.com##.banner\n",
  );
  await Bun.write(join(distDir, "raw/example.com/clean.txt"), rulesText);

  if (options?.includeAssets) {
    await Bun.write(
      join(rootDir, "filters/example.com/assets/before.png"),
      "png-bytes",
    );
    await Bun.write(
      join(rootDir, "filters/example.com/assets/diagram.svg"),
      "<svg></svg>",
    );
    await Bun.write(
      join(rootDir, "filters/example.com/assets/notes.txt"),
      "ignored",
    );
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir === undefined) throw new Error("Missing temporary directory");
    await rm(dir, { recursive: true, force: true });
  }
});

describe("@ubdf/web", () => {
  test("generates self-contained static catalog with bundles, raw fragments, and assets", async () => {
    const rootDir = await makeTempWorkspace();
    await writeFixture(rootDir, { includeAssets: true });

    await runCli(
      [
        "build",
        "--dist",
        "dist",
        "--out",
        "dist-web",
        "--base-url",
        "https://filters.example.test",
      ],
      rootDir,
    );

    const outDir = join(rootDir, "dist-web");
    expect(await Bun.file(join(outDir, "index.html")).exists()).toBe(true);
    expect(await Bun.file(join(outDir, "styles.css")).exists()).toBe(true);
    expect(await Bun.file(join(outDir, "app.js")).exists()).toBe(true);
    expect(await Bun.file(join(outDir, "manifest.json")).exists()).toBe(true);
    expect(await Bun.file(join(outDir, "manifest.json")).text()).toBe(
      await Bun.file(join(rootDir, "dist/manifest.json")).text(),
    );
    expect(
      await Bun.file(join(outDir, "bundles/all-defaults.txt")).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(outDir, "raw/example.com/clean.txt")).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(outDir, "assets/example.com/before.png")).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(outDir, "assets/example.com/diagram.svg")).exists(),
    ).toBe(true);
    expect(
      await Bun.file(join(outDir, "assets/example.com/notes.txt")).exists(),
    ).toBe(false);

    const html = await Bun.file(join(outDir, "index.html")).text();
    expect(html).toContain("<header");
    expect(html).toContain("<main");
    expect(html).toContain("<section");
    expect(html).toContain("<footer");
    expect(html).toContain("assets/example.com/before.png");
    expect(html).toContain("assets/example.com/diagram.svg");
    expect(html).toContain("<summary>View 1 rule</summary>");
    expect(html).toContain(
      'href="https://github.com/mkobit/ublock-ux-filters/tree/main/filters/example.com"',
    );
  });

  test("escapes HTML special characters in descriptions and rules", async () => {
    const rootDir = await makeTempWorkspace();
    await writeFixture(rootDir, {
      description: 'Test & "quote" <script>alert(1)</script>',
      rulesText:
        '! Note: <script>evil()</script> & "quoted"\nexample.com##div[title="a&b"]\n',
    });

    await runCli(
      [
        "build",
        "--dist",
        "dist",
        "--out",
        "dist-web",
        "--base-url",
        "https://filters.example.test",
      ],
      rootDir,
    );

    const html = await Bun.file(join(rootDir, "dist-web/index.html")).text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<script>evil()</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&amp; &quot;quote&quot;");
    expect(html).toContain(
      "&lt;script&gt;evil()&lt;/script&gt; &amp; &quot;quoted&quot;",
    );
  });

  test("fails early when neither --base-url nor WEB_BASE_URL is set", async () => {
    const rootDir = await makeTempWorkspace();
    const previous = process.env.WEB_BASE_URL;
    delete process.env.WEB_BASE_URL;
    try {
      await expect(
        runCli(["build", "--dist", "dist", "--out", "dist-web"], rootDir),
      ).rejects.toThrow(/Missing base URL/);
    } finally {
      if (previous === undefined) {
        delete process.env.WEB_BASE_URL;
      } else {
        process.env.WEB_BASE_URL = previous;
      }
    }
  });

  test("fails on invalid or non-http(s) base URLs", async () => {
    const rootDir = await makeTempWorkspace();
    await expect(
      runCli(
        [
          "build",
          "--dist",
          "dist",
          "--out",
          "dist-web",
          "--base-url",
          "file:///tmp",
        ],
        rootDir,
      ),
    ).rejects.toThrow(/Invalid base URL protocol/);

    await expect(
      runCli(
        [
          "build",
          "--dist",
          "dist",
          "--out",
          "dist-web",
          "--base-url",
          "not-a-url",
        ],
        rootDir,
      ),
    ).rejects.toThrow();
  });

  test("builds list addresses and prefers --base-url over WEB_BASE_URL", async () => {
    const rootDir = await makeTempWorkspace();
    await writeFixture(rootDir);

    const previous = process.env.WEB_BASE_URL;
    process.env.WEB_BASE_URL = "https://env.example.org";
    try {
      await runCli(
        [
          "build",
          "--dist",
          "dist",
          "--out",
          "dist-web-custom",
          "--base-url",
          "https://filters.example.org/ublock",
        ],
        rootDir,
      );
    } finally {
      if (previous === undefined) {
        delete process.env.WEB_BASE_URL;
      } else {
        process.env.WEB_BASE_URL = previous;
      }
    }
    const customHtml = await Bun.file(
      join(rootDir, "dist-web-custom/index.html"),
    ).text();
    expect(customHtml).toContain(
      'value="https://filters.example.org/ublock/bundles/all-defaults"',
    );
    expect(customHtml).toContain(
      'data-base-url="https://filters.example.org/ublock/"',
    );
  });

  test("emits _headers and uses WEB_BASE_URL when --base-url is omitted", async () => {
    const rootDir = await makeTempWorkspace();
    await writeFixture(rootDir);
    const previous = process.env.WEB_BASE_URL;
    process.env.WEB_BASE_URL = "https://env.example.org";
    try {
      await runCli(["build", "--dist", "dist", "--out", "dist-web"], rootDir);
    } finally {
      if (previous === undefined) {
        delete process.env.WEB_BASE_URL;
      } else {
        process.env.WEB_BASE_URL = previous;
      }
    }
    const outDir = join(rootDir, "dist-web");
    const headers = await Bun.file(join(outDir, "_headers")).text();
    expect(headers).toContain("X-Content-Type-Options: nosniff");
    expect(headers).toContain("/*.txt\n  Access-Control-Allow-Origin: *");
    expect(headers).toContain(
      "/manifest.json\n  Access-Control-Allow-Origin: *",
    );
    const html = await Bun.file(join(outDir, "index.html")).text();
    expect(html).toContain('data-base-url="https://env.example.org/"');
  });

  test("fails with a clear error when manifest.json is missing", async () => {
    const rootDir = await makeTempWorkspace();
    await expect(
      runCli(
        [
          "build",
          "--dist",
          "missing-dist",
          "--out",
          "dist-web",
          "--base-url",
          "https://filters.example.test",
        ],
        rootDir,
      ),
    ).rejects.toThrow(/Missing build manifest at .*manifest\.json/);
  });

  test("createLocalWebHandler serves built catalog files, custom lists, 404s, and blocks path traversal", async () => {
    const rootDir = await makeTempWorkspace();
    await writeFixture(rootDir, { includeAssets: true });
    await runCli(
      [
        "build",
        "--dist",
        "dist",
        "--out",
        "dist-web",
        "--base-url",
        "https://filters.example.test",
      ],
      rootDir,
    );

    const outDir = join(rootDir, "dist-web");
    const handler = createLocalWebHandler(outDir);

    const indexRes = await handler(new Request("http://localhost:8787/"));
    expect(indexRes.status).toBe(200);
    expect(indexRes.headers.get("Content-Type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(await indexRes.text()).toContain("<!DOCTYPE html>");

    const cssRes = await handler(
      new Request("http://localhost:8787/styles.css"),
    );
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
    expect(await cssRes.text()).toContain(":root");

    const bundleRes = await handler(
      new Request("http://localhost:8787/bundles/all-defaults"),
    );
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(await bundleRes.text()).toContain("example.com##.banner");

    const customRes = await handler(
      new Request(
        "http://localhost:8787/bundles/none?include=example.com/clean",
      ),
    );
    expect(customRes.status).toBe(200);
    expect(customRes.headers.get("Content-Type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(await customRes.text()).toContain("! Included: example.com/clean");

    const missingRes = await handler(
      new Request("http://localhost:8787/does-not-exist.txt"),
    );
    expect(missingRes.status).toBe(404);

    const encodedTraversalRes = await handler(
      new Request("http://localhost:8787/%2e%2e/dist/manifest.json"),
    );
    expect([400, 404]).toContain(encodedTraversalRes.status);

    const directTraversalRes = await handler(
      new Request("http://localhost:8787/../dist/manifest.json"),
    );
    expect([400, 404]).toContain(directTraversalRes.status);
  });
});
