import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { gitHome } from '../fixtures/git-home.mjs'

test('スペース:ostinato の分だけを作って閉じ、いつもの作業場には触らない', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const dir of ['jobs', 'inbox/done']) fs.mkdirSync(path.join(home, dir), { recursive: true })
  const origin = gitHome(home)
  const file = path.join(home, 'herdr.json')
  let used = '10'
  let percent = '39'
  const run = (role, ...args) => {
    const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/ostinato.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, ...origin, OSTINATO_HOME: home, OSTINATO_ROLE: role, OSTINATO_USED: used, OSTINATO_PERCENT: percent, OSTINATO_HERDR: path.join(import.meta.dirname, '../fixtures/fake-herdr.mjs'), FAKE_HERDR: file } })

    return { ok: ran.status === 0, text: ran.stdout + ran.stderr }
  }
  const state = () => JSON.parse(fs.readFileSync(file, 'utf8'))
  const made = kind => state().calls.filter(call => call.slice(2, 4).join(' ') === kind)

  assert.equal(run('', 'space').ok, true)
  assert.equal(run('', 'open').ok, true)
  assert.match(run('', 'open').text, /もう動いています/)
  assert.deepEqual([state().spaces.at(-1).label, state().tabs.map(one => one.label)], ['ostinato', ['指揮', '見張り', '指揮']])
  // スペースは 1 つだけ。いつもの作業場に「指揮」という名前のタブがあっても、取り違えない。
  assert.deepEqual([made('workspace create').length, made('tab create').length], [1, 2])
  const [watcher, tab] = made('tab create')
  assert.ok(watcher.includes('見張り'))
  assert.match(made('pane run')[0].at(-1), /ostinato\.mjs.* watch$/)
  assert.equal(tab[tab.indexOf('--workspace') + 1], 'w2')
  assert.ok(tab.includes('OSTINATO_ROLE=lead'))
  // Codex の置き場は分けない(分けると、Windows のサンドボックスのユーザーを取り合い、管理者の許可を何度も求める)。
  assert.equal(tab.some(arg => arg.startsWith('CODEX_HOME=')), false)
  // 共有の裏方で動くと、役の印が最初に起きた担当のものになる。
  const [start] = made('agent start')
  assert.ok(start.indexOf('--no-daemon') > start.indexOf('--'))
  assert.ok(tab.find(arg => arg.startsWith('PATH=')).startsWith(`PATH=${path.join(home, 'shim')};`))

  const [lead] = state().agents
  assert.deepEqual([lead.title, lead.got?.startsWith('あなたは ostinato の「指揮」です。')], ['指揮', true])

  run('lead', 'add', '題', '人')
  const brief = path.join(home, 'brief.md')
  fs.writeFileSync(brief, 'x')
  assert.match(run('lead', 'start', '1', 'code', brief).text, /先に札を/)
  // 調査は、始める前の考える段でも、何人でも起こせる。
  for (const role of ['scout', 'scout2']) assert.equal(run('lead', 'start', '1', role, brief).ok, true)
  assert.deepEqual(made('tab create').slice(2).map(call => call[call.indexOf('--label') + 1]), ['調査 #1', '調査2 #1'])
  assert.ok(made('tab create').slice(2).every(call => call.includes('OSTINATO_ROLE=scout')))
  assert.match(run('lead', 'start', '1', 'lead', brief).text, /担当は/)
  const idle = state()
  for (const agent of idle.agents) agent.agent_status = 'done'
  fs.writeFileSync(file, JSON.stringify(idle))
  for (const role of ['scout', 'scout2']) assert.equal(run('lead', 'close', '1', role).ok, true)
  run('lead', 'move', '1', '実装中', 'x')
  assert.equal(run('code', 'start', '1', 'code', brief).ok, false)
  assert.match(run('lead', 'start', '1', 'code', brief).text, /失敗した時/)
  fs.writeFileSync(brief, ['確かめた前提', '失敗した時', '反対の立場からの指摘'].map(name => `## ${name}\nx\n`).join(''))
  assert.equal(run('lead', 'start', '1', 'code', brief).ok, true)
  assert.match(state().agents.at(-1).got, /現物と合っているか/)
  // 起こし終わった時には、もう動き出している(すぐ wait しても、前の「終わった」で返らない)。
  assert.equal(state().agents.at(-1).agent_status, 'working')
  assert.match(run('lead', 'close', '1', 'code').text, /まだ作業中/)
  const now = state()
  now.agents.at(-1).agent_status = 'done'
  fs.writeFileSync(file, JSON.stringify(now))
  assert.ok(made('tab create').at(-1).includes('OSTINATO_ROLE=code'))
  assert.equal(made('tab create').at(-1).includes('コード #1'), true)
  assert.equal(run('lead', 'close', '1', 'code').ok, true)
  assert.deepEqual(state().tabs.map(one => one.label), ['指揮', '見張り', '指揮'])

  // 見張り:変化があれば、同じタブの指揮に知らせる。同じことでは起こさない。
  const leads = () => made('agent start').filter(call => call[4] === 'lead').length
  const settle = () => {
    const now = state()
    for (const agent of now.agents) agent.agent_status = 'done'
    fs.writeFileSync(file, JSON.stringify(now))
  }
  const control = value => fs.writeFileSync(path.join(home, 'control.json'), JSON.stringify(value))
  fs.writeFileSync(path.join(home, 'inbox', 'a.md'), 'x')
  control({ mode: 'pause' })
  settle()
  assert.match(run('', 'watch', '--once').text, /止まっている/)
  control({ mode: 'run' })
  assert.match(run('', 'watch', '--once').text, /起こした: 人の指示が入った/)
  const theLead = () => state().agents.find(one => one.name === 'lead')
  assert.deepEqual([leads(), theLead().fresh, theLead().title], [1, undefined, '指揮'])
  assert.match(theLead().got, /指示が入った/)
  assert.equal(state().tabs.filter(one => one.workspace_id === 'w2' && one.label === '指揮').length, 1)
  assert.match(run('', 'watch', '--once').text, /指揮が作業中/)
  settle()
  assert.match(run('', 'watch', '--once').text, /変化なし/)
  fs.writeFileSync(path.join(home, 'inbox', 'b.md'), 'x')
  used = '85'
  assert.match(run('', 'watch', '--once').text, /利用枠 85%/)
  used = '84'
  assert.match(run('', 'watch', '--once').text, /起こした/)
  // 文脈が増えたら、タブはそのままで会話だけを新しくする。
  settle()
  percent = '40'
  fs.writeFileSync(path.join(home, 'inbox', 'c.md'), 'x')
  assert.match(run('', 'watch', '--once').text, /起こした/)
  assert.deepEqual([leads(), theLead().fresh, theLead().title], [1, 1, '指揮'])
  assert.match(theLead().got, /あなたは ostinato の「指揮」です/)
  assert.equal(run('lead', 'watch', '--once').ok, false)

  // 決まりや道具が書き換わったら、指揮を起こさずに止めて知らせる。止めた理由は、様子を見る画面に出す。
  settle()
  fs.writeFileSync(path.join(home, 'inbox', 'd.md'), 'x')
  fs.mkdirSync(path.join(home, 'bin'))
  fs.writeFileSync(path.join(home, 'bin', 'extra.mjs'), 'x')
  assert.match(run('', 'watch', '--once').text, /止めた: .*bin\/extra\.mjs/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'control.json'), 'utf8')).mode, 'pause')
  assert.equal(made('notification show').length, 1)
  assert.match(run('', 'status').text, /見張りが止めた理由: .*extra/)
  assert.match(run('', 'watch', '--once').text, /止まっている/)
  assert.equal(run('lead', 'check').ok, false)
  fs.rmSync(path.join(home, 'bin'), { recursive: true })
  assert.equal(run('lead', 'check').ok, true)

  assert.equal(run('', 'stop').ok, true)
  assert.deepEqual(state().spaces.map(one => one.workspace_id), ['w1'])
  assert.equal(state().calls.some(call => call.includes('session') && call.includes('stop')), false)
})
