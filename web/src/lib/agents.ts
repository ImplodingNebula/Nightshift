// One colour per agent, used the same way everywhere: its light on the map, its tasks in the plan,
// its findings in the evidence list and its card in the crew strip.

import type { AgentId } from '../types'

export const AGENTS: Record<AgentId, { name: string; color: string; role: string }> = {
  commander: { name: 'Commander', color: '#ffd166', role: 'Plans and re-plans' },
  investigator: { name: 'Investigator', color: '#4cc9f0', role: 'Reads logs, metrics and releases' },
  librarian: { name: 'Librarian', color: '#b89bff', role: 'Reads runbooks and past incidents' },
  operator: { name: 'Operator', color: '#7be08a', role: 'Proposes changes, behind the gate' },
  skeptic: { name: 'Skeptic', color: '#e8eef7', role: 'Tries to break the leading theory' },
}

export const HEALTH_COLOR = { ok: '#8497bd', degraded: '#ff9a3d', failing: '#ff4d3d' } as const
