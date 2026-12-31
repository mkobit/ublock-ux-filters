import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseGitSha } from "@ubdf/schema";
import {
  buildPrComment,
  MAX_IMAGE_BYTES,
  MAX_TARGETS,
  PrSiteUrl,
} from "./pr-images.ts";

function required<T>(value: T | null): T {
  if (value === null) throw new Error("Invalid test fixture");
  return value;
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
const SITE_URL = "https://pr-1-example.workers.dev";
const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("pixels"),
]);
const PAGE = { host: "example.com", variant: "dark", label: "home" };
const PAGE_DIR = "example.com/dark/home";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setup(
  results: unknown,
  files: Record<string, Buffer | string> = {},
  siteUrl = SITE_URL,
) {
  const root = mkdtempSync(join(tmpdir(), "ubouf-pr-images-"));
  tempDirs.push(root);
  const captureDir = join(root, "capture");
  const siteDir = join(root, "site");
  mkdirSync(captureDir);
  mkdirSync(siteDir);
  writeFileSync(join(captureDir, "report.json"), JSON.stringify({ results }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(captureDir, path)), { recursive: true });
    writeFileSync(join(captureDir, path), content);
  }
  const image = (panel: string) =>
    join(siteDir, "visual/0123456789ab", PAGE_DIR, `${panel}.png`);
  return {
    captureDir,
    siteDir,
    image,
    build: () =>
      buildPrComment({
        captureDir,
        siteDir,
        siteUrl: required(PrSiteUrl.parse(siteUrl)),
        sha: required(parseGitSha(SHA)),
      }),
  };
}

describe("pull request screenshots", () => {
  test("preserves the supplied site URL text in Markdown", () => {
    const siteUrl = "https://EXAMPLE.com/%7euser/";
    const run = setup(
      [{ ...PAGE, status: "captured" }],
      {
        [`${PAGE_DIR}/raw.png`]: PNG,
        [`${PAGE_DIR}/pr.png`]: PNG,
      },
      siteUrl,
    );
    const comment = run.build();
    expect(comment).toContain(`Preview of ${SHA}: ${siteUrl}`);
    expect(comment).toContain(
      `${siteUrl}/visual/0123456789ab/${PAGE_DIR}/pr.png`,
    );
  });

  test("rejects a host that does not satisfy the domain parser", () => {
    const run = setup([{ ...PAGE, host: "-bad.example", status: "captured" }]);
    expect(run.build()).toContain("1 result(s) were not valid");
  });
  test("shows the old and new rules side by side", () => {
    const run = setup([{ ...PAGE, status: "captured" }], {
      [`${PAGE_DIR}/raw.png`]: PNG,
      [`${PAGE_DIR}/base.png`]: PNG,
      [`${PAGE_DIR}/pr.png`]: PNG,
    });
    const comment = run.build();
    const address = `${SITE_URL}/visual/0123456789ab/${PAGE_DIR}`;
    expect(comment).toContain("| Before | After |");
    expect(comment).toContain(`![Before](${address}/base.png)`);
    expect(comment).toContain(`![After](${address}/pr.png)`);
    expect(existsSync(run.image("base"))).toBe(true);
    expect(existsSync(run.image("pr"))).toBe(true);
  });

  test("compares a new filter with the page that has no filter", () => {
    const comment = setup([{ ...PAGE, status: "captured" }], {
      [`${PAGE_DIR}/raw.png`]: PNG,
      [`${PAGE_DIR}/pr.png`]: PNG,
    }).build();
    expect(comment).toContain("| No filter | After |");
  });

  test("explains pages that were not captured", () => {
    const comment = setup([
      { ...PAGE, status: "skipped_by_config" },
      { ...PAGE, label: "old", status: "removed" },
      { ...PAGE, label: "bad", status: "error", error: { kind: "REDIRECTED" } },
      { ...PAGE, label: "odd", status: "error", error: { kind: "@someone" } },
    ]).build();
    expect(comment).toContain("CI capture is off for this site");
    expect(comment).toContain("removed in this pull request");
    expect(comment).toContain("error `REDIRECTED`");
    expect(comment).not.toContain("@someone");
  });

  test("says so when no filter changed or the report is not readable", () => {
    expect(setup([]).build()).toContain(
      "No filter with a preview page changed",
    );
    const run = setup([]);
    writeFileSync(join(run.captureDir, "report.json"), "not json");
    expect(run.build()).toContain("no readable screenshot report");
  });

  test("rejects names that could change the path or the comment", () => {
    const comment = setup([
      { ...PAGE, host: "../../secret.txt", status: "captured" },
      { ...PAGE, variant: "a](https://bad.example)", status: "captured" },
      { ...PAGE, label: "x\n# title", status: "skipped_by_config" },
    ]).build();
    expect(comment).toContain("3 result(s) were not valid");
    expect(comment).not.toContain("secret");
    expect(comment).not.toContain("bad.example");
    expect(comment).not.toContain("# title");
  });

  test("rejects files that are not PNG images or are too large", () => {
    for (const bad of [
      "<html></html>",
      Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]),
    ]) {
      const run = setup([{ ...PAGE, status: "captured" }], {
        [`${PAGE_DIR}/raw.png`]: PNG,
        [`${PAGE_DIR}/pr.png`]: bad,
      });
      expect(run.build()).toContain("1 result(s) were not valid");
      expect(existsSync(run.image("pr"))).toBe(false);
    }
  });

  test("does not follow linked files or directories", () => {
    const outside = mkdtempSync(join(tmpdir(), "ubouf-outside-"));
    tempDirs.push(outside);
    mkdirSync(join(outside, "home"));
    for (const panel of ["raw", "pr"]) {
      writeFileSync(join(outside, "home", `${panel}.png`), PNG);
    }

    const linkedDir = setup([{ ...PAGE, status: "captured" }]);
    mkdirSync(join(linkedDir.captureDir, "example.com"));
    symlinkSync(outside, join(linkedDir.captureDir, "example.com/dark"));
    expect(linkedDir.build()).toContain("1 result(s) were not valid");

    const linkedFile = setup([{ ...PAGE, status: "captured" }], {
      [`${PAGE_DIR}/raw.png`]: PNG,
    });
    symlinkSync(
      join(outside, "home/pr.png"),
      join(linkedFile.captureDir, PAGE_DIR, "pr.png"),
    );
    expect(linkedFile.build()).toContain("1 result(s) were not valid");
  });

  test("removes files that the pull request put in the image directory", () => {
    const run = setup([]);
    mkdirSync(join(run.siteDir, "visual"));
    writeFileSync(join(run.siteDir, "visual/planted.html"), "x");
    run.build();
    expect(existsSync(join(run.siteDir, "visual/planted.html"))).toBe(false);
  });

  test("limits the number of pages", () => {
    const results = Array.from({ length: MAX_TARGETS + 1 }, (_, index) => ({
      ...PAGE,
      label: `page-${index}`,
      status: "skipped_by_config",
    }));
    const comment = setup(results).build();
    expect(comment).toContain(`Only the first ${MAX_TARGETS} pages`);
    expect(comment).not.toContain(`page-${MAX_TARGETS} `);
  });
});
