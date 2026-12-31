# Agent instructions

Use Beads for issue tracking. Run `mise exec -- bd prime` for the [project workflow](.beads/PRIME.md).

- Use [filter authoring](.agents/skills/filter-authoring/SKILL.md) to add or update a filter.
- Use [site bootstrapping](.agents/skills/site-bootstrapping/SKILL.md) to set up Beads tracking for a new filter site.

Parse domain values such as hosts, URLs, hashes, and IDs once where text enters the system. Pass the resulting domain types through the code. Use unions for closed sets and for states with different fields. Keep free-form content as strings.
