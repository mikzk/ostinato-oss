import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

// 設定は読み込む時に決まるので、試し用の置き場を先に作る。
process.env.OSTINATO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
fs.writeFileSync(path.join(process.env.OSTINATO_HOME, 'config.json'), '{"ignoredChecks":["vercel"]}')
const { eventsOf, fresh, slotOf, stuckOf } = await import('../bin/watch.mjs')
after(() => fs.rmSync(process.env.OSTINATO_HOME, { recursive: true, force: true }))

const none = { inbox: [], agents: [], prs: [], jobs: [], slot: '' }
const see = more => eventsOf({ ...none, ...more })

test('見張り:担当が終わった・許可を待っている時だけ知らせ、作業中は知らせない', () => {
  assert.deepEqual(see({ agents: [{ name: 'code-1', agent_status: 'working', completion_seq: 1 }] }), [])
  for (const status of ['done', 'idle', 'blocked']) assert.equal(see({ agents: [{ name: 'code-1', agent_status: status, completion_seq: 5 }] }).length, 1)
  // 指揮自身と、いつもの作業場の担当では起きない。
  assert.deepEqual(see({ agents: ['lead', 'code', 'plan', 'audit'].map(name => ({ name, agent_status: 'done' })) }), [])
})

test('見張り:CI は終わってから。落ちた・レビューが付いた・merge された・ぶつかったを知らせる', () => {
  const pr = more => see({ prs: [{ number: 12, state: 'OPEN', headRefOid: 'a', reviewDecision: '', mergeable: 'MERGEABLE', checks: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }], ...more }] })
  const base = pr({})
  assert.equal(base.length, 1)
  assert.deepEqual(pr({ checks: [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }] }), [])
  for (const more of [{ checks: [{ name: 'check', status: 'COMPLETED', conclusion: 'FAILURE' }] }, { reviewDecision: 'CHANGES_REQUESTED' }, { state: 'MERGED' }, { mergeable: 'CONFLICTING' }, { headRefOid: 'b' }]) {
    assert.equal(fresh(pr(more), base).length, 1, JSON.stringify(more))
  }
  // 設定で外した CI(ここでは Vercel)は見ない。merge できるかの計算中でも騒がない。
  assert.deepEqual(fresh(pr({ checks: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }, { name: 'Vercel', status: '', conclusion: 'FAILURE' }] }), base), [])
  assert.deepEqual(fresh(pr({ mergeable: 'UNKNOWN' }), base), [])
  // 前のレビューの印は push しても残る。新しく付いた時だけ知らせる。
  const review = (headRefOid, at) => pr({ headRefOid, checks: [], reviewDecision: 'CHANGES_REQUESTED', latestReviews: [{ submittedAt: '2026-01-01T00:00:00Z' }, { submittedAt: at }] })
  assert.deepEqual(fresh(review('b', '2026-01-02T00:00:00Z'), review('a', '2026-01-02T00:00:00Z')), [])
  assert.equal(fresh(review('b', '2026-01-03T00:00:00Z'), review('a', '2026-01-02T00:00:00Z')).length, 1)
  // CI が動いている間でも、レビューは知らせる。
  assert.equal(pr({ reviewDecision: 'CHANGES_REQUESTED', checks: [{ name: 'check', status: 'QUEUED' }] }).length, 1)
})

test('見張り:同じことでは 2 度起こさない。指示の箱・Slack の時間・手付かずの札でも起こす', () => {
  const first = see({ inbox: ['a.md'], slot: '2026-12-28 9', jobs: [{ id: 3, state: '拾った' }, { id: 4, state: '実装中' }] })
  assert.equal(first.length, 3)
  assert.deepEqual(fresh(first, first), [])
  assert.equal(fresh(see({ inbox: ['a.md', 'b.md'] }), first).length, 1)
})

test('Slack の時間:平日の 9〜19 時、2 時間おき(日本時間)', () => {
  const at = text => slotOf(Date.parse(`${text}+09:00`))
  assert.equal(at('2026-12-28T08:59:00'), '')
  assert.equal(at('2026-12-28T09:00:00'), '2026-12-28 9')
  assert.equal(at('2026-12-28T10:59:00'), '2026-12-28 9')
  assert.equal(at('2026-12-28T11:00:00'), '2026-12-28 11')
  assert.equal(at('2026-12-28T20:59:00'), '2026-12-28 19')
  assert.equal(at('2026-12-28T21:00:00'), '')
  assert.equal(at('2026-12-27T12:00:00'), '')
})

test('固まった担当:作業中のまま画面が 20 分変わらない時だけ。秒数や回る印の動きは、変化に数えない', () => {
  const M = 60_000
  const at = (text, status = 'working') => [{ name: 'code-1', status, text }]
  let memory = stuckOf({}, at('⠧ 直しています (1m 02s • esc)'), 0).memory
  let seen = stuckOf(memory, at('⠙ 直しています (20m 59s • esc)'), 20 * M - 1)
  assert.deepEqual(seen.stuck, [])
  seen = stuckOf(seen.memory, at('⠙ 直しています (1h 21m 00s • esc)'), 20 * M)
  assert.deepEqual(seen.stuck, ['code-1'])
  // 起こし直したら、そこからまた 20 分待つ。
  seen = stuckOf(seen.memory, at('直しています (22m)'), 21 * M)
  assert.deepEqual(seen.stuck, [])
  // 画面が変わるか、番が終わっていれば固まっていない。
  assert.deepEqual(stuckOf(memory, at('テストを流しています'), 60 * M).stuck, [])
  assert.deepEqual(stuckOf(memory, at('直しています', 'done'), 60 * M).stuck, [])
})

test('決まりの直し:同じ原因で 2 回戻るごとに 1 度だけ知らせる', () => {
  const at = (audit, review) => eventsOf({ inbox: [], agents: [], prs: [], jobs: [], slot: '', causes: [{ cause: '画面', audit, review }] })
  assert.deepEqual(at(1, 0), [])
  assert.match(at(1, 1)[0].text, /画面.*2 回/)
  assert.deepEqual(fresh(at(2, 1), at(1, 1)), [])
  assert.equal(fresh(at(2, 2), at(2, 1)).length, 1)
})
