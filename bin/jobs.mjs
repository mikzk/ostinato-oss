// 仕事の札。仕事 1 つに 1 枚の JSON。PR の状態は GitHub が正本なので、ここには番号だけを書く。
import fs from 'node:fs'
import path from 'node:path'

/** 状態 → 次に行ける状態。 */
export const NEXT = {
  拾った: ['計画した', '実装中', '止まった', '終わり'],
  計画した: ['実装中', '止まった', '終わり'],
  実装中: ['監査中', '止まった', '終わり'],
  監査中: ['実装中', 'ready', '止まった', '終わり'],
  ready: ['実装中', '本番の確認', '止まった', '終わり'],
  本番の確認: ['実装中', '止まった', '終わり'],
  止まった: ['計画した', '実装中', '監査中', '終わり'],
  終わり: [],
}
/** 同時に置ける数。AI の数は指揮が決める。人がレビューする ready だけを縛る。 */
export const LIMIT = { ready: 5 }
/** 監査の差し戻しを、そのまま直してよい回数。続けても良くならないので、超えたら止めて考え直す。 */
export const RETURNS = 2
/** 実装へ戻す原因。同じものが続いたら、依頼文や検査の方を直す材料にする。 */
export const CAUSES = ['失敗の扱い', '前提違い', '依頼文の漏れ', '範囲', '実装', 'テスト不足', '画面', '誤指摘', 'CI・ぶつかり']

const fileOf = (home, id) => path.join(home, 'jobs', `${id}.json`)
const stamp = now => new Date(now + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')

export const list = home =>
  fs.readdirSync(path.join(home, 'jobs')).filter(name => /^\d+\.json$/.test(name))
    .map(name => JSON.parse(fs.readFileSync(path.join(home, 'jobs', name), 'utf8'))).sort((a, b) => a.id - b.id)

export const load = (home, id) => {
  if (!/^\d+$/.test(String(id)) || !fs.existsSync(fileOf(home, id))) throw new Error(`仕事 ${id} がありません`)

  return JSON.parse(fs.readFileSync(fileOf(home, id), 'utf8'))
}
const save = (home, job) => {
  const draft = `${fileOf(home, job.id)}.${process.pid}`
  fs.writeFileSync(draft, `${JSON.stringify(job, null, 2)}\n`)
  fs.renameSync(draft, fileOf(home, job.id))

  return job
}

export const add = (home, title, source, now = Date.now()) => {
  if (!title?.trim() || !source?.trim()) throw new Error('題と、どこから来た依頼か(URL や「人」)が要ります')
  const id = Math.max(0, ...list(home).map(job => job.id)) + 1

  return save(home, { id, title, source, state: '拾った', pr: '', returns: 0, log: [`${stamp(now)} 拾った`] })
}

/** 札に PR の番号を付ける。見張りは、この番号の CI とレビューを見る。 */
export const setPr = (home, id, pr, now = Date.now()) => {
  const job = load(home, id)
  if (job.state === '終わり') throw new Error('この仕事は終わっています')
  if (!/^[1-9]\d*$/.test(pr ?? '')) throw new Error('PR の番号を数字で書いてください')

  return save(home, { ...job, pr, log: [...job.log, `${stamp(now)} PR ${pr} を付けた`] })
}

/** 原因ごとの、戻した回数。多い順。 */
export const statsOf = jobs => {
  const count = new Map()
  for (const { cause, from } of jobs.flatMap(job => job.causes ?? [])) {
    const one = count.get(cause) ?? { cause, audit: 0, review: 0 }
    one[from === 'ready' ? 'review' : 'audit']++
    count.set(cause, one)
  }

  return [...count.values()].sort((a, b) => b.audit + b.review - a.audit - a.review)
}

/** 状態を進める。`note` には、確かめたことか止まった理由を書く。 */
export const move = (home, id, state, note, pr, now = Date.now()) => {
  const job = load(home, id)
  if (!NEXT[job.state]?.includes(state)) throw new Error(`「${job.state}」から「${state}」へは進めません(行けるのは ${NEXT[job.state]?.join('・') || 'なし'})`)
  if (!note?.trim()) throw new Error('確かめたことか、理由を書いてください')
  const isReturn = job.state === '監査中' && state === '実装中'
  const isBack = isReturn || (job.state === 'ready' && state === '実装中')
  const cause = CAUSES.find(one => new RegExp(`^${one}[:：]`).test(note))
  if (isBack && cause === undefined) throw new Error(`戻す時は「失敗の扱い: …」のように、原因から書いてください(${CAUSES.join('・')})`)
  const returns = state === '止まった' ? 0 : (job.returns ?? 0) + (isReturn ? 1 : 0)
  if (returns > RETURNS) throw new Error(`差し戻しが ${RETURNS} 回を超えました。「止まった」にして、形から考え直してください`)
  const limit = LIMIT[state]
  if (limit !== undefined && list(home).filter(one => one.state === state).length >= limit) throw new Error(`「${state}」は ${limit} 件までです`)
  const { isOk, gate, ...rest } = job
  const next = { ...rest, state, pr: pr ?? job.pr, returns, log: [...job.log, `${stamp(now)} ${state}: ${note}`] }
  if (isBack) next.causes = [...(job.causes ?? []), { cause, from: job.state, at: stamp(now) }]

  return save(home, next)
}
