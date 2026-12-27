import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { bar, byNeed, isShown, nextPace, progressDir, readJob, roughly, row, timeLeft } from '../hooks/progress'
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
  ...over,
})

test('readJob takes a job and refuses anything else', () => {
  const read = (v: unknown) => readJob('a.json', typeof v === 'string' ? v : JSON.stringify(v), NOW)
  expect(read({ title: 'Backup', ratio: 0.5, started: (NOW - HOUR) / 1000 })).toEqual(job())
  expect(read({ title: 'A\u001b[31m\nB\u202e' })?.title).toBe('A [31m B')
  expect(read({ title: 'x', eta_s: 60 })?.etaMs).toBe(60_000)
  expect(read({ title: 'x', ratio: 7 })?.ratio).toBe(1)
  expect(read({ title: 'x', ratio: 'half' })?.ratio).toBe(null)
  expect(read({ title: 'x', eta_s: -1 })?.etaMs).toBe(null)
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
  for (const state of ['waiting', 'paused'] as const) {
    const idle = nextPace(job({ state, ratio: 0.2, startedAt }), undefined, NOW)
    const moved = job({ ratio: 0.21, startedAt, writtenAt: NOW + MINUTE })
    expect(Math.round((timeLeft(moved, nextPace(moved, idle, NOW + MINUTE), NOW + MINUTE) ?? 0) / MINUTE)).toBe(79)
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

test('a job that is moving comes before one that is over', () => {
  const states = ['done', 'waiting', 'running', 'failed'] as const
  const rows = states.map(state => row(job({ id: state, state }), null, NOW))
  expect(byNeed(rows).map(r => r.id)).toEqual(['running', 'failed', 'waiting', 'done'])
})

test('roughly rounds to what an estimate can claim', () => {
  expect([20_000, 90_000, 134 * MINUTE, 659 * MINUTE].map(roughly)).toEqual(['<1m', '2m', '2h 10m', '11h'])
})

test('progressDir follows the config folder', () => {
  expect(progressDir('/c', '/h')).toBe('/c/nudgewhen/progress')
  expect(progressDir(undefined, '/h')).toBe('/h/.claude/nudgewhen/progress')
  expect(progressDir(undefined, undefined)).toBe(null)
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
function engine(on: On, files: Record<string, string>) {
  const folder = { files, redraws: 0, lists: 0, writtenAt: NOW, isListable: true, hold: undefined as Promise<void> | undefined }
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, {})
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
  on('session.id', () => ({ value: 'session-a' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId, resume: e.resume }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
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

  for (const small of [{ floatRows: 3 }, { floatColumns: 39 }]) {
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

test('progress_bars off draws nothing', { options: { progress_bars: false } }, async ($, on) => {
  const { clock } = engine(on, { 'a.json': PHOTOS })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.advance(15_000)
  const ui = await $.ui.mount(site())
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})
