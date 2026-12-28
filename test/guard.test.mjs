import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { isRunning, judge } from '../bin/guard.mjs'

const words = line => line.split(' ')
const look = (line, role) => {
  const [tool, ...args] = words(line)
  const { ok, isOutward } = judge(tool, args, role)

  return ok ? (isOutward ? '外' : '可') : '否'
}

test('git:読む・手元の操作は通し、作業用の branch への push は外に出る操作', () => {
  for (const line of ['git status', 'git -C ../wt-x log --oneline', 'git commit -m x', 'git fetch origin', 'git worktree add ../wt-y', 'git merge origin/main', 'git remote -v', 'git config --get remote.origin.url', 'git config --get-regexp ^remote\\..*\\.gh-resolved$', 'git config --get-urlmatch url.x y', 'git config --list', 'git -c core.quotepath=off status', 'git reset --soft HEAD~1']) assert.equal(look(line), '可', line)
  for (const line of ['git push origin feat/a', 'git push -u origin feat/a', 'git -C ../wt-x push origin feat/a', 'git push origin HEAD:feat/a', 'git push origin feat/a:refs/heads/feat/a']) assert.equal(look(line), '外', line)
})

test('git:main への push・強制・消す・行き先の分からない push は、書き方を変えても断る', () => {
  for (const line of [
    'git push', 'git push origin', 'git push origin main', 'git push origin HEAD', 'git push origin HEAD:main', 'git push origin x:refs/heads/main', 'git push origin MAIN',
    'git -C ../wt-x push origin main', 'git --git-dir ../a/.git push origin main', 'git push --force origin feat/a', 'git push -f origin feat/a', 'git push --force-with-lease origin feat/a',
    'git push origin +feat/a', 'git push origin :feat/a', 'git push --delete origin feat/a', 'git push --all origin', 'git push --mirror origin', 'git push origin feat/a main', 'git push origin --no-verify feat/a',
    'git push https://github.com/a/b feat/a', 'git -c alias.x=push x origin main', 'git -c remote.origin.push=main push origin feat/a', 'git config alias.p push', 'git config --add remote.origin.push main', 'git config remote.origin.url --get-regexpx', 'git config set url.x.insteadOf y', 'git remote set-url origin x',
    'git reset --hard', 'git branch -D x', 'git commit --no-verify -m x', 'git commit -nm x', 'git send-pack origin main',
  ]) assert.equal(look(line), '否', line)
})

test('gh:読むのと draft の PR は通し、merge・コメント・書き込みの api は断る', () => {
  for (const line of ['gh pr view 1', 'gh -R a/b pr list', 'gh pr checks 1 --watch', 'gh run view 1 --log', 'gh api repos/a/b/pulls', 'gh api -X GET search/code -f q=x', 'gh search prs x', 'gh auth status']) assert.equal(look(line), '可', line)
  for (const line of ['gh pr create --draft --title x', 'gh pr edit 1 --body x']) assert.equal(look(line), '外', line)
  for (const line of [
    'gh pr merge 1', 'gh -R a/b pr merge 1', 'gh pr merge --auto 1', 'gh pr create --title x', 'gh pr comment 1 --body x', 'gh pr review 1 --approve', 'gh pr close 1', 'gh repo delete a/b', 'gh workflow run x', 'gh secret set X',
    'gh auth token', 'gh auth login', 'gh alias set m merge', 'gh api -X PUT repos/a/b/pulls/1/merge', 'gh api --method=PUT x', 'gh api -XPUT x', 'gh api x -f a=b', 'gh api graphql', 'gh api x --input f', 'gh extension exec x',
  ]) assert.equal(look(line), '否', line)
})

test('ready にできるのは監査だけ', () => {
  assert.deepEqual([look('gh pr ready 1'), look('gh pr ready 1', 'code'), look('gh pr ready 1', 'audit')], ['否', '否', '外'])
})

const root = path.dirname(import.meta.dirname)
const temp = t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))

  return home
}

test('停止中か印が読めなければ、外に出す操作だけを断る', t => {
  const home = temp(t)
  assert.equal(isRunning(home), false)
  // 本物の代わりに、受け取った文字を返すだけの git を使う。
  const run = (args, mode) => {
    if (mode !== undefined) fs.writeFileSync(path.join(home, 'control.json'), mode)

    return spawnSync(process.execPath, [path.join(root, 'bin/guard.mjs'), 'git', ...args], {
      encoding: 'utf8', env: { ...process.env, OSTINATO_HOME: home, OSTINATO_REAL_GIT: process.execPath },
    })
  }
  const push = ['push', 'origin', 'feat/a']
  for (const mode of [undefined, '{"mode":"pause"}', '書きかけ{']) {
    const ran = run(push, mode)
    assert.equal(ran.status, 77)
    assert.match(ran.stderr, /停止中/)
  }
  assert.notEqual(run(push, '{"mode":"run"}').status, 77)
  assert.equal(run(['push', 'origin', 'main']).status, 77)
  assert.equal(run(['--version'], '{"mode":"pause"}').status, 0)
})

test('shim:PowerShell と bash のどちらから打っても、関所を通る', t => {
  const home = temp(t)
  const shim = path.join(root, 'shim')
  const env = { ...process.env, OSTINATO_HOME: home }
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH')
  env[key] = `${shim};${env[key]}`
  const ps = line => spawnSync('powershell.exe', ['-NoProfile', '-Command', `${line}; exit $LASTEXITCODE`], { encoding: 'utf8', env })
  const sh = line => spawnSync('C:/Program Files/Git/bin/bash.exe', ['-c', `export PATH="$(cygpath '${shim}'):$PATH"; ${line}`], { encoding: 'utf8', env })
  for (const run of [ps, sh]) {
    assert.equal(run('git push origin main').status, 77)
    assert.equal(run('gh pr merge 1').status, 77)
    assert.match(run('git --version').stdout, /^git version/)
  }
})

test('gh の中から呼ぶ git は本物になり、| の入った引数が壊れない。git の中は関所のまま', t => {
  const home = temp(t)
  // 本物の gh の代わりに、gh と同じ形で git を呼ぶ「pr」という名前の台本を node に流させる。
  fs.writeFileSync(path.join(home, 'pr'), `
    const ran = require('node:child_process').spawnSync('git config --get-regexp "^branch\\\\.x\\\\.(remote|merge)$"', { shell: true, encoding: 'utf8' })
    console.log(JSON.stringify({ status: ran.status, err: ran.stderr, path: process.env.PATH ?? process.env.Path }))`)
  const shim = path.join(root, 'shim')
  const env = { ...process.env, OSTINATO_HOME: home, OSTINATO_REAL_GH: process.execPath, OSTINATO_REAL_GIT: process.execPath }
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH')
  env[key] = `${shim};${env[key]}`
  const inside = (tool, word) => JSON.parse(spawnSync(process.execPath, [path.join(root, 'bin/guard.mjs'), tool, word, 'view'], { encoding: 'utf8', env, cwd: home }).stdout)
  const gh = inside('gh', 'pr')
  assert.equal(gh.err, '')
  assert.equal(gh.status, 1)
  assert.equal(gh.path.toLowerCase().includes(shim.toLowerCase()), false)
  fs.renameSync(path.join(home, 'pr'), path.join(home, 'status'))
  assert.equal(inside('git', 'status').path.toLowerCase().includes(shim.toLowerCase()), true)
})

test('shim:PowerShell で引用符なしの a,b を渡しても、1 つの引数のまま届く', t => {
  const home = temp(t)
  fs.writeFileSync(path.join(home, 'pr'), 'console.log(JSON.stringify(process.argv.slice(2)))')
  const env = { ...process.env, OSTINATO_HOME: home, OSTINATO_REAL_GH: process.execPath }
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-Command', `& '${path.join(root, 'shim/gh.ps1')}' pr view 3 --json number,state`], { encoding: 'utf8', env, cwd: home })
  assert.deepEqual(JSON.parse(ran.stdout), ['view', '3', '--json', 'number,state'])
})
