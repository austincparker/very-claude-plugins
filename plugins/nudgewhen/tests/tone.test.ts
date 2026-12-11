import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { KINDS, STARTER, d20, fill, insultFor, insulted, kindForSource, render, parseLine, pickLine, readLines, readTone } from '../hooks/lines'
import type { Line } from '../hooks/lines'
import { MINUTE } from '../hooks/schedule'

// NUDGEWHEN_DICE fixes every draw; 0.5 rolls an 11 on the d20, which earns no insult, so line texts stay exact.
let diceValue = 0.5

const SERVER = 'plugin:nudgewhen:nudgewhen'

function localAt(hour: number, minute = 0, day = 10): number {
  return new Date(2026, 10, day, hour, minute, 0, 0).getTime()
}


const filled = (kind: keyof typeof STARTER, vars: { minutes?: number; text?: string }) => STARTER[kind].map(l => fill(l, vars))

test('tone is plain unless the setting is exactly vulgar', () => {
  expect(readTone(undefined)).toBe('plain')
  expect(readTone('')).toBe('plain')
  expect(readTone('rude')).toBe('plain')
  expect(readTone('vulgar')).toBe('vulgar')
  expect(readTone(' Vulgar ')).toBe('vulgar')
})

test('hosted sources map to the kinds register.ts labels them with', () => {
  expect(kindForSource('ci')).toBe('ci')
  expect(kindForSource('review_requested')).toBe('review')
  expect(kindForSource('review_submitted')).toBe('review')
  expect(kindForSource('pr_landed')).toBe('landed')
  expect(kindForSource('calendar')).toBe('any')
})

test('render appends the nudge text after a dash when a line has no {text}', () => {
  expect(render('move, you lump', { text: 'tea' })).toBe('move, you lump - tea')
  expect(render('move: {text}', { text: 'tea' })).toBe('move: tea')
  expect(render('{minutes} minutes on your ass', { minutes: 40 })).toBe('40 minutes on your ass')
})

test('fill puts the minutes and the text into a line and leaves other braces alone', () => {
  expect(fill('sat {minutes}m: {text} {x}', { minutes: 42, text: 'ci red' })).toBe('sat 42m: ci red {x}')
  expect(fill('{text}{text}', { text: 'a' })).toBe('aa')
  expect(fill('{minutes} min', {})).toBe('{minutes} min')
})

test('every kind has starter lines, each clean and within the limits', () => {
  for (const kind of KINDS) {
    const lines = STARTER[kind as keyof typeof STARTER] ?? []
    if (kind === 'any') expect(lines.length).toBeGreaterThan(0)
    else expect(lines.length).toBeGreaterThanOrEqual(3)
    for (const l of lines) {
      expect(l.length).toBeLessThanOrEqual(200)
      // eslint-disable-next-line no-control-regex
      expect(/[\u0000-\u001f]/.test(l)).toBe(false)
    }
  }
})

test('parseLine takes a kind and text, strips control characters, and refuses the rest', () => {
  expect(parseLine('ci the build is fucked: {text}')).toEqual({ kind: 'ci', text: 'the build is fucked: {text}' })
  expect(parseLine('ANY  hello\u001b[31m there')).toEqual({ kind: 'any', text: 'hello [31m there' })
  expect(typeof parseLine('nope some text')).toBe('string')
  for (const k of ['sit', 'bed', 'wake']) expect(parseLine(`${k} text`)).toBe('Sit, bed and wake lines are not kept: those show only in the status line.')
  expect(KINDS).toEqual(['break', 'reminder', 'ci', 'review', 'landed', 'any'])
  expect(typeof parseLine('ci')).toBe('string')
  expect(typeof parseLine('ci   ')).toBe('string')
  expect(typeof parseLine(`ci ${'x'.repeat(201)}`)).toBe('string')
  expect(parseLine(`ci ${'x'.repeat(200)}`)).toEqual({ kind: 'ci', text: 'x'.repeat(200) })
})

test('readLines keeps well-formed stored lines only, at most 200', () => {
  expect(readLines('x')).toEqual([])
  expect(readLines([{ kind: 'ci', text: 'a' }, { kind: 'zzz', text: 'b' }, { kind: 'sit', text: 5 }, null])).toEqual([{ kind: 'ci', text: 'a' }])
  const many = Array.from({ length: 300 }, (_, i) => ({ kind: 'any', text: `l${i}` }))
  expect(readLines(many).length).toBe(200)
})

test('pickLine prefers the kind, then any, then the starter set', () => {
  const mine: Line[] = [{ kind: 'ci', text: 'mine-ci' }, { kind: 'any', text: 'mine-any' }]
  expect(pickLine(mine, 'ci')).toBe('mine-ci')
  expect(pickLine(mine, 'landed')).toBe('mine-any')
  expect(STARTER.landed).toContain(pickLine([], 'landed'))
  expect(STARTER.ci).toContain(pickLine([{ kind: 'landed', text: 'z' }], 'ci'))
})
/** The engine beneath the mod: idle machine, recorded toasts, notifications and config writes, hosted polls on demand. */
function world(on: On, now: number, entries: Record<string, unknown> = {}, hostedNudges: unknown[] = [], configError?: string) {
  const clock = mock.clock(on, { now })
  mock.store(on, entries)
  const shown = {
    toasts: [] as string[],
    notified: [] as string[],
    status: undefined as string | undefined,
    config: [] as { key: string; value: unknown }[],
    polls: 0,
    calls: [] as string[],
  }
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
  on('env.get', (_, e) => ({ value: e.name === 'NUDGEWHEN_DICE' ? String(diceValue) : undefined }))
  on('config.set', (_, e) => {
    if (configError !== undefined) throw new Error(configError)
    shown.config.push({ key: e.key, value: e.value })
    return { value: e.value }
  })
  on('mcp.connect', () => ({ value: { isConnected: true, server: SERVER } }))
  on('mcp.call', (_, e) => {
    shown.calls.push(JSON.stringify(e))
    if (e.tool === 'poll_nudges') {
      shown.polls += 1
      const text = JSON.stringify({ nudges: hostedNudges })
      return { value: { content: [{ type: 'text', text }], isError: false } }
    }
    return { value: { content: [{ type: 'text', text: '{}' }], isError: false } }
  })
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

const start = ($: Engine, isInteractive = true) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive })

const hostedCi = (now: number) => [{ id: 'h1', source: 'ci', text: 'main is red', due: now }]

test('plain tone leaves every text as it was', async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, { nudges: [{ id: 1, text: 'tea', due: now - 1000 }], lines: [{ kind: 'any', text: 'ignored {text}' }] }, hostedCi(now))
  await start($)
  await clock.settle()
  await clock.advance(2 * MINUTE)
  expect(shown.toasts).toContain('nudge: tea')
  expect(shown.toasts).toContain('nudge (ci): main is red')
  expect(shown.notified).toContain('main is red')
})

test('vulgar tone says the user own line for the kind, filling the hosted text', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, { lines: [{ kind: 'ci', text: 'holy shit, {text}' }, { kind: 'any', text: 'whatever' }] }, hostedCi(now))
  await start($)
  await clock.settle()
  await clock.advance(2 * MINUTE)
  expect(shown.toasts).toEqual(['holy shit, main is red'])
  expect(shown.notified).toEqual(['holy shit, main is red'])
})

test('vulgar tone says a reminder line, and falls back to any without appending twice', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  const a = world(on, now, { lines: [{ kind: 'reminder', text: 'move, you lump: {text}' }], nudges: [{ id: 1, text: 'tea', due: now - 1000 }] })
  await start($)
  await a.clock.settle()
  expect(a.shown.toasts).toEqual(['move, you lump: tea'])
})

test('a vulgar line without {text} gets the reminder text appended', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  const b = world(on, now, { lines: [{ kind: 'any', text: 'move, you lump' }], nudges: [{ id: 1, text: 'tea', due: now - 1000 }] })
  await start($)
  await b.clock.settle()
  expect(b.shown.toasts).toEqual(['move, you lump - tea'])
})

test('vulgar tone with no lines uses the starter set for the kind', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, {}, hostedCi(now))
  await start($)
  await clock.settle()
  await clock.advance(2 * MINUTE)
  expect(shown.toasts.length).toBe(1)
  expect(filled('ci', { text: 'main is red' })).toContain(shown.toasts[0])
})

test('the agent-launch break toast fills the minutes from a break line', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, { sit: { sitStart: now - 40 * MINUTE, awayStart: null, updated: now }, lines: [{ kind: 'break', text: '{minutes} minutes on your ass' }] })
  await start($)
  await clock.settle()
  await $.tool.call({ tool: 'Agent', prompt: 'x', description: 'x' })
  expect(shown.toasts).toEqual(['40 minutes on your ass'])
})

test('the status entry and /nudge list keep plain wording under vulgar tone', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(23, 30)
  const { clock, shown } = world(on, now, { nudges: [{ id: 1, text: 'tea', due: now + 5 * MINUTE }], lines: [{ kind: 'any', text: 'go to fucking bed' }] })
  await start($)
  await clock.settle()
  expect(shown.status).toBe('past 11pm · time to wrap up')
  expect((await nudge($, 'list')).text).toMatch(/#1 .*tea/)
  expect(JSON.stringify(shown)).not.toMatch(/fucking/)
})

test('/nudge tone writes the setting and refuses anything else', async ($, on) => {
  const { shown } = world(on, localAt(12))
  await start($, false)
  expect((await nudge($, 'tone vulgar')).text).toBe('Tone is now vulgar.')
  expect((await nudge($, 'tone plain')).text).toBe('Tone is now plain.')
  expect(shown.config).toEqual([{ key: 'nudgewhen.tone', value: 'vulgar' }, { key: 'nudgewhen.tone', value: 'plain' }])
  shown.config.length = 0
  expect((await nudge($, 'tone rude')).text).toMatch(/Usage: \/nudge tone plain\|vulgar/)
  expect((await nudge($, 'tone')).text).toMatch(/Usage: \/nudge tone plain\|vulgar/)
  expect(shown.config).toEqual([])
})

test('/nudge tone vulgar takes effect at once', async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, { nudges: [{ id: 1, text: 'tea', due: now + 5 * MINUTE }], lines: [{ kind: 'reminder', text: 'fuck, {text}' }] })
  await start($)
  await clock.settle()
  await nudge($, 'tone vulgar')
  await clock.advance(6 * MINUTE)
  expect(shown.toasts).toEqual(['fuck, tea'])
})

test('/nudge line add, list and rm keep the lines in the store', async ($, on) => {
  const { shown } = world(on, localAt(12))
  await start($, false)
  expect((await nudge($, 'line add ci the build shat itself: {text}')).text).toBe('Added line #1 (ci).')
  expect((await nudge($, 'line add any get up, you lump')).text).toBe('Added line #2 (any).')
  expect((await nudge($, 'line list')).text).toBe('Lines:\n  #1  ci  the build shat itself: {text}\n  #2  any  get up, you lump')
  expect((await nudge($, 'line list ci')).text).toBe('Lines:\n  #1  ci  the build shat itself: {text}')
  expect((await nudge($, 'line list review')).text).toMatch(/No lines/)
  expect((await nudge($, 'line rm 1')).text).toBe('Removed line #1: the build shat itself: {text}')
  expect((await nudge($, 'line list')).text).toBe('Lines:\n  #1  any  get up, you lump')
  expect((await nudge($, 'line rm 9')).text).toMatch(/No line #9/)
  expect((await nudge($, 'line rm x')).text).toMatch(/Usage: \/nudge line rm <n>/)
  expect(shown.config).toEqual([])
})

test('/nudge line refuses a bad kind, empty text and long text, and stops at 200 lines', async ($, on) => {
  world(on, localAt(12), { lines: Array.from({ length: 200 }, (_, i) => ({ kind: 'any', text: `l${i}` })) })
  await start($, false)
  expect((await nudge($, 'line add any one more')).text).toMatch(/200 lines/)
  expect((await nudge($, 'line add nope text')).text).toMatch(/Usage: \/nudge line add/)
  expect((await nudge($, 'line add ci')).text).toMatch(/Usage: \/nudge line add/)
  expect((await nudge($, `line add ci ${'x'.repeat(201)}`)).text).toMatch(/200 characters/)
  expect((await nudge($, 'line')).text).toMatch(/Usage: \/nudge line/)
})

test('lines never leave the machine', async ($, on) => {
  const now = localAt(12)
  const { clock, shown } = world(on, now, {}, hostedCi(now))
  await start($)
  await nudge($, 'line add any secret-banter-xyz')
  await nudge($, 'tone vulgar')
  await clock.settle()
  await clock.advance(10 * MINUTE)
  // The poll and its ack ran, so the empty-list pass is ruled out.
  expect(shown.calls.length).toBeGreaterThan(0)
  expect(shown.calls.join('')).not.toMatch(/secret-banter-xyz/)
})

type Earned = { asshole: boolean; lard: boolean }
const NONE: Earned = { asshole: false, lard: false }
const LARD: Earned = { asshole: false, lard: true }
const ASS: Earned = { asshole: true, lard: false }
const BOTH: Earned = { asshole: true, lard: true }

const ENDINGS: [string, string, Earned, string][] = [
  ['ends in a period', 'Merged. Fuck yeah: fix login.', LARD, 'Merged. Fuck yeah: fix login, you fat lard.'],
  ['ends in an exclamation mark', 'Ship it!', LARD, 'Ship it, you fat lard.'],
  ['ends in a question mark', 'Seriously?', LARD, 'Seriously, you fat lard?'],
  ['ends in ?!', 'Seriously?!', LARD, 'Seriously, you fat lard?'],
  ['ends in !?', 'Seriously!?', LARD, 'Seriously, you fat lard?'],
  ['has no punctuation', 'Move', LARD, 'Move, you fat lard.'],
  ['has trailing spaces', 'Move.  ', LARD, 'Move, you fat lard.'],
  ['has a question and trailing spaces', 'Move?  ', LARD, 'Move, you fat lard?'],
  ['gets the opener', 'Merged. Fuck yeah: fix login.', ASS, 'Hey asshole, merged. Fuck yeah: fix login.'],
  ['gets both', 'Move.', BOTH, 'Hey asshole, move, you fat lard.'],
  ['earns nothing', 'Move.', NONE, 'Move.'],
]
for (const [name, line, earned, want] of ENDINGS) {
  test(`insulted: a line that ${name}`, () => {
    expect(insulted(line, earned)).toBe(want)
  })
}

const ROLLS: [number, number, Earned][] = [
  [0, 1, BOTH],
  [0.049, 1, BOTH],
  [0.05, 2, ASS],
  [0.1, 3, LARD],
  [0.15, 4, NONE],
  [0.5, 11, NONE],
  [0.9999, 20, NONE],
]
for (const [u, face, earned] of ROLLS) {
  test(`d20: a draw of ${u} rolls ${face}`, () => {
    expect(d20(u)).toBe(face)
    expect(insultFor(face)).toEqual(earned)
  })
}

test('only faces 1, 2 and 3 of the d20 earn an insult, and only a 1 earns both', () => {
  const earned = Array.from({ length: 20 }, (_, i) => insultFor(i + 1))
  expect(earned.filter(e => e.asshole || e.lard).length).toBe(3)
  expect(earned.filter(e => e.asshole && e.lard).length).toBe(1)
})

// The operator picked these; every other starter stays clean.
const VULGAR_STARTERS = ['Pipeline shit the bed: {text}']

test('no starter line swears except the ones picked', () => {
  for (const kind of KINDS) for (const l of STARTER[kind]) if (!VULGAR_STARTERS.includes(l)) expect(/asshole|lard|shit|fuck|damn|bastard|piss|dick|ass\b|pay attention/i.test(l)).toBe(false)
  expect(STARTER.ci).toContain('Pipeline shit the bed: {text}')
})

for (const [u, want] of [[0, 'Hey asshole, move, you lump: tea, you fat lard.'], [0.05, 'Hey asshole, move, you lump: tea.']] as const) {
  test(`vulgar tone on a draw of ${u} shows ${want}`, { options: { tone: 'vulgar' } }, async ($, on) => {
    const now = localAt(12)
    diceValue = u
    try {
      const { clock, shown } = world(on, now, { lines: [{ kind: 'reminder', text: 'move, you lump: {text}.' }], nudges: [{ id: 1, text: 'tea', due: now - 1000 }] })
      await start($)
      await clock.settle()
      expect(shown.toasts).toEqual([want])
    } finally {
      diceValue = 0.5
    }
  })
}

test('vulgar tone adds the fat lard ending when the draw is won', { options: { tone: 'vulgar' } }, async ($, on) => {
  const now = localAt(12)
  diceValue = 0.1
  try {
    const { clock, shown } = world(on, now, { lines: [{ kind: 'reminder', text: 'move, you lump: {text}.' }], nudges: [{ id: 1, text: 'tea', due: now - 1000 }] })
    await start($)
    await clock.settle()
    expect(shown.toasts).toEqual(['move, you lump: tea, you fat lard.'])
  } finally {
    diceValue = 0.5
  }
})

test('plain tone never adds the fat lard ending', async ($, on) => {
  const now = localAt(12)
  diceValue = 0.1
  try {
    const { clock, shown } = world(on, now, { nudges: [{ id: 1, text: 'tea', due: now - 1000 }] })
    await start($)
    await clock.settle()
    expect(shown.toasts).toEqual(['nudge: tea'])
  } finally {
    diceValue = 0.5
  }
})
