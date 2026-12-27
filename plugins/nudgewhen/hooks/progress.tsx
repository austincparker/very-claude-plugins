import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { logText } from './cloud'
import { MINUTE, span } from './schedule'

/** A job shows when the whole of it, time spent and time left, is at least this. */
export const LONG_MS = 10 * MINUTE
/** A running job whose file has not been written for this long says so in place of its time left. */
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

const STATES = ['running', 'waiting', 'paused', 'done', 'failed'] as const
type State = (typeof STATES)[number]

export type Job = {
  id: string
  title: string
  state: State
  ratio: number | null
  note: string
  etaMs: number | null
  startedAt: number | null
  writtenAt: number
}

/**
 * `perMs` is the share of the job done per millisecond, recent progress counting for more.
 * `isIdle` marks a job that is waiting or paused, whose time since it started says nothing of its speed.
 */
export type Pace = { ratio: number; at: number; perMs: number; isIdle?: boolean }

export type Row = {
  id: string
  title: string
  percent: string
  ratio: number | null
  right: string
  note: string
  tone: 'live' | 'quiet' | 'done' | 'failed'
}

const progress = {
  isOn: false,
  isReading: false,
  isEnded: false,
  stop: undefined as (() => void) | undefined,
  rows: [] as Row[],
  drawn: '',
  jobs: new Map<string, Job>(),
  paces: new Map<string, Pace>(),
  /** When each unfinished job was first written, as far as this session has read. */
  seen: new Map<string, number>(),
}

const oneLine = (v: unknown, max: number) =>
  typeof v === 'string' ? [...v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()].slice(0, max).join('') : ''

const finite = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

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
  const ratio = finite(v.ratio)
  const eta = finite(v.eta_s)
  const started = finite(v.started)
  return {
    id,
    title,
    state,
    ratio: ratio === null ? null : Math.min(1, Math.max(0, ratio)),
    note: oneLine(v.note, NOTE_MAX),
    etaMs: eta === null || eta < 0 ? null : eta * 1000,
    startedAt: started === null || started <= 0 ? null : started * 1000,
    writtenAt,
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
  if (last === undefined || job.ratio < last.ratio) {
    const perMs = age > 0 ? job.ratio / age : 0
    return { ratio: job.ratio, at: perMs > 0 ? now : job.writtenAt, perMs }
  }
  if (last.perMs === 0) {
    const since = job.writtenAt - last.at
    if (job.ratio === last.ratio || since <= 0) return last
    return { ratio: job.ratio, at: now, perMs: age > 0 && !last.isIdle ? job.ratio / age : (job.ratio - last.ratio) / since }
  }
  const dt = now - last.at
  if (dt <= 0) return last
  const keep = Math.exp(-dt / Math.max(LONG_MS, age / 4))
  return { ratio: job.ratio, at: now, perMs: last.perMs * keep + ((job.ratio - last.ratio) / dt) * (1 - keep) }
}

/** Milliseconds left: the job's own estimate less the time since it was written, else from its pace; null when neither says. */
export function timeLeft(job: Job, pace: Pace | undefined, now: number): number | null {
  if (job.state !== 'running') return null
  if (job.etaMs !== null) return Math.max(0, job.etaMs - Math.max(0, now - job.writtenAt))
  if (job.ratio === null || pace === undefined || pace.perMs <= 0) return null
  const ms = (1 - job.ratio) / pace.perMs
  return ms < 100 * HIDE_MS ? ms : null
}

/**
 * Whether the job belongs in the box: a long one, or one whose length nobody knows yet, until it has been over for a while.
 * A running job with no start of its own counts its time spent from `seenAt`, its first write that was read.
 */
export function isShown(job: Job, left: number | null, now: number, seenAt = now): boolean {
  const quiet = now - job.writtenAt
  if (quiet >= HIDE_MS) return false
  if (job.state === 'failed') return quiet < FAILED_MS
  if (job.state === 'done') return quiet < DONE_MS && (job.startedAt === null || job.writtenAt - job.startedAt >= LONG_MS)
  const spent = now - (job.startedAt ?? seenAt)
  return left === null || spent + left >= LONG_MS
}

/** A rough time: whole minutes under an hour, tens of minutes under ten hours, then hours. */
export function roughly(ms: number): string {
  if (ms < MINUTE) return '<1m'
  const minutes = ms / MINUTE
  const to = minutes < 60 ? 1 : minutes < 600 ? 10 : 60
  return span(Math.round(minutes / to) * to * MINUTE)
}

export function row(job: Job, left: number | null, now: number): Row {
  const { id, title, ratio, note } = job
  const base = { id, title, ratio, note: '', percent: ratio === null ? '' : `${Math.floor(ratio * 100 + 1e-9)}%` }
  if (job.state === 'done') return { ...base, ratio: 1, percent: '100%', right: 'done', tone: 'done' }
  const unmeasured = ratio === null ? note : ''
  if (job.state === 'failed') return { ...base, note: unmeasured, right: 'failed', tone: 'failed' }
  if (job.state !== 'running') return { ...base, note: ratio ? '' : note, right: job.state, tone: 'quiet' }
  const quiet = now - job.writtenAt
  if (quiet >= STALE_MS) return { ...base, note: unmeasured, right: `no news ${roughly(quiet)}`, tone: 'quiet' }
  return { ...base, note: unmeasured, right: left === null ? '' : `${roughly(left)} left`, tone: 'live' }
}

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'] as const

/** The filled and the empty part of a bar `width` cells wide, the last filled cell in eighths. */
export function bar(ratio: number, width: number): [string, string] {
  const eighths = Math.floor(Math.min(1, Math.max(0, ratio)) * width * 8)
  const filled = '█'.repeat(Math.floor(eighths / 8)) + (EIGHTHS[eighths % 8] ?? '')
  return [filled, '░'.repeat(width - Math.ceil(eighths / 8))]
}

/** The folder jobs write their progress files to; null when neither variable is set. */
export function progressDir(cfg: string | undefined, home: string | undefined): string | null {
  if (cfg) return `${cfg}/nudgewhen/progress`
  return home ? `${home}/.claude/nudgewhen/progress` : null
}

async function readJobs($: EngineInterface): Promise<Job[]> {
  const cfg = await $.env.get('CLAUDE_CONFIG_DIR').catch(() => undefined)
  const dir = progressDir(cfg, await $.env.get('HOME').catch(() => undefined))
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

/** Reads the progress files and redraws the box when a bar changed. */
async function refreshProgress($: EngineInterface): Promise<void> {
  if (!progress.isOn || progress.isReading) return
  progress.isReading = true
  try {
    const jobs = await readJobs($)
    const now = await $.clock.now()
    if (progress.isEnded) return
    const paces = new Map<string, Pace>()
    const seen = new Map<string, number>()
    const rows: Row[] = []
    for (const job of jobs) {
      const seenAt = progress.seen.get(job.id) ?? job.writtenAt
      // A finished job's file name may be taken by the next job, which starts its own count.
      if (job.state !== 'done' && job.state !== 'failed') seen.set(job.id, seenAt)
      const last = progress.paces.get(job.id)
      const isStale = job.state === 'running' && now - job.writtenAt >= STALE_MS
      const pace = isStale ? last : nextPace(job, last, now)
      if (pace !== undefined) paces.set(job.id, pace)
      const left = timeLeft(job, pace, now)
      if (isShown(job, left, now, seenAt)) rows.push(row(job, left, now))
    }
    progress.seen = seen
    progress.jobs = new Map(jobs.map(j => [j.id, j]))
    progress.paces = paces
    progress.rows = byNeed(rows)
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

/** Reads the folder now and every `everyMs`; register.ts calls it from its session.start hook. */
export function startProgress($: EngineInterface, everyMs: number): void {
  if (!progress.isOn) return
  progress.stop?.()
  progress.isEnded = false
  const timer = $.clock.every(everyMs, () => void refreshProgress($))
  progress.stop = () => timer.cancel()
  void refreshProgress($)
}

/**
 * Stops reading and drops the bars; register.ts calls it from its session.end hook. After a `clear` or
 * a `resume` the process goes on with no session.start, so the bars keep running.
 */
export function endProgress(reason: string): void {
  if (reason === 'clear' || reason === 'resume') return
  progress.stop?.()
  Object.assign(progress, { isEnded: true, stop: undefined, rows: [], drawn: '', jobs: new Map(), paces: new Map(), seen: new Map() })
}

/** Moving and failed jobs before waiting ones, finished ones last; within each, the order given. */
export const byNeed = (rows: Row[]) => rows.toSorted((a, b) => RANK[a.tone] - RANK[b.tone])
const RANK = { live: 0, failed: 0, quiet: 1, done: 2 } as const

const COLOR = { live: 'suggestion', quiet: 'inactive', done: 'success', failed: 'error' } as const

export function registerProgress(on: On, options: PluginOptions): void {
  progress.stop?.()
  Object.assign(progress, { isOn: options.progress_bars !== false, isEnded: false, stop: undefined, rows: [], drawn: '', jobs: new Map(), paces: new Map(), seen: new Map() })
  if (!progress.isOn) return

  on('ui.render', { component: 'BesidePrompt' }, ($, e, next) => {
    const { floatRows, floatColumns } = e.props
    const { rows } = progress
    // Two rows a job and two of border; when some are left out, one more for their count,
    // which gives way when only without it is there room for a job.
    const fits = (taken: number) => Math.min(JOBS_MAX, Math.floor((floatRows - taken) / 2))
    const room = rows.length <= fits(2) ? rows.length : fits(3) || fits(2)
    if (room < 1 || floatColumns < WIDTH) return next(e)
    const { Box, Text } = $.ui.resolve(e)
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
                  <Box flexShrink={0}>{r.tone === 'failed' ? <Text color="error">{r.right}</Text> : <Text dimColor>{r.right}</Text>}</Box>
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
