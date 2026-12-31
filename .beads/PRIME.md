# Beads workflow

Run Beads commands with `mise exec -- bd`. Re-run `mise exec -- bd prime` to recover workflow and project notes after context loss.

When asked to take the next task, run `mise exec -- bd ready --claim --json` to claim the first ready issue. Before starting work, run `mise exec -- bd show <id>` to read the issue, its dependencies, and handoff notes. Create an issue if needed and claim it before you write code.

Store durable project facts with `bd remember` so later sessions can find them.

## Issue quality

- Use `bd create --validate` when creating issues.
- Run `bd lint`, `bd stale`, and `bd orphans` before preparing a pull request or closing an epic.
- Verify work and meet the delivery conditions before closing its issue.
- Commit, push, or sync only with permission from the user or orchestrator, or under a maintainer profile they enabled. Follow any limits they set.

## Issue labels

Use these labels for area and workflow state.

- Package or area labels are `schema`, `compiler`, `preview`, `filters`, and `web`.
- Operations labels are `ci`, `release`, and `docs`.
- `design-in-progress` marks a design under development.

For CLI options, use `mise exec -- bd <command> --help`.
