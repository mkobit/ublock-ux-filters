import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseHost,
  parseHttpsUrl,
  parsePreviewLabel,
  parseVariantName,
} from "@ubdf/schema";
import type { CaptureDriver, PassOutcome } from "./capture.ts";
import { executePassForTargets, targetKey } from "./capture.ts";
import { parseWebDriverUrl } from "./webdriver.ts";

function required<T>(value: T | null): T {
  if (value === null) throw new Error("Invalid test fixture");
  return value;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface FakePage {
  finalUrl: string;
  urlAfterWait?: string;
  selectorAppears?: boolean;
  scriptChallenge?: boolean;
  currentUrlFails?: boolean;
}

async function capturePage(
  requestedUrl: string,
  page: FakePage,
  waitFor?: string,
): Promise<{
  outcome: PassOutcome | undefined;
  navigations: number;
  outDir: string;
}> {
  const outDir = mkdtempSync(join(tmpdir(), "ubouf-capture-test-"));
  tempDirs.push(outDir);
  let navigations = 0;
  let currentUrl = page.finalUrl;

  const driver: CaptureDriver = {
    navigate: async () => {
      navigations += 1;
      currentUrl = page.finalUrl;
    },
    getCurrentUrl: async () => {
      if (page.currentUrlFails) throw new Error("URL unavailable");
      return parseWebDriverUrl(currentUrl);
    },
    getTitle: async () => "Example",
    getHttpStatus: async () => 200,
    executeScript: (async (script: string) =>
      script.includes("js_challenge")
        ? (page.scriptChallenge ?? false)
        : "Example content") as CaptureDriver["executeScript"],
    waitForSelector: async (selector) => {
      currentUrl = page.urlAfterWait ?? currentUrl;
      if (page.selectorAppears === false) {
        throw new Error(`Selector ${selector} not found within 10000ms`);
      }
    },
    takeScreenshot: async () => new Uint8Array([137, 80, 78, 71]),
    close: async () => {},
  };

  const outcomes = await executePassForTargets(
    {
      pass: "raw",
      targets: [
        {
          host: required(parseHost("example.com")),
          variant: required(parseVariantName("dark")),
          label: required(parsePreviewLabel("home")),
          url: required(parseHttpsUrl(requestedUrl)).text,
          ...(waitFor !== undefined ? { waitFor } : {}),
        },
      ],
      outDir,
      toolchain: {
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      },
    },
    {
      prepareSession: () => ({
        tmpDir: "/tmp/x",
        firefoxBinDir: "/tmp/x/bin",
        firefoxBin: "/tmp/x/bin/firefox",
        profileDir: "/tmp/x/profile",
        env: {},
        keepProfile: false,
        trackChild: () => {},
        cleanup: () => {},
      }),
      launchWebDriver: async () => driver,
      sleep: async () => {},
    },
  );
  return {
    outcome: outcomes.get(
      targetKey({
        host: required(parseHost("example.com")),
        variant: required(parseVariantName("dark")),
        label: required(parsePreviewLabel("home")),
      }),
    ),
    navigations,
    outDir,
  };
}

describe("captures that miss the expected content", () => {
  test("preserves exact requested and final URL text in redirect errors", async () => {
    const requested = "https://EXAMPLE.com/%7Estart";
    const finalUrl = "https://EXAMPLE.com/%7Elogin";
    const { outcome } = await capturePage(requested, { finalUrl });
    expect(outcome).toMatchObject({
      ok: false,
      error: { message: `Requested ${requested} but landed on ${finalUrl}` },
    });
    expect(JSON.stringify(outcome)).toContain(`"finalUrl":"${finalUrl}"`);
  });

  test("preserves requested URL text when browser URL lookup fails", async () => {
    const requested = "https://EXAMPLE.com/%7Estart";
    const { outcome } = await capturePage(
      requested,
      { finalUrl: requested, currentUrlFails: true, selectorAppears: false },
      "#missing",
    );
    expect(JSON.stringify(outcome)).toContain(`"finalUrl":"${requested}"`);
  });
  test.each([
    [
      "login path on the same host",
      "https://old.example.com/",
      "https://old.example.com/login/?dest=https%3A%2F%2Fold.example.com%2F",
    ],
    [
      "another host",
      "https://www.example.com/",
      "https://accounts.example.com/",
    ],
    [
      "home page in place of a deep link",
      "https://example.com/r/firefox/",
      "https://example.com/",
    ],
  ])("reports REDIRECTED for a %s", async (_name, requested, finalUrl) => {
    const { outcome, navigations, outDir } = await capturePage(requested, {
      finalUrl,
    });
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        kind: "REDIRECTED",
        finalUrl: parseWebDriverUrl(finalUrl),
        retryCount: 0,
        failureScreenshotPath: "example.com/dark/home/failure-raw.png",
      },
    });
    expect(navigations).toBe(1);
    expect(existsSync(join(outDir, "example.com/dark/home/raw.png"))).toBe(
      false,
    );
  });

  test("reports REDIRECTED when the page navigates away during the wait", async () => {
    const { outcome } = await capturePage(
      "https://example.com/",
      {
        finalUrl: "https://example.com/",
        urlAfterWait: "https://example.com/login",
      },
      "#main",
    );
    expect(outcome).toMatchObject({
      ok: false,
      error: {
        kind: "REDIRECTED",
        finalUrl: parseWebDriverUrl("https://example.com/login"),
      },
    });
  });

  test("reports SELECTOR_TIMEOUT when the wait selector never appears", async () => {
    const { outcome, navigations } = await capturePage(
      "https://example.com/",
      { finalUrl: "https://example.com/", selectorAppears: false },
      "#main",
    );
    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: "SELECTOR_TIMEOUT", retryCount: 2 },
    });
    expect(navigations).toBe(3);
  });

  test("reports a script challenge as BOT_CHALLENGE and does not retry past it", async () => {
    const { outcome, navigations } = await capturePage(
      "https://example.com/",
      { finalUrl: "https://example.com/", scriptChallenge: true },
      "#main",
    );
    expect(outcome).toMatchObject({
      ok: false,
      error: { kind: "BOT_CHALLENGE", retryCount: 0 },
    });
    expect(navigations).toBe(1);
  });
});

describe("redirects that keep the requested page", () => {
  test.each([
    ["same URL", "https://example.com/a", "https://example.com/a"],
    ["trailing slash", "https://example.com/a", "https://example.com/a/"],
    ["locale path", "https://example.com/", "https://example.com/en-us/"],
    [
      "locale path with page",
      "https://example.com/a",
      "https://example.com/de/a",
    ],
    ["www prefix", "https://example.com/a", "https://www.example.com/a"],
    [
      "query and fragment",
      "https://example.com/a?q=1",
      "https://example.com/a?q=1&s=2#top",
    ],
  ])("captures after a %s change", async (_name, requested, finalUrl) => {
    const { outcome } = await capturePage(requested, { finalUrl });
    expect(outcome).toEqual({
      ok: true,
      relativePath: "example.com/dark/home/raw.png",
    });
  });
});
