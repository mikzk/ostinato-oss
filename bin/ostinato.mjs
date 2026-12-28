// ostinato の入口。人と指揮の両方が使う。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { KINDS, fileOf, formOf, pathsOf, recordsOf } from './audit.mjs'
import { missingOf } from './brief.mjs'
import { FLOW_DECK, HOME, OWN, REPO, SESSION, SPACE } from './config.mjs'
import { isRunning } from './guard.mjs'
import { add, list, load, move, setPr, statsOf } from './jobs.mjs'
import { strayOf } from './rules.mjs'
import { eventsOf, fresh, slotOf, stuckOf } from './watch.mjs'

const RULES = path.join(HOME, 'AGENTS.md').replace(/\\/g, '/')
const HELP = `ostinato — ostinato(いつもの作業場とは別のスペースで動く)

人が使う
  ostinato                様子を見る
  ostinato space          herdr に「ostinato」のスペースを作る(AI は起こさない)
  ostinato open           スペースに指揮と見張りを起こす
  ostinato run / pause    外に出す操作(push・PR)を許す / 止める
  ostinato slack on / off Slack から依頼を拾う / 拾わない
  ostinato check          決まりと道具が、GitHub の main と同じかを見る
  ostinato stop           止めて、スペースごと閉じる(いつもの作業場は閉じない)
  ostinato say "指示"      指揮への指示を入れる
  ostinato watch          見張り(open が「見張り」のタブで動かす)

指揮が使う
  ostinato add "題" "どこから来たか"
  ostinato move <番号> <状態> "確かめたこと" [PR 番号]
                         監査中・ready から実装中へ戻す時は「失敗の扱い: …」のように原因から書く
  ostinato pr <番号> <PR 番号>     札に PR を付ける(状態は変えない)
  ostinato stats          戻した原因の集計
  担当は scout(調査)・code(コード)・audit(監査)。同じ役を増やす時は scout2・code2 のように書く
  ostinato start <番号> <担当> "依頼文のファイル"
  ostinato read <番号> <担当>      担当の画面を読む
  ostinato wait <番号> <担当>      担当が終わるまで待つ
  ostinato close <番号> <担当>     担当を閉じる
  ostinato inbox / ostinato done <ファイル名>`

const env = () => {
  const out = { ...process.env }
  for (const name of Object.keys(out)) if (/^(HERDR_|CODEX_|NO_COLOR$|CLAUDE)/.test(name)) delete out[name]
  const key = Object.keys(out).find(name => name.toUpperCase() === 'PATH') ?? 'PATH'
  const shim = path.join(HOME, 'shim')
  if (!out[key].toLowerCase().startsWith(shim.toLowerCase())) out[key] = `${shim};${path.join(HOME, 'bin')};${out[key]}`

  return { ...out, OSTINATO_HOME: HOME }
}
const HERDR = process.env.OSTINATO_HERDR ? [process.execPath, process.env.OSTINATO_HERDR] : ['herdr']
const runHerdr = args => spawnSync(HERDR[0], [...HERDR.slice(1), ...args], { encoding: 'utf8', env: env(), windowsHide: true })
const herdr = (...args) => {
  const ran = runHerdr(['--session', SESSION, ...args])
  if (ran.status !== 0) throw new Error(`herdr ${args.slice(0, 2).join(' ')}: ${(ran.stderr || ran.stdout || '').trim().slice(0, 300)}`)
  try {
    return JSON.parse(ran.stdout).result
  } catch {
    return ran.stdout
  }
}
const isUp = () => JSON.parse(runHerdr(['session', 'list', '--json']).stdout).sessions.some(one => one.name === SESSION && one.running)
const spaceOf = () => (isUp() ? herdr('workspace', 'list').workspaces.find(one => one.label === SPACE) : undefined)
/**
 * スペースの中の端末にだけ渡すもの。
 * Codex の置き場(CODEX_HOME)は分けない。分けると、Windows のサンドボックスのユーザーを取り合い、管理者の許可を何度も求める。
 */
const given = role => {
  const from = env()
  const key = Object.keys(from).find(name => name.toUpperCase() === 'PATH')

  return [`PATH=${from[key]}`, `OSTINATO_HOME=${HOME}`, ...(role ? [`OSTINATO_ROLE=${role}`] : [])].flatMap(one => ['--env', one])
}
const makeSpace = () => {
  if (!REPO) throw new Error('config.json に repo がありません。config.example.json を写して書いてください')
  if (!isUp()) throw new Error(`herdr のセッション「${SESSION}」が開いていません`)

  return spaceOf() ?? herdr('workspace', 'create', '--cwd', REPO, '--label', SPACE, ...given(), '--no-focus').workspace
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const WAIT = process.env.OSTINATO_HERDR ? 0 : 1000
const say = text => console.log(text)
const setMode = (mode, why) => {
  const file = path.join(HOME, 'control.json')
  const { slack = false } = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  fs.writeFileSync(file, `${JSON.stringify({ mode, slack, at: new Date().toISOString(), why })}\n`)
}
const inbox = () => fs.readdirSync(path.join(HOME, 'inbox')).filter(name => name.endsWith('.md')).sort()

/** 担当と指揮は、自分に OK を出したり、停止を解いたりできない。 */
const humanOnly = () => {
  if (process.env.OSTINATO_ROLE) throw new Error('これは人だけが使えます')
}
/** 許しを出す命令は、役の無い端末で開いた AI からも断る。 */
const handOnly = () => {
  humanOnly()
  if (Object.keys(process.env).some(name => /^(CODEX_(THREAD_ID|SESSION_ID|CI)|CLAUDECODE)$/.test(name))) throw new Error('これは人が自分の端末で打つ命令です。AI からは使えません')
}
const conductorOnly = () => {
  if (process.env.OSTINATO_ROLE && process.env.OSTINATO_ROLE !== 'lead') throw new Error('これは指揮だけが使えます')
}
const KIND = { scout: '調査', code: 'コード', audit: '監査' }
/** 起こす時に、依頼文に添える一言。 */
const FIRST = {
  scout: '',
  code: '書き始める前に、依頼文が言っている今のコードの様子が、現物と合っているか確かめてください。違っていたら、直さずに、違う所を書いて終わってください。',
  audit: '1 件見つけても止まらず、差分の最後まで見てください。',
}
/** `code2` を、役(code)と番号(2)に分ける。 */
const kindOf = role => {
  const [, kind, count] = /^(scout|code|audit)([2-9]?)$/.exec(role ?? '') ?? []
  if (kind === undefined) throw new Error('担当は scout・code・audit です(増やす時は code2 のように)')

  return { kind, label: `${KIND[kind]}${count}` }
}
const nameOf = (id, role) => {
  kindOf(role)
  load(HOME, id)

  return `${role}-${id}`
}
const tabOf = label => {
  const space = spaceOf()

  return space && herdr('tab', 'list').tabs.find(tab => tab.workspace_id === space.workspace_id && tab.label === label)
}

/** 見張りのタブ。AI ではないので、待っている間は利用枠を使わない。 */
const openWatcher = async () => {
  const made = herdr('tab', 'create', '--workspace', spaceOf().workspace_id, '--cwd', REPO, '--label', '見張り', ...given(), '--no-focus')
  const pane = herdr('pane', 'list').panes.find(one => one.tab_id === made.tab.tab_id).pane_id
  await sleep(WAIT * 2.5)
  herdr('pane', 'run', pane, `node ${path.join(HOME, 'bin', 'ostinato.mjs').replace(/\\/g, '/')} watch`)
}
const seenFile = path.join(HOME, 'seen.json')
const readSeen = () => {
  try {
    return JSON.parse(fs.readFileSync(seenFile, 'utf8'))
  } catch {
    return []
  }
}
const prOf = number => {
  const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, 'guard.mjs'), 'gh', 'pr', 'view', number, '--json', 'number,state,headRefOid,reviewDecision,latestReviews,mergeable,statusCheckRollup'], { cwd: REPO, encoding: 'utf8', env: env(), windowsHide: true, timeout: 30_000 })
  if (ran.status !== 0) return []
  const { statusCheckRollup, ...pr } = JSON.parse(ran.stdout)

  return [{ ...pr, checks: statusCheckRollup }]
}
/** 監査の用紙を作り、書き方を返す。PR がまだ無い監査では、ready にできないので作らない。 */
const paperOf = (id, role) => {
  const { pr } = load(HOME, id)
  if (!/^\d+$/.test(pr)) return ''
  const gh = (...args) => {
    const ran = spawnSync(process.execPath, [path.join(import.meta.dirname, 'guard.mjs'), 'gh', 'pr', ...args], { cwd: REPO, encoding: 'utf8', env: env(), windowsHide: true, timeout: 30_000 })
    if (ran.status !== 0) throw new Error(`PR ${pr} を読めません: ${(ran.stderr ?? '').trim().slice(0, 200)}`)

    return ran.stdout
  }
  const files = pathsOf(gh('diff', pr, '--name-only'))
  const { headRefOid: head } = JSON.parse(gh('view', pr, '--json', 'headRefOid'))
  const file = fileOf(HOME, id, role)
  const records = recordsOf(HOME, id)
  const isKept = records.some(one => one.name === path.basename(file) && one.head === head)
  if (!isKept) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(formOf({ head, files, records }), null, 2)}\n`)
  }

  return `記録の用紙 ${file.replace(/\\/g, '/')} を、試し終わってから埋めてください。files は、見たファイルごとに確かめたことを 1 行(見ていないものは空のまま)。before は前回の指摘で、result に「直った」か「残る」。findings は 1 件ずつ { what, kind(${KINDS.join('・')}), steps(自分で再現した手順), others(同じ原因が残るほかの場所と、ほかの失敗のしかたを「ファイル:行」で全部) }。conclusion は「照合 OK」か「差し戻し」。関所は、この記録と GitHub の版・ファイル・CI が合わなければ ready を断ります。`
}
/** Codex の週の利用枠を何 % 使ったかと、指揮の会話がどれだけ埋まったか。分からなければ undefined。 */
const gaugeOf = paneId => {
  if (process.env.OSTINATO_USED) return { used: Number(process.env.OSTINATO_USED), percent: Number(process.env.OSTINATO_PERCENT) }
  if (!FLOW_DECK) return {}
  try {
    const ran = spawnSync('node', [FLOW_DECK, 'snapshot', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    const all = JSON.parse(ran.stdout)
    const latest = all.flatMap(one => one.limits ?? []).sort((a, b) => b.at - a.at)[0]

    return { used: latest && Math.max(...latest.windows.map(one => one.used)), percent: all.find(one => one.paneId === paneId)?.percent }
  } catch {
    return {}
  }
}
/** これを超えたら、指揮の会話を新しくする(タブはそのまま)。 */
const MAX_PERCENT = 40
const titleOf = name => herdr('agent', 'get', name).agent.terminal_title_stripped?.split(' | ')[0]

/** 固まった担当の待ちを切り、続きから動かす。 */
let screens = {}
const unstick = async () => {
  const mine = herdr('agent', 'list').agents.filter(one => /^(lead|(scout|code|audit)[2-9]?-\d+)$/.test(one.name ?? ''))
  const seen = stuckOf(screens, mine.map(one => {
    const read = one.agent_status === 'working' ? herdr('agent', 'read', one.name, '--source', 'visible') : ''

    return { name: one.name, status: one.agent_status, text: typeof read === 'string' ? read : (read?.text ?? JSON.stringify(read)) }
  }), Date.now())
  screens = seen.memory
  for (const name of seen.stuck) {
    herdr('agent', 'send-keys', name, 'esc')
    await sleep(WAIT * 4)
    herdr('agent', 'prompt', name, '見張りです。20 分以上、画面が変わっていませんでした(通信が切れたのかもしれません)。待っていた操作は切りました。同じ操作を 2 度しないよう現物を見てから、続きを進めてください。')
    say(`${new Date().toLocaleTimeString('ja-JP')} 固まっていたので起こし直した: ${name}`)
  }
}
/** これを超えたら、指揮も起こさない。 */
const MAX_USED = 85
const look = () => {
  const control = JSON.parse(fs.readFileSync(path.join(HOME, 'control.json'), 'utf8'))
  const jobs = list(HOME).filter(job => job.state !== '終わり')
  const agents = herdr('agent', 'list').agents

  return { lead: agents.find(one => one.name === 'lead'), events: eventsOf({ inbox: inbox(), agents, jobs, causes: statsOf(list(HOME)), prs: jobs.filter(job => /^\d+$/.test(job.pr)).flatMap(job => prOf(job.pr)), slot: control.slack === true ? slotOf(Date.now()) : '' }) }
}
const memory = {}
/** 1 回見て、変化があれば指揮を起こす。したことを返す。 */
const watchOnce = async () => {
  if (!isRunning()) return '止まっている'
  let why = strayOf(HOME, memory, Date.now())
  if (why !== '') {
    // 新しい版を取り込んでいる最中かもしれないので、少し置いてもう一度見る。
    await sleep(WAIT * 3)
    why = strayOf(HOME, memory, Date.now())
  }
  if (why !== '') {
    setMode('pause', why)
    herdr('notification', 'show', 'ostinato を止めました', '--body', why, '--position', 'bottom-right', '--sound', 'request')

    return `止めた: ${why}`
  }
  await unstick()
  const { lead, events } = look()
  if (lead !== undefined && !['done', 'idle'].includes(lead.agent_status)) return '指揮が作業中'
  const found = fresh(events, readSeen())
  if (found.length === 0) return '変化なし'
  const { used, percent } = gaugeOf(lead?.pane_id)
  if (used !== undefined && used >= MAX_USED) return `利用枠 ${used}% のため、起こさない`
  const what = `次の変化に対応してください: ${found.map(one => one.text).join(' / ')}。担当の終わりは待たず、起こしたら引き継ぎを書いて番を終えてください(見張りがまた知らせます)。`
  const hello = `あなたは ostinato の「指揮」です。${RULES} の決まりと、ostinato status・引き継ぎ・指示の箱を読み、${what}`
  if (lead === undefined) {
    const old = tabOf('指揮')
    if (old) herdr('tab', 'close', old.tab_id)
    await launch('lead', '指揮', 'lead', hello)
  } else {
    // タブは残す。会話も、文脈が増えるまでは続きから使う。
    const isFull = percent !== undefined && percent >= MAX_PERCENT
    if (isFull) {
      herdr('agent', 'prompt', 'lead', '/new')
      for (let i = 0; titleOf('lead') === '指揮'; i++) {
        if (i >= 20) throw new Error('指揮の会話を新しくできません。画面を見てください')
        await sleep(WAIT)
      }
    }
    await greet('lead', '指揮', isFull ? hello : `見張りです。${what}`, isFull)
  }
  // 起こせた時だけ覚える。起こせなければ、次の回にまた試す。
  fs.writeFileSync(seenFile, JSON.stringify(events))

  return `起こした: ${found.map(one => one.text).join(' / ')}`
}

/** 新しいタブで Codex を起こし、最初の文を渡す。 */
const launch = async (name, label, role, text) => {
  if (tabOf(label)) throw new Error(`「${label}」はもう開いています`)
  const space = spaceOf()
  if (!space) throw new Error('ostinato のスペースがありません。先に ostinato open を打ってください')
  const made = herdr('tab', 'create', '--workspace', space.workspace_id, '--cwd', REPO, '--label', label, ...given(role), '--no-focus')
  const pane = herdr('pane', 'list').panes.find(one => one.tab_id === made.tab.tab_id).pane_id
  await sleep(WAIT * 2.5)
  // 共有の裏方を使うと、命令に渡る役の印が、最初に起きた担当のものになる。
  herdr('agent', 'start', name, '--kind', 'codex', '--pane', pane, '--timeout', '60000', '--', '--no-daemon', '-c', 'model_reasoning_effort="high"')
  await greet(name, label, text)
}
/** 名前を付け、最初の文を渡し、動き出すのを見届ける。 */
const greet = async (name, label, text, needsName = true) => {
  if (needsName) herdr('agent', 'prompt', name, `/rename ${label}`)
  // 名前が画面に出る前に次の文を送ると、名前にくっついて届かない。
  for (let i = 0; titleOf(name) !== label; i++) {
    if (i >= 20) throw new Error(`「${label}」の名前が付きません。画面を見てください`)
    await sleep(WAIT)
  }
  herdr('agent', 'prompt', name, text)
  for (let i = 0; herdr('agent', 'get', name).agent.agent_status !== 'working'; i++) {
    if (i >= 20) throw new Error(`「${label}」が動き出しません。画面を見てください`)
    await sleep(WAIT / 2)
  }
}

const commands = {
  async status() {
    say(`外に出す操作: ${isRunning() ? '許している(run)' : '止めている(pause)'}   スペース: ${spaceOf() ? '開いている' : 'まだ無い'}`)
    const { why } = fs.existsSync(path.join(HOME, 'control.json')) ? JSON.parse(fs.readFileSync(path.join(HOME, 'control.json'), 'utf8')) : {}
    if (!OWN) say('  config.json に own が無いので、決まりの書き換えは見張っていません')
    if (why) say(`  見張りが止めた理由: ${why}`)
    const jobs = list(HOME)
    for (const job of jobs.filter(one => one.state !== '終わり')) say(`  #${job.id} ${job.state}  ${job.title}${job.pr ? `  PR ${job.pr}` : ''}`)
    if (jobs.every(one => one.state === '終わり')) say('  仕事の札はありません')
    for (const job of jobs.filter(one => one.state === '止まった')) say(`  止まった理由 #${job.id}: ${job.log.at(-1)}`)
    if (inbox().length > 0) say(`まだ読まれていない指示: ${inbox().length}`)
  },
  async space() {
    humanOnly()
    makeSpace()
    say(`左の一覧に「${SPACE}」があります`)
  },
  async open() {
    humanOnly()
    makeSpace()
    const isUpAlready = tabOf('指揮') !== undefined
    // herdr がスペースと一緒に作る、使わない端末。
    const spare = tabOf('1')
    if (!tabOf('見張り')) await openWatcher()
    if (isUpAlready) return say('指揮はもう動いています')
    if (spare) herdr('tab', 'close', spare.tab_id)
    await launch('lead', '指揮', 'lead', `あなたは ostinato の「指揮」です。${RULES} の決まりと、ostinato status・引き継ぎ・指示の箱を読み、札の続きを進めてください。`)
    say(`左の一覧の「${SPACE}」に、指揮を起こしました`)
  },
  async check() {
    const why = strayOf(HOME, {}, Date.now())
    if (why !== '') throw new Error(why)
    say('決まりと道具は、GitHub の main と同じです')
  },
  async run() {
    handOnly()
    const why = strayOf(HOME, {}, Date.now())
    if (why !== '') throw new Error(`${why}\n元に戻すか、PR で main に入れてから、もう一度打ってください`)
    setMode('run')
    say('外に出す操作を許しました')
  },
  async slack(want) {
    handOnly()
    if (!['on', 'off'].includes(want)) throw new Error('on か off を付けてください')
    const file = path.join(HOME, 'control.json')
    const control = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.writeFileSync(file, `${JSON.stringify({ ...control, slack: want === 'on' })}\n`)
    say(want === 'on' ? 'Slack から拾います(平日 9〜20 時台、2 時間おき)' : 'Slack からは拾いません')
  },
  async pause() {
    setMode('pause')
    say('止めました(手元の作業は続きます。全部閉じるなら ostinato stop)')
  },
  async stop() {
    humanOnly()
    setMode('pause')
    const space = spaceOf()
    if (space) herdr('workspace', 'close', space.workspace_id)
    say('止めて、スペースを閉じました。仕事の札と引き継ぎは残っています')
  },
  async say(text) {
    handOnly()
    if (!text?.trim()) throw new Error('指示を書いてください')
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}.md`
    fs.writeFileSync(path.join(HOME, 'inbox', name), `${text}\n`)
    say('指示を入れました')
  },
  async add(title, source) {
    conductorOnly()
    say(`#${add(HOME, title, source).id} を拾いました`)
  },
  async move(id, state, note, pr) {
    conductorOnly()
    const job = move(HOME, id, state, note, pr)
    say(`#${job.id} ${job.state}`)
  },
  async pr(id, number) {
    conductorOnly()
    say(`#${id} に PR ${setPr(HOME, id, number).pr} を付けました`)
  },
  async stats() {
    const all = statsOf(list(HOME))
    if (all.length === 0) return say('まだ記録がありません')
    for (const one of all) say(`  ${one.cause}  監査 ${one.audit} · 人のレビュー ${one.review}${one.audit + one.review >= 2 ? '  ← 決まりか検査を見直す候補' : ''}`)
  },
  async start(id, role, file) {
    conductorOnly()
    const name = nameOf(id, role)
    const { kind, label } = kindOf(role)
    const need = { code: '実装中', audit: '監査中' }[kind]
    const { state } = load(HOME, id)
    if (state === '終わり') throw new Error('この仕事は終わっています')
    if (need !== undefined && state !== need) throw new Error(`先に札を「${need}」に進めてください`)
    const brief = path.resolve(file ?? '')
    if (!file || !fs.statSync(brief, { throwIfNoEntry: false })?.isFile()) throw new Error('依頼文のファイルがありません')
    const missing = kind === 'code' ? missingOf(fs.readFileSync(brief, 'utf8')) : []
    if (missing.length > 0) throw new Error(`依頼文に「${missing.join('」「')}」がありません。${path.join(HOME, 'templates', 'code.md').replace(/\\/g, '/')} の形で書いてください`)
    await launch(name, `${label} #${id}`, kind, `あなたは ostinato の「${label}」です。${RULES} の決まりと、最後に書いた依頼文を読んで進めてください。${FIRST[kind]}${kind === 'audit' ? paperOf(id, role) : ''}依頼文: ${brief.replace(/\\/g, '/')}`)
    say(`${name} を起こしました`)
  },
  async read(id, role) {
    say(herdr('agent', 'read', nameOf(id, role), '--source', 'recent'))
  },
  async wait(id, role) {
    say(herdr('agent', 'wait', nameOf(id, role), '--timeout', '1800000').agent.agent_status)
  },
  async close(id, role) {
    conductorOnly()
    const name = nameOf(id, role)
    const agent = herdr('agent', 'list').agents.find(one => one.name === name)
    if (!agent) throw new Error(`${name} は開いていません`)
    if (agent.agent_status === 'working') throw new Error(`${name} はまだ作業中です`)
    herdr('tab', 'close', agent.tab_id)
    say(`${name} を閉じました`)
  },
  async inbox() {
    for (const name of inbox()) say(`== ${name}\n${fs.readFileSync(path.join(HOME, 'inbox', name), 'utf8').trim()}`)
  },
  async done(name) {
    conductorOnly()
    if (!inbox().includes(name)) throw new Error('その指示はありません')
    fs.renameSync(path.join(HOME, 'inbox', name), path.join(HOME, 'inbox', 'done', name))
    say('処理済みにしました')
  },
  async watch(once) {
    humanOnly()
    let last = ''
    let failures = 0
    for (;;) {
      let result
      try {
        result = await watchOnce()
        failures = 0
      } catch (error) {
        failures++
        result = `うまくいかなかった(${failures} 回目): ${error.message}`
      }
      if (result !== last) say(`${new Date().toLocaleTimeString('ja-JP')} ${result}`)
      last = result
      if (once === '--once') return
      if (failures >= 3) {
        setMode('pause')
        throw new Error('3 回続けて失敗したので、止めました')
      }
      await sleep(60_000)
    }
  },
  async help() {
    say(HELP)
  },
}

for (const dir of ['jobs', 'inbox/done', 'briefs', 'evidence']) fs.mkdirSync(path.join(HOME, dir), { recursive: true })
const [command = 'status', ...rest] = process.argv.slice(2)
try {
  if (!Object.hasOwn(commands, command)) throw new Error(`分からない指示です: ${command}\n\n${HELP}`)
  await commands[command](...rest)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
