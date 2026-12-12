# 初回実装計画

対象機能と操作は [初回仕様](spec.md) に従う。最初の節目は、Emacs とユーザー OAuth トークンで非公開チャンネルを読み、本人名義の投稿を作成・編集できることの実証とする。MCP 版で制約になった一覧取得と投稿済みメッセージの編集を、画面を作り込む前に確認する。

## 1. 接続と本人名義を確認する

- Slack アプリに設定するユーザースコープと、`auth-source` への登録手順を整理する。アプリの登録・認可はユーザーが行う。公開する設定例には架空の値だけを使う。
- Emacs 標準の `url.el` と `json.el` で非同期の呼び出しを実装し、`auth.test` で認可した本人とワークスペースを確認する。HTTP エラー、Slack の `ok: false`、429 と再試行可能時刻を区別して表示する。トークンや本文はログに含めない。
- `users.conversations` で参加チャンネル一覧、`conversations.history` と `conversations.replies` で履歴とスレッドを取得する。公開チャンネルには `channels:read` と `channels:history`、非公開チャンネルには `groups:read` と `groups:history` を使う。
- `chat:write` で非公開テストチャンネルに日本語と絵文字を含むテスト投稿を作成し、その投稿を編集する。自動生成の日報を編集できるかは、日報の投稿者情報と仕組みを確認し、必要ならテストチャンネルで同じ生成方法を再現して検証する。

この段階は、実際の一覧・履歴・スレッド取得と、Slack 画面での本人名義の投稿・編集を確認した時点で完了する。日報の自動生成を再現できない場合は、その編集可否を未検証として記録する。 [チャンネル一覧](https://docs.slack.dev/reference/methods/users.conversations/) · [履歴](https://docs.slack.dev/reference/methods/conversations.history/) · [スレッド](https://docs.slack.dev/reference/methods/conversations.replies/) · [投稿](https://docs.slack.dev/reference/methods/chat.postMessage/) · [編集](https://docs.slack.dev/reference/methods/chat.update/)

## 2. 閲覧の操作を作る

- チャンネル一覧、履歴、スレッドを同じウィンドウに表示する。`RET` で開き、`q` で元の選択位置へ戻る。`g` で表示中の内容を更新する。
- カーソルで履歴と返信の続きを取得する。日報の日付から親投稿を選び、同日に候補が複数ある場合は一覧から選べるようにする。投稿の照合と API 呼び出しに使う Slack の `ts` は文字列で保持する。
- 閲覧できたチャンネルとスレッドの識別子を Emacs のローカル設定領域に保存し、起動時に復元する。検索は `search.messages` を使い、現在のチャンネル ID と一致する結果を表示する。[Slack のメッセージ検索 API](https://docs.slack.dev/reference/methods/search.messages/)
- ERT でページ追加、日付の候補選択、カーソル位置の復元、別ビューへの移動後に返った応答の扱いを確認する。macOS の Emacs 30.2 で日本語の本文と、画面を半分程度にしたときの表示を確認する。

## 3. 投稿・編集・返信を作る

- 共通の作成バッファに、宛先と操作に対応する読み取り専用の参照欄を置く。返信では親投稿、編集では元の投稿を表示し、スレッド内の投稿を編集するときは親投稿も参照できるようにする。
- 作成開始時のチャンネルと対象の `ts` を保持する。`C-x C-s` で投稿・返信は `chat.postMessage`、編集は `chat.update` を呼ぶ。送信前の確認は `app-slack-confirm-send` で有効にできる。成功後は元のビューを更新する。失敗時は本文と宛先を保持し、結果が不明な送信は自動再試行を避ける。
- ERT で宛先の保持、親投稿への返信、自分の投稿だけを編集対象にすること、取り消し・失敗時の本文保持を確認する。実環境では、過去の日付の親投稿への返信まで試す。

## 4. 画像添付と ✅ を追加する

- `files:write` でアップロード URL を取得し、画像を転送してから `files.completeUploadExternal` で親投稿の `thread_ts` と返信本文を指定する。複数画像を選んだ場合はまとめて確定する。Slack 画面で本文と画像が同じスレッド返信に表示されることを確認する。
- 転送が途中で失敗した場合は、本文と添付選択を保持する。確定の応答が不明な場合はスレッドを更新して結果を確認できるようにする。
- `reactions:write` で親投稿に `white_check_mark` を付ける。付与済みの場合はその状態を表示する。架空の応答を使う ERT と、非公開テストチャンネルでの画像付き返信・✅ の実行で確認する。 [ファイル共有](https://docs.slack.dev/messaging/working-with-files/) · [アップロードの確定](https://docs.slack.dev/reference/methods/files.completeUploadExternal/) · [リアクション](https://docs.slack.dev/reference/methods/reactions.add/)

## 5. 初回リリースを確認する

- Emacs 30.2 で ERT とバイトコンパイルを実行する。非公開テストチャンネルで全操作を通し、実際の日報チャンネルでは既存の日報とスレッドの閲覧を確認する。
- README にソースからの導入、Slack アプリの設定、操作と検証コマンドを記載する。検証済みの節目を GitHub Releases に残し、MELPA 向けの登録作業はパッケージ完成後に行う。
