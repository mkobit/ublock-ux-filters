import type { HttpsUrl } from "@ubdf/schema";
import {
  CaptureFailureError,
  parseWebDriverUrl,
  type WebDriverUrl,
} from "./webdriver.ts";

export const CANARY_RULE =
  "127.0.0.1##.ubouf-canary:style(background-color: rgb(255, 0, 128) !important)";

export const CANARY_EXPECTED_COLOR = "rgb(255, 0, 128)";
export const CANARY_POLL_INTERVAL_MS = 500;
export const CANARY_TIMEOUT_MS = 10_000;
export const PREVIEW_GATE_TIMEOUT_MS = 30_000;

export interface CanaryDriver {
  navigate: (url: URL | WebDriverUrl) => Promise<void>;
  executeScript: (script: string) => Promise<unknown>;
}

const CANARY_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>ubouf canary</title></head>
<body>
<div class="ubouf-canary" style="width:16px;height:16px;background-color:rgb(0,0,0)"></div>
</body>
</html>`;

export interface CanaryServer {
  url: URL;
  stop: () => void;
}

export function startCanaryServer(): CanaryServer {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/canary") {
        return new Response(CANARY_HTML, {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("Not found", { status: 404 });
    },
  });

  return {
    url: new URL(`http://127.0.0.1:${server.port}/canary`),
    stop: () => {
      server.stop(true);
    },
  };
}

export interface VerifyCanaryOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export async function verifyCanary(
  driver: CanaryDriver,
  options: VerifyCanaryOptions = {},
): Promise<{ canaryMs: number; observedColor: string | null }> {
  const timeoutMs = options.timeoutMs ?? CANARY_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? CANARY_POLL_INTERVAL_MS;
  const server = startCanaryServer();
  const startedAt = Date.now();

  try {
    await driver.navigate(server.url);
    const deadline = startedAt + timeoutMs;
    let observedColor: string | null = null;

    while (true) {
      const color = await driver.executeScript(
        'const el = document.querySelector(".ubouf-canary"); return el ? getComputedStyle(el).backgroundColor : null;',
      );
      observedColor = typeof color === "string" ? color : null;

      if (observedColor === CANARY_EXPECTED_COLOR) {
        return {
          canaryMs: Date.now() - startedAt,
          observedColor,
        };
      }

      if (Date.now() >= deadline) {
        break;
      }

      await Bun.sleep(pollIntervalMs);
    }

    throw new CaptureFailureError({
      kind: "UBO_LOAD_ERROR",
      message: `uBlock Origin canary rule did not apply within ${timeoutMs}ms (observed: ${String(observedColor)})`,
      finalUrl: parseWebDriverUrl(server.url.href),
      httpStatus: 200,
      retryCount: 0,
      phaseTimingsMs: {
        canaryMs: Date.now() - startedAt,
        navigateMs: Date.now() - startedAt,
      },
    });
  } finally {
    server.stop();
  }
}

export interface PreviewGate {
  urls: URL[];
  stop: () => void;
}

// Opens a target only after the canary rule applies. Firefox installs uBlock
// Origin during startup, so a target opened directly loads without the filter.
function previewGateHtml(targetUrl: string, timeoutMs: number): string {
  const literal = (value: string): string =>
    JSON.stringify(value).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>Loading the filter</title>
</head>
<body>
<p id="status">Waiting for uBlock Origin to load the filter.</p>
<div class="ubouf-canary" style="width:16px;height:16px;background-color:rgb(0,0,0)"></div>
<script>
const startedAt = Number(sessionStorage.getItem("startedAt") ?? Date.now());
sessionStorage.setItem("startedAt", String(startedAt));
const check = () => {
  const canary = document.querySelector(".ubouf-canary");
  if (getComputedStyle(canary).backgroundColor === ${literal(CANARY_EXPECTED_COLOR)}) {
    location.replace(${literal(targetUrl)});
  } else if (Date.now() - startedAt < ${timeoutMs}) {
    location.reload();
  } else {
    document.title = "Filter not loaded";
    document.querySelector("#status").textContent =
      "uBlock Origin did not load the filter. Close this window and start the preview again.";
  }
};
setTimeout(check, ${CANARY_POLL_INTERVAL_MS});
</script>
</body>
</html>`;
}

export function startPreviewGate(
  targetUrls: HttpsUrl[],
  timeoutMs = PREVIEW_GATE_TIMEOUT_MS,
): PreviewGate {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const match = /^\/open\/(\d+)$/.exec(new URL(req.url).pathname);
      const targetUrl = match ? targetUrls[Number(match[1])] : undefined;
      if (targetUrl === undefined) {
        return new Response("Not found", { status: 404 });
      }
      return new Response(previewGateHtml(targetUrl, timeoutMs), {
        headers: {
          "cache-control": "no-store",
          "content-type": "text/html; charset=utf-8",
        },
      });
    },
  });
  return {
    urls: targetUrls.map(
      (_url, index) => new URL(`http://127.0.0.1:${server.port}/open/${index}`),
    ),
    stop: () => {
      server.stop(true);
    },
  };
}
