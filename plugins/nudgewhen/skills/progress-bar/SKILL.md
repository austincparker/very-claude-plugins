---
name: progress-bar
description: This skill should be used when asked for a "progress bar", "show the progress of this", "how long is left on the backup" or "add a bar for that job", and when starting a detached or background job expected to take ten minutes or more, such as a backup, a build, a download or a long test run.
---

# Progress bar

nudgewhen draws a bar above the prompt, in every open session, for each long job. Give it an estimate once: the bar counts down by itself until there is a new estimate or the job ends.

## 1. Start the job, then set the bar

Call nudgewhen's `set_progress` tool right after the job starts:

- `title`: the job's name. The same title moves the same bar.
- `minutes_left`: your best estimate. A rough guess is fine; the bar marks it with `~`.
- `task_id` for a background task of this session, or `pid` for a detached process that outlives it. The bar then ends when the job does. Give the pid of the process that does the work, not of a launcher that exits.

Base the estimate on what is known: how long the last run took, the size over the speed, the first few items timed.

## 2. Correct it when it is wrong

Call again with the same `title` when something shows that the estimate is off: a log line, a finished step, a bar that says `over`. Never poll a job only to refresh its bar. Pass `percent` only when the job itself says it.

## 3. End it

With a `task_id` or a `pid` there is nothing to do for a job that ran to its end. A process that is gone shows as `stopped`, since only the job knows whether it worked: when you know, call with `state` set to `done` or `failed`. With neither id, always make that call.

## A job that can measure itself

A script of yours that knows its own numbers can keep an exact bar by writing a file, with no calls from you. Never invent a number.

```sh
d="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/nudgewhen/progress"; mkdir -p "$d"
started=$(date +%s)
report() { # <state> <ratio>
  printf '{"title":"Photo backup","state":"%s","ratio":%s,"started":%s,"pid":%s}' "$1" "$2" "$started" "$$" > "$d/.photos.tmp" && mv "$d/.photos.tmp" "$d/photos.json"
}
report running 0
```

- One file for each job, `<name>.json`, under 4 KB. Write a dotfile and rename it, so no session reads half a file.
- Call `report` at least once every few minutes. After five minutes without a write, a file with no `eta_s` says `no news`.
- The countdown runs from the last write, so work `eta_s` out again at each one, as the estimate less the time since `started`. The same number written twice restarts the countdown.
- Write `done` or `failed` on every way out of the script.

| Field | Meaning |
| --- | --- |
| `title` | the job's name, up to 60 characters; required |
| `state` | `running` (the default), `waiting`, `paused`, `done`, `failed` or `stopped` |
| `ratio` | how much is done, from 0 to 1 |
| `eta_s` | seconds left at the time of this write; without it the time left comes from the job's speed |
| `started` | when it started, in seconds since 1970 |
| `pid` | the job's process id |
| `note` | a few words, shown in place of the bar while there is neither a `ratio` nor an `eta_s` |

## When no bar shows

The bar shows within 15 seconds. When it does not, say which of these is why:

- the job is shorter than ten minutes in all
- the `progress_bars` setting is off, and then there is no `set_progress` tool either
- Claude Code is older than v2.1.331, or is not in its fullscreen layout or the desktop app's Code tab
- the window has no room for the box, or the band above the prompt is collapsed
