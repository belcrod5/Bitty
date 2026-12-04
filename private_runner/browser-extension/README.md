# 普段のChromeをBittyから操作する

使用する各Chromeプロファイルに一度だけBitty拡張を登録します。複数プロフィールで同時に有効にできます。AIが使っていた同じタブを、ログイン状態や入力状態を維持したままiPhoneへ引き継ぎます。接続ごとのMac側の許可ダイアログは使用しません。

## 初回だけの設定

1. Runnerのリポジトリで次を実行します。既定では変更予定だけを表示します。

   ```sh
   node scripts/browser-control/install-extension.mjs
   node scripts/browser-control/install-extension.mjs --apply
   ```

2. **使用するChromeプロファイル**で `chrome://extensions` を開き、「デベロッパーモード」を有効にします。
3. 「パッケージ化されていない拡張機能を読み込む」で、コマンドが返した `extensionPath` を選択します。初回の拡張権限の確認はユーザーが行います。
4. 対象プロフィールのChromeツールバーでBitty拡張を開き、表示された「接続ID」をコピーします。拡張が隠れている場合は拡張機能メニューから開けます。
5. 同じChromeを起動したまま、対象プロフィールの接続IDを伝え、エージェントに同じタブの操作パネルを依頼します。

拡張・Native Messagingホストと接続に必要な既存ws実装は、ユーザーの `Library/Application Support/Bitty/BrowserControl` にコピーされます。ホストは既存の共有Runner socketを利用し、専用の接続キーを同じ保存先に所有者専用権限で保持します。Runnerの管理トークンをChromeへ渡しません。開発worktreeを削除しても動作します。ソースを更新して拡張を更新するときは再度 `--apply` し、Chromeの拡張ページからBitty拡張を再読み込みします。Chromeの他の拡張やログインデータは変更しません。

## プロフィールの選択

接続IDはRunnerが接続ごとに割り当てる `browserId` です。プロフィール名、Googleアカウント、タブの内容は収集しません。対象プロフィール内の拡張に表示されたIDとCLIの候補を照合して選びます。

```sh
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs browsers
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs discover \
  --browser-id <対象プロフィールの接続ID> \
  --origin https://example.com --url https://example.com/account
```

複数接続時は `--browser-id` が必須です。接続が一つの場合の省略は従来どおり使えます。指定したIDが存在しない場合は停止し、他プロフィールへ切り替えません。同じURLや同じ数値のタブIDが別プロフィールにあっても、選んだ接続の中だけで探索・操作します。Chrome・拡張・Native Messagingホスト・Runnerの再接続でIDは変わるため、同じプロフィールの拡張から現在のIDを取得し直します。古いカードのIDは再利用しません。

更新時はRunner更新と `install-extension.mjs --apply` の再実行後、**有効な各プロフィールで**Bitty拡張を再読み込みしてください。新しい拡張に追加の権限はありません。接続IDが出ない場合はRunnerと拡張の両方の更新を確認します。

## 接続と引き継ぎ

AI側の接続と同じタブを特定し、ユーザーへ引き継ぐ手順は [bitty-browser-control スキル](../../skills/bitty-browser-control/SKILL.md#identify-and-hand-off-the-same-tab) を参照してください。Playwrightの接続ごとのタブ一覧と、Chrome全体のタブ一覧は一致しない場合があります。操作パネルを出すためのPlaywright再接続は不要です。同じサイトの複数タブは、元のブラウザツールが既に観測した完全URLを `discover --origin <origin> --url <URL>` に指定して絞り込めます。URLの指紋だけを送信し、拡張内で照合するため、他のタブのURL・タイトル・内容は返しません。同じ完全URLも複数ある場合は実際のタブIDで照合し、特定できなければ推測せず停止します。URL絞り込みを使うには更新後のRunnerとBitty拡張が必要です。AI操作を再開する際の接続復旧と、ユーザー向けパネルの準備を区別します。

最初はカード情報だけを作成し、iPhoneで「ブラウザを開く」を押すと、そのタブへの接続・画面転送を始めます。画面や入力はAIの応答、履歴、ログへ返しません。Wi-Fi切り替えやアプリの背景化では私的な表示・入力を破棄し、同じカードを開き直せます。ChromeやNative Messagingホストが再接続した場合は、古いブラウザIDで別プロファイルへ接続せず、同じタブを検出してカードを作り直します。

`browser_extension_not_connected` は初回設定・Chrome起動・Runner起動を確認します。`browser_extension_ambiguous` は複数のプロファイルでBitty拡張が動いている状態です。他プロフィールを無効にせず、対象プロフィールのBitty拡張から接続IDをコピーし、`discover --browser-id <接続ID>` に指定してください。
