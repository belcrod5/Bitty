---
name: bitty-restart
description: Bitty の全セッション終了後に main の iOS・macOS ビルドや Private Runner の再起動を予約する。状態確認、取消、worktree 切り替えにも対応。
---

現在のユーザーが明示的に依頼した操作だけを行う。相談や履歴、引用、マージの承認から実行許可を推測しない。
再起動先の指定がないときは稼働中の checkout を使う。Mac 本体の再起動は対象外。
ビルド予約は同期済みのローカル main 専用。稼働中の Runner と main 側のビルドスクリプトが両方とも予約対応版であることを確認する。iOS は設定済み実機へのインストールを含む。OS ごとのビルドと再起動は別々に承認を得る。

このスキルの `scripts/bitty-restart.mjs` を Node.js で実行する。リポジトリ直下での例を示す。

```sh
node skills/bitty-restart/scripts/bitty-restart.mjs status
node skills/bitty-restart/scripts/bitty-restart.mjs schedule
node skills/bitty-restart/scripts/bitty-restart.mjs schedule main
node skills/bitty-restart/scripts/bitty-restart.mjs schedule /absolute/path/to/worktree
node skills/bitty-restart/scripts/bitty-restart.mjs build ios
node skills/bitty-restart/scripts/bitty-restart.mjs build macos
node skills/bitty-restart/scripts/bitty-restart.mjs build both --restart
node skills/bitty-restart/scripts/bitty-restart.mjs cancel
```

並行作業では各マージ後に [第28節](../../docs/GIT-WORKTREE.md) の手順で main を同期し、今回承認された操作だけを追加する。
`build ios|macos|both` に `--restart` を付けるのは main の再起動も承認されたときだけ。再起動だけなら `schedule main` を使う。
同じ予約の中で OS ごとにまとめ、追加された関連変更を再ビルドしてから、承認された再起動を行う。
別の切り替え先との競合時は上書きしない。`cancel` は待機中の全員分を取り消すため、対象を確認してから使う。

チャットでは「絵文字＋全角スペース＋短い文」で1操作1行報告する。対象は main または worktree 名で短く示す。

```text
🕒　iOS アプリのビルドを予約（main）
🕒　サーバー再起動を予約（main）
⏳　サーバー再起動中（main）
✅　サーバー再起動完了（main）
❌　サーバー再起動失敗（main・ポート使用中）
```

- `waiting` は🕒で予約済みと伝えて応答を終了する。依頼したターン自身も待機対象なので監視を続けない。全セッションが終了して10秒後に実行を始める。新たな実行や入力・承認待ちがあれば待機を延長する。
- `building` は⏳で処理中と伝える。追加の予約を受け付けたら応答を終了する。実行中は取消不可。`builds` が対象 OS、`restart` が再起動の有無。ビルド失敗時は再起動しない。
- `starting` は⏳で起動の引き継ぎ中と伝える。取消不可。予約受付や引き継ぎを起動成功と伝えない。✅は対象の Runner の再起動完了を確認したときだけ使う。再接続後に `status` の `current` で稼働中の checkout、`runningRevision` で起動時のコミットを確認できる。Mac で切り替わらず `starting` が続く場合は、ユーザーに端末で `status` と `private_runner/logs/run-local.log` の確認を案内する。起動処理の停止を確認後、必要なら対象の `./private_runner/restart-keep-token.sh --mode full` で手動復旧してもらう。
- `none` は予約なし。予約は稼働中の Runner にのみ保持される。`failed` は❌で判明した理由を一言添え、ログ確認を案内する。ビルド失敗時は `failed` の OS と `stage` の段階を確認し、修正後に必要な操作を改めて予約する。
- ローカル制御ソケットが使えない場合や旧版で未対応の場合はその旨を伝える。エージェント自身が再起動シェルを直接起動しない。手動切り替えが必要な場合はユーザーにコマンドを案内する。
