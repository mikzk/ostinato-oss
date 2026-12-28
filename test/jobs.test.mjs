import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { gitHome } from '../fixtures/git-home.mjs'
import { add, list, move, setPr, statsOf } from '../bin/jobs.mjs'

const temp = t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const dir of ['jobs', 'inbox/done']) fs.mkdirSync(path.join(home, dir), { recursive: true })

  return home
}

test('札:順に進み、飛ばせず、理由が要る', t => {
  const home = temp(t)
  assert.throws(() => add(home, '題', ''), /どこから/)
  assert.equal(add(home, '題', '人').id, 1)
  assert.throws(() => move(home, 1, 'ready', 'x'), /進めません/)
  assert.throws(() => move(home, 1, '実装中', ' '), /理由/)
  for (const state of ['実装中', '監査中', 'ready', '本番の確認', '終わり']) move(home, 1, state, '見た', state === '監査中' ? '12' : undefined)
  const [job] = list(home)
  assert.deepEqual([job.state, job.pr, job.log.length], ['終わり', '12', 6])
  assert.throws(() => move(home, 1, '実装中', 'x'), /進めません/)
})

test('札:人の OK を待たずに、拾ってから ready まで進める。監査は飛ばせない', t => {
  const home = temp(t)
  add(home, 'a', 'Slack')
  for (const state of ['計画した', '実装中', '監査中', 'ready']) move(home, 1, state, 'x')
  assert.equal(list(home)[0].state, 'ready')
  add(home, 'b', 'x')
  assert.throws(() => move(home, 2, '監査中', 'x'), /進めません/)
  move(home, 2, '実装中', 'x')
  assert.throws(() => move(home, 2, 'ready', 'x'), /進めません/)
})

test('札:監査の差し戻しは 2 回まで直し、3 回目は止まった。理由を書いて止めた後は、また 2 回', t => {
  const home = temp(t)
  add(home, 'a', 'x')
  move(home, 1, '実装中', 'x')
  for (let i = 0; i < 2; i++) {
    move(home, 1, '監査中', 'x')
    move(home, 1, '実装中', '実装: 差し戻し')
  }
  move(home, 1, '監査中', 'x')
  assert.throws(() => move(home, 1, '実装中', '実装: 差し戻し'), /2 回/)
  move(home, 1, '止まった', '原因を見直す')
  move(home, 1, '実装中', '別の形にした')
  move(home, 1, '監査中', 'x')
  assert.equal(move(home, 1, '実装中', '範囲：x').returns, 1)
  // 回数は数え直しても、原因の記録は残る。
  assert.equal(list(home)[0].causes.length, 3)
})

test('札:戻す時は原因が要る。監査と人のレビューを分けて数える。記録の無い古い札も読める', t => {
  const home = temp(t)
  add(home, 'a', 'x')
  add(home, 'b', 'x')
  assert.deepEqual(statsOf(list(home)), [])
  for (const state of ['実装中', '監査中']) move(home, 1, state, 'x')
  for (const note of ['差し戻し', '失敗の扱い', '例外で全部止まる。失敗の扱い: x']) assert.throws(() => move(home, 1, '実装中', note), /原因から/)
  assert.equal(list(home)[0].state, '監査中')
  move(home, 1, '実装中', '失敗の扱い: 例外で全部止まる')
  for (const state of ['監査中', 'ready']) move(home, 1, state, 'x')
  assert.throws(() => move(home, 1, '実装中', '人の差し戻し'), /原因から/)
  move(home, 1, '実装中', '失敗の扱い:文が画面に出る')
  move(home, 1, '監査中', 'x')
  move(home, 1, '実装中', '画面: 崩れ')
  assert.deepEqual(statsOf(list(home)), [{ cause: '失敗の扱い', audit: 1, review: 1 }, { cause: '画面', audit: 1, review: 0 }])
})

test('札:PR の番号は、状態を変えずに付けられる', t => {
  const home = temp(t)
  add(home, 'a', 'x')
  for (const state of ['実装中', '監査中']) move(home, 1, state, 'x')
  for (const bad of [undefined, '', '0', '#12', '12x']) assert.throws(() => setPr(home, 1, bad), /数字/)
  setPr(home, 1, '34')
  const [job] = list(home)
  assert.deepEqual([job.state, job.pr, job.returns], ['監査中', '34', 0])
  move(home, 1, '終わり', 'x')
  assert.throws(() => setPr(home, 1, '12'), /終わって/)
})

test('札:実装と監査の数は縛らない。人のレビューを待つ ready だけ、5 件ちょうどまで', t => {
  const home = temp(t)
  for (let id = 1; id <= 6; id++) {
    add(home, `n${id}`, 'x')
    move(home, id, '実装中', 'x')
  }
  for (let id = 1; id <= 6; id++) move(home, id, '監査中', 'x')
  for (let id = 1; id <= 5; id++) move(home, id, 'ready', 'x')
  assert.throws(() => move(home, 6, 'ready', 'x'), /5 件まで/)
  move(home, 1, '本番の確認', 'x')
  assert.equal(move(home, 6, 'ready', 'x').state, 'ready')
})

test('入口:指揮と担当は、OK・再開・指示の書き込みができない。止めることは誰でもできる', t => {
  const home = temp(t)
  const origin = gitHome(home)
  // このテストを AI が流しても、人が打った時と同じ条件で見る。
  const bare = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CODEX_|CLAUDE)/.test(name)))
  let more = {}
  const run = (role, ...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/ostinato.mjs'), ...args], { encoding: 'utf8', env: { ...bare, ...origin, ...more, OSTINATO_HOME: home, OSTINATO_ROLE: role } })
  const mode = () => JSON.parse(fs.readFileSync(path.join(home, 'control.json'), 'utf8')).mode
  assert.equal(run('', 'run').status, 0)
  assert.equal(mode(), 'run')
  assert.equal(run('code', 'pause').status, 0)
  for (const role of ['lead', 'code', 'audit']) {
    for (const args of [['run'], ['slack', 'on'], ['say', 'x'], ['open'], ['stop'], ['space']]) assert.equal(run(role, ...args).status, 1, `${role} ${args}`)
  }
  assert.equal(mode(), 'pause')
  assert.equal(run('code', 'add', 'x', 'y').status, 1)
  assert.equal(run('lead', 'add', 'x', 'y').status, 0)
  assert.equal(run('code', 'pr', '1', '12').status, 1)
  assert.equal(run('lead', 'pr', '1', '12').status, 0)
  assert.match(run('lead', 'stats').stdout, /まだ記録/)
  assert.equal(run('', 'say', '続けて').status, 0)
  // Slack の切り替えは、止める・許すと混ざらない。
  const control = () => JSON.parse(fs.readFileSync(path.join(home, 'control.json'), 'utf8'))
  assert.equal(run('', 'slack', 'on').status, 0)
  assert.deepEqual([control().slack, control().mode], [true, 'pause'])
  assert.equal(run('', 'pause').status, 0)
  assert.equal(control().slack, true)
  assert.equal(run('', 'slack', 'off').status, 0)
  assert.equal(control().slack, false)
  assert.equal(run('', 'slack').status, 1)
  assert.match(run('lead', 'inbox').stdout, /続けて/)
  const name = fs.readdirSync(path.join(home, 'inbox')).find(one => one.endsWith('.md'))
  assert.equal(run('lead', 'done', '../control.json').status, 1)
  assert.equal(run('lead', 'done', name).status, 0)
  assert.equal(run('', 'なにか').status, 1)
  // 役の無い端末で開いた AI も、人の代わりにはなれない。
  for (const mark of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_CI', 'CLAUDECODE']) {
    more = { [mark]: '1' }
    for (const args of [['run'], ['slack', 'on'], ['say', 'x']]) assert.match(run('', ...args).stderr, /人/, `${mark} ${args}`)
    assert.equal(mode(), 'pause')
  }
})

test('入口:clone してすぐ、札の置き場が無くても動く。何も許していない', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/ostinato.mjs')], { encoding: 'utf8', env: { ...process.env, OSTINATO_HOME: home, OSTINATO_HERDR: path.join(import.meta.dirname, '../fixtures/fake-herdr.mjs'), FAKE_HERDR: path.join(home, 'herdr.json') } })
  assert.equal(ran.status, 0, ran.stderr)
  assert.match(ran.stdout, /止めている/)
  assert.match(ran.stdout, /札はありません/)
})
