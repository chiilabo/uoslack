# Slack への接続確認

## Slack アプリの設定

1. [Slack のアプリ管理画面](https://api.slack.com/apps) で **Create New App → From an app manifest** を選び、テスト用チャンネルがあるワークスペースを選択する。
2. **YAML** タブに [manifest.yaml](../manifest.yaml) の内容を貼り付けてアプリを作成する。マニフェストには初回リリースで使うユーザースコープが含まれる。
3. **OAuth & Permissions** からワークスペースにインストールして自分のユーザーで認可し、同じ画面で **User OAuth Token** を取得する。既存アプリの **App Manifest** で権限を追加した場合は再インストールする。[Slack のマニフェスト仕様](https://docs.slack.dev/reference/app-manifest/)

| 操作 | ユーザースコープ |
| --- | --- |
| 参加している公開・非公開チャンネルの一覧 | `channels:read`、`groups:read` |
| 公開・非公開チャンネルの履歴とスレッド | `channels:history`、`groups:history` |
| 投稿・編集・返信 | `chat:write` |
| スレッド返信への画像添付 | `files:write` |
| 親投稿への ✅ | `reactions:write` |
| チャンネル内の親投稿・スレッド返信の検索 | `search:read` |

取得したトークンを [README の登録手順](../README.md#ユーザー-oauth-トークンを-auth-source-に登録する) に沿って `auth-source` に登録する。

## Emacs での確認

`M-x load-file` でリポジトリ直下の `app-slack.el` を開き、次の順で実行する。

1. `M-x app-slack-check-auth` で、認可したワークスペースと本人のユーザー情報が返ることを確認する。
2. `M-x app-slack-check-channels` で参加チャンネル一覧を取得し、非公開テストチャンネルが含まれることを確認する。初回のカーソル欄は空欄にする。続きがある場合は `response_metadata` の `next_cursor` を使う。
3. `M-x app-slack-check-history` にテストチャンネルの ID を渡す。次に `M-x app-slack-check-thread` に同じチャンネル ID と親投稿の `ts` を渡し、親投稿と返信が返ることを確認する。
4. `M-x app-slack-check-write` に同じテストチャンネルの ID を渡す。確認を承認すると、日本語と絵文字を含むテスト投稿を1件作成し、その投稿を編集する。Slack 上で本人名義と編集後の本文を確認する。応答が得られなかった場合は、再実行する前に Slack 上の投稿を確認する。

結果には非公開のチャンネル情報や本文が含まれる。確認は Emacs の結果バッファ内で行い、共有する記録には成功・失敗とエラーコードだけを残す。

## ローカルテスト

```sh
emacs -Q --batch -L . -l tests/app-slack-test.el -f ert-run-tests-batch-and-exit
emacs -Q --batch -L . --eval '(setq byte-compile-error-on-warn t)' -f batch-byte-compile app-slack.el
```
