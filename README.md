# app-slack

Emacs で Slack のチャンネルやスレッドを読み、自分の Slack アカウントで投稿・編集・返信できる Emacs Lisp パッケージです。

現在の開発版は **0.1.1** です。macOS と Emacs 30.2 で開発・検証しています。チャンネル内検索と前回位置の復元は実装済みで、Slack 実環境での確認が残っています。画像添付と ✅ リアクションは実装予定です。

## セットアップ

1. このリポジトリのソースを取得します。[Slack のアプリ管理画面](https://api.slack.com/apps) で **Create New App → From an app manifest** を選び、対象のワークスペースを指定します。
2. **YAML** タブに [manifest.yaml](manifest.yaml) を貼り付けてアプリを作成します。**OAuth & Permissions** からワークスペースにインストールし、自分のユーザーで認可します。
3. **User OAuth Token** を取得し、以下の手順で Emacs の `auth-source` に登録します。

以前のマニフェストでインストール済みの場合は、更新版を Slack アプリに反映して再インストールし、検索用の `search:read` を認可してください。[Slack の接続確認手順](docs/connection-check.md)

### ユーザー OAuth トークンを auth-source に登録する

Emacs で `C-x C-f ~/.authinfo.gpg RET` を入力し、次の1行を追記します。`xoxp-example` だけを取得したトークンに置き換え、`C-x C-s` で保存します。暗号化の入力を求められた場合は、使用する鍵またはパスフレーズを指定します。

```text
machine slack.com login app-slack password xoxp-example
```

`slack.com` と `app-slack` は、このパッケージが登録を探すときに使う固定値です。`auth-sources` をカスタマイズしている場合は、登録先のファイルをその一覧に含めます。トークンの登録や更新が反映されない場合は、パッケージの読み込み後に `M-x auth-source-forget-all-cached` を実行します。[Emacs の auth-source マニュアル](https://doc.emacsen.de/auth/help-for-users.html)

### Emacs で起動する

1. `M-x load-file` でリポジトリ直下の `app-slack.el` を読み込みます。
2. 初回は `M-x app-slack-check-auth` を実行し、自分の Slack ユーザーと対象のワークスペースが表示されることを確認します。
3. `M-x app-slack` で Slack を開きます。

## チャンネルとスレッドを読む

一覧、チャンネル履歴、スレッドを同じウィンドウで切り替えます。

| キー | 操作 |
| --- | --- |
| `RET` | 選択したチャンネルの履歴、または投稿のスレッドを開く |
| `n` / `p` | 次／前の項目へ移動 |
| `q` | 前の画面の選択位置へ戻る。一覧では Slack を閉じる |
| `g` | 現在の画面を更新 |
| `o` | 次のページを追加 |
| `d` | チャンネル履歴で日付を `YYYY-MM-DD` 形式で指定する |
| `s` | 現在のチャンネルの親投稿とスレッド返信を検索する |

日付指定は Emacs のローカル時刻で判定し、チャンネル履歴は新しい投稿から表示します。検索結果の `RET` は、親投稿を特定できる場合は Emacs 内でスレッドを開き、それ以外の場合は Slack の投稿リンクを開きます。

次回起動時は、最後に閲覧できたチャンネルと、開いていたスレッドを復元します。Emacs の `user-emacs-directory` にある `app-slack-position.json` に、チャンネル ID とスレッドの親投稿のタイムスタンプを保存します。

## 投稿・編集・返信する

| キー | 操作 |
| --- | --- |
| `c` | 現在のチャンネルに新規投稿する |
| `e` | 選択した自分の投稿を編集する |
| `r` | 選択した親投稿、または開いているスレッドに返信する |
| `C-x C-s` | 新規投稿・返信を送信する。編集中は元の投稿を更新する |
| `C-x C-k` | 作成バッファの内容を確認付きで破棄する |

作成バッファ上部の読み取り専用欄に宛先を表示します。返信時は親投稿、編集時は編集前の本文も参照できます。送信に失敗した場合は編集中の本文が残ります。送信結果が不明な場合は、再送前に Slack を確認してください。

`C-x C-s` は既定で確認なしで送信します。送信前に確認したい場合は `M-x customize-option RET app-slack-confirm-send RET` で設定をオンにします。

## 表示を調整する

各投稿の見出しは `## ` で始まり、日時や投稿者の後ろに、表示中のウィンドウの右端まで収まる数の `=` を並べます。日付、時刻、投稿者、`=` はテーマの `font-lock-function-name-face` の色で、日付と投稿者は太字で表示します。現在の項目、返信件数、検索の一致箇所も区別します。スレッドには親投稿のラベルと区切り線があり、作成バッファでは背景色で参照欄と入力欄を見分けられます。個別の色は `M-x customize-group RET app-slack RET` で調整できます。

## 開発

[仕様](docs/spec.md) · [初回実装計画](docs/implementation-plan.md) · [接続確認と ERT](docs/connection-check.md) · [開発ログ](docs/dev-log.md)

開発の節目では GitHub Releases にバージョンを残し、完成後は MELPA での配布を目指します。
