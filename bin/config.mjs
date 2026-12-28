// 人ごとに違う設定。config.json(git に入れない)から読む。形は config.example.json。
import fs from 'node:fs'
import path from 'node:path'

export const HOME = process.env.OSTINATO_HOME || path.dirname(import.meta.dirname)
const file = path.join(HOME, 'config.json')
const given = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}

/** 開発する repo の、手元の置き場。 */
export const REPO = given.repo
/** この道具自身の repo(owner/name)。決まりの書き換えを見張る時の正本。 */
export const OWN = given.own
/** herdr のセッションと、左の一覧に出すスペースの名前。 */
export const SESSION = process.env.OSTINATO_SESSION || given.session || 'default'
export const SPACE = given.space || 'ostinato'
/** flow-deck の入口。Codex の利用枠と、指揮の文脈の量を読むのに使う。無ければ読まない。 */
export const FLOW_DECK = given.flowDeck
/** 落ちていても見ない CI の名前(頭の文字)。 */
export const IGNORED = given.ignoredChecks ?? []
export const GIT = process.env.OSTINATO_REAL_GIT || given.git || 'C:\\Program Files\\Git\\cmd\\git.exe'
export const GH = process.env.OSTINATO_REAL_GH || given.gh || 'C:\\Program Files\\GitHub CLI\\gh.exe'
