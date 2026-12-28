// 試し用の herdr。頼まれた事を書き留め、スペースとタブだけを覚える。
import fs from 'node:fs'
const file = process.env.FAKE_HERDR
const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { calls: [], spaces: [{ workspace_id: 'w1', label: 'いつもの' }], tabs: [{ tab_id: 'w1:t1', workspace_id: 'w1', label: '指揮' }], agents: [] }
const args = process.argv.slice(2)
s.calls.push(args)
const at = name => args[args.indexOf(name) + 1]
const [one, two] = args[0] === '--session' ? args.slice(2) : args
let result = {}
if (one === 'session') console.log(JSON.stringify({ sessions: [{ name: 'default', running: true }] }))
if (`${one} ${two}` === 'workspace list') result = { workspaces: s.spaces }
if (`${one} ${two}` === 'workspace create') {
  s.spaces.push(result.workspace = { workspace_id: 'w2', label: at('--label') })
  s.tabs.push({ tab_id: 'w2:t1', workspace_id: 'w2', label: '1' })
}
if (`${one} ${two}` === 'workspace close') s.spaces = s.spaces.filter(space => space.workspace_id !== args[4])
if (`${one} ${two}` === 'tab list') result = { tabs: s.tabs }
if (`${one} ${two}` === 'tab create') s.tabs.push(result.tab = { tab_id: `t${s.calls.length}`, workspace_id: at('--workspace'), label: at('--label') })
if (`${one} ${two}` === 'tab close') {
  s.tabs = s.tabs.filter(tab => tab.tab_id !== args[4])
  s.agents = s.agents.filter(agent => agent.tab_id !== args[4])
}
if (`${one} ${two}` === 'pane list') result = { panes: s.tabs.map(tab => ({ pane_id: `p-${tab.tab_id}`, tab_id: tab.tab_id })) }
if (`${one} ${two}` === 'agent start') s.agents.push({ name: args[4], tab_id: at('--pane').slice(2), agent_status: process.env.FAKE_STATUS || 'done' })
// 名前の付け直しは、少し遅れて画面に出る。その前に次の文を送ると、名前にくっついてしまう。
const agent = s.agents.find(each => each.name === args[4])
if (`${one} ${two}` === 'agent prompt') {
  if (args[5] === '/new') [agent.title, agent.looked, agent.fresh] = [undefined, false, (agent.fresh ?? 0) + 1]
  else if (args[5].startsWith('/rename ')) agent.pending = args[5].slice(8)
  else if (agent.pending) agent.title = agent.pending + args[5]
  else [agent.got, agent.late] = [args[5], 2]
}
if (`${one} ${two}` === 'agent get') {
  if (agent.looked && agent.pending) [agent.title, agent.pending] = [agent.pending, undefined]
  agent.looked = true
  // 頼んでから動き出すまでは、前の「終わった」のまま。
  if (agent.late !== undefined && --agent.late === 0) agent.agent_status = 'working'
  result = { agent: { ...agent, terminal_title_stripped: `${agent.title ?? 'app'} | app` } }
}
if (`${one} ${two}` === 'agent read') result = { text: agent.screen ?? '' }
if (`${one} ${two}` === 'agent send-keys') agent.agent_status = 'done'
if (`${one} ${two}` === 'agent list') result = { agents: s.agents }
if (one !== 'session') console.log(JSON.stringify({ result }))
fs.writeFileSync(file, JSON.stringify(s))
