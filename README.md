# uBlock UX filters

[![CI](https://github.com/mkobit/ublock-ux-filters/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/mkobit/ublock-ux-filters/actions/workflows/ci.yml)
[![CalVer](https://img.shields.io/badge/CalVer-YEAR.DATE.SEQUENCE-blue)](#release-versions)

This project builds plain-text uBlock Origin lists that change how websites look and behave.
The current filters cover four sites:

- [`filters/costco.com/`](filters/costco.com/) applies a GitHub Dark theme to `www.costco.com` (`dark-mode-github-dark`, tag `dark-mode`).
- [`filters/ebay.com/`](filters/ebay.com/) applies a GitHub Dark theme to eBay (`dark-mode-github-dark`, tag `dark-mode`).
- [`filters/news.ycombinator.com/`](filters/news.ycombinator.com/) applies a GitHub Dark theme to Hacker News and Algolia Search (`dark-mode-github-dark`, tag `dark-mode`).
- [`filters/reddit.com/`](filters/reddit.com/) removes unauthenticated login modals and sign-in overlays on Reddit (`no-login-modals`, tags `ux`, `anti-nag`, `login-wall`).

The compiler generates two bundles:

- [`all-defaults`](bundles/all-defaults.toml) selects the default variant for each site that declares one (`costco.com`, `ebay.com`, `news.ycombinator.com`, and `reddit.com`).
- [`dark-mode`](bundles/dark-mode.toml) selects every variant tagged `dark-mode` (`costco.com`, `ebay.com`, and `news.ycombinator.com`).

Both bundles include the three dark-mode variants (`costco.com`, `ebay.com`, and `news.ycombinator.com`).
`all-defaults` also includes `reddit.com/no-login-modals`.

## Use the lists in uBlock Origin

Copy one of these URLs, or browse the [web catalog](https://ublock-ux-filters.mkobit-cloudflare.workers.dev/).

- All default filters:

  ```text
  https://ublock-ux-filters.mkobit-cloudflare.workers.dev/bundles/all-defaults
  ```

- Dark themes only:

  ```text
  https://ublock-ux-filters.mkobit-cloudflare.workers.dev/bundles/dark-mode
  ```

- Only the sites that you name:

  ```text
  https://ublock-ux-filters.mkobit-cloudflare.workers.dev/bundles/none?include=ebay.com,reddit.com
  ```

### Choose your own filters

Start with a bundle, then change it with `include` and `exclude`:

```text
/bundles/dark-mode?exclude=costco.com
/bundles/all-defaults?include=reddit.com/no-login-modals&exclude=ebay.com
/bundles/none?include=ebay.com,reddit.com
```

The result is simple set math, so the order of names does not matter:

```text
result = (bundle ∪ include) − exclude
```

- `none` is the empty bundle.
- `host/variant` names one filter. A host alone means its default filter in `include`, and all its filters in `exclude`.
- `include` only adds. To use two filters for one site, name both: `include=site.com/one,site.com/two`.
- To replace a filter, add one and remove the other: `include=site.com/two&exclude=site.com/one`.
- `exclude` wins over `include` and the bundle. The one exception is a filter that another selected filter needs: it stays in the list.
- Unknown names are skipped and listed at the top of the file, so a removed filter does not stop your updates. If no filters are left, the address returns an error.

The [web catalog](https://ublock-ux-filters.mkobit-cloudflare.workers.dev/) builds an address for you. It can also load an address that you use now, so that you can change it.

Each merge to `main` updates these lists. uBlock Origin gets the new version on its next update.
For a version that never changes, use a [GitHub release](#subscription-publishing). A release has the same bundles with the same names.

### Install a list

1. Open the uBlock Origin dashboard.
2. Select the **Filter lists** tab.
3. Expand **Custom** and select **Import...**.
4. Paste one of the URLs above, or an address from the web catalog.
5. Select **Apply changes**.

### Confirm visually

1. Open a supported site (for example, `https://news.ycombinator.com/`, `https://www.ebay.com/`, or `https://www.reddit.com/`).
2. Reload the page.
3. Confirm that the dark theme or login-modal removal rules are active.

### Refresh a list

1. Open the uBlock Origin dashboard and select **Filter lists**.
2. Click the clock icon next to the list, then select **Update now**.

uBlock Origin downloads each list again every 4 days.
**Update now** alone skips a list that is not old enough. The clock icon marks the list as old.

### Disable or remove a list

1. Open the uBlock Origin dashboard and select **Filter lists**.
2. Clear the checkbox next to the list to disable it temporarily, or click the trash icon to remove it.
3. Select **Apply changes** and reload the site.

## Build the lists

From the repository root, use Mise to run the version of Bun pinned in
[`.mise/config.toml`](.mise/config.toml) and [`.mise/mise.lock`](.mise/mise.lock).

```sh
mise exec -- bun install --frozen-lockfile
mise exec -- bun run build
```

The compiler reads each site's `filter.toml` and `.ubo` files under [`filters/`](filters/).
It validates the descriptors and filter rules, then writes the subscription lists to `dist/bundles/`, individual variants to `dist/raw/`, and metadata to `dist/manifest.json`.
For repeat builds, use `mise exec -- bun run build --incremental` to reuse unchanged output.

### Build the web catalog

After `mise exec -- bun run build`, generate the static filter catalog in `dist-web/` from `dist/`.
Pass `--base-url <url>` or set `WEB_BASE_URL` so the page can show complete list addresses (the command fails early if neither is set):

```sh
mise exec -- bun run build:web --base-url https://example.com
```

Run `mise exec -- bun run dev:web` to build (with `http://localhost:8787`) and preview the catalog locally (including `/bundles/none?include=...`), or deploy with [`wrangler.jsonc`](wrangler.jsonc) using Cloudflare Workers Static Assets.

Wrangler does not build the catalog.
Run `bun run build` and `bun run build:web` before you run `wrangler dev` or `wrangler deploy`.

### Deploy the web catalog

The [deploy workflow](.github/workflows/deploy-web.yml) deploys from `main` with the GitHub environment `production`.
Set these values before the first deployment:

- Environment secret `CLOUDFLARE_API_TOKEN`: limit the token to one account, give it only the permission to edit Workers scripts, and set an expiry date.
- Environment secret `CLOUDFLARE_ACCOUNT_ID`.
- Variable `WEB_BASE_URL`: the public URL of the catalog.

Do not store the Cloudflare values as repository secrets.
A workflow on any branch can read repository secrets.
Do not add `build.command` to `wrangler.jsonc`, because it runs repository code in the step that has the token.

## Add and validate a filter variant

Each site lives in its own directory under [`filters/`](filters/), named by its primary host (for example, [`filters/news.ycombinator.com/`](filters/news.ycombinator.com/)).
The walkthrough below uses the Hacker News filter as a reference.

### 1. Create or update the host directory

- **Adding a variant to an existing host**: add a new `.ubo` file and `[variants.<slug>]` table in that host's `filter.toml`.
- **Adding a new host**: create `filters/<host>/filter.toml`, at least one `.ubo` fragment, and `filters/<host>/package.json`.

Root [`package.json`](package.json) declares `"filters/*"` as a Bun workspace.
If you add a new `filters/<host>/package.json`, run `mise exec -- bun install` to update `bun.lock` and commit the updated lockfile.
See [`filters/news.ycombinator.com/package.json`](filters/news.ycombinator.com/package.json) for the expected workspace scripts (`lint`, `build`, `test`).

### 2. Write the `.ubo` fragment and source credit

Add uBlock Origin rules in a `.ubo` file inside the host directory, such as [`filters/news.ycombinator.com/dark-mode-github-dark.ubo`](filters/news.ycombinator.com/dark-mode-github-dark.ubo).
Include `! Title:` and `! Homepage:` comments at the top of the fragment.
If you adapt an upstream filter, also include a `! Forked from:` comment.
Write rules targeting only the domains you intend to support (for example, `news.ycombinator.com##...` and `hn.algolia.com##...`).

The linter validates every `.ubo` file with `@adguard/aglint` targeting `ubo_any` (`no-invalid-modifiers` and `no-unsupported-css-pseudo-class` are errors, and inline linter config comments are disallowed).

The `domain-scope` rule limits each rule to `allowed_domains`.
A cosmetic rule must name at least one positive domain.
A network rule, exception rules included, must meet one of these conditions:

- It has a `domain=` or `from=` option with at least one positive domain, and all positive domains are in `allowed_domains`.
- It has no such option, and its pattern starts with `||<host>^` or `||<host>/`, where the host is in `allowed_domains`.

### 3. Configure `filter.toml`

If you adapt an upstream filter, add `# Source URL:` and `# Source revision:` comments at the top of `filter.toml`.
Declare the host and variant metadata.
See [`filters/news.ycombinator.com/filter.toml`](filters/news.ycombinator.com/filter.toml) and [`filters/ebay.com/filter.toml`](filters/ebay.com/filter.toml) for examples.

Key fields validated by [`packages/schema/src/index.ts`](packages/schema/src/index.ts):

- `host`: hostname that must match the `filters/<host>` directory name.
- `display_name`: human-readable site name.
- `allowed_domains`: nonempty list of domain patterns for the site (such as `["news.ycombinator.com", "hn.algolia.com"]`; wildcard TLD suffixes such as `example.*` are also supported).
- `default_variant` (optional): variant slug in this descriptor selected by `all-defaults`.
- `[variants.<slug>]`: lowercase hyphenated variant identifier with `file` (relative `.ubo` path inside the host directory), `description`, `tags`, and optional `includes` (`"<host>/<variant>"` tokens).
- `[aliases]` (optional): maps retired `<variant>` or `<host>/<variant>` identifiers to current targets.
- `[preview]` (optional): screenshot preview config with `ci` and `[[preview.targets]]` (`url`, `label`, optional `ci`, optional `wait_for`). Every preview `url` must use `https:` and match `allowed_domains`.

### 4. Check bundle membership (`bundles/*.toml`)

Bundle descriptors under [`bundles/`](bundles/) control which variants appear in each generated subscription list:

- [`bundles/all-defaults.toml`](bundles/all-defaults.toml) uses `mode = "all-defaults"` to include every host's `default_variant`.
- [`bundles/dark-mode.toml`](bundles/dark-mode.toml) uses `mode = "tag"` with `tag = "dark-mode"` to include every variant that lists `"dark-mode"` in `tags`.

If your variant sets `default_variant` or includes `"dark-mode"` in `tags`, it joins those bundles automatically.
Bundles can also use `mode = "explicit"`, and `include` and `exclude` arrays that follow [the same rules as the address](#choose-your-own-filters).
In a bundle descriptor, an unknown name fails the build.

### 5. Lint, build, and test

From a fresh checkout at the repository root (after `mise exec -- bun install --frozen-lockfile`, or `mise exec -- bun install` when adding a new workspace package):

```sh
mise exec -- bun run lint
mise exec -- bun run build
mise exec -- bun test
mise exec -- bun run typecheck
```

To lint or build a single host during iteration:

```sh
mise exec -- bun packages/builder/src/index.ts lint --host news.ycombinator.com
mise exec -- bun packages/builder/src/index.ts build --host news.ycombinator.com
```

## Workspace packages

Internal tooling and libraries under `packages/*` use the `@ubdf/*` scope.
Per-host filter packages under `filters/*` use the `@ublock-ux-filters/*` scope (for example, `@ublock-ux-filters/ebay.com`, `@ublock-ux-filters/news.ycombinator.com`, and `@ublock-ux-filters/reddit.com`).

- [`packages/schema`](packages/schema/): descriptor types, manifest types, `stripFragmentHeaders`, and runtime validation for `filter.toml` and `bundles/*.toml`.
- [`packages/builder`](packages/builder/): `.ubo` linter (`@adguard/aglint`) and subscription compiler writing to `dist/`.
- [`packages/web`](packages/web/): static filter catalog generator writing to `dist-web/`.
- [`packages/preview`](packages/preview/): isolated Firefox and uBlock Origin preview, headless 3-way capture, and README demo recorder.
- [`filters/*`](filters/): per-host filter packages containing `filter.toml` and `.ubo` fragments.

## Visual preview and capture

Each host can declare `[preview]` in `filter.toml` with a `ci` flag and `[[preview.targets]]` entries (`url`, `label`, optional `ci`, and optional `wait_for` selector).
Set `wait_for` to a CSS selector that only the expected content has.
A capture reports an error, not `captured`, when the selector does not appear (`SELECTOR_TIMEOUT`), when the target lands on a different host or path (`REDIRECTED`), or when the site serves a bot challenge (`BOT_CHALLENGE`).
The redirect check ignores the scheme, `www.`, query, fragment, trailing slash, and a leading locale path such as `/en-us/`.
`packages/preview` downloads and caches pinned Firefox, `geckodriver`, and uBlock Origin artifacts, verifies their SHA-256 checksums, and runs each session in a temporary profile.

- **Interactive preview:** open a visible isolated Firefox window with a compiled variant loaded:

  ```sh
  mise exec -- bun run preview --host news.ycombinator.com
  ```

  To test a mix of filters, pass a list address or its last part. The rules are the same as the endpoint gives for your local build:

  ```sh
  mise exec -- bun run preview --list 'dark-mode?exclude=costco.com'
  ```

  Each tab waits on a local page until uBlock Origin applies the filter, and then opens the target.
  eBay blocks a direct first visit to a search page, so its target is the home page. Search from there.

- **Headless 3-way capture:** capture `raw`, `base`, and `pr` screenshots and write `report.json` and `index.html` under `.artifacts/visual/`:

  ```sh
  mise exec -- bun run capture --host news.ycombinator.com
  ```

- **Pull requests:** Get screenshots for affected filters from the `visual-capture` artifact in CI.
  If the pull request gets a Cloudflare preview, the [preview workflow](.github/workflows/preview.yml) adds the screenshots to a comment.
  Sites with `ci = false` are listed as not captured.

- **On-demand README demos:** capture a still PNG or animated WebP under `filters/<host>/assets/<variant>-<label>.<ext>` (requires local `ffmpeg` for `--format webp`):

  ```sh
  mise exec -- bun run demo --host news.ycombinator.com --format png
  ```

## Subscription publishing

Cloudflare serves the latest lists, and each merge to `main` updates them.
Subscribe to those URLs to get updates.
GitHub Releases keep a permanent copy of each version.

Each [release](https://github.com/mkobit/ublock-ux-filters/releases) contains the subscription lists and `dist-bundle.tar.gz`, which also has the single filters and the manifest.
Releases are [immutable](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases): the files and the tag cannot change after publication.
To stay on one version, subscribe to `https://github.com/mkobit/ublock-ux-filters/releases/download/<tag>/all-defaults.txt`.

### Release versions

Subscription releases use unprefixed `YEAR.DATE.SEQUENCE` daily UTC [CalVer](https://calver.org/).

- `YEAR`: four-digit UTC year (for example, `2027`).
- `DATE`: `month * 100 + day` in UTC with no leading zero (for example, `105` for January 5).
- `SEQUENCE`: daily release number that starts at `1` for each UTC day.

For example, `2027.105.2` is the second release on January 5, 2027 UTC.

### Publish a release

The [release workflow](.github/workflows/release.yml) runs on each merge to `main`.
It compares the built lists with the latest release and ignores the `! Version:` header.
If the lists changed, it uploads the files to a draft, checks their digests, and publishes the next version.
If only docs or tools changed, it makes no release.

If a run fails, rerun it.
A rerun finishes the same draft, and it does not publish a commit twice or publish an older commit over a newer one.

Only the `publish` job can write to the repository.
It uses the GitHub environment `release`, which permits `main` only and has no secrets.
Do not install packages or run build code in that job.

### Stage assets locally

After `mise exec -- bun run build`, run `mise exec -- bun run stage:release` to stage manifest-listed bundle files and `dist-bundle.tar.gz` under a unique `.artifacts/release/<version>-*/` directory.
The command prints the new output path, keeps earlier output directories, and requires GNU tar.

## Dependency and GitHub Actions updates

Dependabot checks `bun` and `github-actions` dependencies weekly with a 21-day cooldown (configured in [`.github/dependabot.yml`](.github/dependabot.yml)).
Merge dependency update pull requests manually; do not enable auto-merge for automated updates.

The `zod` entry in `overrides` in [`package.json`](package.json) replaces the version that `@adguard/agtree` requires, because that version has a known advisory ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).
Remove the entry when `@adguard/aglint` accepts a corrected version.

GitHub Actions references are pinned in [`.github/workflows/actions.lock`](.github/workflows/actions.lock) and checked by the `Verify actions lockfile` CI job ([`.github/workflows/actions-lock.yml`](.github/workflows/actions-lock.yml)).
When you add or update an action in a workflow (or review a Dependabot Actions PR):

```sh
gh actions-lock
mise exec -- arbitre --no-online
```

Commit the updated `.github/workflows/actions.lock` together with the workflow changes.

## Pull requests

Open a pull request for changes to `main`.
Wait for the required CI checks to pass, then squash merge.

## Project tracking

Run `mise exec -- bd prime` for the Beads workflow and `mise exec -- bd ready` for the current queue.
Issue `ubouf-org` tracks the screenshot regression tests.
See [the preview toolchain refresh guide](docs/preview-toolchain-refresh.md) for updating or rolling back the pinned Firefox, `geckodriver`, and uBlock Origin versions.

## Pull request previews

CI compares the proposed catalog with the catalog from the base commit. It uploads the site when catalog content changes.
The comparison ignores build identifiers and changes to filter rule text and counts.
[`preview.yml`](.github/workflows/preview.yml) runs from `main` and deploys the uploaded catalog as the [Cloudflare Preview](https://developers.cloudflare.com/workers/previews/) `pr-N`.
It does not check out or run pull request code.
It deploys your own pull requests, and other pull requests that have the `preview-approved` label.
Add the label after the last push. A later push needs the label again (remove it, then add it).
It uses the token of the `production` environment, which only `main` can use.
The preview uses the `/bundles/` script from `main`.

## License

The code and filters use the [MIT License](LICENSE).
Copies must keep the copyright notice.

The Hacker News dark mode filter started from [a comment by BackBlast](https://news.ycombinator.com/item?id=36344815).
The comment states no license.
