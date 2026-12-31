import { createServer } from "node:net";
import { readJson } from "@ubdf/schema";
import type { BrowserSession } from "./session.ts";

export const NAVIGATION_TIMEOUT_MS = 30_000;
export const WAIT_FOR_TIMEOUT_MS = 10_000;
export const MAX_RETRIES = 2;
export const RETRY_BACKOFF_MS = [1000, 3000] as const;

export const VIEWPORT_WIDTH = 1440;
export const VIEWPORT_HEIGHT = 900;

export type ErrorKind =
  | "UBO_LOAD_ERROR"
  | "BOT_CHALLENGE"
  | "HTTP_ERROR"
  | "REDIRECTED"
  | "NAVIGATION_TIMEOUT"
  | "SELECTOR_TIMEOUT";

export interface PhaseTimingsMs {
  canaryMs?: number;
  navigateMs: number;
  waitMs?: number;
}

export class WebDriverUrl {
  private constructor(
    readonly text: string,
    readonly url: URL,
  ) {}

  static parse(text: string): WebDriverUrl {
    return new WebDriverUrl(text, new URL(text));
  }

  toString(): string {
    return this.text;
  }

  toJSON(): string {
    return this.text;
  }
}

export function parseWebDriverUrl(text: string): WebDriverUrl {
  return WebDriverUrl.parse(text);
}

export interface CaptureError {
  kind: ErrorKind;
  message: string;
  finalUrl: WebDriverUrl;
  httpStatus: number | null;
  retryCount: number;
  phaseTimingsMs: PhaseTimingsMs;
  failureScreenshotPath?: string;
}

export class CaptureFailureError extends Error {
  readonly captureError: CaptureError;

  constructor(captureError: CaptureError) {
    super(captureError.message);
    this.name = "CaptureFailureError";
    this.captureError = captureError;
  }
}

const BOT_CHALLENGE_PATTERN =
  /captcha|verify you are human|access denied|attention required/i;

// Google requires this notice on normal pages that have a protected form.
const RECAPTCHA_NOTICE_PATTERN = /protected by (?:google )?recaptcha/gi;

const LOCALE_SEGMENT_PATTERN = /^\/[a-z]{2}(?:[-_][a-z]{2})?(?=\/|$)/i;

// Ignores scheme, `www.`, query, fragment, trailing slash, and locale prefix.
function isSamePage(requestedUrl: URL, finalUrl: URL): boolean {
  const normalizedPath = (url: URL) =>
    url.pathname.replace(LOCALE_SEGMENT_PATTERN, "").replace(/\/+$/, "");
  return (
    requestedUrl.hostname.replace(/^www\./, "") ===
      finalUrl.hostname.replace(/^www\./, "") &&
    normalizedPath(requestedUrl) === normalizedPath(finalUrl)
  );
}

export interface ClassificationInput {
  httpStatus: number | null;
  requestedUrl?: WebDriverUrl;
  finalUrl?: WebDriverUrl;
  hasScriptChallenge?: boolean;
  title?: string;
  bodyText?: string;
  timedOutPhase?: "navigation" | "selector";
  message?: string;
}

export interface NavigationFailure {
  kind: ErrorKind;
  message: string;
  // False when a retry cannot help, or would only step past a bot challenge.
  retryable?: boolean;
}

export function classifyNavigationFailure(
  input: ClassificationInput,
): NavigationFailure | null {
  if (input.timedOutPhase === "navigation") {
    return {
      kind: "NAVIGATION_TIMEOUT",
      message: input.message ?? "Navigation timed out",
    };
  }

  if (input.timedOutPhase === "selector") {
    return {
      kind: "SELECTOR_TIMEOUT",
      message: input.message ?? "Selector wait timed out",
    };
  }

  const { httpStatus, title = "", bodyText = "" } = input;
  if (httpStatus === 403 || httpStatus === 429 || httpStatus === 503) {
    return {
      kind: "BOT_CHALLENGE",
      message: input.message ?? `Bot challenge detected (HTTP ${httpStatus})`,
    };
  }

  if (
    BOT_CHALLENGE_PATTERN.test(title) ||
    BOT_CHALLENGE_PATTERN.test(bodyText.replace(RECAPTCHA_NOTICE_PATTERN, ""))
  ) {
    return {
      kind: "BOT_CHALLENGE",
      message: input.message ?? "Bot challenge detected in page content",
    };
  }

  if (input.hasScriptChallenge) {
    return {
      kind: "BOT_CHALLENGE",
      message: input.message ?? "JavaScript bot challenge detected",
      retryable: false,
    };
  }

  if (httpStatus !== null && httpStatus >= 400) {
    return {
      kind: "HTTP_ERROR",
      message: input.message ?? `HTTP error ${httpStatus}`,
    };
  }

  const { requestedUrl, finalUrl } = input;
  if (
    requestedUrl !== undefined &&
    finalUrl !== undefined &&
    !isSamePage(requestedUrl.url, finalUrl.url)
  ) {
    return {
      kind: "REDIRECTED",
      message:
        input.message ??
        `Requested ${requestedUrl.text} but landed on ${finalUrl.text}`,
      retryable: false,
    };
  }

  return null;
}

async function findFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate ephemeral port"));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function waitForGeckodriverReady(
  baseUrl: URL,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl.origin}/status`);
      if (response.ok) {
        return;
      }
    } catch {
      // Geckodriver is still starting.
    }
    await Bun.sleep(100);
  }
  throw new Error(`geckodriver did not become ready within ${timeoutMs}ms`);
}

type WebDriverSessionId = {
  readonly kind: "webdriver-session";
  readonly value: string;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function responseValue(json: unknown): unknown {
  if (!record(json) || !("value" in json))
    throw new Error("Invalid WebDriver response");
  return json.value;
}

function errorField(value: unknown, field: string, fallback: string): string {
  return record(value) && typeof value[field] === "string"
    ? value[field]
    : fallback;
}

export interface WebDriverLaunchOptions {
  geckodriverBin: string;
  session: BrowserSession;
  headless?: boolean;
}

export class WebDriverClient {
  private readonly baseUrl: URL;
  private readonly sessionId: WebDriverSessionId;
  private readonly process: Bun.Subprocess;
  private closed = false;

  private constructor(
    baseUrl: URL,
    sessionId: WebDriverSessionId,
    proc: Bun.Subprocess,
  ) {
    this.baseUrl = baseUrl;
    this.sessionId = sessionId;
    this.process = proc;
  }

  static async launch(
    options: WebDriverLaunchOptions,
  ): Promise<WebDriverClient> {
    const port = await findFreePort();
    const baseUrl = new URL(`http://127.0.0.1:${port}`);
    const headless = options.headless ?? true;

    const proc = Bun.spawn(
      [options.geckodriverBin, "--host", "127.0.0.1", "--port", String(port)],
      {
        env: options.session.env,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    options.session.trackChild(proc);

    try {
      await waitForGeckodriverReady(baseUrl);

      const firefoxArgs = headless
        ? ["-headless", "--no-remote", "-profile", options.session.profileDir]
        : ["--no-remote", "-profile", options.session.profileDir];

      const sessionResponse = await fetch(`${baseUrl.origin}/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          capabilities: {
            alwaysMatch: {
              browserName: "firefox",
              "moz:firefoxOptions": {
                binary: options.session.firefoxBin,
                args: firefoxArgs,
              },
            },
          },
        }),
      });

      const value = responseValue(await readJson(sessionResponse));
      if (
        !sessionResponse.ok ||
        !record(value) ||
        typeof value.sessionId !== "string" ||
        !value.sessionId
      ) {
        throw new Error(
          `Failed to create WebDriver session: ${errorField(value, "message", sessionResponse.statusText)}`,
        );
      }

      const client = new WebDriverClient(
        baseUrl,
        { kind: "webdriver-session", value: value.sessionId },
        proc,
      );
      await client.setTimeouts(NAVIGATION_TIMEOUT_MS);
      await client.setViewportSize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      return client;
    } catch (error) {
      proc.kill("SIGTERM");
      throw error;
    }
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    const response = await fetch(
      `${this.baseUrl.origin}/session/${encodeURIComponent(this.sessionId.value)}${path}`,
      {
        method,
        ...(body !== undefined && {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      },
    );
    const value = responseValue(await readJson(response));
    if (!response.ok) {
      throw new Error(
        `${errorField(value, "error", "webdriver error")}: ${errorField(value, "message", response.statusText)}`,
      );
    }
    return value;
  }

  private async requestString(method: string, path: string): Promise<string> {
    const value = await this.request(method, path);
    if (typeof value !== "string")
      throw new Error("Invalid WebDriver string response");
    return value;
  }

  async setTimeouts(pageLoadMs: number): Promise<void> {
    await this.request("POST", "/timeouts", { pageLoad: pageLoadMs });
  }

  async setViewportSize(
    targetWidth: number,
    targetHeight: number,
  ): Promise<void> {
    await this.request("POST", "/window/rect", {
      width: targetWidth,
      height: targetHeight,
    });
    const chromeDelta = await this.executeScript(
      "return { dw: window.outerWidth - window.innerWidth, dh: window.outerHeight - window.innerHeight };",
    );
    if (
      !record(chromeDelta) ||
      typeof chromeDelta.dw !== "number" ||
      typeof chromeDelta.dh !== "number"
    )
      throw new Error("Invalid WebDriver viewport response");
    if (chromeDelta.dw !== 0 || chromeDelta.dh !== 0) {
      await this.request("POST", "/window/rect", {
        width: targetWidth + chromeDelta.dw,
        height: targetHeight + chromeDelta.dh,
      });
    }
  }

  async navigate(url: URL | WebDriverUrl): Promise<void> {
    await this.request("POST", "/url", { url: url.toString() });
  }

  async getCurrentUrl(): Promise<WebDriverUrl> {
    return parseWebDriverUrl(await this.requestString("GET", "/url"));
  }

  async getTitle(): Promise<string> {
    return await this.requestString("GET", "/title");
  }

  async executeScript(script: string, args: unknown[] = []): Promise<unknown> {
    return await this.request("POST", "/execute/sync", { script, args });
  }

  async getHttpStatus(): Promise<number | null> {
    const value = await this.executeScript(
      'const nav = performance.getEntriesByType("navigation")[0]; return nav && typeof nav.responseStatus === "number" ? nav.responseStatus : null;',
    );
    if (value !== null && typeof value !== "number")
      throw new Error("Invalid WebDriver status response");
    return value;
  }

  async waitForSelector(
    selector: string,
    timeoutMs = WAIT_FOR_TIMEOUT_MS,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const found = await this.executeScript(
        "return document.querySelector(arguments[0]) !== null;",
        [selector],
      );
      if (found) {
        return;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Selector ${selector} not found within ${timeoutMs}ms`);
      }
      await Bun.sleep(250);
    }
  }

  async takeScreenshot(): Promise<Uint8Array> {
    const base64 = await this.requestString("GET", "/screenshot");
    return Uint8Array.from(Buffer.from(base64, "base64"));
  }

  async hoverSelector(selector: string): Promise<void> {
    const element = await this.request("POST", "/element", {
      using: "css selector",
      value: selector,
    });
    if (!record(element)) throw new Error("Invalid WebDriver element response");
    const elementId =
      element["element-6066-11e4-a52e-4f735466cecf"] ??
      Object.values(element)[0];
    if (typeof elementId !== "string" || !elementId) {
      throw new Error(`Element not found for hover selector: ${selector}`);
    }
    await this.request("POST", "/actions", {
      actions: [
        {
          type: "pointer",
          id: "mouse",
          parameters: { pointerType: "mouse" },
          actions: [
            {
              type: "pointerMove",
              duration: 100,
              origin: { "element-6066-11e4-a52e-4f735466cecf": elementId },
              x: 0,
              y: 0,
            },
          ],
        },
      ],
    });
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    try {
      await this.request("DELETE", "");
    } catch {
      // Ignore errors when session has already closed.
    }
    try {
      this.process.kill("SIGTERM");
    } catch {
      // Ignore if geckodriver already exited.
    }
  }
}
