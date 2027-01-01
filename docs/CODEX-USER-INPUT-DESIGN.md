# Codex 質問・選択肢への回答対応 計画書

## 文書情報

- 初回調査: 2026-10-01
- 更新: 2027-01-01
- 状態: 通常Codexチャットの非同期・待機型質問を更新。最新版は自動検証済み、実機確認待ち。旧voice経路の実機確認は履歴として下記に記録
- 確認したローカルCodex: 今回 `codex-cli 0.177.3`、初期実装 `0.159.2`
- 対象: 通常Agent経路と、開いているオーケストレータの質問表示・回答・60秒の期限処理

## 2027-01-01 通常チャットの固定パネルとSkiaボード

通常チャットでは新規・再開とも、Runnerが `turn/start.additionalContext` の `bitty.questions` に[質問方針](../private_runner/src/codex-turn-execution.mjs)を渡す。依頼の範囲内で調査・判断し、不明な必須情報、ユーザーにしか決められない重要事項、必須の承認だけをその時点でまとめて尋ねる。同じ確認は繰り返さず、推奨案があれば短い理由を添える。文字数は生成時の目安で、表示や回答時に内容は切り捨てない。ゴール操作、スケジュール、音声の経路には追加しない。

回答できる質問は入力欄の上にだけ表示し、見出しをタップすると折りたためる。複数の質問は同じパネルに並べ、収まらなければ縦にスクロールする。「自由に入力」で選択肢の下に入力欄を開ける。選択肢がない問は最初から入力欄を表示する。初期選択も自動送信もせず、各問の回答を「回答を送信」で一括送信する。待機型の「すべて見送る」は空の回答を送る。

待機型は「回答待ち・作業停止中」、非同期は「作業中・回答は任意」と表示する。回答は通常の下書きと分けて保持する。非同期の質問に答える前にターンが終わった場合も、選択や自由入力を保持し、「回答を送信」で回答だけを新しいメッセージとして送る。入力欄の下書きや添付はそのまま残す。送信が受理されるまでは回答を履歴に追加せず、失敗時は同じ選択で再試行できる。音声用モーダルの期限と操作は変えない。

非同期の質問は作業中も終了後も、パネル右上の「×」で閉じられる。折りたたみ中も使え、未入力でも毎回確認する。「キャンセル」なら選択と自由入力を保ち、「閉じる」ならパネル内の全質問を回答せずに閉じる。作業は止めず、質問は履歴に残り、通常の下書きと添付はそのまま使える。アプリの起動中はチャットごとに最後に閉じた質問のIDを保持し、同じ質問を再表示しない。再起動後や別の端末では再表示される場合がある。

Skiaボードでは `pendingUserInputSessions` の `blocking` が真のカードに強調枠を表示し、画面外なら二重の矢印で案内する。既読にしても回答待ちの強調は残る。強調未読と同じ方向にある場合は回答待ちを優先する。旧Runnerで `blocking` がない場合は従来どおり「回答待ち」とだけ表示する。

## 2026-12-30 通常チャットでの実行中の追加指示と非同期質問

実行中は入力欄の右端に停止ボタンを表示する。送信できるテキストがあるときは同じ位置の ↑ で、同じターンへ何度でも追加指示や非同期質問への回答を送れる。↑ を長押しすると停止メニューが開く。未入力時や画像添付時、送信処理中は停止ボタンに戻る。固定パネルの回答は入力欄の下書きと分けて送る。ターン終了後は入力欄の送信ボタンまたは固定パネルの「回答を送信」で次のターンを開始する。

Runner は通常チャットのターン開始時とテキスト受理後に、入力欄の `user_input` 購読に限定して `kind: "turn_input"` の送信要求を公開する。これは質問の通知や回答待ちの対象に含めない。非同期質問が届くと最新の質問に対する `kind: "user_input"` の回答要求に切り替える。どちらも `blocking: false` で、再接続時も `activeActions` から取得できる。受理、次の質問、ターン終了のいずれかで前の要求IDを失効させる。

選択肢は最後のユーザー発言より後にある最新の質問で使える。実行中はRunnerが回答を受け付けている質問に限る。パネルからの送信中は選択肢を無効にし、失敗時は再試行できる。パネルを離れた質問と選択肢は履歴に読み取り専用で表示する。

追加指示も非同期質問への回答も `action.respond` の `result.text` を元の `threadId` と `expectedTurnId` を指定した `turn/steer` で渡す。`turn/steer.clientUserMessageId` に `bitty-reply:` と要求IDを指定する。CodexがこのIDを付けた `userMessage` を確定したら、Runnerは `userReply` として本文を配信する。履歴では同じ回答の `response_item` と `item_completed` をまとめ、ライブと同じ `UserMessage.id` を使う。再接続時は同じIDの発言だけを重複排除する。

同期・非同期ともに `USER_INPUT_REQUEST` で先頭の質問を通知する。Skia ボードは `sessions_active_changed` 通知時と再接続時に `sessions.active-count` を取得し、`pendingUserInputSessions` のカードを回答待ちとして表示する。この一覧は接続ユーザーが回答できるセッションの識別子だけを含み、空なら省略する。登録ディレクトリの実行件数と承認待ちの判定は変えない。

## 2026-12-06: 読み込み順に依存せず同期質問を有効化

同じDefaultモードの実チャットで、同期質問が一度表示された後に`request_user_input is unavailable in Default mode`で拒否された。Codex 0.172.0では、読み込み済みthreadへ`thread/resume`の`config`を渡してもfeature flagは更新されない。app-server再起動後、履歴表示・復元などの設定なしresumeが先にthreadを読み込むと、後続の通常Backendのresumeでtrueを渡しても質問は無効のままだった。

共有app-serverの起動元`private_runner/run-local.sh`で`-c features.default_mode_request_user_input=true`を渡し、最初の読み込みから質問を有効にする。表示・履歴・compactの各呼び出しへ個別の設定を追加しない。`~/.codex/config.toml`やPlanモードは変更しない。非対話の新規ephemeral threadは既存の明示falseで無効を維持する。既にfalseで読み込み済みのthreadには後から適用されないため、反映時はRunnerだけでなく共有app-serverも含む`--mode full`で再起動する。

隔離app-serverの回帰テストは、永続化したthreadをapp-server再起動後に設定なしobserverが先にresumeし、その接続を維持したまま別接続のBackendが同期質問する順序を検証する。従来起動では拒否され、実際の起動スクリプトから読み取ったfeature設定では元RPCへ回答して再開できる。起動設定がtrueでも、非対話threadの明示falseは有効であることを同時に確認する。

共有native clientが購読だけを維持し、要求handlerを持たない場合は、broadcastされたthread付き要求へ未対応エラーを返さない。ほかの接続の質問を空回答で先に解決しないためで、handler解除後のidleなsession接続にも適用する。実handlerがある接続の未対応・失敗応答と認証refreshの専用handlerは維持する。隔離テストではobserverへの質問到着後も回答を遅らせ、モデルが元RPCへの回答まで待つことを確認する。

## 2026-12-06: 待機型質問もチャット内で回答

通常Codexチャットの`item/tool/requestUserInput`はモーダルを使わず、チャット内に質問・選択肢・自由入力・回答ボタンを表示する。秘密入力はマスクし、複数質問は元の質問IDごとの`answers`で元RPCへ返す。送信エラーでは質問と編集内容を残し、再試行できる。非同期質問の通常テキスト返信とは異なる契約である。

Runnerの既存`actionById`/`activeActions`を正本とし、独自60秒期限を廃止した。通常turnの完了watchdogは質問待ち中だけ停止し、回答後に通常期限へ戻す。クライアントの重複した既定turn watchdogは削除し、明示timeout指定だけ残す。通信再購読の失敗は生成停止と扱わず、既存のsuspended/observer経路へ引き継いで回答後の続きも受信する。Codex自身の要求解除、ターン終了・中断で質問を解除し、解決済み要求への回答は拒否する。

表示中チャットは既存`events.resume`を`user_input`専用scopeで購読する。この購読は承認やtool実行の所有権を取得せず、質問のsnapshot・解除・terminalだけを受ける。同run/同subjectの有効subscriberなら未回答質問へ回答でき、先着回答で解決する。別チャット表示中やアプリ切断中もサーバーへ保持され、チャット復帰・再接続・アプリ再起動後にsnapshotから取り直す。新しい永続ストアや通信路は追加しない。Runner/app-server自体の再起動で失われたRPCの復元は対象外である。

質問着信は既存Push基盤から`USER_INPUT_REQUEST`として通知し、通常タップで対象チャットを開く。実行完了（`TURN_COMPLETED`）と同様、アプリが前面にあるときはバナー・通知一覧・音を抑止し、バッジだけ反映する。承認のallow/denyアクションへ混ぜず、通知の重複抑止と解決後の送信抑止は既存run/request単位の管理を共用する。通知によって通常チャットの未読件数を増減させない。

旧voice/orchestratorの別bridge・60秒期限・モーダルのライフサイクルは今回の対象外として維持する。フォーム本体だけを通常チャットと共有する。

## 2026-12-06: 非同期質問への対応

Codex 0.172.0の`request_user_input_async`は、旧式の質問RPCではなく、`agentMessage.questions`（`title`と任意の`options`）として届く。Runnerが本文だけへ変換していたため選択肢が失われていた。ライブのassistant itemと、rolloutの`event_msg.item_completed`内の`AgentMessage`から同じ質問情報を読み、既存メッセージ・履歴API・端末キャッシュ・チャット復元へ保持する。本文から選択肢を推測しない。

チャット内に質問と選択肢を表示し、タップした内容を`質問タイトル: 選択した回答`として現在の入力欄へ追記する。既存の下書きや添付は維持し、自動送信しない。別チャットから戻った後やアプリの再読込後も履歴から選択できる。古い端末キャッシュはバージョン更新で一度読み直し、失われていた質問情報を回復する。

以下の初期設計にある60秒期限は通常Codexチャットでは廃止済みである。旧voice経路のみ従来の期限を維持する。親チャットから継承した質問は既存の本文表示を維持し、子チャットへ回答する選択ボタンは付けない。

新規・再開の隔離app-serverと模擬Responses APIを使う検証は次で実行できる。稼働中のRunnerやユーザーのCodex認証情報は使用しない。

```sh
RUN_CODEX_QUESTIONS_INTEGRATION=1 node --test private_runner/tests/codex-questions-app-server-integration.test.mjs
```

## 初期設計（2026-10時点・以下は履歴）

質問は必ず回答・復元する重要な要求として扱わない。現在開いているチャットで回答できれば回答し、見送った質問を追いかける機能は作らない。プッシュ通知も初期範囲から外す。

質問の期限管理とCodexへの応答・辞退処理はPrivate Runnerに集約する。クライアントは表示中のチャットとの照合、質問と残り時間の表示、回答・辞退の意思の送信を担当する。

通常Agent経路では、既存の要求保持・action通信・解除処理を利用できる。新しい通信路、永続ストア、汎用タイマーサービスは作らない。

無回答は`{ "answers": {} }`で返す。使用中と同じCodex 0.159.2の公式実装・テストで、空回答による質問待ち解除を確認した。ターン全体の中断は不要。モデルがその後に作業を続けるか終了するかの判断までは固定しない。

### 通常モードで質問を有効にする前提

2026-10-02の実機テスト後、Runnerログに`request_user_input is unavailable in Default mode`を確認した。モデルはツールを呼び出そうとしていたが、Codex内で拒否され、Runnerへの質問要求は発生していなかった。最初の実装では、この有効化の前提を確認できていなかった。

ローカルの`codex features list`で、`default_mode_request_user_input`が存在し、初期値がfalseであることを確認した。質問を処理するCodex Backendから開始する通常チャットの`thread/start`と`thread/resume`の`config`に`"features.default_mode_request_user_input": true`を渡す。Planモードへ変更せず、グローバル設定・アプリの設定項目も増やさない。共通の開始関数は質問を既定で無効化し、質問に非対応のRunner起動経路とカレンダーscheduleでは明示的にfalseにする。

このflagはCodex 0.159.2ではunder developmentのため、Codex更新時は動作を再確認する。ツールの有効化はモデルが毎回質問する保証ではない。

## 想定する挙動

1. Runnerが`item/tool/requestUserInput`を受信する。
2. 受信時刻を`startedAtMs`として記録し、質問とともにクライアントへ送る。Unix時刻の単位はミリ秒。これはRunnerでの要求受信時刻であり、LLM内部の生成開始時刻ではない。
3. Runnerは受信から60秒で期限切れにする。クライアントの接続・表示・回答待ち開始を待たない。
4. クライアントは現在開いているCodexチャットのポップアップに対応する質問だけ表示する。残り時間は`startedAtMs + 60_000`から算出し、受信時や再接続時に60秒へ戻さない。
5. 期限内に回答すれば、Runnerが元の要求へのtool responseとしてCodexへ返す。
6. 「見送る」・期限切れ時はRunnerが空回答を返し、既存の`action.resolved`でUIを解除する。

端末のカウントダウンは表示用とし、時刻ずれやアプリの休止があってもRunnerの期限を正とする。クライアントからタイムアウト通知を送る仕組みは作らない。期限後に届いた回答は受け付けない。

### 別チャットを開いている場合

質問を表示せず、Runnerの60秒期限に任せる。あとから表示するための専用キューや通知は作らない。

チャットを閉じた場合やバックグラウンドへ移った場合も、フォームだけ閉じてRunnerの期限に任せる。表示対象は通常チャットのポップアップと、開いているオーケストレータ。ボードのプレビューでは質問を表示しない。同時に複数の質問要求が届いても、表示中の要求だけを扱い、後続要求のキューは作らない。

どのチャットを開いているかはクライアントにしか分からないため、この表示判定はクライアントに残す。Runnerへ画面選択の状態を常時同期する仕組みは追加しない。

別チャットの質問を即座に辞退する必要が出た場合は、既存action通信で辞退の意思だけ送る。Codex向けの応答変換はRunnerで行う。即時辞退は初期必須にしない。

## コード調査に基づく変更箇所

### RunnerのCodex Backend

[codex-turn-execution.mjs](../private_runner/src/codex-turn-execution.mjs)には、Codexのserver requestを直接受け取るhandlerと、未回答要求を保持する`actionById`がある。

既存のdynamic tool・承認処理に`user_input`分岐を追加した。質問には承認用の`{ decision: "decline" }`を返さず、既存の要求保持に開始時刻・元のCodex request・タイマーを持たせる。

回答・辞退・期限切れ・Codexによる要求解除・ターン終了の各経路で、質問を一度だけ終了させてタイマーを解除する。解除通知と回答が競合しても、`action.resolved`を二重発行しない。新たな質問ストアへ状態を複製しない。

質問の表示前に、既存の`codexTurnEventMatches`で対象thread・turnを照合する。他のthread・turnの質問は空回答で解決し、クライアントへ表示要求を送らない。`turn/start`の応答より先に来た質問も、turn IDが確定してから同じ照合を通す。

[codex-app-server-client.mjs](../private_runner/src/codex-app-server-client.mjs)は、登録handlerの結果を元のrequest IDへのJSON-RPC応答として送る。Runnerが直接応答できるため、期限処理にクライアント経由の往復は必要ない。

### 既存action通信と解除

[agent-service.mjs](../private_runner/src/agent/agent-service.mjs)の`action.requested` / `action.respond` / `action.resolved`とactiveActionsを利用する。通常回答には既存の`decision: "result"`とJSONの`result`を利用できる。

`action.resolved`で未回答一覧から消えるため、質問専用の解除endpointは不要。「見送る」も`decision: "result"`と空回答を既存action通信に載せる。質問にはdynamic tool用の実行claimを要求しない。

共有処理には「dynamic tool以外は承認」と扱う条件がある。質問を承認・自動承認・承認通知へ混ぜないよう、必要な条件だけ修正する。承認の期限や挙動は変更しない。

### クライアント

[agent/client.ts](../expo/src/features/agent/client.ts)で質問actionを承認と区別する。小さな共通フォームで質問文・選択肢・必要な自由入力を表示する。複数質問、選択肢なし、`isOther`、`isSecret`も同じフォームで扱い、秘密の回答をログへ載せない。

回答待ちの表示は質問actionを基準とし、`waitingOnUserInput`専用の状態管理を追加しない。回答待ちでイベント処理自体を止めず、非ブロッキング質問でもCodexの進行を妨げない。

質問全体の期限は要求受信から60秒で固定し、質問ごとの画面移動で延長しない。

### オーケストレータ

通常チャットと通信経路が異なるため、通常Agent Backendへの統合は行わず、既存のオーケストレータ接続で受け渡す。

- [voice-context-service.mjs](../private_runner/src/voice-context-service.mjs)の会話用ephemeral threadにもDefaultモードの質問flagを設定する。質問受信時刻を記録し、現在のturnの要求だけを受け付ける。要約処理は対象外。
- 既存の承認bridgeを[voice-request-bridge.mjs](../private_runner/src/voice-request-bridge.mjs)へ改名し、同じ待ち要求の管理に質問を追加する。質問だけ60秒で空回答へ解決する。回答ID・operation ID・期限を検証し、回答・見送り・Codex側解除・ターン終了・接続切れで一度だけ片付ける。
- 同じRunner WebSocket上で`voice.userInput.request`・`voice.userInput.respond`・`voice.userInput.resolved`を使用する。新しい接続・永続ストアは作らない。
- [useVoiceUserInput.ts](../expo/src/features/app/hooks/useVoiceUserInput.ts)が通信を受け、既存の`useUserInputRequestController`と`UserInputModal`を共用する。ephemeral thread IDとは別に、表示中のorchestrator IDで照合する。
- オーケストレータ切り替え・画面を閉じる・管理画面を開く・バックグラウンドでは質問フォームを閉じ、あとから追いかけない。接続が切れた場合はRunnerが即座に空回答にする。再接続後の質問再送・表示保証は追加しない。
- scheduleから起動したオーケストレータには質問表示用hookを渡さず、質問は即座に空回答とする。既存のschedule承認は維持する。

大きな`server-runtime.mjs`には既存接続への配線だけを足し、期限・回答検証・要求終了は小さな既存bridgeに集約する。無関係なファイル分割や汎用通信層は追加しない。

通常チャットとオーケストレータの回答検証は、[codex-user-input.mjs](../private_runner/src/codex-user-input.mjs)の同じ関数を使う。質問ID・文字列配列・空回答の契約を一か所に置き、通信経路ごとの検証の食い違いを避ける。待ち要求はそれぞれ既存の管理を使い、新しい共通ストアや通信frameworkは追加しない。

## 再接続・旧互換経路の扱い

既存activeActionsが再接続で届いた場合も、元の期限と現在表示中のチャットに従う。期限切れ・回答済み・解除済みの質問を復活させない。未回答質問の再表示を保証する専用機構は作らない。

Runner／app-serverの再起動後に質問を復元する永続化は行わない。既存の復旧方針に従う。

raw互換経路の回答UI・質問の追跡・再送制御は初期範囲から外す。[server-runtime.mjs](../private_runner/src/server-runtime.mjs)のRunner側relayで質問を識別して即座に空回答を返す。クライアントへ未対応質問を転送・保存しないため、クライアントの切断中も質問待ちを残さない。

## Codexの仕様と無回答の根拠

`waitingOnUserInput`は入力待ちを示すthreadのflag、`item/tool/requestUserInput`は質問を渡すserver request。質問内容の正本はrequest payloadとする。

確認した生成スキーマでは、質問要求に`threadId`、`turnId`、`itemId`、`questions`、`isBlocking`がある。回答は質問IDごとの文字列配列で、承認用の`allow` / `deny` / `decline`を質問に適用できない。

```json
{
  "answers": {
    "question_id": { "answers": ["選んだ回答"] }
  }
}
```

`autoResolutionMs`は同バージョンの生成スキーマで非推奨。公式資料はクライアント側で期限後に自動解決できることを説明しているが、Codex自体が必ず質問を流すことは保証していない。今回の60秒はBittyの方針としてRunnerで管理する。

公式資料: [Codex App Server — tool/requestUserInput](https://learn.chatgpt.com/docs/app-server#toolrequestuserinput)。回答やターン終了・中断による解除時に`serverRequest/resolved`が通知される。

2026-10-02のサブエージェント調査で、同じ公式タグ`rust-v0.159.2`の一次資料を確認した。

- TUIはタイムアウト時に空の回答マップを送り、`auto_resolution_expiry_emits_empty_answer`で確認している。[公式テスト](https://github.com/openai/codex/blob/rust-v0.159.2/codex-rs/tui/src/bottom_pane/request_user_input/mod.rs#L1934-L1966)
- app-server/coreは空回答を通常のツール成功結果としてモデルへ返す。[公式handler](https://github.com/openai/codex/blob/rust-v0.159.2/codex-rs/core/src/tools/handlers/request_user_input.rs#L87-L151)
- Planモードのブロッキング質問にも空回答を返して正常終了するテストがある。[公式テスト](https://github.com/openai/codex/blob/rust-v0.159.2/codex-rs/core/src/tools/handlers/request_user_input_tests.rs#L222-L295)

Codex app-server自体にBittyの60秒期限を任せず、Runnerが計時して空回答を返す。未回答時に先頭の選択肢を勝手に選ぶ動作は作らない。

## 実装順序と検証

Codex Backendの質問保持・60秒期限・一度だけの終了、チャットポップアップのフォームとカウントダウン、raw経路の即時空回答を実装した。

フォームとその表示制御は独立した小さなcomponent/hookに置き、既存の大きなAppRootには接続と表示だけを追加した。通信・期限の汎用層、設定項目、永続化、プッシュ通知は追加していない。

実機確認は、Runnerの再起動と更新したクライアントの再読み込み後に行う。

1. チャットポップアップ内で選択肢のある質問を発生させ、回答と「見送る」を確認する。
2. 質問を60秒放置し、フォームが閉じて質問待ちが解除されることを確認する。
3. 別チャットを開いている場合・ポップアップを閉じた場合・アプリをバックグラウンドにした場合に、表示を追いかけず期限で解除されることを確認する。
4. 質問から60秒以内の再接続で、元の期限を維持することを確認する。

## 検証状況

2026-10-01の調査では、公式資料・Codex 0.159.2の生成スキーマ・関連コードを確認し、以下の既存テスト44件が成功した。

```sh
node --test private_runner/tests/codex-relay-approval-replay.test.mjs private_runner/tests/codex-app-server-client.test.mjs private_runner/tests/codex-turn-execution.test.mjs
```

2026-10-02の実装後、自動テストで回答・空回答・ブロッキング／非ブロッキングの60秒期限・クライアント不在・期限後の回答拒否・Codex側の解除・ターン終了のタイマー解除・再接続時の元期限・別チャットの無視・複数質問と秘密入力・rawの文字列／数値request IDを確認した。既存の承認・dynamic tool・relay・reply/observerの関連テストも成功した。

- Runner関連6ファイルのテスト: 121件成功
- クライアント関連7ファイル: 113件成功
- `npm run typecheck`、`npm run typecheck:macos`: 成功
- `git diff --check`: 成功

通常モードの有効化後、Runner関連121件を再実行して成功した。実際のCodex 0.159.2 app-serverと本実装のCodex Backendを接続し、質問要求の発行、新規チャットでの回答、再開チャットでの空回答による見送り、実時間60秒後の空回答とターン完了も確認した。60秒放置の計測結果は約60.1秒。モデル部分はローカルHTTPの模擬Responses APIで質問ツール呼び出しを返し、OpenAI APIやユーザーの認証情報は使用していない。

疎通実験用スクリプト: `/private/tmp/bitty-question-native-check.mjs`。一時的なCodex homeとapp-serverを起動して終了後に片付けるため、稼働中のRunnerやグローバル設定は変更しない。

通常チャットとオーケストレータの動作はユーザーの実機テストで確認済み（2026-10-02:「動作検証しました。問題なさそうです」）。こちらでは稼働中のRunner再起動・アプリビルドは行っていない。

オーケストレータ対応後の確認:

- Runner関連6ファイル: 199件成功。追加した中断時の質問解除テスト1件も成功（その関連4件を再確認）。
- クライアント関連9ファイル: 160件成功。共通フォームをオーケストレータ画面で表示し、選択して回答するテストを含む。
- `npm run typecheck`、`npm run typecheck:macos`、`git diff --check`: 成功。
- 実際のCodex 0.159.2 app-serverと`voice-context-service`・`voice-request-bridge`を接続し、回答・見送り・実時間60秒後の空回答とターン完了を確認。期限切れの計測は約60.13秒。モデルはローカルの模擬Responses APIで、OpenAI APIへの送信なし。

オーケストレータ疎通実験用スクリプト: `/private/tmp/bitty-orchestrator-native-check.mjs`。通常チャットの実験と同様、一時的なCodex homeを使い、稼働中のRunnerには接続しない。

## PR前の根本原因・簡潔さのレビュー

根本原因はRunnerが質問のserver requestを入力要求として処理せず、承認用の応答では質問を正しく解決できなかったこと。またDefaultモードでは質問ツール自体が初期設定で無効だったこと。質問受信・回答・期限・解除をRunnerの既存の要求管理に追加し、thread設定でツールを有効にすることで対応した。UI側でターンを止めたり、再試行したりして補う設計にはしていない。

レビューで通常チャットにもthread・turnの照合を追加し、回答検証の重複を削除した。共有フォーム・共有表示制御・共通の回答契約を使い、既存の二つの通信経路を無理に統合する新しい層は作らない。通知・永続化・質問キュー・設定項目・専用タイマーサービスも追加していない。

最終検証（2026-10-02）: Runner関連9ファイル268件、クライアント関連9ファイル160件成功。対象外のthread・turnの質問を表示せず解決する追加テストを含む。`npm run typecheck`・`npm run typecheck:macos`・`git diff --check`も成功。

### サブエージェントによる独立レビュー

PR #163のコードをサブエージェントが独立レビューし、4ファイルのRunnerテスト187件も再実行して成功。上流の質問要求処理・期限管理と、実際の二経路でフォーム・表示制御・回答検証を共有する構造は妥当と評価された。

P2の指摘1件: 共通の`startCodexTurn`で質問を無条件に有効化しており、質問の回答を処理しない旧queued turnにも適用されていた。既存handlerはdynamic tool用の応答形を返すため、質問を正しい空回答として処理できない。

有効化を質問対応のBackendからのみ明示するよう修正。共通開始関数の内部引数`enableUserInput`は既定falseとし、同じ`threadConfig`を新規・再開で使う。カレンダーscheduleでも明示falseを残し、後続スプレッドによるconfig上書きを削除した。非対応経路の下流handlerやUIへ質問処理を追加せず、ツールを公開する上流境界で適用範囲を揃えた。

サブエージェントが修正差分も再確認し、P2解消・追加指摘なしと判定。修正に直接関係するCodex開始処理・カレンダーschedule・位置scheduleの3ファイル84件は成功。関連6ファイルの実行は230件成功・既存のvoice履歴境界テスト1件が非同期イベント保存前の読み取りで失敗し、その1件を単独で再実行して成功した。`git diff --check`と`node --check`も成功。クライアント変更はない。
