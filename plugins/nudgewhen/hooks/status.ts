import { fmtHHMM, minuteOfDay } from './controls'
import { ciText, hostedText, reviewsText } from './hosted'
import type { HostedStatus } from './hosted'
import { MINUTE, clock, dayHint, hourLabel, isBedtime, span } from './schedule'
import type { Nudge } from './schedule'
import { localStamp } from './sitting'
import type { LogRow } from './sitting'

export const SEPARATOR = '  ·  '
export const DEFAULT_SEGMENTS = 'sit,bed,hosted'

export const FREE = ['sit', 'break', 'next', 'bed', 'breaks', 'context', 'limits', 'cost', 'model', 'branch'] as const
export const PAID = ['hosted', 'ci', 'reviews'] as const
/** Rows the launcher (bin/statusline) draws from Claude Code's own status JSON; the mod only orders them. */
export const LAUNCHER = ['effort', 'fast', 'vim', 'pr', 'style', 'worktree', 'dir', 'lines'] as const
export type Free = (typeof FREE)[number]
export type Paid = (typeof PAID)[number]
export type Launcher = (typeof LAUNCHER)[number]

const NEXT_TEXT_MAX = 24
const BED_LEAD_MIN = 120

export function isLauncherName(name: string): name is Launcher {
  return (LAUNCHER as readonly string[]).includes(name)
}

function isKnown(name: string): name is Free | Paid | Launcher {
  return (FREE as readonly string[]).includes(name) || (PAID as readonly string[]).includes(name) || isLauncherName(name)
}

function tokens(list: string): string[] {
  return list.split(',').map(t => t.trim().toLowerCase()).filter(t => t !== '')
}

/** The known segment names in `list`, in order, each once. */
export function parseSegments(list: string): (Free | Paid | Launcher)[] {
  return [...new Set(tokens(list))].filter(isKnown)
}

/** The names in `list` that are not segments. */
export function unknownSegments(list: string): string[] {
  return [...new Set(tokens(list))].filter(t => !isKnown(t))
}

let hosted: HostedStatus | undefined

/** Keeps the latest `hosted_status` reading for the paid segments; `undefined` clears it. */
export function setHosted(status: HostedStatus | undefined): void {
  hosted = status
}

/** The text of a paid segment at `now`: empty until a hosted status has arrived. */
export function paidText(name: Paid, now: number): string {
  switch (name) {
    case 'hosted':
      return hostedText(hosted, now)
    case 'ci':
      return ciText(hosted)
    case 'reviews':
      return reviewsText(hosted)
  }
}

export function isPaid(name: string): name is Paid {
  return (PAID as readonly string[]).includes(name)
}

export function contextText(percent: number | undefined): string {
  return percent === undefined ? '' : `ctx ${percent}%`
}

const LIMIT_NAMES: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

/** The rate-limit window closest to its cap. */
export function limitsText(limits: readonly { kind: string; percentUsed: number }[]): string {
  let top: { kind: string; percentUsed: number } | undefined
  for (const l of limits) if (top === undefined || l.percentUsed > top.percentUsed) top = l
  return top === undefined ? '' : `${LIMIT_NAMES[top.kind] ?? top.kind} ${top.percentUsed}%`
}

export function costText(usd: number | undefined): string {
  return usd === undefined ? '' : `$${usd.toFixed(2)}`
}

/** `11pm` on the hour, `22:30` otherwise. */
export function timeLabel(minute: number): string {
  return minute % 60 === 0 ? hourLabel(minute / 60) : fmtHHMM(minute)
}

/** The wrap-up text past bedtime, a countdown in the last two hours before it, else nothing. */
export function bedText(now: number, bedMin: number, wakeMin: number): string {
  const minute = minuteOfDay(now)
  if (isBedtime(minute, bedMin, wakeMin)) return `past ${timeLabel(bedMin)} · time to wrap up`
  const left = (bedMin - minute + 1440) % 1440
  return left > 0 && left <= BED_LEAD_MIN ? `bed in ${span(left * MINUTE)}` : ''
}

/** How long you have sat, once it passes the limit; louder at twice the limit. */
export function sitText(sat: number | null, sitMin: number): string {
  if (sat === null || sat < sitMin) return ''
  const text = `sat ${span(sat * MINUTE)}`
  return sat >= 2 * sitMin ? `${text} · stand up` : text
}

/** The time left before the break nudge. */
export function breakText(sat: number | null, sitMin: number): string {
  return sat === null || sat >= sitMin ? '' : `break in ${sitMin - sat}m`
}

/** The soonest reminder. */
export function nextText(nudges: readonly Nudge[], now: number): string {
  const first = [...nudges].sort((a, b) => a.due - b.due)[0]
  if (first === undefined) return ''
  const text = first.text.length > NEXT_TEXT_MAX ? `${first.text.slice(0, NEXT_TEXT_MAX - 1)}…` : first.text
  return `next ${clock(first.due)}${dayHint(first.due, now)} ${text}`
}

/** Breaks logged today. */
export function breaksText(rows: readonly LogRow[], now: number): string {
  const today = localStamp(now).slice(0, 10)
  return `breaks ${rows.filter(r => r[1] === 'break' && r[0].startsWith(today)).length}`
}

/** The terminal draws only this many characters of the status text; anything past it is lost. */
export const STATUS_MAX = 2000

const NUDGE_PREFIX = 'nudge: '
const ELLIPSIS = '…'

function cut(text: string, length: number): string {
  if (text.length <= length) return text
  let head = text.slice(0, Math.max(0, length - ELLIPSIS.length))
  // Never leave half a surrogate pair at the cut.
  if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1)
  return head + ELLIPSIS
}

/**
 * Fits the fired nudges and the segments into `max` characters. Segments stay whole while they fit together; the
 * room they leave goes to the nudges in order, each cut with an ellipsis when it does not fit, and the nudges
 * with no room are counted as "+N more". `nudgeRow` is the nudges alone (empty with none), `text` the whole row.
 */
export function fitStatus(nudges: readonly string[], segments: readonly string[], max = STATUS_MAX): { nudgeRow: string; text: string } {
  const kept = segments.filter(s => s !== '')
  const segText = kept.join(SEPARATOR)
  const room = max - segText.length - (segText === '' ? 0 : SEPARATOR.length)
  const items: string[] = []
  let used = 0
  const minimum = NUDGE_PREFIX.length + 1 + ELLIPSIS.length
  for (let i = 0; i < nudges.length; i++) {
    const rest = nudges.length - i - 1
    const reserve = rest > 0 ? SEPARATOR.length + `+${rest} more`.length : 0
    const avail = room - used - (items.length > 0 ? SEPARATOR.length : 0) - reserve
    if (avail < minimum && !(avail >= NUDGE_PREFIX.length + nudges[i].length)) {
      items.push(`+${nudges.length - i} more`)
      break
    }
    items.push(cut(NUDGE_PREFIX + nudges[i], avail))
    used += items[items.length - 1].length + (items.length > 1 ? SEPARATOR.length : 0)
    if (avail < NUDGE_PREFIX.length + nudges[i].length) {
      if (rest > 0) items.push(`+${rest} more`)
      break
    }
  }
  const nudgeRow = cut(items.join(SEPARATOR), max)
  // Segments too long to fit together lose their tail to an ellipsis, so the row never passes what the terminal draws.
  return { nudgeRow, text: cut(joinSegments([nudgeRow, ...kept]), max) }
}

export function joinSegments(parts: readonly string[]): string {
  return parts.filter(p => p !== '').join(SEPARATOR)
}
