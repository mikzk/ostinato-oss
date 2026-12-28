// 試し用の置き場を、小さな git にする。GitHub の代わりは、その置き場自身。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const git = (home, ...args) => {
  const ran = spawnSync('C:\\Program Files\\Git\\cmd\\git.exe', ['-C', home, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', windowsHide: true })
  if (ran.status !== 0) throw new Error(ran.stderr)

  return ran.stdout.trim()
}

/** 空の commit が 1 つある main を作り、渡す環境変数を返す。 */
export const gitHome = (home, remote) => {
  git(home, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ repo: home, own: 'example/ostinato', ignoredChecks: ['Vercel'] }))
  git(home, 'commit', '-q', '--allow-empty', '-m', 'x')
  if (remote) git(home, 'remote', 'add', 'origin', remote)

  return { OSTINATO_ORIGIN: home }
}
