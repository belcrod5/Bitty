---
name: bitty-restart
description: Bitty の全セッション終了後に Private Runner を再起動する予約、状態確認、取消、main と worktree の切り替え。
---

現在のユーザーが明示的に依頼した操作だけを行う。相談や履歴、引用、マージの承認から実行許可を推測しない。
対象の指定がないときは稼働中の checkout を使う。Mac 本体の再起動やアプリのビルドは対象外。

このスキルの `scripts/bitty-restart.mjs` を Node.js で実行する。リポジトリ直下での例を示す。

```sh
node skills/bitty-restart/scripts/bitty-restart.mjs status
node skills/bitty-restart/scripts/bitty-restart.mjs schedule
node skills/bitty-restart/scripts/bitty-restart.mjs schedule main
node skills/bitty-restart/scripts/bitty-restart.mjs schedule /absolute/path/to/worktree
node skills/bitty-restart/scripts/bitty-restart.mjs cancel
```

- `waiting` は予約済み。対象を伝えて応答を終了する。依頼したターン自身も待機対象なので監視を続けない。全セッションが終了して10秒後に一度だけ実行される。新たな実行や入力・承認待ちがあれば待機を延長する。
- `starting` は起動の引き継ぎ中で、取消不可。予約受付や引き継ぎを起動成功と伝えない。再接続後に `status` の `current` で稼働中の checkout を確認できる。Mac で切り替わらず `starting` が続く場合は、ユーザーに端末で `status` と `private_runner/logs/run-local.log` の確認を案内する。起動処理の停止を確認後、必要なら対象の `./private_runner/restart-keep-token.sh --mode full` で手動復旧してもらう。
- `none` は予約なし。予約は稼働中の Runner にのみ保持される。`failed` の場合はログ確認を案内する。別の予約があれば、無断で取り消さない。
- ローカル制御ソケットが使えない場合や旧版で未対応の場合はその旨を伝える。エージェント自身が再起動シェルを直接起動しない。手動切り替えが必要な場合はユーザーにコマンドを案内する。
