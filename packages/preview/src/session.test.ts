import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson } from "@ubdf/schema";
import {
  buildSanitizedEnv,
  cloneDirectoryWithHardlinks,
  prepareSession,
} from "./session.ts";

const tempDirs: string[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPoliciesFile(value: unknown): value is {
  policies: {
    Extensions: { Install: string[] };
    "3rdparty": {
      Extensions: {
        "uBlock0@raymondhill.net": {
          adminSettings: {
            userSettings: { autoUpdate: boolean };
            selectedFilterLists: string[];
            userFilters: string;
          };
        };
      };
    };
  };
} {
  if (!isRecord(value) || !isRecord(value["policies"])) return false;
  const policies = value["policies"];
  const extensions = policies["Extensions"];
  const thirdParty = policies["3rdparty"];
  if (
    !isRecord(extensions) ||
    !Array.isArray(extensions["Install"]) ||
    !extensions["Install"].every((path) => typeof path === "string") ||
    !isRecord(thirdParty) ||
    !isRecord(thirdParty["Extensions"])
  )
    return false;
  const ublock = thirdParty["Extensions"]["uBlock0@raymondhill.net"];
  if (!isRecord(ublock) || !isRecord(ublock["adminSettings"])) return false;
  const admin = ublock["adminSettings"];
  const settings = admin["userSettings"];
  return (
    isRecord(settings) &&
    typeof settings["autoUpdate"] === "boolean" &&
    Array.isArray(admin["selectedFilterLists"]) &&
    admin["selectedFilterLists"].every((item) => typeof item === "string") &&
    typeof admin["userFilters"] === "string"
  );
}

function isNodeErrorWithCode(
  error: unknown,
  code: string,
): error is NodeJS.ErrnoException {
  return isRecord(error) && error["code"] === code;
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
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

function createFakeFirefoxDir(root: string): string {
  const firefoxDir = join(root, "firefox-bin");
  mkdirSync(join(firefoxDir, "browser"), { recursive: true });
  writeFileSync(join(firefoxDir, "firefox"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(firefoxDir, "browser", "omni.ja"), "omni-data");
  return firefoxDir;
}

describe("session", () => {
  test("buildSanitizedEnv strips credentials and pins TZ and LANG", () => {
    const sanitized = buildSanitizedEnv({
      PATH: "/usr/bin",
      HOME: "/home/runner",
      TMPDIR: "/tmp",
      DISPLAY: ":99",
      GITHUB_TOKEN: "ghp_secret",
      GH_TOKEN: "gho_secret",
      AWS_SECRET_ACCESS_KEY: "aws_secret",
    });

    expect(sanitized).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/runner",
      TMPDIR: "/tmp",
      DISPLAY: ":99",
      TZ: "UTC",
      LANG: "en-US.UTF-8",
    });
    expect(sanitized["GITHUB_TOKEN"]).toBeUndefined();
    expect(sanitized["GH_TOKEN"]).toBeUndefined();
    expect(sanitized["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
  });

  test("prepares user.js and policies.json for filtered mode, and omits policies.json for raw mode", () => {
    const root = makeTempDir("ubouf-sess-");
    const firefoxDir = createFakeFirefoxDir(root);

    const filtered = prepareSession({
      firefoxDir,
      uboXpiPath: "/cache/uBlock0.xpi",
      mode: "filtered",
      userFilters: "127.0.0.1##.canary",
      baseTmpDir: root,
    });

    try {
      const userJs = readFileSync(join(filtered.profileDir, "user.js"), "utf8");
      expect(userJs).toContain('user_pref("ui.systemUsesDarkTheme", 0);');
      for (const pref of [
        'user_pref("browser.aboutwelcome.enabled", false);',
        'user_pref("media.webspeech.synth.dont_notify_on_error", true);',
        'user_pref("termsofuse.bypassNotification", true);',
      ]) {
        expect(userJs).toContain(pref);
      }
      expect(userJs).toContain('user_pref("intl.accept_languages", "en-US");');
      expect(userJs).toContain(
        'user_pref("layout.css.devPixelsPerPx", "1.0");',
      );

      const policiesPath = join(
        filtered.firefoxBinDir,
        "distribution",
        "policies.json",
      );
      expect(existsSync(policiesPath)).toBe(true);
      const policies = parseJson(readFileSync(policiesPath, "utf8"));
      if (!isPoliciesFile(policies)) throw new Error("Invalid policy fixture");
      expect(policies.policies.Extensions.Install).toEqual([
        "/cache/uBlock0.xpi",
      ]);
      const admin =
        policies.policies["3rdparty"].Extensions["uBlock0@raymondhill.net"]
          .adminSettings;
      expect(admin.userSettings.autoUpdate).toBe(false);
      expect(admin.selectedFilterLists).toEqual(["user-filters"]);
      expect(admin.userFilters).toBe("127.0.0.1##.canary");
    } finally {
      filtered.cleanup();
    }
    expect(existsSync(filtered.tmpDir)).toBe(false);

    const raw = prepareSession({
      firefoxDir,
      mode: "raw",
      baseTmpDir: root,
    });
    try {
      expect(
        existsSync(join(raw.firefoxBinDir, "distribution", "policies.json")),
      ).toBe(false);
    } finally {
      raw.cleanup();
    }
  });

  test("clones via hardlinks and falls back to copy on EXDEV", () => {
    const root = makeTempDir("ubouf-clone-");
    const firefoxDir = createFakeFirefoxDir(root);

    const hardlinkDest = join(root, "hardlink-dest");
    cloneDirectoryWithHardlinks(firefoxDir, hardlinkDest);
    expect(statSync(join(hardlinkDest, "firefox")).ino).toBe(
      statSync(join(firefoxDir, "firefox")).ino,
    );

    const exdevDest = join(root, "exdev-dest");
    cloneDirectoryWithHardlinks(firefoxDir, exdevDest, () => {
      const err = Object.assign(new Error("cross-device link not permitted"), {
        code: "EXDEV",
      });
      if (!isNodeErrorWithCode(err, "EXDEV")) {
        throw new Error("Expected errno error fixture");
      }
      throw err;
    });
    expect(existsSync(join(exdevDest, "firefox"))).toBe(true);
    expect(statSync(join(exdevDest, "firefox")).ino).not.toBe(
      statSync(join(firefoxDir, "firefox")).ino,
    );
    expect(readFileSync(join(exdevDest, "browser", "omni.ja"), "utf8")).toBe(
      "omni-data",
    );
  });

  test("respects keepProfile on cleanup", () => {
    const root = makeTempDir("ubouf-keep-");
    const firefoxDir = createFakeFirefoxDir(root);

    const session = prepareSession({
      firefoxDir,
      mode: "raw",
      keepProfile: true,
      baseTmpDir: root,
    });
    session.cleanup();
    expect(existsSync(session.tmpDir)).toBe(true);
  });
});
