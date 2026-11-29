# 普段のChromeをBittyから操作する

使用するChromeプロファイルに一度だけBitty拡張を登録します。AIが使っていた同じタブを、ログイン状態や入力状態を維持したままiPhoneへ引き継ぎます。接続ごとのMac側の許可ダイアログは使用しません。

## 初回だけの設定

1. Runnerのリポジトリで次を実行します。既定では変更予定だけを表示します。

   ```sh
   node scripts/browser-control/install-extension.mjs
   node scripts/browser-control/install-extension.mjs --apply
   ```

2. **使用するChromeプロファイル**で `chrome://extensions` を開き、「デベロッパーモード」を有効にします。
3. 「パッケージ化されていない拡張機能を読み込む」で、コマンドが返した `extensionPath` を選択します。初回の拡張権限の確認はユーザーが行います。
4. 同じChromeを起動したまま、エージェントに同じタブの操作パネルを依頼します。

拡張・Native Messagingホストと接続に必要な既存ws実装は、ユーザーの `Library/Application Support/Bitty/BrowserControl` にコピーされます。ホストは既存の共有Runner socketを利用し、専用の接続キーを同じ保存先に所有者専用権限で保持します。Runnerの管理トークンをChromeへ渡しません。開発worktreeを削除しても動作します。ソースを更新して拡張を更新するときは再度 `--apply` し、Chromeの拡張ページからBitty拡張を再読み込みします。Chromeの他の拡張やログインデータは変更しません。

## 接続と引き継ぎ

AI側の接続と同じタブを特定し、ユーザーへ引き継ぐ手順は [bitty-browser-control スキル](../../skills/bitty-browser-control/SKILL.md#identify-and-hand-off-the-same-tab) を参照してください。Playwrightの接続ごとのタブ一覧と、Chrome全体のタブ一覧は一致しない場合があります。操作パネルを出すためのPlaywright再接続は不要です。同じサイトの複数タブは、元のブラウザツールが既に観測した完全URLを `discover --origin <origin> --url <URL>` に指定して絞り込めます。URLの指紋だけを送信し、拡張内で照合するため、他のタブのURL・タイトル・内容は返しません。同じ完全URLも複数ある場合は実際のタブIDで照合し、特定できなければ推測せず停止します。URL絞り込みを使うには更新後のRunnerとBitty拡張が必要です。AI操作を再開する際の接続復旧と、ユーザー向けパネルの準備を区別します。

最初はカード情報だけを作成し、iPhoneで「ブラウザを開く」を押すと、そのタブへの接続・画面転送を始めます。画面や入力はAIの応答、履歴、ログへ返しません。Wi-Fi切り替えやアプリの背景化では私的な表示・入力を破棄し、同じカードを開き直せます。ChromeやNative Messagingホストが再接続した場合は、古いブラウザIDで別プロファイルへ接続せず、同じタブを検出してカードを作り直します。

`browser_extension_not_connected` は初回設定・Chrome起動・Runner起動を確認します。`browser_extension_ambiguous` は複数のプロファイルでBitty拡張が動いている状態です。対象以外のプロファイルではBitty拡張を無効にし、対象プロファイルだけで接続してください。
