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
4. 対象プロフィールのChromeツールバーでBitty拡張を開き、表示された「プロフィールID（固定）」をコピーします。拡張が隠れている場合は拡張機能メニューから開けます。
5. 同じChromeを起動したまま、対象プロフィールの固定IDを一度伝え、エージェントに同じタブの操作パネルを依頼します。

拡張・Native Messagingホストと接続に必要な既存ws実装は、ユーザーの `Library/Application Support/Bitty/BrowserControl` にコピーされます。ホストは既存の共有Runner socketを利用し、専用の接続キーを同じ保存先に所有者専用権限で保持します。Runnerの管理トークンをChromeへ渡しません。開発worktreeを削除しても動作します。ソースを更新して拡張を更新するときは再度 `--apply` し、Chromeの拡張ページからBitty拡張を再読み込みします。Chromeの他の拡張やログインデータは変更しません。

## プロフィールの選択

プロフィールID (`profileId`) は拡張が初回に生成し、そのChromeプロフィールの `chrome.storage.local` に保存する固定UUIDです。一度指定したIDはChrome・拡張・Native Messagingホスト・Runnerの再起動や再接続後も使えます。同期ストレージには保存せず、プロフィール名・Googleアカウント・タブの内容は収集しません。対象プロフィール内の拡張に表示された固定IDで選びます。

```sh
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs browsers
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs discover \
  --profile-id <対象プロフィールの固定ID> \
  --origin https://example.com --url https://example.com/account
```

固定IDにはローカルな名前も登録できます。対象プロフィールの固定IDを確認して一度登録すれば、以後は名前だけで選べます。

```sh
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs set-profile \
  --name work --profile-id <対象プロフィールの固定ID>
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs profiles
node skills/bitty-browser-control/scripts/bitty-browser-control.mjs discover \
  --profile work --origin https://example.com --url https://example.com/account
```

名前は大文字・小文字を区別します。空白や括弧を含む名前はシェルで引用してください。同じ名前への `set-profile` は対応IDを更新し、他の登録は保持します。名前と固定IDだけを共有・Git管理外の `private_runner/logs/browser-control-profiles.json` に所有者専用権限で保存するため、worktreeを切り替えても登録は引き継がれます。既定のプロフィールは保存しません。`profiles` / `set-profile` はRunner未起動時も使えます。不明な名前や未接続の登録先は、他プロフィールへ切り替えず停止します。

`browsers` は接続中のプロフィールIDと接続IDだけを一覧します。複数接続時は登録名の `--profile`、固定IDの `--profile-id`、または従来の `--browser-id` を一つだけ明示します。併用はできません。接続が一つの場合の省略は従来どおり使えますが、対象プロフィールが既知なら固定IDで指定してください。未接続・不明な固定IDは他プロフィールへ切り替えません。同じ固定IDが複数接続に現れた場合も停止します。同じURLや同じ数値のタブIDが別プロフィールにあっても、選んだ接続の中だけで探索・操作します。

接続ID (`browserId`) はRunnerが接続ごとに割り当てます。`discover --profile-id` はその固定IDの現在の接続IDを返し、`request` / `replace` は返された接続IDとタブIDに固定します。再接続後は同じ固定IDで再探索できますが、古いカードは再利用せず作り直します。入力の自動再送は行いません。固定IDは認証情報ではなく、既存のローカル接続認証を引き続き使用します。

更新時はRunner更新と `install-extension.mjs --apply` の再実行後、**有効な各プロフィールで**Bitty拡張を再読み込みしてください。固定ID保存のため `storage` 権限を追加しています。更新したホストは拡張の固定ID登録を待つため、ホストと拡張を両方更新します。古いホストと古い拡張の組み合わせによる既存接続は接続IDによる従来方式で利用できますが、固定ID選択には対応したホストと拡張が必要です。

固定IDの保存・読み込みに失敗した場合は接続を開始しません。拡張を再読み込みして再確認してください。拡張の削除・再インストールや拡張ストレージの消去では固定IDが変わります。Chromeプロフィールのデータを複製すると固定IDも複製されるため、同じIDの接続が複数ある間は選択できません。複製側だけでBitty拡張を削除・再登録し、別の固定IDにしてから使用してください。

## 接続と引き継ぎ

AI側の接続と同じタブを特定し、ユーザーへ引き継ぐ手順は [bitty-browser-control スキル](../../skills/bitty-browser-control/SKILL.md#identify-and-hand-off-the-same-tab) を参照してください。Playwrightの接続ごとのタブ一覧と、Chrome全体のタブ一覧は一致しない場合があります。操作パネルを出すためのPlaywright再接続は不要です。同じサイトの複数タブは、元のブラウザツールが既に観測した完全URLを `discover --origin <origin> --url <URL>` に指定して絞り込めます。URLの指紋だけを送信し、拡張内で照合するため、他のタブのURL・タイトル・内容は返しません。同じ完全URLも複数ある場合は実際のタブIDで照合し、特定できなければ推測せず停止します。URL絞り込みを使うには更新後のRunnerとBitty拡張が必要です。AI操作を再開する際の接続復旧と、ユーザー向けパネルの準備を区別します。

最初はカード情報だけを作成し、iPhoneで「ブラウザを開く」を押すと、そのタブへの接続・画面転送を始めます。画面や入力はAIの応答、履歴、ログへ返しません。Wi-Fi切り替えやアプリの背景化では私的な表示・入力を破棄し、同じカードを開き直せます。ChromeやNative Messagingホストが再接続した場合は、古いブラウザIDで別プロファイルへ接続せず、同じタブを検出してカードを作り直します。

`browser_extension_not_connected` は初回設定・Chrome起動・Runner起動を確認します。`browser_extension_ambiguous` は接続先の指定がない複数接続、または固定IDの重複です。他プロフィールを無効にせず、対象プロフィールのBitty拡張から固定IDを一度コピーし、`discover --profile-id <固定ID>` に指定してください。固定IDが重複している場合は上の手順で複製側を再登録します。
