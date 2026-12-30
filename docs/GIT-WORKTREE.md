Git Worktreeを使用したサブエージェント開発手順書

1. 目的

ユーザーから受けた修正指示ごとに、専用ブランチと専用worktreeを作成し、サブエージェントに安全に作業させる。

次のサイクルを標準化する。

ユーザー指示
→ 指示内容の確認
→ ブランチ・worktree作成
→ サブエージェントによる実装
→ テスト
→ ユーザー検証用コマンド提示
→ コミット
→ push
→ Pull Request作成
→ 別エージェントによるレビュー
→ ユーザー承認
→ マージ
→ worktree削除

2. 基本方針

* 1タスクにつき1ブランチを作成する
* 1ブランチにつき1worktreeを作成する
* worktreeのディレクトリ名はブランチ名と一致させる
* メインリポジトリでは直接修正しない
* 実装は修正担当サブエージェントに任せる
* レビューは別のサブエージェントに任せる
* ユーザーとの会話は親エージェントに集約する
* ユーザーへの進捗・確認・最終報告は [Bitty開発スキル](../skills/bitty-development/SKILL.md) の書式に従う
* 指示が不明確な場合は推測して進めない
* 権限承認が必要な場合はユーザーへ確認する
* mainへのマージはユーザー承認後に行う
* マージ後はworktreeと作業ブランチを削除する

3. worktree配置先

worktreeのルートディレクトリは、リポジトリ直下の `.env` にある `BITTY_WORKTREE_ROOT` を優先する。

`.env` はGit管理しないローカル設定ファイルのため、LLMはworktree作成前に存在確認し、値を読んでから作業する。

`.env` がない場合の既定値：

../bitty-worktree

ブランチ名が次の場合：

fix/login-validation

worktreeの作成先：

${BITTY_WORKTREE_ROOT}/fix/login-validation

ブランチ名に / が含まれる場合は、ディレクトリも階層化される。

例：

ブランチ：
feat/admin/export-csv
worktree：
${BITTY_WORKTREE_ROOT}/feat/admin/export-csv

3.1 worktree作成後の初期化

worktreeはメインリポジトリと別ディレクトリなので、Git管理外の依存ディレクトリは共有されない。

worktree側でサーバー再起動やiOS実機ビルドを行う場合、ユーザーが個別に `npm install` や `.env` コピーを判断しなくてよいように、実行入口の `.sh` が不足分を初期化する。

初期化は `scripts/worktree/bootstrap-local.sh` に集約する。各入口スクリプトは必要な範囲だけを呼び出す。

ローカル初期化でメインリポジトリ側のファイルを参照する場合は、対象worktreeの `.env` または実行環境に `BITTY_MAIN_REPO_ROOT` を明示する。自動推測はしない。
`scripts/worktree/bootstrap-local.sh --env` は、main側の `.env` コピー後も対象worktree側の `.env` に `BITTY_MAIN_REPO_ROOT` を保持する。

`scripts/worktree/bootstrap-local.sh` は追加の引数なしで、worktree側の `private_runner/logs` をmain側の同じディレクトリへ向けたシンボリックリンクにする。これにより、セッション既読状態、Codexスケジュール、Push端末登録、Runner tokenなどのRunner永続データを、どのworktreeからサーバーを起動しても共有する。

```text
<worktree>/private_runner/logs
  -> <main>/private_runner/logs
```

この処理は冪等であり、正しいリンクが既にあれば何もしない。リンク先が異なる場合、またはworktree側に空でない実ディレクトリがある場合は、既存データを上書きせず初期化を停止する。既存データの統合や削除は自動で行わない。

共有データを同時に更新すると、JSON store、実行状態、PID、ログが競合するため、同じmainを共有するPrivate Runnerは同時に複数起動しない。別worktreeで確認するときは、現在のRunnerを停止してから対象worktreeのRunnerを起動する。

ユーザー検証用コマンドを提示する前に、親エージェントは対象worktreeで必要なローカル初期化を実行し、`.env` と対象の依存ディレクトリが存在することを確認する。
ユーザーに初回実行時の `.env` コピーや `npm install` を任せない。

サーバー再起動を案内する前の確認：

```sh
BITTY_MAIN_REPO_ROOT=/absolute/path/to/main-repo \
  ./scripts/worktree/bootstrap-local.sh --repo-root /absolute/path/to/worktree --env --private-runner
test -f /absolute/path/to/worktree/.env
test -d /absolute/path/to/worktree/private_runner/node_modules
(
  cd /absolute/path/to/worktree
  set -a
  source private_runner/.env
  set +a
  test -s "${RUNNER_TOKEN_FILE:-private_runner/logs/runner-token}"
)
```

`--private-runner` は共有された既存Runner tokenを維持する。`RUNNER_TOKEN_FILE` が共有ディレクトリ外の相対パスへ変更されている場合は、worktree側のtokenが無い、または空の場合だけmain側からコピーし、既存tokenは上書きしない。

iOS実機ビルドを案内する前の確認：

```sh
BITTY_MAIN_REPO_ROOT=/absolute/path/to/main-repo \
  ./scripts/worktree/bootstrap-local.sh --repo-root /absolute/path/to/worktree --env --expo --ios-native
test -f /absolute/path/to/worktree/.env
test -d /absolute/path/to/worktree/expo/node_modules
test -d /absolute/path/to/worktree/expo/ios/Bitty.xcworkspace
```

* `private_runner/restart-keep-token.sh` は、ローカル `.env`、`private_runner/node_modules`、
  既存Runner tokenを準備し、クライアントとのペアリングを維持して再起動する
* `scripts/ios/build-expo-ios-device.sh` は、ローカル `.env`、`expo/node_modules`、`expo/ios/Bitty.xcworkspace`、必要なPodsを準備する

ローカル `.env` の値はログに表示しない。表示してよいのは、コピーした相対パスや初期化対象名だけにする。
`expo/ios` をメインリポジトリ側からコピーする場合は `rsync` を必須にし、除外条件なしの丸ごとコピーへfallbackしない。
署名ファイル、証明書、秘密鍵などをOSSに含めない。判断に迷うローカルファイルがある場合は、コピーや追跡の前にユーザーへ確認する。

3.2 worktree側での動作確認

worktree側の修正を確認する場合は、メインリポジトリ側ではなく、対象worktree内のスクリプトを使う。

実装と自動テストが完了したら、コミット・push・PR作成へ進む前に、ユーザー検証用のサーバー再起動コマンドと必要なアプリビルドコマンドをチャットに表示する。
この手順は省略しない。

対象worktreeの実パスをMarkdownリンク付きで提示し、サーバー再起動と、必要な場合のiOS実機ビルドを下記の例のように別々に確認する。

各操作は個別に明示された依頼・承認の範囲だけ実行する。回答待ちはPR作成を妨げない。

* 再起動は [bitty-restart](../skills/bitty-restart/SKILL.md) の `schedule <対象worktreeの絶対パス>` で予約する。予約を伝えてターンを終了する。依頼元のターンも待機対象なので、再接続をその場で待たない。
* ビルドは対象worktreeで下記の実機ビルドスクリプトを実行する。両方承認されたらビルドを先に済ませる。
* 旧Runnerに予約機能がない場合の初回切り替えや手動実行には、下記コマンドをユーザーに案内する。エージェントから再起動スクリプトを直接実行しない。

サーバーを再起動する場合：

```sh
cd ${BITTY_WORKTREE_ROOT}/<branch-name>
./private_runner/restart-keep-token.sh --mode full
```

チャット表示例：

```md
❓　全セッションの終了後にこのworktreeで[サーバーを再起動](/absolute/path/to/worktree/private_runner/restart-keep-token.sh)しますか？
```

iOS実機アプリで確認する場合：

```sh
cd ${BITTY_WORKTREE_ROOT}/<branch-name>
./scripts/ios/build-expo-ios-device.sh
```

チャット表示例：

```md
❓　このworktreeで[iOSアプリを実機向けにビルド](/absolute/path/to/worktree/scripts/ios/build-expo-ios-device.sh)しますか？
```

これらのスクリプトは、対象worktreeのローカル初期化を先に行ってから本処理を実行する。

4. エージェントの役割

4.1 親エージェント

親エージェントは作業全体を管理する。

担当範囲：

* ユーザー指示の整理
* 不明点の確認
* ブランチ名の決定
* worktreeの作成
* サブエージェントの起動
* サブエージェントからの質問受付
* ユーザーへの確認
* 作業状況の管理
* レビュー結果の整理
* マージ前のユーザー承認取得
* マージ
* worktreeの削除
* 最終報告

親エージェントは、原則として実装を直接行わない。
親エージェントは、サブエージェントがローカル手順書を読めない前提で、必要な制約と完了条件を起動プロンプトに含める。
親エージェントは、worktree作成前にリポジトリ直下の `.env` を確認し、`BITTY_WORKTREE_ROOT` などローカル作業に必要な値を読み取る。

4.2 修正担当サブエージェント

担当範囲：

* 対象コードの調査
* 修正方針の検討
* 実装
* テスト追加・更新
* lint、型チェック、テスト
* 差分の自己レビュー
* コミット
* push
* Pull Request作成
* 親エージェントへの結果報告

修正方針：

* 下流の症状ではなく、上流の原因を特定して修正する
* UI、route、adapter、callerで問題が見えても、state、ordering、lifecycle、contractの発生源を先に確認する
* 消費側ごとの冗長なパッチではなく、原因箇所での汎用的な修正を優先する
* 上流境界を安全に変更できない場合だけ、理由を明記して局所対応を検討する

4.3 レビュー担当サブエージェント

担当範囲：

* ユーザー指示との整合性確認
* 実装差分のレビュー
* バグ、回帰、セキュリティ問題の確認
* テスト不足の確認
* 不要な変更の確認
* 問題の重要度分類
* 親エージェントへのレビュー結果報告

修正担当とレビュー担当は分ける。

4.4 ユーザー

ユーザーは、主に次の判断を行う。

* 不明な仕様への回答
* 権限要求の承認または拒否
* 破壊的変更の承認
* 重要な設計変更の承認
* マージの最終承認

5. ユーザー確認ポイント

5.1 作業開始前の確認

次の場合は、worktreeを作成する前にユーザーへ質問する。

* 指示を複数の意味に解釈できる
* 期待する動作が分からない
* 修正対象が特定できない
* 完了条件が不明
* UIやAPIの仕様判断が必要
* 互換性を維持する必要があるか不明
* 複数の実装方法があり、結果が大きく異なる
* データ構造や公開APIの変更が想定される

質問例：

❓　この変更は既存のセッションにも適用しますか？

軽微で結果に影響しない実装詳細は、既存コード規約に従って判断してよい。

5.2 作業中の確認

作業開始後でも、次の場合は作業を停止して確認する。

* 当初の想定より影響範囲が広い
* 関係のない不具合を発見した
* 指示を満たすには追加変更が必要
* 既存仕様とユーザー指示が矛盾する
* テストが現在の仕様と矛盾する
* DBマイグレーションが必要
* 公開APIの破壊的変更が必要
* 新しい外部依存関係が必要
* 認証・認可・課金に影響する
* ユーザーデータを変更または削除する
* セキュリティ上の重大な問題を発見した
* 想定外の大規模リファクタリングが必要

5.3 権限承認

実行環境から権限承認を求められた場合、ユーザーが承認または拒否できる。

対象例：

* リポジトリ外へのファイルアクセス
* 外部ネットワークアクセス
* パッケージのインストール
* システムコマンドの実行
* ファイル削除
* GitHubへのpush
* Pull Request作成
* CIや外部サービスの操作
* データベース操作
* クラウド環境へのアクセス

権限を求めるときは、操作・対象・必要な理由・実行しない場合の影響を短く伝える。

権限が拒否された場合は、無理に回避せず親エージェントへ返す。

5.4 マージ前の確認

第26節に従い、mainへのマージ前に必ずユーザーの明示的な承認を得る。

6. サブエージェントからの質問経路

サブエージェントは、原則としてユーザーへ直接質問しない。

質問経路：

サブエージェント
→ 親エージェント
→ ユーザー
→ 親エージェント
→ サブエージェント

これにより、ユーザーとの会話窓口を一本化する。

サブエージェントは質問が必要になった場合、作業を停止し、次の形式で親エージェントへ報告する。

状態：USER_INPUT_REQUIRED
現在の作業：
判明した内容：
判断できない点：
選択肢：
推奨案：
回答がない場合に進められない理由：

親エージェントは内容を整理してユーザーへ質問する。

7. 作業状態

各タスクは、次のいずれかの状態として管理する。

PLANNING
USER_INPUT_REQUIRED
READY
IMPLEMENTING
PERMISSION_REQUIRED
TESTING
PUSHING
REVIEWING
CHANGES_REQUESTED
READY_TO_MERGE
MERGE_APPROVAL_REQUIRED
MERGING
CLEANUP
COMPLETED
BLOCKED

状態の意味

状態 意味
PLANNING 指示内容を整理中
USER_INPUT_REQUIRED ユーザー回答待ち
READY 作業開始可能
IMPLEMENTING 実装中
PERMISSION_REQUIRED 権限承認待ち
TESTING テスト・確認中
PUSHING コミット・push・PR作成中
REVIEWING レビュー中
CHANGES_REQUESTED レビュー修正中
READY_TO_MERGE マージ可能
MERGE_APPROVAL_REQUIRED ユーザーのマージ承認待ち
MERGING マージ処理中
CLEANUP worktree削除中
COMPLETED 完了
BLOCKED 解決できない問題で停止

8. 全体フロー

ユーザーの修正指示
    ↓
親エージェントが指示を整理
    ↓
不明点があるか
    ├─ ある → ユーザーへ質問
    │          ↓
    │        回答を反映
    └─ ない
    ↓
ブランチ名を決定
    ↓
リモート情報を更新
    ↓
ブランチとworktreeを作成
    ↓
修正担当サブエージェントを起動
    ↓
調査・実装
    ↓
質問または権限承認が必要か
    ├─ 必要 → 親エージェントへ返す
    │          ↓
    │        ユーザー確認
    │          ↓
    │        作業再開
    └─ 不要
    ↓
テスト・lint・型チェック
    ↓
コミット
    ↓
push
    ↓
Pull Request作成
    ↓
レビュー担当サブエージェントを起動
    ↓
レビュー指摘があるか
    ├─ ある → 修正担当へ戻す
    │          ↓
    │        修正・再テスト・push
    │          ↓
    │        再レビュー
    └─ ない
    ↓
CI結果を確認
    ↓
ユーザーへマージ前報告
    ↓
ユーザー承認
    ├─ 承認しない → 作業停止または追加修正
    └─ 承認する
    ↓
マージ
    ↓
worktreeとローカルブランチを削除
    ↓
完了報告

9. タスク内容を整理する

親エージェントは、ユーザー指示から次を整理する。

目的：
現在の問題：
期待する結果：
対象範囲：
対象外：
完了条件：
必要なテスト：
互換性条件：
破壊的変更の可否：

不明点が作業結果に影響する場合は、先にユーザーへ確認する。

10. ブランチ名を決める

ブランチ名は作業内容が判別できる名前にする。

例：

fix/login-validation
feat/export-csv
refactor/payment-service
docs/setup-guide
test/add-payment-tests

推奨プレフィックス：

種類 プレフィックス
バグ修正 fix/
機能追加 feat/
リファクタリング refactor/
ドキュメント docs/
テスト test/
保守作業 chore/

ブランチ名はタスク開始後に変更しない。

11. リモート情報を更新する

メインリポジトリで実行する。

git fetch origin --prune

現在の状態を確認する。

git status --short
git worktree list

メインリポジトリに未コミット変更がある場合でもworktreeは作成できるが、その変更を新しいworktreeへ引き継がないことを確認する。

12. worktreeとブランチを作成する

環境変数を設定する。

if [ -f .env ]; then
  set -a
  . ./.env
  set +a
fi

BRANCH="fix/login-validation"
WORKTREE_ROOT="${BITTY_WORKTREE_ROOT:-../bitty-worktree}"
WORKTREE_PATH="${WORKTREE_ROOT}/${BRANCH}"
BASE_BRANCH="origin/main"
MAIN_REPO_ROOT="$(pwd -P)"

親ディレクトリを作成する。

mkdir -p "$(dirname "$WORKTREE_PATH")"

新しいブランチとworktreeを作成する。

git worktree add \
  -b "$BRANCH" \
  "$WORKTREE_PATH" \
  "$BASE_BRANCH"

ローカル設定を初期化する。この処理でRunner共有データのシンボリックリンクも自動作成される。共有専用の追加引数は不要。

```sh
BITTY_MAIN_REPO_ROOT="$MAIN_REPO_ROOT" \
  "$WORKTREE_PATH/scripts/worktree/bootstrap-local.sh" \
  --repo-root "$WORKTREE_PATH" \
  --env
test -L "$WORKTREE_PATH/private_runner/logs"
```

作成結果を確認する。

git worktree list
git -C "$WORKTREE_PATH" status
git -C "$WORKTREE_PATH" branch --show-current

期待結果：

fix/login-validation

作成に失敗した場合

ブランチが既に存在する場合：

git worktree add "$WORKTREE_PATH" "$BRANCH"

リモートブランチから再開する場合：

git worktree add \
  -b "$BRANCH" \
  "$WORKTREE_PATH" \
  "origin/$BRANCH"

同じパスが既に存在する場合は、内容を確認せず削除しない。

ls -la "$WORKTREE_PATH"
git worktree list

13. 修正担当サブエージェントを起動する

サブエージェントには、必ず次を渡す。

* worktreeの絶対パス
* ブランチ名
* ベースブランチ
* ユーザー指示
* 整理した要件
* 完了条件
* 実行するテスト
* 変更禁止範囲
* 権限確認ルール
* 質問の返却方法
* コミット・push・PR作成の可否
* mainへマージしてはいけないこと

修正担当への指示には、上記項目に加えて、指定worktree以外を変更しないこと、mainへ直接コミット・マージしないこと、不明点や権限要求は親エージェントへ返すことを必ず含める。

14. 修正作業

修正担当サブエージェントは次の順序で進める。

リポジトリ内の指示ファイル確認
→ 対象コード調査
→ 現在の動作確認
→ 修正方針決定
→ 実装
→ テスト追加・更新
→ formatter
→ lint
→ 型チェック
→ テスト
→ ユーザー検証用コマンド提示
→ git diff確認

最初に確認するファイル例：

AGENTS.md
README.md
CONTRIBUTING.md
package.json
pyproject.toml
Makefile
既存のCI設定

修正後：

git status --short
git diff
git diff --check

コミット前に、3.2に従って対象worktreeのサーバー再起動コマンドと必要なアプリビルドコマンドをチャットに表示し、ユーザー検証できる状態を作る。

15. 作業中に質問が発生した場合

修正担当は、勝手に解釈せず親エージェントへ返す。

状態：USER_INPUT_REQUIRED
現在の作業：
判明した内容：
判断できない点：
選択肢：
推奨案：
回答がない場合に進められない理由：

親エージェントはユーザーへ質問し、回答をサブエージェントへ返す。

16. 権限承認が必要になった場合

サブエージェントは次の形式で親エージェントへ返す。

状態：PERMISSION_REQUIRED
実行しようとしている操作：
対象：
必要な理由：
実行しない場合の影響：

親エージェントは内容を整理してユーザーへ承認を求める。

承認された場合のみ再開する。

拒否された場合は、代替案を検討するか BLOCKED として報告する。

17. テストを実行する

プロジェクト固有のコマンドに従う。

例：

npm run format
npm run lint
npm run typecheck
npm test

または：

ruff check .
mypy .
pytest

全テストの実行が現実的でない場合は関連テストを実行する。
ユーザーには対象と結果を件数付きで伝え、失敗や未実行の範囲と理由を明記する。実行コマンドと詳しい結果はPRなどに残す。

18. コミットする

差分を最終確認する。

git status --short
git diff
git diff --check

ステージング：

git add -A

コミット：

git commit -m "fix: validate login form input"

コミット内容確認：

git show --stat --oneline HEAD

コミットには対象タスク以外の変更を含めない。

19. pushする

git push -u origin "$BRANCH"

実行環境から権限承認が求められた場合は、ユーザーに承認を求める。

原則として禁止：

git push --force
git push --force-with-lease

履歴修正が必要な場合は、理由を親エージェントへ報告し、ユーザー承認を得る。

20. Pull Requestを作成する

GitHub CLIを使用する場合：

gh pr create \
  --base main \
  --head "$BRANCH" \
  --fill

PR本文には、変更内容、修正理由、実装方針、確認方法、実行したテスト、影響範囲、既知の制限、関連タスクを含める。

PR作成時に権限承認が必要な場合は、ユーザーへ確認する。

PRを作成しただけではマージしない。

21. 修正担当からの完了報告

状態：IMPLEMENTATION_COMPLETED
ブランチ：
worktree：
変更概要：
変更ファイル：
コミット：
push結果：
Pull Request：
実行したテスト：
テスト結果：
未実行テスト：
既知の制限：
確認してほしい点：

22. レビュー担当サブエージェントを起動する

修正担当とは別のサブエージェントを使用する。

確認項目：
- ユーザー指示を満たしているか
- 期待動作に合っているか
- バグや回帰がないか
- 不要な変更が含まれていないか
- エラーハンドリングが適切か
- セキュリティ上の問題がないか
- テストが不足していないか
- 公開APIを意図せず変更していないか
- lint、型チェック、テスト結果に問題がないか
原則としてコードを変更せず、まずレビュー結果を報告してください。
問題は次の重要度で分類してください。
- Critical
- High
- Medium
- Low
- Suggestion
問題がない場合も、確認内容と残存リスクを報告してください。

レビュー差分：

git diff origin/main...HEAD

コミット一覧：

git log --oneline origin/main..HEAD

23. レビュー結果

レビュー担当は次の形式で報告する。

状態：REVIEW_COMPLETED
総合判断：
APPROVE / CHANGES_REQUESTED / BLOCKED
指摘事項：
重要度：
対象ファイル：
対象箇所：
問題：
影響：
推奨修正：
確認済み項目：
テスト評価：
残存リスク：

24. レビュー指摘を修正する

指摘がある場合は、原則として元の修正担当サブエージェントへ戻す。

レビュー指摘
→ 修正
→ テスト再実行
→ コミット
→ push
→ 再レビュー

修正担当への返却例：

レビューで次の指摘がありました。
重要度：
対象：
問題：
期待する修正：
同じworktreeで修正してください。
修正後に関連テストを再実行し、コミット・pushして結果を報告してください。
mainへのマージは行わないでください。

25. CI結果を確認する

PRのCIを確認する。

GitHub CLIの例：

gh pr checks "$BRANCH"

CIが失敗している場合はマージ前確認へ進まない。

失敗理由を調査し、修正担当へ戻す。

CIを実行できない場合は、その理由を明記する。

26. マージ前のユーザー確認

次をすべて満たした場合、状態を MERGE_APPROVAL_REQUIRED にする。

* 実装が完了している
* 必要なテストが成功している
* レビュー指摘が解消している
* レビュー結果が承認相当である
* CIが成功している、または未実行理由が明確である
* 既知の重大な問題がない

変更概要・PRリンク・テスト・レビュー・CIの結果を伝える。制限やリスク、未確認事項があれば明記し、マージ方式を示して確認する。

```md
✅　[PR #123](https://github.com/belcrod5/Bitty/pull/123) でログイン時の入力確認を修正
✅　関連テスト12件成功
✅　レビュー承認
✅　CI成功
⚠️　外部認証は実機で未確認
❓　mainにSquashマージしますか？
```

「はい」「マージして」「承認」など、明示的な許可を得るまでマージしない。

27. ユーザーがマージを承認しなかった場合

ユーザーの指示に従う。

想定される対応：

* 追加修正
* 追加テスト
* PRを保留
* PRをクローズ
* 作業を中止
* ブランチを残す
* worktreeを残す
* worktreeだけ削除する

勝手にPRやブランチを削除しない。

28. マージする

ユーザー承認後に実行する。

Squash mergeの例：

gh pr merge "$BRANCH" --squash --delete-branch

Merge commitの例：

gh pr merge "$BRANCH" --merge --delete-branch

Rebase mergeの例：

gh pr merge "$BRANCH" --rebase --delete-branch

マージ方式はリポジトリのルールまたはユーザー指示に従う。

マージ結果を確認する。

gh pr view "$BRANCH"

### マージ後の main への反映

並行作業では、各エージェントがマージ直後にメインリポジトリで次を実行する。作業ブランチや変更中のファイルを強制的に切り替えない。同期できなければ原因を確認してから予約する。

```sh
cd "$MAIN_REPO_ROOT" &&
  test "$(git branch --show-current)" = main &&
  git fetch origin --prune &&
  git merge --ff-only origin/main
```

第29節に従って未使用の作業先を片付ける。再起動・ビルドは個別に承認された操作だけを [bitty-restart](../skills/bitty-restart/SKILL.md) で予約し、受付結果を伝えてターンを終了する。第3.2節の個別検証と区別し、並行する各作業で直接実機ビルドを走らせない。例のうち該当する1行を使う。

```sh
node skills/bitty-restart/scripts/bitty-restart.mjs schedule main
node skills/bitty-restart/scripts/bitty-restart.mjs build ios
node skills/bitty-restart/scripts/bitty-restart.mjs build macos
node skills/bitty-restart/scripts/bitty-restart.mjs build both --restart
```

* 初回は予約対応版を main に同期し、承認後に `schedule main` で Runner を更新する。稼働中の Runner と main 側のスクリプトが両方とも対応してからビルドを予約する。
* `build` は main 専用。`ios` は実機インストールまで、`macos` は署名確認まで、`both` は両方。どの指定でも main の再起動を加える場合だけ `--restart` を付ける。再起動だけの予約はビルドを追加しない。
* 同じ Runner に追加された予約は OS ごとにまとめ、再起動は最後に1回だけ行う。全セッション終了から10秒後に直列実行し、途中でセッションが始まったら続きは再度10秒の待機後に実行する。別の worktree への切り替えとはまとめない。
* 最新版の基準はローカル main。Runner はリモートに接続しない。ビルド中の変更は `expo/`、対象 OS の `scripts/`、`scripts/worktree/bootstrap-local.sh` のコミット差分で判定し、Markdown と他 OS のネイティブディレクトリを除外する。iOS インストール直前にも確認し、変更のあった対象だけを再ビルドする。インストール開始後の変更は再インストールになる場合がある。
* `status` で予約内容を確認する。`cancel` は待機中の予約全体を取り消す。ビルド中・引き継ぎ中は取消不可。ビルドに失敗した場合は再起動せず、原因を解消してから再予約する。Runner が停止すると予約は失われる。
* 起動中に Runner の関連コードが更新されたら、古い起動の成功通知を抑え、再起動を予約し直す。引き継ぎ後の新たなアプリ変更は次の予約が必要。再接続後は `status` の `current` と `runningRevision` で起動元と起動時のコミットを確認できる。

29. worktreeを削除する

作業完了時は、エージェントがその作業の確認用に作成したスクリーンショットや録画などの一時ファイルを確認して削除する。
worktree外に保存したものやチャットで共有済みのものも対象とし、空になった作業専用の一時ディレクトリも削除する。
ユーザーの添付原本、他の作業のファイル、保存を依頼されたもの、納品物は削除しない。

マージ後、メインリポジトリで [bitty-restart](../skills/bitty-restart/SKILL.md) の状態を取得し、対象worktreeの実パスと照合する。

```sh
node skills/bitty-restart/scripts/bitty-restart.mjs status
```

* 稼働先や予約状況が不明な場合と、`state` が `waiting`、`building` または `starting` で `target` が対象worktreeの場合は、削除を保留する。既存の予約は取り消さない。
* 稼働先 `current` も予約・引き継ぎ先も対象外なら、再起動の提案やユーザーへの再確認をせず、削除手順に進む。
* `current` が対象worktreeなら、mainへの切り替えが必要。予約・引き継ぎがなければ下記のコマンドとリンクを提示する。承認後は第3.2節に従い `schedule main` で予約し、予約を伝えてターンを終了する。アプリの再ビルドが必要なら別途確認する。ユーザーから再起動成功の確認を得た後、状態を再確認する。

````md
❓　全セッションの終了後に[mainで再起動](/absolute/path/to/main/private_runner/restart-keep-token.sh)しますか？

```sh
cd /absolute/path/to/main
./private_runner/restart-keep-token.sh --mode full
```
````

削除手順

```sh
gh pr view "$PR_NUMBER" --json state,baseRefName,headRefName,headRefOid
git -C "$WORKTREE_PATH" status --short --branch --untracked-files=all
git -C "$WORKTREE_PATH" rev-parse HEAD
```

mainにマージ済みのPRと作業ブランチ名・先頭コミットが一致し、未コミット変更や未追跡ファイルがないことを確認する。相違があれば削除を止めて報告する。`git worktree remove --force` は使わない。

```sh
git worktree remove "$WORKTREE_PATH" && git branch -d "$BRANCH"
```

SquashやRebaseで `-d` が未マージと判定した場合に限り、ローカルブランチの先頭がマージ済みPRの `headRefOid` と引き続き一致することを再確認し、`git branch -D "$BRANCH"` で削除する。

空になった作業専用の親ディレクトリだけを片付け、`git worktree list` と `git branch --list "$BRANCH"` で削除結果を確認する。

30. 中断と再開

ユーザー回答や権限承認待ちで中断する場合、worktreeとブランチは残す。

中断時は完了した作業、停止理由、再開に必要な判断を伝える。PRやworktreeのリンクを添える。

```md
✅　[worktree](/absolute/path/to/worktree)の修正をコミット済み
⚠️　認証エラーでpushが停止
❓　GitHubに再ログインできますか？
```

再開時は最初に状態を確認する。

git -C "$WORKTREE_PATH" status
git -C "$WORKTREE_PATH" branch --show-current
git -C "$WORKTREE_PATH" log --oneline -5

31. 失敗時の扱い

テストが失敗した場合

* 原因を調査する
* 今回の変更による失敗か確認する
* 修正可能なら修正する
* 既存不具合なら明記する
* 解決できない場合は BLOCKED として報告する

pushに失敗した場合

* 認証エラー
* 権限不足
* リモート更新との競合
* ブランチ保護
* ネットワークエラー

原因を報告し、無断で強制pushしない。

PR作成に失敗した場合

コミットとpushが完了していることを確認し、エラー内容を報告する。

マージに失敗した場合

* CI失敗
* レビュー未承認
* コンフリクト
* ブランチ保護
* 権限不足

原因を解消するまでマージ済みとして扱わない。

32. 禁止事項

* 複数のサブエージェントに同じworktreeを同時編集させない
* メインリポジトリで直接修正しない
* 異なるタスクを同じブランチに混ぜない
* 不明な仕様を勝手に決めない
* ユーザー回答待ちの状態で作業を進めない
* 権限承認を迂回しない
* ユーザーデータを無断で変更・削除しない
* 新しい依存関係を無断で追加しない
* テスト未実行を隠さない
* テスト失敗を無視しない
* レビュー前にマージしない
* ユーザー承認前にマージしない
* mainへ直接pushしない
* 理由なく強制pushしない
* 未コミット変更があるworktreeを強制削除しない
* PR作成をマージ承認と解釈しない
* サブエージェントにmainへの直接マージを許可しない

33. ユーザー確認を省略できる範囲

次の操作は、事前にユーザーから包括的な許可がある場合、個別確認を省略できる。

* worktree作成
* 作業ブランチ作成
* コード修正
* テスト実行
* formatter実行
* lint実行
* 型チェック実行
* コミット
* 作業ブランチへのpush
* Pull Request作成
* レビューサブエージェントの起動

ただし、次は包括許可があっても原則として個別確認する。

* mainへのマージ
* 強制push
* データ削除（第29節のマージ済みworktreeとローカル作業ブランチの片付けを除く）
* DBの破壊的変更
* 本番環境への変更
* 課金が発生する操作
* 秘密情報へのアクセス
* 大規模な仕様変更
* リポジトリ外への重大な変更

34. 推奨する標準運用

通常は次の範囲を自動化する。

worktree作成
→ 実装
→ テスト
→ ユーザー検証用コマンド提示
→ コミット
→ push
→ PR作成
→ レビュー
→ CI確認

ここで停止し、ユーザーへ結果を報告する。

ユーザー承認
→ マージ
→ cleanup

つまり、標準の停止地点はマージ直前とする。

ただし、作業途中で不明点や権限要求が発生した場合は、その時点でも停止する。

35. 最終完了報告

変更点と理由、確認結果、マージと後片付けの結果を短く伝える。未確認事項、制限、残る課題があれば明記する。変更ファイルやコミットなどの詳細はPRへのリンクから参照できるようにする。

```md
✅　入力ミスを送信前に検出するよう修正
✅　関連テスト12件成功
✅　レビュー承認
✅　CI成功
✅　[PR #123](https://github.com/belcrod5/Bitty/pull/123) をmainにマージ
✅　worktreeとローカル・リモートの作業ブランチを削除
⚠️　外部認証は実機で未確認
```

36. 運用原則の要約

不明なら質問する
権限が必要なら承認を求める
実装担当とレビュー担当を分ける
ユーザーとの会話は親エージェントに集約する
PR作成までは自動化できる
マージ前には必ずユーザーへ確認する
マージ後にworktreeを削除する
