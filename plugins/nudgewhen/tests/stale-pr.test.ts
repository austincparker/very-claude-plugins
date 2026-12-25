import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { STALE_DAYS_MAX, parseStaleDays, readStaleDays } from '../hooks/controls'
import { MINUTE } from '../hooks/schedule'

const SERVER = 'plugin:nudgewhen:nudgewhen'

function localAt(hour: number, minute = 0, day = 10): number {
  return new Date(2026, 10, day, hour, minute, 0, 0).getTime()
}

// The stored setting: a whole number 0 to 365 is kept; anything else reads as off and is flagged.
const STORED: [string, unknown, { days: number; bad: boolean }][] = [
  ['absent', undefined, { days: 0, bad: false }],
  ['null', null, { days: 0, bad: false }],
  ['cleared field', '', { days: 0, bad: false }],
  ['zero is off', 0, { days: 0, bad: false }],
  ['one day', 1, { days: 1, bad: false }],
  ['a week', 7, { days: 7, bad: false }],
  ['the cap', STALE_DAYS_MAX, { days: 365, bad: false }],
  ['past the cap', 366, { days: 0, bad: true }],
  ['negative', -1, { days: 0, bad: true }],
  ['a fraction', 1.5, { days: 0, bad: true }],
  ['whole days as a string', '7', { days: 7, bad: false }],
  ['a word', 'week', { days: 0, bad: true }],
  ['a string past the cap', '366', { days: 0, bad: true }],
  ['a boolean', true, { days: 0, bad: true }],
  ['not finite', Number.NaN, { days: 0, bad: true }],
]

test('the stored stale_pr_days reads as whole days, 0 meaning off', () => {
  for (const [name, value, want] of STORED) expect({ name, got: readStaleDays(value) }).toEqual({ name, got: want })
})

// What `/nudge stale-pr <arg>` accepts: off, or a whole number 0 to 365.
const ARGS: [string, number | null][] = [
  ['off', 0],
  ['OFF', 0],
  ['0', 0],
  ['1', 1],
  ['14', 14],
  ['365', 365],
  ['366', null],
  ['-1', null],
  ['1.5', null],
  ['7d', null],
  ['seven', null],
  ['on', null],
  ['', null],
]

test('the stale-pr argument is off or a whole number of days up to the cap', () => {
  for (const [arg, want] of ARGS) expect({ arg, got: parseStaleDays(arg) }).toEqual({ arg, got: want })
})

/** The engine beneath the mod: an idle machine, recorded toasts and config writes. */
function world(on: On, now: number, configDeny?: string) {
  const clock = mock.clock(on, { now })
  mock.store(on, {})
  const shown = { toasts: [] as string[], config: [] as { key: string; value: unknown }[] }
  on('session.id', () => ({ value: 'session-a' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__nudgewhen__${e.name}` } }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: '|   "HIDIdleTime" = 1000000000\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  on('ui.toast', (_, e) => {
    shown.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {} }))
  on('config.set', (_, e) => {
    if (configDeny !== undefined) return { deny: configDeny }
    shown.config.push({ key: e.key, value: e.value })
    return { value: e.value }
  })
  on('mcp.connect', () => ({ value: { isConnected: true, server: SERVER } }))
  on('mcp.call', () => ({ value: { content: [{ type: 'text', text: '{"nudges":[]}' }], isError: false } }))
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

const start = ($: Engine, isInteractive = false) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive })

// Each row: the argument, the reply, and the number written to nudgewhen.stale_pr_days (undefined: nothing written).
const COMMANDS: [string, RegExp, number | undefined][] = [
  ['stale-pr', /^Stale PR nudge is off\. Turn it on with \/nudge stale-pr <days>/, undefined],
  ['stale-pr 14', /^Stale PR days is set to 14: a checker run outside the session reads it for an open PR with no commit or review for more than 14 days\. nudgewhen never merges or approves a PR\.$/, 14],
  ['stale-pr 1', /more than 1 day\./, 1],
  ['stale-pr off', /^Stale PR nudge is off\.$/, 0],
  ['stale-pr 0', /^Stale PR nudge is off\.$/, 0],
  ['stale-pr 366', /^Usage: \/nudge stale-pr <days>\|off \(a whole number from 0 to 365, or off\)\.$/, undefined],
  ['stale-pr 2.5', /^Usage: \/nudge stale-pr/, undefined],
  ['stale-pr soon', /^Usage: \/nudge stale-pr/, undefined],
]

test('/nudge stale-pr validates, then writes whole days through config.set', async ($, on) => {
  const { shown } = world(on, localAt(12))
  await start($)
  for (const [args, reply, written] of COMMANDS) {
    shown.config.length = 0
    expect({ args, text: (await nudge($, args)).text }).toEqual({ args, text: expect.stringMatching(reply) })
    expect({ args, config: shown.config }).toEqual({ args, config: written === undefined ? [] : [{ key: 'nudgewhen.stale_pr_days', value: written }] })
  }
})

test('/nudge stale-pr reads back the value it saved', async ($, on) => {
  world(on, localAt(12))
  await start($)
  await nudge($, 'stale-pr 10')
  expect((await nudge($, 'stale-pr')).text).toMatch(/^Stale PR days is set to 10: .*more than 10 days/)
})

test('/nudge stale-pr reads the configured value at start', { options: { stale_pr_days: 21 } }, async ($, on) => {
  world(on, localAt(12))
  await start($)
  expect((await nudge($, 'stale-pr')).text).toMatch(/set to 21: .*more than 21 days/)
})

test('a refused write says why and leaves the value alone', async ($, on) => {
  world(on, localAt(12), 'managed by policy')
  await start($)
  expect((await nudge($, 'stale-pr 5')).text).toMatch(/^Could not change stale_pr_days: managed by policy/)
  expect((await nudge($, 'stale-pr')).text).toMatch(/^Stale PR nudge is off\./)
})

test('a stored fraction reads as off and one toast says so', { options: { stale_pr_days: 2.5 } }, async ($, on) => {
  const { clock, shown } = world(on, localAt(12))
  await start($, true)
  await clock.settle()
  await clock.advance(2 * MINUTE)
  expect(shown.toasts.filter(t => /stale_pr_days/.test(t))).toEqual(['nudgewhen: stale_pr_days "2.5" is not valid; using the default (off).'])
  expect((await nudge($, 'stale-pr')).text).toMatch(/^Stale PR nudge is off\./)
})
