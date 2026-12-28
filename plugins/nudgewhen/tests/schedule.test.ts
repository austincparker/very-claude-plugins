import { expect, test } from 'claude-code/testing'

import { MINUTE, afterFiring, deadlineText, describe, hourLabel, isClose, isBedtime, nextAt, parseWhen, span } from '../hooks/schedule'
import type { When } from '../hooks/schedule'

// Local noon, so clock-time cases hold in any time zone.
const NOON = new Date(2026, 10, 10, 12, 0, 0, 0).getTime()

function at(hour: number, minute: number, dayOffset = 0): number {
  const d = new Date(NOON)
  d.setDate(d.getDate() + dayOffset)
  d.setHours(hour, minute, 0, 0)
  return d.getTime()
}

function when(input: string): When {
  const w = parseWhen(input, NOON)
  if (typeof w === 'string') throw new Error(`refused "${input}": ${w}`)
  return w
}

test('in: durations add up and the text follows', async () => {
  expect(when('in 20m stretch')).toEqual({ due: NOON + 20 * MINUTE, text: 'stretch' })
  expect(when('in 1h30m check the deploy').due).toBe(NOON + 90 * MINUTE)
  expect(when('in 1 hour and 5 minutes call back').due).toBe(NOON + 65 * MINUTE)
  expect(when('in 2 days pay rent').due).toBe(NOON + 2 * 24 * 60 * MINUTE)
  expect(when('in 5 mins to stretch').text).toBe('stretch')
})

test('in: a unit run into a word is not a unit', async () => {
  expect(parseWhen('in 5mo stretch', NOON)).toMatch(/couldn't read how long/)
})

test('a time with no text asks for the text', async () => {
  expect(parseWhen('in 10m', NOON)).toMatch(/What should the nudge say/)
})

test('at: 24-hour and am/pm clocks, today or tomorrow', async () => {
  expect(when('at 17:30 wrap up')).toEqual({ due: at(17, 30), text: 'wrap up' })
  expect(when('at 5pm wrap up').due).toBe(at(17, 0))
  expect(when('at 12am reset').due).toBe(at(0, 0, 1))
  expect(when('at 9:15 standup').due).toBe(at(9, 15, 1))
  expect(parseWhen('at 13pm nope', NOON)).toMatch(/couldn't read the time/)
  expect(parseWhen('at 24:00 nope', NOON)).toMatch(/couldn't read the time/)
})

test('every: repeats, with a one-minute floor', async () => {
  expect(when('every 45m drink water')).toEqual({ due: NOON + 45 * MINUTE, everyMs: 45 * MINUTE, text: 'drink water' })
  expect(parseWhen('every 30s blink', NOON)).toMatch(/at least a minute/)
})

test('every day at: a daily clock time', async () => {
  expect(when('every day at 9:00 standup')).toEqual({ due: at(9, 0, 1), daily: '09:00', text: 'standup' })
  expect(when('daily 13:00 lunch')).toEqual({ due: at(13, 0), daily: '13:00', text: 'lunch' })
})

test('anything else gets the usage', async () => {
  expect(parseWhen('tomorrow maybe', NOON)).toMatch(/^Usage:/)
})

test('afterFiring: a one-shot is gone, a repeat skips what it missed', async () => {
  expect(afterFiring({ id: 1, text: 'x', due: NOON }, NOON)).toEqual([])
  const every = { id: 2, text: 'x', due: NOON, everyMs: 10 * MINUTE }
  expect(afterFiring(every, NOON + 25 * MINUTE)).toEqual([{ ...every, due: NOON + 30 * MINUTE }])
  const daily = { id: 3, text: 'x', due: at(9, 0), daily: '09:00' }
  expect(afterFiring(daily, at(9, 0))).toEqual([{ ...daily, due: at(9, 0, 1) }])
})

test('by: a deadline at a clock time, on a day or after a while', async () => {
  const cases: [string, number][] = [
    ['by 17:30 ship it', at(17, 30)],
    ['by today 17:30 ship it', at(17, 30)],
    ['by 9:00 ship it', at(9, 0, 1)],
    ['by tomorrow 9:00 ship it', at(9, 0, 1)],
    ['by tomorrow at 5pm ship it', at(17, 0, 1)],
    ['by fri 17:00 ship it', at(17, 0, 3)],
    ['by Friday 17:00 ship it', at(17, 0, 3)],
    ['by in 3h ship it', NOON + 180 * MINUTE],
  ]
  for (const [input, by] of cases) expect(when(input)).toEqual({ due: NOON + (by - NOON) / 2, by, setAt: NOON, text: 'ship it' })
  expect(when('by in 2m ship it').due).toBe(NOON + 2 * MINUTE)
  expect(parseWhen('by someday ship it', NOON)).toMatch(/couldn't read the deadline/)
  for (const input of ['by today 9:00 ship it', 'by today 12:00 ship it']) expect(parseWhen(input, NOON)).toMatch(/today has already passed/)
  expect(parseWhen('by 17:30', NOON)).toMatch(/What should the nudge say/)
  expect(parseWhen('by in 400d ship it', NOON)).toMatch(/more than a year/)
})

test('a deadline nudges sooner each time, then every ten minutes for an hour', async () => {
  let left = [{ id: 4, ...when('by in 2h ship it') }]
  const minutes: number[] = []
  const said: string[] = []
  while (left[0] !== undefined && minutes.length < 50) {
    const n = left[0]
    minutes.push((n.due - NOON) / MINUTE)
    said.push(deadlineText(n, n.due))
    left = afterFiring(n, n.due) as typeof left
  }
  expect(minutes).toEqual([60, 90, 105, 112.5, 120, 130, 140, 150, 160, 170, 180])
  expect(said[0]).toBe('1h left: ship it')
  expect(said[1]).toBe('Only 30m left: ship it')
  expect(said[4]).toBe("Time's up: ship it. Done? /nudge cancel 4")
  expect(said[5]).toBe('10m over: ship it. Done? /nudge cancel 4')
  expect(said.at(-1)).toBe('1h over: ship it')
  // A nudge that fires on a late tick still leaves room for the one five minutes before the time.
  const late = NOON + 10 * MINUTE + 15_000
  expect(afterFiring({ id: 5, ...when('by in 20m ship it') }, late)[0]?.due).toBeLessThan(NOON + 16 * MINUTE)
})

test('a deadline is close in its last quarter, and a list row names it and its next nudge', async () => {
  const n = { id: 1, ...when('by 16:00 ship it') }
  expect([isClose(n, at(14, 59)), isClose(n, at(15, 0)), isClose({ id: 2, text: 'x', due: NOON }, NOON)]).toEqual([false, true, false])
  expect(describe(n, NOON)).toBe('by 16:00 (in 4h), next nudge 14:00')
  expect(describe({ ...n, due: at(16, 20) }, at(16, 15))).toBe('by 16:00 (15m over), next nudge 16:20')
})

test('nextAt with days lands on a listed day, strictly after now', async () => {
  expect(nextAt('13:00', NOON, [2])).toBe(at(13, 0))
  expect(nextAt('12:00', NOON, [2])).toBe(at(12, 0, 7))
  expect(nextAt('13:00', NOON, [3])).toBe(at(13, 0, 1))
  expect(nextAt('12:00', NOON, [])).toBe(at(12, 0, 1))
})

test('nextAt is strictly after now', async () => {
  expect(nextAt('12:00', NOON)).toBe(at(12, 0, 1))
  expect(nextAt('12:01', NOON)).toBe(at(12, 1))
})

test('span reads short', async () => {
  expect(span(45_000)).toBe('45s')
  expect(span(20 * MINUTE)).toBe('20m')
  expect(span(65 * MINUTE)).toBe('1h 5m')
  expect(span(60 * MINUTE)).toBe('1h')
  expect(span(51 * 60 * MINUTE)).toBe('2d 3h')
})

test('bedtime wraps past midnight', async () => {
  expect(isBedtime(23, 23, 5)).toBe(true)
  expect(isBedtime(4, 23, 5)).toBe(true)
  expect(isBedtime(5, 23, 5)).toBe(false)
  expect(isBedtime(12, 23, 5)).toBe(false)
  expect(isBedtime(1, 0, 6)).toBe(true)
  expect(isBedtime(7, 0, 6)).toBe(false)
  expect(isBedtime(3, 4, 4)).toBe(false)
  expect([0, 9, 12, 23].map(hourLabel)).toEqual(['midnight', '9am', 'noon', '11pm'])
})

test('a text that starts like a connector keeps its first word', async () => {
  expect(when('in 10m android update').text).toBe('android update')
  expect(when("in 5m andrew's birthday").text).toBe("andrew's birthday")
  expect(when('in 1h and 5m call back').due).toBe(NOON + 65 * MINUTE)
})

test('a duration past a year is refused, and control characters and length are cleaned', async () => {
  expect(parseWhen(`in ${'9'.repeat(400)}d x`, NOON)).toMatch(/more than a year/)
  expect(parseWhen('every 400d x', NOON)).toMatch(/more than a year/)
  expect(when('in 5m \u001b[31mred\u0007 alert').text).toBe('[31mred alert')
  expect(when(`in 5m ${'a'.repeat(500)}`).text.length).toBe(200)
})
