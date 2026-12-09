import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { GOAL_MAX, GOAL_TOOL, checkCondition } from '../hooks/goal'

const QUEUED = 'Goal queued: /goal runs with it when this turn ends, replacing any active goal.'

/** The engine beneath the mod: a record of the commands it ran and the toasts it showed. */
function world(on: On, w: { runFails?: boolean } = {}) {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.store(on, {})
  const seen = { runs: [] as string[], toasts: [] as string[], tools: [] as string[] }
  on('session.id', () => ({ value: 'session-a' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: 'session-a' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    seen.tools.push(e.name)
    return { value: { tool: `mcp__nudgewhen__${e.name}` } }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.notify', () => ({ value: { isSent: true, channel: 'terminal_bell' } }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('env.get', () => ({ value: undefined }))
  // Handing a call on with nothing beneath is how a test makes it reject.
  on('command.run', (_, e, next) => {
    if (e.origin.kind === 'plugin') seen.runs.push(`/${e.command} ${e.args}`)
    return w.runFails ? next(e) : { text: '' }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {} }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  return { clock, seen }
}

function start($: Engine) {
  return $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

function setGoal($: Engine, condition?: unknown) {
  return $.tool.call(condition === undefined ? { tool: GOAL_TOOL } : { tool: GOAL_TOOL, condition })
}

function endTurn($: Engine, o: { agentId?: string; isAborted?: boolean } = {}) {
  return $.turn.complete({ answer: '', durationMs: 1, isAborted: o.isAborted ?? false, turnId: 't', reason: 'answer', ...(o.agentId ? { agentId: o.agentId } : {}) })
}

test('checkCondition trims, refuses empty and over-long text', () => {
  const rows: [string, unknown, string][] = [
    ['plain', '  ship PR 12  ', 'ship PR 12'],
    ['at the limit', 'x'.repeat(GOAL_MAX), 'x'.repeat(GOAL_MAX)],
    ['empty', '', 'refusal'],
    ['blank', '  \n ', 'refusal'],
    ['missing', undefined, 'refusal'],
    ['not a string', 42, 'refusal'],
    ['one over the limit', 'x'.repeat(GOAL_MAX + 1), 'refusal'],
  ]
  const failed = rows.filter(([, input, want]) => {
    const got = checkCondition(input)
    return want === 'refusal' ? !('refusal' in got) : !('condition' in got) || got.condition !== want
  })
  expect(failed.map(([name]) => name)).toEqual([])
})

test('the tool is registered at session start', async ($, on) => {
  const { seen } = world(on)
  await start($)
  expect(seen.tools).toContain('set_goal')
})

test('a goal set during a turn runs /goal when the turn ends, not before', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  const r = await setGoal($, 'PR 12 merged; gh pr view 12 shows MERGED; no force-push')
  expect(r.result).toBe(QUEUED)
  await clock.advance(1000)
  expect(seen.runs).toEqual([])
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual(['/goal PR 12 merged; gh pr view 12 shows MERGED; no force-push'])
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs.length).toBe(1)
})

test('a newer call replaces the queued goal', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  await setGoal($, 'first')
  const r = await setGoal($, 'second')
  expect(r.result).toBe(`Replaced the queued goal. ${QUEUED}`)
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual(['/goal second'])
})

test('refusals queue nothing', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  const empty = await setGoal($, '   ')
  expect(empty.result).toMatch(/^Pass `condition`/)
  const missing = await setGoal($)
  expect(missing.result).toMatch(/^Pass `condition`/)
  const long = await setGoal($, 'y'.repeat(GOAL_MAX + 5))
  expect(long.result).toBe(`The condition is ${GOAL_MAX + 5} characters; /goal takes at most ${GOAL_MAX}. Shorten it and call again. No goal was set.`)
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual([])
})

test('an agent turn leaves the goal queued for the main turn; an aborted main turn drops it', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  await setGoal($, 'done')
  await endTurn($, { agentId: 'agent-1' })
  await clock.advance(0)
  expect(seen.runs).toEqual([])
  await endTurn($, { agentId: 'agent-1', isAborted: true })
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual(['/goal done'])
  await setGoal($, 'stale')
  await endTurn($, { isAborted: true })
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual(['/goal done'])
})

test('a subagent call queues nothing', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  const r = await $.tool.call({ tool: GOAL_TOOL, condition: 'x', agentId: 'agent-1' })
  expect(r.result).toMatch(/^Only the main session/)
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual([])
})

test('a failed run says so in a toast and is not retried', async ($, on) => {
  const { clock, seen } = world(on, { runFails: true })
  await start($)
  await setGoal($, 'done')
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual(['/goal done'])
  expect(seen.toasts.some(t => t.startsWith('nudgewhen: could not set the goal'))).toBe(true)
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs.length).toBe(1)
})

test('session end drops the queued goal', async ($, on) => {
  const { clock, seen } = world(on)
  await start($)
  await setGoal($, 'done')
  await $.session.end({ sessionId: 'session-a', reason: 'other', resume: { id: 'session-a' } })
  await endTurn($)
  await clock.advance(0)
  expect(seen.runs).toEqual([])
})
