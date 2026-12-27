---
name: progress-bar
description: This skill should be used when asked for a "progress bar", "show the progress of this", "how long is left on the backup" or "add a bar for that job", and when starting a detached or background job expected to take ten minutes or more, such as a backup, a build, a download or a long test run.
---

# Progress bar

nudgewhen draws a bar above the prompt for each job that keeps a small JSON file up to date. The job writes the file itself, so the bar keeps moving in every open session, and after this one closes.

## 1. Find a real measure

Look for a number the job already gives: bytes copied of the total, files done of the count, tests run of the total, a percent in its own output. Never invent one. With no measure, leave `ratio` out and say what is happening in `note`.

## 2. Write the file from the job

Put this in the script that runs the job, and call `report` as it moves, at least once every few minutes. After five minutes without a write the bar says `no news`.

```sh
d="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/nudgewhen/progress"; mkdir -p "$d"
started=$(date +%s)
report() { # <state> <ratio>
  printf '{"title":"Photo backup","state":"%s","ratio":%s,"started":%s}' "$1" "$2" "$started" > "$d/.photos.tmp" && mv "$d/.photos.tmp" "$d/photos.json"
}
report running 0
```

- One file for each job, named for it: `<name>.json`, under 4 KB. Write a dotfile and rename it, so no session reads half a file.
- A job that cannot report for itself gets a small loop beside it that reads its log or its output size, and ends when the job does.

| Field | Meaning |
| --- | --- |
| `title` | the job's name, up to 60 characters; required |
| `state` | `running` (the default), `waiting`, `paused`, `done` or `failed` |
| `ratio` | how much is done, from 0 to 1 |
| `eta_s` | seconds left, only when the job has its own estimate; without it the time left comes from the job's speed |
| `started` | when it started, in seconds since 1970 |
| `note` | a few words, shown in place of the bar while there is no `ratio` |

## 3. End it

Write `done` when the job succeeds and `failed` when it does not, on every way out of the script. `done` stays for ten minutes and `failed` for an hour. nudgewhen never deletes the file, so the job may remove its own once it is over.

## 4. Check it

Read the file back once and confirm that it parses and that its numbers move. The bar shows within 15 seconds. When it does not, say which of these is why:

- the job is shorter than ten minutes in all
- the `progress_bars` setting is off
- Claude Code is older than v2.1.331, or is not in its fullscreen layout or the desktop app's Code tab
- the window has no room for the box, or the band above the prompt is collapsed
