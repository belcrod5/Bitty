# Chromeへの直接接続（明示的な診断のみ）

ユーザーが明示的に直接CDP接続の診断を依頼した場合に使う。通常の買い物は [公式拡張の保持接続](playwright-extension.md) を使う。Chrome 144以降のリモートデバッグ接続を利用し、URLやポート番号の入力は不要。新規起動のPlaywright接続とは異なるCDP接続なので、同等の互換性やAmazonの認証が出ないことは保証しない。

初回はユーザーがChromeで `chrome://inspect/#remote-debugging` のリモートデバッグを有効にし、プログラム接続時のChromeの許可ダイアログで許可する。接続先はログイン状態を利用できる。設定変更がブラウザ操作ツールで禁止されている場合は、別の操作方法で迂回せず、この有効化をユーザーに引き継ぐ。

有効化後は、`--direct` 付きの保持コマンドを使う。公式Playwright拡張とは別に接続を保持する。

```sh
npm run chrome -- --direct start
npm run chrome -- --direct status
```

`start` は接続要求を別プロセスで保持する。Chromeの許可はユーザーが押す。`status` が `connected` になったら、AmazonタブのURLから対象を特定する。タイトルや画面内容が必要な場合は `browser-status` を使う。`waiting_for_permission` の間は新しい接続を開始せず、許可を待つ。接続が有効な間、次のコマンドは同じPlaywright接続を使い、許可を再要求しない。

```sh
npm run chrome -- --direct search "ボールペン" --tab-url <実際のタブURL>
npm run chrome -- --direct detail --asin B084QBPLKZ --tab-url <実際のタブURL>
npm run chrome -- --direct orders --tab-url <実際のタブURL>
npm run chrome -- --direct cart --tab-url <実際のタブURL>
```

新規単品追加も `npm run chrome -- --direct cart-add --asin <ASIN> --operation <同じ操作ID> --tab-url <実際のタブURL>` で実行できる。引数と結果は [cart.md](cart.md) を参照する。削除は同じ保持接続のcart-removeを使い、cart.mdに従う。購入は対象外。結果はJSONと `artifacts/` に保存され、認証・成否不明・通常エラーの終了コードは従来CLIと共通。操作途中で呼び出し側が切断しても処理は自動再実行しない。二重送信の防止はプログラム内部で処理する。

終了は `npm run chrome -- --direct stop`。既存のタブは閉じない。操作の間隔では自動切断しない。Chrome終了・接続停止後に再接続する場合は、Chromeの許可が再び必要。失敗・切断を自動再接続せず、`status` とログを確認する。複数コマンドの同時実行はエラーで停止する。

接続時は `noDefaults:true` でPlaywrightによるブラウザ既定設定の上書きを抑制する。端末の前景プロセスはエージェントの返答時に終了することがあるため、許可待ちに短いタイムアウトのCLIを繰り返し起動しない。旧 `npm run browser-status -- --cdp chrome` はその実行中だけ接続し、確認後すぐ切断するため、この用途では保持コマンドを使う。`browser-status` だけなら読み取り診断で、Chromeへの接続や許可要求は行わない。

既存Chromeでは対象タブのCDP Networkを有効化し、操作中だけService Workerを経由せず、ページの通信をCLIの制限で検査する。登録やキャッシュは削除せず、終了時にこの設定を解除する。他のタブには適用しない。設定できない場合は入力前に停止する。

Chrome 157の既存ログイン済みブラウザで、検索欄のフォーカス確認・1文字ずつの入力・ベジェ移動・検索クリック・結果表示と、操作後の接続保持を実機確認済み。今回の検索では人間確認は出なかった。認証状態は操作ごとに判定し、今後も認証なしで成功するとは扱わない。検索画面の右側ミニカートには読込エラーが表示されたため、検索成功とカート表示成功は分けて判断する。
