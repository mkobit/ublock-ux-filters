import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Host, HttpsUrl, PreviewLabel, VariantName } from "@ubdf/schema";
import type { CanaryDriver } from "./canary.ts";
import { verifyCanary } from "./canary.ts";
import type { BrowserSession, PrepareSessionOptions } from "./session.ts";
import { prepareSession } from "./session.ts";
import type { ToolchainPaths } from "./toolchain.ts";
import type {
  CaptureError,
  NavigationFailure,
  WebDriverLaunchOptions,
  WebDriverUrl,
} from "./webdriver.ts";
import {
  CaptureFailureError,
  classifyNavigationFailure,
  MAX_RETRIES,
  parseWebDriverUrl,
  RETRY_BACKOFF_MS,
  WAIT_FOR_TIMEOUT_MS,
  WebDriverClient,
} from "./webdriver.ts";

export type CapturePass = "raw" | "base" | "pr";

export interface CaptureDriver extends CanaryDriver {
  getCurrentUrl: () => Promise<WebDriverUrl>;
  getTitle: () => Promise<string>;
  getHttpStatus: () => Promise<number | null>;
  executeScript: (script: string, args?: unknown[]) => Promise<unknown>;
  waitForSelector: (selector: string, timeoutMs?: number) => Promise<void>;
  takeScreenshot: () => Promise<Uint8Array>;
  close: () => Promise<void>;
}

export interface CaptureTargetSpec {
  host: Host;
  variant: VariantName;
  label: PreviewLabel;
  url: HttpsUrl;
  waitFor?: string;
}

export type PassOutcome =
  | { ok: true; relativePath: string }
  | { ok: false; error: CaptureError };

export interface ExecutePassOptions {
  pass: CapturePass;
  targets: CaptureTargetSpec[];
  outDir: string;
  toolchain: ToolchainPaths;
  userFilters?: string;
  keepProfile?: boolean;
}

export interface CaptureRunnerDependencies {
  prepareSession?: (options: PrepareSessionOptions) => BrowserSession;
  launchWebDriver?: (options: WebDriverLaunchOptions) => Promise<CaptureDriver>;
  verifyCanary?: (
    driver: CanaryDriver,
  ) => Promise<{ canaryMs: number; observedColor: string | null }>;
  sleep?: (ms: number) => Promise<void>;
}

export type CaptureTargetKey = `${Host}/${VariantName}/${PreviewLabel}`;

export function targetKey(
  target: Pick<CaptureTargetSpec, "host" | "variant" | "label">,
): CaptureTargetKey {
  return `${target.host}/${target.variant}/${target.label}`;
}

function isTimeoutMessage(message: string): boolean {
  return /timed?\s*out|timeout/i.test(message);
}

async function tryCaptureFailureScreenshot(
  driver: CaptureDriver,
  outDir: string,
  target: CaptureTargetSpec,
  pass: CapturePass,
): Promise<string | undefined> {
  try {
    const png = await driver.takeScreenshot();
    const relPath = `${target.host}/${target.variant}/${target.label}/failure-${pass}.png`;
    const absPath = join(outDir, relPath);
    mkdirSync(join(outDir, target.host, target.variant, target.label), {
      recursive: true,
    });
    writeFileSync(absPath, png);
    return relPath;
  } catch {
    return undefined;
  }
}

// The page submits this form itself, so also check for the URL it leads to.
const SCRIPT_CHALLENGE_SCRIPT =
  "return document.querySelector('input[name=\"js_challenge\"]') !== null || new URLSearchParams(location.search).has('js_challenge');";

async function inspectPage(
  driver: CaptureDriver,
  requestedUrl: WebDriverUrl,
): Promise<{
  finalUrl: WebDriverUrl;
  httpStatus: number | null;
  failure: NavigationFailure | null;
}> {
  const hasScriptChallenge = await driver
    .executeScript(SCRIPT_CHALLENGE_SCRIPT)
    .then((value) => value === true)
    .catch(() => false);
  // Keep the requested URL if the current URL query fails.
  const finalUrl = await driver.getCurrentUrl().catch(() => requestedUrl);
  const httpStatus = await driver.getHttpStatus().catch(() => null);
  const [title, bodyText] = await Promise.all([
    driver.getTitle().catch(() => ""),
    driver
      .executeScript("return document.body?.innerText?.slice(0, 4000) ?? '';")
      .then((value) => (typeof value === "string" ? value : ""))
      .catch(() => ""),
  ]);
  const failure = classifyNavigationFailure({
    httpStatus,
    title,
    bodyText,
    requestedUrl,
    finalUrl,
    hasScriptChallenge,
  });
  return { finalUrl, httpStatus, failure };
}

async function captureTargetWithRetries(
  driver: CaptureDriver,
  target: CaptureTargetSpec,
  pass: CapturePass,
  outDir: string,
  canaryMs: number | undefined,
  sleep: (ms: number) => Promise<void>,
): Promise<PassOutcome> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const navStart = Date.now();
    let navigateMs = 0;
    let waitMs: number | undefined;
    let finalUrl = parseWebDriverUrl(target.url);
    let httpStatus: number | null = null;
    let failure: NavigationFailure | null = null;

    try {
      await driver.navigate(parseWebDriverUrl(target.url));
      navigateMs = Date.now() - navStart;

      ({ finalUrl, httpStatus, failure } = await inspectPage(
        driver,
        parseWebDriverUrl(target.url),
      ));

      if (failure === null && target.waitFor !== undefined) {
        const waitStart = Date.now();
        let selectorFailure: NavigationFailure | null = null;
        try {
          await driver.waitForSelector(target.waitFor, WAIT_FOR_TIMEOUT_MS);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          selectorFailure = classifyNavigationFailure({
            httpStatus,
            timedOutPhase: "selector",
            message,
          });
        }
        waitMs = Date.now() - waitStart;
        // Page scripts can navigate away during the wait.
        ({ finalUrl, httpStatus, failure } = await inspectPage(
          driver,
          parseWebDriverUrl(target.url),
        ));
        failure ??= selectorFailure;
      }

      if (failure === null) {
        const png = await driver.takeScreenshot();
        const relPath = `${target.host}/${target.variant}/${target.label}/${pass}.png`;
        const targetDir = join(
          outDir,
          target.host,
          target.variant,
          target.label,
        );
        mkdirSync(targetDir, { recursive: true });
        writeFileSync(join(outDir, relPath), png);
        return { ok: true, relativePath: relPath };
      }
    } catch (error) {
      navigateMs = Date.now() - navStart;
      const message = error instanceof Error ? error.message : String(error);
      failure = classifyNavigationFailure({
        httpStatus,
        timedOutPhase: isTimeoutMessage(message) ? "navigation" : "navigation",
        message,
      });
    }

    if (attempt < MAX_RETRIES && failure?.retryable !== false) {
      const backoff =
        RETRY_BACKOFF_MS[attempt] ??
        RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1] ??
        3000;
      await sleep(backoff);
      continue;
    }

    const failureScreenshotPath = await tryCaptureFailureScreenshot(
      driver,
      outDir,
      target,
      pass,
    );
    const resolvedFailure = failure ?? {
      kind: "NAVIGATION_TIMEOUT" as const,
      message: "Navigation failed",
    };

    const captureError: CaptureError = {
      kind: resolvedFailure.kind,
      message: resolvedFailure.message,
      finalUrl,
      httpStatus,
      retryCount: attempt,
      phaseTimingsMs: {
        navigateMs,
        ...(canaryMs !== undefined ? { canaryMs } : {}),
        ...(waitMs !== undefined ? { waitMs } : {}),
      },
      ...(failureScreenshotPath !== undefined ? { failureScreenshotPath } : {}),
    };

    return { ok: false, error: captureError };
  }

  throw new Error("Unreachable retry loop termination");
}

export async function executePassForTargets(
  options: ExecutePassOptions,
  deps: CaptureRunnerDependencies = {},
): Promise<Map<CaptureTargetKey, PassOutcome>> {
  const outcomes = new Map<CaptureTargetKey, PassOutcome>();
  if (options.targets.length === 0) {
    return outcomes;
  }

  const createSession = deps.prepareSession ?? prepareSession;
  const launchDriver =
    deps.launchWebDriver ??
    ((launchOpts) => WebDriverClient.launch(launchOpts));
  const runCanary = deps.verifyCanary ?? ((driver) => verifyCanary(driver));
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));

  const session = createSession({
    firefoxDir: options.toolchain.firefoxDir,
    mode: options.pass === "raw" ? "raw" : "filtered",
    ...(options.pass !== "raw"
      ? { uboXpiPath: options.toolchain.uboXpiPath }
      : {}),
    ...(options.userFilters !== undefined
      ? { userFilters: options.userFilters }
      : {}),
    ...(options.keepProfile !== undefined
      ? { keepProfile: options.keepProfile }
      : {}),
  });

  let driver: CaptureDriver | undefined;
  try {
    driver = await launchDriver({
      geckodriverBin: options.toolchain.geckodriverBin,
      session,
      headless: true,
    });

    let canaryMs: number | undefined;
    if (options.pass !== "raw") {
      try {
        const canaryResult = await runCanary(driver);
        canaryMs = canaryResult.canaryMs;
      } catch (error) {
        const captureError: CaptureError =
          error instanceof CaptureFailureError
            ? error.captureError
            : {
                kind: "UBO_LOAD_ERROR",
                message: error instanceof Error ? error.message : String(error),
                finalUrl: parseWebDriverUrl("http://127.0.0.1/canary"),
                httpStatus: null,
                retryCount: 0,
                phaseTimingsMs: { navigateMs: 0 },
              };
        for (const target of options.targets) {
          outcomes.set(targetKey(target), { ok: false, error: captureError });
        }
        return outcomes;
      }
    }

    for (const target of options.targets) {
      const outcome = await captureTargetWithRetries(
        driver,
        target,
        options.pass,
        options.outDir,
        canaryMs,
        sleep,
      );
      outcomes.set(targetKey(target), outcome);
    }

    return outcomes;
  } finally {
    if (driver) {
      await driver.close();
    }
    session.cleanup();
  }
}
