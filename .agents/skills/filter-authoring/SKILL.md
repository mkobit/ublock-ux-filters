---

name: filter-authoring
description: Add or update a uBlock Origin filter host or variant in this repository. Use for changes to .ubo rules, filter.toml descriptors, host workspaces, or bundle membership.
---

# Filter authoring

Follow the [filter authoring guide](../../../README.md#add-and-validate-a-filter-variant) for source credit, domain scope, descriptors, workspace setup, bundle selection, and build checks.

If a site blocks headless Firefox or serves an anti-bot challenge, set `ci = false` in the affected `[[preview.targets]]` entries. Use `[preview] ci = false` when the block applies to the whole host.

After building, check that the affected variants appear in `dist/manifest.json` and in the output for the expected bundles under `dist/bundles/`.
