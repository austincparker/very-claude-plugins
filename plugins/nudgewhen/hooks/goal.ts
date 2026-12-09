import type { EngineInterface, Register } from 'claude-code'

import { logText } from './cloud'

type On = Parameters<Register>[0]

export const GOAL_TOOL = 'mcp__nudgewhen__set_goal'
/** The longest condition `/goal` takes. */
export const GOAL_MAX = 4000

const GOAL_DESCRIPTION = [
  "Sets this session's goal: runs `/goal <condition>` when the current turn ends, replacing any active goal.",
  'Pass `condition`: the complete end state the session is aiming for, written so an evaluator can verify it from the conversation: one measurable end state, the check that proves it, and the constraints that must hold.',
  `Up to ${GOAL_MAX} characters. A newer call before the turn ends replaces the queued one.`,
].join(' ')

/** The condition to queue, or the refusal the tool answers with. */
export function checkCondition(input: unknown): { condition: string } | { refusal: string } {
  const condition = typeof input === 'string' ? input.trim() : ''
  if (condition === '') return { refusal: 'Pass `condition`: the complete end state this session is aiming for. No goal was set.' }
  if (condition.length > GOAL_MAX) {
    return { refusal: `The condition is ${condition.length} characters; /goal takes at most ${GOAL_MAX}. Shorten it and call again. No goal was set.` }
  }
  return { condition }
}

const goal = {
  pending: undefined as string | undefined,
  cancel: undefined as (() => void) | undefined,
}

function drop() {
  goal.cancel?.()
  goal.cancel = undefined
  goal.pending = undefined
}

async function runGoal($: EngineInterface, condition: string) {
  if (goal.pending !== condition) return
  goal.pending = undefined
  try {
    await $.command.run({ command: 'goal', args: condition })
  } catch (err) {
    $.ui.log(`nudgewhen goal: command.run: ${logText(err)}`, { to: 'debug' })
    $.ui.toast(`nudgewhen: could not set the goal: ${logText(err)}`, { timeoutMs: 15_000 })
  }
}

/** Adds the `set_goal` tool; register.ts calls it from its session.start hook. */
export async function startGoal($: EngineInterface) {
  drop()
  await $.tool.register({
    name: 'set_goal',
    description: GOAL_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        condition: { type: 'string', description: `The complete end state, its check and its constraints; at most ${GOAL_MAX} characters.` },
      },
      required: ['condition'],
    },
  })
}

/** Drops the queued goal; register.ts calls it from its session.end hook. */
export function endGoal() {
  drop()
}

export function registerGoal(on: On): void {
  drop()

  on('tool.call', { tool: GOAL_TOOL }, async ($, e) => {
    if ((e as unknown as Record<string, unknown>).agentId !== undefined) {
      return { result: 'Only the main session sets the goal; ask it to call set_goal. No goal was set.' }
    }
    const checked = checkCondition((e as unknown as Record<string, unknown>).condition)
    if ('refusal' in checked) return { result: checked.refusal }
    const replaced = goal.pending !== undefined
    goal.pending = checked.condition
    return {
      result: `${replaced ? 'Replaced the queued goal. ' : ''}Goal queued: /goal runs with it when this turn ends, replacing any active goal.`,
    }
  }).catch((_$, _e, next) => ({ deny: `nudgewhen failed: ${logText(next.error)}` }))

  // An interrupted turn changes direction, so its queued goal is dropped.
  on('turn.complete', { isAborted: true }, async (_$, e, next) => {
    if (e.agentId === undefined) drop()
    return next(e)
  })

  // `$.command.run` rejects inside a hook the turn waits on, so the run waits for a timer after the turn ends.
  on('turn.complete', { isAborted: false }, async ($, e, next) => {
    const condition = goal.pending
    if (e.agentId === undefined && condition !== undefined) {
      goal.cancel?.()
      const timer = $.clock.after(0, () => {
        goal.cancel = undefined
        void runGoal($, condition).catch(err => $.ui.log(`nudgewhen goal: ${logText(err)}`, { to: 'debug' }))
      })
      goal.cancel = () => timer.cancel()
    }
    return next(e)
  })
}
