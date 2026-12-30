import type { BuildManifest, ManifestEntry } from "../../schema/src/index.ts";
import { stripFragmentHeaders } from "../../schema/src/index.ts";

export interface AssetsBinding {
  fetch(input: Request | string): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: AssetsBinding;
}

const TEXT_PLAIN_CONTENT_TYPE = "text/plain; charset=utf-8";
const CUSTOM_LIST_CACHE_CONTROL = "public, max-age=300";

export const MAX_REQUESTED_IDS = 100;
export const MAX_FETCHED_FRAGMENTS = 50;

function textResponse(
  body: string | null,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "Content-Type": TEXT_PLAIN_CONTENT_TYPE,
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Strict-Transport-Security": "max-age=31536000",
    ...(status >= 400 ? { "Cache-Control": "no-store" } : {}),
    ...extraHeaders,
  });
  return new Response(body, { status, headers });
}

function parseIncludeTokens(rawInclude: string | null): string[] {
  if (rawInclude === null) {
    return [];
  }
  const tokens: string[] = [];
  for (const part of rawInclude.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length > 0) {
      tokens.push(trimmed);
    }
  }
  return tokens;
}

// A bare host selects the default variant of that host, as in `sets/*.toml`.
function defaultEntryId(
  host: string,
  manifest: BuildManifest,
): string | undefined {
  const hosts: BuildManifest["hosts"] | undefined = manifest.hosts;
  if (!hosts || !Object.hasOwn(hosts, host)) {
    return undefined;
  }
  const defaultVariant = hosts[host]?.defaultVariant;
  return Object.values(manifest.entries).find(
    (entry) => entry.host === host && entry.variant === defaultVariant,
  )?.id;
}

function resolveIncludeIds(
  tokens: readonly string[],
  manifest: BuildManifest,
): string[] {
  const aliases: BuildManifest["aliases"] | undefined = manifest.aliases;
  const hasAliases = typeof aliases === "object" && aliases !== null;
  const resolved = new Set<string>();
  for (const token of tokens) {
    if (
      hasAliases &&
      Object.hasOwn(aliases, token) &&
      typeof aliases[token] === "string"
    ) {
      resolved.add(aliases[token]);
    } else {
      resolved.add(defaultEntryId(token, manifest) ?? token);
    }
  }
  return [...resolved].sort((left, right) => left.localeCompare(right));
}

function isValidManifest(value: unknown): value is BuildManifest {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const entries = Reflect.get(value, "entries");
  return (
    typeof entries === "object" && entries !== null && !Array.isArray(entries)
  );
}

async function fetchManifest(
  requestUrl: string,
  assets: AssetsBinding,
): Promise<BuildManifest | null> {
  const manifestUrl = new URL("/manifest.json", requestUrl);
  try {
    const response = await assets.fetch(new Request(manifestUrl.toString()));
    if (!response.ok) {
      return null;
    }
    const parsed: unknown = await response.json();
    return isValidManifest(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchFragmentText(
  requestUrl: string,
  entry: ManifestEntry,
  assets: AssetsBinding,
): Promise<string | null> {
  const normalizedPath = `/${entry.fragmentPath.replace(/^\/+/, "")}`;
  const fragmentUrl = new URL(normalizedPath, requestUrl);
  try {
    const response = await assets.fetch(new Request(fragmentUrl.toString()));
    if (!response.ok) {
      return null;
    }
    return await response.text();
  } catch {
    return null;
  }
}

export async function handleCustomListRequest(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/custom.txt") {
    try {
      return await env.ASSETS.fetch(request);
    } catch {
      return textResponse("Failed to load static asset.\n", 502);
    }
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse("Method Not Allowed.\n", 405, {
      Allow: "GET, HEAD",
    });
  }

  const rawTokens = parseIncludeTokens(url.searchParams.get("include"));
  if (rawTokens.length === 0) {
    return textResponse("Missing or empty 'include' query parameter.\n", 400);
  }
  if (rawTokens.length > MAX_REQUESTED_IDS) {
    return textResponse(
      `Too many requested filter IDs (maximum ${MAX_REQUESTED_IDS}).\n`,
      400,
    );
  }

  const manifest = await fetchManifest(request.url, env.ASSETS);
  if (!manifest) {
    return textResponse("Failed to load filter manifest.\n", 500);
  }

  const resolvedIds = resolveIncludeIds(rawTokens, manifest);

  const unknownIds: string[] = [];
  const selectedEntries: ManifestEntry[] = [];
  for (const id of resolvedIds) {
    if (!Object.hasOwn(manifest.entries, id)) {
      unknownIds.push(id);
      continue;
    }
    const entry = manifest.entries[id];
    if (!entry) {
      unknownIds.push(id);
      continue;
    }
    selectedEntries.push(entry);
  }

  if (unknownIds.length > 0) {
    return textResponse(`Unknown filter IDs: ${unknownIds.join(", ")}\n`, 400);
  }
  if (selectedEntries.length > MAX_FETCHED_FRAGMENTS) {
    return textResponse(
      `Too many resolved filter fragments (maximum ${MAX_FETCHED_FRAGMENTS}).\n`,
      400,
    );
  }

  const fragmentTexts = await Promise.all(
    selectedEntries.map((entry) =>
      fetchFragmentText(request.url, entry, env.ASSETS),
    ),
  );
  const missingEntry = selectedEntries.find(
    (_, index) => fragmentTexts[index] === null,
  );
  if (missingEntry) {
    return textResponse(
      `Failed to load filter fragment for ${missingEntry.id}.\n`,
      500,
    );
  }

  const expires =
    typeof manifest.expires === "string" && manifest.expires.trim().length > 0
      ? manifest.expires.trim()
      : "1 day";

  const header = [
    "! Title: ublock-ux-filters (custom)",
    `! Expires: ${expires}`,
    `! Includes: ${resolvedIds.join(", ")}`,
  ].join("\n");

  const sections = selectedEntries.map((entry, index) => {
    const cleaned = stripFragmentHeaders(fragmentTexts[index] ?? "").trim();
    return cleaned.length > 0
      ? `! --- ${entry.id} ---\n${cleaned}`
      : `! --- ${entry.id} ---`;
  });

  const body = `${header}\n\n${sections.join("\n\n")}\n`;
  return textResponse(request.method === "HEAD" ? null : body, 200, {
    "Cache-Control": CUSTOM_LIST_CACHE_CONTROL,
  });
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleCustomListRequest(request, env);
  },
};
