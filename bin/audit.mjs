// 監査の記録。AI の「OK です」だけで ready にせず、見た版と見たファイルを、GitHub の現物と突き合わせる。
import fs from 'node:fs'
import path from 'node:path'

export const KINDS = ['今回壊した', '依頼を満たさない', '前からある']
/** 差し戻す指摘か。前からあるものは、別の札の候補にする。種類が分からないものは、止める側に倒す。 */
const isBlocking = finding => finding.kind !== '前からある'

const folderOf = (home, id) => path.join(home, 'evidence', String(id))
export const fileOf = (home, id, role) => path.join(folderOf(home, id), `${role}.json`)

/** その札の記録。新しい順。読めないものは、壊れていると分かる形で返す。 */
export const recordsOf = (home, id) => {
  const folder = folderOf(home, id)
  if (!fs.existsSync(folder)) return []

  return fs.readdirSync(folder).filter(name => /^audit[2-9]?\.json$/.test(name)).map(name => {
    const file = path.join(folder, name)
    const at = fs.statSync(file).mtimeMs
    try {
      return { ...JSON.parse(fs.readFileSync(file, 'utf8')), name, at }
    } catch {
      return { name, at, isBroken: true }
    }
  }).sort((a, b) => b.at - a.at)
}

/** `gh pr diff --name-only` の出力を、ファイルの一覧にする。日本語の名前は "\346\227…" の形で来るので、文字に戻す。 */
export const pathsOf = text => text.split(/\r?\n/).filter(Boolean).map(line => {
  if (!/^".*"$/.test(line)) return line
  const bytes = [...line.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)]
    .map(([, octal, escaped, plain]) => (octal ? Buffer.from([parseInt(octal, 8)]) : Buffer.from(escaped ?? plain)))

  return Buffer.concat(bytes).toString('utf8')
})

/** 監査に渡す用紙。ファイルの一覧は差分から作る。前回止めた指摘は、直ったかを 1 件ずつ書かせる。 */
export const formOf = ({ head, files, records }) => {
  const last = records.find(one => one.conclusion === '差し戻し')
  const before = last === undefined ? [] : [
    ...(last.findings ?? []).filter(isBlocking).map(one => one.what),
    ...(last.before ?? []).filter(one => one.result !== '直った').map(one => one.what),
  ]

  return { head, conclusion: '', files: Object.fromEntries(files.map(file => [file, ''])), before: before.map(what => ({ what, result: '' })), findings: [] }
}

const isFilled = value => typeof value === 'string' && value.trim() !== ''

/** ready にできない理由。無ければ空。 */
export const problemsOf = (records, { head, files }) => {
  const mine = records.filter(one => one.isBroken || one.head === head)
  const broken = mine.find(one => one.isBroken)
  if (broken) return [`監査の記録 ${broken.name} が読めません`]
  if (mine.some(one => one.conclusion === '差し戻し')) return ['この版は、監査が差し戻しています']
  const passed = mine.find(one => one.conclusion === '照合 OK')
  if (passed === undefined) return [`いまの版(${head.slice(0, 8)})を「照合 OK」にした監査の記録がありません`]
  const unread = files.filter(file => !isFilled(passed.files?.[file]))

  return [
    ...(unread.length > 0 ? [`見た記録が無いファイル: ${unread.join('、')}`] : []),
    ...((passed.findings ?? []).some(isBlocking) ? ['止める指摘が残っています'] : []),
    ...((passed.before ?? []).some(one => one.result !== '直った') ? ['前回の指摘に「直った」と書かれていないものがあります'] : []),
  ]
}
