# ostinato

**止まらずに繰り返し、少しずつ良くなる。** 音楽の「オスティナート」(同じ形を執拗に繰り返す奏法)から。

指揮の AI が仕事ごとに担当の AI を起こし、依頼を PR のレビューまで運ぶ。人が見るのは、最後のレビューと merge だけ。
Windows の [herdr](https://github.com/herdrdev/herdr) と Codex で動く。依存パッケージは無い。

> A small, dependency-free tool that lets a "conductor" agent start scout / code / audit agents in herdr, and carry a request to a pull request that is ready for human review. Agents never merge. Windows + Codex. Docs are in Japanese.

## 流れ

```
拾った → 計画した → 実装中 → 監査中 → ready → (人がレビューして merge) → 本番の確認
                      ↑________|  差し戻しは 2 回まで
```

## 部品

| 部品 | 何をするか |
| --- | --- |
| 札(`bin/jobs.mjs`) | 仕事 1 つに 1 枚。監査は飛ばせない。差し戻しは原因を選んで残し、数える |
| 見張り(`bin/watch.mjs`) | 1 分ごとに担当・CI・レビュー・指示を見て、変化があれば指揮に知らせる。20 分固まった担当は起こし直す。AI ではないので、待つ間は利用枠を使わない |
| 関所(`bin/guard.mjs`・`shim/`) | git と gh の手前に立ち、main への push・merge・コメントなどを断る。止めている間は push と PR も断る |
| 依頼文の検査(`bin/brief.mjs`・`templates/`) | 前提・失敗した時・反対役の指摘が空の依頼文では、コード担当を起こさない |
| 監査の記録(`bin/audit.mjs`) | 見た版・見たファイル・前回の指摘が直ったかを監査が書く。GitHub の現物と合い、CI が緑でなければ、関所が ready を断る |
| 書き換えの見張り(`bin/rules.mjs`) | 手元の決まりと道具を GitHub の main と比べ、違えば push と PR を止めて知らせる |
| 決まり(`AGENTS.md`) | 指揮・調査・コード・監査が最初に読む |
| 入口(`bin/ostinato.mjs`) | 命令は `ostinato help` |

## 始め方

要るもの:Windows、Node.js 22 以上、git、GitHub CLI(ログイン済み)、herdr、Codex。

1. この repo を**自分のところに fork してから** clone する。決まりを自分用に直しても、書き換えの見張りが自分の main と比べられるように
2. `config.example.json` を `config.json` に写して直す

   | 項目 | |
   | --- | --- |
   | `repo` | 開発する repo の、手元の置き場 |
   | `own` | fork した先(`owner/name`)。無いと、書き換えの見張りは働かない |
   | `session` | herdr のセッションの名前 |
   | `flowDeck` | 任意。[flow-deck](https://github.com/mikzk/flow-deck) の入口。あると、Codex の週の利用枠が 85% を超えたら起こさず、指揮の文脈が 40% を超えたら会話を新しくする |
   | `ignoredChecks` | 落ちていても見ない CI の名前 |

3. herdr を開いたまま、普通の端末で打つ。自分では始まらない

   ```
   node bin/ostinato.mjs open     # 指揮と見張りを起こす
   node bin/ostinato.mjs run      # push と PR を許す(初めは止まっている)
   node bin/ostinato.mjs say "この不具合を直して: …"
   node bin/ostinato.mjs          # 様子を見る
   node bin/ostinato.mjs pause    # push と PR を止める
   node bin/ostinato.mjs stop     # スペースごと閉じる
   ```

`run`・`say`・`slack` は人だけが打てる。AI からは断る。札・引き継ぎ・指示・依頼文・証拠は手元だけに置く(`.gitignore`)。

## 直し方

- 直しは branch と draft の PR。先に落ちるテストを書き、`node --test` を通す
- **merge は人がする。** 関所と決まりを、AI が自分で緩められないようにするため
- 同じ失敗が 2 回続いたら、決まりの文を足すのではなく、テストか関所で止める

## 分かっている弱い所

関所は、AI の**うっかり**を止めるためのもので、悪意のある相手から守る仕組みではない。大事な repo では、GitHub の側の branch の保護も必ず使う。

- AI が本体の git.exe・gh.exe を直接呼ぶと、関所を通らない
- 監査の「見た」は自己申告。本当に読んだかは分からない
- 書き換えに気づくまで、最長で 1 分ほど遅れる。見張りを止められたり、`config.json` を変えられたりすると気づけない
- チャットへの投稿と本番への書き込みは、決まりの文だけで止めている
- 役の印と「人だけ」の見分けは環境変数なので、わざと外せば通れる
- Codex の置き場(`CODEX_HOME`)を分けると、Windows のサンドボックスのユーザーを取り合い、管理者の許可を何度も求める。いつものものを共有する

## 参考にしたもの

文とコードは自分たちで書き、考え方を借りた。

- [kunchenguid/no-mistakes](https://github.com/kunchenguid/no-mistakes):変わったファイルの一覧を道具が渡し、見た記録と突き合わせる
- [garrytan/gstack](https://github.com/garrytan/gstack):直した差分だけの見直しでは見逃す、という測定
- [RintaroYamaoka/project-bootstrap](https://github.com/RintaroYamaoka/project-bootstrap)・[claude-thinking](https://github.com/RintaroYamaoka/claude-thinking):依頼文を渡す前に疑う 5 つの観点、どこまで直すかを先に渡すこと

## ライセンス

MIT
