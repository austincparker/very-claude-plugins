# Changelog

## [0.11.0]

### Added

- **Push a PR along after (days)** (`stale_pr_days`), beside **Nudge sessions when idle?**: a whole number of days from 0 to 365, 0 (off) by default. nudgewhen only stores it, for a checker run outside the session to read; nudgewhen itself sends no nudge for it. nudgewhen never merges or approves a pull request.
- `/nudge stale-pr <days>`, `/nudge stale-pr off` and `/nudge stale-pr` set, clear and show it.

## [0.10.2]

### Fixed

- The progress box goes under another plugin's box in the same place, such as a usage box, where the two drew over each other. The other plugin passes on the rows left under its box (`floatRows`).
- With fewer than four rows of room, each job has one line with its percent and its time left, where nothing showed.

## [0.10.1]

### Fixed

- The idle nudge leaves no file in the temp folder: its end-of-turn report is deleted once the check has read it and when a new turn starts, where it used to be emptied and stay there. A backup that compares the temp folder with its copy saw that empty file as unsaved work.

## [0.10.0]

### Added

- Deadlines: `/nudge by 17:30 ship it` (or `by tomorrow 9:00`, `by fri 17:00`, `by in 3h`) nudges sooner and sooner as the time gets close, then every ten minutes for an hour once it has passed. In its last day it counts down in the box above the prompt. Claude's `nudge` tool takes the same `by` times.

## [0.9.0]

### Added

- Progress bars: a box at the right, raised above the prompt, with a bar, the percent and the time left for each job of ten minutes or more. The `progress_bars` setting turns it off. The box needs Claude Code v2.1.331 or later.
- A `set_progress` tool: Claude gives its best estimate for a long job it starts, and the bar counts down by itself until there is a new estimate or the job ends.
- A job that can measure itself can write its own file to `~/.claude/nudgewhen/progress/` for an exact bar.
- A `progress-bar` skill, so Claude can show a long job it starts, or one you ask it to show.

### Fixed

- Nudges and the status line keep running after `/clear` and `/resume`.

## [0.8.0]

### Fixed

- Each status row is held to 2,000 characters, so its tail is no longer lost. Segments stay whole while they fit together, and a row of segments longer than that (one of 9,662 characters was seen) is cut with an ellipsis at 2,000; fired nudges are cut with an ellipsis to the room left, and nudges with no room show as `+N more`. The status line launcher cuts its row at 2,000 too and leaves 200 characters of the nudge row's room for the segments it fills in.

### Added

- `/nudge list` shows the full text of the nudges that fired in the last ten minutes under `Fired:`.

## [0.7.3]

### Changed

- The status line's `sit` segment and `/nudge list` show sitting time in hours and minutes once it passes an hour: `sat 1h 35m`, `Sitting: 1h 35m since your last break.` Under an hour it stays in minutes.

## [0.7.2]

### Changed

- The `ci` starters open with "Pipeline shit the bed: {text}".

## [0.7.1]

### Changed

- The vulgar tone's starter lines are clean. The d20's "Hey asshole," and ", you fat lard." are its only vulgar words; your own lines say whatever you add.

## [0.7.0]

### Changed

- Under the vulgar tone, each line rolls a d20 in place of the one-in-four fat-lard draw: a 2 opens it with "Hey asshole,", a 3 adds ", you fat lard." and a natural 1 does both. A 4 or higher adds nothing.
- The `any` starter lines "Hey, asshole, heads up", "Pay attention, dammit" and "Not to be a dick, but" are gone; the `any` starter is "Heads up", and "asshole" comes only from the roll.

## [0.6.1]

### Removed

- The `rules` line kind and its toast, which fired when a settings file gained deny rules, ask rules or `PreToolUse` hooks, or an instruction file gained never-style lines. `/nudge line add rules <text>` is refused like any unknown kind.

## [0.6.0]

### Added

- A `set_goal` tool. Claude passes a `condition` of up to 4,000 characters, and nudgewhen runs `/goal <condition>` when the turn ends, replacing any active goal. A newer call before the turn ends replaces the queued one.
- When the idle nudge finds a wait, it asks the session for the complete end state it is aiming for (one measurable end state, the check that proves it, and the constraints that must hold) and sets it as the session's goal through `set_goal`, leaving a user goal that already covers it.
- `set_goal` ignores subagent calls, and an interrupted turn drops the queued goal.

## [0.5.1]

### Fixed

- The `settings.read` hook is registered only when `status_line` is `wrap` or `only`, so Claude Code's built-in guard no longer reports it skipped in sessions where the status line is off. `/nudge statusline wrap` turns it on.

## [0.5.0]

### Added

- A `rules` line kind. Under the vulgar tone, a toast tells you to quit being such a bitch when a settings file gains deny rules, ask rules or `PreToolUse` hooks, or an instruction file (`CLAUDE.md`, `.claude/rules`) gains never-style lines. `/nudge line add rules <text>` sets your own. It shows about one change in three, and not within 12 hours of the last.
- Under the vulgar tone, about one line in four ends in ", you fat lard." (", you fat lard?" for a question).

### Changed

- The idle nudge opens with the question "Is it absolutely necessary for you to be sitting here doing nothing and being idle?", in the prompt it submits and as the argument to the skill.

### Removed

- The idle nudge does not fall back to a skill named `idle-check`; name a personal one `idle-nudge`.

## [0.4.3]

### Changed

- The idle nudge now tells the session that sitting idle is not necessary. The session stays idle only with a valid reason, given in a `Needs me` line.

## [0.4.2]

### Fixed

- Debug log lines, command and tool failure text, and config error text that carry a hosted server reason, a denial or an error message now have control, bidi and zero-width characters replaced with a space and are cut to 200 characters.

## [0.4.1]

### Changed

- The idle nudge's `Needs me` line is written for a reader who knows nothing about the situation: plain words, no unexplained ids, and one short sentence per point after it: what the wait is, what it waits for, why the next step needs judgment, and what happens if the session closes first.

## [0.4.0]

### Added

- Hosted nudges over the nudgewhen MCP server: CI, review and pull-request-landed nudges, with `/nudge prefs`, `mute`, `unmute`, `failures-only` and `kinds`.
- Bedtime and wake-up as `HH:MM`, plus work hours, work days and quiet hours, each with its own `/nudge` command.
- Status line segments (`status_segments`), tone (`plain` or `vulgar`) with your own lines, and Ghostty tab and window titles.

### Changed

- `bedtime_hour` and `wake_hour` are replaced by `bedtime` and `wake` (`HH:MM`). A saved `bedtime_hour` or `wake_hour` still counts as the whole hour while `bedtime` or `wake` is at its default, for this release; set `bedtime` and `wake` in `/config` or with `/nudge bedtime 22:30` and `/nudge wake 06:00`.
- Ghostty titles default to on: a session start now sets the tab and window titles. Set `titles` to `off` to keep your own.
- The plugin now declares the hosted MCP server `https://nudgewhen.dev/mcp`, a third-party service that asks you to sign in. Snooze, pause, resume and quiet hours send their hold, quiet hours and time zone to it once you are signed in; stay signed out and nudgewhen sends it nothing, though Claude Code itself still contacts the server at session start, without credentials, so it can see your IP address and Claude Code's version.
- Local `/nudge` commands wait at most 3 seconds for the hosted server.

### Fixed

- A hosted nudge whose toast was cut short by a restart or session end is shown on the next poll instead of acked unseen.
- `/nudge mute` and `/nudge unmute` keep every muted repo the server holds, however long the list.
- A recurring nudge cut off before its toast shows on the next tick instead of skipping that occurrence.
- `/nudge title set` or `role` after `/nudge title clear` no longer brings the other title back from `NUDGEWHEN_ROLE` or `NUDGEWHEN_SET`.
- Status line files are private to you, and files a dead session left are swept after a day.
- The `idle-check` fallback named in 0.3.0 stays in this release; it is removed in 0.5.0.

## [0.3.0]

### Changed

- Nudge skills are named `<descriptor>-nudge`. The idle check skill is now `nudgewhen:idle-nudge`, and your own override is `idle-nudge`.
- A skill of your own named `idle-check` still runs when you have no `idle-nudge` of your own, ahead of the plugin's `nudgewhen:idle-nudge`. The fallback will be removed in 0.4.0; rename it to `idle-nudge`.
- **Breaking:** Only a skill whose source is `user` counts as your own, where before any non-plugin source did. A project skill that the host lists under another source, an MCP skill or a built-in named `idle-check` or `idle-nudge` is no longer picked, and the plugin's `nudgewhen:idle-nudge` runs instead. To keep an override, put it in a skill of your own named `idle-nudge`.

### Removed

- **Breaking:** `/nudgewhen:idle-check` is gone, renamed `/nudgewhen:idle-nudge`. Update any script, permission rule or habit that runs it by name.

## [0.2.0]

### Added

- `nudgewhen:idle-check` skill: lists what an idle session waits on, hands off the mechanical waits to a detached owner, and ends with `Can close` or `Needs me`.
- Setting **Nudge sessions when idle?** (off by default): when a turn ends holding background work or scheduled wake-ups and no prompt follows, run the check once per wait. A draft in the prompt box holds it off.
- A Stop hook that writes the end-of-turn report to a private per-session directory, deleted at session end.
