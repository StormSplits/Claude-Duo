<p align="center">
  <img src="design/banner.png" alt="Claude Duo: two desktop app windows showing the same chats" width="100%">
</p>

<h1 align="center">Claude Duo</h1>

<p align="center">
  Run two Claude desktop apps side by side on Windows, each with its own account, and see the same Claude Code chats in both.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-D97757" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64-1E1B4B" alt="Platform: Windows x64">
  <img src="https://img.shields.io/badge/npm%20dependencies-none-6b6894" alt="No npm dependencies">
</p>

> [!IMPORTANT]
> Claude Duo is an unofficial, community-made open-source project. It is not made, endorsed or supported by Anthropic. "Claude" is a trademark of Anthropic.

## What it does

The Claude desktop app keeps one account signed in at a time, and its Code tab lists chats per account. If you have a personal and a work account, you have to keep switching, and each one shows a different set of chats.

Claude Duo opens a **second copy of the app you already have installed**, with a separate sign-in, and lets both apps work from the same Claude Code folder.

- **Two accounts at once.** Your original app stays as it is. The second one has its own profile and login.
- **One set of chats.** Both apps use the same files in `.claude`, so there are no copies and nothing to sync.
- **Everything comes along.** Subagent logs, saved outputs, file history and project memory are shared too. If one account runs out of usage, you can carry on in the other.
- **Chats stay visible.** Claude hides chats from outside an app after 48 hours without activity. Claude Duo keeps them listed for 30 days.
- **No extra tokens in the background.** The helper makes no network calls. Tokens are used only when you send a message, by the account you send it from.
- **Easy to tell apart.** The second app gets its own icon, taskbar button and tray icon.
- **No console window.** One EXE starts everything, and the helper stops shortly after you close the second app.
- **The Claude app is not modified.** Nothing in its installation is patched or replaced.

## Requirements

- Windows, 64-bit (developed and tested on Windows 11)
- The [Claude desktop app](https://claude.ai/download), installed as a Windows app package
- [Node.js](https://nodejs.org) 20.12 or newer (tested with version 24)
- Two Claude accounts with access to Claude Code

## Getting started

1. Download [`Claude Duo.exe`](Claude%20Duo.exe) from this repository, or [build it yourself](#build-from-source).
2. Run it. A second Claude window opens.
3. Sign in to your second account in that window. You only do this once, until Claude itself ends the session.
4. Keep using your original Claude app as usual.

From then on, open the second app with `Claude Duo.exe`. You can pin it or make a shortcut to it.

### Carrying on with the other account

If one account runs out of usage in the middle of a task:

1. Let the current reply finish or stop it. Claude won't let the other app take over a chat that is still running.
2. Open the same chat in the other app's Code tab.
3. Send your next message there. It uses that account from then on.

### Windows warning

The EXE is not code-signed, so Windows SmartScreen may show a warning the first time. If you would rather not run a prebuilt file, build it from source; it takes one command.

## How it works

```mermaid
flowchart LR
    A["Original app (account 1)"] <--> S[("~/.claude: chats, logs, history, settings")]
    B["Claude Duo (account 2)"] <--> S
    L["Claude Duo.exe"] -->|opens with its own login| B
    L -->|starts and watches| H["helper.mjs"]
    H -->|keeps chats listed in both| S
```

**The launcher** (`src/ClaudeDuo.cs`) finds the installed Claude app and starts it with a separate profile folder, which holds its login. It then sets the icon, taskbar identity and tray icon from outside, and restarts the helper if it ever stops.

**The helper** (`helper.mjs`) makes sure both apps list every chat. Claude normally hides two kinds of chats:

- **Chats started in another desktop app.** Claude recognises them by the first `entrypoint` label in the chat file. The helper changes that one label to `cli`, in place and at the same length, so nothing else in the file moves.
- **Chats idle for over 48 hours.** The helper adjusts the "last modified" time of these files, and puts the real time back after 30 days.

It never changes what was said in a chat.

### Where data is stored

| Folder | Contents |
| --- | --- |
| `%USERPROFILE%\.claude` | Chats, logs, history, skills and settings, shared by both apps |
| `%APPDATA%\Claude-Work` | The second app's profile, including its sign-in |
| `%LOCALAPPDATA%\ClaudeDuo` | The helper's records and logs |
| `%USERPROFILE%\.claude-duo-backup` | Only after upgrading from version 1: a backup of both old chat folders |

### Upgrading from version 1

Version 1 kept a second folder, `.claude-work`, with copies of every chat. Quit the second app from its tray icon, wait about a minute, then open the new `Claude Duo.exe`. It backs up both folders, merges your chats into `.claude`, and then opens the app. If a file exists in two different versions, the main one is kept and the other stays in the backup. Once you have checked your chats, you can delete the backup folder.

## Privacy

Claude Duo has no telemetry and no server, and it makes no network connections. Everything it reads and writes stays on your computer.

Both accounts can read all Claude Code chats on this computer. If you continue a chat, its content is sent to Claude under the account you continue it with. If one account belongs to an employer or client, check that their rules allow this.

## Known limits

- Only Claude Code chats are shared, not regular Claude chats.
- There is one copy of each chat, so deleting it in one app can delete it for both.
- Settings, skills and project memory are shared. A change in one app applies to both.
- When you continue a chat with the other account, that account has to read the chat again, which uses some of its tokens.
- Chats idle for more than 30 days may not be listed in the app that didn't start them.
- Don't send messages in the same chat from both apps at the same time.
- The tray icon's right-click menu, notifications and text inside the window still say "Claude".
- If a Claude update restarts the second app, close it and open it again with `Claude Duo.exe`.
- Claude Duo relies on how the desktop app currently stores and lists chats. A future update could break it.

## Build from source

The launcher is built with the C# compiler that ships with Windows, so there is nothing extra to install:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

Run the helper's tests (they only use temporary folders, never your real chats):

```powershell
node test.mjs
```

### What's in the repository

| Path | Purpose |
| --- | --- |
| `Claude Duo.exe` | Ready-to-run launcher with the helper embedded |
| `src/ClaudeDuo.cs` | Launcher source |
| `helper.mjs` | Keeps chats listed in both apps, with no npm dependencies |
| `test.mjs` | Helper tests |
| `build.ps1` | Builds the EXE |
| `design/` | Logo, icon and banner |

## Troubleshooting

- **"The Claude desktop app was not found"**: install or update the Claude desktop app, then try again.
- **Chats are not showing up**: check that Node.js is installed, then look in `%LOCALAPPDATA%\ClaudeDuo\helper.log`. Chats idle for more than 30 days may not be listed.
- **You replaced the EXE with a newer version**: quit the second app from its tray icon, wait about a minute, then open the new `Claude Duo.exe`. The old version keeps running until then.
- **The icon went back to Claude's**: close the second app and open it with `Claude Duo.exe`.

Logs contain folder names from your computer. Remove anything private before posting them in an issue.

## Uninstall

1. Quit the second app from its tray icon and wait about a minute.
2. Delete `%APPDATA%\Claude-Work` and `%LOCALAPPDATA%\ClaudeDuo`, then the EXE. If you upgraded from version 1, you can also delete `%USERPROFILE%\.claude-duo-backup`.

Your chats stay in `.claude`. Don't delete that folder: your original Claude app uses it.

## Contributing

Claude Duo is open source, and issues and pull requests are welcome. For changes to the helper, please add a check to `test.mjs` and make sure all of them pass.

## License

Released under the [MIT License](LICENSE).
