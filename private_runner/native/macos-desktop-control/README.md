# Bitty Desktop Control

ユーザー専用操作パネルへMacの**メイン画面**を転送し、Chrome本体の保存確認などを含むOS上の操作を受け付ける常駐アプリです。Dockやウィンドウは出さず、メニューバーの「Bitty操作」から操作停止・終了できます。別のディスプレイ、ログイン画面、Touch IDなどを含むすべての認証画面への対応は保証しません。

## 初回セットアップ

```sh
./private_runner/scripts/build-macos-desktop-control.sh
./private_runner/scripts/build-macos-desktop-control.sh --apply
```

最初のコマンドは説明だけを表示します。`--apply`だけがビルド・署名・`~/Applications/Bitty Desktop Control.app`へのインストールを行います。Developer ID Applicationの有効な署名IDが一つだけある場合に限り自動選択します。それ以外は `--identity 'Apple Development: ...'` などで明示します。署名ID一覧は `security find-identity -v -p codesigning` で確認できます。ad hoc署名への代替はありません。秘密鍵や証明書をリポジトリに保存する必要はありません。

初めて端末の操作パネルを開いた際に、このアプリへ画面収録・アクセシビリティを許可してください。設定は「システム設定 → プライバシーとセキュリティ」にあります。許可後に再起動を求められた場合は、メニューバーの「Bitty操作 → 終了」を選び、新しい操作カードを依頼して開きます。アプリの更新前もいったん終了してください。

アプリはRunnerがLaunch Services経由で起動します。実行ファイルをNodeの子プロセスとして直接起動しません。固定の配置先・Bundle ID・署名を維持して、worktreeの切り替えや更新による許可の取り直しを減らします。macOSによる再確認や署名の変更で再許可が必要になる場合はあります。

## 動作とローカル通信

アプリの起動自体では画面取得や入力を開始しません。端末でパネルを開いたセッションだけが操作できます。パネルを閉じる、会話を離れる、通信が切れる、メニューバーから停止する、いずれの場合も取得と入力を停止し、押下中のマウスボタンを解放します。アプリは終了するまで待機します。Macへのログイン時の自動起動は設定しません。

Mac側の「操作を停止」「終了」やネイティブアプリの障害で接続が切れた場合、操作カードも終了し、自動でアプリを再起動・再接続しません。再び操作するには、新しいカードを依頼してください。

Unix socket `/private/tmp/bitty-desktop-<uid>/control.sock` と、起動ごとに変わる `session-token` を使います。ディレクトリは所有者専用0700、socketとtokenは0600です。接続元UIDを `getpeereid` で確認し、tokenで認証した一つの接続だけを許可します。公開TCPポートは作りません。

同じMacログインユーザーはローカル資格ファイルを読めるため、任意の同ユーザーshellによる観察・操作を技術的に防ぐものではありません。

NDJSON要求は `{id, method, ...}`。最初は `authenticate` とtoken、その後はすべてsessionIdを付けて `start`、`ack`（frameId）、`input`（frameId・input）、`stop` を送ります。応答は `{id, sessionId?, result:{}}` または `{id, sessionId?, error:{code}}`。イベントはsessionIdを伴う `frame`（frameId・JPEG base64・width・height）、`focus`（focus情報）、`invalidated`、`error`（code）です。画面や入力内容をログ・ファイル・AIへの応答へ保存しません。

入力は端末が表示完了をACKしたフレームの座標に対応させます。ディスプレイ構成変更時には停止します。文字・キーは、フレームのAXフォーカス参照と現在の参照・世代が一致するときだけ受け付けます。AXから参照を取得できないアプリでは文字入力に対応しません。入力欄の値は読み取りません。OSがsecure text fieldとして公開する欄は端末にもpassword種別を通知します。クリップボードは使わず、文字をUnicodeキーボードイベントとして送ります。アプリ側の入力処理による違いは実機検証が必要です。

画面は一枚ずつACKを待ち、10秒以内に最初の画面やACKが届かなければ停止します。通信復旧時に入力を再送しません。

## 起動せずに確認

```sh
./private_runner/scripts/build-macos-desktop-control.sh --check
```

macOS 13以降向けにネイティブアプリをコンパイルし、入力値の検証と画面座標のテストを実行します。インストール・アプリ起動・権限要求・画面取得・入力送信は行いません。画面取得やChromeのポップアップ操作は、初回セットアップ後にユーザーが実機で確認してください。
