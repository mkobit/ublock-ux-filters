import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseBuildManifest, parseJson } from "@ubdf/schema";
import { orderEntries } from "./compiler.ts";

const rootDir = fileURLToPath(new URL("../../../", import.meta.url));
const distDir = join(rootDir, "dist");
const artifactsDir = join(rootDir, ".artifacts");
const releaseRoot = join(artifactsDir, "release");
const homepageUrl = "https://github.com/mkobit/ublock-ux-filters";

function fail(message: string): never {
  throw new Error(message);
}

async function readDistFile(path: string) {
  const absolutePath = resolve(distDir, path);
  const root = resolve(distDir) + sep;
  if (!absolutePath.startsWith(root))
    return fail(`Path escapes dist/: ${path}`);
  let current = distDir;
  for (const segment of path.split("/")) {
    current = join(current, segment);
    const info = await lstat(current).catch(() => undefined);
    if (!info || info.isSymbolicLink())
      return fail(`Missing or unsafe release file: dist/${path}`);
    if (current !== absolutePath && !info.isDirectory()) {
      return fail(`Invalid release path: dist/${path}`);
    }
    if (current === absolutePath && !info.isFile()) {
      return fail(`Missing or unsafe release file: dist/${path}`);
    }
  }
  return readFile(absolutePath);
}

async function stageRelease() {
  const manifestBytes = await readDistFile("manifest.json");
  let parsed: unknown;
  try {
    parsed = parseJson(manifestBytes.toString("utf8"));
  } catch {
    return fail("dist/manifest.json is not valid JSON");
  }
  const manifest = parseBuildManifest(parsed);
  const paths = new Set<string>(["manifest.json"]);
  for (const entry of manifest.entries.values()) paths.add(entry.fragmentPath);
  for (const bundle of manifest.bundles.values()) paths.add(bundle.path);

  const files = new Map<string, Buffer>([["manifest.json", manifestBytes]]);
  for (const path of [...paths].sort()) {
    if (path !== "manifest.json") files.set(path, await readDistFile(path));
  }

  for (const [name, bundle] of manifest.bundles) {
    const bytes = files.get(bundle.path);
    if (bytes === undefined)
      return fail(`Missing release file: dist/${bundle.path}`);
    const content = bytes.toString("utf8");
    const included = orderEntries(bundle.members, manifest.entries).join(", ");
    const expectedHeader = `${[
      `! Title: ${name}`,
      `! Expires: ${manifest.expires}`,
      `! Version: ${manifest.version}`,
      `! Homepage: ${homepageUrl}`,
      `! Included: ${included}`,
    ].join("\n")}\n\n`;
    if (!content.startsWith(expectedHeader)) {
      return fail(
        `dist/${bundle.path} has a header that does not match its manifest`,
      );
    }
  }

  await mkdir(releaseRoot, { recursive: true });
  const releaseDir = await mkdtemp(join(releaseRoot, `${manifest.version}-`));
  try {
    const bundleDir = join(releaseDir, ".bundle-input");
    for (const [path, bytes] of files) {
      const bundlePath = join(bundleDir, path);
      await mkdir(dirname(bundlePath), { recursive: true });
      await writeFile(bundlePath, bytes);
      if (path.startsWith("bundles/")) {
        const bundlePath = join(releaseDir, path);
        await mkdir(dirname(bundlePath), { recursive: true });
        await writeFile(bundlePath, bytes);
      }
    }
    await mkdir(join(releaseDir, "bundles"), { recursive: true });

    execFileSync("tar", [
      "--format=gnu",
      "--mtime=@0",
      "--owner=0",
      "--group=0",
      "--numeric-owner",
      "--mode=0644",
      "-czf",
      join(releaseDir, "dist-bundle.tar.gz"),
      "-C",
      bundleDir,
      ...[...paths].sort(),
    ]);
    await rm(bundleDir, { recursive: true });
    console.log(`Staged release assets in ${relative(rootDir, releaseDir)}/`);
  } catch (error) {
    await rm(releaseDir, { recursive: true, force: true });
    throw error;
  }
}

try {
  await stageRelease();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
