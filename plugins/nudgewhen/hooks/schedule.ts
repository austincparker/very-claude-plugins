import { DAY_NAMES, WEEKDAYS, fmtDays, parseDays } from './controls'

export const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export type Nudge = {
  id: number
  text: string
  due: number
  everyMs?: number
  /** `HH:MM`, local time: the nudge comes back every day at this time. */
  daily?: string
  /** With `daily`, the days of the week (sunday 0) it comes back on; absent means every day. */
  days?: number[]
  /** A deadline: the nudge comes back sooner each time until this time, `due` being the next one. */
  by?: number
  /** With `by`, when the deadline was set. */
  setAt?: number
}

export type When = Omit<Nudge, 'id'>

export const USAGE = [
  'Usage: /nudge in 20m <text> | at 17:30 <text> | every 45m <text> | every day at 9:00 <text>',
  '       /nudge by 17:30 <text> | by tomorrow 9:00 <text> | by fri 17:00 <text> | by in 3h <text>',
  '       /nudge every weekday at 9:00 <text> | every mon,wed,fri at 9:00 <text>',
  '       /nudge list | cancel <id> | cancel all | report | forget',
  '       /nudge snooze 30m | pause | pause until 14:30 | pause tomorrow | resume',
  '       /nudge bedtime 23:00 | wake 05:00 | hours 09:00-17:00 | days mon,tue | quiet 12:00-13:00',
  '       /nudge status | status sit,bed,hosted',
  '       /nudge stale-pr 14 | stale-pr off',
  '       /nudge tone plain|vulgar | line add <kind> <text> | line list [kind] | line rm <n>',
  '       /nudge prefs | mute owner/repo | unmute owner/repo | failures-only on|off | kinds ci,pr_landed',
].join('\n')

const MAX_MS = 365 * DAY
const MAX_PARTS = 10
/** The least time between two nudges before a deadline. */
const CLOSE_MS = 5 * MINUTE
/** A deadline that has passed nudges this often, for this long. */
const OVER_EVERY_MS = 10 * MINUTE
const OVER_MS = HOUR
export const TEXT_MAX = 200

const UNITS: Record<string, number> = { s: 1000, m: MINUTE, h: HOUR, d: DAY }
const DURATION = /^(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)(?![a-z])\s*/i
const CLOCK = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s|$)\s*/i

function parseDuration(input: string): { ms: number; rest: string } | null {
  let rest = input
  let ms = 0
  let parts = 0
  for (let m = DURATION.exec(rest); m && parts++ < MAX_PARTS; m = DURATION.exec(rest)) {
    const unit = UNITS[(m[2] ?? '').charAt(0).toLowerCase()] ?? 0
    ms += Number(m[1]) * unit
    rest = rest.slice(m[0].length).replace(/^(?:and\b|,)\s*/i, '')
  }
  return ms > 0 ? { ms: ms > MAX_MS ? Number.POSITIVE_INFINITY : Math.round(ms), rest } : null
}

function parseClock(input: string): { hhmm: string; rest: string } | null {
  const m = CLOCK.exec(input)
  if (!m) return null
  let hour = Number(m[1])
  const minute = m[2] === undefined ? 0 : Number(m[2])
  const meridiem = m[3]?.toLowerCase()
  if (meridiem && (hour < 1 || hour > 12)) return null
  if (meridiem === 'pm' && hour < 12) hour += 12
  if (meridiem === 'am' && hour === 12) hour = 0
  if (hour > 23 || minute > 59) return null
  return { hhmm: `${pad(hour)}:${pad(minute)}`, rest: input.slice(m[0].length) }
}

/** The next local time at `hhmm` strictly after `now`, on one of `days` (sunday 0) when given. */
export function nextAt(hhmm: string, now: number, days?: readonly number[]): number {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  const d = new Date(now)
  d.setHours(h, m, 0, 0)
  for (let i = 0; i < 9 && (d.getTime() <= now || (days !== undefined && days.length > 0 && !days.includes(d.getDay()))); i++) {
    d.setDate(d.getDate() + 1)
  }
  return d.getTime()
}

function cleanText(rest: string): string {
  const flat = rest.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  return flat.replace(/^(to|that|:|-)\s+/i, '').trim().slice(0, TEXT_MAX)
}

const TOO_FAR = 'That is more than a year away. Keep nudges within a year.'

/** Reads a `/nudge` schedule (`in 20m ...`, `at 5pm ...`, `every 45m ...`, `every day at 9:00 ...`), or says what is wrong. */
export function parseWhen(input: string, now: number): When | string {
  const s = input.trim()
  let m: RegExpExecArray | null
  if ((m = /^every\s+(weekdays?|(?:sun|mon|tue|wed|thu|fri|sat)(?:\s*,\s*(?:sun|mon|tue|wed|thu|fri|sat))*)\s+(?:at\s+)?/i.exec(s))) {
    const days = /^weekdays?$/i.test(m[1] ?? '') ? [...WEEKDAYS] : parseDays((m[1] ?? '').replace(/\s+/g, ''))
    const clock = parseClock(s.slice(m[0].length))
    if (!days || !clock) return `I couldn't read the time in "${s}". Try "every weekday at 9:00 standup" or "every mon,wed,fri at 9:00 standup".`
    return withText({ due: nextAt(clock.hhmm, now, days), daily: clock.hhmm, days }, clock.rest)
  }
  if ((m = /^(?:every\s+day|daily)\s+(?:at\s+)?/i.exec(s))) {
    const clock = parseClock(s.slice(m[0].length))
    if (!clock) return `I couldn't read the time in "${s}". Try "every day at 9:00 standup".`
    return withText({ due: nextAt(clock.hhmm, now), daily: clock.hhmm }, clock.rest)
  }
  if ((m = /^every\s+/i.exec(s))) {
    const dur = parseDuration(s.slice(m[0].length))
    if (!dur) return `I couldn't read how often in "${s}". Try "every 45m drink water".`
    if (dur.ms > MAX_MS) return TOO_FAR
    if (dur.ms < MINUTE) return 'A repeating nudge needs at least a minute between nudges.'
    return withText({ due: now + dur.ms, everyMs: dur.ms }, dur.rest)
  }
  if ((m = /^in\s+/i.exec(s))) {
    const dur = parseDuration(s.slice(m[0].length))
    if (!dur) return `I couldn't read how long in "${s}". Try "in 20m check the deploy".`
    if (dur.ms > MAX_MS) return TOO_FAR
    return withText({ due: now + dur.ms }, dur.rest)
  }
  if ((m = /^by\s+/i.exec(s))) {
    const by = parseBy(s.slice(m[0].length), now)
    if (!by) return `I couldn't read the deadline in "${s}". Try "by 17:30 ship it", "by fri 17:00 ship it" or "by in 3h ship it".`
    if (typeof by === 'string') return by
    if (by.at - now > MAX_MS) return TOO_FAR
    return withText({ due: nextBefore(by.at, now), by: by.at, setAt: now }, by.rest)
  }
  if ((m = /^at\s+/i.exec(s))) {
    const clock = parseClock(s.slice(m[0].length))
    if (!clock) return `I couldn't read the time in "${s}". Try "at 17:30 wrap up" or "at 5pm wrap up".`
    return withText({ due: nextAt(clock.hhmm, now) }, clock.rest)
  }
  return USAGE
}

/** A deadline's time: `in 3h`, `17:30`, `tomorrow 9:00` or `fri 17:00`; or says why it cannot be one. */
function parseBy(input: string, now: number): { at: number; rest: string } | string | null {
  const after = /^in\s+/i.exec(input)
  if (after) {
    const dur = parseDuration(input.slice(after[0].length))
    return dur && { at: now + dur.ms, rest: dur.rest }
  }
  const day = /^(today|tomorrow|(sun|mon|tue|wed|thu|fri|sat)[a-z]*)\s+(?:at\s+)?/i.exec(input)
  const time = parseClock(input.slice(day?.[0].length ?? 0))
  if (!time) return null
  const today = new Date(now).getDay()
  const name = day?.[1]?.toLowerCase()
  const days = name === undefined ? undefined : name === 'today' ? [today] : name === 'tomorrow' ? [(today + 1) % 7] : parseDays(day?.[2] ?? '')
  if (days === null) return null
  const at = nextAt(time.hhmm, now, days)
  // With `today` as the only day, a time already gone would land a week out.
  if (name === 'today' && new Date(at).toDateString() !== new Date(now).toDateString()) {
    return `${time.hhmm} today has already passed. Try "by tomorrow ${time.hhmm} ..." or a later time.`
  }
  return { at, rest: time.rest }
}

/** The next nudge before a deadline: halfway to it, or at the time itself once half would be under `CLOSE_MS`, give or take a late tick. */
function nextBefore(by: number, now: number): number {
  const half = Math.round((by - now) / 2)
  return half < CLOSE_MS - MINUTE / 2 ? by : now + half
}

/** What a deadline's nudge says: how long is left, more bluntly in the last quarter and once it has passed. */
export function deadlineText(n: Nudge, now: number): string {
  if (n.by === undefined) return n.text
  const left = n.by - now
  const done = `Done? /nudge cancel ${n.id}`
  // The last nudge ends the deadline, so there is nothing left to cancel.
  if (left <= -OVER_MS) return `${span(-left)} over: ${n.text}`
  if (left <= -MINUTE) return `${span(-left)} over: ${n.text}. ${done}`
  if (left < MINUTE) return `Time's up: ${n.text}. ${done}`
  return `${isClose(n, now) ? 'Only ' : ''}${span(left)} left: ${n.text}`
}

/** A deadline is close in the last quarter of its time. */
export function isClose(n: Nudge, now: number): boolean {
  return n.by !== undefined && n.by - now <= (n.by - (n.setAt ?? now)) / 4
}

export function readNudges(v: unknown): Nudge[] {
  if (!Array.isArray(v)) return []
  return v.filter(
    (n): n is Nudge =>
      n !== null && typeof n === 'object' && typeof n.id === 'number' && typeof n.text === 'string' && typeof n.due === 'number',
  )
}

function withText(when: Omit<When, 'text'>, rest: string): When | string {
  const text = cleanText(rest)
  return text ? { ...when, text } : 'What should the nudge say? Put the text after the time.'
}

/** What is left of a nudge once it has fired at `now`: the next time a repeating one or a deadline comes back. */
export function afterFiring(n: Nudge, now: number): Nudge[] {
  if (n.by !== undefined) {
    if (now < n.by) return [{ ...n, due: nextBefore(n.by, now) }]
    return now - n.by < OVER_MS ? [{ ...n, due: now + OVER_EVERY_MS }] : []
  }
  if (n.daily) return [{ ...n, due: nextAt(n.daily, now, n.days) }]
  if (n.everyMs) {
    const skipped = Math.floor((now - n.due) / n.everyMs) + 1
    return [{ ...n, due: n.due + skipped * n.everyMs }]
  }
  return []
}

export function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function clock(ms: number): string {
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** `45s`, `20m`, `1h 5m`, `2d 3h`. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`
}

/** When a nudge comes, as a list row reads it: `14:32 (in 20m)`, `every 45m, next 15:10`. */
export function describe(n: Nudge, now: number): string {
  const next = `${clock(n.due)}${dayHint(n.due, now)}`
  if (n.by !== undefined) {
    const left = n.by >= now ? `in ${span(n.by - now)}` : `${span(now - n.by)} over`
    return `by ${clock(n.by)}${dayHint(n.by, now)} (${left}), next nudge ${next}`
  }
  if (n.daily) return `every ${daysLabel(n.days)} at ${n.daily}, next ${next}`
  if (n.everyMs) return `every ${span(n.everyMs)}, next ${next}`
  return `${next} (in ${span(n.due - now)})`
}

function daysLabel(days: readonly number[] | undefined): string {
  if (!Array.isArray(days) || days.length === 0 || days.length === DAY_NAMES.length) return 'day'
  const week = [...days].sort((a, b) => a - b)
  return week.join() === WEEKDAYS.join() ? 'weekday' : fmtDays(week)
}

export function dayHint(due: number, now: number): string {
  const a = new Date(now)
  const b = new Date(due)
  if (a.toDateString() === b.toDateString()) return ''
  a.setDate(a.getDate() + 1)
  return a.toDateString() === b.toDateString() ? ' tomorrow' : ` on ${b.getFullYear()}-${pad(b.getMonth() + 1)}-${pad(b.getDate())}`
}

export function hourLabel(h: number): string {
  if (h === 0) return 'midnight'
  if (h === 12) return 'noon'
  return h < 12 ? `${h}am` : `${h - 12}pm`
}

export function isBedtime(hour: number, bed: number, wake: number): boolean {
  if (bed === wake) return false
  return bed > wake ? hour >= bed || hour < wake : hour >= bed && hour < wake
}
