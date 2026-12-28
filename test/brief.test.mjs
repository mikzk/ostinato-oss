import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

import { missingOf } from '../bin/brief.mjs'

const full = '# 札\n\n## 確かめた前提\n\n- a.ts:1\n## 失敗した時\r\nなし:外を読まない\r\n## 反対の立場からの指摘\n1. 直した\n'

test('依頼文:3 つの見出しに中身があれば通り、無い・空・覚え書きだけなら名前を返す', () => {
  assert.deepEqual(missingOf(full), [])
  assert.deepEqual(missingOf(full.replace('なし:外を読まない', '')), ['失敗した時'])
  assert.deepEqual(missingOf(full.replace('なし:外を読まない', '<!-- あとで\n書く -->')), ['失敗した時'])
  assert.deepEqual(missingOf(full.replace('## 確かめた前提', '確かめた前提')), ['確かめた前提'])
  assert.equal(missingOf('').length, 3)
})

test('依頼文:ひな形は、書かないままでは渡せない', () => {
  assert.equal(missingOf(fs.readFileSync(path.join(import.meta.dirname, '../templates/code.md'), 'utf8')).length, 3)
})
