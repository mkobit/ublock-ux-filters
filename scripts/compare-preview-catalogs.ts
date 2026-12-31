import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseBuildManifest, readJson } from "../packages/schema/src/index.ts";

async function readCatalog(root: string) {
  const {
    version,
    generatedAt: _generatedAt,
    entries,
    ...metadata
  } = parseBuildManifest(await readJson(Bun.file(join(root, "manifest.json"))));
  const html = await Bun.file(join(root, "index.html")).text();
  // Exclude the build ID and inline list contents from the catalog comparison.
  const page = new HTMLRewriter()
    .on(".rules-details > pre > code", {
      element(code) {
        code.setInnerContent("");
      },
    })
    .transform(html)
    .replaceAll(
      /(<details class="rules-details">\s*<summary>View )\d+ rules?(<\/summary>)/g,
      "$1rules$2",
    )
    .replace(`Version <code>${version}</code>`, "Version <code></code>");

  const assets: string[] = [];
  const files = new Bun.Glob("**/*");
  for await (const path of files.scan({ cwd: root, dot: true })) {
    if (
      path !== "index.html" &&
      path !== "manifest.json" &&
      !path.startsWith("raw/") &&
      !path.startsWith("bundles/")
    ) {
      assets.push(path);
    }
  }
  for (const required of ["app.js", "styles.css", "_headers"]) {
    if (!assets.includes(required)) {
      throw new Error(`Missing catalog asset: ${join(root, required)}`);
    }
  }
  return {
    page,
    manifest: {
      ...metadata,
      entries: new Map(
        Array.from(entries, ([id, entry]) => {
          const { ruleCount: _count, sha256: _digest, ...catalogEntry } = entry;
          return [id, catalogEntry];
        }),
      ),
    },
    assets: assets.sort(),
  };
}

async function catalogsDiffer(
  base: string,
  proposed: string,
): Promise<boolean> {
  const [left, right] = await Promise.all([
    readCatalog(base),
    readCatalog(proposed),
  ]);
  if (!isDeepStrictEqual(left, right)) {
    return true;
  }
  for (const path of left.assets) {
    const [baseFile, proposedFile] = await Promise.all([
      readFile(join(base, path)),
      readFile(join(proposed, path)),
    ]);
    if (!baseFile.equals(proposedFile)) {
      return true;
    }
  }
  return false;
}

const [base, proposed] = Bun.argv.slice(2);
if (Bun.argv.length !== 4 || base === undefined || proposed === undefined) {
  throw new Error("Usage: compare-preview-catalogs.ts <base> <proposed>");
}
console.log(`changed=${await catalogsDiffer(base, proposed)}`);
