# uoslack

A minimal Slack client for Emacs that uses a **User OAuth Token**. Read channels and threads, and post, reply, or edit as yourself.

The client connects to the Slack Web API with a token issued when you authorize a Slack app in your workspace. The existing `emacs-slack` project documents using a session token and cookies from a signed-in Slack client or Chrome. [emacs-slack authentication guide](https://github.com/emacs-slack/emacs-slack#how-to-get-token-and-cookie)

The current development version is **0.1.1**. Development and testing use macOS with Emacs 30.2.

## Preview

Run `M-x uoslack` to open the channel list. Channel history and threads open in the same window. Press `q` to return to the item you were viewing.

```text
# team-notes / Thread

## 2026-12-12 10:14  U01EXAMPLE  Parent message ================
I've outlined the changes for the next update.

## 2026-12-12 10:22  U02EXAMPLE ================================
Looks good. I'll add the setup instructions.
```

## Installation

### From the ZIP or a standalone file

1. Download the ZIP and extract `uoslack.el`, or download `uoslack.el` directly from the [download page](https://app.chiilabo.jp/uoslack/#downloads). If you download the standalone file, get [manifest.yaml](manifest.yaml) separately for the Slack app setup.
2. Put `uoslack.el` in the `lisp/` subdirectory of `user-emacs-directory`, for example `~/.emacs.d/lisp/uoslack.el`. Create the `lisp/` directory if needed. To see which directory your Emacs uses, evaluate `M-: user-emacs-directory RET`.
3. Add these lines to your `init.el`. Restart Emacs, or evaluate the two lines to load the package in your current session.

```elisp
(add-to-list 'load-path (expand-file-name "lisp" user-emacs-directory))
(require 'uoslack)
```

Continue to [Configuration](#configuration) to set up the Slack app and store your token, then run `M-x uoslack`.

### From a Git checkout

This example clones the repository to `~/src/uoslack`.

```sh
git clone https://github.com/chiilabo/uoslack.git ~/src/uoslack
```

To load the package when Emacs starts, add this to your init file. Adjust the path if you cloned it elsewhere.

```elisp
(add-to-list 'load-path (expand-file-name "~/src/uoslack"))
(require 'uoslack)
```

To try either installation without editing `init.el`, use `M-x load-file` and select your downloaded or cloned `uoslack.el`.

## Configuration

### Get a Slack User OAuth Token

1. In the [Slack app dashboard](https://api.slack.com/apps), select **Create New App → From an app manifest** and choose your workspace.
2. Paste [manifest.yaml](manifest.yaml) into the **YAML** tab and create the app.
3. Open **OAuth & Permissions**, install the app to the workspace, and authorize it as yourself. Copy the **User OAuth Token** from that screen.

If you installed the app using an earlier manifest, apply the updated manifest in **App Manifest** and reinstall the app to grant `search:read`. [Connection checks (Japanese)](docs/connection-check.md)

### Store the token with auth-source

Open `~/.authinfo.gpg` in Emacs with `C-x C-f ~/.authinfo.gpg RET`. Add this line, replace `xoxp-example` with your token, and save with `C-x C-s`. If Emacs prompts for encryption settings, select your key or passphrase.

```text
machine slack.com login uoslack password xoxp-example
```

The package looks for the literal values `slack.com` and `uoslack`. If you customize `auth-sources`, make sure it includes the file you edited. [Emacs auth-source manual](https://doc.emacsen.de/auth/help-for-users.html)

### Upgrade from app-slack

Replace `app-slack.el` with `uoslack.el`, update your init file to use `(require 'uoslack)`, and run `M-x uoslack`. Update any key bindings or custom settings that use the old `app-slack-` prefix. An existing `auth-source` entry with `login app-slack` and a saved `app-slack-position.json` are read when the corresponding uoslack entries are absent.

## Usage

On your first run, use `M-x uoslack-check-auth` to verify your Slack user and workspace. Then run `M-x uoslack`.

### Read channels and threads

| Key | Action |
| --- | --- |
| `RET` | Open the selected channel or message thread |
| `n` / `p` | Move to the next or previous item |
| `q` | Return to the previous view and selection. Quit from the channel list |
| `g` | Refresh the current view |
| `o` | Load the next page |
| `d` | Show messages for a date in `YYYY-MM-DD` format |
| `s` | Search messages and thread replies in the current channel |

Date filtering uses Emacs’s local time zone. Channel history shows the newest messages first. In search results, `RET` opens the thread in Emacs when the parent message can be identified. Otherwise, it opens the Slack message link.

On startup, the package restores the last channel you viewed and any thread you had open. It stores the channel ID and parent message timestamp in `uoslack-position.json` under `user-emacs-directory`.

### Post, edit, and reply

| Key | Action |
| --- | --- |
| `c` | Compose a post in the current channel |
| `e` | Edit a selected message you posted |
| `r` | Reply to the selected parent message or the open thread |
| `C-x C-s` | Send the draft or save edits to the original message |
| `C-x C-k` | Discard the draft after confirmation |

The compose buffer shows the destination in a read-only area. For replies, it also shows the parent message. For edits, it shows the original text. If sending fails, your draft remains in the buffer. If the result is unclear, check Slack before retrying.

### Customization

- Pressing `C-x C-s` sends immediately by default. To enable confirmation, run `M-x customize-option RET uoslack-confirm-send RET`.
- Message dates, times, authors, and heading dividers use theme colors. To adjust them, run `M-x customize-group RET uoslack RET`.

## Troubleshooting

- **A new or updated token is ignored.** Run `M-x auth-source-forget-all-cached` and try `M-x uoslack-check-auth` again.
- **Slack returns `missing_scope`.** Compare the app’s user scopes with [manifest.yaml](manifest.yaml). Reinstall the Slack app after changing its scopes.
- **You want to check an individual Slack API operation.** The [connection checks (Japanese)](docs/connection-check.md) cover authentication, channel discovery, history, and thread retrieval.

## Development

Search within a channel and restoration of the last viewed channel or thread have been verified in a live Slack workspace. Image attachments and reactions are planned.

[Specification](docs/spec.md) · [Implementation plan](docs/implementation-plan.md) · [Running ERT](docs/connection-check.md#ローカルテスト) · [Development log](docs/dev-log.md) (Japanese)

GitHub Releases are planned for development milestones. MELPA distribution is planned after the package is complete. [MIT License](LICENSE)

## Acknowledgements

uoslack was inspired by [emacs-slack](https://github.com/emacs-slack/emacs-slack). Many thanks to its developers and contributors.
