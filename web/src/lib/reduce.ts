// Turns the stream of run events into the state the screen shows. Live runs and replays both go
// through here, one event at a time, so a replay looks exactly like the run it recorded.

import { AGENT_IDS } from '../types'
import { describeAction, nameOf, startNote } from './format'
import type {
  AgentId,
  Approval,
  Evidence,
  Hypothesis,
  Question,
  RunEvent,
  RunState,
  Source,
  Task,
} from '../types'

export function emptyRun(): RunState {
  const agents = Object.fromEntries(
    AGENT_IDS.map((id) => [id, { state: 'idle', target: null, doing: '', task: null, calls: 0 }]),
  ) as RunState['agents']
  return {
    id: '',
    scenario: '',
    title: '',
    objective: '',
    clock: '',
    tasks: [],
    changes: [],
    assessment: '',
    hypotheses: [],
    evidence: [],
    sources: {},
    conflicts: [],
    challenges: [],
    approvals: [],
    questions: [],
    health: {},
    history: {},
    seen: {},
    docs: {},
    agents,
    feed: [],
    humanNotes: [],
    humanPending: false,
    statusPosts: [],
    lastAction: null,
    model: { name: '', calls: 0, tokensIn: 0, tokensOut: 0 },
    limits: { model_calls: 120, tasks: 26 },
    resolved: null,
    writeup: null,
    outcome: null,
    summary: '',
    needs: '',
    debrief: null,
    truth: null,
    seq: 0,
  }
}

const KB_TOOLS = new Set(['search_knowledge', 'read_document', 'file_writeup'])

function short(text: string, max: number) {
  return text.length > max ? text.slice(0, max - 3).trimEnd() + '...' : text
}

/** What an agent is doing, in plain words, from the tool it just called. */
export function describeCall(tool: string, args: Record<string, unknown>): string {
  const s = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '')
  switch (tool) {
    case 'query_logs':
      return s('contains') ? `searching logs for "${short(s('contains'), 22)}"` : 'reading logs'
    case 'query_metrics':
      return s('metric') ? `reading ${s('metric').replaceAll('_', ' ')}` : 'reading metrics'
    case 'get_deploy_history':
      return 'checking recent releases'
    case 'get_topology':
      return 'tracing dependencies'
    case 'check_health':
      return 'checking health'
    case 'search_knowledge':
      return `searching for "${short(s('query'), 30)}"`
    case 'read_document':
      return `reading ${s('doc_id')}`
    case 'file_writeup':
      return 'filing the write-up'
    case 'propose_action':
      return `proposing: ${s('action').replaceAll('_', ' ')}`
    case 'post_status_update':
      return 'drafting a status update'
    case 'submit_report':
      return 'reporting to the board'
    case 'submit_challenge':
      return 'giving a verdict'
    case 'ask_user':
      return 'asking you a question'
    case 'revise_plan':
      return 'revising the plan'
    case 'declare_resolved':
      return 'watching health for five minutes'
    case 'hand_over':
      return 'handing over to you'
    default:
      return tool.replaceAll('_', ' ')
  }
}

function docOf(ref: string): string | null {
  const m = /^KB:([^#]+)/.exec(ref)
  return m ? m[1] : null
}

/** Applies one event. Returns a new top-level object; nested values are replaced, never mutated. */
export function reduce(prev: RunState, e: RunEvent, services: Set<string>): RunState {
  const run: RunState = { ...prev, seq: e.seq, clock: e.clock || prev.clock }
  const setAgent = (id: AgentId, patch: Partial<RunState['agents'][AgentId]>) => {
    run.agents = { ...run.agents, [id]: { ...run.agents[id], ...patch } }
  }
  // A line goes in whole. The panel folds it to two lines, and "More" has to open all of it.
  const feed = (kind: RunState['feed'][number]['kind'], text: string, agent?: AgentId) => {
    run.feed = [...run.feed.slice(-80), { seq: e.seq, clock: e.clock, kind, text, agent }]
  }
  const agent = e.agent as AgentId | undefined

  switch (e.type) {
    case 'run.started': {
      run.id = e.id as string
      run.scenario = (e.scenario as string) || ''
      run.title = e.title as string
      run.objective = e.objective as string
      run.limits = (e.limits as RunState['limits']) ?? run.limits
      break
    }
    case 'world.updated': {
      run.health = e.services as RunState['health']
      run.history = e.history as RunState['history']
      break
    }
    case 'model.call': {
      run.model = {
        name: e.model as string,
        calls: e.n as number,
        tokensIn: run.model.tokensIn + ((e.tokens_in as number) || 0),
        tokensOut: run.model.tokensOut + ((e.tokens_out as number) || 0),
      }
      break
    }
    case 'agent.state': {
      if (!agent) break
      const state = e.state as RunState['agents'][AgentId]['state']
      if (state === 'idle') setAgent(agent, { state, doing: '', target: null, task: null })
      else if (state === 'thinking')
        setAgent(agent, {
          state,
          doing: run.agents[agent].doing || 'thinking',
          target: run.agents[agent].target ?? (agent === 'commander' ? 'desk' : null),
        })
      else if (state === 'waiting') setAgent(agent, { state, doing: agent === 'commander' ? 'waiting for your answer' : 'waiting for your decision' })
      else setAgent(agent, { state })
      break
    }
    case 'tool.call': {
      if (!agent) break
      const args = (e.args ?? {}) as Record<string, unknown>
      const tool = e.tool as string
      let target = run.agents[agent].target
      const svc = typeof args.service === 'string' && services.has(args.service) ? args.service : null
      if (agent === 'commander') target = 'desk'
      else if (KB_TOOLS.has(tool)) target = 'lib'
      else if (svc) target = svc
      if (svc && agent !== 'commander' && tool !== 'propose_action') run.seen = { ...run.seen, [svc]: true }
      if (tool === 'read_document' && typeof args.doc_id === 'string')
        run.docs = { ...run.docs, [args.doc_id.replace(/^KB:/, '').split('#')[0]]: true }
      setAgent(agent, { state: 'tool', target, doing: describeCall(tool, args), calls: run.agents[agent].calls + 1 })
      break
    }
    case 'tool.result': {
      if (!agent) break
      const tool = e.tool as string
      if (['revise_plan', 'submit_report', 'submit_challenge'].includes(tool)) break
      // An approved change gets its own line when it is carried out.
      if (tool === 'propose_action' && e.ok) break
      const where = run.agents[agent].target
      let text = (e.summary as string) || tool
      if (where && where !== 'lib' && where !== 'desk') {
        // Say where once, by the name on the map, even when the tool's own summary starts with the id.
        while (text.startsWith(`${where}: `) || text.startsWith(`${where} `)) text = text.slice(where.length).replace(/^[:\s]+/, '')
        text = `${nameOf(where)}: ${text}`
      }
      feed(e.ok ? 'tool' : 'fail', text, agent)
      if (typeof e.ref === 'string') {
        const doc = docOf(e.ref)
        if (doc) run.docs = { ...run.docs, [doc]: true }
      }
      break
    }
    case 'task.updated': {
      const task = e.task as Task
      const i = run.tasks.findIndex((t) => t.id === task.id)
      run.tasks = i < 0 ? [...run.tasks, task] : run.tasks.map((t) => (t.id === task.id ? task : t))
      if (task.status === 'running') {
        const cur = run.agents[task.owner]
        setAgent(task.owner, {
          task: task.id,
          target: cur.target ?? (task.owner === 'librarian' ? 'lib' : task.service),
          state: cur.state === 'idle' ? 'thinking' : cur.state,
          doing: cur.doing || startNote(run.tasks, task.id),
        })
      }
      break
    }
    case 'plan.revised': {
      const added = (e.added as Task[]) ?? []
      const known = new Set(run.tasks.map((t) => t.id))
      run.tasks = [...run.tasks, ...added.filter((t) => !known.has(t.id))]
      run.assessment = (e.assessment as string) || run.assessment
      const cancelledIds = (e.cancelled as string[]) ?? []
      if (!added.length && !cancelledIds.length) break
      const byHuman = run.humanPending
      run.humanPending = false
      run.changes = [
        ...run.changes,
        {
          revision: e.revision as number,
          reason: (e.reason as string) || '',
          added: added.map((t) => t.id),
          cancelled: cancelledIds,
          clock: e.clock,
          byHuman,
        },
      ]
      feed('plan', `Plan v${e.revision}: ${(e.reason as string) || 'revised'}`, 'commander')
      break
    }
    case 'plan.reviewed': {
      run.assessment = (e.assessment as string) || run.assessment
      break
    }
    case 'hypothesis.updated': {
      const h = e.hypothesis as Hypothesis
      const i = run.hypotheses.findIndex((x) => x.id === h.id)
      run.hypotheses = i < 0 ? [...run.hypotheses, h] : run.hypotheses.map((x) => (x.id === h.id ? h : x))
      break
    }
    case 'evidence.added': {
      const ev = { ...(e.evidence as Evidence), clock: e.clock, seq: e.seq }
      run.evidence = [...run.evidence, ev]
      const sources = (e.sources as Record<string, Source>) ?? {}
      run.sources = { ...run.sources, ...sources }
      const seen = { ...run.seen }
      const docs = { ...run.docs }
      for (const src of Object.values(sources)) {
        if (src.service && services.has(src.service)) seen[src.service] = true
        const doc = docOf(src.ref)
        if (doc) docs[doc] = true
      }
      run.seen = seen
      run.docs = docs
      break
    }
    case 'conflict.added': {
      const c = e.conflict as RunState['conflicts'][number]
      run.conflicts = [...run.conflicts, { ...c, clock: e.clock, seq: e.seq }]
      run.sources = { ...run.sources, ...((e.sources as Record<string, Source>) ?? {}) }
      feed('note', `Sources disagree: ${c.recommendation}`, c.by)
      break
    }
    case 'challenge.added': {
      const c = e.challenge as RunState['challenges'][number]
      run.challenges = [...run.challenges, { ...c, clock: e.clock, seq: e.seq }]
      feed('note', `Verdict on theory ${c.hypothesis}: ${c.verdict}. ${c.summary}`, 'skeptic')
      break
    }
    case 'question.asked': {
      // Open until question.answered arrives, whatever the saved record carries.
      run.questions = [...run.questions, { ...(e.question as Question), answer: null }]
      break
    }
    case 'question.answered': {
      run.questions = run.questions.map((q) => (q.id === e.id ? { ...q, answer: e.answer as string } : q))
      feed('human', `You answered: ${e.answer as string}`)
      break
    }
    case 'approval.requested': {
      const a = { ...(e.approval as Approval), clock: e.clock }
      run.approvals = [...run.approvals, a]
      if (a.service) setAgent(a.by, { target: a.service })
      feed('gate', `Waiting for you: ${a.kind === 'status_update' ? 'post a status update' : describeAction(a.action, a.service, a.params ?? {})}`, a.by)
      break
    }
    case 'approval.resolved': {
      run.approvals = run.approvals.map((a) =>
        a.id === e.id
          ? { ...a, status: e.decision as Approval['status'], note: (e.note as string) || '', params: (e.params as Approval['params']) ?? a.params }
          : a,
      )
      feed('gate', `You ${e.decision}${e.note ? `: ${e.note as string}` : ''}`)
      break
    }
    case 'action.executed': {
      run.lastAction = {
        seq: e.seq,
        service: e.service as string,
        accepted: e.accepted as boolean,
        message: e.message as string,
      }
      run.approvals = run.approvals.map((a) => (a.id === e.approval ? { ...a, outcome: e.message as string } : a))
      feed('action', e.message as string, 'operator')
      break
    }
    case 'status.posted': {
      run.statusPosts = [...run.statusPosts, { clock: e.clock, audience: e.audience as string, text: e.text as string }]
      feed('action', `Status update posted to ${e.audience}`, 'operator')
      break
    }
    case 'user.message': {
      run.humanNotes = [...run.humanNotes, { clock: e.clock, text: e.text as string }]
      run.humanPending = true
      feed('human', `You said: ${e.text as string}`)
      break
    }
    case 'incident.resolved': {
      run.resolved = { root_cause: e.root_cause as string, fix: e.fix as string, summary: e.summary as string }
      break
    }
    case 'writeup.filed': {
      run.writeup = { id: e.id as string, title: e.title as string, markdown: e.markdown as string }
      run.docs = { ...run.docs, [e.id as string]: true }
      break
    }
    case 'run.finished': {
      run.outcome = e.outcome as string
      run.summary = (e.summary as string) || ''
      run.needs = (e.needs as string) || ''
      run.debrief = e.debrief as RunState['debrief']
      run.truth = (e.truth as RunState['truth']) ?? null
      run.agents = Object.fromEntries(
        AGENT_IDS.map((id) => [id, { ...run.agents[id], state: 'idle', target: null, doing: '', task: null }]),
      ) as RunState['agents']
      break
    }
  }
  return run
}
