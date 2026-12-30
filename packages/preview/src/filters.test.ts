import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHostMeta } from "@ubdf/schema";
import {
  compiledFilterPath,
  getTransitiveVariantIds,
  loadComposedVariantRules,
  loadFilterTextForCapture,
  tryLoadComposedVariantRules,
} from "./filters.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ubouf-preview-filters-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function writeManifestFixture(root: string): Promise<string> {
  const distDir = join(root, "dist");
  const manifest = {
    version: "abc1234",
    generatedAt: "2026-01-01T00:00:00.000Z",
    expires: "1 day",
    hosts: {
      "base.example": { displayName: "Base", variants: ["core"] },
      "app.example": { displayName: "App", variants: ["dark"] },
    },
    bundles: {},
    aliases: {},
    entries: {
      "base.example/core": {
        id: "base.example/core",
        host: "base.example",
        variant: "core",
        description: "Core rules",
        tags: ["base"],
        resolvedIncludes: [],
        fragmentPath: "raw/base.example/core.txt",
        ruleCount: 1,
        sha256: "a".repeat(64),
      },
      "app.example/dark": {
        id: "app.example/dark",
        host: "app.example",
        variant: "dark",
        description: "Dark theme",
        tags: ["dark-mode"],
        resolvedIncludes: ["base.example/core"],
        fragmentPath: "raw/app.example/dark.txt",
        ruleCount: 1,
        sha256: "b".repeat(64),
      },
    },
  };

  await Bun.write(
    join(distDir, "manifest.json"),
    JSON.stringify(manifest, null, 2),
  );
  await Bun.write(
    join(distDir, "raw/base.example/core.txt"),
    "! Title: base\nbase.example##.ad\n",
  );
  await Bun.write(
    join(distDir, "raw/app.example/dark.txt"),
    "! Title: app\napp.example##.dark\n",
  );
  return distDir;
}

describe("compiledFilterPath", () => {
  test("returns raw fragment path under distDir", () => {
    expect(compiledFilterPath("/tmp/dist", "example.com", "clean")).toBe(
      join("/tmp/dist", "raw", "example.com", "clean.txt"),
    );
  });
});

describe("loadComposedVariantRules and tryLoadComposedVariantRules", () => {
  test("composes transitive includes in dependency order and strips headers", async () => {
    const root = makeTempDir();
    const distDir = await writeManifestFixture(root);

    const rules = loadComposedVariantRules(distDir, "app.example", "dark");
    expect(rules).toBe("base.example##.ad\napp.example##.dark\n");
    expect(tryLoadComposedVariantRules(distDir, "app.example", "dark")).toBe(
      rules,
    );
  });

  test("falls back to reading raw fragment when manifest.json is absent", async () => {
    const root = makeTempDir();
    const distDir = join(root, "dist");
    await Bun.write(
      join(distDir, "raw/app.example/dark.txt"),
      "app.example##.raw-only\n",
    );

    expect(loadComposedVariantRules(distDir, "app.example", "dark")).toBe(
      "app.example##.raw-only\n",
    );
  });

  test("returns undefined or throws when entry or fragment is missing", async () => {
    const root = makeTempDir();
    const distDir = await writeManifestFixture(root);

    expect(
      tryLoadComposedVariantRules(distDir, "app.example", "missing"),
    ).toBeUndefined();
    expect(() =>
      loadComposedVariantRules(distDir, "app.example", "missing"),
    ).toThrow(/Compiled filter not found/);

    rmSync(join(distDir, "raw/base.example/core.txt"));
    expect(
      tryLoadComposedVariantRules(distDir, "app.example", "dark"),
    ).toBeUndefined();
    expect(() =>
      loadComposedVariantRules(distDir, "app.example", "dark"),
    ).toThrow(/Compiled filter not found/);
  });
});

describe("loadFilterTextForCapture", () => {
  test("composes via manifest when present and reads filterPath directly otherwise", async () => {
    const root = makeTempDir();
    const distDir = await writeManifestFixture(root);
    const filterPath = join(distDir, "raw/app.example/dark.txt");

    expect(loadFilterTextForCapture(filterPath, "app.example", "dark")).toBe(
      "base.example##.ad\napp.example##.dark\n",
    );

    rmSync(join(distDir, "manifest.json"));
    expect(loadFilterTextForCapture(filterPath, "app.example", "dark")).toBe(
      "! Title: app\napp.example##.dark\n",
    );
  });
});

describe("getTransitiveVariantIds", () => {
  test("returns ordered transitive IDs from manifest.json", async () => {
    const root = makeTempDir();
    const distDir = await writeManifestFixture(root);

    expect<string[]>(
      getTransitiveVariantIds(distDir, "app.example", "dark", () => undefined),
    ).toEqual(["base.example/core", "app.example/dark"]);
  });

  test("walks host metadata when manifest is absent and terminates on cycles", () => {
    const root = makeTempDir();
    const metas: Record<string, unknown> = {
      "one.example": {
        host: "one.example",
        display_name: "One",
        allowed_domains: ["one.example"],
        variants: {
          a: {
            file: "a.ubo",
            description: "A",
            tags: ["ux"],
            includes: ["two.example/b"],
          },
        },
      },
      "two.example": {
        host: "two.example",
        display_name: "Two",
        allowed_domains: ["two.example"],
        variants: {
          b: {
            file: "b.ubo",
            description: "B",
            tags: ["ux"],
            includes: ["one.example/a"],
          },
        },
      },
    };

    const ids = getTransitiveVariantIds(
      join(root, "no-dist"),
      "one.example",
      "a",
      (hostName) =>
        metas[hostName] === undefined
          ? undefined
          : parseHostMeta(metas[hostName], hostName),
    );
    expect<string[]>(ids).toEqual(["one.example/a", "two.example/b"]);
  });
});
