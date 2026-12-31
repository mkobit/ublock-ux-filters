import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { composeFragments, orderEntries } from "@ubdf/builder/compiler";
import type {
  BuildManifest,
  FilterId,
  Host,
  HostMeta,
  VariantName,
} from "@ubdf/schema";
import {
  filterId,
  filterIdParts,
  parseBuildManifest,
  parseFilterId,
  parseJson,
} from "@ubdf/schema";
import { createLocalWebHandler } from "../../web/src/index.ts";

export interface ListAddress {
  readonly input: string;
  readonly endpoint: URL;
}

export function parseListAddress(text: string): ListAddress | null {
  if (text.length === 0) return null;
  const list = text.slice(text.lastIndexOf("/bundles/") + 1);
  const endpoint = new URL(
    list.startsWith("bundles/") ? list : `bundles/${list}`,
    "http://localhost/",
  );
  return { input: text, endpoint };
}

export function compiledFilterPath(
  distDir: string,
  host: Host,
  variant: VariantName,
): string {
  return join(distDir, "raw", host, `${variant}.txt`);
}

function readCompiledManifest(distDir: string): BuildManifest | undefined {
  const manifestPath = join(distDir, "manifest.json");
  if (!existsSync(manifestPath)) {
    return undefined;
  }
  const raw = parseJson(readFileSync(manifestPath, "utf8"));
  return parseBuildManifest(raw);
}

type ComposeResult =
  | { ok: true; content: string }
  | { ok: false; missingPath: string };

function tryComposeFromDist(
  distDir: string,
  host: Host,
  variant: VariantName,
): ComposeResult {
  const manifest = readCompiledManifest(distDir);
  if (manifest !== undefined) {
    const { entries } = manifest;
    const id = filterId(host, variant);
    if (!entries.has(id)) {
      return {
        ok: false,
        missingPath: compiledFilterPath(distDir, host, variant),
      };
    }
    const orderedIds = orderEntries([id], entries);
    const fragments = new Map<FilterId, string>();
    for (const resolvedId of orderedIds) {
      const entry = entries.get(resolvedId);
      if (!entry) {
        return {
          ok: false,
          missingPath: compiledFilterPath(distDir, host, variant),
        };
      }
      const fragmentPath = join(distDir, entry.fragmentPath);
      if (!existsSync(fragmentPath)) {
        return { ok: false, missingPath: fragmentPath };
      }
      fragments.set(resolvedId, readFileSync(fragmentPath, "utf8"));
    }
    return {
      ok: true,
      content: composeFragments(orderedIds, (resolvedId) => {
        const content = fragments.get(resolvedId);
        if (content === undefined) {
          throw new Error(`Missing composed fragment for '${resolvedId}'`);
        }
        return content;
      }),
    };
  }

  const rawPath = compiledFilterPath(distDir, host, variant);
  if (!existsSync(rawPath)) {
    return { ok: false, missingPath: rawPath };
  }
  return { ok: true, content: readFileSync(rawPath, "utf8") };
}

/**
 * Loads composed filter rules for `host/variant` in subscription composition order.
 */
export function loadComposedVariantRules(
  distDir: string,
  host: Host,
  variant: VariantName,
): string {
  const result = tryComposeFromDist(distDir, host, variant);
  if (!result.ok) {
    throw new Error(
      `Compiled filter not found at ${result.missingPath} after build`,
    );
  }
  return result.content;
}

/**
 * Loads the rules of a list address from the local build. It runs the code of the
 * list endpoint, so the rules are the same as the endpoint gives for this build.
 */
export async function loadListRules(
  distDir: string,
  address: ListAddress,
): Promise<{ rules: string; ids: FilterId[] }> {
  const response = await createLocalWebHandler(distDir)(
    new Request(address.endpoint),
  );
  const rules = await response.text();
  if (!response.ok) {
    throw new Error(`Cannot load the list '${address.input}': ${rules.trim()}`);
  }
  const included = rules.match(/^! Included: (.+)$/m)?.[1] ?? "";
  return {
    rules,
    ids: included.split(", ").flatMap((name) => parseFilterId(name) ?? []),
  };
}

/**
 * Attempts to load composed filter rules, returning `undefined` when absent.
 */
export function tryLoadComposedVariantRules(
  distDir: string,
  host: Host,
  variant: VariantName,
): string | undefined {
  const result = tryComposeFromDist(distDir, host, variant);
  return result.ok ? result.content : undefined;
}

/**
 * Loads filter text for a capture pass, resolving includes when a build manifest is present.
 */
export function loadFilterTextForCapture(
  filterPath: string,
  host: Host,
  variant: VariantName,
): string {
  const distDir = resolve(filterPath, "../../..");
  if (existsSync(join(distDir, "manifest.json"))) {
    return loadComposedVariantRules(distDir, host, variant);
  }
  return readFileSync(filterPath, "utf8");
}

/**
 * Returns all transitive filter IDs (dependencies and self) for `host/variant`.
 */
export function getTransitiveVariantIds(
  distDir: string,
  host: Host,
  variant: VariantName,
  loadHostMeta: (hostName: Host) => HostMeta | undefined,
): FilterId[] {
  const id = filterId(host, variant);
  const manifest = readCompiledManifest(distDir);
  if (manifest !== undefined) {
    const { entries } = manifest;
    if (entries.has(id)) {
      return orderEntries([id], entries);
    }
  }

  const visited = new Set<FilterId>();
  const visit = (currentId: FilterId): void => {
    if (visited.has(currentId)) {
      return;
    }
    visited.add(currentId);
    const { host: currentHost, variant: currentVariant } =
      filterIdParts(currentId);
    const meta = loadHostMeta(currentHost);
    const includes = meta?.variants.get(currentVariant)?.includes ?? [];
    for (const includeId of includes) {
      visit(includeId);
    }
  };
  visit(id);
  return Array.from(visited);
}
