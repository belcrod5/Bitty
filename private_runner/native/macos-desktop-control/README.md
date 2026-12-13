# Bitty Desktop Control

ユーザー専用操作パネルへMacの**メイン画面**を転送し、Chrome本体の保存確認などを含むOS上の操作を受け付ける常駐アプリです。Dockやウィンドウは出さず、メニューバーの「Bitty操作」から操作停止・終了できます。別のディスプレイ、ログイン画面、Touch IDなどを含むすべての認証画面への対応は保証しません。Macのロックや画面スリープ等でSCKがメイン画面を提供しない場合は、画面利用不可としてロック解除・画面点灯後の再依頼を案内します。ロック解除・自動再接続は行いません。

## 初回セットアップ

```sh
./private_runner/scripts/build-macos-desktop-control.sh
./private_runner/scripts/build-macos-desktop-control.sh --apply
```

最初のコマンドは説明だけを表示します。`--apply`だけがビルド・署名・`~/Applications/Bitty Desktop Control.app`へのインストールを行います。Developer ID Applicationの有効な署名IDが一つだけある場合に限り自動選択します。それ以外は `--identity 'Apple Development: ...'` などで明示します。署名ID一覧は `security find-identity -v -p codesigning` で確認できます。ad hoc署名への代替はありません。秘密鍵や証明書をリポジトリに保存する必要はありません。

インストールが成功しなければ、後続のRunner再起動やiOSビルドへ進まないでください。`--apply`は候補のビルド・署名・検証後に、固定配置の専用アプリだけを終了して更新します。通常終了しない場合は強制終了を試し、終了を確認できなければ更新せず元のアプリを残します。更新中はリモート操作が切断されるため、更新後に新しいカードを依頼してください。今回の版は1.2（build 9）です。配置済みアプリのbuildは次で確認できます。

```sh
/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$HOME/Applications/Bitty Desktop Control.app/Contents/Info.plist"
```

接続開始時にRunnerが固定のprotocolVersion 3を確認します。旧版や不一致なら画面取得・入力を開始せず、「MacのBitty Desktop Controlを更新してください」と表示します。

初めて端末の操作パネルを開いた際に、このアプリへ画面収録・アクセシビリティを許可してください。設定は「システム設定 → プライバシーとセキュリティ」にあります。許可後に再起動を求められた場合は、メニューバーの「Bitty操作 → 終了」を選び、新しい操作カードを依頼して開きます。更新時に事前の終了操作は不要です。

アプリはRunnerがLaunch Services経由で起動します。実行ファイルをNodeの子プロセスとして直接起動しません。固定の配置先・Bundle ID・署名を維持して、worktreeの切り替えや更新による許可の取り直しを減らします。macOSによる再確認や署名の変更で再許可が必要になる場合はあります。

## Computerからの接続

左ナビのComputer画面から、会話やAIの依頼なしに接続できます。認証済みの同じ端末で明示的に接続を押した場合だけ、以前の会話のMac操作を終了してMacの操作を切り替えます。別端末の操作中は切り替えず、使用中と案内します。カードの同期や画面表示だけでは取得を開始しません。Computer画面を閉じる・背景へ移ると終了します。通信切断時は未送信入力を捨て、同じ操作画面が前景にある場合だけ接続を復旧します。画面離脱・背景化・閉じる後は、再び明示的に接続する必要があります。AI用HTTPからこの接続を作成・操作・取得することはできません。

## 動作とローカル通信

アプリの起動自体では画面取得や入力を開始しません。端末でパネルを開いたセッションだけが操作できます。パネルを閉じる、会話を離れる、通信が切れる、メニューバーから停止する、いずれの場合も取得と入力を停止し、押下中のマウスボタンを解放します。アプリは終了するまで待機します。Macへのログイン時の自動起動は設定しません。パネルを開くときと検証済みの入力を受けたときだけ、公開IOKit APIへリモート利用者の活動を宣言します。スリープ時は同じメイン画面の復帰を最大1.25秒待ち、その後にSCKを1回だけ照会します。活動のassertion IDはセッションで保持・更新し、停止・失敗時に解放します。frame/ACK/タイマーでは活動を宣言せず、OSのロックも解除しません。

Mac側の「操作を停止」「終了」やネイティブアプリの障害で接続が切れた場合、操作カードも終了し、自動でアプリを再起動・再接続しません。再び操作するには、新しいカードを依頼してください。

Unix socket `/private/tmp/bitty-desktop-<uid>/control.sock` と、起動ごとに変わる `session-token` を使います。ディレクトリは所有者専用0700、socketとtokenは0600です。接続元UIDを `getpeereid` で確認し、tokenで認証した一つの接続だけを許可します。公開TCPポートは作りません。

接続時にRunnerが常駐アプリを再度開くと、アプリは保存先の所有者・権限と起動時のソケットを確認します。一時ファイルの清掃などで `session-token` だけが消えていれば、新しいトークンを発行し、以前のトークンを無効にします。既存ファイルは上書きしません。再発行は認証済みの接続を維持し、画面取得や入力を開始しません。診断ログには `token_recovery` と結果を記録します。

同じMacログインユーザーはローカル資格ファイルを読めるため、任意の同ユーザーshellによる観察・操作を技術的に防ぐものではありません。

NDJSON要求は `{id, method, ...}`。最初は `authenticate` とtoken、その後はすべてsessionIdを付けて `start`、`ack`（frameId）、`input`（frameId・input）、`stop` を送ります。認証成功の応答は `{id, result:{protocolVersion:3}}`。stopの成功応答は `{id, sessionId, result:{stopped:true}}` で、取得・入力の無効化と認証済み接続の所有権解放を保証します。Runnerはこの応答と開始途中の旧接続の停止を待ってから、新しい接続を開始します。その他の応答は `{id, sessionId?, result:{}}` または `{id, sessionId?, error:{code}}`。イベントはsessionIdを伴う `frame`（frameId・JPEG base64・width・height）、`focus`（focus情報）、`invalidated`、`error`（code）です。画面や入力内容をログ・ファイル・AIへの応答へ保存しません。

入力は端末が表示完了をACKしたフレームの座標に対応させます。ディスプレイ構成変更時には停止します。文字・キーは、フレームのAXフォーカス参照と現在の参照・世代が一致するときだけ受け付けます。AXから参照を取得できないアプリでは文字入力に対応しません。入力欄の値は読み取りません。AX通信の待ち時間はプロセス全体で0.1秒に制限します。入力先の確認がタイムアウトした場合は文字入力を無効にし、映像・マウス操作を続けます。上限を設定できなければ操作を開始しません。OSがsecure text fieldとして公開する欄は端末にもpassword種別を通知します。クリップボードは使わず、文字をUnicodeキーボードイベントとして送ります。アプリ側の入力処理による違いは実機検証が必要です。

右クリックは `contextmenu` 入力の正規化座標へ、右ボタンの押下・解放を続けて送ります。左ボタンでドラッグしている間は受け付けません。押下した右ボタンを次の入力や停止まで保持しません。

映像はRetinaのbacking pixelsを使い、縦横比を保って2560×1920ピクセル以内に収めます。[SCDisplayの寸法はポイント](https://developer.apple.com/documentation/screencapturekit/scdisplay)なので、表示モードのpixelWidth/width比を適用します。入力の座標は引き続きCGDisplayBoundsのポイントへ対応させます。JPEG品質は0.85を優先し、容量が大きいときは0.65・0.45・0.25・0.1の順に下げます。寸法は変えず、端末のズームや文字入力をリセットしません。JPEGを1.5MiB以下・base64を2MiB以下に保ち、最小品質でも容量を超える場合や変換に失敗した場合は明示的に停止します。映像を捨て続けることはありません。

画面は一枚ずつACKを待ち、10秒以内に最初の画面やACKが届かなければ停止します。通信復旧時に入力を再送しません。

## 起動せずに確認

```sh
./private_runner/scripts/build-macos-desktop-control.sh --check
```

macOS 13以降向けにネイティブアプリをコンパイルし、入力値・画面座標・右クリックイベントの構築・Retina解像度の計算・合成画像でのJPEG容量制限をテストします。インストール・アプリ起動・権限要求・画面取得・入力送信は行いません。画面取得やChromeのポップアップ操作は、初回セットアップ後にユーザーが実機で確認してください。


診断にはmacOS標準のOSLogを使います。subsystemは `com.bitty.private-runner.desktop-control`、categoryは `lifecycle` です。初期化完了の `ready`、認証・取得開始・ストリーム異常などの固定stage、許可済み分類domain、数値codeだけを記録します。BittyControlのcodeは1:不正コマンド、2:古い画面、3:古い入力先、4:利用不可、5:使用中、6:権限不足、7:画面利用不可です。AX設定・ScreenCaptureKit等はOSの数値エラーを保持します。エラー説明、userInfo、任意domain、ファイルパス、資格情報、画面、入力、AXの値は記録しません。

ブラウザの入力欄がAXツリーをまだ公開していない場合に備え、フォーカス中のアプリが変わったときだけ`AXEnhancedUserInterface`を要求し、システム全体の`AXFocusedUIElement`を読みます。Chromiumの有効化は非同期なので、その間は映像を継続してキーボードを無効に保ち、後続フレームでフォーカスを取得します。AXの待機上限、表示済みフレームとフォーカス世代の照合は維持します。非対応アプリへの要求は無視し、他の支援機能を無効にする操作はしません。実装根拠は[ChromiumのmacOSアプリ実装](https://github.com/chromium/chromium/blob/main/chrome/browser/chrome_browser_application_mac.mm)です。
