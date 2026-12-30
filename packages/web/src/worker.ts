import type { BuildManifest } from "../../schema/src/index.ts";
import {
  EMPTY_BUNDLE,
  selectFilters,
  stripFragmentHeaders,
} from "../../schema/src/index.ts";
import { MAX_FILTERS, MAX_NAMES } from "./limits.ts";

export interface AssetsBinding {
  fetch(input: Request | string): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: AssetsBinding;
}

const HOMEPAGE_URL = "https://github.com/mkobit/ublock-ux-filters";
const LIST_CACHE_CONTROL = "public, max-age=300";
const BUNDLE_ROOT = "/bundles/";

// The endpoint writes unknown names into the list, so keep out anything that could become a rule.
const PRINTABLE_NAME = /^[a-z0-9./-]{1,120}$/i;

function textResponse(
  body: string | null,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000",
    ...(status >= 400 ? { "Cache-Control": "no-store" } : {}),
    ...extraHeaders,
  });
  return new Response(body, { status, headers });
}

// The version header changes with each commit, so the ETag ignores it. The ETag is weak
// because lists with the same rules can differ in that header.
async function listResponse(request: Request, body: string): Promise<Response> {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(body.replace(/^! Version: .*$/m, "")),
    ),
  );
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"));
  const etag = `"${hash.join("")}"`;
  const headers = {
    "Cache-Control": LIST_CACHE_CONTROL,
    ETag: `W/${etag}`,
  };
  const known = (request.headers.get("If-None-Match") ?? "")
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""));
  return known.includes(etag) || known.includes("*")
    ? textResponse(null, 304, headers)
    : textResponse(body, 200, headers);
}

function readNames(params: URLSearchParams, key: string): string[] {
  const names = params
    .getAll(key)
    .flatMap((value) => value.split(","))
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  return [...new Set(names)];
}

async function readAsset(
  requestUrl: string,
  path: string,
  assets: AssetsBinding,
): Promise<string | null> {
  const url = new URL(`/${path.replace(/^\/+/, "")}`, requestUrl);
  try {
    const response = await assets.fetch(new Request(url.toString()));
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readManifest(
  requestUrl: string,
  assets: AssetsBinding,
): Promise<BuildManifest | null> {
  const text = await readAsset(requestUrl, "manifest.json", assets);
  if (text === null) {
    return null;
  }
  try {
    const manifest = JSON.parse(text) as BuildManifest;
    return isRecord(manifest) &&
      isRecord(manifest.entries) &&
      isRecord(manifest.hosts) &&
      isRecord(manifest.bundles) &&
      isRecord(manifest.aliases)
      ? manifest
      : null;
  } catch {
    return null;
  }
}

// Adds the filters that the selected filters need, each before the filter that needs it.
function withDependencies(
  ids: readonly string[],
  manifest: BuildManifest,
): string[] {
  const ordered = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (ordered.has(id) || visiting.has(id)) return;
    visiting.add(id);
    manifest.entries[id]?.resolvedIncludes.forEach(visit);
    ordered.add(id);
  };
  ids.forEach(visit);
  return [...ordered];
}

async function composeBundle(
  name: string,
  url: URL,
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const include = readNames(url.searchParams, "include");
  const exclude = readNames(url.searchParams, "exclude");
  if (include.length + exclude.length > MAX_NAMES) {
    return textResponse(`Too many names (maximum ${MAX_NAMES}).\n`, 400);
  }

  const manifest = await readManifest(url.href, env.ASSETS);
  if (!manifest) {
    return textResponse("Failed to load filter manifest.\n", 500);
  }
  const bundle = Object.hasOwn(manifest.bundles, name)
    ? manifest.bundles[name]
    : undefined;
  if (!bundle && name !== EMPTY_BUNDLE) {
    const names = [EMPTY_BUNDLE, ...Object.keys(manifest.bundles)].sort();
    return textResponse(`Unknown bundle. Use: ${names.join(", ")}\n`, 404);
  }

  // Without a query, serve the same bytes as the release file.
  if (bundle && include.length + exclude.length === 0) {
    const text = await readAsset(url.href, bundle.path, env.ASSETS);
    return text === null
      ? textResponse(`Failed to load bundle ${name}.\n`, 500)
      : listResponse(request, text);
  }

  const defaults = new Map<string, string>();
  for (const entry of Object.values(manifest.entries)) {
    if (manifest.hosts[entry.host]?.defaultVariant === entry.variant) {
      defaults.set(entry.host, entry.id);
    }
  }
  const { ids, unknown } = selectFilters(
    {
      ids: new Set(Object.keys(manifest.entries)),
      defaults,
      aliases: new Map(Object.entries(manifest.aliases)),
    },
    bundle?.members ?? [],
    include,
    exclude,
  );
  const skipped = [
    ...new Set(
      unknown.map((item) =>
        PRINTABLE_NAME.test(item) ? item : "(invalid name)",
      ),
    ),
  ].join(", ");
  if (ids.length === 0) {
    const reason = skipped ? ` Unknown names: ${skipped}` : "";
    return textResponse(`No filters are selected.${reason}\n`, 400);
  }

  const selected = withDependencies(ids, manifest);
  if (selected.length > MAX_FILTERS) {
    return textResponse(`Too many filters (maximum ${MAX_FILTERS}).\n`, 400);
  }
  const fragments = await Promise.all(
    selected.map((id) =>
      readAsset(
        url.href,
        manifest.entries[id]?.fragmentPath ?? "missing",
        env.ASSETS,
      ),
    ),
  );
  const missing = selected.find((_, index) => fragments[index] === null);
  if (missing !== undefined) {
    return textResponse(`Failed to load filter ${missing}.\n`, 500);
  }

  const header = [
    `! Title: ${name} (custom)`,
    `! Expires: ${manifest.expires}`,
    `! Version: ${manifest.version}`,
    `! Homepage: ${HOMEPAGE_URL}`,
    `! Included: ${selected.join(", ")}`,
    ...(skipped ? [`! Skipped unknown names: ${skipped}`] : []),
  ].join("\n");
  const rules = fragments
    .map((text) => stripFragmentHeaders(text ?? ""))
    .join("");
  return listResponse(request, `${header}\n\n${rules}`);
}

async function handleRequest(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(BUNDLE_ROOT)) {
    try {
      return await env.ASSETS.fetch(request);
    } catch {
      return textResponse("Failed to load static asset.\n", 502);
    }
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse("Method Not Allowed.\n", 405, { Allow: "GET, HEAD" });
  }
  const name = url.pathname.slice(BUNDLE_ROOT.length);
  const response = await composeBundle(name, url, request, env);
  return request.method === "HEAD"
    ? new Response(null, { status: response.status, headers: response.headers })
    : response;
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleRequest(request, env);
  },
};
