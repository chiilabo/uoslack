# Slack API の取得結果例

接続確認コマンドが表示した Emacs Lisp の連想リストを匿名化した例。識別子と時刻はプレースホルダー、本文はテスト用の文字列。空のリストや偽の値は、表示上 `(has_more)` のように見えることがある。

## チャンネル一覧

`users.conversations` の取得結果から、非公開チャンネル1件とページ情報を抜粋した。以下の例ではチャンネル配列などの外側の構造を省略している。

```elisp
((id . "CHANNEL_ID") (created . 0) (creator . "USER_ID")
 (is_org_shared) (is_im) (context_team_id . "TEAM_ID")
 (updated . 0) (name . "CHANNEL_NAME")
 (name_normalized . "channel_name") (is_channel . t) (is_group) (is_mpim)
 (is_private . t) (is_archived) (is_general) (is_shared)
 (is_ext_shared) (unlinked . 0) (is_pending_ext_shared)
 (pending_shared) (parent_conversation . :null)
 (purpose (value . "") (creator . "") (last_set . 0))
 (topic (value . "") (creator . "") (last_set . 0))
 (shared_team_ids "TEAM_ID") (pending_connected_team_ids)
 (properties))

(response_metadata (next_cursor . ""))
```

## チャンネル履歴

`conversations.history` の例。通常の親投稿に加え、`channel_join` のようなシステムメッセージも `messages` に含まれる。

```elisp
((ok . t)
 (messages
  ((user . "USER_ID") (type . "message") (ts . "TIMESTAMP")
   (client_msg_id . "CLIENT_MSG_ID")
   (text . "hello") (team . "TEAM_ID")
   (thread_ts . "TIMESTAMP") (reply_count . 1)
   (reply_users_count . 1) (latest_reply . "TIMESTAMP")
   (reply_users "USER_ID") (is_locked) (subscribed . t)
   (last_read . "TIMESTAMP")
   (blocks
    ((type . "rich_text") (block_id . "BLOCK_ID")
     (elements
      ((type . "rich_text_section")
       (elements ((type . "text") (text . "hello"))))))))
  ((subtype . "channel_join") (user . "USER_ID")
   (text . "<@USER_ID>さんがチャンネルに参加しました")
   (type . "message") (ts . "TIMESTAMP")))
 (has_more) (pin_count . 0) (channel_actions_ts . :null)
 (channel_actions_count . 0))
```

## スレッド

`conversations.replies` の例。`messages` に親投稿と返信が入る。匿名化により `ts` と `thread_ts` の値はどちらも `TIMESTAMP` と表示している。テストで親投稿と返信を区別する場合は、別々の架空の `ts` を割り当てる。

```elisp
((ok . t)
 (messages
  ((user . "USER_ID") (type . "message") (ts . "TIMESTAMP")
   (client_msg_id . "CLIENT_MSG_ID")
   (text . "hello") (team . "TEAM_ID")
   (thread_ts . "TIMESTAMP") (reply_count . 1)
   (reply_users_count . 1) (latest_reply . "TIMESTAMP")
   (reply_users "USER_ID") (is_locked) (subscribed . t)
   (last_read . "TIMESTAMP")
   (blocks
    ((type . "rich_text") (block_id . "BLOCK_ID")
     (elements
      ((type . "rich_text_section")
       (elements ((type . "text") (text . "hello"))))))))
  ((user . "USER_ID") (type . "message") (ts . "TIMESTAMP")
   (client_msg_id . "CLIENT_MSG_ID")
   (text . "返信テスト") (team . "TEAM_ID")
   (thread_ts . "TIMESTAMP") (parent_user_id . "USER_ID")
   (blocks
    ((type . "rich_text") (block_id . "BLOCK_ID")
     (elements
      ((type . "rich_text_section")
       (elements ((type . "text") (text . "返信テスト")))))))))
 (has_more))
```
