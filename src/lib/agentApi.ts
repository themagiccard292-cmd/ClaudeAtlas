import { useMemo } from 'react'
import { useStore, mergeAgents } from '../store'
import type { AgentInfo } from '../types'
import { client } from './backend'

/** Every agent this person can see: this computer's own plus the account's (which may run on another computer). */
export function useAllAgents(): AgentInfo[] {
  const local = useStore((s) => s.agents)
  const account = useStore((s) => s.accountAgents)
  return useMemo(() => mergeAgents(local, account), [local, account])
}

/** The id the host computer uses for the local copy of an account agent (matches backend local_agent_id). */
export const localCopyId = (a: AgentInfo): string => (a.account ? 'c' + a.account.row.replace(/-/g, '').slice(0, 7) : a.id)

const defOf = (a: AgentInfo) => ({ name: a.name, role: a.role, provider: a.provider, model_ref: a.model_ref ?? null, mode: a.mode, interval_min: a.interval_min, enabled: a.enabled, browser: a.browser, computers: a.computers, autonomy: a.autonomy })

/** One set of actions for both kinds of agent: local ones talk to this computer, account ones go through the account. */
export const agentApi = {
  run: (a: AgentInfo) => client.send(a.account ? { type: 'cloud.agents.run', id: a.account.row } : { type: 'agents.run', id: a.id }),
  stop: (a: AgentInfo) => client.send(a.account ? { type: 'cloud.agents.stop', id: a.account.row } : { type: 'agents.stop', id: a.id }),
  message: (a: AgentInfo, text: string) => client.send(a.account ? { type: 'cloud.agents.message', id: a.account.row, text } : { type: 'agents.message', id: a.id, text }),
  loadLog: (a: AgentInfo) => client.send(a.account ? { type: 'cloud.agents.log', id: a.account.row } : { type: 'agents.log', id: a.id }),
  setEnabled: (a: AgentInfo, enabled: boolean) => client.send(a.account ? { type: 'cloud.agents.save', id: a.account.row, host: a.account.host, ...defOf(a), enabled } : { type: 'agents.save', ...a, enabled }),
  remove: (a: AgentInfo) => client.send(a.account ? { type: 'cloud.agents.delete', id: a.account.row } : { type: 'agents.delete', id: a.id }),
}
