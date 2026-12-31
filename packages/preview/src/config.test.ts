import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHost, parseHostMeta, parseVariantName } from "@ubdf/schema";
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

const baseHostInput = {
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

function host(text: string) {
  const parsed = parseHost(text);
  if (parsed === null) throw new Error(`Invalid test host '${text}'`);
  return parsed;
}

function variant(text: string) {
  const parsed = parseVariantName(text);
  if (parsed === null) throw new Error(`Invalid test variant '${text}'`);
  return parsed;
}

describe("resolveVariantName", () => {
  test("returns the requested variant when present", () => {
    expect<string>(
      resolveVariantName(
        parseHostMeta(baseHostInput, "example.com"),
        variant("dark"),
      ),
    ).toBe("dark");
  });

  test("throws when requested variant does not exist or is an inherited property", () => {
    expect(() =>
      resolveVariantName(
        parseHostMeta(baseHostInput, "example.com"),
        variant("missing"),
      ),
    ).toThrow(/Unknown variant 'missing'/);
    expect(() =>
      resolveVariantName(
        parseHostMeta(baseHostInput, "example.com"),
        variant("constructor"),
      ),
    ).toThrow(/Unknown variant 'constructor'/);
  });

  test("returns default_variant when no variant is requested", () => {
    expect<string>(
      resolveVariantName(
        parseHostMeta(
          { ...baseHostInput, default_variant: "clean" },
          "example.com",
        ),
      ),
    ).toBe("clean");
  });

  test("falls back to the sole variant when default_variant is omitted", () => {
    const singleVariant = parseHostMeta(
      {
        ...baseHostInput,
        variants: {
          only: {
            file: "only.ubo",
            description: "Only variant",
            tags: ["ux"],
          },
        },
      },
      "example.com",
    );
    expect<string>(resolveVariantName(singleVariant)).toBe("only");
  });

  test("throws when multiple variants exist without default_variant", () => {
    expect(() =>
      resolveVariantName(parseHostMeta(baseHostInput, "example.com")),
    ).toThrow(/no default_variant/);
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

    const config = loadPreviewConfig(root, host("example.com"));
    expect<unknown>(config).toEqual({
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
    expect(() => loadPreviewConfig(root, host("missing.example"))).toThrow(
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
    expect(() => loadPreviewConfig(root, host("example.com"))).toThrow(
      /does not declare \[preview\] targets/,
    );
  });

  test("throws when filter.toml contains invalid TOML", async () => {
    const root = makeTempRoot();
    await Bun.write(
      join(root, "filters/example.com/filter.toml"),
      "host = [unclosed",
    );
    expect(() => loadPreviewConfig(root, host("example.com"))).toThrow();
  });
});
