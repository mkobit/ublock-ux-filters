import { fileURLToPath } from "node:url";
import type { Host } from "@ubdf/schema";
import {
  parseGitSha,
  parseHost,
  parseHttpsUrl,
  readJson,
  readRecord,
} from "@ubdf/schema";
import type { FilterParserAdapter } from "./compiler.ts";
import { compileWorkspace, lintWorkspace } from "./compiler.ts";

const rootDir = fileURLToPath(new URL("../../../", import.meta.url));
const homepageUrl = "https://github.com/mkobit/ublock-ux-filters";
const usage =
  "Usage: lint [--host <host>] | build [--incremental] [--host <host>] [--out <directory>]";

const maxEpochSeconds = 8_640_000_000_000;
const homepage = parseHttpsUrl(homepageUrl);
if (homepage === null) throw new Error("Invalid project homepage URL");
const homepageText = homepage.text;

type CliCommand =
  | { kind: "lint"; host?: Host }
  | { kind: "build"; host?: Host; outDir?: string; incremental: boolean };

function parseCommand(args: string[]): CliCommand {
  const command = args[0];
  if (command !== "build" && command !== "lint") throw new Error(usage);
  const options = new Map<string, string>();
  let incremental = false;
  for (let index = 1; index < args.length; ) {
    const option = args[index];
    if (option === undefined) throw new Error(usage);
    if (command === "build" && option === "--incremental") {
      if (incremental) throw new Error(usage);
      incremental = true;
      index += 1;
      continue;
    }
    const value = args[index + 1];
    if (
      (option !== "--host" && (command !== "build" || option !== "--out")) ||
      options.has(option) ||
      !value ||
      value.startsWith("--")
    )
      throw new Error(usage);
    options.set(option, value);
    index += 2;
  }
  const rawHost = options.get("--host");
  const parsedHost = rawHost === undefined ? undefined : parseHost(rawHost);
  if (rawHost !== undefined && parsedHost === null)
    throw new Error(`Invalid host: ${rawHost}`);
  const host = parsedHost ?? undefined;
  if (command === "lint") {
    if (options.has("--out") || incremental) throw new Error(usage);
    return host === undefined ? { kind: "lint" } : { kind: "lint", host };
  }
  const outDir = options.get("--out");
  return {
    kind: "build",
    ...(host === undefined ? {} : { host }),
    ...(outDir === undefined ? {} : { outDir }),
    incremental,
  };
}

function parseSourceDateEpoch(value: string): string {
  if (!/^\d+$/.test(value)) {
    throw new Error("SOURCE_DATE_EPOCH must be a nonnegative integer");
  }
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds > maxEpochSeconds) {
    throw new Error(
      `SOURCE_DATE_EPOCH must be between 0 and ${maxEpochSeconds}`,
    );
  }
  return new Date(seconds * 1000).toISOString();
}

async function readAglintCacheKey(): Promise<string> {
  const pkgPath = new URL(
    "../node_modules/@adguard/aglint/package.json",
    import.meta.url,
  );
  const pkg = readRecord(await readJson(Bun.file(pkgPath)), "aglint package");
  if (typeof pkg.version !== "string" || pkg.version.trim() === "") {
    throw new Error(
      `Could not determine installed @adguard/aglint version from ${fileURLToPath(pkgPath)}`,
    );
  }
  return `aglint-${pkg.version}`;
}

export async function runCli(args: string[], adapter: FilterParserAdapter) {
  const command = parseCommand(args);
  if (command.kind === "lint") {
    await lintWorkspace(rootDir, adapter, command.host);
    return;
  }
  const rawGitSha =
    Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd: rootDir })
      .stdout.toString()
      .trim() || "dev";
  const gitSha = rawGitSha === "dev" ? "dev" : parseGitSha(rawGitSha);
  if (gitSha === null) throw new Error(`Invalid git SHA: ${rawGitSha}`);
  const gitDate = Bun.spawnSync(["git", "log", "-1", "--format=%cI"], {
    cwd: rootDir,
  })
    .stdout.toString()
    .trim();
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const generatedAt =
    epoch !== undefined
      ? parseSourceDateEpoch(epoch)
      : gitDate
        ? new Date(gitDate).toISOString()
        : undefined;
  const outDir =
    command.outDir ??
    (command.host === undefined ? "dist" : `filters/${command.host}/dist`);
  await compileWorkspace(
    {
      rootDir,
      outDir,
      gitSha,
      homepageUrl: homepageText,
      ...(command.incremental
        ? { incremental: true, cacheKey: await readAglintCacheKey() }
        : {}),
      ...(generatedAt === undefined ? {} : { generatedAt }),
    },
    adapter,
    command.host,
  );
}
