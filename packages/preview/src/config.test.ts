import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostMeta } from "@ubdf/schema";
import { loadPreviewConfig, resolveVariantName } from "./config.ts";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "ubouf-preview-config-"));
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

const baseHost: HostMeta = {
  host: "example.com",
  display_name: "Example",
  allowed_domains: ["example.com"],
  variants: {
    clean: {
      file: "clean.ubo",
      description: "Clean theme",
      tags: ["ux"],
    },
    dark: {
      file: "dark.ubo",
      description: "Dark theme",
      tags: ["dark-mode"],
    },
  },
};

describe("resolveVariantName", () => {
  test("returns the requested variant when present", () => {
    expect(resolveVariantName(baseHost, "dark")).toBe("dark");
  });

  test("throws when requested variant does not exist or is an inherited property", () => {
    expect(() => resolveVariantName(baseHost, "missing")).toThrow(
      /Unknown variant 'missing'/,
    );
    expect(() => resolveVariantName(baseHost, "constructor")).toThrow(
      /Unknown variant 'constructor'/,
    );
  });

  test("returns default_variant when no variant is requested", () => {
    expect(resolveVariantName({ ...baseHost, default_variant: "clean" })).toBe(
      "clean",
    );
  });

  test("falls back to the sole variant when default_variant is omitted", () => {
    const singleVariant: HostMeta = {
      ...baseHost,
      variants: {
        only: {
          file: "only.ubo",
          description: "Only variant",
          tags: ["ux"],
        },
      },
    };
    expect(resolveVariantName(singleVariant)).toBe("only");
  });

  test("throws when multiple variants exist without default_variant", () => {
    expect(() => resolveVariantName(baseHost)).toThrow(/no default_variant/);
  });
});

describe("loadPreviewConfig", () => {
  test("loads host preview config and resolves default variant from filter.toml", async () => {
    const root = makeTempRoot();
    await Bun.write(
      join(root, "filters/example.com/filter.toml"),
      `
host = "example.com"
display_name = "Example"
allowed_domains = ["example.com"]
default_variant = "clean"

[variants.clean]
file = "clean.ubo"
description = "Clean"
tags = ["ux"]

[preview]
ci = true

[[preview.targets]]
url = "https://example.com/"
label = "home"
wait_for = "main"
`,
    );

    const config = loadPreviewConfig(root, "example.com");
    expect(config).toEqual({
      host: "example.com",
      variant: "clean",
      targets: [
        {
          url: "https://example.com/",
          label: "home",
          wait_for: "main",
        },
      ],
    });
  });

  test("throws when filter.toml is missing", () => {
    const root = makeTempRoot();
    expect(() => loadPreviewConfig(root, "missing.example")).toThrow(
      /Host descriptor not found/,
    );
  });

  test("throws when filter.toml omits [preview] targets", async () => {
    const root = makeTempRoot();
    await Bun.write(
      join(root, "filters/example.com/filter.toml"),
      `
host = "example.com"
display_name = "Example"
allowed_domains = ["example.com"]
default_variant = "clean"

[variants.clean]
file = "clean.ubo"
description = "Clean"
tags = ["ux"]
`,
    );
    expect(() => loadPreviewConfig(root, "example.com")).toThrow(
      /does not declare \[preview\] targets/,
    );
  });

  test("throws when filter.toml contains invalid TOML", async () => {
    const root = makeTempRoot();
    await Bun.write(
      join(root, "filters/example.com/filter.toml"),
      "host = [unclosed",
    );
    expect(() => loadPreviewConfig(root, "example.com")).toThrow();
  });
});
