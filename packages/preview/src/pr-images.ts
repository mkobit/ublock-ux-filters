import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type GitSha,
  parseGitSha,
  parseHost,
  parseJson,
  parsePreviewLabel,
  parseVariantName,
} from "@ubdf/schema";

// Copies the screenshots of a pull request into its preview site and writes the comment.
// This runs next to the Cloudflare token, and pull request code made the input.
// Trust nothing in it: build each path here, and copy only real PNG files.

export const MAX_TARGETS = 20;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REPORT_BYTES = 1024 * 1024;

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const HOST_PATTERN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ERROR_KIND_PATTERN = /^[A-Z_]{1,40}$/;

type Panel = "raw" | "base" | "pr";

export class PrSiteUrl {
  private constructor(
    readonly text: string,
    readonly url: URL,
  ) {}

  static parse(text: string): PrSiteUrl | null {
    const url = URL.parse(text);
    return url ? new PrSiteUrl(text, url) : null;
  }
}

export interface PrImagesOptions {
  captureDir: string;
  siteDir: string;
  siteUrl: PrSiteUrl;
  sha: GitSha;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readUntrustedFile(
  root: string,
  path: string,
  maxBytes: number,
): Buffer | null {
  const file = join(root, path);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > maxBytes) {
    return null;
  }
  // A linked directory in the path also changes the real path.
  if (realpathSync(file) !== join(realpathSync(root), path)) {
    return null;
  }
  return readFileSync(file);
}

function readResults(captureDir: string): unknown[] | null {
  const bytes = readUntrustedFile(captureDir, "report.json", MAX_REPORT_BYTES);
  if (!bytes) {
    return null;
  }
  try {
    const report = parseJson(bytes.toString("utf8"));
    return isRecord(report) && Array.isArray(report["results"])
      ? report["results"]
      : null;
  } catch {
    return null;
  }
}

function matches(value: unknown, pattern: RegExp): value is string {
  return (
    typeof value === "string" && value.length <= 100 && pattern.test(value)
  );
}

export function buildPrComment(options: PrImagesOptions): string {
  const { captureDir, siteDir, siteUrl, sha } = options;
  // GitHub caches images by address, so each commit gets its own directory.
  const imageRoot = `visual/${sha.slice(0, 12)}`;
  rmSync(join(siteDir, "visual"), { recursive: true, force: true });

  const lines = [
    `Preview of ${sha}: ${siteUrl.text}`,
    "",
    "### Screenshots",
    "",
  ];
  const results = readResults(captureDir);
  if (results === null) {
    lines.push("The build has no readable screenshot report.");
    return `${lines.join("\n")}\n`;
  }
  if (results.length === 0) {
    lines.push("No filter with a preview page changed.");
    return `${lines.join("\n")}\n`;
  }

  const copyPanel = (directory: string, panel: Panel): string | null => {
    const path = `${directory}/${panel}.png`;
    const bytes = readUntrustedFile(captureDir, path, MAX_IMAGE_BYTES);
    if (!bytes?.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return null;
    }
    const target = join(siteDir, imageRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    return `${siteUrl.text}/${imageRoot}/${path}`;
  };

  const notCaptured: string[] = [];
  let rejected = 0;
  for (const result of results.slice(0, MAX_TARGETS)) {
    if (
      !isRecord(result) ||
      !matches(result["host"], HOST_PATTERN) ||
      !matches(result["variant"], SLUG_PATTERN) ||
      !matches(result["label"], SLUG_PATTERN)
    ) {
      rejected += 1;
      continue;
    }
    const host = parseHost(result.host);
    const variant = parseVariantName(result.variant);
    const label = parsePreviewLabel(result.label);
    if (!host || !variant || !label) {
      rejected += 1;
      continue;
    }
    const { status } = result;
    const name = `\`${host}\` ${label} (\`${variant}\`)`;
    if (status !== "captured") {
      const error = result["error"];
      const kind = isRecord(error) ? error["kind"] : undefined;
      const reason =
        status === "skipped_by_config"
          ? "CI capture is off for this site"
          : status === "removed"
            ? "removed in this pull request"
            : matches(kind, ERROR_KIND_PATTERN)
              ? `error \`${kind}\``
              : "error";
      notCaptured.push(`- ${name}: ${reason}`);
      continue;
    }

    const directory = `${host}/${variant}/${label}`;
    const raw = copyPanel(directory, "raw");
    const base = copyPanel(directory, "base");
    const pr = copyPanel(directory, "pr");
    const before = base ?? raw;
    if (!before || !pr) {
      rejected += 1;
      continue;
    }
    const image = (alt: string, url: string) => `[![${alt}](${url})](${url})`;
    lines.push(
      `**${name}**`,
      "",
      `| ${base ? "Before" : "No filter"} | After |`,
      "| --- | --- |",
      `| ${image("Before", before)} | ${image("After", pr)} |`,
      "",
    );
    if (base && raw) {
      lines.push(`[Page with no filter](${raw})`, "");
    }
  }

  if (notCaptured.length > 0) {
    lines.push("**Not captured**", "", ...notCaptured, "");
  }
  if (rejected > 0) {
    lines.push(`${rejected} result(s) were not valid and are not shown.`, "");
  }
  if (results.length > MAX_TARGETS) {
    lines.push(`Only the first ${MAX_TARGETS} pages are shown.`, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

if (import.meta.main) {
  const [captureDir, siteDir, siteUrl, sha, commentPath] =
    process.argv.slice(2);
  if (!captureDir || !siteDir || !siteUrl || !sha || !commentPath) {
    console.error(
      "Usage: pr-images.ts <capture dir> <site dir> <site url> <sha> <comment file>",
    );
    process.exit(1);
  }
  const parsedUrl = PrSiteUrl.parse(siteUrl);
  const parsedSha = parseGitSha(sha);
  if (!parsedUrl || !parsedSha) throw new Error("Invalid site URL or Git SHA");
  writeFileSync(
    commentPath,
    buildPrComment({ captureDir, siteDir, siteUrl: parsedUrl, sha: parsedSha }),
  );
}
