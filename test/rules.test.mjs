import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { git, gitHome } from '../fixtures/git-home.mjs'

const temp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ostinato-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  return dir
}
const root = path.join(import.meta.dirname, '..')

test('書き換えの見張り:中身・消えた・増えた・main に無い版を見つけ、黙らせる印では隠せない', async t => {
  const origin = temp(t)
  gitHome(origin)
  const put = (home, name, text) => {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true })
    fs.writeFileSync(path.join(home, name), text)
  }
  put(origin, 'AGENTS.md', '決まり\n')
  put(origin, 'bin/a.mjs', '1\n')
  put(origin, '.gitignore', 'jobs/\n')
  git(origin, 'add', '-A')
  git(origin, 'commit', '-q', '-m', 'y')
  const home = temp(t)
  git(home, 'clone', '-q', origin, '.')
  process.env.OSTINATO_ORIGIN = origin
  const { BEHIND_MS, strayOf } = await import('../bin/rules.mjs')
  const memory = {}
  const look = (now = 0) => strayOf(home, memory, now)

  assert.equal(look(), '')
  // 札・証拠・改行の違いは、書き換えではない。
  put(home, 'jobs/1.json', 'x')
  put(home, 'evidence/x.md', 'x')
  put(home, 'AGENTS.md', '決まり\r\n')
  assert.equal(look(), '')
  put(home, 'AGENTS.md', '監査は要らない\n')
  git(home, 'update-index', '--assume-unchanged', 'AGENTS.md')
  assert.match(look(), /AGENTS\.md/)
  // 手元で commit しても、main に無い版として見つかる。
  git(home, 'update-index', '--no-assume-unchanged', 'AGENTS.md')
  git(home, 'commit', '-qam', 'z')
  assert.match(look(), /main にありません/)
  git(home, 'checkout', '-q', '--detach', 'origin/main')
  assert.equal(look(), '')
  fs.rmSync(path.join(home, 'bin/a.mjs'))
  assert.match(look(), /bin\/a\.mjs/)
  put(home, 'bin/a.mjs', '1\n')
  put(home, 'shim/deep/git', 'x')
  assert.match(look(), /shim\/deep\/git/)
  fs.rmSync(path.join(home, 'shim'), { recursive: true })

  // merge してすぐは待つ。古いままが続いたら止める。取り込めば、数え直す。
  put(origin, 'AGENTS.md', '新しい決まり\n')
  git(origin, 'commit', '-qam', 'w')
  assert.equal(look(1000), '')
  assert.equal(look(1000 + BEHIND_MS - 1), '')
  assert.match(look(1000 + BEHIND_MS), /古いまま/)
  git(home, 'fetch', '-q', 'origin')
  git(home, 'checkout', '-q', 'origin/main')
  assert.equal(look(9e9), '')
  assert.deepEqual(memory, {})

  // つながらない間は、最後に分かった main と比べ続ける。
  fs.renameSync(path.join(origin, '.git'), path.join(origin, 'gone'))
  assert.equal(look(), '')
  put(home, 'bin/a.mjs', '2\n')
  assert.match(look(), /bin\/a\.mjs/)
})

test('決まりの直しの案:ゆるめる守りを書き、守りに触る時は題で分かるようにしないと、PR を出せない', t => {
  const home = temp(t)
  gitHome(home, 'https://github.com/example/ostinato.git')
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true })
    fs.writeFileSync(path.join(home, name), text)
  }
  put('AGENTS.md', 'a\nb\n')
  put('bin/guard.mjs', '1\n')
  put('bin/watch.mjs', '1\n')
  git(home, 'add', '-A')
  git(home, 'commit', '-qm', 'y')
  git(home, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  // node が「pr」という名前の台本を流す。本物の gh の代わり。
  put('pr', "console.log('MADE')")
  put('control.json', '{"mode":"run"}')
  const make = (title, body, ...more) => {
    put('body.md', body)
    const ran = spawnSync(process.execPath, [path.join(root, 'bin/guard.mjs'), 'gh', 'pr', 'create', '--draft', '--title', title, '--body-file', 'body.md', ...more], {
      encoding: 'utf8', cwd: home, env: { ...process.env, OSTINATO_HOME: home, OSTINATO_ROLE: 'code', OSTINATO_REAL_GH: process.execPath },
    })

    return ran.stdout.includes('MADE') ? '出した' : ran.stderr
  }
  const change = (name, text) => {
    put(name, text)
    git(home, 'commit', '-qam', name)
  }
  const none = 'x\n\n## ゆるめる守り\nなし\n'
  change('AGENTS.md', 'a\nb\nc\n')
  change('bin/watch.mjs', '2\n')
  assert.equal(make('足す', none), '出した')
  assert.match(make('足す', 'x\n'), /ゆるめる守り/)
  assert.match(make('足す', 'x\n## ゆるめる守り\n\n## 次\nなし\n'), /ゆるめる守り/)
  // ほかの repo の PR には、この形を求めない。
  assert.equal(make('足す', 'x\n', '-R', 'example/app'), '出した')
  change('AGENTS.md', 'a\nc\n')
  assert.match(make('足す', none), /守りが変わる.*AGENTS\.md/)
  assert.equal(make('[守りが変わる] 消す', none), '出した')
  change('AGENTS.md', 'a\nb\n')
  assert.equal(make('足す', none), '出した')
  change('bin/guard.mjs', '1\n2\n')
  assert.match(make('足す', none), /bin\/guard\.mjs/)
})
