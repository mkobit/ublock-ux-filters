---

name: site-bootstrapping
description: Set up Beads tracking for a new filter site. Use when a new host needs a workflow from investigation through visual verification.
---

# Site bootstrapping

Use the `mol-new-filter-site` formula to create persistent Beads tracking for each new host and UX goal. Site onboarding spans multiple sessions. For a variant on an existing host, track it as one issue and use [filter authoring](../filter-authoring/SKILL.md).

If the request gives a host without a UX goal, ask for the goal before creating issues.

Replace the example host and goal in this command to preview the workflow.

```sh
mise exec -- bd mol pour mol-new-filter-site --var host=example.com --var goal='dark mode' --dry-run
```

Check that the graph has the expected host, goal, and dependencies. Then run the command without `--dry-run` to create the issues.
