import { afterEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const calverScript = join(rootDir, "scripts/calver.sh");
const planScript = join(rootDir, "scripts/plan-release.sh");
const publishScript = join(rootDir, "scripts/publish-release.sh");

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runBash(
  script: string,
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    args?: string[];
  } = {},
) {
  const proc = Bun.spawnSync(
    ["bash", "-c", script, "bash", ...(options.args ?? [])],
    {
      cwd: options.cwd ?? rootDir,
      env: { ...process.env, TZ: "UTC", ...options.env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString("utf8").trim(),
    stderr: proc.stderr.toString("utf8").trim(),
  };
}

function git(cwd: string, args: string[], env?: Record<string, string>) {
  const proc = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${proc.stderr.toString("utf8")}`,
    );
  }
  return proc.stdout.toString("utf8").trim();
}

async function setupMockGitRepo() {
  const base = await makeTempDir("ubouf-release-test-");
  const bare = join(base, "origin.git");
  const work = join(base, "work");
  const binDir = join(base, "bin");
  const stateDir = join(base, "state");
  await mkdir(bare, { recursive: true });
  await mkdir(work, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });

  git(bare, ["init", "--bare", "-b", "main"]);
  git(work, ["init", "-b", "main"]);
  git(work, ["remote", "add", "origin", bare]);

  await writeFile(
    join(work, ".release-please-manifest.json"),
    JSON.stringify({ ".": "0.0.0" }, null, 2) + "\n",
  );
  git(work, ["add", ".release-please-manifest.json"]);
  git(work, ["commit", "-m", "chore: initial commit"], {
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  });
  git(work, ["push", "-u", "origin", "main"]);

  return { base, bare, work, binDir, stateDir };
}

async function writeExecutable(path: string, content: string) {
  await writeFile(path, content);
  await chmod(path, 0o755);
}

describe("calver.sh helpers", () => {
  test("formats single-digit months and days without leading zeros", () => {
    const jan5 = runBash(
      `source "${calverScript}" && calver_year_date "2026-01-05T14:30:00Z"`,
    );
    expect(jan5.exitCode).toBe(0);
    expect(jan5.stdout).toBe("2026.105");

    const sep9 = runBash(
      `source "${calverScript}" && calver_year_date "2026-09-09T23:59:59Z"`,
    );
    expect(sep9.exitCode).toBe(0);
    expect(sep9.stdout).toBe("2026.909");

    const oct1 = runBash(
      `source "${calverScript}" && calver_year_date "2026-10-01T00:00:00Z"`,
    );
    expect(oct1.exitCode).toBe(0);
    expect(oct1.stdout).toBe("2026.1001");

    const dec13 = runBash(
      `source "${calverScript}" && calver_year_date "2026-12-13T05:42:53Z"`,
    );
    expect(dec13.exitCode).toBe(0);
    expect(dec13.stdout).toBe("2026.1213");
  });

  test("validates YEAR.DATE.SEQUENCE format and calendar dates", () => {
    const valid = ["2026.105.1", "2026.909.2", "2026.1001.10", "2024.229.1"];
    for (const version of valid) {
      const res = runBash(
        `source "${calverScript}" && calver_validate "${version}"`,
      );
      expect(res.exitCode).toBe(0);
    }

    const invalid = [
      "2026.0105.1",
      "2026.105.0",
      "2026.105.01",
      "2026.12.11",
      "2026.100.1",
      "2026.229.1",
      "2026.230.1",
      "2026.1301.1",
      "v2026.105.1",
      "0.0.0",
    ];
    for (const version of invalid) {
      const res = runBash(
        `source "${calverScript}" && calver_validate "${version}"`,
      );
      expect(res.exitCode).not.toBe(0);
    }
  });

  test("increments sequence on same UTC day and resets on date rollover", () => {
    const first = runBash(
      `source "${calverScript}" && calver_next "2026.105" "0.0.0" "2026.12.11"`,
    );
    expect(first.stdout).toBe("2026.105.1");

    const second = runBash(
      `source "${calverScript}" && calver_next "2026.105" "2026.12.11" "2026.105.1"`,
    );
    expect(second.stdout).toBe("2026.105.2");

    const eleventh = runBash(
      `source "${calverScript}" && calver_next "2026.105" "2026.105.1" "2026.105.2" "2026.105.9" "2026.105.10"`,
    );
    expect(eleventh.stdout).toBe("2026.105.11");

    const nextDay = runBash(
      `source "${calverScript}" && calver_next "2026.106" "2026.105.1" "2026.105.2"`,
    );
    expect(nextDay.stdout).toBe("2026.106.1");

    const nextYear = runBash(
      `source "${calverScript}" && calver_next "2027.101" "2026.1231.1" "2026.1231.2"`,
    );
    expect(nextYear.stdout).toBe("2027.101.1");
  });
});

describe("plan-release.sh", () => {
  async function installPlanMocks(
    binDir: string,
    stateDir: string,
    options: {
      releases: Array<{ tag_name: string; draft: boolean }>;
      openPr?: string;
    },
  ) {
    await writeFile(
      join(stateDir, "releases.json"),
      JSON.stringify(options.releases),
    );
    await writeFile(join(stateDir, "open_pr.txt"), options.openPr ?? "");
    await writeExecutable(
      join(binDir, "gh"),
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "api" ]]; then
  cat "${stateDir}/releases.json"
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "list" ]]; then
  cat "${stateDir}/open_pr.txt"
  exit 0
fi
printf 'Unexpected gh call: %s\n' "$*" >&2
exit 1
`,
    );
  }

  test("proposes 2026.105.1 for single-digit month while preserving 2026.12.11 draft", async () => {
    const { work, binDir, stateDir } = await setupMockGitRepo();
    await installPlanMocks(binDir, stateDir, {
      releases: [{ tag_name: "2026.12.11", draft: true }],
    });

    await writeFile(join(work, "filter.txt"), "one\n");
    git(work, ["add", "filter.txt"]);
    git(work, ["commit", "-m", "feat: add filter\n\nRelease-As: 2026.105.1"], {
      GIT_AUTHOR_DATE: "2026-01-05T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-05T12:00:00Z",
    });

    const outputFile = join(work, "github-output.txt");
    const res = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: outputFile,
      },
    });
    expect(res.exitCode).toBe(0);
    expect(await readFile(outputFile, "utf8")).toBe("plan=true\n");

    // Retrying planner on the same commit before tag/release exists reuses 2026.105.1.
    const retryOutputFile = join(work, "github-output-retry.txt");
    const retry = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: retryOutputFile,
      },
    });
    expect(retry.exitCode).toBe(0);
    expect(await readFile(retryOutputFile, "utf8")).toBe("plan=true\n");
  });

  test("increments sequence on same UTC day and resets on date rollover", async () => {
    const { bare, work, binDir, stateDir } = await setupMockGitRepo();
    await installPlanMocks(binDir, stateDir, {
      releases: [
        { tag_name: "2026.12.11", draft: true },
        { tag_name: "2026.105.1", draft: false },
      ],
    });
    git(work, ["tag", "2026.105.1"]);
    git(work, ["push", "origin", "2026.105.1"]);

    // Rejects reusing 2026.105.1 on the same UTC day and suggests 2026.105.2.
    await writeFile(join(work, "filter.txt"), "two\n");
    git(work, ["add", "filter.txt"]);
    git(
      work,
      ["commit", "-m", "feat: second filter\n\nRelease-As: 2026.105.1"],
      {
        GIT_AUTHOR_DATE: "2026-01-05T18:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-05T18:00:00Z",
      },
    );

    const badRes = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
      },
    });
    expect(badRes.exitCode).toBe(1);
    expect(badRes.stderr).toContain("2026.105.2");

    // Accepts 2026.105.2 on the same UTC day.
    git(
      work,
      [
        "commit",
        "--amend",
        "-m",
        "feat: second filter\n\nRelease-As: 2026.105.2",
      ],
      {
        GIT_AUTHOR_DATE: "2026-01-05T18:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-05T18:00:00Z",
      },
    );
    const outputSameDay = join(work, "output-same-day.txt");
    const sameDayRes = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: outputSameDay,
      },
    });
    expect(sameDayRes.exitCode).toBe(0);
    expect(await readFile(outputSameDay, "utf8")).toBe("plan=true\n");

    // Date rollover: next UTC day resets sequence to 1 (2026.106.1).
    await writeFile(join(work, "filter.txt"), "three\n");
    git(work, ["add", "filter.txt"]);
    git(
      work,
      ["commit", "-m", "feat: third filter\n\nRelease-As: 2026.106.1"],
      {
        GIT_AUTHOR_DATE: "2026-01-06T00:05:00Z",
        GIT_COMMITTER_DATE: "2026-01-06T00:05:00Z",
      },
    );
    const outputNextDay = join(work, "output-next-day.txt");
    const nextDayRes = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: outputNextDay,
      },
    });
    expect(nextDayRes.exitCode).toBe(0);
    expect(await readFile(outputNextDay, "utf8")).toBe("plan=true\n");
    expect(bare).toBeTruthy();
  });

  test("keeps planning when an open release PR exists without Release-As", async () => {
    const { work, binDir, stateDir } = await setupMockGitRepo();
    await installPlanMocks(binDir, stateDir, { releases: [], openPr: "" });

    await writeFile(join(work, "filter.txt"), "no-trailer\n");
    git(work, ["add", "filter.txt"]);
    git(work, ["commit", "-m", "fix: small tweak"], {
      GIT_AUTHOR_DATE: "2026-01-05T12:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-05T12:00:00Z",
    });

    const noPrOut = join(work, "no-pr.txt");
    await writeFile(noPrOut, "");
    const noPrRes = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: noPrOut,
      },
    });
    expect(noPrRes.exitCode).toBe(0);
    expect(await readFile(noPrOut, "utf8")).toBe("");

    await writeFile(join(stateDir, "open_pr.txt"), "42");
    const withPrOut = join(work, "with-pr.txt");
    const withPrRes = runBash(`bash "${planScript}"`, {
      cwd: work,
      env: {
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
        GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
        GITHUB_OUTPUT: withPrOut,
      },
    });
    expect(withPrRes.exitCode).toBe(0);
    expect(await readFile(withPrOut, "utf8")).toBe("plan=true\n");
  });
});

describe("publish-release.sh", () => {
  test("publishes recorded CalVer on retry and preserves existing releases", async () => {
    const { bare, work, binDir, stateDir } = await setupMockGitRepo();

    // Prepare staged release artifacts matching what stage-release.ts produces.
    const stagedDir = join(work, ".artifacts/release/2026.105.1-test");
    await mkdir(join(stagedDir, "sets"), { recursive: true });
    await writeFile(
      join(stagedDir, "sets/all-defaults.txt"),
      "! Title: all-defaults\nexample.com##.ad\n",
    );
    await writeFile(join(stagedDir, "dist-bundle.tar.gz"), "bundle-bytes\n");

    await writeFile(
      join(work, ".release-please-manifest.json"),
      JSON.stringify({ ".": "2026.105.1" }, null, 2) + "\n",
    );
    await writeFile(
      join(work, "CHANGELOG.md"),
      "# Changelog\n\n## [2026.105.1](https://github.com/mkobit/ublock-ux-filters/compare/0.0.0...2026.105.1) (2026-01-05)\n\n### Features\n\n* add filter\n",
    );
    git(work, ["add", ".release-please-manifest.json", "CHANGELOG.md"]);
    git(work, ["commit", "-m", "chore(main): release 2026.105.1"], {
      GIT_AUTHOR_DATE: "2026-01-06T09:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-06T09:00:00Z",
    });
    git(work, ["push", "origin", "main"]);
    const commitSha = git(work, ["rev-parse", "HEAD"]);

    // Seed state with existing unpublished 2026.12.11 draft and open PR label.
    await writeFile(
      join(stateDir, "releases.json"),
      JSON.stringify([
        {
          id: 1,
          tag_name: "2026.12.11",
          draft: true,
          target_commitish: "0000000000000000000000000000000000000000",
          assets: [],
        },
      ]),
    );
    await writeFile(
      join(stateDir, "pr.json"),
      JSON.stringify({ labels: [{ name: "autorelease: pending" }] }),
    );
    await writeFile(join(stateDir, "fail_once"), "1");

    await writeExecutable(
      join(binDir, "gh"),
      `#!/usr/bin/env bash
set -euo pipefail
state="${stateDir}"
if [[ "$1" == "api" ]]; then
  shift
  method="GET"
  if [[ "\${1:-}" == "--method" ]]; then
    method="$2"
    shift 2
  elif [[ "\${1:-}" == "--paginate" ]]; then
    shift
  fi
  endpoint="$1"
  shift
  if [[ "$method" == "GET" && "$endpoint" == "repos/mkobit/ublock-ux-filters/releases" ]]; then
    cat "$state/releases.json"
    exit 0
  fi
  if [[ "$method" == "POST" && "$endpoint" == "repos/mkobit/ublock-ux-filters/releases" ]]; then
    created=$(jq -n --arg tag "2026.105.1" --arg sha "${commitSha}" '{id: 2, tag_name: $tag, draft: true, target_commitish: $sha, assets: []}')
    jq --argjson rel "$created" '. + [$rel]' "$state/releases.json" > "$state/releases.tmp"
    mv "$state/releases.tmp" "$state/releases.json"
    printf '%s\n' "$created"
    exit 0
  fi
  if [[ "$method" == "GET" && "$endpoint" == "repos/mkobit/ublock-ux-filters/releases/2" ]]; then
    jq '.[] | select(.id == 2)' "$state/releases.json"
    exit 0
  fi
  if [[ "$method" == "PATCH" && "$endpoint" == "repos/mkobit/ublock-ux-filters/releases/2" ]]; then
    if [[ -f "$state/fail_once" ]]; then
      rm -f "$state/fail_once"
      printf 'Simulated transient publish failure\n' >&2
      exit 1
    fi
    git -C "${bare}" tag -f "2026.105.1" "${commitSha}" >/dev/null
    jq 'map(if .id == 2 then .draft = false else . end)' "$state/releases.json" > "$state/releases.tmp"
    mv "$state/releases.tmp" "$state/releases.json"
    printf 'https://github.com/mkobit/ublock-ux-filters/releases/tag/2026.105.1\n'
    exit 0
  fi
  if [[ "$method" == "GET" && "$endpoint" == "repos/mkobit/ublock-ux-filters/releases/latest" ]]; then
    printf '2026.105.1\n'
    exit 0
  fi
fi
if [[ "$1" == "release" && "$2" == "upload" ]]; then
  tag="$3"
  file="$4"
  name="\${file##*/}"
  digest="sha256:$(sha256sum "$file" | awk '{print $1}')"
  jq --arg tag "$tag" --arg name "$name" --arg digest "$digest" \
    'map(if .tag_name == $tag then .assets = ((.assets | map(select(.name != $name))) + [{name: $name, state: "uploaded", digest: $digest}]) else . end)' \
    "$state/releases.json" > "$state/releases.tmp"
  mv "$state/releases.tmp" "$state/releases.json"
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "view" ]]; then
  printf 'true\n'
  exit 0
fi
if [[ "$1" == "pr" && "$2" == "edit" ]]; then
  jq '.labels = []' "$state/pr.json" > "$state/pr.tmp"
  mv "$state/pr.tmp" "$state/pr.json"
  exit 0
fi
printf 'Unexpected gh call: %s\n' "$*" >&2
exit 1
`,
    );

    await writeExecutable(
      join(binDir, "curl"),
      `#!/usr/bin/env bash
set -euo pipefail
cat "${stagedDir}/sets/all-defaults.txt"
`,
    );

    const env = {
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
      GITHUB_REPOSITORY: "mkobit/ublock-ux-filters",
      GITHUB_SERVER_URL: "https://github.com",
      PR_NUMBER: "99",
    };

    // First attempt fails during PATCH after creating draft and uploading assets.
    const firstTry = runBash(`bash "${publishScript}"`, { cwd: work, env });
    expect(firstTry.exitCode).toBe(1);

    // Retry reuses recorded 2026.105.1 draft, finishes publish, and preserves 2026.12.11 draft.
    const secondTry = runBash(`bash "${publishScript}"`, { cwd: work, env });
    expect(secondTry.exitCode).toBe(0);

    const releases = JSON.parse(
      await readFile(join(stateDir, "releases.json"), "utf8"),
    ) as Array<{
      id: number;
      tag_name: string;
      draft: boolean;
      assets: Array<{ name: string }>;
    }>;
    expect(releases).toHaveLength(2);
    expect(releases.find((r) => r.tag_name === "2026.12.11")?.draft).toBe(true);
    const published = releases.find((r) => r.tag_name === "2026.105.1");
    expect(published?.draft).toBe(false);
    expect(published?.assets.map((a) => a.name).sort()).toEqual([
      "all-defaults.txt",
      "dist-bundle.tar.gz",
    ]);
  });

  test("rejects non-increasing CalVer when previous manifest is newer", async () => {
    const { work } = await setupMockGitRepo();
    await writeFile(
      join(work, ".release-please-manifest.json"),
      JSON.stringify({ ".": "2026.105.2" }, null, 2) + "\n",
    );
    git(work, ["add", ".release-please-manifest.json"]);
    git(work, ["commit", "-m", "chore(main): release 2026.105.2"]);

    await writeFile(
      join(work, ".release-please-manifest.json"),
      JSON.stringify({ ".": "2026.105.1" }, null, 2) + "\n",
    );
    git(work, ["add", ".release-please-manifest.json"]);
    git(work, ["commit", "-m", "chore(main): release 2026.105.1"]);

    const res = runBash(`bash "${publishScript}"`, { cwd: work });
    expect(res.exitCode).toBe(1);
    expect(res.stderr).toContain("newer than 2026.105.2");
  });
});
