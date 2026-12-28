// コード担当に渡す依頼文の検査。書いてあるかだけを見る。中身の良し悪しは、反対役と監査が見る。
/** 空では渡せない見出し。どれも、抜けると差し戻しになったもの。 */
export const NEEDED = ['確かめた前提', '失敗した時', '反対の立場からの指摘']

/** 無いか、中身が空の見出し。 */
export const missingOf = text => {
  const parts = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/^#{1,6}[ \t]+/m).slice(1)

  return NEEDED.filter(name => !parts.some(part => {
    const [title, ...body] = part.split(/\r?\n/)

    return title.trim() === name && body.join('').trim() !== ''
  }))
}
