import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { MINUTE } from '../hooks/schedule'

const TOOL = 'mcp__nudgewhen__nudge'

/** A store that refuses to write the keys `isBroken` names. */
function failingStore(on: On, entries: Record<string, unknown>, isBroken: (key: string) => boolean) {
  const store = new Map(Object.entries(entries))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => {
    if (isBroken(e.key)) throw new Error('store is full')
    store.set(e.key, e.value)
    return { value: undefined }
  })
}

/** Stands for the engine beneath the mod: a machine idle for `idleMs`, and a record of what the mod showed. */
function world(on: On, now: number, entries: Record<string, unknown> = {}, idleMs = 1000, session = () => 'session-a', isBroken?: (key: string) => boolean) {
  const clock = mock.clock(on, { now })
  if (isBroken) failingStore(on, entries, isBroken)
  else mock.store(on, entries)
  const shown = { toasts: [] as string[], notified: [] as string[], status: undefined as string | undefined }
  on('session.id', () => ({ value: session() }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__nudgewhen__${e.name}` } }))
  on('process.run', () => ({
    value: {
      exitCode: 0,
      stdout: `|   "HIDIdleTime" = ${idleMs * 1e6}\n`,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
    },
  }))
  on('ui.toast', (_, e) => {
    shown.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', (_, e) => {
    shown.notified.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } }
  })
  on('ui.status', (_, e) => {
    shown.status = e.text
    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {} }))
  return { clock, shown }
}

function nudge($: Engine, args: string) {
  return $.command.run({
    command: 'nudge',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })
}

function localAt(hour: number, minute = 0): number {
  return new Date(2026, 10, 10, hour, minute, 0, 0).getTime()
}

test('/nudge sets a nudge that fires on time, then lists empty', async ($, on) => {
  const { clock, shown } = world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const set = await nudge($, 'in 1m stretch')
  expect(set.text).toBe('Nudge #1 set for 12:01 (in 1m): stretch')

  await clock.advance(45_000)
  expect(shown.toasts).toEqual([])
  await clock.advance(30_000)
  expect(shown.toasts).toEqual(['nudge: stretch'])
  expect(shown.notified).toEqual(['stretch'])
  expect(shown.status).toBe('nudge: stretch')

  const list = await nudge($, 'list')
  expect(list.text).toMatch(/^No nudges set/)

  await clock.advance(11 * MINUTE)
  expect(shown.status).toBe(undefined)
})

test('a deadline nudges until it is cancelled', async ($, on) => {
  const { clock, shown } = world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect((await nudge($, 'by in 20m ship it')).text).toBe('Deadline #1 set: by 12:20 (in 20m), next nudge 12:10: ship it')

  await clock.advance(10 * MINUTE + 15_000)
  expect(shown.toasts).toEqual(['nudge: 10m left: ship it'])
  await clock.advance(10 * MINUTE)
  expect(shown.notified[1]).toMatch(/^Only 5m left: ship it/)
  expect(shown.notified.at(-1)).toMatch(/^Time's up: ship it/)
  await clock.advance(11 * MINUTE)
  expect(shown.notified.at(-1)).toMatch(/^1\dm over: ship it/)

  await nudge($, 'cancel 1')
  const count = shown.notified.length
  await clock.advance(30 * MINUTE)
  expect(shown.notified.length).toBe(count)
})

for (const reason of ['clear', 'resume'] as const) {
  test(`a nudge set before a ${reason} still fires`, async ($, on) => {
    const { clock, shown } = world(on, localAt(12))
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await nudge($, 'in 1m stretch')
    await $.session.end({ reason, sessionId: 'session-a', resume: { id: 'session-a' } })
    await clock.advance(75_000)
    expect(shown.toasts).toEqual(['nudge: stretch'])
  })
}

test('titles go with a /clear to the new session', async ($, on) => {
  let id = 'session-a'
  const { clock } = world(on, localAt(12), {}, 1000, () => id)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await nudge($, 'title role builder')
  await $.session.end({ reason: 'clear', sessionId: id, resume: { id } })
  id = 'session-b'
  await clock.advance(30_000)
  expect((await nudge($, 'title')).text).toMatch(/^Tab title: builder\./)
})

test('a nudge still fires when the titles cannot be carried over a /clear', async ($, on) => {
  let id = 'session-a'
  let isStoreBroken = false
  const { clock, shown } = world(on, localAt(12), {}, 1000, () => id, key => isStoreBroken && key === 'titles')
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await nudge($, 'title role builder')
  await nudge($, 'in 1m stretch')
  await $.session.end({ reason: 'clear', sessionId: id, resume: { id } })
  id = 'session-b'
  isStoreBroken = true
  await clock.advance(75_000)
  expect(shown.toasts).toEqual(['nudge: stretch'])
  isStoreBroken = false
  await clock.advance(30_000)
  expect((await nudge($, 'title')).text).toMatch(/^Tab title: builder\./)
})

test('a title command right after a /clear leaves the ended session its titles',async ($, on) => {
  let id = 'session-a'
  world(on, localAt(12), {}, 1000, () => id)
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await nudge($, 'title role builder')
  await $.session.end({ reason: 'clear', sessionId: id, resume: { id } })
  id = 'session-b'
  await nudge($, 'title clear')
  await $.session.end({ reason: 'resume', sessionId: id, resume: { id } })
  id = 'session-a'
  expect((await nudge($, 'title')).text).toMatch(/^Tab title: builder\./)
})

test('/nudge cancels by id and refuses an unknown one', async ($, on) => {
  world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })

  await nudge($, 'every 45m drink water')
  await nudge($, 'at 17:30 wrap up')
  const list = await nudge($, '')
  expect(list.text).toMatch(/#1 {2}every 45m, next 12:45 {2}drink water/)
  expect(list.text).toMatch(/#2 {2}17:30 \(in 5h 30m\) {2}wrap up/)

  expect((await nudge($, 'cancel #1')).text).toBe('Cancelled #1: drink water')
  expect((await nudge($, 'cancel 9')).text).toMatch(/^No nudge #9/)
  expect((await nudge($, 'cancel all')).text).toBe('Cancelled 1 nudge.')
})

test('ids keep counting after the nudges are gone', async ($, on) => {
  world(on, localAt(12), { nextId: 7 })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  expect((await nudge($, 'in 5m tea')).text).toMatch(/^Nudge #8 /)
})

test('the model sets and lists nudges through the tool', async ($, on) => {
  world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })

  const set = await $.tool.call({ tool: TOOL, when: 'in 20m', text: 'check the deploy' })
  expect(set.result).toBe('Nudge #1 set for 12:20 (in 20m): check the deploy')

  const list = await $.tool.call({ tool: TOOL })
  expect(list.result).toMatch(/#1 {2}12:20 \(in 20m\) {2}check the deploy/)

  const all = await $.tool.call({ tool: TOOL, cancel: 'all' })
  expect(all.result).toMatch(/^Only the person cancels every nudge/)

  const one = await $.tool.call({ tool: TOOL, cancel: '1' })
  expect(one.result).toBe('Cancelled #1: check the deploy')
})

test('an agent launch after a long sit gets one break prompt per half hour', async ($, on) => {
  const now = localAt(12)
  const sit = { sitStart: now - 40 * MINUTE, awayStart: null, updated: now }
  const { clock, shown } = world(on, now, { sit })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()

  await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' })
  await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' })
  expect(shown.toasts.length).toBe(1)
  expect(shown.toasts[0]).toMatch(/at the keyboard 40m/)

  await clock.advance(31 * MINUTE)
  await $.tool.call({ tool: 'Workflow', script: 'x' })
  expect(shown.toasts.length).toBe(2)
  expect(shown.toasts[1]).toMatch(/at the keyboard 71m/)
})

test('no break prompt once the sit reading goes stale', async ($, on) => {
  const now = localAt(12)
  const sit = { sitStart: now - 40 * MINUTE, awayStart: null, updated: now - 10 * MINUTE }
  const { shown } = world(on, now, { sit })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' })
  expect(shown.toasts).toEqual([])
})

test('the status line counts the sit and nudges at bedtime', async ($, on) => {
  const now = localAt(23, 30)
  const sit = { sitStart: now - 65 * MINUTE, awayStart: null, updated: now }
  const { clock, shown } = world(on, now, { sit })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(shown.status).toBe('sat 1h 5m · stand up  ·  past 11pm · time to wrap up')
})

test('a long idle is a break: the sit count clears', async ($, on) => {
  const now = localAt(12)
  const sit = { sitStart: now - 50 * MINUTE, awayStart: null, updated: now - 15_000 }
  const { clock, shown } = world(on, now, { sit }, 6 * MINUTE)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(shown.status).toBe(undefined)
  const report = await nudge($, 'report')
  expect(report.text).toMatch(/2026-11-10\s+0\s+44m\s+44m/)
})

test('concurrent adds get distinct ids', async ($, on) => {
  world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  const [a, b] = await Promise.all([nudge($, 'in 5m one'), nudge($, 'in 6m two')])
  expect(a.text).toMatch(/^Nudge #1 /)
  expect(b.text).toMatch(/^Nudge #2 /)
})

test('a session that does not hold the firing claim stays quiet', async ($, on) => {
  const now = localAt(12)
  const nudges = [{ id: 1, text: 'tea', due: now - 1000 }]
  const { clock, shown } = world(on, now, { nudges, owner: { id: 'session-b', at: now } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(shown.toasts).toEqual([])
})

test('/nudge forget clears the sitting log', async ($, on) => {
  world(on, localAt(12), { log: [['2026-11-10T10:00', 'sit', 40]] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: false })
  expect((await nudge($, 'report')).text).toMatch(/2026-11-10/)
  await nudge($, 'forget')
  expect((await nudge($, 'report')).text).toMatch(/^No sitting log/)
})

test('a status row past 2000 characters is cut, and /nudge list still reads every fired nudge in full', async ($, on) => {
  const now = localAt(23, 30)
  const sit = { sitStart: now - 65 * MINUTE, awayStart: null, updated: now }
  const { clock, shown } = world(on, now, { sit })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const texts = Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(97 + i)}${'x'.repeat(190)}`)
  for (const t of texts) await nudge($, `in 1m ${t}`)
  await clock.advance(90_000)
  expect((shown.status ?? '').length <= 2000).toBe(true)
  expect(shown.status).toMatch(/sat 1h 6m · stand up/)
  expect(shown.status).toMatch(/…/)
  expect(shown.status).toMatch(/\+\d+ more/)
  const list = await nudge($, 'list')
  for (const t of texts) expect((list.text ?? '').includes(t)).toBe(true)
})

test('/nudge list shows a fired nudge on one line', async ($, on) => {
  const { clock } = world(on, localAt(12))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await nudge($, 'in 1m stretch   and\tbreathe')
  await clock.advance(90_000)
  expect((await nudge($, 'list')).text).toContain('Fired:\n  stretch and breathe')
})
