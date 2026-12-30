---

name: site-bootstrapping
description: Workflow for bootstrapping a new filter website into Beads and onboarding it end to end in this repository. Use when starting support for a new host or creating site-onboarding Beads issues with the mol-new-filter-site formula.
---

# Site bootstrapping

Use the `mol-new-filter-site` formula to create persistent Beads tracking for a new host under `filters/<host>/`.

## 1. Confirm scope before pouring

If the user gives only a host name (for example, `yeggi.com`), ask which UX goal(s) to target before running `bd mol pour`.
The formula creates one workflow per `(host, goal)` pair.

When adding a variant to an existing host, do not use `mol-new-filter-site`; track it as a single issue and use [filter-authoring](../filter-authoring/SKILL.md) directly.

## 2. Preview and pour the formula

Use `pour` (not `wisp`) because site onboarding spans multiple sessions and needs persistent issue tracking.

Preview the expanded graph first:

```sh
mise exec -- bd mol pour mol-new-filter-site --var host=<host> --var goal="<goal>" --dry-run
```

After confirming the preview, remove `--dry-run` to create the issues:

```sh
mise exec -- bd mol pour mol-new-filter-site --var host=<host> --var goal="<goal>"
```

## 3. Execute stages

- Follow [filter-authoring](../filter-authoring/SKILL.md) for host package creation, `filter.toml` fields, `.ubo` authoring, bundle membership, and build validation rules.
