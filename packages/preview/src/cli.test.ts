import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FilterParserAdapter } from "@ubdf/builder/compiler";
import { compileWorkspace } from "@ubdf/builder/compiler";
import {
  parseGitRef,
  parseGitSha,
  parseHost,
  parseHostMeta,
  parseHttpsUrl,
  parsePreviewLabel,
  parseVariantName,
} from "@ubdf/schema";
import { createLocalWebHandler } from "../../web/src/index.ts";
import { CANARY_RULE } from "./canary.ts";
import type { CaptureDependencies, PreviewDependencies } from "./cli.ts";
import {
  loadPreviewConfig,
  parseCaptureArgs,
  parsePreviewArgs,
  resolveVariantName,
  runCapture,
  runCli,
  runPreview,
} from "./cli.ts";
import type { BrowserSession, PrepareSessionOptions } from "./session.ts";
import { CaptureFailureError, parseWebDriverUrl } from "./webdriver.ts";

const tempDirs: string[] = [];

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

function gitRef(text: string) {
  const parsed = parseGitRef(text);
  if (parsed === null) throw new Error(`Invalid test ref '${text}'`);
  return parsed;
}

function gitSha(text: string) {
  const parsed = parseGitSha(text);
  if (parsed === null) throw new Error(`Invalid test SHA '${text}'`);
  return parsed;
}

function httpsUrl(text: string) {
  const parsed = parseHttpsUrl(text);
  if (parsed === null) throw new Error(`Invalid test URL '${text}'`);
  return parsed.text;
}

function previewLabel(text: string) {
  const parsed = parsePreviewLabel(text);
  if (parsed === null) throw new Error(`Invalid test label '${text}'`);
  return parsed;
}

function createTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "ubouf-cli-test-"));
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

describe("parsePreviewArgs", () => {
  test("parses required --host flag with defaults", () => {
    expect(
      parsePreviewArgs(["preview", "--host", "news.ycombinator.com"]),
    ).toEqual({
      command: "preview",
      source: { kind: "filter", host: host("news.ycombinator.com") },
      keepProfile: false,
    });
  });

  test("parses --variant and --keep-profile in any order", () => {
    expect(
      parsePreviewArgs([
        "preview",
        "--keep-profile",
        "--variant",
        "dark-mode-github-dark",
        "--host",
        "ebay.com",
      ]),
    ).toEqual({
      command: "preview",
      source: {
        kind: "filter",
        host: host("ebay.com"),
        variant: variant("dark-mode-github-dark"),
      },
      keepProfile: true,
    });
  });

  test("parses --list and rejects it together with --host or --variant", () => {
    const list = "dark-mode?exclude=ebay.com";
    expect(parsePreviewArgs(["preview", "--list", list])).toMatchObject({
      command: "preview",
      source: { kind: "list", address: { input: list } },
      keepProfile: false,
    });
    for (const extra of [
      ["--host", "ebay.com"],
      ["--variant", "dark"],
      ["--list", list],
    ]) {
      expect(() =>
        parsePreviewArgs(["preview", "--list", list, ...extra]),
      ).toThrow(/Usage: preview/);
    }
  });

  test("rejects missing or unknown subcommand", () => {
    expect(() => parsePreviewArgs([])).toThrow(/Usage: preview/);
    expect(() => parsePreviewArgs(["capture", "--host", "ebay.com"])).toThrow(
      /Usage: preview/,
    );
  });

  test("rejects missing --host, missing values, duplicate flags, and unknown flags", () => {
    expect(() => parsePreviewArgs(["preview"])).toThrow(/Usage: preview/);
    expect(() => parsePreviewArgs(["preview", "--host"])).toThrow(
      /Usage: preview/,
    );
    expect(() =>
      parsePreviewArgs(["preview", "--host", "invalid host"]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs([
        "preview",
        "--host",
        "example.com",
        "--variant",
        "Not-valid",
      ]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs(["preview", "--host", "--keep-profile"]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs(["preview", "--host", "ebay.com", "--variant"]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs(["preview", "--host", "a.com", "--host", "b.com"]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs([
        "preview",
        "--host",
        "a.com",
        "--variant",
        "x",
        "--variant",
        "y",
      ]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs([
        "preview",
        "--host",
        "a.com",
        "--keep-profile",
        "--keep-profile",
      ]),
    ).toThrow(/Usage: preview/);
    expect(() =>
      parsePreviewArgs(["preview", "--host", "a.com", "--unknown"]),
    ).toThrow(/Usage: preview/);
  });
});

describe("resolveVariantName", () => {
  const baseMetaInput = {
    host: "example.com",
    display_name: "Example",
    allowed_domains: ["example.com"],
    variants: {
      alpha: { file: "alpha.ubo", description: "Alpha", tags: [] },
      beta: { file: "beta.ubo", description: "Beta", tags: [] },
    },
  };

  test("returns requested variant when present", () => {
    expect<string>(
      resolveVariantName(
        parseHostMeta(baseMetaInput, "example.com"),
        variant("beta"),
      ),
    ).toBe("beta");
  });

  test("throws when requested variant does not exist", () => {
    expect(() =>
      resolveVariantName(
        parseHostMeta(baseMetaInput, "example.com"),
        variant("gamma"),
      ),
    ).toThrow(
      /Unknown variant 'gamma' for host 'example\.com'\. Available variants: alpha, beta/,
    );
  });

  test("falls back to default_variant when omitted", () => {
    expect<string>(
      resolveVariantName(
        parseHostMeta(
          { ...baseMetaInput, default_variant: "alpha" },
          "example.com",
        ),
      ),
    ).toBe("alpha");
  });

  test("falls back to sole variant when default_variant is omitted", () => {
    const singleVariantMeta = parseHostMeta(
      {
        ...baseMetaInput,
        variants: {
          only: { file: "only.ubo", description: "Only", tags: [] },
        },
      },
      "example.com",
    );
    expect<string>(resolveVariantName(singleVariantMeta)).toBe("only");
  });

  test("throws when multiple variants exist and no default_variant is set", () => {
    expect(() =>
      resolveVariantName(parseHostMeta(baseMetaInput, "example.com")),
    ).toThrow(/has multiple variants \(alpha, beta\) and no default_variant/);
  });
});

describe("loadPreviewConfig", () => {
  test("loads host targets and resolves default variant", () => {
    const rootDir = createTempWorkspace();
    const hostDir = join(rootDir, "filters", "news.ycombinator.com");
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(
      join(hostDir, "filter.toml"),
      `host = "news.ycombinator.com"
display_name = "Hacker News"
allowed_domains = ["news.ycombinator.com", "hn.algolia.com"]
default_variant = "dark-mode"

[variants.dark-mode]
file = "dark-mode.ubo"
description = "Dark theme"
tags = ["dark-mode"]

[preview]
ci = true

[[preview.targets]]
url = "https://news.ycombinator.com/"
label = "hn-frontpage"

[[preview.targets]]
url = "https://hn.algolia.com/"
label = "hn-algolia"
`,
      "utf8",
    );

    const config = loadPreviewConfig(rootDir, host("news.ycombinator.com"));
    expect(String(config.host)).toBe("news.ycombinator.com");
    expect(String(config.variant)).toBe("dark-mode");
    expect<string[]>(
      config.targets.map((target) => String(target.url)),
    ).toEqual(["https://news.ycombinator.com/", "https://hn.algolia.com/"]);
  });

  test("throws when host descriptor is missing", () => {
    const rootDir = createTempWorkspace();
    expect(() => loadPreviewConfig(rootDir, host("missing.example"))).toThrow(
      /Host descriptor not found/,
    );
  });

  test("throws when [preview] is omitted", () => {
    const rootDir = createTempWorkspace();
    const hostDir = join(rootDir, "filters", "no-preview.example");
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(
      join(hostDir, "filter.toml"),
      `host = "no-preview.example"
display_name = "No Preview"
allowed_domains = ["no-preview.example"]

[variants.only]
file = "only.ubo"
description = "Only"
tags = []
`,
      "utf8",
    );

    expect(() =>
      loadPreviewConfig(rootDir, host("no-preview.example")),
    ).toThrow(/does not declare \[preview\] targets/);
  });
});

describe("runPreview", () => {
  function setupHostFixture(rootDir: string, writeCompiled = true): void {
    const hostDir = join(rootDir, "filters", "example.com");
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(
      join(hostDir, "filter.toml"),
      `host = "example.com"
display_name = "Example"
allowed_domains = ["example.com"]

[variants.dark]
file = "dark.ubo"
description = "Dark"
tags = ["dark-mode"]

[preview]
ci = true

[[preview.targets]]
url = "https://example.com/one"
label = "one"

[[preview.targets]]
url = "https://example.com/two"
label = "two"
`,
      "utf8",
    );

    if (writeCompiled) {
      const distDir = join(rootDir, "dist", "raw", "example.com");
      mkdirSync(distDir, { recursive: true });
      writeFileSync(
        join(distDir, "dark.txt"),
        "example.com##body:style(color: #fff)\n",
        "utf8",
      );
    }
  }

  test("builds filters, launches isolated visible Firefox with target URLs, and cleans up", async () => {
    const rootDir = createTempWorkspace();
    setupHostFixture(rootDir, true);

    const events: string[] = [];
    let capturedSessionOptions: PrepareSessionOptions | undefined;
    let capturedSpawn:
      | { bin: string; args: string[]; env: Record<string, string> }
      | undefined;

    const fakeSession: BrowserSession = {
      tmpDir: "/tmp/ubouf-session-test",
      firefoxBinDir: "/tmp/ubouf-session-test/firefox-bin",
      firefoxBin: "/tmp/ubouf-session-test/firefox-bin/firefox",
      profileDir: "/tmp/ubouf-session-test/profile",
      env: { DISPLAY: ":0", TZ: "UTC", LANG: "en-US.UTF-8" },
      keepProfile: true,
      trackChild: () => {
        events.push("trackChild");
      },
      cleanup: () => {
        events.push("cleanup");
      },
    };

    const deps: PreviewDependencies = {
      rootDir,
      buildFilters: async () => {
        events.push("buildFilters");
      },
      ensureToolchain: async () => {
        events.push("ensureToolchain");
        return {
          firefoxDir: "/cache/firefox",
          geckodriverBin: "/cache/geckodriver",
          uboXpiPath: "/cache/ubo.xpi",
        };
      },
      prepareSession: (options) => {
        events.push("prepareSession");
        capturedSessionOptions = options;
        return fakeSession;
      },
      spawnFirefox: (bin, args, env) => {
        events.push("spawnFirefox");
        capturedSpawn = { bin, args, env };
        return {
          exited: Promise.resolve(0),
          kill: () => {},
        };
      },
    };

    await runCli(["preview", "--host", "example.com", "--keep-profile"], deps);

    expect(events).toEqual([
      "buildFilters",
      "ensureToolchain",
      "prepareSession",
      "spawnFirefox",
      "trackChild",
      "cleanup",
    ]);
    expect(capturedSessionOptions).toEqual({
      firefoxDir: "/cache/firefox",
      uboXpiPath: "/cache/ubo.xpi",
      mode: "filtered",
      userFilters: `${CANARY_RULE}\nexample.com##body:style(color: #fff)\n`,
      keepProfile: true,
    });
    expect(capturedSpawn).toEqual({
      bin: "/tmp/ubouf-session-test/firefox-bin/firefox",
      args: [
        "--no-remote",
        "-profile",
        "/tmp/ubouf-session-test/profile",
        expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/open\/0$/),
        expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/open\/1$/),
      ],
      env: { DISPLAY: ":0", TZ: "UTC", LANG: "en-US.UTF-8" },
    });
  });

  test("cleans up session when Firefox exits non-zero", async () => {
    const rootDir = createTempWorkspace();
    setupHostFixture(rootDir, true);

    let cleaned = false;
    const deps: PreviewDependencies = {
      rootDir,
      buildFilters: async () => {},
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: () => ({
        tmpDir: "/tmp/s",
        firefoxBinDir: "/tmp/s/firefox-bin",
        firefoxBin: "/tmp/s/firefox-bin/firefox",
        profileDir: "/tmp/s/profile",
        env: {},
        keepProfile: false,
        trackChild: () => {},
        cleanup: () => {
          cleaned = true;
        },
      }),
      spawnFirefox: () => ({
        exited: Promise.resolve(1),
        kill: () => {},
      }),
    };

    await expect(
      runPreview(
        {
          command: "preview",
          source: { kind: "filter", host: host("example.com") },
          keepProfile: false,
        },
        deps,
      ),
    ).rejects.toThrow(/Firefox exited with code 1/);
    expect(cleaned).toBe(true);
  });

  test("fails before launching browser when compiled filter is missing", async () => {
    const rootDir = createTempWorkspace();
    setupHostFixture(rootDir, false);

    let toolchainCalled = false;
    const deps: PreviewDependencies = {
      rootDir,
      buildFilters: async () => {},
      ensureToolchain: async () => {
        toolchainCalled = true;
        return {
          firefoxDir: "/cache/firefox",
          geckodriverBin: "/cache/geckodriver",
          uboXpiPath: "/cache/ubo.xpi",
        };
      },
    };

    await expect(
      runPreview(
        {
          command: "preview",
          source: { kind: "filter", host: host("example.com") },
          keepProfile: false,
        },
        deps,
      ),
    ).rejects.toThrow(/Compiled filter not found/);
    expect(toolchainCalled).toBe(false);
  });
});

describe("parseCaptureArgs", () => {
  test("parses capture with no optional flags", () => {
    expect(parseCaptureArgs(["capture"])).toEqual({
      command: "capture",
      ci: false,
      keepProfile: false,
    });
  });

  test("parses all capture flags", () => {
    expect(
      parseCaptureArgs([
        "capture",
        "--ci",
        "--keep-profile",
        "--host",
        "news.ycombinator.com",
        "--variant",
        "dark-mode-github-dark",
        "--base-ref",
        "origin/main",
      ]),
    ).toEqual({
      command: "capture",
      host: host("news.ycombinator.com"),
      variant: variant("dark-mode-github-dark"),
      baseRef: gitRef("origin/main"),
      ci: true,
      keepProfile: true,
    });
  });

  test("rejects --variant without --host, duplicate flags, and unknown flags", () => {
    expect(() => parseCaptureArgs(["capture", "--variant", "dark"])).toThrow(
      /Usage: capture/,
    );
    expect(() => parseCaptureArgs(["capture", "--ci", "--ci"])).toThrow(
      /Usage: capture/,
    );
    expect(() => parseCaptureArgs(["capture", "--base-ref"])).toThrow(
      /Usage: capture/,
    );
    expect(() =>
      parseCaptureArgs(["capture", "--base-ref", "--inject"]),
    ).toThrow(/Usage: capture/);
    expect(() => parseCaptureArgs(["capture", "--unknown"])).toThrow(
      /Usage: capture/,
    );
  });
});

describe("runCapture", () => {
  function setupCaptureFixture(rootDir: string, compiledText: string): void {
    const hostDir = join(rootDir, "filters", "example.com");
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(
      join(hostDir, "filter.toml"),
      `host = "example.com"
display_name = "Example"
allowed_domains = ["example.com"]

[variants.dark]
file = "dark.ubo"
description = "Dark"
tags = []

[preview]
ci = true

[[preview.targets]]
url = "https://example.com/"
label = "home"
wait_for = "#main"
`,
      "utf8",
    );
    const rawDir = join(rootDir, "dist", "raw", "example.com");
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(join(rawDir, "dark.txt"), compiledText, "utf8");
  }

  function makeFakeSession(): BrowserSession {
    return {
      tmpDir: "/tmp/ubouf-capture-test",
      firefoxBinDir: "/tmp/ubouf-capture-test/firefox-bin",
      firefoxBin: "/tmp/ubouf-capture-test/firefox-bin/firefox",
      profileDir: "/tmp/ubouf-capture-test/profile",
      env: {},
      keepProfile: false,
      trackChild: () => {},
      cleanup: () => {},
    };
  }

  test("runs 3-way capture, writes report.json, index.html, PNGs, and step summary", async () => {
    const headRoot = createTempWorkspace();
    const baseRoot = createTempWorkspace();
    setupCaptureFixture(headRoot, "example.com##body:style(color: #fff)\n");
    setupCaptureFixture(baseRoot, "example.com##body:style(color: #eee)\n");

    const outDir = join(headRoot, ".artifacts", "visual");
    const summaryPath = join(headRoot, "step-summary.md");
    const modesSeen: string[] = [];

    const deps: CaptureDependencies = {
      rootDir: headRoot,
      outDir,
      stepSummaryPath: summaryPath,
      now: () => new Date("2026-11-27T12:00:00.000Z"),
      getChangedFiles: async () => ["filters/example.com/dark.ubo"],
      buildFilters: async () => {},
      prepareBaseCheckout: async () => ({
        baseRootDir: baseRoot,
        baseDistDir: join(baseRoot, "dist"),
        cleanup: () => {},
      }),
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: (opts) => {
        modesSeen.push(opts.mode);
        return makeFakeSession();
      },
      verifyCanary: async () => ({
        canaryMs: 120,
        observedColor: "rgb(255, 0, 128)",
      }),
      launchWebDriver: async () => ({
        navigate: async () => {},
        getCurrentUrl: async () => parseWebDriverUrl("https://example.com/"),
        getTitle: async () => "Example",
        getHttpStatus: async () => 200,
        executeScript: (async () => "Example content") as <T>() => Promise<T>,
        waitForSelector: async () => {},
        takeScreenshot: async () => new Uint8Array([137, 80, 78, 71]),
        close: async () => {},
      }),
      sleep: async () => {},
    };

    const report = await runCapture(
      parseCaptureArgs(["capture", "--base-ref", "main", "--ci"]),
      deps,
    );

    expect(modesSeen).toEqual(["raw", "filtered", "filtered"]);
    expect(report.results).toEqual([
      {
        host: host("example.com"),
        variant: variant("dark"),
        label: previewLabel("home"),
        url: httpsUrl("https://example.com/"),
        status: "captured",
        panels: {
          raw: "example.com/dark/home/raw.png",
          base: "example.com/dark/home/base.png",
          pr: "example.com/dark/home/pr.png",
        },
      },
    ]);
    expect(existsSync(join(outDir, "report.json"))).toBe(true);
    expect(existsSync(join(outDir, "index.html"))).toBe(true);
    expect(
      existsSync(join(outDir, "example.com", "dark", "home", "raw.png")),
    ).toBe(true);
    expect(
      existsSync(join(outDir, "example.com", "dark", "home", "base.png")),
    ).toBe(true);
    expect(
      existsSync(join(outDir, "example.com", "dark", "home", "pr.png")),
    ).toBe(true);
    expect(readFileSync(summaryPath, "utf8")).toContain(
      "| example.com | dark | home | captured | raw, base, pr | OK |",
    );
  });

  test("records UBO_LOAD_ERROR, writes report, and exits non-zero", async () => {
    const headRoot = createTempWorkspace();
    setupCaptureFixture(headRoot, "example.com##body\n");
    const outDir = join(headRoot, ".artifacts", "visual");

    let currentMode = "";
    let navigatedInFilteredPass = false;
    const deps: CaptureDependencies = {
      rootDir: headRoot,
      outDir,
      buildFilters: async () => {},
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: (opts) => {
        currentMode = opts.mode;
        return makeFakeSession();
      },
      verifyCanary: async () => {
        throw new CaptureFailureError({
          kind: "UBO_LOAD_ERROR",
          message: "Canary failed",
          finalUrl: parseWebDriverUrl("http://127.0.0.1:1234/canary"),
          httpStatus: 200,
          retryCount: 0,
          phaseTimingsMs: { canaryMs: 10000, navigateMs: 10000 },
        });
      },
      launchWebDriver: async () => ({
        navigate: async (url) => {
          const href = "href" in url ? url.href : url.text;
          if (currentMode === "filtered" && href.startsWith("https://")) {
            navigatedInFilteredPass = true;
          }
        },
        getCurrentUrl: async () => parseWebDriverUrl("https://example.com/"),
        getTitle: async () => "Example",
        getHttpStatus: async () => 200,
        executeScript: (async () => "") as <T>() => Promise<T>,
        waitForSelector: async () => {},
        takeScreenshot: async () => new Uint8Array([1, 2, 3]),
        close: async () => {},
      }),
      sleep: async () => {},
    };

    await expect(
      runCli(["capture", "--host", "example.com", "--ci"], deps),
    ).rejects.toThrow(/Visual capture failed for 1 target/);
    expect(navigatedInFilteredPass).toBe(false);
    expect(existsSync(join(outDir, "report.json"))).toBe(true);
    expect(existsSync(join(outDir, "index.html"))).toBe(true);
  });
});

describe("included rules composition in preview and capture", () => {
  const testAdapter: FilterParserAdapter = {
    async lint(filePath, content) {
      const ruleCount = content
        .split("\n")
        .filter(
          (line) =>
            line.trim() !== "" &&
            !line.startsWith("!") &&
            !line.startsWith("["),
        ).length;
      return { filePath, ruleCount, errors: [] };
    },
  };

  function writeMultiHostWorkspace(
    rootDir: string,
    sharedRule: string,
    appRule: string,
  ): void {
    const sharedDir = join(rootDir, "filters", "shared.example");
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(
      join(sharedDir, "filter.toml"),
      `host = "shared.example"
display_name = "Shared"
allowed_domains = ["shared.example"]

[variants.base]
file = "base.ubo"
description = "Shared base rules"
tags = []
`,
      "utf8",
    );
    writeFileSync(
      join(sharedDir, "base.ubo"),
      `[Adblock Plus 2.0]\n! Title: Shared\n${sharedRule}\n`,
      "utf8",
    );

    const appDir = join(rootDir, "filters", "app.example");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(appDir, "filter.toml"),
      `host = "app.example"
display_name = "App"
allowed_domains = ["app.example"]

[variants.dark]
file = "dark.ubo"
description = "App dark"
tags = []
includes = ["shared.example/base"]

[preview]
ci = true

[[preview.targets]]
url = "https://app.example/"
label = "home"
`,
      "utf8",
    );
    writeFileSync(
      join(appDir, "dark.ubo"),
      `! Title: App Dark\n${appRule}\n`,
      "utf8",
    );

    const bundlesDir = join(rootDir, "bundles");
    mkdirSync(bundlesDir, { recursive: true });
    writeFileSync(
      join(bundlesDir, "app.toml"),
      `name = "app"
description = "App subscription"
mode = "explicit"
include = ["app.example/dark"]
`,
      "utf8",
    );
  }

  async function previewList(list: string) {
    const rootDir = createTempWorkspace();
    writeMultiHostWorkspace(
      rootDir,
      "shared.example##.shared-banner",
      "app.example##body:style(color: #fff)",
    );
    let userFilters: string | undefined;
    let tabs = 0;
    await runPreview(parsePreviewArgs(["preview", "--list", list]), {
      rootDir,
      buildFilters: async (dir) => {
        await compileWorkspace(
          {
            rootDir: dir,
            outDir: "dist",
            gitSha: gitSha("a".repeat(40)),
            homepageUrl: httpsUrl("https://example.org"),
          },
          testAdapter,
        );
      },
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: (options) => {
        userFilters = options.userFilters;
        return {
          tmpDir: "/tmp/s",
          firefoxBinDir: "/tmp/s/firefox-bin",
          firefoxBin: "/tmp/s/firefox-bin/firefox",
          profileDir: "/tmp/s/profile",
          env: {},
          keepProfile: false,
          trackChild: () => {},
          cleanup: () => {},
        };
      },
      spawnFirefox: (_bin, args) => {
        tabs = args.filter((arg) => arg.startsWith("http")).length;
        return { exited: Promise.resolve(0), kill: () => {} };
      },
    });
    const served = async (path: string) =>
      (
        await createLocalWebHandler(join(rootDir, "dist"))(
          new Request(`http://localhost/bundles/${path}`),
        )
      ).text();
    return { userFilters, tabs, served };
  }

  test.each([
    ["app", "app"],
    ["none?include=app.example/dark", "none?include=app.example/dark"],
    [
      "https://lists.example/bundles/app?include=shared.example/base",
      "app?include=shared.example/base",
    ],
  ])(
    "runPreview --list %s uses the rules of the endpoint",
    async (list, path) => {
      const { userFilters, tabs, served } = await previewList(list);
      expect(userFilters).toBe(`${CANARY_RULE}\n${await served(path)}`);
      expect(userFilters).toContain("shared.example##.shared-banner");
      // shared.example has no preview page.
      expect(tabs).toBe(1);
    },
  );

  test("runPreview --list reports the endpoint error for an unknown bundle", async () => {
    await expect(previewList("other")).rejects.toThrow(/Unknown bundle/);
  });

  test("runPreview --list reports a list with no preview page", async () => {
    await expect(
      previewList("none?include=shared.example/base"),
    ).rejects.toThrow(/declares \[preview\] targets/);
  });

  test("runPreview loads included rules from another host in subscription composition order", async () => {
    const rootDir = createTempWorkspace();
    writeMultiHostWorkspace(
      rootDir,
      "shared.example##.shared-banner",
      "app.example##body:style(color: #fff)",
    );

    let capturedUserFilters: string | undefined;
    const deps: PreviewDependencies = {
      rootDir,
      buildFilters: async (dir) => {
        await compileWorkspace(
          {
            rootDir: dir,
            outDir: "dist",
            gitSha: gitSha("a".repeat(40)),
            homepageUrl: httpsUrl("https://example.org"),
          },
          testAdapter,
        );
      },
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: (options) => {
        capturedUserFilters = options.userFilters;
        return {
          tmpDir: "/tmp/s",
          firefoxBinDir: "/tmp/s/firefox-bin",
          firefoxBin: "/tmp/s/firefox-bin/firefox",
          profileDir: "/tmp/s/profile",
          env: {},
          keepProfile: false,
          trackChild: () => {},
          cleanup: () => {},
        };
      },
      spawnFirefox: () => ({
        exited: Promise.resolve(0),
        kill: () => {},
      }),
    };

    await runPreview(
      {
        command: "preview",
        source: {
          kind: "filter",
          host: host("app.example"),
          variant: variant("dark"),
        },
        keepProfile: false,
      },
      deps,
    );

    const setContent = readFileSync(
      join(rootDir, "dist", "bundles", "app.txt"),
      "utf8",
    );
    const setBody = setContent.slice(setContent.indexOf("\n\n") + 2);
    expect(capturedUserFilters).toBe(
      `${CANARY_RULE}\n` +
        "shared.example##.shared-banner\napp.example##body:style(color: #fff)\n",
    );
    expect(capturedUserFilters).toBe(`${CANARY_RULE}\n${setBody}`);
  });

  test("runCapture loads included rules in subscription composition order for base and pr passes", async () => {
    const headRoot = createTempWorkspace();
    const baseRoot = createTempWorkspace();
    writeMultiHostWorkspace(
      headRoot,
      "shared.example##.shared-v2",
      "app.example##body:style(color: #fff)",
    );
    writeMultiHostWorkspace(
      baseRoot,
      "shared.example##.shared-v1",
      "app.example##body:style(color: #fff)",
    );

    await compileWorkspace(
      {
        rootDir: headRoot,
        outDir: "dist",
        gitSha: gitSha("b".repeat(40)),
        homepageUrl: httpsUrl("https://example.org"),
      },
      testAdapter,
    );
    await compileWorkspace(
      {
        rootDir: baseRoot,
        outDir: "dist",
        gitSha: gitSha("c".repeat(40)),
        homepageUrl: httpsUrl("https://example.org"),
      },
      testAdapter,
    );

    const userFiltersByMode: Array<{ mode: string; userFilters?: string }> = [];
    const deps: CaptureDependencies = {
      rootDir: headRoot,
      outDir: join(headRoot, ".artifacts", "visual"),
      getChangedFiles: async () => ["filters/shared.example/base.ubo"],
      buildFilters: async () => {},
      prepareBaseCheckout: async () => ({
        baseRootDir: baseRoot,
        baseDistDir: join(baseRoot, "dist"),
        cleanup: () => {},
      }),
      ensureToolchain: async () => ({
        firefoxDir: "/cache/firefox",
        geckodriverBin: "/cache/geckodriver",
        uboXpiPath: "/cache/ubo.xpi",
      }),
      prepareSession: (opts) => {
        userFiltersByMode.push({
          mode: opts.mode,
          ...(opts.userFilters !== undefined
            ? { userFilters: opts.userFilters }
            : {}),
        });
        return {
          tmpDir: "/tmp/ubouf-capture-test",
          firefoxBinDir: "/tmp/ubouf-capture-test/firefox-bin",
          firefoxBin: "/tmp/ubouf-capture-test/firefox-bin/firefox",
          profileDir: "/tmp/ubouf-capture-test/profile",
          env: {},
          keepProfile: false,
          trackChild: () => {},
          cleanup: () => {},
        };
      },
      verifyCanary: async () => ({
        canaryMs: 100,
        observedColor: "rgb(255, 0, 128)",
      }),
      launchWebDriver: async () => ({
        navigate: async () => {},
        getCurrentUrl: async () => parseWebDriverUrl("https://app.example/"),
        getTitle: async () => "App",
        getHttpStatus: async () => 200,
        executeScript: (async () => "") as <T>() => Promise<T>,
        waitForSelector: async () => {},
        takeScreenshot: async () => new Uint8Array([1, 2, 3]),
        close: async () => {},
      }),
    };

    await runCli(["capture", "--base-ref", "main", "--ci"], deps);

    const baseSetContent = readFileSync(
      join(baseRoot, "dist", "bundles", "app.txt"),
      "utf8",
    );
    const baseSetBody = baseSetContent.slice(
      baseSetContent.indexOf("\n\n") + 2,
    );
    const prSetContent = readFileSync(
      join(headRoot, "dist", "bundles", "app.txt"),
      "utf8",
    );
    const prSetBody = prSetContent.slice(prSetContent.indexOf("\n\n") + 2);

    expect(userFiltersByMode).toEqual([
      { mode: "raw" },
      { mode: "filtered", userFilters: `${CANARY_RULE}\n${baseSetBody}` },
      { mode: "filtered", userFilters: `${CANARY_RULE}\n${prSetBody}` },
    ]);
  });
});
