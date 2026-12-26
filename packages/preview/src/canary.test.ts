import { describe, expect, test } from "bun:test";
import type { CanaryDriver } from "./canary.ts";
import {
  CANARY_EXPECTED_COLOR,
  startCanaryServer,
  verifyCanary,
} from "./canary.ts";
import { CaptureFailureError } from "./webdriver.ts";

describe("startCanaryServer", () => {
  test("serves canary HTML at /canary and 404 elsewhere", async () => {
    const server = startCanaryServer();
    try {
      const ok = await fetch(server.url);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("text/html; charset=utf-8");
      const html = await ok.text();
      expect(html).toContain('class="ubouf-canary"');

      const notFound = await fetch(new URL("/other", server.url));
      expect(notFound.status).toBe(404);
    } finally {
      server.stop();
    }
  });
});

describe("verifyCanary", () => {
  test("succeeds immediately when the canary color matches", async () => {
    const navigated: string[] = [];
    const driver: CanaryDriver = {
      async navigate(url) {
        navigated.push(url);
      },
      async executeScript<T>() {
        return CANARY_EXPECTED_COLOR as T;
      },
    };

    const result = await verifyCanary(driver, {
      timeoutMs: 50,
      pollIntervalMs: 5,
    });
    expect(navigated).toHaveLength(1);
    expect(navigated[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/canary$/);
    expect(result.observedColor).toBe(CANARY_EXPECTED_COLOR);
    expect(result.canaryMs).toBeGreaterThanOrEqual(0);
  });

  test("polls until the canary rule applies", async () => {
    let checks = 0;
    const driver: CanaryDriver = {
      async navigate() {},
      async executeScript<T>() {
        checks += 1;
        return (checks >= 3 ? CANARY_EXPECTED_COLOR : "rgb(0, 0, 0)") as T;
      },
    };

    const result = await verifyCanary(driver, {
      timeoutMs: 100,
      pollIntervalMs: 5,
    });
    expect(checks).toBe(3);
    expect(result.observedColor).toBe(CANARY_EXPECTED_COLOR);
  });

  test("throws CaptureFailureError with UBO_LOAD_ERROR on timeout", async () => {
    const driver: CanaryDriver = {
      async navigate() {},
      async executeScript<T>() {
        return "rgb(0, 0, 0)" as T;
      },
    };

    try {
      await verifyCanary(driver, { timeoutMs: 25, pollIntervalMs: 5 });
      throw new Error("Expected verifyCanary to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(CaptureFailureError);
      expect((error as CaptureFailureError).captureError.kind).toBe(
        "UBO_LOAD_ERROR",
      );
      expect((error as CaptureFailureError).message).toContain(
        "observed: rgb(0, 0, 0)",
      );
    }
  });
});
