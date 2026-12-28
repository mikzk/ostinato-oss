// ostinato の中から git と gh を使う時の関所。shim/ の git と gh が、必ずここを通す。
// 決まりを文で頼むだけでは破られるので、してはいけない操作はここで断る。迷う形は断る。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { pathsOf, problemsOf, recordsOf } from './audit.mjs'
import { GH, GIT, HOME, OWN } from './config.mjs'
import { list } from './jobs.mjs'
import { ciOf } from './watch.mjs'

const REAL = { git: GIT, gh: GH }

/** いま動いてよいか。読めない時は止まっているとみなす。 */
export const isRunning = (home = HOME) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(home, 'control.json'), 'utf8')).mode === 'run'
  } catch {
    return false
  }
}

const no = reason => ({ ok: false, reason })
const yes = { ok: true, isOutward: false }
const outward = { ok: true, isOutward: true }

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix', '--attr-source'])

const judgePush = args => {
  const words = []
  for (const arg of args) {
    if (!arg.startsWith('-')) words.push(arg)
    else if (!['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--porcelain', '--progress', '-n', '--dry-run'].includes(arg)) {
      return no(`push の ${arg} は使えません`)
    }
  }
  const [remote, ...refs] = words
  if (remote !== 'origin' || refs.length !== 1) return no('push は「git push origin <branch 名>」の形だけです')
  const ref = refs[0]
  const to = (ref.split(':').at(-1) ?? '').replace(/^refs\/heads\//, '')
  const from = ref.split(':')[0]
  if (ref.startsWith('+') || from === '' || ref.split(':').length > 2) return no('強制の push と、branch を消す push はできません')
  if (!/^[\w][\w./-]*$/.test(to) || to === 'HEAD' || to.startsWith('refs/')) return no('push 先の branch 名を書いてください')
  if (/^(main|master|develop|production)$/i.test(to)) return no('main には push できません')

  return outward
}

const judgeGit = args => {
  let i = 0
  for (; i < args.length && args[i].startsWith('-'); i++) {
    const value = args[i] === '-c' || args[i] === '--config-env' ? args[i + 1] ?? '' : args[i]
    if (/^(?:-c|--config-env=)?(?:alias|url|core\.hookspath|core\.sshcommand|remote|push|include|includeif)\b/i.test(value)) return no('この設定を付けた git は使えません')
    if (GIT_VALUE.has(args[i])) i++
  }
  const [command, ...rest] = args.slice(i)
  if (command === 'push') return judgePush(rest)
  if (['send-pack', 'http-push', 'remote-https', 'filter-branch'].includes(command)) return no(`git ${command} は使えません`)
  if (command === 'remote' && rest.length > 0 && !['-v', 'show', 'get-url'].includes(rest[0])) return no('push 先は変えられません')
  if (command === 'config' && rest.some(arg => /^(alias|url|core\.hookspath|remote|push|include|includeif)\b/i.test(arg)) && !rest.some(arg => /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l|get|list)$/.test(arg))) return no('この設定は変えられません')
  if (command === 'reset' && rest.includes('--hard')) return no('git reset --hard は使えません')
  if (command === 'commit' && rest.some(arg => arg === '--no-verify' || /^-[a-z]*n[a-z]*$/.test(arg))) return no('hook は飛ばせません')
  if (command === 'branch' && rest.some(arg => arg === '-D')) return no('git branch -D は使えません')

  return yes
}

const READ = {
  pr: ['view', 'list', 'diff', 'checks', 'status'], run: ['view', 'list', 'watch'], repo: ['view'], issue: ['view', 'list'],
  auth: ['status'], workflow: ['view', 'list'], release: ['view', 'list'],
}

const judgeApi = args => {
  let method = ''
  let hasFields = false
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '-X' || arg === '--method') method = args[++i] ?? '?'
    else if (arg.startsWith('--method=')) method = arg.slice(9)
    else if (/^-X./.test(arg)) method = arg.slice(2).replace(/^=/, '')
    else if (/^(-f|-F|--field|--raw-field|--input)/.test(arg)) hasFields = true
  }
  if (args.some(arg => /graphql/i.test(arg))) return no('gh api の graphql は使えません')

  return method.toUpperCase() === 'GET' || (method === '' && !hasFields) ? yes : no('gh api は読むだけです')
}

const judgeGh = (args, role) => {
  const words = []
  for (let i = 0; i < args.length; i++) {
    if (words.length === 0 && (args[i] === '-R' || args[i] === '--repo')) i++
    else if (words.length === 0 && args[i].startsWith('-')) {
      if (!/^(--repo=.*|--version|--help|-h)$/.test(args[i])) return no(`gh の ${args[i]} は使えません`)
    } else words.push(args[i])
  }
  if (words.length === 0) return yes
  const [group, ...rest] = words
  if (group === 'api') return judgeApi(rest)
  if (group === 'search') return yes
  const command = rest[0]
  if (READ[group]?.includes(command)) return yes
  if (group === 'pr' && command === 'create') return rest.includes('--draft') || rest.includes('-d') ? outward : no('PR は draft で作ってください(--draft)')
  if (group === 'pr' && command === 'edit') return outward
  if (group === 'pr' && command === 'ready') return role === 'audit' ? outward : no('ready にするのは監査だけです')

  return no(`gh ${group} ${command ?? ''} は使えません(merge・コメント・削除は人がします)`)
}

/** その操作をしてよいか。`isOutward` は、外(GitHub)が変わる操作。 */
export const judge = (tool, args, role = '') => (tool === 'git' ? judgeGit(args) : tool === 'gh' ? judgeGh(args, role) : no('知らない道具です'))

/**
 * gh は中で git を呼ぶ。関所の git.cmd を通すと、`|` の入った引数を cmd が命令の区切りと読んで壊れる。
 * gh の操作はもう上で確かめたので、gh の中からは本物の git を使わせる。git の中(hook など)は関所を通したままにする。
 */
const envFor = tool => {
  if (tool !== 'gh') return process.env
  const shim = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'shim').toLowerCase()
  const env = { ...process.env }
  for (const key of Object.keys(env).filter(name => name.toUpperCase() === 'PATH')) {
    env[key] = env[key].split(';').filter(dir => path.resolve(dir || '.').toLowerCase() !== shim).join(';')
  }

  return env
}

/** `--title x`・`--title=x`・`-t x` の中身。 */
const valueOf = (args, ...names) => {
  for (let i = 0; i < args.length; i++) {
    if (names.includes(args[i])) return args[i + 1] ?? ''
    const name = names.find(one => one.startsWith('--') && args[i].startsWith(`${one}=`))
    if (name) return args[i].slice(name.length + 1)
  }

  return undefined
}
/** 変わると守りがゆるみうるもの。ここと、決まり・テストから行が消えた時は、題で分かるようにさせる。 */
const GUARDS = /^(bin\/(guard|audit|brief|jobs|rules)\.mjs|shim\/)/
const realGit = (...args) => {
  const ran = spawnSync(REAL.git, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
  if (ran.status !== 0) throw new Error((ran.stderr || 'git が読めません').trim().slice(0, 200))

  return ran.stdout.trim()
}
const isOwn = args => {
  if (!OWN) return false
  const name = (valueOf(args, '-R', '--repo') ?? realGit('remote', 'get-url', 'origin')).toLowerCase().replace(/(\.git)?\/?$/, '')

  return name === OWN.toLowerCase() || name.endsWith(`/${OWN.toLowerCase()}`) || name.endsWith(`:${OWN.toLowerCase()}`)
}

/** 自分の決まりを直す案(ostinato への PR)の、書き方の検査。ほかの repo の PR は見ない。 */
const proposalProblems = args => {
  try {
    if (!isOwn(args)) return []
    const title = valueOf(args, '--title', '-t') ?? ''
    const file = valueOf(args, '--body-file', '-F')
    const body = file === undefined ? valueOf(args, '--body', '-b') ?? '' : fs.readFileSync(file, 'utf8')
    const [, loosened = ''] = body.split(/^## ゆるめる守り[ \t]*\r?$/m)
    const rows = realGit('diff', '--numstat', '--no-renames', `origin/main...${valueOf(args, '--head', '-H') ?? 'HEAD'}`).split('\n').filter(Boolean).map(row => row.split('\t'))
    const risky = rows.filter(([, gone, name]) => GUARDS.test(name) || (/^(AGENTS\.md|test\/|templates\/)/.test(name) && gone !== '0')).map(([, , name]) => name)

    return [
      ...(loosened.split(/^## /m)[0].trim() === '' ? ['本文に「## ゆるめる守り」を付け、ゆるめるものか「なし」を書いてください'] : []),
      ...(risky.length > 0 && !title.startsWith('[守りが変わる]') ? [`題を「[守りが変わる]」で始めてください(${risky.join('、')})`] : []),
    ]
  } catch (error) {
    return [`確かめられませんでした: ${error.message}`]
  }
}

/** ready にしてよいかを、GitHub の現物と監査の記録で確かめる。理由を返す。確かめられない時も止める。 */
const readyProblems = args => {
  const rest = args.slice(args.indexOf('ready') + 1)
  if (rest.includes('--undo')) return []
  const number = rest.find(arg => /^\d+$/.test(arg))
  if (number === undefined) return ['PR の番号を書いてください(gh pr ready <番号>)']
  const at = args.findIndex(arg => arg === '-R' || arg === '--repo')
  const repo = at >= 0 ? ['--repo', args[at + 1]] : args.filter(arg => arg.startsWith('--repo='))
  const gh = (...words) => {
    const ran = spawnSync(REAL.gh, [...words, ...repo], { encoding: 'utf8', windowsHide: true, env: envFor('gh'), timeout: 30_000 })
    if (ran.status !== 0) throw new Error((ran.stderr || 'GitHub から読めません').trim().slice(0, 200))

    return ran.stdout
  }
  try {
    if (isOwn(args)) return ['ostinato の直しを ready にして merge するのは、人だけです']
    const job = list(HOME).find(one => one.pr === number && one.state !== '終わり')
    if (job === undefined) return [`PR ${number} の付いた札がありません(指揮が ostinato pr で付けます)`]
    const files = pathsOf(gh('pr', 'diff', number, '--name-only'))
    // 一覧を読んだ後に、版を読む。途中で push されたら、記録の版と合わなくなって止まる。
    const pr = JSON.parse(gh('pr', 'view', number, '--json', 'headRefOid,mergeable,statusCheckRollup'))
    const ci = ciOf(pr.statusCheckRollup)

    return [
      ...problemsOf(recordsOf(HOME, job.id), { head: pr.headRefOid, files }),
      ...(ci.isSettled && ci.isGreen ? [] : ['CI がまだ終わっていないか、落ちています']),
      ...(pr.mergeable === 'CONFLICTING' ? ['main とぶつかっています'] : []),
    ]
  } catch (error) {
    return [`確かめられませんでした: ${error.message}`]
  }
}

const main = () => {
  const [tool, ...args] = process.argv.slice(2)
  const verdict = judge(tool, args, process.env.OSTINATO_ROLE)
  const stop = reason => {
    console.error(`[ostinato の関所] ${reason}`)
    process.exit(77)
  }
  if (!verdict.ok) stop(verdict.reason)
  if (verdict.isOutward && !isRunning()) stop('いまは停止中なので、外に出す操作はできません')
  if (tool === 'gh' && verdict.isOutward && args.includes('pr') && args.includes('ready')) {
    const problems = readyProblems(args)
    if (problems.length > 0) stop(`ready にできません。${problems.join(' / ')}`)
  }
  if (tool === 'gh' && verdict.isOutward && args.includes('pr') && args.includes('create')) {
    const problems = proposalProblems(args)
    if (problems.length > 0) stop(`この PR は出せません。${problems.join(' / ')}`)
  }
  const ran = spawnSync(REAL[tool], args, { stdio: 'inherit', windowsHide: true, env: envFor(tool) })
  process.exit(ran.status ?? 1)
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
