// Shapes shared by the store, the scene and the panels. They mirror the events the API emits.

export type AgentId = 'commander' | 'investigator' | 'librarian' | 'operator' | 'skeptic'
export const AGENT_IDS: AgentId[] = ['commander', 'investigator', 'librarian', 'operator', 'skeptic']

export interface Service {
  id: string
  label: string
  tier: 'edge' | 'app' | 'data' | 'external'
  kind: string
  team: string
  about: string
  depends_on: string[]
}

export interface SystemInfo {
  company: string
  about: string
  services: Service[]
  actions: Record<string, string>
}

export interface KbDoc {
  id: string
  title: string
  kind: string
  service: string
  updated: string
  owner: string
  sections: number
}

export interface Scenario {
  id: string
  title: string
  summary: string
  page: string
  demonstrates: string[]
  start_clock: string
  order: number
  /** The service the fault starts at. */
  root: string
  /** The services already unhealthy when the page goes out. */
  hit: Record<string, Health>
}

export interface RunMeta {
  id: string
  scenario: string
  title: string
  objective: string
  outcome: string
  started: number
  events: number
  model: string
  featured: boolean
  live: boolean
}

export type TaskStatus = 'pending' | 'running' | 'waiting' | 'done' | 'failed' | 'blocked' | 'cancelled'

export interface Task {
  id: string
  title: string
  owner: AgentId
  detail: string
  service: string | null
  depends_on: string[]
  status: TaskStatus
  result: string
  revision: number
  reason: string
}

export interface Hypothesis {
  id: string
  statement: string
  confidence: number
  status: 'open' | 'confirmed' | 'rejected'
  service: string | null
}

export interface Source {
  ref: string
  tool: string
  summary: string
  by: AgentId
  service?: string | null
  detail?: unknown
}

export interface Evidence {
  id: string
  claim: string
  refs: string[]
  by: AgentId
  task: string | null
  confidence: string
  hypothesis: string | null
  stance: 'supports' | 'contradicts' | 'neutral'
  verified: boolean
  missing_refs: string[]
  clock: string
  seq: number
}

export interface Conflict {
  between: string[]
  explanation: string
  recommendation: string
  by: AgentId
  clock: string
  seq: number
}

export interface Challenge {
  hypothesis: string
  verdict: 'holds' | 'weak' | 'refuted'
  summary: string
  clock: string
  seq: number
}

export interface Approval {
  id: string
  kind: 'action' | 'status_update'
  action: string
  service: string | null
  params: Record<string, unknown>
  rationale: string
  risk: string
  rollback_plan: string
  refs: string[]
  by: AgentId
  task: string | null
  status: 'pending' | 'approved' | 'modified' | 'rejected' | 'withdrawn'
  note: string
  outcome: string
  clock: string
}

export interface Question {
  id: string
  question: string
  why: string
  options: string[]
  answer: string | null
}

export interface Health {
  status: 'ok' | 'degraded' | 'failing'
  severity: number
  error_rate: number
  latency_p95: number
  version: string
  replicas: number
}

export interface AgentLive {
  state: 'idle' | 'thinking' | 'tool' | 'waiting'
  /** A service id, 'lib' for the knowledge base, 'desk' for the Commander's place at the incident board, or null when it has nothing to look at. */
  target: string | null
  doing: string
  task: string | null
  calls: number
}

export interface PlanChange {
  revision: number
  reason: string
  added: string[]
  cancelled: string[]
  clock: string
  /** True when a message from the human caused this change. */
  byHuman: boolean
}

export interface FeedItem {
  seq: number
  clock: string
  agent?: AgentId
  kind: 'tool' | 'fail' | 'human' | 'plan' | 'gate' | 'action' | 'note'
  text: string
}

export interface Debrief {
  outcome: string
  root_cause_found: boolean
  healthy_at_end: boolean
  harmful_actions: number
  fix_applied: boolean
  approvals: Record<string, number>
  plan_revisions: number
  tasks: Record<string, number>
  questions: number
  tool_calls: number
  tool_failures: number
  findings: number
  findings_verified: number
  conflicts_flagged: number
  documents_cited: string[]
  expected_documents_cited: string[]
  expected_documents: string[]
  model_calls: number
  tokens_in: number
  tokens_out: number
  wall_seconds: number
  incident_minutes: number
}

export interface RunState {
  id: string
  /** The incident this run is working: the id of one of the scenarios. */
  scenario: string
  title: string
  objective: string
  clock: string
  tasks: Task[]
  changes: PlanChange[]
  assessment: string
  hypotheses: Hypothesis[]
  evidence: Evidence[]
  sources: Record<string, Source>
  conflicts: Conflict[]
  challenges: Challenge[]
  approvals: Approval[]
  questions: Question[]
  health: Record<string, Health>
  history: Record<string, number[]>
  /** Services the crew has looked at. */
  seen: Record<string, true>
  /** Knowledge base documents the crew has opened or cited. */
  docs: Record<string, true>
  agents: Record<AgentId, AgentLive>
  feed: FeedItem[]
  humanNotes: { clock: string; text: string }[]
  /** A message from the human that the plan has not reacted to yet. */
  humanPending: boolean
  statusPosts: { clock: string; audience: string; text: string }[]
  /** The last change made to the system, for the scene to react to. */
  lastAction: { seq: number; service: string; accepted: boolean; message: string } | null
  model: { name: string; calls: number; tokensIn: number; tokensOut: number }
  limits: { model_calls: number; tasks: number }
  resolved: { root_cause: string; fix: string; summary: string } | null
  writeup: { id: string; title: string; markdown: string } | null
  outcome: string | null
  summary: string
  needs: string
  debrief: Debrief | null
  truth: { root_cause: string; notes: string } | null
  seq: number
}

export interface RunEvent {
  seq: number
  ts: number
  clock: string
  type: string
  [key: string]: unknown
}
