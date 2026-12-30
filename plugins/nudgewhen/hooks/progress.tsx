import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { clean, logText } from './cloud'
import { MINUTE, clock, dayHint, isClose, readNudges, span } from './schedule'
import type { Nudge } from './schedule'
import { num } from './sitting'
import { stateDir } from './statusline'

/** A job shows when the whole of it, time spent and time left, is at least this. */
export const LONG_MS = 10 * MINUTE
/** A running job that gave no estimate, and whose file has not been written for this long, says so in place of its time left. */
export const STALE_MS = 5 * MINUTE
const DONE_MS = 10 * MINUTE
const FAILED_MS = 60 * MINUTE
const HIDE_MS = 24 * 60 * MINUTE
const FILES_MAX = 50
const BYTES_MAX = 4096
const TITLE_MAX = 60
const NOTE_MAX = 80

/** The box with its border, and the bar in it: beside the widest text, `no news 9h 50m`, a bar of 20 still fits. */
const WIDTH = 40
const BAR = 20
const JOBS_MAX = 5

export const PROGRESS_TOOL = 'mcp__nudgewhen__set_progress'
/** What the files `set_progress` writes start with. */
const OURS = 'claude-'

const GUESSES_MAX = 50

const STATES = ['running', 'waiting', 'paused', 'done', 'failed', 'stopped'] as const
type State = (typeof STATES)[number]

export type Job = {
  id: string
  title: string
  state: State
  ratio: number | null
  /** The clock moved `ratio` on from what the job reported. */
  isGuessed?: boolean
  note: string
  etaMs: number | null
  startedAt: number | null
  writtenAt: number
  /** The process that does the job: once it is gone, so is the job. */
  pid: number | null
  /** Each estimate `set_progress` was given: when, and the seconds left it named. The first and the newest are kept. */
  guesses: readonly (readonly [number, number])[]
  endedAt: number | null
}

/**
 * `perMs` is the share of the job done per millisecond, recent progress counting for more.
 * `isIdle` marks a job that is waiting or paused. `isResumed` marks where one stood when it went on: its time
 * since it started says nothing of its speed.
 */
export type Pace = { ratio: number; at: number; perMs: number; isIdle?: boolean; isResumed?: boolean }

export type Row = {
  id: string
  title: string
  percent: string
  ratio: number | null
  right: string
  note: string
  tone: 'live' | 'soon' | 'quiet' | 'done' | 'failed'
}

const progress = {
  isOn: false,
  isReading: false,
  isEnded: false,
  rows: [] as Row[],
  drawn: '',
  jobs: new Map<string, Job>(),
  paces: new Map<string, Pace>(),
  /** When each unfinished job was first written, as far as this session has read. */
  seen: new Map<string, number>(),
  /** When a job's process was first found gone. */
  gone: new Map<string, number>(),
  /** The file of each background task this session set a bar for. */
  own: new Map<string, string>(),
  /** The file of each title set here, so the title keeps its bar when the session id changes. */
  names: new Map<string, string>(),
  /** The bars on disk of this conversation have been taken back into `own` and `names`. */
  isRestored: false,
  /** The last write asked for; see `queued`. */
  writes: Promise.resolve() as Promise<unknown>,
}

/** Runs `write` once every write before it has ended, so none lands on a file another read before it changed. */
function queued<T>(write: () => Promise<T>): Promise<T> {
  const done = progress.writes.then(write)
  progress.writes = done.catch(() => undefined)
  return done
}

/** The store's record of the session ids each session id followed through `/clear`. */
const LINEAGE = 'barSessions'
const LINEAGE_MAX = 20

function readLineage(v: unknown): Record<string, string[]> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, string[]>) : {}
}

const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? clean(v, max) : '')

/**
 * The job a progress file describes; null when it is not one, undefined when the text is not whole JSON, as
 * in a file caught halfway through a write. `id` is the file's name, `writtenAt` when it was last written.
 */
export function readJob(id: string, text: string, writtenAt: number): Job | null | undefined {
  let v: Record<string, unknown>
  try {
    v = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const title = oneLine(v.title, TITLE_MAX)
  const state = v.state === undefined ? 'running' : STATES.find(s => s === v.state)
  if (title === '' || state === undefined) return null
  const ratio = num(v.ratio)
  const eta = num(v.eta_s)
  const started = num(v.started)
  const pid = num(v.pid)
  const ended = num(v.ended)
  const guesses = (Array.isArray(v.guesses) ? v.guesses : []).filter(
    (g): g is [number, number] => Array.isArray(g) && g.length === 2 && g.every(n => num(n) !== null),
  )
  return {
    id,
    title,
    state,
    ratio: ratio === null ? null : Math.min(1, Math.max(0, ratio)),
    ...(v.guessed === true ? { isGuessed: true } : {}),
    note: oneLine(v.note, NOTE_MAX),
    // Below zero, the job is past its estimate by that much.
    etaMs: eta === null ? null : eta * 1000,
    startedAt: started === null || started <= 0 ? null : started * 1000,
    writtenAt,
    pid: pid !== null && Number.isInteger(pid) && pid > 1 ? pid : null,
    guesses,
    endedAt: ended === null ? null : ended * 1000,
  }
}

/**
 * The pace after a reading at `now`. The first one is the average since the job started; each later one
 * fades the past over ten minutes, or over a quarter of a longer job's age, so a job that reports in
 * large steps keeps a steady estimate. With no progress the pace falls and the time left grows.
 * With no pace yet, the first progress sets it whole, timed by the file's writes. A job that waited or
 * was paused starts over from where it stood.
 */
export function nextPace(job: Job, last: Pace | undefined, now: number): Pace | undefined {
  if (job.state === 'waiting' || job.state === 'paused') return { ratio: job.ratio ?? last?.ratio ?? 0, at: now, perMs: 0, isIdle: true }
  if (job.state !== 'running' || job.ratio === null) return undefined
  const age = job.startedAt === null ? 0 : now - job.startedAt
  // What was gained while idle took no known time, so the speed is measured from the next report.
  if (last?.isIdle || (last?.isResumed && job.ratio < last.ratio)) return { ratio: job.ratio, at: job.writtenAt, perMs: 0, isResumed: true }
  if (last === undefined || job.ratio < last.ratio) {
    const perMs = age > 0 ? job.ratio / age : 0
    return { ratio: job.ratio, at: perMs > 0 ? now : job.writtenAt, perMs }
  }
  if (last.perMs === 0) {
    const since = job.writtenAt - last.at
    if (job.ratio === last.ratio || since <= 0) return last
    return { ratio: job.ratio, at: now, perMs: age > 0 && !last.isResumed ? job.ratio / age : (job.ratio - last.ratio) / since }
  }
  const dt = now - last.at
  if (dt <= 0) return last
  const keep = Math.exp(-dt / Math.max(LONG_MS, age / 4))
  return { ratio: job.ratio, at: now, perMs: last.perMs * keep + ((job.ratio - last.ratio) / dt) * (1 - keep) }
}

const isOver = (job: Job) => job.state === 'done' || job.state === 'failed' || job.state === 'stopped'

/**
 * Milliseconds left: the estimate the job was given less the time since it was written, below zero once it
 * runs over; else from its pace; null when neither says.
 */
export function timeLeft(job: Job, pace: Pace | undefined, now: number): number | null {
  if (job.state !== 'running') return null
  if (job.etaMs !== null) return job.etaMs - Math.max(0, now - job.writtenAt)
  if (job.ratio === null || pace === undefined || pace.perMs <= 0) return null
  const ms = (1 - job.ratio) / pace.perMs
  return ms < 100 * HIDE_MS ? ms : null
}

/**
 * How much is done at `now`. A job with an estimate moves on from its last write as its time runs, up to 99
 * percent; with no ratio of its own it starts from the time already spent, counted from `seenAt` when it gave
 * no start. `isGuess` says the clock moved it. A ratio the job measured itself stands once its estimate has
 * run out.
 */
export function doneBy(job: Job, now: number, seenAt = job.writtenAt): { ratio: number | null; isGuess: boolean } {
  const isGuessed = job.isGuessed === true
  if (job.state !== 'running' || job.etaMs === null) return { ratio: job.ratio, isGuess: isGuessed }
  if (job.ratio !== null && !isGuessed && job.etaMs <= 0) return { ratio: job.ratio, isGuess: false }
  const before = Math.max(0, job.writtenAt - (job.startedAt ?? seenAt))
  const from = job.ratio ?? (before + job.etaMs > 0 ? Math.min(0.99, before / (before + job.etaMs)) : 0)
  const part = job.etaMs > 0 ? Math.min(1, Math.max(0, now - job.writtenAt) / job.etaMs) : 1
  const ratio = Math.max(from, Math.min(0.99, from + (1 - from) * part))
  return { ratio, isGuess: isGuessed || job.ratio === null || ratio - from >= 0.01 }
}

/**
 * Whether the job belongs in the box: a long one, or one whose length nobody knows yet, until it has been over for a while.
 * A running job with no start of its own counts its time spent from `seenAt`, its first write that was read.
 */
export function isShown(job: Job, left: number | null, now: number, seenAt = now): boolean {
  const quiet = now - job.writtenAt
  if (quiet - (job.state === 'running' ? Math.max(0, job.etaMs ?? 0) : 0) >= HIDE_MS) return false
  if (job.state === 'failed') return quiet < FAILED_MS
  if (job.state === 'done' || job.state === 'stopped') return quiet < DONE_MS && (job.startedAt === null || job.writtenAt - job.startedAt >= LONG_MS)
  const spent = now - (job.startedAt ?? seenAt)
  // With no start, a job that wrote itself past its estimate has run for a time nobody can tell.
  const isOverrun = job.startedAt === null && (job.etaMs ?? 0) < 0
  return left === null || isOverrun || spent + Math.max(0, left) >= LONG_MS
}

/** A rough time: whole minutes under an hour, tens of minutes under ten hours, then hours. */
export function roughly(ms: number): string {
  if (ms < MINUTE) return '<1m'
  const minutes = ms / MINUTE
  const to = minutes < 60 ? 1 : minutes < 600 ? 10 : 60
  return span(Math.round(minutes / to) * to * MINUTE)
}

export function row(job: Job, left: number | null, now: number, seenAt?: number): Row {
  const { id, title, note } = job
  const { ratio, isGuess } = doneBy(job, now, seenAt)
  const base = { id, title, ratio, note: '', percent: ratio === null ? '' : `${isGuess ? '~' : ''}${Math.floor(ratio * 100 + 1e-9)}%` }
  if (job.state === 'done') return { ...base, ratio: 1, percent: '100%', right: 'done', tone: 'done' }
  const unmeasured = ratio === null ? note : ''
  if (job.state === 'failed') return { ...base, note: unmeasured, right: 'failed', tone: 'failed' }
  if (job.state !== 'running') return { ...base, note: ratio ? '' : note, right: job.state, tone: 'quiet' }
  const quiet = now - job.writtenAt
  if (job.etaMs === null && quiet >= STALE_MS) return { ...base, note: unmeasured, right: `no news ${roughly(quiet)}`, tone: 'quiet' }
  return { ...base, note: unmeasured, right: left === null ? '' : left <= -MINUTE ? `${roughly(-left)} over` : `${roughly(left)} left`, tone: 'live' }
}

/** A deadline in its last day, or past it, as a row: when it is, the share of its time gone, and what is left. */
export function deadlineRow(n: Nudge, now: number): Row | null {
  if (n.by === undefined || n.by - now > HIDE_MS) return null
  const left = n.by - now
  const total = n.by - (n.setAt ?? now)
  return {
    id: `deadline-${n.id}`,
    title: oneLine(n.text, TITLE_MAX),
    percent: `by ${clock(n.by)}${dayHint(n.by, now)}`,
    ratio: total > 0 ? Math.min(1, Math.max(0, 1 - left / total)) : 1,
    right: left > 0 ? `${span(left)} left` : `${span(-left)} over`,
    note: '',
    tone: left <= 0 ? 'failed' : isClose(n, now) ? 'soon' : 'live',
  }
}

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'] as const

/** The filled and the empty part of a bar `width` cells wide, the last filled cell in eighths. */
export function bar(ratio: number, width: number): [string, string] {
  const eighths = Math.floor(Math.min(1, Math.max(0, ratio)) * width * 8)
  const filled = '█'.repeat(Math.floor(eighths / 8)) + (EIGHTHS[eighths % 8] ?? '')
  return [filled, '░'.repeat(width - Math.ceil(eighths / 8))]
}

/** The folder jobs write their progress files to; null when there is no home folder. */
async function folder($: EngineInterface): Promise<string | null> {
  const cfg = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  return stateDir(cfg, await $.env.get('HOME').catch(() => undefined), 'progress')
}

/** The process ids in `pids` that are gone; none when `ps` cannot say. */
async function gonePids($: EngineInterface, pids: readonly number[]): Promise<Set<number>> {
  if (pids.length === 0) return new Set()
  const r = await $.process.run(['ps', '-o', 'pid=', '-p', pids.join(',')], { timeoutMs: 5000 }).catch(() => null)
  if (r === null) return new Set()
  // `ps` ends with 1 and prints nothing when none of them is running.
  if (r.exitCode > 1 || r.stderr !== '') {
    if (pids.length === 1) return new Set()
    // One id `ps` refuses fails the whole call, so each is asked about alone.
    const each = await Promise.all(pids.map(p => gonePids($, [p])))
    return new Set(each.flatMap(gone => [...gone]))
  }
  const alive = new Set(r.stdout.split(/\s+/).map(Number))
  return new Set(pids.filter(p => !alive.has(p)))
}

async function readJobs($: EngineInterface): Promise<Job[]> {
  const dir = await folder($)
  if (dir === null) return []
  // No folder means no job has ever reported.
  if (!(await $.fs.exists(dir))) return []
  const entries = await $.fs.list(dir)
  const files = entries
    .filter(f => f.kind === 'file' && f.name.endsWith('.json') && !f.name.startsWith('.') && f.size <= BYTES_MAX)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, FILES_MAX)
  const jobs = await Promise.all(
    files.map(async f => {
      const text = await $.fs.read(`${dir}/${f.name}`).catch(() => '')
      const job = readJob(f.name, text, f.mtimeMs)
      // A file that cannot be read whole keeps the job it held at the last read.
      return job === undefined ? (progress.jobs.get(f.name) ?? null) : job
    }),
  )
  // By start, so a bar keeps its place while the others move.
  const from = (j: Job) => j.startedAt ?? Number.MAX_SAFE_INTEGER
  return jobs.filter((j): j is Job => j !== null).sort((a, b) => from(a) - from(b) || (a.id < b.id ? -1 : 1))
}

/** Reads the progress files and redraws the box when a bar changed; register.ts calls it on every tick. */
export async function refreshProgress($: EngineInterface): Promise<void> {
  if (!progress.isOn || progress.isReading) return
  progress.isReading = true
  try {
    const jobs = await readJobs($)
    const isWatched = (j: Job) => j.pid !== null && !isOver(j)
    const dead = await gonePids($, jobs.filter(isWatched).map(j => j.pid ?? 0))
    const now = await $.clock.now()
    if (progress.isEnded) return
    const paces = new Map<string, Pace>()
    const seen = new Map<string, number>()
    const gone = new Map<string, number>()
    const ends: [Job, number | null][] = []
    const deadlines = readNudges(await $.store.get('nudges'))
      .toSorted((a, b) => (a.by ?? 0) - (b.by ?? 0))
      .flatMap(n => deadlineRow(n, now) ?? [])
    const rows: Row[] = []
    for (const read of jobs) {
      let job = read
      if (isWatched(read) && dead.has(read.pid ?? 0)) {
        // Whether it did its work, only the job could have said.
        const at = progress.gone.get(read.id) ?? now
        gone.set(read.id, at)
        job = { ...read, state: 'stopped', writtenAt: at }
        // A session that had not seen the job running cannot say when it ended.
        if (read.id.startsWith(OURS)) ends.push([read, progress.seen.has(read.id) ? at : null])
      }
      const seenAt = progress.seen.get(job.id) ?? job.writtenAt
      // A finished job's file name may be taken by the next job, which starts its own count.
      if (!isOver(job)) seen.set(job.id, seenAt)
      const last = progress.paces.get(job.id)
      const isStale = job.state === 'running' && now - job.writtenAt >= STALE_MS
      const pace = isStale ? last : nextPace(job, last, now)
      if (pace !== undefined) paces.set(job.id, pace)
      const left = timeLeft(job, pace, now)
      if (isShown(job, left, now, seenAt)) rows.push(row(job, left, now, seenAt))
    }
    progress.seen = seen
    progress.gone = gone
    progress.jobs = new Map(jobs.map(j => [j.id, j]))
    progress.paces = paces
    // Room runs out from the end, so a deadline still far off comes after the jobs.
    const isFar = (r: Row) => r.tone === 'live'
    progress.rows = byNeed([...deadlines.filter(r => !isFar(r)), ...rows, ...deadlines.filter(isFar)])
    const dir = ends.length === 0 ? null : await folder($)
    if (dir !== null) {
      await Promise.allSettled(
        ends.map(([job, at]) =>
          queued(async () => {
            const path = `${dir}/${job.id}`
            // Another session or a `set_progress` call may have written since the jobs were read.
            const held = readJob(job.id, await $.fs.read(path), job.writtenAt)
            if (JSON.stringify(held) === JSON.stringify(job)) await writeEnd($, path, job, 'stopped', at)
          }),
        ),
      )
    }
    const drawn = JSON.stringify(progress.rows)
    if (drawn === progress.drawn) return
    progress.drawn = drawn
    $.ui.invalidate('ui.render')
  } catch (err) {
    $.ui.log(`nudgewhen progress: ${logText(err)}`, { to: 'debug' })
  } finally {
    progress.isReading = false
  }
}

const TOOL_DESCRIPTION = [
  'Shows a progress bar with a countdown above the prompt, in every open session, for a job that takes ten minutes or more.',
  'Call it right after starting such a job in the background or detached, with your best estimate in `minutes_left`: the bar counts down by itself.',
  'Call it again with the same `title` only when the estimate changes, or with `state` when the job ends in a way it cannot see.',
  'Pass `task_id` for a background task of this session, or `pid` for a detached process, so the bar ends when the job does.',
].join(' ')

type Asked = { title: string; task: string; body: Record<string, unknown> }

/** What a `set_progress` call asks for, as the fields of a progress file; or the refusal the tool answers with. */
export function checkProgress(input: Record<string, unknown>): Asked | { refusal: string } {
  const title = oneLine(input.title, TITLE_MAX)
  if (title === '') return { refusal: 'Pass `title`: the name of the job. No bar was set.' }
  const state = input.state === undefined ? 'running' : STATES.find(s => s === input.state)
  if (state === undefined) return { refusal: `\`state\` is one of ${STATES.join(', ')}. No bar was set.` }
  const minutes = num(input.minutes_left)
  if (state === 'running' && (minutes === null || minutes < 0)) {
    return { refusal: 'Pass `minutes_left`: your best estimate of the minutes the job still needs. No bar was set.' }
  }
  const percent = num(input.percent)
  const pid = num(input.pid)
  return {
    title,
    task: oneLine(input.task_id, NOTE_MAX),
    body: {
      title,
      state,
      ...(minutes === null ? {} : { eta_s: Math.round(minutes * 60) }),
      ...(percent === null ? {} : { ratio: Math.min(100, Math.max(0, percent)) / 100 }),
      ...(pid === null ? {} : { pid }),
    },
  }
}

/** A short FNV-1a hash, so titles that share a slug keep files of their own. */
function hash(text: string): string {
  let h = 0x811c9dc5
  for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) ?? 0), 0x01000193)
  return (h >>> 0).toString(36)
}

/** What the names of a session's files start with. */
const prefixFor = (session: string) => `${OURS}${session.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}-`

/** The file for a title: one for each session and title, so a second call moves the same bar. */
export function fileFor(title: string, session: string): string {
  const lower = title.toLowerCase()
  const slug = lower.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)
  return `${prefixFor(session)}${slug}-${hash(lower)}.json`
}

async function setProgress($: EngineInterface, input: Record<string, unknown>): Promise<string> {
  const asked = checkProgress(input)
  if ('refusal' in asked) return asked.refusal
  const dir = await folder($)
  if (dir === null) return 'There is no home folder to keep the bar in. No bar was set.'
  const session = await $.session.id()
  const key = asked.title.toLowerCase()
  if (!progress.isRestored) await restoreSession($)
  let name = progress.own.get(asked.task) ?? progress.names.get(key)
  if (name === undefined) {
    const file = fileFor(asked.title, session)
    // A bar that went on to another title may still be in this title's file.
    const taken = new Set(progress.names.values())
    for (let n = 1; ; n++) {
      name = n === 1 ? file : file.replace(/\.json$/, `-${n}.json`)
      if (taken.has(name)) continue
      const held = readJob(name, await $.fs.read(`${dir}/${name}`).catch(() => ''), 0)
      // A running job of another title is never written over.
      if (!held || isOver(held) || held.title.toLowerCase() === key) break
    }
  }
  // A bar answers to its newest title only, so an earlier one starts a bar of its own.
  for (const [title, file] of progress.names) if (file === name) progress.names.delete(title)
  progress.names.set(key, name)
  const now = await $.clock.now()
  const writtenAt = (await $.fs.list(dir).catch(() => [])).find(f => f.name === name)?.mtimeMs ?? now
  const last = readJob(name, await $.fs.read(`${dir}/${name}`).catch(() => ''), writtenAt)
  const isRunning = asked.body.state === 'running'
  // The same job goes on, or is told how it ended. One that is over gives its bar to the next that runs.
  const job = last && !(isOver(last) && isRunning) ? last : null
  const at = Math.round(now / 1000)
  const guesses = [...(job?.guesses ?? []), ...(asked.body.eta_s === undefined ? [] : [[at, asked.body.eta_s]])]
  if (guesses.length > GUESSES_MAX) guesses.splice(1, guesses.length - GUESSES_MAX)
  // A task that takes the bar over does the job now, so the process that had it says nothing of its end.
  const pid = asked.task === '' || progress.own.get(asked.task) === name ? job?.pid : null
  const isEnd = asked.body.state === 'done' || asked.body.state === 'failed' || asked.body.state === 'stopped'
  // A new owner, a task or a process, takes the bar from the task that had it; so does a new run.
  if (asked.task !== '' || 'pid' in asked.body || (last && isOver(last) && isRunning)) {
    for (const [task, file] of progress.own) if (file === name) progress.own.delete(task)
  }
  if (asked.task !== '') progress.own.set(asked.task, name)
  const owner = [...progress.own].find(([, file]) => file === name)?.[0]
  // The write restarts the clock, so a reported ratio is kept where the clock has moved it to.
  // Once the old estimate has run out the clock is at its cap, which says nothing against the new one:
  // a reported ratio stays, and a guessed one is worked out again from the time spent.
  const isUsedUp = job?.etaMs != null && now - job.writtenAt >= job.etaMs
  const held =
    job?.ratio == null || 'ratio' in asked.body || (isUsedUp && job.isGuessed)
      ? null
      : isUsedUp
        ? { ratio: job.ratio, isGuess: false }
        : doneBy(job, now)
  const body = {
    started: job?.startedAt == null ? at : job.startedAt / 1000,
    ...(pid == null ? {} : { pid }),
    ...(held === null ? {} : { ratio: held.ratio, ...(held.isGuess ? { guessed: true } : {}) }),
    ...asked.body,
    ...(guesses.length === 0 ? {} : { guesses }),
    ...(isEnd ? { ended: job?.endedAt == null ? at : job.endedAt / 1000 } : {}),
    // Kept in the file so a reload of the plugin finds the task's bar again.
    ...(owner === undefined || isEnd ? {} : { task: owner, session }),
  }
  await $.fs.write(`${dir}/${name}`, JSON.stringify(body))
  await sweep($, dir, now)
  void refreshProgress($)
  if (isEnd) {
    const took = `It took ${span(Math.max(MINUTE, (Number(body.ended) - body.started) * 1000))}`
    const first = guesses[0]
    const guess = first === undefined ? '' : `; the first guess was ${span(Math.max(MINUTE, (Number(first[0]) + Number(first[1]) - body.started) * 1000))}`
    return `The bar for "${asked.title}" says ${String(asked.body.state)}. ${took}${guess}.`
  }
  if (!isRunning) return `The bar for "${asked.title}" says ${String(asked.body.state)}.`
  const ends = 'pid' in body || [...progress.own.values()].includes(name) ? 'It ends when the job does.' : 'With no `task_id` or `pid` it cannot see the job end: call again with `state` when it does.'
  return `The bar for "${asked.title}" counts down from ${span(Math.max(MINUTE, Number(asked.body.eta_s) * 1000))}. ${ends}`
}

/** Removes the files `set_progress` wrote for jobs that left the box a day ago or more. */
async function sweep($: EngineInterface, dir: string, now: number): Promise<void> {
  for (const f of await $.fs.list(dir).catch(() => [])) {
    if (f.kind !== 'file' || !f.name.startsWith(OURS) || now - f.mtimeMs < HIDE_MS) continue
    const job = readJob(f.name, await $.fs.read(`${dir}/${f.name}`).catch(() => ''), f.mtimeMs)
    if (job && !isShown(job, timeLeft(job, undefined, now), now)) await $.fs.remove(`${dir}/${f.name}`).catch(() => undefined)
  }
}

/**
 * Takes back into `progress.own` the task bars on disk that `isMine` picks, and into `progress.names` the titles
 * of the bars set under the session ids in `sessions`: a reload of the plugin empties both maps, and a resume
 * the titles. A title or a file `progress.names` already holds stays as it is.
 */
async function restore($: EngineInterface, isMine: (v: Record<string, unknown>) => boolean, sessions: readonly string[] = []): Promise<void> {
  const dir = await folder($)
  if (dir === null || !(await $.fs.exists(dir))) return
  const prefixes = sessions.map(prefixFor)
  const found: { title: string; file: string; isDone: boolean; at: number }[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.startsWith(OURS) || f.size > BYTES_MAX) continue
    try {
      const v = JSON.parse(await $.fs.read(`${dir}/${f.name}`)) as Record<string, unknown>
      const isOwned = typeof v.task === 'string' && isMine(v)
      if (isOwned) progress.own.set(v.task as string, f.name)
      const title = oneLine(v.title, TITLE_MAX)
      // By the session in the file's name, which a renamed bar and a numbered file keep.
      if (sessions.length > 0 && title !== '' && (isOwned || prefixes.some(p => f.name.startsWith(p)))) {
        const isDone = v.state === 'done' || v.state === 'failed' || v.state === 'stopped'
        found.push({ title: title.toLowerCase(), file: f.name, isDone, at: f.mtimeMs })
      }
    } catch {
      // A file that is gone or not whole JSON names no task.
    }
  }
  const files = new Set(progress.names.values())
  const titles = new Set(progress.names.keys())
  // Set in this order, the newest unfinished bar of a title wins.
  for (const b of found.sort((a, b) => Number(b.isDone) - Number(a.isDone) || a.at - b.at)) {
    if (!titles.has(b.title) && !files.has(b.file)) progress.names.set(b.title, b.file)
  }
}

/** Takes back the bars of this session and of those it followed through `/clear`. */
async function restoreSession($: EngineInterface): Promise<void> {
  try {
    const session = await $.session.id()
    const sessions = [...(readLineage(await $.store.get(LINEAGE).catch(() => undefined))[session] ?? []), session]
    await restore($, v => sessions.includes(v.session as string), sessions)
    progress.isRestored = true
  } catch (err) {
    $.ui.log(`nudgewhen progress: ${logText(err)}`, { to: 'debug' })
  }
}

/** Ends the bar this session set for `task`, unless the job said how it ended. */
async function endJob($: EngineInterface, state: State, task: string): Promise<void> {
  const name = progress.own.get(task)
  const dir = name === undefined ? null : await folder($)
  if (name === undefined || dir === null) return
  progress.own.delete(task)
  const job = readJob(name, await $.fs.read(`${dir}/${name}`).catch(() => ''), 0)
  if (!job || isOver(job)) return
  await writeEnd($, `${dir}/${name}`, job, state, await $.clock.now())
}

/** Writes how a job ended; `endedAt` is null when nobody saw it end. */
async function writeEnd($: EngineInterface, path: string, job: Job, state: State, endedAt: number | null): Promise<void> {
  const { title, startedAt, ratio, isGuessed, guesses } = job
  await $.fs.write(path, JSON.stringify({
    title,
    state,
    ...(ratio === null ? {} : { ratio }),
    ...(isGuessed ? { guessed: true } : {}),
    ...(startedAt === null ? {} : { started: startedAt / 1000 }),
    ...(guesses.length === 0 ? {} : { guesses }),
    ...(endedAt === null ? {} : { ended: Math.round(endedAt / 1000) }),
  }))
}

/** The task a notification reports the end of, and how it ended; null when it reports no end. */
export function endedTask(text: string): { task: string; state: State } | null {
  const task = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(text)?.[1]
  const status = /<status>\s*([^<\s]+)\s*<\/status>/.exec(text)?.[1]
  const state = status === 'completed' ? 'done' : status === 'failed' ? 'failed' : status === 'killed' || status === 'stopped' ? 'stopped' : undefined
  return task === undefined || state === undefined ? null : { task, state }
}

async function endTask($: EngineInterface, state: State, task: string): Promise<void> {
  try {
    const isEnded = await queued(async () => {
      if (!progress.own.has(task)) await restore($, v => v.task === task)
      if (!progress.own.has(task)) return false
      await endJob($, state, task)
      return true
    })
    if (isEnded) void refreshProgress($)
  } catch (err) {
    $.ui.log(`nudgewhen progress: ${logText(err)}`, { to: 'debug' })
  }
}

/** Ends the bar of the task a notification reports on; register.ts calls it from its prompt.submit hook. */
export async function noteTask($: EngineInterface, kind: string | undefined, text: string): Promise<void> {
  if (!progress.isOn || kind !== 'task-notification') return
  const ended = endedTask(text)
  if (ended !== null) await endTask($, ended.state, ended.task)
}

/** Adds the `set_progress` tool; register.ts calls it from its session.start hook. */
export async function startProgress($: EngineInterface): Promise<void> {
  if (!progress.isOn) return
  progress.isEnded = false
  // Queued before the first await, so no call or notification reads the maps while they fill.
  const restored = queued(() => restoreSession($))
  await $.tool.register({
    name: 'set_progress',
    description: TOOL_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `The job's name, up to ${TITLE_MAX} characters. The same title moves the same bar.` },
        minutes_left: { type: 'number', description: 'Your best estimate of the minutes the job still needs. Required while it runs.' },
        percent: { type: 'number', description: 'How much is done, 0 to 100, only when the job says so.' },
        task_id: { type: 'string', description: 'The id of the background task that does the job.' },
        pid: { type: 'number', description: 'The process id of a detached job, one that outlives this session.' },
        state: { type: 'string', enum: [...STATES], description: '`running` when left out.' },
      },
      required: ['title'],
    },
  })
  await restored
}

/** Records that a `/clear` took session `from` to `to`, so a reload finds its bars; register.ts calls it. */
export async function carryBars($: EngineInterface, from: string, to: string): Promise<void> {
  if (!progress.isOn) return
  const map = readLineage(await $.store.get(LINEAGE))
  map[to] = [...(map[from] ?? []), from].slice(-LINEAGE_MAX)
  const ids = Object.keys(map)
  for (const id of ids.slice(0, Math.max(0, ids.length - LINEAGE_MAX))) delete map[id]
  await $.store.set(LINEAGE, map)
}

/** A resumed conversation has bars of its own under the same titles; register.ts calls it from its session.end hook. */
export function forgetTitles(): void {
  progress.names.clear()
  progress.isRestored = false
}

/** Drops the bars and ends those of this session's background tasks, which end with it; register.ts calls it from its session.end hook. */
export async function endProgress($: EngineInterface): Promise<void> {
  if (!progress.isOn) return
  Object.assign(progress, { isEnded: true, rows: [], drawn: '', jobs: new Map(), paces: new Map(), seen: new Map(), gone: new Map() })
  // Queued, so a `set_progress` under way has named its task first.
  await queued(() => Promise.allSettled([...progress.own.keys()].map(task => endJob($, 'stopped', task))))
}

/** Moving and failed jobs before waiting ones, finished ones last; within each, the order given. */
export const byNeed = (rows: Row[]) => rows.toSorted((a, b) => RANK[a.tone] - RANK[b.tone])
const RANK = { soon: 0, live: 0, failed: 0, quiet: 1, done: 2 } as const

const COLOR = { soon: 'warning', live: 'suggestion', quiet: 'inactive', done: 'success', failed: 'error' } as const

export function registerProgress(on: On, options: PluginOptions): void {
  Object.assign(progress, { isOn: options.progress_bars !== false, isEnded: false, rows: [], drawn: '', jobs: new Map(), paces: new Map(), seen: new Map(), gone: new Map(), own: new Map(), names: new Map(), isRestored: false, writes: Promise.resolve() })
  if (!progress.isOn) return

  on('tool.call', { tool: PROGRESS_TOOL }, async ($, e) => ({
    result: await queued(() => setProgress($, e as unknown as Record<string, unknown>)),
  })).catch((_$, _e, next) => ({ deny: `nudgewhen failed: ${logText(next.error)}` }))

  // A task Claude stops sends no notification.
  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const result = await next(e)
    const task = e.task_id ?? e.shell_id
    if (task !== undefined && result.deny === undefined && result.isError !== true) await endTask($, 'stopped', task)
    return result
  })

  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const beneath = await next(e)
    // A plugin with a box in the same corner tells this cell of the rows under it. One further down the
    // chain than this hook says so past it, so the room is read where the chain ended.
    const { floatRows, floatColumns } = next.trace.at(-1)?.received.props ?? e.props
    const { rows } = progress
    // Two rows a job and two of border; when some are left out, one more for their count,
    // which gives way when only without it is there room for a job.
    const fits = (taken: number) => Math.min(JOBS_MAX, Math.floor((floatRows - taken) / 2))
    const room = rows.length <= fits(2) ? rows.length : fits(3) || fits(2)
    if (rows.length === 0 || floatRows < 1 || floatColumns < WIDTH) return beneath
    const { Box, Text } = $.ui.resolve(e)
    const right = (r: Row) => (r.tone === 'failed' ? <Text color="error">{r.right}</Text> : <Text dimColor>{r.right}</Text>)
    if (room < 1) {
      // Too few rows for a border: a line for each job, the last one with the count of the others. With no
      // border the transcript shows through a plain space, so each line stands on hard ones and holds no other.
      const hard = (s: string) => s.replaceAll(' ', '\u00a0')
      const lines = rows.slice(0, floatRows)
      const others = rows.length - lines.length
      return (
        <Box width={0}>
          <Box
            position="absolute"
            anchor="above"
            right={0}
            bottom={floatRows - lines.length}
            width={WIDTH}
            height={lines.length}
            flexDirection="column"
          >
            {lines.map(r => (
              <Box key={r.id} justifyContent="space-between" gap={1} paddingX={2}>
                <Box position="absolute" left={0}>
                  <Text>{hard(' '.repeat(WIDTH))}</Text>
                </Box>
                <Text wrap="truncate">{hard(r.title)}</Text>
                <Box flexShrink={0} gap={1}>
                  {/* The clock time of a deadline would leave its title no room beside the time left. */}
                  {r.percent.endsWith('%') ? <Text bold>{r.percent}</Text> : null}
                  {r.right === '' ? null : right({ ...r, right: hard(r.right) })}
                  {others > 0 && r === lines.at(-1) ? <Text dimColor>{`+${others}`}</Text> : null}
                </Box>
              </Box>
            ))}
          </Box>
        </Box>
      )
    }
    const shown = rows.slice(0, room)
    const more = fits(3) > 0 ? rows.length - shown.length : 0
    const height = shown.length * 2 + 2 + (more > 0 ? 1 : 0)
    return (
      <Box width={0}>
        <Box
          position="absolute"
          anchor="above"
          right={0}
          bottom={floatRows - height}
          width={WIDTH}
          height={height}
          borderStyle="round"
          borderColor="promptBorder"
          paddingX={1}
          flexDirection="column"
        >
          {shown.map(r => {
            const [filled, empty] = bar(r.ratio ?? 0, BAR)
            return (
              <Box key={r.id} flexDirection="column">
                <Box justifyContent="space-between" gap={1}>
                  <Text wrap="truncate">{r.title}</Text>
                  <Box flexShrink={0}>
                    <Text bold>{r.percent}</Text>
                  </Box>
                </Box>
                <Box justifyContent="space-between" gap={1}>
                  {r.note !== '' || r.ratio === null ? (
                    <Text dimColor wrap="truncate">
                      {r.note || (r.tone === 'live' ? 'working' : ' ')}
                    </Text>
                  ) : (
                    <Box flexShrink={0}>
                      <Text color={COLOR[r.tone]}>{filled}</Text>
                      <Text dimColor>{empty}</Text>
                    </Box>
                  )}
                  <Box flexShrink={0}>{right(r)}</Box>
                </Box>
              </Box>
            )
          })}
          {more > 0 ? <Text dimColor>{`+${more} more`}</Text> : null}
        </Box>
      </Box>
    )
  }).catch((_$, e, next) => next(e))
}
