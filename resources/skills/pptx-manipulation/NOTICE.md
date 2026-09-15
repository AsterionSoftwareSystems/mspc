# Notice

Vendored from [claude-office-skills/skills](https://github.com/claude-office-skills/skills),
folder `pptx-manipulation`, commit `9c4c7d5cd2813a8936bf2c9fdb174ea883b85a11` (t-617, vetted by
Jim: script-free — SKILL.md only, no code to review for supply-chain risk).

Jim's vetting explicitly excluded `tfriedel/claude-office-skills`, ComposioHQ and
tristan-mcinnis's forks/mirrors of this idea: those republish or relabel Anthropic's own
proprietary document skills. This folder is sourced from `claude-office-skills/skills` only.

License: MIT (see `LICENSE` in this folder, copied verbatim from the same commit) — which permits
the one patch below.

**Patched from upstream** (t-616/t-617): the frontmatter `description` field at the pinned commit
was the literal string `">"` — an orphaned YAML block-scalar marker with no body, clearly mangled,
not a real description. Replaced with "Create, edit, and manipulate PowerPoint presentations
programmatically using python-pptx", matching the phrasing of the sibling skills (`docx-manipulation`,
`xlsx-manipulation`) in this same upstream repo. Nothing else in `SKILL.md` was touched.
