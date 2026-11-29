# 確認ボタンを繰り返さないChrome接続

既存のログイン済みChromeで、検索・商品詳細・注文履歴・カート表示・追加・削除をプログラム実行するときに使う。MicrosoftのPlaywright公式拡張を利用し、初回に登録するプロファイル固有のキーで接続する。プログラムのマウス移動・1文字ずつの入力を維持し、AIの画面操作も同じPlaywright接続を使う。

## 初回だけ

1. `<skill>/scripts/amazon/` で `npm run chrome -- setup-extension` を実行する。返されたローカルURLが登録画面。30分で閉じるため、期限切れなら同じコマンドで開き直す。
2. ユーザーに、AmazonへログインしているChromeへ[Playwright公式拡張](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)を追加してもらう。拡張のインストール確認はユーザーが行う。
3. ユーザーが拡張アイコンを開き、`PLAYWRIGHT_MCP_EXTENSION_TOKEN` の値をローカル登録画面へ貼り付けて保存する。チャットにキーを貼らせない。通常はプロファイル欄を空欄にする。必要な場合だけ実際のプロファイルディレクトリ名（`Default`、`Profile 1`等）を指定する。
4. 設定は `.chrome-extension.json` に所有者専用権限で保存され、Git対象外。トークンの本文をログや返答へ出さない。保存完了だけを接続成功扱いにせず、以下の接続・実行を確認する。

公式に提供されたトークン認証を使う。Chromeの「許可」を自動で押したり、確認機能を無効にしたりしない。Chromeのリモートデバッグ設定はこの方式には不要。

## 通常の操作

`status` は接続確認、`browser-status` はタブの表示内容の確認。接続中でもAmazonタブがなければ `browser-status` の `tabState: missing` となる。各タブの `loginState` は `signed_in`（画面上のログイン表示）、`signed_out`、`login_required`、`verification_required`、`unknown`。`signed_in` でも次の操作で追加認証が出ることはある。`unknown` やタブ不在をログアウトと断定しない。氏名やCookieは返さない。

```sh
npm run chrome -- status
npm run chrome -- start
npm run chrome -- status
npm run chrome -- search "ボールペン"
```

設定済みなら `start` は公式拡張へ接続する。`status` の `transport: "extension"` と `state: "connected"` を確認する。未設定ではエラーで停止し、直接接続に自動で切り替えない。先に初回設定を完了する。既存ワーカーが直接接続なら、実行中でないことを確認して `stop` 後に起動し直す。

トークン接続は同じChromeプロファイルに新しい空タブを作り、そのタブを制御する。既存のAmazonログイン状態を利用するが、普段の他のタブを無断で取得しない。最初の操作でその空タブをAmazonへ移動し、以後は同じ接続・タブを使う。複数の対象があるときだけ実在するURLを `--tab-url` で指定する。明示URLが見つからなければ空タブへ切り替えず停止する。

検索のほか、`search-results`、`search-next`、`detail`、`detail-current`、`orders`、`orders-search`、`orders-results`、`orders-next`、`orders-resume`、`cart`、`cart-add`、`cart-remove`、`browser-status` が同じ接続で利用できる。コマンドの引数・結果・認証判定はSKILL.mdと共通。検索・追加・削除は固定コマンドを使い、詳細ページの選択項目はAIが以下の公開Playwright CLIで操作する。商品データの受け取りとページングは [catalog.md](catalog.md) に従う。

購入履歴の検索・認証後の再開は [orders.md](orders.md)。Amazonの認証時は接続を停止せず、同じタブを維持する。`start` 時に同名の公式Playwright接続が残っていれば、公開CLIの一覧から再利用する。

停止は `npm run chrome -- stop`。自動の30分切断は行わない。Chrome終了などで切断されたら、実行中の操作の結果を確認し、`stop` → `start` で接続だけを作り直す。保存済みキーが有効なら接続ごとの確認は不要。失敗した検索・追加を自動再実行するものではない。拡張のキーを再発行した場合は初回設定をやり直す。

## 応答待ち終了後の結果取得

CLIの240秒の応答待ちを超えた場合、`COMMAND_PENDING`・終了コード4と `requestId` / `resultCommand` を返す。接続後に応答を失った場合は `COMMAND_RESULT_UNAVAILABLE`。いずれも裏の処理が止まったことや、追加失敗を意味しない。`resultCommand` は操作を再送せず、その実行の状態・完了結果だけを返す。

```sh
npm run chrome -- result <応答のrequestId>
```

処理中は `requestState: running`・終了コード4、完了後は元コマンドの結果JSON・終了コードと `requestState: completed` を返す。IDを省略した `result` は実行中、または直近のコマンドが対象。`status` も `busy`・`activeRequest`・`lastRequest` をブラウザへの問い合わせなしで返すため、ページ応答の遅延中にも使える。`status` のタブ情報はURLのみで、タイトル・画面内容は `browser-status` で読む。

実行結果はワーカー内で直近20件まで保持し、再起動で消える。`RESULT_NOT_FOUND` は追加失敗を意味せず、完了時に保存された `artifacts/` の結果で調査できる。実行中は別コマンド・接続停止を受け付けず、CLIの待機終了をきっかけに処理を再送・キャンセルしない。同じ実行IDの再受信も、進行状態や完了結果の返信だけで処理を繰り返さない。

## 操作前の自動アクティブ化

同じ対象タブが非表示またはフォーカスを失っていれば、[Playwrightの公開API `page.bringToFront()`](https://playwright.dev/docs/api/class-page#page-bring-to-front) を呼ぶ。表示状態とページフォーカスが戻ったことを確認してから操作する。移動・再読み込み・新しいタブへの置き換えは行わないため、詳細ページの選択や認証後の状態も保持する。

自動切り替えに失敗した場合は `TAB_ACTIVATION_FAILED` で停止する。`tab-activation` の `before` / `after` / `success` を確認する。API呼び出しの完了だけをアクティブ化成功とみなさず、接続許可の要求を繰り返さない。`search-results`・`detail-current`・`orders-results`・`browser-status`・`cart-status` では切り替えない。

## AIへの同じタブの引き継ぎ

Playwright拡張のタブは接続クライアントごとに所有される。別のPlaywright MCP接続では、買い物CLIのタブを一覧・操作できない。買い物では、既存の名前付き接続へ公開CLIで操作を送る。新しいMCP接続・タブの移管・追加の接続許可は不要。

1. `npm run chrome -- status` で `state: connected`・`transport: extension`・`busy: false` を確認し、`browser-status` の対象URLを読む。処理中・認証中は操作しない。
2. `scripts/amazon/` で次のコマンドを実行し、保持接続のセッション名を取得する。名前・タブ番号を過去の会話から固定しない。

```sh
node --input-type=module -e "import { sessionPaths } from './chrome-session.mjs'; console.log((await sessionPaths()).name)"
```

3. 下記の `<session>` を取得した名前に置き換える。`tab-list` のURL・商品を照合して既存タブを選び、`snapshot` で表示中の選択肢と要素参照を読む。同じURLが複数あって特定できなければ停止する。

```sh
node node_modules/playwright-core/cli.js cli --session=<session> tab-list --json
node node_modules/playwright-core/cli.js cli --session=<session> tab-select <最新のタブ番号> --json
node node_modules/playwright-core/cli.js cli --session=<session> snapshot --json
```

4. 最新のsnapshotで確認した対象だけを `click <要素参照>` または `select <要素参照> <値>` で選ぶ。すべての呼び出しに同じ `--session` を指定する。操作ごとにsnapshotを取り直し、選択表示・価格・在庫を確認する。通常の検索・履歴・追加・削除はこの経路で代行せず、同梱コマンドを使う。
5. 選択後に `npm run chrome -- detail-current --tab-url <選択後のURL>` を実行し、最終ASIN・選択値・価格をAIの確認と照合する。一致する同じタブのまま `cart-add` に進む。`detail --asin` による開き直しは不要。

接続を切断したり、新しいタブを作ったりしない。セッションや対象タブが見つからなければ停止し、`status` で確認する。公開CLIからの `open`・`attach`・`detach` や別セッションへの切替で補わない。ログイン・人間確認はユーザーに引き継ぎ、画面の画像・HTMLを保存しない。

接続単位の所有権は [Playwright公式拡張のTab Ownership](https://github.com/microsoft/playwright/blob/main/packages/extension/README.md#tab-ownership) を参照。

## カート追加

カート追加も公式拡張の保持接続を使う。ユーザーが追加を依頼した場合に [cart.md](cart.md) のコマンドを使う。結果はコマンドのJSONで確認する。

```sh
npm run chrome -- detail-current
npm run chrome -- cart-add --asin <選択後ASIN> --operation <同じ操作ID> --max-price <円> --tab-url <選択後の実際の商品URL>
```

追加・削除は既存接続専用。削除は [cart.md](cart.md) の `cart-remove` を使う。追加ではページを開き直さず、表示中の通常追加ボタンを選び、定期便・今すぐ買うのボタンは選ばない。クリック直前にもフォームのASIN・数量1・POST先・送信項目を検査し、送信前の記録をディスクに保存する。Amazonの通常追加フォームにも `isBuyNow=1` が含まれる場合がある。これは `/cart/add-to-cart` 宛てかつ `submit.add-to-cart` が選ばれた場合だけ許可し、購入ボタンの送信項目やチェックアウト項目は拒否する。

公式拡張では追加のCDPセッションが利用できず、Service Worker経由の通信全体は遮断できない。ページ通信の制限は補助とし、結果の `serviceWorkerBypass: false` にこの違いを記録する。成功は対象ASINを含む「カートに入れました」の実表示で確認する。同じ操作IDによる二重送信の防止はプログラムが内部で処理する。

接続更新時も `stop` → `start` で公式拡張に接続する。`--direct` は [明示的な診断用の旧方式](extension.md) であり、通常の買い物操作には使わず、許可を求めるための代替手順として案内しない。

## 検証範囲

2026-11-22、ユーザーのログイン済みChromeで公式拡張0.6.0を使い、検索・商品詳細・MONO消しゴム（B0016GHXSE）の数量1追加・成功表示・カート内容の確認まで実行した。接続許可の追加操作は不要だった。商品数は10→11、カート内の対象数量は1。

実画面の `/cart/smart-wagon` と `/gp/product/<ASIN>` 形式の商品リンクに対応した。隔離ブラウザでは同じキーによる再接続・ブラウザ再起動後の接続と検索を確認済み。Amazonの人間確認を防ぐ仕組みではなく、認証表示時は停止する。

根拠：[Playwright公式拡張の導入・トークン認証](https://github.com/microsoft/playwright/blob/v1.65.1/packages/extension/README.md)。接続は同梱CLIの公開コマンドと公開Browser APIで実装し、拡張の内部接続情報やChatGPT拡張の保存データを読み出さない。

接続状態が `connected` でページを読めても、入力イベントが届くとは限らない。2026-11-22には既存タブでマウス移動だけ届き、クリックが届かない事象を実測した。同じ接続の新しいカートタブではクリックできた。非表示だけを理由にユーザーへ前面表示を必須として求めず、まず商品操作のない領域で入力到達を切り分ける。カートなど読み取りページなら同じ接続の新規タブで比較できるが、認証中・選択途中・追加成功表示などの再開根拠があるタブは失わない。

同じ新しいAmazonタブと更新後のワーカーで `search "単4電池" --limit 3` を実行し、検索欄の実フォーカス・1文字ずつの入力・検索クリック・検索結果JSON取得まで成功した。追加の接続許可は不要。検索欄クリックは準備込み約4.8秒、検索ボタンクリックは約5.2秒。検証ログは `scripts/amazon/artifacts/2026-11-22T07-13-52-480Z/`。商品追加は行っていない。

2026-11-22、自動アクティブ化の実機確認では、診断タブにフォーカスを移した状態から `search "単4電池" --limit 3` を実行した。対象Amazonタブの `focused: false` → `true` をログで確認し、同じタブで検索結果取得まで成功。ユーザー操作・再接続・追加許可は不要だった。検証ログは `scripts/amazon/artifacts/2026-11-22T07-19-51-879Z/`。タブ自体の不調で公開APIが効かない場合まで解消したとは判断しない。
