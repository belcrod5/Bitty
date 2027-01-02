# Private Runner (auth.json / openai-codex)

ローカルまたは自前環境でのみ動かす想定の API サーバーです。現在は `runner` 単体起動で、LLMは `runner -> /runner-ws -> codex app-server` の中継を使います。

Node.js 22.13.0 以上を使用してください。チャット画像の参照管理に Node 同梱の SQLite を使用します。

## チャット画像の保存

画像機能は実装・検証中です。実画像の decode・縮小は FFmpeg で検証し、実機・実モデルでの受入確認は残っています。
Runner の PATH に `ffmpeg` と `ffprobe` が必要です。FFmpeg 6.1 以上で PNG/JPEG/WebP decoder と `libwebp` encoder を含む構成を使用してください。
macOS の既存 FFmpeg 7.1.1 で実画像テストを実行しています。Ubuntu の CI は `apt-get install ffmpeg` 後に同じテストを実行します。
音声機能でも使う既存の FFmpeg を再利用し、sharp・ImageMagick の追加や engine 自動切替は行いません。

貼り付け画像と生成画像の原本は、macOS では `~/Library/Application Support/Bitty/Runner/media/` に保存します。
worktree・一時領域・会話本文へ原本を置かず、履歴と端末キャッシュには小さい画像参照を保持します。
Linux はユーザーの data 領域、Windows は LocalAppData 配下の同じ `Bitty/Runner/media` を使用します。
隔離した Runner やテストだけは `BITTY_MEDIA_DIRECTORY` で別の永続ディレクトリを指定できます。
テストでは既存の環境値を使わず、テスト専用の一時ディレクトリを明示してください。

画像 API は既存の認証 subject で所有権を確認します。画像本体は `GET /media/<mediaId>?variant=thumbnail|original` で別取得し、
upload は `PUT /media/uploads/<uploadId>` のバイナリ body を使います。原本は最大 25 MiB、1 メッセージ最大 8 枚、
PNG・JPEG・WebP の静止画に限定します。最大 40M pixels・1 辺 16384px で、サムネイルは EXIF の向きと透過を反映して最大 512px に別保存します。
画像検査・変換は shell を使わず、ローカル画像の protocol/format/codec のみ許可し、decoder の pixel 上限を両処理へ設定します。
各処理 10 秒・1 thread・stdout/stderr 各 64KiB・1 allocation 512MiB を上限にします（総 RSS の hard cap ではありません）。
壊れた CRC・未完了ファイル・複数 frame は拒否します。原本の byte は再圧縮しません。
native Codex の保存パスまたは inline 画像から取り込み、正式な取得 API のない fileId-only の結果は未取得として表示します。

下書きは本文と画像参照を同じ revision で保存します。古い端末の更新や送信後の遅い clear で、新しい下書きを消しません。
再接続で native 受付が不明な送信は、原本を保護して重複送信を止めます。
送信済み原本・生成画像の保存期間は登録から30日、Bitty管理原本の上限は合計10GiBです。
定期処理では1回の送信に必要な最大200MiBの空きを目標に、登録から1日を過ぎた古い画像から自動整理します。
読取中・取り込み中・期限内の下書き・実行中／受付不明の送信は保護し、容量を確保できない場合は画像の追加を507で拒否します。
削除後も画像とsourceの識別子・unavailable状態を残し、履歴を開いて古い画像を復活させません。native入力のhardlinkも一緒に消します。
`CODEX_HOME/generated_images` の原本は別枠で30日・2GiBへ段階的に整理します。未登録の過去画像は少数ずつ発見するため、即時のdirectory全体上限ではありません。
workspace・native会話履歴は削除しません。Codex側の履歴や画像storeは別管理のため、Bittyの画像整理だけでホスト全体の保存量が制限されるわけではありません。
端末の再送用原本はremote保存確認後に消し、未保存分だけを30日・128ファイル・合計256MiBで管理します。
外部 fork での画像の継承表示と同一画像 ID の再利用は未対応です。現在の Bitty に fork 操作はありません。
バックアップは `index.sqlite` と原本を整合した状態で一緒に保存してください。表示 cache は再作成できます。

画像の設計・対応範囲と残る実機検証は [チャット画像の設計](../docs/chat-media-design.md) を参照してください。

## 認証モデル（setup と deploy の分離）
この runner は API キー入力ではなく、`codex login` の OAuth ログイン状態を使います。

- setup フェーズでのみ `codex login` を実行する
- deploy/backend フェーズではログイン処理を実行しない
- backend は setup 済みの auth cache (`CODEX_HOME/auth.json`) を読むだけ
- 通常チャットとオーケストレーションは Codex App Server を使う。Push要約とタイトル生成は `openai-codex-responses` 経路（`/backend-api/codex/responses`）を使う

フローは OAuth 2.0 Authorization Code Flow with PKCE です。

## Codex セッションのアイドル解放

Runner は管理中のスレッドごとに Codex App Server への接続を再利用し、最後の操作が完了してから60分間アイドルになるとその接続を閉じます。件数による打ち切りはありません。ターン実行中（入力・承認待ち、MCP 呼び出しを含む）、コンパクト処理中、子エージェント稼働中、会話に紐づくリモート操作中は保持します。リモート操作は依頼中・一時停止中も対象で、終了・キャンセル・期限切れから改めて60分を数えます。稼働中の子の親を特定できない間は、安全のため解放を保留します。

次のメッセージで同じスレッド ID を使って `thread/resume` し、保存済みの会話履歴を引き継ぎます。最後の接続が閉じて Codex がスレッドをアンロードすると、そのスレッドの MCP も終了します。Playwright MCP が管理していたタブ、未送信のフォーム入力、メモリ上のログイン状態などは失われる場合があります。別の接続が残る場合やアンロード待ちの間は MCP が残ることがあります。

## Setup フェーズ（CODEX_HOME）
`setup-codex-auth.mjs` は `private_runner/.env` を読み込みます。
既定の `.env.example` は Codex CLI と同じ `CODEX_HOME=$HOME/.codex` を使います。
事前に `codex` CLI をインストールして、shell から実行できる状態にしてください。

```bash
# 通常のブラウザOAuth
node setup-codex-auth.mjs

# headless向け（必要時）
node setup-codex-auth.mjs --device-auth
```

CLI履歴を共有する既定モード:

```bash
CODEX_HOME=$HOME/.codex CODEX_BIN=codex node setup-codex-auth.mjs
```

履歴を分離したい場合のみ専用ディレクトリを指定します:

```bash
CODEX_HOME=/secure/path/codex-home CODEX_BIN=codex node setup-codex-auth.mjs
```

完了確認（共有モード例）:
```bash
CODEX_HOME=$HOME/.codex codex login status -c 'cli_auth_credentials_store="file"'
```

## Deploy フェーズ（backend はログインしない）
- `CODEX_HOME` ディレクトリを secrets として backend 実行環境へ渡す
- backend 起動時に同じ `CODEX_HOME` を設定する
- backend は OAuth profile を読んで `openai-codex-responses` を呼び出す（ログイン処理は行わない）

## 必要なキー（このrunner用）
- 必須: `RUNNER_TOKEN`（`/runner-ws` `/stream-tts` `/stream-stt` `/tts` `/client-logs` とGoogle Cloud管理API保護用のBearerトークン）
  - `run-local.sh` では既定で `RUNNER_TOKEN_MODE=random` のため、起動ごとにランダム生成し、Expo向けPairing QRで渡します。
  - 固定tokenで検証する場合だけ `RUNNER_TOKEN_MODE=env` と `RUNNER_TOKEN` をlocal `.env` に設定します。
  - detached起動時はQRをログへ残さないため、起動後に `private_runner/run-local.sh pairing-qr` で表示します。
- 不要: `OPENAI_API_KEY`（このrunnerはCodex認証を利用するため）
- `/tts` は `ttsProvider` で `elevenlabs` / `google` / `aivisspeech` を切替可能
- ElevenLabs を使う場合のみ必須: `ELEVENLABS_API_KEY`
- Google Cloud STT/TTS は設定画面からRunner専用ADCへ接続する。API keyやサービスアカウント鍵は設定しない
- `youtube_search` / `youtube_channel_latest` / `youtube_favorites` は `YOUTUBE_API_KEY` 推奨（未設定時は gcloud トークンへフォールバック）
- AivisSpeech を使う場合: runner を macOS で動かし、`AIVISSPEECH_API_BASE_URL` は localhost に設定。AivisSpeech の WAV 出力を MP3 配信用に変換するため、runner ホストに `ffmpeg` も必要

- 設定「モバイル通信中は軽量音声」は初期OFF。ON時はアプリがリクエスト直前の回線を確認し、セルラー通信中だけ `audioQuality: "lightweight"` を送る。Wi-Fi・不明・判定失敗時は通常品質
- 軽量音声は全TTSプロバイダ共通のモノラル / 24 kHz / 32 kbps MP3。Runnerに `ffmpeg` が必要。HTTP `/tts`、テキスト読み上げ、音声会話の新規合成に適用し、生成済み音声の再接続では形式を変えない

## モデル / think 設定
- `OPENAI_CODEX_MODEL` は既定 `openai-codex/gpt-5.4-mini`
- `OPENAI_CODEX_REASONING_EFFORT` で think 強度を指定可能（`none|low|medium|high|xhigh|max|ultra`）
- `OPENAI_CODEX_OAUTH_PROFILE` で利用する OAuth profile を選択可能（既定 `default`）
- アプリのモデルと think の選択肢は Codex App Server の `model/list` から取得するため、利用中のアカウントで選択可能なモデルだけが表示される

## 参考: 別コンポーネントで必要なキー
- Cloudflareへデプロイする場合: `CF_ACCOUNT_ID`, `CF_API_TOKEN`（CI/CLI構成次第）

## 起動
```bash
cp private_runner/.env.example private_runner/.env
# .env を編集して CODEX_HOME を設定
# public Tunnel経由で使う場合は RUNNER_PUBLIC_URL とCloudflare Access service tokenをKeychainへ設定
private_runner/run-local.sh start
# 停止
private_runner/run-local.sh stop
# 再起動
private_runner/run-local.sh restart
# 現在のRunner tokenを維持して再起動
private_runner/restart-keep-token.sh
# 状態確認（ポート重複・ヘルス）
private_runner/run-local.sh status
# ログ
tail -f private_runner/logs/run-local.log
```

チャットから「全セッションが終わったら再起動して」と頼む場合は [bitty-restart](../skills/bitty-restart/SKILL.md) を利用できます。初回は対応版の Runner を手動で起動してください。Codex へのスキル登録はリポジトリ直下で行います。

```sh
node scripts/skills/install-bitty-session.mjs --target codex --skill bitty-restart --apply
```

予約はローカル制御ソケットでのみ受け付けます。実行中のターン、子セッション、質問・承認待ち、待機中の処理がなくなって10秒後に `restart-keep-token.sh --mode full` を独立して起動します。予約は一度限りで、手動再起動などで旧Runnerが停止すると消えます。Mac で引き継ぎを受け付けた後は、準備中の再起動による中断を防ぐため、新たなターンを受け付けません。切り替わらない場合は端末で `node skills/bitty-restart/scripts/bitty-restart.mjs status` と `private_runner/logs/run-local.log` を確認してください。起動処理が停止したまま `starting` が続く場合は、対象の checkout で `./private_runner/restart-keep-token.sh --mode full` を実行して復旧してください。

`start` / `restart` は起動直前に既存の実行ログを初期化します。ただし `client_auto_logs` の診断ログは再起動後も保持します。セッション索引などの状態ファイルも保持されます。

LAN直結はHTTPS/WSSです。macOSの `LocalHostName.local` とHTTPポート+1
（既定 `https://<Mac名>.local:8789`）をPairing QRで渡します。
HTTPの `127.0.0.1:8788` はCloudflare TunnelとMac内CLI専用で、
以前の `HOST=0.0.0.0` 設定でもLANには公開しません。
古い `RUNNER_LOCAL_URL=http://…` のホスト名は維持し、ポートをHTTPS用へ移行します。
明示的なHTTPS URLはoriginのみ指定でき、HTTP用と別のポートが必要です。

初回起動またはQR表示時に、OpenSSLでMac専用のECDSA CAとサーバー証明書を生成します。
QRの `localRunnerCertificate` は公開CA証明書のDER base64で、秘密鍵を含みません。
CAはペアリングしたアプリ内だけで信頼し、iPhoneのOS信頼設定は変更しません。
無料で動作し、公開CA、ドメイン購入、証明書インストールは不要です。
変更後はアプリを更新し、QRで再ペアリングしてください。

秘密鍵と証明書はGit管理外の `private_runner/logs/local-tls` に保存します
（ディレクトリ700、ファイル600）。worktree間でも共有されるため、
通常の再起動やworktree切替でCAは変わりません。
サーバー証明書は1年間有効で、起動時またはQR表示時に残り30日未満なら更新します。
Mac名変更時もCAを維持して証明書だけ更新します。
CAは10年間有効です。CAを失った場合や期限切れの場合は自動で差し替えず停止します。
バックアップから復元するか、意図的に再生成してアプリを再ペアリングしてください。
証明書をQR表示時に更新した場合、Runnerにも新しい証明書を読み込ませるため再起動が必要です。

macOS標準の `/usr/bin/openssl` とHomebrew OpenSSLを利用できます。
macOS以外では既定でloopback HTTPとCloudflare接続のみ提供します。
LAN HTTPSも使う場合は `RUNNER_LOCAL_HOSTNAME` または `RUNNER_LOCAL_URL=https://…` を指定してください。
保存先を変更する場合は `RUNNER_LOCAL_TLS_DIR` をRunnerとQR表示の両方に設定します。
不正なURLや安全でない保存先では起動・QR表示を停止し、平文接続へ戻りません。

## 着信番号の自動調査（macOS、初期状態はオフ）

1. iPhone と Mac で[電話と FaceTime の iCloud 同期](https://support.apple.com/ja-jp/guide/icloud/mmc2662aa6e0/icloud)を設定し、Mac に着信履歴が届くことを確認します。
2. 初回は `./private_runner/scripts/install-macos-runner.sh` を実行します。macOS 13 以降で署名済みアプリを `~/Applications/Bitty Runner.app` に配置します。`~/アプリケーション/Bitty Runner.app` にだけインストール済みの場合は、その場所で更新・起動します。
3. Mac の「システム設定」→「プライバシーとセキュリティ」→「フルディスクアクセス」で **Bitty Runner** を許可します。この権限は通話履歴以外のファイルや子プロセスにも及び得るため、信頼できる端末と worktree だけで利用してください。
4. 使いたい worktree の `./private_runner/restart-keep-token.sh` を iPhone のリンクか CLI で実行します。引数なしと `--mode full` では専用アプリがその worktree の Runner を起動します。ログイン時の自動起動はメニューバーで選べます。
5. iPhone の Bitty で「設定」→「着信識別」から自動調査を有効にします。着信履歴の番号は有効にしたログインセッションに渡ります。端末が連絡先を確認し、調査を依頼した番号を Codex と Web 検索に送ります。

インストール時に `.env` の `BITTY_MAIN_REPO_ROOT` と `BITTY_WORKTREE_ROOT` をアプリに固定します。配下の worktree 切替では再ビルド不要です。アプリ未導入時は従来の CLI が動作します。CLI から直接通話履歴を使う場合は `BITTY_CALL_HISTORY_ENABLED=1` と起動元の読み取り権限が必要です。

インストーラの `--check` はビルドとテストのみ、`--sign-only` は署名検証まで行います。署名には一意の Developer ID Application、なければ一意の Apple Development 証明書を使います。複数ある場合は `--identity` で指定します。更新時はメニューバーからアプリを終了し、同じチームの署名を使います。配置先、Bundle ID、署名の要件が変わると macOS が再許可を求める場合があります。

Runner は有効化後の国内着信（国内形式または +81）を約15秒ごとに読み、直近24時間の最大128件から重複を除いた最新32番号をセッションごとにメモリに保持します。自動調査は Runner 全体で1時間に12件までです。APNs の通知には番号を含めません。同期や通知が遅れると初回の着信には間に合いません。

Runner 再起動後、同じログインセッションから自動調査オンの要求を受けると、有効化後の着信を再確認します。再接続までの着信や、遅れて Mac に同期された着信も対象です。Mac に届いていない着信は調査できません。自動調査をオフにした場合、Mac の連携を無効にして Runner を起動した場合、ログアウトした場合、再開期限が切れた場合は、次回の開始前の履歴を取り込みません。

再開用の `private_runner/logs/caller-subscriptions.json` には、セッション ID のハッシュ、有効化時刻、開始時点の DB の最大行番号、再開期限だけを保存します。電話番号や調査結果は保存しません。期限は端末からの確認後24時間で、ファイルへの更新は5分間隔のため再起動時は最大5分早く切れる場合があります。

Mac の非公開データベース `~/Library/Application Support/CallHistoryDB/CallHistory.storedata` を読み取り専用で使います。`ZCALLRECORD` の `Z_PK`、`ZDATE`、`ZADDRESS`、`ZORIGINATED`、`ZSERVICE_PROVIDER` が必要で、電話回線の着信（`com.apple.Telephony`）が対象です。`call_history_unsupported` は非対応の OS や形式、`call_history_permission_denied` は読み取り権限の不足、`call_history_unavailable` は未同期などによる読み取り失敗を示します。権限を広げたくない場合は手動調査を利用できます。

## クライアント診断ログ
`POST /client-logs` で受けたイベントは JSONL で保存されます。

- 保存先: `private_runner/logs/client_auto_logs/<runner起動時刻>[_連番].jsonl`
- 保存世代: `CLIENT_APP_LOG_MAX_FILES`（既定 `10`、不正な値は既定値）
- 容量上限: 1ファイル10MiB、分類内の全JSONL合計100MiB、保持30日。client診断・LLM request・Codex WS proxyの3分類が同じwriterを使い、既定各10世代です。起動・追記・毎分の整理で上限超過の古いログを削除します。
- 追記待ちも分類ごとに10MiB・128batchで制限します。大きすぎる行や待ち上限を超えた診断行は保存せず、件数を警告します。
- 既知のRunner/Cloudflare/stdout/auditログは起動時と毎分、10MiB超を同じファイルのtruncateで整理します。追記FDを維持するため、書込み直後の瞬間的な超過はあり得ます。`voice_context`や会話・workspaceは整理対象にしません。
- STT診断は入力本文や音声を含まず、開始待機の理由・所要時間、Mac認識器へ追加したフレーム数・タスク状態を記録します。
- Macの解除は、iPhoneの `browser_control` と `logs/run-local.log` の `[browser-control]` をカードの `requestId` で照合します。PIN・鍵・暗号文・入力内容は記録しません。
  - iPhoneの `unlock_shown` は解除画面の表示、`pin_ready` はPIN入力欄が使える状態で配置されたことを示します。通知順は前後します。`reason` で一時解除（`development`）と手動操作（`manual`）を区別します。
  - 一時解除後のRunnerは、`relock_requested` と確認結果（`relocked` または `relock_unconfirmed`）に時刻（`at` はUnixミリ秒）と終了理由を記録します。`agent_end` は明示的な終了要求、`turn_finished` はターン終了です。`desktop_interrupted` だけでは現地操作とMac側の通信断を区別できません。
- 主要ソース:
  - `app_auto`: 自動録音系ログ（診断モード中心）
  - `session_diag`: セッション履歴/復元/stream再開の恒久低頻度ログ
- 詳細イベント:
  - `session_diag` の詳細イベントは `CLIENT_APP_LOG_SESSION_DIAG_DETAIL_ENABLED=1` で保存ON（既定OFF）
  - クライアント送信自体を抑止する場合は Expo 側で `EXPO_PUBLIC_SESSION_DIAG_DETAIL_EVENTS=1` を有効化（既定OFF）
  - 既定OFF時は `session_open_perf_*` の中間計測イベント（thread_read / hydrated / state_apply / mark_read）が保存対象外
- 代表イベント（`session_diag`）:
  - `session_restore_*` / `runner_session_messages_*`
  - `reply_stream_relay_observer_*`（再起動後のcodex relay復帰）
  - `stream_resume_sync_*`
  - `session_reload_requested`（手動再読み込み）
- 運用方針: 通常運用は詳細OFF、調査時だけ詳細ONにしてログ過多を防ぐ

補足:
- `codex_ws_proxy` デバッグログも `CODEX_WS_PROXY_DEBUG_LOG_MAX_FILES`（既定 `10`）で世代ローテーションされます。

確認コマンド例:
```bash
cd /path/to/bitty
LATEST=$(ls -t private_runner/logs/client_auto_logs/*.jsonl | head -n 1)
rg -n '"source":"session_diag"' "$LATEST" | tail -n 200
```

運用メモ（重要）:
- `runner` と `codex app-server` は同じ OS ユーザーで起動してください。
- `run-local.sh restart` は停止対象 PID への signal 権限と `CODEX_HOME` の書き込み権限を事前確認し、不足時は `requires elevated execution` で終了します。
- 認証アカウント切替後の再起動は既定で sudo を使いません（`CODEX_AUTH_SWITCH_REQUIRE_SUDO=0`）。
- 認証アカウント切替時の restart は既存サービスを再利用せず、必ず停止・再起動します。

## サーバー構成（現在）
- runner（既定: 8788）: `/runner-ws` `/stream-tts` `/stream-stt` `/tts` `/voices` `/client-logs` `/youtube-videos` など
- codex app-server（既定: 4500）: JSON-RPC本体
- LAN接続先（iOS）: QRでCAをペアリングした `wss://<MacのLocalHostName>.local:8789/runner-ws`
- iOS/Expo は `RUNNER_TOKEN` をURL queryへ載せず、WebSocket handshakeの `Authorization: Bearer <RUNNER_TOKEN>` で送ります。
- 実機向けはHTTPS listenerが `0.0.0.0` で待ち受けます。証明書検証またはローカル `/health` 確認に失敗した場合はCloudflare Tunnel接続へ戻します。

LLM本線:
- iOS/Expo からは `/runner-ws` の `llm:rpc` envelope 経由で `thread/*` と `turn/start` を使います。runner から codex app-server への upstream は raw JSON-RPC のままです。
- Expo側で常時接続の補助WebSocketは作りません。会話、診断、TTSなど実際の操作が必要な時だけ、同じ認証ヘッダー付きWebSocket生成経路を使います。
- 旧 `/reply`・`/reply-files` と `/stream-tts` の返信生成モードは廃止しました。通常チャットは App Server を利用し、TTS は生成済みテキストを受け取ります。
- `/runner-ws` は `relay:resume` envelopeで、保持中イベントの未受信分を再送して live stream に合流します。

resumable relay 環境変数:
- `CODEX_WS_RELAY_EVENT_MAX`（既定: `6000`）: threadごとの保持イベント数
- `CODEX_WS_RELAY_IDLE_TTL_MS`（既定: `1800000`）: クライアント切断後に upstream relay を保持する時間
- `CODEX_WS_RELAY_COMPLETED_TTL_MS`（既定: `60000`）: turn完了後の保持時間
- `CODEX_WS_RELAY_MAX_ACTIVE`（既定: `64`）: 同時保持relay上限

起動例:
```bash
private_runner/run-local.sh start --mode full
```

Cloudflare Tunnel も同時に起動する場合だけ、明示的に opt-in します:
```bash
private_runner/run-local.sh start --mode full --cloudflare-tunnel
```

## Google Cloud STT/TTS ローカル認証
設定画面でプロジェクトIDを保存して接続を開始すると、Runner Macのブラウザとlocalhost callbackで認証します。ADCは既定で`$HOME/.bitty/private-runner/google-cloud`へ保存され、ホスト標準のgcloud設定とは共有しません。`BITTY_GOOGLE_AUTH_DIR`で専用ディレクトリだけを変更できます。

Google Cloud TTSも同じRunner専用ADCと保存済みプロジェクトを使います。専用ADCが未接続の場合、STT/TTSはホスト標準ADCへfallbackしません。`GOOGLE_CLOUD_PROJECT_ID`は保存済み設定がない初回だけの移行値です。

## macOS標準の文字起こし
設定画面の「文字起こし方式」でGoogle CloudまたはmacOS標準を選べます。選択はRunnerに保存され、チャットとSkiaボードの次の録音から共通で反映されます。Google Cloud TTSの設定には影響しません。

macOS標準はRunner MacのSpeechフレームワークを使用します。初回録音時にRunner Macで「Bitty Private Runner Speech」の音声認識を許可してください。日本語のオンデバイス認識に対応していないMacでは明示的にエラーになり、Google Cloudへ自動切替しません。Runner側にXcodeのコマンドラインツールが必要で、helperは初回使用時にローカルでビルドされます。

どちらも`/stream-stt`に16 kHz PCMを逐次送信し、途中の文字起こしと終了通知を受け取ります。macOS標準ではRunner側で音量に基づいて無音を検出するため、騒音や小声での終了判定はGoogle Cloudの音声活動検出と異なる場合があります。macOS標準にGoogle Cloudの利用量・月間上限は適用されません。

## YouTube ツール認証
`youtube_search` / `youtube_channel_latest` / `youtube_favorites` は、公開データ取得用途では `YOUTUBE_API_KEY` 利用を推奨します。
アプリ表示用の `/youtube-videos`（`videos.list`）も同じ認証方針です。

```bash
# private_runner/.env
YOUTUBE_API_KEY=your-youtube-data-api-key
```

`YOUTUBE_API_KEY` 未設定時は `gcloud auth application-default print-access-token` を試し、失敗時は `gcloud auth print-access-token` にフォールバックします。

## Localhost E2E（runner + Expo）
1. runner を起動（repo root から）
```bash
private_runner/run-local.sh start --mode full
```

2. 健康確認
```bash
curl -sS http://127.0.0.1:8788/health
```

3. `/tts` 確認（ElevenLabs）
```bash
curl -sS -X POST http://127.0.0.1:8788/tts \
  -H "Authorization: Bearer <RUNNER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"ttsProvider":"elevenlabs","text":"こんにちは、これはAPIテストです。","modelId":"eleven_multilingual_v2","voiceId":"JBFqnCBsd6RMkjVDRZzb"}'
```

4. `/tts` 確認（Google Cloud TTS）
```bash
curl -sS -X POST http://127.0.0.1:8788/tts \
  -H "Authorization: Bearer <RUNNER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"ttsProvider":"google","text":"こんにちは、これはGoogle Cloud TTSテストです。","languageCode":"ja-JP","voiceId":"ja-JP-Neural2-B","audioEncoding":"MP3"}'
```

5. `/tts` 確認（AivisSpeech / macOS localhost）
```bash
curl -sS -X POST http://127.0.0.1:8788/tts \
  -H "Authorization: Bearer <RUNNER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"ttsProvider":"aivisspeech","text":"こんにちは、これはAivisSpeechテストです。","voiceId":"888753760"}'
```

6. Expo アプリ起動
```bash
cd expo
npm run ios
```

10. アプリ入力値
- iOS Simulator: `Runner URL = http://127.0.0.1:8788`
- 実機: QRで再ペアリングして `https://<MacのLocalHostName>.local:8789` を設定
- `Runner Token` は Pairing QR の token。固定token検証時だけ、`RUNNER_TOKEN_MODE=env` にして `.env` の `RUNNER_TOKEN` と同じ値を使う
- Appには次のUXオプションがあります:
  - `LLM Model` プルダウンで Codex App Server が現在のアカウントへ公開しているモデルを選択
  - `Think` プルダウンで選択中モデルが対応している思考レベルを選択
  - 上記2つの設定は端末内に保存され次回起動時に復元
  - `TTS Provider` を `elevenlabs` / `google` / `aivisspeech` で切替
  - `Load Voices (/voices)` で選択中 provider の音声一覧取得
  - 取得した音声から `voiceId` を選択して `/tts` に反映
  - `TTS Speed` で読み上げ速度を調整（設定は保存され次回起動時に復元）
  - `Send + Stream TTS (WS)` で返答生成と句読点区切りTTSを同時実行
  - ストリーム処理の進捗（mode / text_delta数 / segment状態）を画面表示
  - `Start Auto Recording` で metering ベースの自動録音/自動文字起こし
  - 録音停止後に自動文字起こし（設定は端末保存・次回復元）
  - 文字起こし後に自動送信（設定は端末保存・次回復元）
  - 返答後に自動音声再生（/tts）（設定は端末保存・次回復元）
  - `Log Settings JSON` で現在設定をJSONとして Expo terminal に出力（他端末への初期値共有用）
  - `Read Reply (/tts)` で手動再生
  - 最新20件の履歴表示（上スクロールで過去20件ずつ追加）
  - エラー表示方針（開発時）: App画面にはエラー文言を出さず、Expoのterminalログ（`console.error`）で確認
  - エラー表示方針（開発時）: runner側エラーは runner起動terminalのログで確認

## API
### GET /health
- 生存確認

### GET /config/limits
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- 実行時の上限・タイムアウト設定を返します（秘密情報は含みません）。
- Response:
```json
{
  "llm": {
    "timeoutMs": 1800000,
    "upstreamMaxRetries": 3,
    "upstreamRetryBaseMs": 700,
    "upstreamRetryMaxMs": 4000
  },
  "stt": {
    "maxDurationSeconds": 290
  },
  "tts": {
    "maxChars": 5000,
    "segmentMaxEstMs": null
  }
}
```

`segmentMaxEstMs` は互換用のフィールドです。現在は `null`（区間の時間上限なし）を返します。

### GET /jobs
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- 直近ジョブを返します。`limit` クエリで件数指定できます（`1-200`）。

### GET /jobs/:jobId
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- ジョブ詳細を返します。`sinceSeq` を指定すると、その seq より後のイベントのみ返します。

### POST /jobs/:jobId/cancel
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- 実行中ジョブをキャンセルします。

### POST /tts
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- Body:
```json
{
  "ttsProvider": "elevenlabs",
  "text": "こんにちは、これはAPIテストです。",
  "speedScale": 1.1,
  "modelId": "eleven_multilingual_v2",
  "voiceId": "JBFqnCBsd6RMkjVDRZzb",
  "outputFormat": "mp3_44100_128"
}
```
- `ttsProvider` 省略時は `.env` の `TTS_PROVIDER`（既定: `elevenlabs`）を利用
- `ttsProvider=google` の場合は以下を利用:
  - `voiceId`（例: `ja-JP-Neural2-B`）
  - `languageCode`（例: `ja-JP`）
  - `audioEncoding`（例: `MP3`）
- `ttsProvider=aivisspeech` の場合:
  - runner は macOS で起動
  - `AIVISSPEECH_API_BASE_URL` は localhost（例: `http://127.0.0.1:10101`）
  - `voiceId` は `/voices` で取得したスタイルID（省略時は `AIVISSPEECH_SPEAKER` or 先頭音声）
- `speedScale` は任意（`0.5 ~ 2.0`、既定 `1.0`）
- Response:
```json
{
  "audioUrl": "http://127.0.0.1:8788/tts-media/<id>",
  "audioBytes": 12345,
  "mimeType": "audio/mpeg",
  "provider": "elevenlabs",
  "voiceId": "JBFqnCBsd6RMkjVDRZzb",
  "modelId": "eleven_multilingual_v2",
  "outputFormat": "mp3_44100_128"
}
```

### GET /voices
- Header: `Authorization: Bearer <RUNNER_TOKEN>`
- Query: `?ttsProvider=elevenlabs|google|aivisspeech`（省略時は `TTS_PROVIDER`）
- Response:
```json
{
  "voices": [
    {
      "voiceId": "JBFqnCBsd6RMkjVDRZzb",
      "name": "George",
      "category": "premade",
      "previewUrl": "https://..."
    }
  ],
  "defaultVoiceId": "JBFqnCBsd6RMkjVDRZzb",
  "provider": "elevenlabs"
}
```

### WS /runner-ws（統合 endpoint）
- URL: `ws://127.0.0.1:8788/runner-ws`
- 認証: WebSocket handshakeの `Authorization: Bearer <RUNNER_TOKEN>`
- Expo ↔ runner 間だけ envelope 化します。runner ↔ codex app-server upstream は raw JSON-RPC のままです。
- envelope:
```json
{
  "channel": "llm",
  "op": "rpc",
  "requestId": "optional-client-request-id",
  "threadId": "optional-thread-id",
  "seq": 0,
  "payload": {}
}
```
- channel:
  - `control`: `ready` / `ping` / `pong` / `error`
  - `llm`: codex app-server JSON-RPC payload の中継
  - `relay`: `attached` / `seq` / `resume` / `resume_miss` / `closed`
  - `tts`: stream TTS job の `start` / `attach` / `tool_approval_decision` と job event
- TTS 音声本体は WebSocket に載せず、従来どおり `audioUrl` を返します。

### WS /stream-tts（テキスト読み上げ）
- URL: `ws://127.0.0.1:8788/stream-tts`
- 認証: WebSocket handshakeの `Authorization: Bearer <RUNNER_TOKEN>`
- 最初にクライアントから `start` メッセージを送信:
```json
{
  "type": "start",
  "mode": "text",
  "text": "こんにちは",
  "ttsProvider": "aivisspeech",
  "voiceId": "888753760",
  "speedScale": 1.1
}
```
- `mode` 省略時もテキスト読み上げです。旧 `mode=reply` や不明なモードは `stream_tts_mode_invalid` で拒否します。
- `/runner-ws` の `tts:start` も同じテキスト読み上げ処理を使います。
- サーバーから返る主なイベント:
  - `ready`: 接続完了
  - `started`: 読み上げ開始
  - `stream_mode`: `direct_text`
  - `segment_queued`: 分割したテキストをキュー投入
  - `segment_tts_started`: 音声生成開始
  - `segment_tts_done`: 音声生成完了
  - `audio_chunk`: 音声チャンク（`audioUrl` + `audioBytes`）
  - `done`: 読み上げ完了
  - `error`: エラー

### run_command_sandboxed 承認ポリシー
- `.env` で `COMMAND_APPROVAL_POLICY_PATH`（既定: `private_runner/command_approval_policy.json`）を指定できます。
- 既定は `defaultApproval=required` です。
- `toolrun` を使う場合は `SANDBOXED_RUN_ALLOWED_COMMANDS` に `toolrun` を含めてください。
- `toolrun` の配置先は `COMMAND_EXEC_BIN_DIR`（既定: `private_runner/bin`）です。
- `toolrun` のツール定義は `TOOLRUN_MANIFEST_PATH`（既定: `private_runner/toolbox/manifest.json`）です。
- 例: `toolrun youtube_search ...` だけ無承認にする場合
```json
{
  "defaultApproval": "required",
  "commands": {
    "toolrun": {
      "approval": "required",
      "firstArgPolicies": {
        "youtube_search": { "approval": "none" }
      }
    }
  }
}
```

### toolrun / youtube_search / youtube_channel_latest / youtube_favorites / brave_search
- `toolrun` 本体: `private_runner/bin/toolrun`
- 実装: `private_runner/tools/toolrun.mjs`
- ツール定義: `private_runner/toolbox/manifest.json`
- YouTube検索スクリプト: `private_runner/tools/youtube_search.sh`
- `youtube_search.sh` は引数 `query`（必須）と `maxResults`（任意: 1-10）を受け取り、`YOUTUBE_API_KEY`（互換: `YOUTUBE_DATA_API_KEY`）優先で YouTube Data API v3 を呼びます。未設定時は gcloud トークンへフォールバックします。
- YouTubeチャンネル最新取得スクリプト: `private_runner/tools/youtube_channel_latest.mjs`
- `youtube_channel_latest.mjs` は引数 `channelRef`（必須）と `maxResults`（任意）を受け取り、`YOUTUBE_API_KEY` 優先で `channels.list` + `playlistItems.list` により最新動画を返します（`search.list` 不使用）。
- 第1引数 `channelRef` は `UC...` / `@handle` / YouTubeチャンネルURL / 登録済みエイリアスを受け付けます。
- `maxResults` は不正値でも失敗せず既定値（3）で処理します。
- 追加エイリアスは `YOUTUBE_CHANNEL_ALIASES_JSON='{"別名":"UC..."}'` で注入できます。
- チャンネル解決失敗時は `ok:false` + `error.code`（`channel_not_found`）を JSON で返します。
- YouTubeお気に入り取得スクリプト: `private_runner/tools/youtube_favorites.mjs`
- `youtube_favorites.mjs` は登録済みチャンネル群から、チャンネルごとに最新1件を返します。
- 第1引数 `pageIndex`（任意）は 0始まりのページ番号です（例: `"0"`, `"1"`）。
- 引数なし実行時は、会話セッション内の保存状態から次ページを返します。
- セッションIDは `YOUTUBE_FAVORITES_SESSION_ID` で受け取り、セッション単位でページ進捗を保存します。
- 1ページあたり件数は `YOUTUBE_FAVORITES_PAGE_SIZE` で設定できます（既定: `5`、範囲: `1-20`）。
- お気に入り総件数は `YOUTUBE_FAVORITES_TOTAL_COUNT` で設定できます（既定: `25`、範囲: `1-200`）。
- 状態保存先は `YOUTUBE_FAVORITES_STATE_PATH`（既定: `private_runner/logs/youtube_favorites_paging_state.json`）。
- 状態の有効期限は `YOUTUBE_FAVORITES_STATE_TTL_MS`（既定: 900000ms = 15分）。
- Brave検索スクリプト: `private_runner/tools/brave_search.sh`
- `brave_search.sh` は引数 `query`（必須）のみを受け取り、`count=5` / `country=JP` / `search_lang=jp` を固定で Brave Search API を呼びます。
- APIキーは runner の環境変数 `BRAVE_API_KEY`（または互換 `BRAVE_SEARCH_API_KEY`）からのみ読み取ります。

## Codex schedule API / CLI

予定一覧とiOSの一括保存は従来どおり `GET /codex-schedules` と
`PUT /codex-schedules` を使います。一件単位の操作は同じrevisionとstoreに対して次を使います。

- `POST /codex-schedules`: `Idempotency-Key` UUIDを予定IDとして一件作成
- `PATCH /codex-schedules/:id`: mutable fieldだけを部分更新
- `DELETE /codex-schedules/:id`: `{ "baseRevision": ... }` で一件削除

実行受付済み（`fired`）で次回実行がない単発予定は、受付記録の最終更新から7日後に
予約定義とスケジュール実行記録を自動削除し、100件の登録枠を解放します。
この期限はタスクの成功判定ではなく、消費済み予約の保存期間です。実行中として追跡できる予定、
失敗・スキップ・再起動後に結果不明の予定、未実行・繰り返し予定は保持します。
起動時・一覧取得や登録などの操作時と既存のスケジュールタイマーで整理し、専用の巡回処理は追加しません。
削除はrevisionに反映され、実行中の会話・ジョブを停止したり、その履歴を削除したりしません。
既存の古い`fired`記録にも同じ保存期間を適用します。

scheduleの`threadId`は実行先です。`null`または省略時は従来どおり毎回新規threadを作成し、
既存のCodex thread IDを指定した場合だけ、そのthreadをresumeしてturnを追加します。
iOSの編集画面では、現在表示中のCodexチャットを実行先に選択できます。Claudeなど別backendの
session IDはCodex scheduleへ渡しません。

同じMac上のCodexからはBearer tokenを引数へ出さない専用CLIを使います。CLIは
`private_runner/.env` の `RUNNER_TOKEN_FILE` と `RUNNER_PORT`（次点 `PORT`）を読み、
`http://127.0.0.1` だけへ接続します。token fileは所有者だけが読めるmode 600にしてください。

```bash
node private_runner/tools/codex-schedules.mjs list
node private_runner/tools/codex-schedules.mjs create < create-request.json
node private_runner/tools/codex-schedules.mjs update <schedule-id> < update-request.json
node private_runner/tools/codex-schedules.mjs delete <schedule-id> < delete-request.json
```

mutation JSONはstdinまたは`--file /path/to/request.json`のどちらか一方から渡します。
createのJSONには`baseRevision`, `schedule`と、再試行に使う任意の`requestId` UUIDを入れます。
既存チャットを実行先にする場合は`schedule.threadId`へそのCodex thread IDを指定します。
応答を失ったcreateは、出力された同じ`requestId`、元の`baseRevision`、同じscheduleで再試行します。
revision conflictでは自動上書きせず、`list`で再取得して変更内容を見直してください。

## テスト（mock）
```bash
RUNNER_MOCK=1 RUNNER_TOKEN=test node private_runner/server.mjs
```

## 認証エラー時の挙動
- 未ログインや認証失効の場合、`/runner-ws` のCodex操作は認証エラーを返します。
- 返却される `help` に沿って runner ホストで再ログインしてください。
