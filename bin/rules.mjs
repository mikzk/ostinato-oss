// 決まりと道具が、人の OK なしに変わっていないか。手元のファイルを、GitHub の main と突き合わせる。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { GIT, OWN } from './config.mjs'

const URL = process.env.OSTINATO_ORIGIN || (OWN && `https://github.com/${OWN}.git`)
/** main より古いままでよい時間。merge してから手元に取り込むまでの間。 */
export const BEHIND_MS = 10 * 60_000
/** 余分なファイルが増えても困る所。 */
const CODE = ['bin', 'shim', 'templates']

const run = (home, args) => spawnSync(GIT, ['-C', home, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 })
const git = (home, ...args) => {
  const ran = run(home, args)
  if (ran.status !== 0) throw new Error(`git ${args[0]}: ${(ran.stderr || ran.error?.message || '').trim().slice(0, 200)}`)

  return ran.stdout
}

/** git に入る形(改行は LF)での、ファイルの印。 */
const shaOf = file => {
  const text = Buffer.from(fs.readFileSync(file, 'latin1').replace(/\r\n/g, '\n'), 'latin1')

  return createHash('sha1').update(`blob ${text.length}\0`).update(text).digest('hex')
}

const walk = (home, dir) => {
  const full = path.join(home, dir)
  if (!fs.existsSync(full)) return []

  return fs.readdirSync(full, { withFileTypes: true }).flatMap(one => (one.isDirectory() ? walk(home, `${dir}/${one.name}`) : [`${dir}/${one.name}`]))
}

/** 版 `sha` と違うファイル。`git diff` は手元の印(assume-unchanged)で黙らせられるので、中身から比べる。 */
export const changedOf = (home, sha) => {
  const files = new Map(git(home, 'ls-tree', '-r', '-z', sha).split('\0').filter(Boolean).map(line => {
    const [meta, name] = line.split('\t')

    return [name, meta.split(' ')[2]]
  }))
  const changed = [...files].filter(([name, want]) => {
    const file = path.join(home, name)

    return !fs.existsSync(file) || shaOf(file) !== want
  }).map(([name]) => name)

  return [...changed, ...CODE.flatMap(dir => walk(home, dir)).filter(name => !files.has(name))]
}

let known
/**
 * 止める理由。無ければ空文字。`memory` は、古いままになった時刻を覚えておく入れ物。
 * GitHub につながらない時は、最後に分かった main と比べる。一度も分からなければ、比べられないので止めない(push もできない)。
 */
export const strayOf = (home, memory, now) => {
  if (!URL) return ''
  const asked = run(home, ['ls-remote', URL, 'refs/heads/main'])
  const main = asked.status === 0 ? /^[0-9a-f]{40}/.exec(asked.stdout)?.[0] : undefined
  known = main ?? known
  if (known === undefined) return ''
  const head = git(home, 'rev-parse', 'HEAD').trim()
  if (head !== known) {
    if (run(home, ['cat-file', '-e', `${known}^{commit}`]).status !== 0) git(home, 'fetch', '--quiet', URL, 'refs/heads/main')
    if (run(home, ['merge-base', '--is-ancestor', head, known]).status !== 0) return '手元の版が、GitHub の main にありません'
  }
  const changed = changedOf(home, head)
  if (changed.length > 0) return `GitHub の main と違うファイルがあります: ${changed.join('、')}`
  if (head === known) {
    delete memory.behindSince

    return ''
  }
  memory.behindSince ??= now

  return now - memory.behindSince >= BEHIND_MS ? '手元の版が、GitHub の main より古いままです' : ''
}
