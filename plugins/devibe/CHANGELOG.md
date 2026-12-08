# Changelog

## [1.1.0] - 2026-12-08

### Added

- The voice gate and both `hooks.json` matchers cover Success.co write tools (`createComment`, `createIssue`, `createTodo`, `createHeadline`, `createMilestone`, `updateIssue`, `updateTodo`, `createRock`, `updateRock`) on any MCP server whose name has `Success` or `success` (or `success-co`) as a whole word. `name` and `headline` count as prose only at the top level of the payload. The routing prompt covers them too.
- The voice rewriter treats the reader as intelligent and, given a reasonable choice, uses the words most people understand. On a 50/50 split it keeps the precise term and flags it as a gloss candidate; the skill's present step has the author add a short parenthetical where one helps.
- `scripts/profiles/README.md` explains how to derive your own profile from two corpora and keep it private.
- The README's "Hook timeout and malformed output" section says what Claude Code does when a devibe hook times out or prints malformed JSON, and names 2.1.139 as the minimum version for `continueOnBlock` on PostToolUse; the PreToolUse minimum is unverified.

### Changed

- The bundled profile ships rules and method only: no corpus sizes, hit counts or lists of what a given writer uses. Its guidance strings describe the pattern and the fix.
- `agents/voice.md` states its register as defaults for correspondence, not as habits observed in a sample of one person's mail. `skills/voice/SKILL.md` says the same under "Using a personal profile" and "Boundaries".

## [1.0.1] - 2026-11-13

### Fixed

- A routing prompt denial comes back to Claude as the tool error (`continueOnBlock`), so Claude can run `devibe:voice` and retry in the same turn. The prompt asks for one retry, but a stateless prompt hook cannot enforce that limit.
- The routing prompt tells the judge to use a fixed denial reason and to keep text from the call out of it. The judge is an LLM, so that is a request, not a guarantee.

## [1.0.0] - 2026-11-11

### Added

- `asn-lint`: flags backward-looking narration in code, such as comments that explain a deletion instead of just deleting.
- `voice`: a skill and a fresh-context rewrite agent for prose another person will read.
- A stateless voice gate on publishing calls (any GitHub or Gmail MCP server), `Bash`, and the file-writing tools. It denies prose carrying common machine tells and quotes the offending span.
- A routing prompt on GitHub publishing calls that catches prose that never got the voice pass.
- A default profile in `scripts/profiles/default.json`. `VOICE_PROFILE=/path/to/profile.json` points the gate at your own.
