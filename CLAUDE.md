# CLAUDE.md

A Claude Code plugin marketplace. `.claude-plugin/marketplace.json` lists the plugins; each lives in `plugins/<name>/`.

## Scripts

Use these instead of calling tools directly. Run `scripts/verify` before pushing.

| Script | What it does |
| --- | --- |
| `scripts/setup` | installs the Claude Code CLI pinned in `.github/nudgewhen-ci/` (the version CI uses) into `~/.cache/very-claude-plugins/` |
| `scripts/test` | `claude plugin test` for each plugin, then its `tests/*.sh` harnesses |
| `scripts/lint` | `claude plugin validate --strict` for each plugin |
| `scripts/format` | no formatter configured; says so and exits 0 |
| `scripts/build` | nothing to build; plugins ship TypeScript that Claude Code loads directly |
| `scripts/verify` | `format --check`, `lint`, `test`, `build`, stopping at the first failure |

Exit codes: 0 ok, 1 a check failed, 2 a prerequisite is missing.
