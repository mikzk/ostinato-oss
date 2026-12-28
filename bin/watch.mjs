// 見張り。AI は使わない。変化を見つけた時だけ、指揮を新しい会話で起こすための材料を作る。
import { IGNORED } from './config.mjs'

/** Slack を読む時間の印。平日の 9〜20 時台を 2 時間ごとに区切る。時間の外は空。 */
export const slotOf = now => {
  const at = new Date(now + 9 * 3_600_000)
  const hour = at.getUTCHours()
  if ([0, 6].includes(at.getUTCDay()) || hour < 9 || hour >= 21) return ''

  return `${at.toISOString().slice(0, 10)} ${hour - ((hour - 9) % 2)}`
}

const isIgnored = check => IGNORED.some(name => (check.name ?? check.context ?? '').toLowerCase().startsWith(name.toLowerCase()))

/** CI が終わったか、通ったか。まだ 1 つも無ければ、終わっていない。 */
export const ciOf = all => {
  const checks = (all ?? []).filter(check => !isIgnored(check))

  return {
    isSettled: checks.length > 0 && checks.every(check => check.status === 'COMPLETED'),
    isGreen: checks.every(check => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion)),
  }
}

const prEvents = pr => {
  const { isSettled, isGreen } = ciOf(pr.checks)
  const out = []
  if (pr.state !== 'OPEN') return [{ key: `pr:${pr.number}:${pr.state}`, text: `PR #${pr.number} が ${pr.state === 'MERGED' ? 'merge された' : '閉じられた'}` }]
  if (isSettled) out.push({ key: `pr:${pr.number}:${pr.headRefOid}:ci:${isGreen}`, text: `PR #${pr.number} の CI が${isGreen ? '通った' : '落ちた'}` })
  if (pr.reviewDecision === 'CHANGES_REQUESTED' || pr.reviewDecision === 'APPROVED') out.push({ key: `pr:${pr.number}:review:${pr.reviewDecision}:${(pr.latestReviews ?? []).map(one => one.submittedAt).sort().at(-1) ?? ''}`, text: `PR #${pr.number} のレビュー: ${pr.reviewDecision === 'APPROVED' ? '承認' : '差し戻し'}` })
  if (pr.mergeable === 'CONFLICTING') out.push({ key: `pr:${pr.number}:${pr.headRefOid}:conflict`, text: `PR #${pr.number} が main とぶつかっている` })

  return out
}

/** いま見えている、指揮が動くべきこと。`key` が同じなら同じこと。 */
export const eventsOf = ({ inbox, agents, prs, jobs, slot, causes = [] }) => [
  ...inbox.map(name => ({ key: `inbox:${name}`, text: '人の指示が入った' })),
  ...agents.filter(one => /^(scout|code|audit)[2-9]?-\d+$/.test(one.name ?? '') && ['done', 'idle', 'blocked'].includes(one.agent_status))
    .map(one => ({ key: `agent:${one.name}:${one.agent_status === 'blocked' ? 'blocked' : 'end'}:${one.completion_seq ?? ''}`, text: `${one.name} が${one.agent_status === 'blocked' ? '許可か答えを待っている' : '終わった'}` })),
  ...prs.flatMap(prEvents),
  ...jobs.filter(job => ['拾った', '計画した'].includes(job.state)).map(job => ({ key: `job:${job.id}:${job.state}`, text: `札 #${job.id} が「${job.state}」のまま` })),
  // 同じ原因で 2 回戻るごとに、決まりの直しを考えさせる。
  ...causes.map(one => ({ ...one, count: one.audit + one.review })).filter(one => one.count >= 2)
    .map(one => ({ key: `cause:${one.cause}:${Math.floor(one.count / 2)}`, text: `「${one.cause}」での差し戻しが ${one.count} 回になった。決まりの直しの案を考える` })),
  ...(slot === '' ? [] : [{ key: `slack:${slot}`, text: 'Slack を読む時間' }]),
]

/** 前に起こした時には無かったことだけ。 */
export const fresh = (now, before) => {
  const known = new Set(before.map(one => one.key))

  return now.filter(one => !known.has(one.key))
}

/** 作業中のまま、これだけ画面が変わらなければ固まったとみなす。CI を待つ間(十数分)より長くする。 */
const STUCK_MS = 20 * 60_000
/** 秒数や回る印を除いた、画面の中身。 */
const gistOf = text => text.replace(/[\u2800-\u28ff]/g, '').replace(/\d+/g, '').replace(/\b[hms]\b/g, '').replace(/\s+/g, '')

/** 固まった担当。通信が切れると、作業中のまま何時間も止まることがある。 */
export const stuckOf = (memory, agents, now) => {
  const next = {}
  const stuck = []
  for (const { name, status, text } of agents) {
    if (status !== 'working') continue
    const gist = gistOf(text)
    const before = memory[name]
    const since = before?.gist === gist ? before.since : now
    const isStuck = now - since >= STUCK_MS
    if (isStuck) stuck.push(name)
    next[name] = { gist, since: isStuck ? now : since }
  }

  return { memory: next, stuck }
}
