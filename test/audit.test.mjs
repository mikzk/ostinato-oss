import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { gitHome } from '../fixtures/git-home.mjs'

import { formOf, pathsOf, problemsOf } from '../bin/audit.mjs'

const now = { head: 'aaaaaaaa1', files: ['a.ts', 'b.ts'] }
const good = { head: 'aaaaaaaa1', conclusion: '照合 OK', files: { 'a.ts': '見た', 'b.ts': '見た' }, before: [], findings: [] }
const blocker = { what: '例外で止まる', kind: '依頼を満たさない' }

test('監査の記録:版・全部のファイル・指摘・前回の分がそろった時だけ通る', () => {
  assert.deepEqual(problemsOf([good], now), [])
  assert.deepEqual(problemsOf([{ ...good, findings: [{ what: 'x', kind: '前からある' }] }], now), [])
  const no = (record, pattern) => assert.match(problemsOf([record].flat(), now).join(), pattern)
  no([], /記録がありません/)
  no({ ...good, conclusion: '' }, /記録がありません/)
  no({ ...good, head: 'bbbbbbbb1' }, /記録がありません/)
  no({ ...good, files: { 'a.ts': '見た', 'b.ts': ' ' } }, /b\.ts/)
  no({ ...good, files: { 'a.ts': '見た' } }, /b\.ts/)
  no({ ...good, findings: [blocker] }, /止める指摘/)
  no({ ...good, findings: [{ what: 'x' }] }, /止める指摘/)
  no({ ...good, before: [{ what: 'x', result: '残る' }] }, /前回/)
  no([good, { ...good, conclusion: '差し戻し' }], /差し戻して/)
  no([good, { name: 'audit2.json', isBroken: true }], /読めません/)
  // 前の版の差し戻しは、いまの版を止めない。
  assert.deepEqual(problemsOf([good, { ...good, head: 'old', conclusion: '差し戻し' }], now), [])
})

test('監査の用紙:日本語のファイル名を文字に戻す', () => {
  assert.deepEqual(pathsOf('a/b.ts\r\n"docs/2026-\\350\\207\\252 x\\"y.md"\n'), ['a/b.ts', 'docs/2026-自 x"y.md'])
})

test('監査の用紙:ファイルは空で並べ、前回止めた指摘と、残っていたものを引き継ぐ', () => {
  const last = { conclusion: '差し戻し', findings: [blocker, { what: '別件', kind: '前からある' }], before: [{ what: '古い', result: '残る' }, { what: '済み', result: '直った' }] }
  assert.deepEqual(formOf({ ...now, records: [{ conclusion: '' }, last] }), {
    head: 'aaaaaaaa1', conclusion: '', files: { 'a.ts': '', 'b.ts': '' }, before: [{ what: '例外で止まる', result: '' }, { what: '古い', result: '' }], findings: [],
  })
  assert.deepEqual(formOf({ ...now, records: [] }).before, [])
})

test('関所:記録と GitHub が合い、CI が緑の時だけ ready を通す', t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  for (const dir of ['jobs', 'evidence/1']) fs.mkdirSync(path.join(home, dir), { recursive: true })
  fs.writeFileSync(path.join(home, 'control.json'), '{"mode":"run"}')
  gitHome(home, 'https://github.com/example/app.git')
  const put = (file, value) => fs.writeFileSync(path.join(home, file), JSON.stringify(value))
  // 本物の gh の代わり。node が「pr」という名前の台本を流す。
  fs.writeFileSync(path.join(home, 'pr'), `
    const fs = require('node:fs')
    const [what] = process.argv.slice(2)
    if (what === 'diff') console.log('a.ts\\nb.ts')
    if (what === 'view') console.log(fs.readFileSync('github.json', 'utf8'))
    if (what === 'ready') console.log('READY')`)
  const ready = (...args) => {
    const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, '../bin/guard.mjs'), 'gh', 'pr', 'ready', ...args], {
      encoding: 'utf8', cwd: home, env: { ...process.env, OSTINATO_HOME: home, OSTINATO_ROLE: 'audit', OSTINATO_REAL_GH: process.execPath },
    })

    return ran.stdout.includes('READY') ? '通した' : `${ran.status} ${ran.stderr}`
  }
  const ci = (conclusion, status = 'COMPLETED') => [{ name: 'check', status, conclusion }, { context: 'Vercel', state: 'FAILURE' }]
  const github = more => put('github.json', { headRefOid: 'aaaaaaaa1', mergeable: 'MERGEABLE', statusCheckRollup: ci('SUCCESS'), ...more })
  put('jobs/1.json', { id: 1, state: '監査中', pr: '12' })
  github({})
  assert.match(ready('12'), /^77 .*記録がありません/)
  put('evidence/1/audit.json', good)
  assert.equal(ready('12'), '通した')
  assert.match(ready(), /^77 .*番号/)
  assert.match(ready('13'), /^77 .*札がありません/)
  assert.match(ready('12', '-R', 'example/ostinato'), /^77 .*人だけ/)
  for (const [more, pattern] of [[{ headRefOid: 'cccccccc1' }, /記録がありません/], [{ statusCheckRollup: ci('FAILURE') }, /CI/], [{ statusCheckRollup: ci('', 'IN_PROGRESS') }, /CI/], [{ statusCheckRollup: [] }, /CI/], [{ mergeable: 'CONFLICTING' }, /ぶつかって/]]) {
    github(more)
    assert.match(ready('12'), pattern)
  }
  fs.writeFileSync(path.join(home, 'github.json'), 'つながらない')
  assert.match(ready('12'), /^77 .*確かめられません/)
})
