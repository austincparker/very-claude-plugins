import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Plugin, PluginTier } from 'claude-code/testing'

import { bar, byNeed, checkProgress, deadlineRow, doneBy, endedTask, fileFor, isShown, nextPace, readJob, roughly, row, timeLeft } from '../hooks/progress'
import type { Job } from '../hooks/progress'
import { MINUTE } from '../hooks/schedule'

const NOW = 1_800_000_000_000
const HOUR = 60 * MINUTE

const job = (over: Partial<Job> = {}): Job => ({
  id: 'a.json',
  title: 'Backup',
  state: 'running',
  ratio: 0.5,
  note: '',
  etaMs: null,
  startedAt: NOW - HOUR,
  writtenAt: NOW,
  pid: null,
  guesses: [],
  endedAt: null,
  ...over,
})

test('readJob takes a job and refuses anything else', () => {
  const read = (v: unknown) => readJob('a.json', typeof v === 'string' ? v : JSON.stringify(v), NOW)
  expect(read({ title: 'Backup', ratio: 0.5, started: (NOW - HOUR) / 1000 })).toEqual(job())
  expect(read({ title: 'A\u001b[31m\nB\u202e' })?.title).toBe('A [31m B')
  expect(read({ title: 'x', eta_s: 60 })?.etaMs).toBe(60_000)
  expect(read({ title: 'x', ratio: 7 })?.ratio).toBe(1)
  expect(read({ title: 'x', ratio: 'half' })?.ratio).toBe(null)
  expect(read({ title: 'x', eta_s: -1 })?.etaMs).toBe(-1000)
  expect(read({ title: 'x', pid: 4242 })?.pid).toBe(4242)
  for (const pid of [1, 0, -5, 2.5, '7']) expect(read({ title: 'x', pid })?.pid).toBe(null)
  for (const bad of ['[]', 'null', '3', {}, { title: ' ' }, { title: 'x', state: 'odd' }]) expect(read(bad)).toBe(null)
  for (const torn of ['', '{', '{"title":"x"']) expect(read(torn)).toBe(undefined)
})

test('bar fills in eighths of a cell and keeps its width', () => {
  expect(bar(0, 4)).toEqual(['', '░░░░'])
  expect(bar(0.5, 4)).toEqual(['██', '░░'])
  expect(bar(0.53125, 4)).toEqual(['██▏', '░'])
  expect(bar(1, 4)).toEqual(['████', ''])
  for (let i = 0; i <= 100; i++) expect(bar(i / 100, 24).join('').length).toBe(24)
})

test('time left comes from the job, else from its pace, which falls while it stands still', () => {
  expect(timeLeft(job({ etaMs: 10 * MINUTE, writtenAt: NOW - MINUTE }), undefined, NOW)).toBe(9 * MINUTE)
  const first = nextPace(job(), undefined, NOW)
  expect(Math.round((timeLeft(job(), first, NOW) ?? 0) / MINUTE)).toBe(60)
  const stalled = nextPace(job(), first, NOW + 10 * MINUTE)
  expect((timeLeft(job(), stalled, NOW) ?? 0) > 70 * MINUTE).toBe(true)
  const quick = nextPace(job({ ratio: 0.8 }), first, NOW + 10 * MINUTE)
  expect((quick?.perMs ?? 0) > (first?.perMs ?? 0)).toBe(true)
  const unknown = job({ startedAt: null })
  expect(timeLeft(unknown, nextPace(unknown, undefined, NOW), NOW)).toBe(null)
  expect(nextPace(job({ state: 'done' }), first, NOW)).toBe(undefined)
  expect(nextPace(job({ ratio: 0.1 }), first, NOW)?.ratio).toBe(0.1)
})

test('with no pace yet, the first progress sets it whole', () => {
  // A job at one percent a minute, read 15 seconds after each write.
  for (const [startedAt, from] of [
    [null, 0],
    [null, 0.5],
    [NOW, 0],
  ] as const) {
    const at = (ratio: number, writtenAt: number) => job({ startedAt, ratio, writtenAt })
    let pace = nextPace(at(from, NOW), undefined, NOW + 15_000)
    pace = nextPace(at(from, NOW), pace, NOW + 30_000)
    const moved = at(from + 0.01, NOW + MINUTE)
    pace = nextPace(moved, pace, NOW + MINUTE + 15_000)
    const minutes = (timeLeft(moved, pace, NOW + MINUTE) ?? 0) / MINUTE
    const expected = startedAt === null ? (0.99 - from) * 100 : 0.99 * 125
    expect(Math.round(minutes)).toBe(Math.round(expected))
  }
})

test('a job that waited is timed from when it went on', () => {
  // Three hours of waiting, then one percent a minute.
  const startedAt = NOW - 3 * HOUR
  // It goes on where it stood, or further than it last said.
  for (const [state, from, left] of [
    ['waiting', 0.2, 79],
    ['paused', 0.2, 79],
    ['waiting', 0.3, 69],
    ['paused', 0.3, 69],
  ] as const) {
    // The last idle reading is one tick before the first running one.
    const idle = nextPace(job({ state, ratio: 0.2, startedAt }), undefined, NOW)
    const went = job({ ratio: from, startedAt, writtenAt: NOW + 14_000 })
    const resumed = nextPace(went, idle, NOW + 15_000)
    expect(timeLeft(went, resumed, NOW + 15_000)).toBe(null)
    const moved = job({ ratio: from + 0.01, startedAt, writtenAt: went.writtenAt + MINUTE })
    const at = moved.writtenAt
    expect(Math.round((timeLeft(moved, nextPace(moved, resumed, at), at) ?? 0) / MINUTE)).toBe(left)
  }
})

test('only long jobs show, and finished ones leave', () => {
  const startedAt = NOW - 2 * MINUTE
  const late = NOW - 11 * MINUTE
  expect(isShown(job({ startedAt }), 3 * MINUTE, NOW)).toBe(false)
  expect(isShown(job({ startedAt }), 9 * MINUTE, NOW)).toBe(true)
  expect(isShown(job({ startedAt }), null, NOW)).toBe(true)
  expect(isShown(job({ state: 'done' }), null, NOW)).toBe(true)
  expect(isShown(job({ state: 'done', startedAt }), null, NOW)).toBe(false)
  expect(isShown(job({ state: 'done', writtenAt: late }), null, NOW)).toBe(false)
  expect(isShown(job({ state: 'failed', writtenAt: late }), null, NOW)).toBe(true)
  expect(isShown(job({ writtenAt: NOW - 24 * HOUR }), null, NOW)).toBe(false)
  // With no start of its own, time spent counts from when the job was first seen.
  expect(isShown(job({ startedAt: null }), 9 * MINUTE, NOW)).toBe(false)
  expect(isShown(job({ startedAt: null }), 9 * MINUTE, NOW, NOW - HOUR)).toBe(true)
})

test('row says what each state means', () => {
  const says = (j: Job, left: number | null) => {
    const r = row(j, left, NOW)
    return [r.percent, r.note, r.right, r.tone]
  }
  expect(says(job(), 130 * MINUTE)).toEqual(['50%', '', '2h 10m left', 'live'])
  expect(says(job({ ratio: 0.29, note: 'hidden by the bar' }), HOUR)).toEqual(['29%', '', '1h left', 'live'])
  expect(says(job({ ratio: null, note: 'finding changes' }), null)).toEqual(['', 'finding changes', '', 'live'])
  expect(says(job({ writtenAt: NOW - 12 * MINUTE }), HOUR)).toEqual(['50%', '', 'no news 12m', 'quiet'])
  expect(says(job({ state: 'waiting', ratio: 0, note: 'after the check' }), null)).toEqual(['0%', 'after the check', 'waiting', 'quiet'])
  expect(says(job({ state: 'done' }), null)).toEqual(['100%', '', 'done', 'done'])
  expect(says(job({ state: 'failed' }), null)).toEqual(['50%', '', 'failed', 'failed'])
  expect(says(job({ state: 'failed', ratio: null, note: 'disk full' }), null)).toEqual(['', 'disk full', 'failed', 'failed'])
  expect(says(job({ ratio: null, note: 'mounting', writtenAt: NOW - 12 * MINUTE }), null)).toEqual(['', 'mounting', 'no news 12m', 'quiet'])
})

test('an estimate counts down and fills the bar until a new one or the end', () => {
  // Told an hour, ten minutes after it started, and nothing since.
  const told = job({ ratio: null, etaMs: HOUR, startedAt: NOW - 10 * MINUTE })
  const says = (after: number, j = told) => {
    const now = NOW + after
    const r = row(j, timeLeft(j, undefined, now), now)
    return [r.percent, r.right, r.tone]
  }
  expect(says(0)).toEqual(['~14%', '1h left', 'live'])
  expect(says(30 * MINUTE)).toEqual(['~57%', '30m left', 'live'])
  expect(says(HOUR)).toEqual(['~99%', '<1m left', 'live'])
  expect(says(HOUR + 25 * MINUTE)).toEqual(['~99%', '25m over', 'live'])
  expect(says(0, job({ etaMs: HOUR }))).toEqual(['50%', '1h left', 'live'])
  expect(says(30 * MINUTE, job({ etaMs: HOUR }))).toEqual(['~75%', '30m left', 'live'])
  expect(says(HOUR, job({ etaMs: HOUR, ratio: 1 }))).toEqual(['100%', '<1m left', 'live'])
  // A script past its estimate writes a time left below zero.
  expect(says(0, job({ ratio: null, etaMs: -5 * MINUTE }))).toEqual(['~99%', '5m over', 'live'])
  // A measured ratio stands past the estimate.
  expect(says(0, job({ ratio: 0.3, etaMs: -MINUTE }))).toEqual(['30%', '1m over', 'live'])
  // Past its estimate with no start, a job shows at once; written just now, however far over, it stays.
  expect(isShown(job({ startedAt: null, etaMs: -5 * MINUTE }), -5 * MINUTE, NOW)).toBe(true)
  expect(isShown(job({ etaMs: -25 * HOUR }), -25 * HOUR, NOW)).toBe(true)
  expect(doneBy(job({ ratio: null, etaMs: 0, startedAt: NOW }), NOW)).toEqual({ ratio: 0.99, isGuess: true })
  expect(doneBy(job({ ratio: null, etaMs: HOUR, startedAt: null }), NOW, NOW - HOUR).ratio).toBe(0.5)
  expect(doneBy(job({ ratio: null, etaMs: HOUR, state: 'waiting' }), NOW).ratio).toBe(null)
  // Two days are told: a day of silence does not end it, a day past them does.
  const long = job({ etaMs: 48 * HOUR })
  expect(isShown(long, 18 * HOUR, NOW + 30 * HOUR)).toBe(true)
  expect(isShown(long, -24 * HOUR, NOW + 72 * HOUR)).toBe(false)
})

test('set_progress takes a title and an estimate, and says what is missing', () => {
  expect(checkProgress({ title: 'Upload', minutes_left: 90, percent: 25, pid: 4242, task_id: 'b1' })).toEqual({
    title: 'Upload',
    task: 'b1',
    body: { title: 'Upload', state: 'running', eta_s: 5400, ratio: 0.25, pid: 4242 },
  })
  expect(checkProgress({ title: 'Upload', state: 'done' })).toEqual({ title: 'Upload', task: '', body: { title: 'Upload', state: 'done' } })
  for (const bad of [{}, { title: 'x' }, { title: 'x', minutes_left: -1 }, { title: 'x', minutes_left: '5' }, { title: 'x', state: 'odd' }]) {
    expect('refusal' in checkProgress(bad)).toBe(true)
  }
  expect(fileFor('../Photo backup: B2', 'ab-cd/12')).toMatch(/^claude-abcd12--photo-backup-b2-[0-9a-z]+\.json$/)
  // Titles that differ only past the slug, or in punctuation, keep files of their own.
  for (const [a, b] of [['C build', 'C++ build'], [`${'x'.repeat(50)} one`, `${'x'.repeat(50)} two`]] as const) {
    expect(fileFor(a, 's') === fileFor(b, 's')).toBe(false)
  }
})

test('a notification that a task ended names the task and how', () => {
  const says = (status: string) => endedTask(`<task-notification>\n<task-id>b1</task-id>\n<status>${status}</status>\n</task-notification>`)
  expect(says('completed')).toEqual({ task: 'b1', state: 'done' })
  expect(says('failed')).toEqual({ task: 'b1', state: 'failed' })
  expect(says('killed')).toEqual({ task: 'b1', state: 'stopped' })
  expect(says('running')).toBe(null)
  expect(endedTask('<task-id>b1</task-id>')).toBe(null)
})

test('a job that is moving comes before one that is over', () => {
  const states = ['done', 'waiting', 'running', 'failed'] as const
  const rows = states.map(state => row(job({ id: state, state }), null, NOW))
  expect(byNeed(rows).map(r => r.id)).toEqual(['running', 'failed', 'waiting', 'done'])
})

test('a deadline in its last day is a row that turns close, then over', () => {
  const n = { id: 3, text: 'Ship it', due: NOW, by: NOW + 4 * HOUR, setAt: NOW }
  const seen = (now: number) => {
    const r = deadlineRow(n, now)
    return r && [r.title, r.ratio, r.right, r.tone]
  }
  expect(seen(NOW)).toEqual(['Ship it', 0, '4h left', 'live'])
  expect(seen(NOW + 3 * HOUR)).toEqual(['Ship it', 0.75, '1h left', 'soon'])
  expect(seen(NOW + 4 * HOUR + 5 * MINUTE)).toEqual(['Ship it', 1, '5m over', 'failed'])
  expect(seen(NOW - 21 * HOUR)).toBe(null)
  expect(deadlineRow({ id: 1, text: 'x', due: NOW }, NOW)).toBe(null)
})

test('roughly rounds to what an estimate can claim', () => {
  expect([20_000, 90_000, 134 * MINUTE, 659 * MINUTE].map(roughly)).toEqual(['<1m', '2m', '2h 10m', '11h'])
})

const site = (props: { floatRows?: number; floatColumns?: number } = {}) =>
  ({
    plugin: 'nudgewhen',
    component: 'BesidePrompt',
    surface: 'terminal',
    props: { maxColumns: 20, floatRows: 8, floatColumns: 40, isWorking: false, view: {}, ...props },
  }) as const

const PHOTOS = JSON.stringify({ title: 'Photo backup', ratio: 0.5, started: (NOW - HOUR) / 1000 })
const other = (title: string, note = '') => JSON.stringify({ title, note })

/** Stands in for the engine: the progress folder holds `files`, and `redraws` counts the redraws asked for. */
function engine(on: On, files: Record<string, string>, stored: Record<string, unknown> = {}) {
  const folder = { files, alive: [] as number[], redraws: 0, lists: 0, writtenAt: NOW, isListable: true, hold: undefined as Promise<void> | undefined, session: 'session-a' }
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, stored)
  mock.env(on, { HOME: '/h' })
  on('fs.exists', (_, e) => ({ value: e.path === '/h/.claude/nudgewhen/progress' }))
  on('fs.list', () => {
    folder.lists++
    if (!folder.isListable) throw new Error('fs.list failed: EIO')
    return {
      value: Object.entries(folder.files).map(([name, text]) => ({ name, kind: 'file' as const, size: text.length, mtimeMs: folder.writtenAt, isLink: false })),
    }
  })
  on('fs.read', async (_, e) => {
    await folder.hold
    return { value: folder.files[e.path.slice(e.path.lastIndexOf('/') + 1)] ?? '' }
  })
  on('session.id', () => ({ value: folder.session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId, resume: e.resume }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('fs.write', (_, e) => {
    folder.files = { ...folder.files, [e.path.slice(e.path.lastIndexOf('/') + 1)]: e.text }
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('tool.call', { tool: 'TaskStop' }, (_, e) => ({ result: { message: 'stopped', task_id: e.task_id ?? '', task_type: 'local_bash' } }))
  on('process.run', (_, e) => {
    const asked = e.argv[0] === 'ps' ? (e.argv.at(-1) ?? '').split(',').map(Number) : []
    // As `ps` on macOS: one id past its range fails the whole call.
    const stderr = asked.some(p => p > 99_999) ? 'ps: process id too large' : ''
    const stdout = stderr === '' ? folder.alive.filter(p => asked.includes(p)).join('\n') : ''
    return { value: { exitCode: stdout === '' ? 1 : 0, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.invalidate', () => {
    folder.redraws++
    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  return { clock, folder }
}

test('the box draws the files in the folder, and nothing without room or jobs', async ($, on) => {
  const { clock, folder } = engine(on, {
    'a.json': PHOTOS,
    'b.txt': other('Other kind'),
    '.c.json': other('Hidden'),
    'd.json': other('Too big') + ' '.repeat(4096),
    'e.json': 'torn {',
  })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)

  const ui = await $.ui.mount(site())
  expect((await ui.find({ type: 'Text', text: /Photo backup/ }))?.text).toBe('Photo backup')
  expect((await ui.find({ type: 'Text', text: /50%/ }))?.text).toBe('50%')
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toBe('1h left')
  expect(await ui.find({ type: 'Text', text: /Other kind|Hidden|Too big/ })).toBeUndefined()
  await ui.unmount()

  const drawn = folder.redraws
  expect(drawn > 0).toBe(true)
  await clock.advance(15_000)
  expect(folder.redraws).toBe(drawn)

  folder.files = { 'a.json': PHOTOS.slice(0, 20) }
  await clock.advance(15_000)
  const torn = await $.ui.mount(site())
  expect((await torn.find({ type: 'Text', text: /Photo backup/ }))?.text).toBe('Photo backup')
  await torn.unmount()

  folder.files = Object.fromEntries([1, 2, 3, 4, 5].map(n => [`${n}.json`, other(`Job ${n}`)]))
  await clock.advance(15_000)
  const many = await $.ui.mount(site())
  expect(folder.redraws > drawn).toBe(true)
  expect(await many.find({ type: 'Text', text: /Job 2/ })).toBeDefined()
  expect(await many.find({ type: 'Text', text: /Job 5/ })).toBeUndefined()
  expect((await many.find({ type: 'Text', text: /more/ }))?.text).toBe('+3 more')
  await many.unmount()

  // Four rows hold one job and the border, with none to spare for the count of the others.
  const tight = await $.ui.mount(site({ floatRows: 4 }))
  expect(await tight.find({ type: 'Text', text: /Job 1/ })).toBeDefined()
  expect(await tight.find({ type: 'Text', text: /Job 2|more/ })).toBeUndefined()
  await tight.unmount()

  for (const small of [{ floatRows: 0 }, { floatColumns: 39 }]) {
    const none = await $.ui.mount(site(small))
    expect((await none.find({ type: 'Text' }))?.text).toBe('engine')
    await none.unmount()
  }

  // A /clear or a resume keeps the process running with no session.start, so the folder is still read.
  for (const reason of ['clear', 'resume'] as const) {
    await $.session.end({ reason, sessionId: 'session-a', resume: { id: 'session-a' } })
    folder.files = { 'd.json': JSON.stringify({ title: `Build after ${reason}`, state: 'failed' }) }
    await clock.advance(15_000)
    const after = await $.ui.mount(site())
    expect((await after.find({ type: 'Text', text: /Build after/ }))?.text).toBe(`Build after ${reason}`)
    expect(await after.find({ type: 'Text', text: /working/ })).toBeUndefined()
    await after.unmount()
  }

  folder.files = {}
  await clock.advance(15_000)
  const empty = await $.ui.mount(site())
  expect((await empty.find({ type: 'Text' }))?.text).toBe('engine')
  await empty.unmount()
})

/** Another plugin, whose box holds the top five rows and which tells every other cell of the rows under it. */
const corner = (tier: PluginTier): Plugin => ({
  name: 'corner',
  tier,
  register(on) {
    on('ui.render', { component: 'BesidePrompt', plugin: '*' }, ($, e, next) => {
      const bottom = e.props.floatRows - 5
      if (e.plugin !== 'corner') return next({ ...e, props: { ...e.props, floatRows: bottom } })
      const { Box } = $.ui.resolve(e)
      return (
        <Box width={0}>
          <Box position="absolute" anchor="above" right={0} bottom={bottom} width={40} height={5} />
        </Box>
      )
    })
  },
})

for (const [where, plugins, held] of [
  ['the corner', [], 0],
  ['the rows under a box from the prepend tier', [corner('prepend')], 5],
  ['the rows under a box from the append tier', [corner('append')], 5],
] as const) {
  test(`the box takes the top of ${where}`, { plugins }, async ($, on) => {
    const { clock, folder } = engine(on, {})
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    // Two jobs take six rows, one and the count of the other five, one alone four.
    // With fewer, each job has a line, and the last line ends with the count of the others.
    for (const [left, jobs, height, count] of [
      [25, 2, 6, undefined],
      [6, 2, 6, undefined],
      [5, 2, 5, '+1 more'],
      [4, 2, 4, undefined],
      [3, 3, 3, undefined],
      [3, 2, 2, undefined],
      [2, 3, 2, '+1'],
      [1, 3, 1, '+2'],
      [1, 1, 1, undefined],
      [0, 1, undefined, undefined],
    ] as const) {
      folder.files = Object.fromEntries([1, 2, 3].slice(0, jobs).map(n => [`${n}.json`, other(`Job ${n}`)]))
      await clock.advance(15_000)
      const ui = await $.ui.mount(site({ floatRows: left + held }))
      const box = (await ui.findAll({ type: 'Box', text: /Job/ })).find(b => b.props.position === 'absolute')?.props
      expect(box && [box.bottom, box.height]).toEqual(height && [left - height, height])
      expect((await ui.find({ type: 'Text', text: /^\+/ }))?.text).toBe(count)
      await ui.unmount()
    }
  })
}

test('with little room, a close deadline and a running job come before far-off deadlines', async ($, on) => {
  const by = (id: number, text: string, left: number) => ({ id, text, due: NOW + left, by: NOW + left, setAt: NOW - HOUR })
  const nudges = [by(1, 'Far one', 20 * HOUR), by(2, 'Far two', 21 * HOUR), by(3, 'Near', 5 * MINUTE)]
  const { clock } = engine(on, { 'a.json': PHOTOS }, { nudges })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  const ui = await $.ui.mount(site())
  expect(await ui.find({ type: 'Text', text: /Near/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Photo backup/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Far/ })).toBeUndefined()
  await ui.unmount()
  // Three rows hold a line each, whose spaces are hard: with no border, the transcript shows through plain ones.
  const lines = await $.ui.mount(site({ floatRows: 3 }))
  expect((await lines.findAll({ type: 'Text', text: /[A-Z\d]/ })).map(t => t.text)).toEqual(
    ['Near', '5m left', 'Photo backup', '50%', '1h left', 'Far one', '20h left', '+1'].map(t => t.replaceAll(' ', '\u00a0')),
  )
  await lines.unmount()
  const reply = await $.command.run({ command: 'nudge', args: 'cancel 3', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })
  expect(reply.text).toBe('Cancelled #3: Near')
  await clock.advance(100)
  const after = await $.ui.mount(site())
  expect(await after.find({ type: 'Text', text: /Near/ })).toBeUndefined()
  await after.unmount()
})

test('a long job with no start keeps its bar to the end', async ($, on) => {
  const { clock } = engine(on, { 'a.json': JSON.stringify({ title: 'Upload', eta_s: 3600 }) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(55 * MINUTE)
  const ui = await $.ui.mount(site())
  expect((await ui.find({ type: 'Text', text: /Upload/ }))?.text).toBe('Upload')
  await ui.unmount()
})

test('a file with no usable job drops its bar, and a folder that cannot be listed keeps them', async ($, on) => {
  const { clock, folder } = engine(on, { 'a.json': PHOTOS })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  folder.isListable = false
  await clock.advance(15_000)
  const kept = await $.ui.mount(site())
  expect((await kept.find({ type: 'Text' }))?.text).toBe('Photo backup')
  await kept.unmount()
  folder.isListable = true
  folder.files = { 'a.json': JSON.stringify({ title: 'Photo backup', state: 'complete' }) }
  await clock.advance(15_000)
  const dropped = await $.ui.mount(site())
  expect((await dropped.find({ type: 'Text' }))?.text).toBe('engine')
  await dropped.unmount()
})

test('a job with no news says so, and goes on when it writes again', async ($, on) => {
  const { clock, folder } = engine(on, { 'a.json': PHOTOS })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(6 * MINUTE)
  const quiet = await $.ui.mount(site())
  expect((await quiet.find({ type: 'Text', text: /news/ }))?.text).toBe('no news 6m')
  await quiet.unmount()
  folder.writtenAt = NOW + 6 * MINUTE
  await clock.advance(15_000)
  const back = await $.ui.mount(site())
  expect(await back.find({ type: 'Text', text: /left/ })).toBeDefined()
  await back.unmount()
})

test('the end of the session stops the reading, one under way included', async ($, on) => {
  const { clock, folder } = engine(on, { 'a.json': PHOTOS })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  let release = () => {}
  folder.hold = new Promise<void>(done => (release = done))
  await clock.advance(15_000)
  const lists = folder.lists
  await clock.advance(15_000)
  expect(folder.lists).toBe(lists)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-a', resume: { id: 'session-a' } })
  release()
  await clock.advance(MINUTE)
  expect(folder.lists).toBe(lists)
  const ended = await $.ui.mount(site())
  expect((await ended.find({ type: 'Text' }))?.text).toBe('engine')
  await ended.unmount()
})

test('a bar Claude set counts down by itself and ends when its job does', async ($, on) => {
  const { clock, folder } = engine(on, {})
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const set = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__nudgewhen__set_progress', ...input } as never)
  const saved = (title: string) => JSON.parse(folder.files[fileFor(title, 'session-a')] ?? '{}') as Record<string, unknown>
  const notify = (id: string, status: string) =>
    $.prompt.submit({ text: `<task-notification><task-id>${id}</task-id><status>${status}</status></task-notification>`, origin: { kind: 'task-notification' } } as never)

  await set({ title: 'Upload', minutes_left: 60, task_id: 'b1' })
  await clock.advance(20 * MINUTE)
  const ui = await $.ui.mount(site())
  expect((await ui.find({ type: 'Text', text: /left/ }))?.text).toBe('40m left')
  expect((await ui.find({ type: 'Text', text: /%/ }))?.text).toBe('~33%')
  await ui.unmount()

  // A new estimate keeps the start and the task.
  await set({ title: 'Upload', minutes_left: 90 })
  expect(saved('Upload')).toEqual({
    title: 'Upload',
    state: 'running',
    eta_s: 5400,
    started: NOW / 1000,
    guesses: [
      [NOW / 1000, 3600],
      [NOW / 1000 + 1200, 5400],
    ],
    task: 'b1',
    session: 'session-a',
  })
  await notify('another', 'completed')
  expect(saved('Upload').state).toBe('running')
  await notify('b1', 'completed')
  const ended = { title: 'Upload', state: 'done', started: NOW / 1000, ended: NOW / 1000 + 1200 }
  expect(saved('Upload')).toMatchObject(ended)
  expect(saved('Upload').guesses).toHaveLength(2)

  // Told how it ended later on, a job keeps its times and its guesses; the next one of that name starts over.
  await clock.advance(MINUTE)
  expect((await set({ title: 'Upload', state: 'failed' })).result).toBe('The bar for "Upload" says failed. It took 20m; the first guess was 1h.')
  expect(saved('Upload')).toMatchObject({ ...ended, state: 'failed' })
  await set({ title: 'Upload', minutes_left: 5 })
  expect(saved('Upload')).toMatchObject({ started: NOW / 1000 + 1260, guesses: [[NOW / 1000 + 1260, 300]] })

  await set({ title: 'Build', minutes_left: 60, task_id: 'b2' })
  await $.tool.call({ tool: 'TaskStop', task_id: 'b2' })
  expect(saved('Build').state).toBe('stopped')

  await set({ title: 'Index', minutes_left: 60, task_id: 'b3' })
  await set({ title: 'Mirror', minutes_left: 60, pid: 4242 })
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-a', resume: { id: 'session-a' } })
  expect(saved('Index').state).toBe('stopped')
  expect(saved('Mirror').state).toBe('running')
})

test('a bar keeps its percent and its file, and changes hands with its owner', async ($, on) => {
  // A task bar on disk that this run of the plugin did not set, as after a reload.
  const held = JSON.stringify({ title: 'Old', eta_s: 3600, started: NOW / 1000, task: 'b9', session: 'session-z' })
  const { folder } = engine(on, { 'claude-old.json': held })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const set = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__nudgewhen__set_progress', ...input } as never)
  const saved = (name: string) => JSON.parse(folder.files[name] ?? '{}') as Record<string, unknown>
  const upload = fileFor('Upload', 'session-a')

  await set({ title: 'Upload', minutes_left: 60, percent: 80, task_id: 'b1' })
  await set({ title: 'Upload', state: 'paused' })
  expect(saved(upload).ratio).toBe(0.8)

  // The same task under a new title moves the same bar; a pid takes it from the task.
  await set({ title: 'Upload again', minutes_left: 60, task_id: 'b1' })
  expect(saved(upload).title).toBe('Upload again')
  await set({ title: 'Upload again', minutes_left: 60, pid: 4242 })
  await $.tool.call({ tool: 'TaskStop', task_id: 'b1' })
  expect(saved(upload).state).toBe('running')

  // A task takes it from the process, whose end then says nothing of the job.
  await set({ title: 'Upload again', minutes_left: 60, task_id: 'b5' })
  expect(saved(upload).pid).toBeUndefined()
  expect(saved(upload).task).toBe('b5')

  await $.tool.call({ tool: 'TaskStop', task_id: 'b9' })
  expect(saved('claude-old.json').state).toBe('stopped')

  // A new run under an ended bar's title has no owner until it names one.
  await set({ title: 'Sync', minutes_left: 60, task_id: 'b4' })
  await set({ title: 'Sync', state: 'done' })
  const again = await set({ title: 'Sync', minutes_left: 60 })
  expect(again.result).toMatch(/cannot see the job end/)
  await $.tool.call({ tool: 'TaskStop', task_id: 'b4' })
  expect(saved(fileFor('Sync', 'session-a')).state).toBe('running')
})

test('a new estimate without a percent keeps the bar where the clock moved it', async ($, on) => {
  const { clock, folder } = engine(on, {})
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const set = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__nudgewhen__set_progress', ...input } as never)
  const saved = () => JSON.parse(folder.files[fileFor('Upload', 'session-a')] ?? '{}') as Record<string, unknown>

  await set({ title: 'Upload', minutes_left: 60, percent: 10 })
  await clock.advance(30 * MINUTE)
  await set({ title: 'Upload', minutes_left: 60 })
  expect(saved().guessed).toBe(true)
  expect(Math.round(Number(saved().ratio) * 100)).toBe(55)

  await set({ title: 'Upload', minutes_left: 60, percent: 20 })
  expect(saved().ratio).toBe(0.2)
  expect(saved().guessed).toBeUndefined()

  // Past its time, a reported percent stays and a guessed one is left to the time spent.
  const later = async (minutes: number) => {
    // As if the file was written this long before the clock's time.
    folder.writtenAt = NOW + (30 - minutes) * MINUTE
    await set({ title: 'Upload', minutes_left: 60 })
  }
  await later(70)
  expect(saved().ratio).toBe(0.2)
  await later(30)
  expect(saved().guessed).toBe(true)
  await later(70)
  expect(saved().ratio).toBeUndefined()
})

test('a title a bar has left starts a bar of its own, as does one set before a resume', async ($, on) => {
  const { clock, folder } = engine(on, {})
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const set = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__nudgewhen__set_progress', ...input } as never)
  const saved = (name: string) => JSON.parse(folder.files[name] ?? '{}') as Record<string, unknown>
  const upload = fileFor('Upload', 'session-a')
  // Lets the first tick end before the test does.
  await clock.advance(15_000)

  await Promise.all([set({ title: 'Upload', minutes_left: 60, task_id: 'b1' }), set({ title: 'Verify', minutes_left: 60, task_id: 'b1' })])
  expect(Object.keys(folder.files)).toEqual([upload])
  await set({ title: 'Upload', minutes_left: 60, pid: 4242 })
  expect([saved(upload).title, saved(upload).task]).toEqual(['Verify', 'b1'])
  expect(saved(upload.replace('.json', '-2.json')).pid).toBe(4242)

  await $.session.end({ reason: 'resume', sessionId: 'session-a', resume: { id: 'session-b' } })
  folder.session = 'session-b'
  await set({ title: 'Verify', minutes_left: 60 })
  expect(saved(fileFor('Verify', 'session-b')).task).toBeUndefined()
  expect(saved(upload).task).toBe('b1')

  // Back in the first conversation, each title finds its own bar again, the renamed and the numbered one too.
  await $.session.end({ reason: 'resume', sessionId: 'session-b', resume: { id: 'session-a' } })
  folder.session = 'session-a'
  const files = Object.keys(folder.files).length
  await set({ title: 'Upload', minutes_left: 30 })
  await set({ title: 'Verify', minutes_left: 30 })
  expect(Object.keys(folder.files).length).toBe(files)
  expect(saved(upload.replace('.json', '-2.json')).eta_s).toBe(1800)
  expect([saved(upload).title, saved(upload).eta_s]).toEqual(['Verify', 1800])
})

test('a reload finds a renamed bar, and no new title writes over a running one', async ($, on) => {
  const upload = fileFor('Upload', 'session-a')
  const running = (title: string) => JSON.stringify({ title, eta_s: 3600, pid: 4242 })
  // Two running bars share a title, so only the newer one answers to it.
  const { clock, folder } = engine(on, { [upload]: running('Verify'), [fileFor('Verify', 'session-a')]: running('Verify') })
  folder.alive = [4242]
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const set = (title: string) => $.tool.call({ tool: 'mcp__nudgewhen__set_progress', title, minutes_left: 30 } as never)
  // Lets the first tick end before the test does.
  await clock.advance(15_000)
  await set('Verify')
  await set('Upload')
  const titles = Object.values(folder.files).map(text => (JSON.parse(text) as { title: string }).title)
  expect(titles.sort()).toEqual(['Upload', 'Verify', 'Verify'])
})

test('a reload after a /clear finds the bars set before it', async ($, on) => {
  const task = JSON.stringify({ title: 'Index', eta_s: 3600, started: NOW / 1000, task: 'b1', session: 'session-z' })
  const bare = fileFor('Mirror', 'session-z')
  const { clock, folder } = engine(on, { 'claude-task.json': task, [bare]: JSON.stringify({ title: 'Mirror', eta_s: 3600 }) }, { barSessions: { 'session-a': ['session-z'] } })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  await $.tool.call({ tool: 'mcp__nudgewhen__set_progress', title: 'Mirror', minutes_left: 30 } as never)
  expect(Object.keys(folder.files).sort()).toEqual([bare, 'claude-task.json'].sort())
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-a', resume: { id: 'session-a' } })
  expect((JSON.parse(folder.files['claude-task.json'] ?? '{}') as { state?: string }).state).toBe('stopped')
})

test('a process Claude named that ends is written down, with its end only when it was seen running', async ($, on) => {
  const file = (title: string, pid: number) => JSON.stringify({ title, eta_s: 3600, started: (NOW - HOUR) / 1000, pid, guesses: [[(NOW - HOUR) / 1000, 7200]] })
  const { clock, folder } = engine(on, { 'claude-a.json': file('Upload', 4242), 'claude-b.json': file('Build', 4243), 'own.json': file('Index', 4244) })
  const own = folder.files['own.json']
  folder.alive = [4242]
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(30_000)
  folder.alive = []
  await clock.advance(15_000)
  const saved = (name: string) => JSON.parse(folder.files[name] ?? '{}') as Record<string, unknown>
  expect(saved('claude-a.json')).toEqual({ title: 'Upload', state: 'stopped', started: (NOW - HOUR) / 1000, guesses: [[(NOW - HOUR) / 1000, 7200]], ended: NOW / 1000 + 45 })
  expect(saved('claude-b.json').state).toBe('stopped')
  expect(saved('claude-b.json').ended).toBeUndefined()
  expect(folder.files['own.json']).toBe(own)
})

test('a job whose process is gone stopped', async ($, on) => {
  const { clock, folder } = engine(on, { 'a.json': JSON.stringify({ title: 'Upload', eta_s: 3600, started: (NOW - HOUR) / 1000, pid: 4242 }) })
  folder.alive = [4242]
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(MINUTE)
  const live = await $.ui.mount(site())
  expect((await live.find({ type: 'Text', text: /left/ }))?.text).toBe('59m left')
  await live.unmount()
  folder.alive = []
  await clock.advance(15_000)
  const gone = await $.ui.mount(site())
  expect((await gone.find({ type: 'Text', text: /stopped/ }))?.text).toBe('stopped')
  await gone.unmount()
  await clock.advance(11 * MINUTE)
  const after = await $.ui.mount(site())
  expect((await after.find({ type: 'Text' }))?.text).toBe('engine')
  await after.unmount()
})

test('an id `ps` refuses leaves the other processes watched', async ($, on) => {
  const file = (title: string, pid: number) => JSON.stringify({ title, eta_s: 3600, pid })
  const { clock, folder } = engine(on, { 'claude-a.json': file('Upload', 4242), 'claude-b.json': file('Build', 9_999_999) })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  const state = (name: string) => (JSON.parse(folder.files[name] ?? '{}') as { state?: string }).state
  expect(state('claude-a.json')).toBe('stopped')
  expect(state('claude-b.json')).toBeUndefined()
})

test('progress_bars off draws nothing', { options: { progress_bars: false } }, async ($, on) => {
  const { clock } = engine(on, { 'a.json': PHOTOS })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  const ui = await $.ui.mount(site())
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})
