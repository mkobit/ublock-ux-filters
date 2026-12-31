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
import {
  parseJson,
  readList,
  readRecord,
  readText,
} from "../packages/schema/src/index.ts";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const calverScript = join(rootDir, "scripts/calver.sh");
const publishScript = join(rootDir, "scripts/publish-release.sh");

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir === undefined) throw new Error("Expected a temporary directory");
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

const REPOSITORY = "mkobit/ublock-ux-filters";

interface FakeRelease {
  id: number;
  tag_name: string;
  draft: boolean;
  target_commitish: string;
  published_at: string | null;
  body: string;
  assets: Array<{ name: string; state: string; digest: string }>;
}

// Acts as GitHub: keeps releases in a JSON file and the uploaded files on disk.
const FAKE_GH = `#!/usr/bin/env bash
set -euo pipefail
db="$STATE/releases.json"
save() { jq "$@" "$db" > "$db.tmp" && mv "$db.tmp" "$db"; }
case "$1 $2" in
  "api --paginate") cat "$db" ;;
  "api --method")
    method=$3 endpoint=$4
    shift 4
    if [[ "$method" == POST ]]; then
      while [[ $# -gt 0 ]]; do
        case "$2" in
          tag_name=*) tag=\${2#*=} ;;
          target_commitish=*) sha=\${2#*=} ;;
          body=@*) body=$(cat "\${2#body=@}") ;;
        esac
        shift 2
      done
      save --arg tag "$tag" --arg sha "$sha" --arg body "$body" \
        '. + [{id: (length + 1), tag_name: $tag, draft: true, target_commitish: $sha, published_at: null, body: $body, assets: []}]'
      jq -c '.[-1]' "$db"
    else
      if [[ -f "$STATE/fail_publish" ]]; then
        rm "$STATE/fail_publish"
        echo "publish failed" >&2
        exit 1
      fi
      id=\${endpoint##*/}
      save --argjson id "$id" 'map(if .id == $id then .draft = false | .published_at = "2026-01-05T00:00:0\\($id)Z" else . end)'
      read -r tag sha < <(jq -r --argjson id "$id" '.[] | select(.id == $id) | "\\(.tag_name) \\(.target_commitish)"' "$db")
      git -C "$BARE" tag "$tag" "$sha"
    fi ;;
  "api repos/"*) jq -c --argjson id "\${2##*/}" '.[] | select(.id == $id)' "$db" ;;
  "release upload")
    mkdir -p "$STATE/files/$3"
    cp "$4" "$STATE/files/$3/"
    save --arg tag "$3" --arg name "\${4##*/}" --arg digest "sha256:$(sha256sum "$4" | cut -d' ' -f1)" \
      'map(if .tag_name == $tag then .assets = [.assets[] | select(.name != $name)] + [{name: $name, state: "uploaded", digest: $digest}] else . end)' ;;
  "release download")
    dir="\${@: -1}"
    mkdir -p "$dir"
    cp "$STATE/files/$3/dist-bundle.tar.gz" "$dir/" ;;
  *) echo "Unexpected gh call: $*" >&2; exit 1 ;;
esac
`;

async function setupRelease() {
  const base = await makeTempDir("ubouf-release-test-");
  const bare = join(base, "origin.git");
  const work = join(base, "work");
  const state = join(base, "state");
  const bin = join(base, "bin");
  for (const dir of [bare, work, state, bin]) await mkdir(dir);
  git(bare, ["init", "--bare", "-b", "main"]);
  git(work, ["init", "-b", "main"]);
  git(work, ["remote", "add", "origin", bare]);
  await writeFile(join(bin, "gh"), FAKE_GH);
  await chmod(join(bin, "gh"), 0o755);
  // A manual draft with an older version format.
  await writeFile(
    join(state, "releases.json"),
    JSON.stringify([
      {
        id: 1,
        tag_name: "2026.12.11",
        draft: true,
        target_commitish: "0".repeat(40),
        published_at: null,
        body: "",
        assets: [],
      },
    ]),
  );

  return {
    state,
    // Commits to main and stages lists, as a merge and its build job do.
    async merge(subject: string, rules: string, date: string) {
      await mkdir(join(work, "filters"), { recursive: true });
      await writeFile(join(work, "filters/example.ubo"), rules);
      git(work, ["add", "filters"]);
      git(work, ["commit", "--allow-empty", "-m", subject], {
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      });
      git(work, ["push", "origin", "main"]);
      const sha = git(work, ["rev-parse", "HEAD"]);
      const staged = join(base, `staged-${sha}`);
      const input = join(base, `input-${sha}`);
      const list = `! Title: all-defaults\n! Version: ${sha.slice(0, 7)}\n${rules}`;
      for (const dir of [staged, input]) {
        await mkdir(join(dir, "bundles"), { recursive: true });
        await writeFile(join(dir, "bundles/all-defaults.txt"), list);
      }
      await writeFile(join(input, "manifest.json"), `{"version":"${sha}"}`);
      const bundle = join(staged, "dist-bundle.tar.gz");
      Bun.spawnSync([
        "tar",
        "-czf",
        bundle,
        "-C",
        input,
        "manifest.json",
        "bundles",
      ]);
      return { sha, staged };
    },
    checkout: (sha: string) => git(work, ["checkout", "-q", sha]),
    publish: (staged: string) => {
      git(work, ["fetch", "-q", "--tags", "origin"]);
      return runBash(`bash "${publishScript}" "$1"`, {
        cwd: work,
        args: [staged],
        env: {
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          GITHUB_REPOSITORY: REPOSITORY,
          STATE: state,
          BARE: bare,
        },
      });
    },
    async releases(): Promise<FakeRelease[]> {
      const all = readList(
        parseJson(await readFile(join(state, "releases.json"), "utf8")),
        "releases",
        (value, field): FakeRelease => {
          const raw = readRecord(value, field);
          if (typeof raw.id !== "number" || typeof raw.draft !== "boolean") {
            throw new TypeError(`${field} must be a release`);
          }
          const publishedAt = raw.published_at;
          if (publishedAt !== null && typeof publishedAt !== "string") {
            throw new TypeError(`${field}.published_at must be text or null`);
          }
          return {
            id: raw.id,
            draft: raw.draft,
            tag_name: readText(raw.tag_name, `${field}.tag_name`),
            target_commitish: readText(
              raw.target_commitish,
              `${field}.target_commitish`,
            ),
            published_at: publishedAt,
            body: typeof raw.body === "string" ? raw.body : "",
            assets: readList(
              raw.assets,
              `${field}.assets`,
              (asset, assetField) => {
                const fields = readRecord(asset, assetField);
                return {
                  name: readText(fields.name, `${assetField}.name`),
                  state: readText(fields.state, `${assetField}.state`),
                  digest: readText(fields.digest, `${assetField}.digest`),
                };
              },
            ),
          };
        },
      );
      return all.filter((release) => release.tag_name !== "2026.12.11");
    },
  };
}

describe("publish-release.sh", () => {
  test("publishes several releases a day and skips merges that keep the lists", async () => {
    const repo = await setupRelease();
    const first = await repo.merge(
      "feat: one",
      "a##.x\n",
      "2026-01-05T10:00:00Z",
    );
    expect(repo.publish(first.staged)).toMatchObject({ exitCode: 0 });

    const docs = await repo.merge(
      "docs: two",
      "a##.x\n",
      "2026-01-05T11:00:00Z",
    );
    const skipped = repo.publish(docs.staged);
    expect(skipped.exitCode).toBe(0);
    expect(skipped.stdout).toContain("the lists are the same");

    const third = await repo.merge(
      "fix: three",
      "a##.y\n",
      "2026-01-05T12:00:00Z",
    );
    expect(repo.publish(third.staged)).toMatchObject({ exitCode: 0 });

    const releases = await repo.releases();
    expect(
      releases.map((r) => [r.tag_name, r.draft, r.target_commitish]),
    ).toEqual([
      ["2026.105.1", false, first.sha],
      ["2026.105.2", false, third.sha],
    ]);
    expect(releases[1]?.assets.map((asset) => asset.name).sort()).toEqual([
      "all-defaults.txt",
      "dist-bundle.tar.gz",
    ]);
    expect(releases[1]?.body).toContain("- fix: three");
    expect(releases[1]?.body).not.toContain("feat: one");
  });

  test("finishes the same draft on a rerun and then does nothing", async () => {
    const repo = await setupRelease();
    const { staged } = await repo.merge(
      "feat: one",
      "a##.x\n",
      "2026-01-05T10:00:00Z",
    );
    await writeFile(join(repo.state, "fail_publish"), "");

    expect(repo.publish(staged).exitCode).toBe(1);
    expect((await repo.releases())[0]?.draft).toBe(true);
    expect(repo.publish(staged)).toMatchObject({ exitCode: 0 });
    expect(repo.publish(staged).stdout).toContain(
      "already has release 2026.105.1",
    );

    const releases = await repo.releases();
    expect(releases.map((r) => [r.tag_name, r.draft])).toEqual([
      ["2026.105.1", false],
    ]);
  });

  test("does not publish an older commit over a newer one", async () => {
    const repo = await setupRelease();
    const old = await repo.merge(
      "feat: one",
      "a##.x\n",
      "2026-01-05T10:00:00Z",
    );
    await repo.merge("feat: two", "a##.y\n", "2026-01-05T11:00:00Z");
    repo.checkout(old.sha);

    const result = repo.publish(old.staged);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("not the latest commit");
    expect(await repo.releases()).toEqual([]);
  });
});
