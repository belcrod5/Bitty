# チャット画像の永続保存と高速表示

状態: 実装と検証中。基準コードは `8ca7f28`、調査日は 2026-11-30。
保存・参照・履歴・入力欄と FFmpeg による画像検査・縮小を実装し、合成した実画像のテストを実行している。
実機での一続きのペーストと実モデルによる画像認識・生成の受入確認も残るため、運用開始済みとは扱わない。

入力欄へ貼り付けた画像と、エージェントが生成した画像を、Runner が管理する永続ファイルとして保存する。
会話・下書き・再送イベント・端末キャッシュには、小さい画像参照と表示情報を保持する。
画像本体は表示時に別取得し、通常のチャット起動では原本の読み込み・変換・全画像の走査を行わない。

保存先の変更だけでは不足する。基準コードには生成画像の内容を落とす経路、画像だけの履歴行を落とす経路、
画像本体を含み得る raw relay 経路があった。今回の変更はこれらを同じ参照契約につなぐ。

## 1 対象と成立条件

対象は通常チャットの画像ペースト、画像付き送信、生成画像の表示、再接続、履歴復元、保存容量の管理とする。
Codex と Claude の対応状況を区別し、未対応 backend への画像送信は受付前に拒否する。
音声・動画、任意ファイルの配布、外部クラウドへの同期、全履歴基盤の置換は追加しない。

成立条件は次のとおり。

- 送信済み原本は Runner・アプリの再起動と worktree の削除を越えて保持される。
- 同じ入力・生成イベントの再送で画像や履歴行が増殖しない。
- 画像の保存が失敗したとき、正常保存済みの参照を返さない。
- テキストのない画像メッセージも、ライブ表示・履歴・端末キャッシュで残る。
- 画像機能が追加する起動処理と転送量は、そのページの参照数に依存し、原本サイズや全セッション数に依存しない。
- 自動整理は使用中の原本を消さず、再生成できるキャッシュと未使用データから行う。

## 2 基準コードで確認した問題

この節は変更前の `8ca7f28` の動作を示す。現在の実装契約は次節以降にまとめる。

### 入力とファイル転送

| 箇所 | 現在の動作 | 設計への影響 |
| --- | --- | --- |
| [ChatComposerInput](../expo/src/features/app/components/ChatComposerInput.tsx) | 値と送信 callback は文字列のみ | 画像参照を本文の文字列へ埋め込まず、下書きの添付状態として持たせる |
| [workspaceFiles](../expo/src/features/app/utils/workspaceFiles.ts) | クリップボード画像を一時ファイルにし、FormData で送る | バイナリを別送する既存方式は活かせる |
| [workspace-files](../private_runner/src/workspace-files.mjs) | 指定 workspace へファイルを書き、path を返す | 会話原本の所有権・保持・参照管理は提供していない |
| [agent-protocol](../private_runner/src/agent/agent-protocol.mjs) | `image.localRef` を受け付ける | パスをそのまま信用する入口にせず、管理された画像参照を解決する必要がある |
| [codex-turn-execution](../private_runner/src/codex-turn-execution.mjs) | image を native `localImage.path` へ変換する | この backend 境界でだけ実パスへ変換する |
| [claude-backend](../private_runner/src/claude-backend.mjs) | 非 text block を拒否する | Claude の画像対応を今回の前提にしない |

既存 multipart 処理は `Request.formData()` と `arrayBuffer()` で全体を展開する。
会話原本の入口として使う場合も、実読込バイト数と同時アップロード数を制限し、
Content-Length の申告だけに依存しない。新しい保存契約を既存 workspace 編集 API に押し込まない。

### ペーストのプラットフォーム差

基準コードの [clipboard.macos](../expo/src/features/app/clipboard.macos.ts) は画像取得が未対応だったが、
インストール済み `react-native-macos 0.81.9` の TextInput には `onPaste` と `pastedTypes` がある。
標準の画像イベントは data URI を返すため、チャット入力欄だけ Paper/Fabric の paste 入口で
小さな `bitty-clipboard-image:<changeCount>` に置き換える。native が読み取り前後に changeCount を照合し、
画像 bytes は JS を通さず端末ファイルへ保存する。画像ファイルのペーストも native 側で読み取り・縮小し、
元ファイルを上書きしない。入力欄のファイルイベントは path と拡張子由来の MIME のみを返し、
未検証の画像をイベント作成時にデコードしない。
この入口のためだけに新しい汎用クリップボード依存は追加しない。

iOS 標準 TextInput に同じ `onPaste` 契約はない。
Expo の画像取得や専用 PasteButton が使えても、「入力欄で通常のペースト」を実現した証拠にはならない。
今回の変更では iOS と macOS の native paste 入口を追加する。
iOS/macOS は共有する ImageIO の入口で、アップロード前に画像を長辺 4096 px 以下へ縮小する。
縦横比・向き・透過を維持し、拡大しない。小さく 25 MiB 以下で補助画像を含まない PNG/JPEG は再圧縮せず元の bytes を使う。
HDR gain map・深度などの補助画像を含むコンテナは、主画像だけを再符号化して静止画1枚にする。
入力欄のカメラ撮影も、clipboard と同じ ImageIO 正規化・staging・添付下書きの入口を使う。
JPEG の縮小は品質 0.85、PNG/TIFF/HEIC/WebP の変換は透過を保つ PNG とする。
高ビット深度などで 25 MiB を超える場合も、長辺 4096 → 3072 → 2048 → 1024 の最大4候補だけを試す。
符号化済みの入力は 256 MiB 以下に制限し、ImageIO で画素をデコードする前に
6400 万画素・縦横 32768 px 以下を確認する。
これにより 4800 万画素の写真も、完成後の転送・保存制限を上げずに扱える。ImageIO の縮小は
プロセス全体のメモリ上限を保証するものではない。iOS は利用可能な符号化済み画像を先に使い、
UIImage しか得られない場合は、取得済み UIImage の寸法を確認してから縮小した描画結果を PNG にし、
元解像度の PNG を先に作らない。この場合、元の符号化データ容量は取得できない。
Runner は従来どおり、完成した画像の 25 MiB・4000 万画素・縦横 16384 px を検証する。
読み取り失敗、形式不正、縮小不能な元データの上限超過を別のメッセージで示す。
native コードのコンパイルと fixture 検証を実際の入力欄での動作確認と区別する。

### 生成と履歴

現在の native Codex は画像生成イベントに複数の表現を持つ。
インストール済み `codex-cli 0.172.0` から生成した schema では、`imageGeneration` の画像本体は
`fileId` または inline `result`、付加情報として `savedPath` を持つ。
調査した schema は upstream `rust-v0.172.0` の commit `3d86e43b075adeba2193ec5c22ac92f55afd82e6` と一致した。
[固定した生成完了 schema](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/app-server-protocol/schema/json/v2/ItemCompletedNotification.json#L1798)

この版の公開 ClientRequest に fileId から画像 bytes を返す API は確認できない。
`fs/readFile` は path 入力であり、`thread/attachment/*` は thread と任意 resource の所属を管理する機能で、
画像の binary store ではない。これを画像本体の取得や GC の基盤として流用しない。
画像生成は保存を試みてから結果を返すが、保存失敗時は savedPath が無い場合がある。
[画像生成の保存処理](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/ext/image-generation/src/tool.rs#L265)、[Thread attachments](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/app-server/README.md)

[server-runtime](../private_runner/src/server-runtime.mjs) の `compactImageGenerationItemForResume` は
`thread/resume` の一部送信だけを軽量化し、上記の現在のフィールドを引き継がない。
また、raw relay の保存・再送より前に永続画像へ変換する仕組みではない。
一方、現在の agent backend は画像生成 item の開始・完了を扱うが、画像本体の永続保存を行っていない。
したがって「生成画像はすでに保存され、表示だけ足せばよい」とは扱えない。

[agent-runtime](../private_runner/src/agent/agent-runtime.mjs) の履歴変換 `historyContent` は本文と command のみ、
[useLlmSessionExplorer](../expo/src/features/app/hooks/useLlmSessionExplorer.ts) の 605–615 行は画像だけの item を落とし、
[sessionMessagesCache](../expo/src/features/app/utils/sessionMessagesCache.ts) の 156–188 行は未知の添付情報を落とす。
これらの保存行 schema まで、
同じ画像参照を通す必要がある。表示部品だけの対応では復元時に画像が消える。

### 既存の性能上限

端末の履歴キャッシュには 1 セッション 512 KiB、全体 16 MiB の上限がある。
ただし現在のトリムは最低 1 行を残すので、巨大な画像文字列が 1 行に入れば上限だけでは防げない。
画像本体を履歴行へ入れない契約を先に作る。

現在の端末 cache 表示も network 更新を待つ経路があり、すでに cache 先行表示ができているとは扱わない。
Codex の最新履歴は最大 20 件に制限される一方、Claude は最大 500 件と全 transcript 走査の経路を持つ。
provider のファイル探索や履歴解析、既存 JSON store に別の上限がある。
この media 設計で「100 万セッション全体が高速になる」とは主張しない。
新しい画像機能が全件走査や全件メモリ展開を増やさないことを測定する。

## 3 保存先とデータの分離

macOS の既定保存先を次とする。実パスは履歴の識別子にはしない。

```text
~/Library/Application Support/Bitty/Runner/media/
  index.sqlite               保存領域 identity 所有権 参照 状態 取得元
  originals/ab/<mediaId>      原本
  inputs/ab/<operationKey>/   native 入力用の操作別 hardlink alias
  staging/<uploadId>          保存途中
  thumbnails/ab/<mediaId>     再生成可能な表示用画像
```

`mediaId` は不透明なランダム ID とし、先頭の一部でディレクトリを分ける。
原本を一つのディレクトリへ百万件並べない。
同じ OS ユーザーで動く main と worktree はこの同じ領域を使い、Runner の同時起動を既存手順どおり避ける。
`tmp`、cache、checkout、worktree、ログのローテーション対象には原本を置かない。
ほかの OS は OS のユーザーデータ領域に同じ配置を作る。S3 接続や保存方式の選択肢は今回追加しない。

Apple は `Application Support` と一時領域を用途で分けており、一時ファイルの保持は保証していない。
実際の位置は OS API に従って求める。[Apple File System Basics](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemOverview/FileSystemOverview.html)

データの責任を次のように分ける。

| データ | 正とする保存先 | 再作成 |
| --- | --- | --- |
| 原本と integrity 情報 | Runner media 領域 | 原則できない |
| 所有権 原本と会話の結び付き provider 取得元 | media index | キャッシュから推測しない |
| 会話本文と provider 実行履歴 | 既存 backend の履歴 | 今回は置換しない |
| サムネイルと端末表示用ファイル | 個別の容量制限付き cache | 原本から再生成できる |
| 通信 URL | 現在の Runner 接続から構築 | 履歴へ固定しない |

原本は添付データであり、cache の LRU と一緒に消さない。
native Codex が別の durable store を持つ場合も、どちらを保存の責任主体にするかを明示し、
未確認の native 保持期限を Bitty の保持保証として使わない。

## 4 最小の参照契約

クライアントへ渡す画像 block は、例えば次の小さい情報に限定する。

```json
{
  "type": "image",
  "mediaId": "...",
  "mimeType": "image/png",
  "byteSize": 123456,
  "width": 1280,
  "height": 720,
  "status": "ready",
  "revision": 1
}
```

`status` は少なくとも `importing`、`ready`、`unavailable` を区別する。
保存が済む前には `ready` を返さない。欠落した原本も正常な画像として扱わない。
本体、data URI、署名付きの期限切れ URL、token、実ファイルパスはこの block に含めない。
画像の枚数・メタデータ・ファイル名にも上限を置き、参照だけでも無制限に増えないようにする。

既存の Agent protocol version は 2 であり、`image.localRef` は実パスを表す。
新契約では `image.mediaId` を追加し、`localRef` と同時指定した block は拒否する。
protocol version 2 のまま capability に `mediaReferences: {version: 1, input: boolean, output: boolean}` を追加し、
この capability が無い server/backend へ新クライアントは managed media を送信しない。
既存 localRef の意味は変えず、新しい mediaId だけを所有権確認と参照保護の対象にする。
旧 client が画像 block を表示できない場合も、保存済み参照を本文へ Base64 化して補わない。
新しい normalizer と capability の整合性を契約テストで固定する。

neutral Agent の capability は native relay の wire schema を暗黙に変更しない。
現実装の画像参照表示は neutral Agent 経路を使い、raw と envelope の native relay は共に画像本体を省略する。
native relay 内に新しい画像参照 descriptor を混ぜる機能は導入しない。
RPC id、順序、sequence、native の実行所有権は維持する。
raw native 接続へ独自の descriptor や架空の native fileId を差し込んで透明互換とは呼ばない。
保守対象の旧 client には、小さい画像省略の投影を使う。
imageGeneration item は配列から除き、その start/completed 通知も対で省略する。
tool 結果の既知の画像 block は取り除いて text と status を残し、RPC の id と turn の terminal lifecycle は維持する。
本文のない画像メッセージは、既存 schema で表せる短い未対応表示を使う。画像付きだった事実を別の本文へ誤関連させない。
省略しても relay の sequence と control の ACK が整合することを、実際の raw/envelope parser の fixture で確認する。
保守対象外の任意の native RPC consumer との互換は保証せず、必要な client は relay/turn の受付前に更新を要求する。
生成開始後の画像検出を理由に接続を閉じたり、失った terminal を自動再送で補ったりしない。
この旧 client 投影を検証してから有効化し、互換性のために画像 bytes を bypass しない。

会話の item は本文と画像 block を同時に持てる。
本文が空でも画像 block があれば、行の変換・キャッシュ・表示・検索結果の要約で保持する。
要約は「画像 1 枚」等にとどめ、本体の文字列化や画像の自動 OCR を追加しない。

画像参照は次の identity と組み合わせて使用する。

- media 所有権は `runnerStoreId / subjectId / mediaId` に属する。store ID は永続値で、token や URL のハッシュではない。
- 会話は既存の `backendId / nativeSessionId`、新規会話の送信前は `clientOperationId` へ結び付ける。
- provider 由来の画像の canonical key は、provider 保存領域の identity、backend、会話、item、block の安定 ID とする。
- native turn ID は任意の provenance として保持する。history に turn ID が無くても、同じ安定 item ID の live と収束する。
- native fileId も取得元の provenance に保持するが、Bitty mediaId や canonical key の代わりにはしない。

ページ内の配列 index や表示順を永続 identity にしない。
Bitty 発の送信は clientOperationId、native が安定 item ID を返した後はその ID を使い、両者の alias を記録する。
event_msg と response_item も、この証拠のある alias で同じ送信へ結び付ける。
同文送信や画像だけの送信を本文一致で推測してペアにしない。
native ID が無い履歴は、安定性を確認できた provider file generation と record offset の組を使える場合に限る。
いずれも確認できない結果は未関連として保持し、任意の直近送信へ結び付けない。
同じ画像の live と history はこの source key に収束させる。
メッセージの identity と画像の内容ハッシュを混同しない。
ハッシュは integrity の検証に使い、初期実装でユーザーをまたぐ重複排除は導入しない。

## 5 原本と参照を矛盾させない保存

media index は画像バイト列を持たない SQLite とする。
参照数を JSON 全体の読込・書換えで管理せず、所有者と source key と状態に index を持たせる。
既存の小さい設定 store を media 全件 index へ拡張しない。
外部キーと UNIQUE 制約を使い、複製した可変 refCount だけを正にしない。

主な記録と lookup key を次に限定する。store identity は DB metadata の一行で保持する。

| 記録 | 主なキーと保持内容 |
| --- | --- |
| media | mediaId 主キー、owner、immutable 原本名、checksum、状態、descriptorRevision |
| refs | owner、種別、uploadId または draftId または operationId または session/item、mediaId の一意な結び付き |
| sources | nativeStore/backend/session/item/block の一意 key、mediaId、任意の native turn/fileId、取得状態 |
| drafts | owner/backend/session または未解決 composer scope、draftId、本文、画像 ID 配列、revision、期限 |
| sessionMedia | owner/backend/session 主キー、その session の mediaRevision |

scope と lookup key、状態・期限の index を作り、会話全件を毎回 JSON 化しない。
参照の外部キーは owner と mediaId の組にも整合し、別所有者の原本へ参照を作れないようにする。
native schema に画像完了の version があるとは仮定しない。
同じ source key と checksum の再受信は同じ結果として扱う。
別 checksum が来た場合は、先に保存した原本と参照を維持して conflict を記録する。
別 generation の安定 identity や明示的な置換の証拠がある場合だけ、新しい source として追加する。
途中の空イベントや started の再送で ready を importing に戻さない。

SQLite transaction と通常の画像ファイル書込みは一つの transaction ではない。
次の順序と復旧規則で、その隙間を扱う。

1. 所有者と upload id を検証し、index に `staging` と保存先 identity を記録する。
2. staging ファイルへバイト数を数えながら書き、種類・dimensions・checksum を検証する。
3. 原本を immutable な最終名へ移し、ファイルと親ディレクトリの永続化を確認する。
4. transaction で `ready` と所有者の参照を同時に確定する。upload は期限付き upload 保護、生成は source/item へ結び付ける。
5. commit 後にだけ画像参照を返す。

途中停止した `staging` はその記録から復旧する。
staging ファイルとディレクトリの sync 後に receipt 完了を記録し、受信途中のファイルは decode 可能でも ready にしない。
原本の shard や操作別入力ディレクトリを新設するときも、各段の親 entry を sync してから次へ進む。
最終ファイルがあっても index が未完なら内容を検証して確定するか未使用として整理する。
index の `ready` に対してファイルが欠けた場合は `unavailable` とし、参照先の原本を別画像で補わない。
ファイルを先に置いた孤児と、参照だけを先に公開した破損を同じ状態として扱わない。

書込みは一つの media 管理処理で直列化する。
巨大な画像変換、全件 SQL、全ディレクトリ探索を HTTP/WS のイベント処理に置かない。
`node:sqlite` は導入済み Node 22 系で使えるが同期 API なので、短い indexed query に限定し、
実行時間の測定で必要なら DB 処理を専用 worker に隔離する。
runtime の最低 version と API の実験的状態は実装開始時に固定する。[Node SQLite](https://nodejs.org/download/release/v22.13.0/docs/api/sqlite.html)

SQLite は DB 内の transaction の原子性を提供し、外部キーは参照整合性を制約できる。
原本ファイルや provider 実行まで同じ原子性が及ぶとはみなさない。
[Atomic Commit](https://www.sqlite.org/atomiccommit.html)、[Foreign Keys](https://www.sqlite.org/foreignkeys.html)

## 6 ペーストから送信まで

1. paste 入口で画像を端末の durable な下書きファイルへ移し、本文と別の添付候補を作る。
2. 選択 backend の画像 capability、形式、枚数、サイズを検証する。
3. upload 後は manifest の CAS 更新と draft 保護参照への切替を同時 commit する。本文へ画像文字列を挿入しない。
4. 送信操作の id を固定し、Runner が所有者と draft 参照と原本の `ready` を確認する。
5. 送信操作の保護参照を永続化してから native backend を起動する。
6. backend 境界で mediaId を読み取り可能な原本の実パスへ解決する。
7. 受付結果が確定したら、操作・会話・item の結び付きを保存し、draft を消してよいと端末へ返す。

送信操作のハッシュには安定した画像 ID と本文を含める。
実パスや一時 URL を使って、再起動後の同じ操作を別リクエストにしない。
同じ operation id に異なる本文・画像が来たら、既存の operation conflict として拒否する。

native に渡す path は、操作別の opaque なディレクトリ内に原本の hardlink を作って固定する。
同じ operation の再照会は同じ path、同文・同画像の別 operation は別 path になる。
要求された履歴ページに現れた path と、この保存済み alias を完全一致で照合する。
本文一致による event_msg と response_item の推測を避け、native に渡した alias の識別子を archive に残す。
実行中・受付不明の操作は別の operation 参照で保護し、完了後の bytes は後述の保持期限に従う。
Codex 0.172 の保存済み response は localImage を、path を持つ `input_text` の開始タグ・`input_image`・`input_text` の終了タグへ変換する。
この隣接した三つの typed block だけを framing として除き、path を保存済み alias へ完全一致で照合する。通常のユーザー本文にある似たタグは除かない。
大きな record は上限付き prefix/suffix から確認できる framing のみ回収し、本文は一致した operation から復元する。
[固定版の生成箇所](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/protocol/src/models.rs#L2087-L2109)

native 実行と media index は分散した状態なので、開始応答が失われる場合がある。
この場合は `unknown` と保護参照を残し、native の会話・run・turn identity を照会して照合する。
「開始を確認できない」ことを「開始していない」と見なして再送しない。
実行終了または不開始が確認できるまで自動削除の候補にしない。受付成功だけでは operation 保護を解除しない。
新規操作の alias 準備や operation claim が native 呼出し前に失敗した場合は、`not_started` を記録する。
同じ operation ID の再実行は拒否し、再送には新しい ID を使う。既存の `unknown` や受付済み操作は、この失敗を理由に `not_started` へ弱めない。

新規会話では nativeSessionId がまだ無いため、操作への参照を先に保存する。
session 解決後に同じ画像をその session へ結び付け、操作の保護を外すのは会話参照の commit 後にする。
provider が user item の安定 ID を返す前でも、受付済みの添付が履歴から消えない投影を保持する。

添付付き draft は media index 内の manifest を単一の正とし、本文・画像 ID 配列・revision を一つの transaction で保存する。
画像だけの draft も有効で、本文が空という理由で消さない。
既存 text-only draft store は残すが、managed manifest がある scope では読み書きの正や参照解除の根拠にしない。
初回移行は draft 操作を直列化し、既存 client-state 全体の revision snapshot を CAS で照合して manifest を作る。legacy draft 自体には revision がない。
manifest の存在で正を一意に決め、二重書込みや別の切替 flag は使わない。managed scope への旧 client の更新は未対応の conflict として拒否し、保存成功を返さない。
旧 client の空文字 clear や 10 件トリムでは managed manifest を消さない。

更新・破棄・期限切れには期待する draftId と revision の CAS を必要とする。
送信後の clear は送信した revision だけを対象にし、その後の入力や別端末の新しい revision を消さない。
draft manifest と画像保護参照の追加・削除は同じ SQLite transaction で行う。
削除後も scope の最新 revision を保持し、古い端末の遅い更新で以前の draft を復活させない。
期限切れ処理も対象 revision と現在の期限を再照合し、更新された draft の保護を外さない。

upload と remote draft の CAS 保存が確認できるまで、再送用の端末原本を保持する。
端末の原本 journal と draft manifest は Documents 基準の画像相対 path を保存し、実 URI は現在のコンテナで解決する。
iOS 更新前の絶対 URI は、既知のアプリコンテナ形式と所有画像 path を検証して移行する。
移行時に本文・画像・送信状態や原本の作成時刻を消去・更新せず、破損した記録では新規添付を止めて保持する。
両方の確認後は端末 manifest から URI を外してから原本を消し、remote の参照とサムネイルを使う。
オフラインの端末原本は最大30日・合計256 MiB・128ファイルの記録で管理し、上限では追加を拒否する。
期限内の原本だけが新しい upload ID で再 upload できる。期限切れの bytes を自動で復活させない。
端末にも原本が無ければ「再添付が必要」と表示し、古い参照のまま送信しない。
送信済みであるか不明な操作はこの draft 再 upload と別に照会し、重複送信を防ぐ。

## 7 生成画像の取り込み

生成画像は表示部品で保存しない。provider adapter が画像生成 item を受け取った時点で media 管理へ渡す。
取得元に応じて bytes を得た後の保存・所有権・参照・配信・整理は、添付画像と共通にする。

| native の出力 | 取り込み方法 | 守る条件 |
| --- | --- | --- |
| `savedPath` | 存在と producer の所属を検証して原本を取り込む | 任意の端末パスを client から指定させない |
| inline `result` または typed image content | 一度だけ decode して保存する | 元文字列を publish やログへ引き継がない |
| `fileId` のみ | native identity を残して unavailable とする | 正式な resolver が確認できるまで保存済みとしない |
| 外部 URL のみ | 取得規約が確認できるまでは未保存として表示する | 不明な URL を Runner に自動取得させない |

検証可能な savedPath を優先し、無ければ inline result を使う。
同じ tool item の最大 8 画像は順次保存する。同時に保持する item は最大 3 件、未処理分も含む inline source 文字列は合計 48 MiB までとし、上限超過は unavailable とする。
native fileId と Bitty の mediaId は別の namespace であり、そのまま同じ ID として扱わない。
fileId だけの結果も保存可能にするには正式な resolver が必要で、この版では未成立の対応範囲となる。
native store のファイルを直接探索したり、会話の JSONL から毎回 Base64 を抜き出したりする方式にはしない。
provider の会話履歴や保持設定は変更しない。`CODEX_HOME/generated_images` の実画像ファイルだけは、
ユーザーが承認した別の30日・2 GiBの整理対象とする。workspace 内に生成されたファイルは削除しない。

生成完了と画像保存完了は区別する。
native の通知 callback は非同期の保存完了を待たないため、単に async listener を追加するだけでは成立しない。
inline bytes だけが取得元の場合は、上限付き intake queue で source key と receipt を記録し、
その bytes を staging へ永続化するまで唯一のコピーを解放せず、取り込み受付済みとも扱わない。
大きい Base64 を含む receipt を会話ログや replay へ残さず、bytes は専用 staging ファイルだけに置く。
queue の件数と実保持バイト数を制限し、上限では upstream の読込を抑制するか明示的に取り込みを失敗させる。
turn 完了や WS 切断で、永続化済み receipt の処理と session 更新の配信先を破棄しない。

取得中は同じ source/item の `importing` 状態を返す。
保存完了の transaction は ready、source/item 参照、descriptorRevision と session mediaRevision を同時に更新する。
その commit 後だけ ready を配信する。重複通知でも source key は変えず、端末で別の行にしない。
provider が通知した直後、最初の durable receipt より前にプロセスが停止する隙間は残る。
upstream replay が保証されない結果をゼロ損失とは呼ばず、復旧時に再取得できなければ unavailable とする。
生成が成功しても保存に失敗した場合は画像を `unavailable` として残し、本文の成功を偽って巻き戻さない。
再取得できる source 情報があれば、明示した再取得を同じ source key で行う。

raw relay を残す経路も、Bitty のログ・replay buffer・WS 出力へ入る前に保存入口へ渡し、小さい画像省略の投影へ変換する。
live 通知だけでなく、RPC の thread read/resume、完了 turn、tool の typed image 結果も対象にする。
汎用の再帰的な文字列削除ではなく、確認済み native schema の画像フィールドを処理する。
対応しない画像形状は大きい payload を通過させず、小さい未対応の状態として扱う。

raw relay の native WS frame と JSON parse 前の上限は 100 MiB に揃える。
これは native から届く一時的な文字列の上限であり、100 MiB の画像を保存できるという意味ではない。
保存する原本は 25 MiB 以下、取り込み中の件数と bytes も制限する。
native が一つの大きい JSON frame を返す契約なので、最初の JSON parse とその一時メモリは残る。
自前の会話 payload・replay・診断ログには native 画像 body を引き継がない。

非同期保存で通知順が崩れないよう、同じ run の item 順序と sequence の割当てを管理する。
画像保存を待たず本文は読めるようにするが、保存完了前に ready event を出さない。
native Codex 自身の保存済み履歴や診断データは Bitty の管理外であり、今回無断で書き換えない。

## 8 履歴とキャッシュを同じ表示へ収束させる

Runner の history 正規化から端末キャッシュまで、画像 block を保持する。
live と history が別経路でも、安定 item identity と source key が同じ行へ更新を適用する。
画像メタデータを本文の Markdown に変換してから再解析する経路は作らない。
通常の Markdown 画像リンクは既存表示を維持し、managed media へ自動で全移行しない。

native の履歴 cursor が変わらないまま画像の取り込みが完了することがある。
そのため media 参照の更新には会話ごとの mediaRevision を付け、native cursor と別に扱う。
無制限の変更イベント履歴は作らず、revision 不一致なら端末が保持しているページの item key を上限付き batch で再照会する。
metadata とその session revision は同じ SQLite read snapshot から返し、古い状態に新しい revision を付けない。
返した各 item に snapshot revision と descriptorRevision を持たせ、端末は古い応答で新しい画像状態を上書きしない。
参照の削除や画像無しの item も snapshot の対象として返し、空配列を「更新無し」と取り違えない。
全ての表示中ページを更新するまでは、それらを検証済みの新しい watermark として扱わない。
後から開く古いページは、その時点の snapshot で参照を取得する。
購読通知は更新のヒントとし、通知が欠けても再接続・再表示時の revision 照合で収束する。
ready 後の started 再送は無視する。原本欠落や明示的な再取得は、Runner が発行した新しい revision としてのみ反映する。

キャッシュ identity は接続先の保存領域と subject と backend と session を含める。
別 Runner、アカウント切替、同名の backend session のキャッシュを混ぜない。
cache の schema version を更新し、旧 cache は再取得するが、永続的な画像参照は破棄しない。
端末再起動後の draft と操作照会も同じ identity で復元する。

history の import は要求されたページ内に限り、遅い bytes 取得は別に進める。
原本の取得や全生成履歴の移行を最初の表示完了の条件にしない。
過去画像の missing と一時的な importing は区別し、source を特定できない画像に偽の mediaId を作らない。

native JSONL の一行が 256 KiB を越える場合、全文の JSON 化や Base64 decode を避け、
境界付近の小さい情報から安定 ID と取得元を扱う。
行の改行境界を探す初回のディスク読込は、巨大な一行の長さに依存して残る。
native transcript 自体の巨大化や初回 scan I/O を解消したとは扱わず、今回その全体移行や書換えは行わない。

## 9 チャットを開く際の処理量

高速表示の変更では、小さい履歴 cache の先行表示と network 検証を並行させる。
現在の待機動作からの変更になるため、store/subject 一致を確認した cache だけを古い可能性がある表示として使い、
正しい session と live 状態が確認できるまで状態依存の送信・中断操作を有効にしない。
この変更は media 保存の導入と分けて検証できるようにし、最新ページと差分だけを更新する。
画像一覧・画像 index 全体・全 session の mediaRevision は読み込まない。
必要な metadata は、現在のページの item identity をまとめた indexed query で取得する。
各画像ごとに metadata API を呼ぶ N 回の通信も避ける。

画像枠は metadata の width/height から先に確保する。
画面内と近傍だけサムネイルを読み、同時 download・decode 数を制限する。
原本は拡大や保存操作の際に別取得する。
サムネイルが未生成でも、原本のフル decode を自動 fallback にせず、枠と状態を表示する。
生成・変換は重複実行をまとめ、失敗時は無限に再試行しない。

既存の音声機能と同じ FFmpeg を画像処理にも使い、sharp は追加しない。
`ffmpeg`/`ffprobe` 6.1 以上、PNG/JPEG/WebP decoder と `libwebp` encoder を実行環境に必要とする。
原本 25MiB・40M pixels・1 辺 16384px、静止画のみとし、両 pass の decoder に `max_pixels` を設定する。
shell を使わず、file protocol と画像用 demuxer/decoder だけを許可する。
検査は最初の 2 packet まで decode して 1 frame であることと CRC を確認し、PNG IEND/JPEG EOI/WebP RIFF 長も確認する。
EXIF orientation を反映し、透過を維持した最大 512px の WebP を作る。極端な縦横比も最低 1px を確保する。
原本を再圧縮せず、clipboard が pixel だけを返す場合の PNG 化と区別する。
各子 process の decode/filter/encode は 1 thread、10 秒、stdout/stderr 各 64KiB、1 allocation 512MiB で制限する。
`max_alloc` は総 RSS の hard cap ではない。store の intake とサムネイル再作成は各経路同時 3 件までで並列負荷を制限する。
error は短い利用者向け message と code にし、stderr や保存 path を返さない。
[FFmpeg decoder options](https://ffmpeg.org/ffmpeg-codecs.html#Codec-Options) と
[ffprobe read intervals](https://ffmpeg.org/ffprobe.html#Main-options) が pixel/frame 制限の根拠。
6.1 系の flag は [上流の固定版 options](https://github.com/FFmpeg/FFmpeg/blob/n6.1.2/libavcodec/options_table.h) でも確認した。

比較試作では、一時領域の 8000×5000 RGBA8 PNG を 512px に縮小した。
手元の ImageMagick 7.1.1 Q16-HDRI は memory 768MiB/map 0/disk 0 では失敗し、1536MiB では最大 RSS 約 1.13GB だった。
既存 FFmpeg 7.1.1 は probe/変換の最大 RSS 約 181/193MB、変換約 0.16 秒だった。
これは単色の合成画像を単独処理した試作で、全形式・bit depth・同時処理の性能保証ではない。
FFmpeg で透過・向き・境界検査を満たせたため、新しい npm 画像依存や engine 選択の仕組みを増やさない。

端末の画像ファイル cache と decode 済みメモリにも別々の容量上限を持たせる。
会話本文の cache へ画像 bytes を混ぜず、画面外のメモリを解放する。
キャッシュキーには store identity と mediaId と variant と revision を含める。
認証失効・所有者切替時には旧画像を新しい所有者へ表示しない。

100 万セッション相当の media index でも、現在ページの画像参照取得は index lookup にする。
GC と復旧は状態 index と cursor から小さい batch で進め、起動時や会話を開く際の全ファイル走査は行わない。
復旧が残っていても、整合性が確認済みの無関係な会話の表示を止めない。
SQL の query plan と実測を確認する。[SQLite Query Planning](https://www.sqlite.org/queryplanner.html)

## 10 認証と読み取り範囲

画像取得は既存 Runner の認証 subject を使い、media index の所有権を検証する。
mediaId を知っているだけでは取得できない。
参照する会話の利用権も確認し、scope は実パスや client 提供の rootDir から推測しない。
token を URL や履歴へ入れず、既存の認証 header で配信する。

新しい画像 API は ID から管理領域内のファイルを解決する。
既存 `/files/media?path=...` に任意パスを渡すだけの方式を、private media の認可として流用しない。
symlink や path traversal を解決先として認めず、取り込み時と配信時のファイル identity を確認する。
原本のサイズ、実際のファイル形式、dimensions を検証し、画像 decode の作業量にも上限を設ける。

LLM に読み取らせる際は、その画像だけが backend の入力として使えることを確認する。
Library 全体を workspace や sandbox の読み取り許可へ追加しない。
native `localImage` の読込と sandbox の関係は実際の接続で試し、必要な許可は対象ファイルに限定する。
Codex 0.172 の `ResolvedUserInput::from_client` は LocalImage を host 側の `read_local_image_bytes` へ渡し、
その処理が対象 path を `File::open` して上限付きで読む。tool の workspace 書込許可を使う経路ではない。
Library 全体の grant を追加せず、操作固有の一ファイルを入力に渡す実装にする。
これは固定した source の読取経路の確認であり、実モデルによる画像認識を確認した結果ではない。
[ResolvedUserInput](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/user-input/src/resolved_user_input.rs#L77)、[Local media read](https://github.com/openai/codex/blob/3d86e43b075adeba2193ec5c22ac92f55afd82e6/codex-rs/user-input/src/local_media.rs#L58)

## 11 容量整理と競合

ユーザーの承認により、送信済み・生成済み画像も自動整理する。管理原本は最初の登録から30日、
論理サイズの合計は10 GiBを既定とし、容量が足りない場合は期限前でも古い候補から整理する。
定期処理では1日を過ぎた画像を対象に、1回の送信分（8枚 × 25 MiB = 200 MiB）の空きを目標とする。
取り込み時は1枚分の空きが不足した場合に限り、64件ずつ最大2回まで候補を調べる。
会話が参照する archive/item の識別子だけでは bytes を無期限に保持しない。

| 対象 | 保持・上限 |
| --- | --- |
| Bitty管理原本 | 30日・合計10 GiB。未参照 upload は1日後から整理対象 |
| native入力alias | 完了済み画像の整理時に全hardlinkを削除。照合用のpathと操作・画像IDは残す |
| Runnerサムネイル | 再生成可能なcacheとして合計256 MiBを古い利用順に整理 |
| 端末サムネイル | 128ファイル・合計32 MiBのcache。読取中のファイルは保護 |
| 端末の再送用原本 | remote保存確認後に削除。未保存分は30日・128ファイル・合計256 MiB |
| native生成ファイル | `CODEX_HOME/generated_images` だけを別枠で30日・2 GiBに整理 |
| Runner診断ログ | 3分類それぞれ1ファイル10 MiB・合計100 MiB・30日 |

読取中、サムネイル生成中、取り込み中、期限内の下書き、実行中・受付不明の操作を保護する。
uploadからdraft CASまでの間を保護し、生成直後の画像にも1日の猶予を設ける。
送信終了が確認できたuploadの一時保護は解除できるが、受付だけでは解除しない。
保護中の画像しか残らず容量を確保できない場合、画像の追加は明示的な507エラーで拒否する。
本文だけの会話を止めたり、使用中の画像を消して保存成功を返したりしない。

原本使用量と取り込み1件あたり最大25 MiBの予約をSQLiteで管理する。起動時の一度だけのschema移行で
既存値を集計し、通常の保存・整理では増減だけを更新する。失敗や再起動でも予約を二重解放しない。
ready確定後も、stagingのhardlinkと一時サムネイルを削除し、その親directoryを同期するまでreceiptを残す。
原本やaliasのunlinkもdirectory同期後に確定する。途中停止時は削除intentを再実行し、
物理ファイルが残ったまま使用量だけを減らす状態を避ける。

画像の期限切れはtransactionで確定し、mediaId・source・操作IDとunavailableの墓標を残す。
原本・サムネイル・native入力aliasの削除は小さいbatchで進め、履歴のpath照合を維持する。
同じsourceのhistory再読込や古い端末の再試行でも、期限切れ画像をdecode・copyして再取り込みしない。
mediaのrevisionに加えて全体のretention revisionを進め、各sessionのsnapshot revisionへ加算する。
共有画像の全sessionへ更新をfan-outせずにページを無効化するため、無関係なページも再確認され得る。

候補のindexと永続cursorを使い、保護判定の前に件数を制限する。原本の全directory走査や、
100万件の保護候補の検索を1回のupload・定期処理で行わない。native入力aliasもbatchで削除する。
100万行のSQLiteだけを使ったsynthetic検証では、50万行の期限切れ墓標と50万行の保護参照に対し、
1回64候補でcursorが進み、`media_retained` のindex rangeが使われた。これは実画像I/Oやアプリ起動時間の測定ではない。

native生成ファイルは、既知のroot内の実画像だけを少数ずつcatalogueへ登録する。
新しい保存済み生成結果は取り込み時に登録し、過去の未登録ファイルはopendirのcursorで段階的に発見する。
未登録で発見した画像には最初の発見から24時間の猶予を設ける。大量の既存ファイルや外部Codexの書込みは
Bittyの受付制御の外にあるため、この別枠2 GiBは段階的に収束する目標で、directory全体の厳密な瞬間上限ではない。
使用中のpath、保護中の管理画像、symlink、通常ファイルでない物は削除しない。
削除intentとinode・サイズ・mtime・取り込み時checksumを保存し、同じfilesystemのprivate quarantineへ
移動した実体を再検証してから削除する。すり替わったファイルや不明なquarantineファイルは消さず警告する。
同一ユーザーによる悪意あるancestor directoryの差替えまでを安全保証とはしない。

端末の原本journalは本文と別に保存する。削除intentを残してからunlinkし、失敗時も容量予約を保持する。
開いているscopeと受付不明操作は整理せず、期限切れの添付だけをmanifestから外し、本文は残す。
旧版の未登録原本は全sessionを列挙しない。再度開いたscopeで元のmtimeを引き継いで管理へ取り込み、
remote保存確認または期限に従って整理する。未再訪の旧ファイルの容量まで、このjournalの上限は保証しない。

ログはclient診断、LLM request、Codex WS proxyの3分類で共通writerを使う。
追記待ちも分類ごとに10 MiB・128batchで制限し、超過した診断行は捨てて件数を警告する。
既知のstdoutログは起動時と毎分、10 MiB超を同じファイルのtruncateで整理してO_APPENDの既存FDを維持する。
stdoutの書込み直後の瞬間的な超過はあり得る。会話データ、voice_context、workspaceはこの処理で消さない。
各maintenance stageは失敗を個別に警告し、次の分類の処理を止めない。

Codex native側の履歴・添付保持は別管理で、Bittyの画像削除だけではnative保存容量の上限を保証しない。
固定版0.172の実装・testsにはinline画像を保存する経路と別の画像storeを使う経路がある。
[固定版の履歴検証](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/core/tests/suite/image_rollout.rs)と
[入力の解決処理](https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/user-input/src/resolved_user_input.rs)を確認し、
provider-ownedの履歴や設定を書き換える下流対応は行わない。alias削除後の実native session再開は別の受入確認とする。
外部native forkの利用状況も完全には把握しない。ユーザーが許容した保持期限はその未知の参照にも適用される。

バックアップと復元は書込みを調整して原本とindexの整合したsnapshotを一組として扱う。
cacheは復元に必須とせず、原本の欠落をcacheの存在だけで正常と判定しない。

## 12 失敗時の期待動作

| 失敗または競合 | 期待する結果 |
| --- | --- |
| upload 途中の切断 | 本文と端末原本を保持する。ready 参照を返さない |
| upload 応答だけが消失 | 同じ upload id で照会し、二重保存を避ける |
| 原本 rename 後に停止 | staging 記録から検証し、未公開の状態で復旧する |
| native 起動直後に通信断 | 操作を unknown として保護し、勝手に再送しない |
| 受付不明の操作が不開始と確定 | input の非表示と mediaRevision の更新を同じ transaction で行う。native cursor 不変でも空 snapshot を届ける |
| 画像の取得完了が turn 完了より遅い | 同じ item の mediaRevision 更新として反映する |
| live と history が同じ生成結果を返す | source key で同じ参照へ収束する |
| native fileId が読めない | unavailable を示し、履歴を重い Base64 で補わない |
| disk full または画像検証失敗 | 保存失敗を返し、画像付き送信を未完のまま保つ |
| GC と送信が同時 | 参照保護の commit 順で片方だけが進み、消えた原本を送らない |
| アカウントまたは Runner 切替 | 別 scope の cache と画像を表示しない |

## 13 実装前に確定する事項

| 確認事項 | 合格条件 |
| --- | --- |
| Codex 0.172 の生成結果取り込み | savedPath と inline result の fixture は検証する。実生成は受入確認が残る。fileId-only は provenance を保持して未取得とする |
| iOS と macOS の通常ペースト | native 入口は追加し、コンパイルと fixture を確認する。入力欄の実機 IME・undo・通常テキストとの併用を確認する |
| backend が画像を読める範囲 | host 側の対象ファイル読取は pinned source で確認し、実モデルへの入力は別に受入確認する |
| source key と会話 ID | 新規会話、ページ境界、再接続で同じ item に結び付く。外部 fork の継承表示は未対応とし、Bitty に fork 操作を導入する際の検証対象とする |
| native 完了と画像取得の順序 | 保存が遅れても最終画像を見失わず、順序と revision が復旧できる |
| 画像 decoder と SQLite runtime | 縮小 engine の候補を一つに絞り、必要な依存追加と Node 最低 version を確定する |

未解決の項目を仮定で埋めて UI から先に実装しない。
native fileId が読めないなら利用できる正式形式を絞り、対応できない生成結果を明示する。
Claude を画像対応に広げる場合は別途 adapter と capability を実装・検証する。

## 14 実装順と検証

1. savedPath/inline の取り込みと iOS paste の成立確認を行い、未対応の fileId-only を含めて範囲を確定する。
2. media 保存・参照・所有権と障害復旧を実装し、原本を守る条件をテストする。
3. provider の入力と生成結果を同じ保存契約へ接続し、ログ・replay 前で参照へ変換する。
4. history、cursor、draft、cache の契約を更新してから、入力欄と画像表示を接続する。
5. viewport 読込、サムネイル、容量整理を検証し、実機の起動時間を比較する。

必要な自動検証は、保存の各停止点への障害注入、重複 upload と重複イベント、
受付不明な native 操作、GC 競合、画像だけの行、遅い import、scope 切替を中心にする。
既存の本文・IME・下書き・履歴ページング・再接続の回帰も確認する。
送信や表示が成功することだけでなく、履歴・WS・replay・診断ログの実 payload に
Base64、data URI、原本 bytes が残らないことを synthetic marker で検証する。

性能の fixture は、同じ最新ページを持つ小規模データと 100 万 session 相当の参照 index を用意する。
大量の実ユーザー履歴を読まず、metadata を synthetic に作る。
冷起動・cache あり・再接続を分け、最初の本文表示、最初のサムネイル表示、
転送 bytes、RSS、メインスレッドの停止時間、読んだファイル数、SQL query plan を測る。
原本を 1 MiB から 25 MiB に変えても、同じページの履歴応答サイズが増えないことを必須にする。
GC・import 中も本文表示の測定を行い、起動の経路に全件 scan が入っていないことを確認する。

数値目標は現在の実機 baseline を測定してから固定する。
実装前の設計だけで「高速化済み」「100 万 session に対応済み」とはしない。

### 検証済みの範囲と残る限界

store と HTTP、provider・relay・履歴の fixture で、重複、owner 分離、CAS、操作別 path、
receipt の停止点、revision、原本保護と bounded GC を検証する。
画像処理を fake processor に置き換えたテストは保存契約の検証であり、本物の画像 decoder の検証ではない。
実 FFmpeg の別 suite で PNG/WebP 透過、非対称 4 色 JPEG の EXIF 全 8 方向、512px 縮小、極細画像、
CRC 破損・切断・animation・byte/pixel/dimension 上限、40MP alpha、HTTP/provider/store 結合を検証する。
これは手元の FFmpeg 7.1.1 の確認で、Ubuntu 6 系は CI 実行結果を別途確認する。実機の体感速度や実モデル認識は未検証。
native のコンパイルや handler fixture は、端末での実ペーストや実モデルの入出力を代替しない。

SQLite の索引実験は、メモリ DB のモデルと一時ディスク上の実 store の両方で metadata を synthetic に作成した。
実 store の 100 万 media・source・保護参照に対して、ページ lookup が source index と media 主キーを使い、
GC の候補取得が created/id の range index を使うことを確認した。
原本ファイルは用意していないため、画像 I/O、decode、network、UI、native 履歴の速度や総容量の保証には使わない。

## 15 採用する一般的な構成と避ける追加

Matrix は画像本体を content repository へ upload し、会話から media URI で参照する。
Mattermost は永続ローカル領域と S3 等の保存方式を持つ。
Bitty ではこの分離を採用し、現在の単一 Runner に必要なローカル保存から始める。
[Matrix Content Repository](https://spec.matrix.org/latest/client-server-api/#content-repository)、[Mattermost File Storage](https://docs.mattermost.com/deployment-guide/server/prepare-file-storage)

入力画像と生成画像の保存責任を統一する一方、provider の表現変換は既存 adapter に残す。
新しい汎用 storage framework、クラウド切替設定、独自の画像 Markdown、UI ごとの保存処理は追加しない。
既存の resume だけを軽量化する画像処理は、共通の参照変換が全経路を覆った段階で置き換える。
これにより、画像の保持や整理のルールを画面・履歴・再送の各所へ複製しない。
