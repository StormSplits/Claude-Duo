<p align="center">
  <img src="design/banner.png" alt="Claude Duo: two desktop app windows showing the same chats, kept in sync" width="100%">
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

Claude Duo opens a **second copy of the app you already have installed**, with a separate sign-in, and mirrors Claude Code chats between the two.

- **Two accounts at once.** Your original app stays as it is. The second one has its own profile and login.
- **Live two-way mirroring.** A small background process checks for new chat lines every second and passes them on in both directions.
- **Chats stay visible.** Claude hides chats from outside the app after 48 hours without activity. Claude Duo keeps mirrored chats listed for 30 days, including chats you use in both apps.
- **No tokens used by mirroring.** It only copies local files and makes no network calls. Tokens are used only when you send a message, by the account you send it from.
- **Easy to tell apart.** The second app gets its own icon, taskbar button and tray icon.
- **No console window.** One EXE starts everything, and the mirror stops shortly after you close the second app.
- **The Claude app is not modified.** Nothing in its installation is patched or replaced.

## Requirements

- Windows, 64-bit (developed and tested on Windows 11)
- The [Claude desktop app](https://claude.ai/download), installed as a Windows app package
- [Node.js](https://nodejs.org) (tested with version 24)
- Two Claude accounts with access to Claude Code

## Getting started

1. Download [`Claude Duo.exe`](Claude%20Duo.exe) from this repository, or [build it yourself](#build-from-source).
2. Run it. A second Claude window opens.
3. Sign in to your second account in that window. You only do this once, until Claude itself ends the session.
4. Keep using your original Claude app as usual.

From then on, open the second app with `Claude Duo.exe`. You can pin it or make a shortcut to it.

The EXE is not code-signed, so Windows SmartScreen may show a warning the first time. If you would rather not run a prebuilt file, build it from source; it takes one command.

## How it works

```mermaid
flowchart LR
    subgraph first["Original app (account 1)"]
        A["~/.claude"]
    end
    subgraph second["Claude Duo (account 2)"]
        B["~/.claude-work"]
    end
    A <-->|"new chat lines, both ways"| M["mirror.mjs"]
    M <--> B
    L["Claude Duo.exe"] -->|starts and watches| M
    L -->|opens with its own profile| second
```

**The launcher** (`src/ClaudeDuo.cs`) finds the installed Claude app and starts it with a separate profile folder and Claude Code folder. It then sets the icon, taskbar identity and tray icon from outside, and restarts the mirror if it ever stops.

**The mirror** (`mirror.mjs`) copies Claude Code chat files between the two folders. The desktop app lists chats started in a terminal, so each copy is labelled as a terminal chat, and the other app shows it. The mirror also passes on which chats are currently running.

To keep quiet chats listed, the mirror adjusts the "last modified" time of their files. This applies to its own copies and, for chats used in both apps, to both files. The chat content is not changed, and the real time is put back after 30 days.

It is built to protect your chats:

- Only complete lines are copied, never half-written ones.
- If both apps write to the same chat at the same moment, mirroring stops for that chat and both versions are kept.
- If you delete an original that was never continued elsewhere, its copy is removed too. If it was continued in the other app, that version is kept.
- It recovers from restarts, power cuts and a lost records file.

### Where data is stored

| Folder | Contents |
| --- | --- |
| `%USERPROFILE%\.claude` | Your original Claude Code folder |
| `%USERPROFILE%\.claude-work` | The second app's Claude Code folder |
| `%APPDATA%\Claude-Work` | The second app's profile, including its sign-in |
| `%LOCALAPPDATA%\ClaudeDuo` | Mirror records and logs |

On first run, `settings.json` and `CLAUDE.md` are copied to the second folder. `skills`, `agents` and `commands` are linked, so a change to them applies to both apps.

## Privacy

Claude Duo has no telemetry, no server and no network code. Everything it reads and writes stays on your computer.

Mirroring does make chats from each account readable in the other app. If you continue a mirrored chat, its content is sent to Claude under the account you continue it with. If one account belongs to an employer or client, check that their rules allow this.

## Known limits

- Only Claude Code chats are mirrored, not regular Claude chats.
- Only the main chat is mirrored. Separate subagent logs are not.
- Chats idle for more than 30 days are still copied, but Claude may stop listing them until you use them again.
- While a chat is running in one app, the other shows it but won't let you take it over until it finishes.
- Every chat is stored twice, so it takes up twice the disk space.
- Avoid sending messages in the same chat from both apps at the same time.
- The tray icon's right-click menu, notifications and text inside the window still say "Claude".
- If a Claude update restarts the second app, close it and open it again with `Claude Duo.exe`.
- Claude Duo relies on how the desktop app currently stores and lists chats. A future update could break it.

## Build from source

The launcher is built with the C# compiler that ships with Windows, so there is nothing extra to install:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

Run the mirror's tests (they only use temporary folders, never your real chats):

```powershell
node test.mjs
```

### What's in the repository

| Path | Purpose |
| --- | --- |
| `Claude Duo.exe` | Ready-to-run launcher with the mirror embedded |
| `src/ClaudeDuo.cs` | Launcher source |
| `mirror.mjs` | Chat mirror, with no npm dependencies |
| `test.mjs` | Mirror tests |
| `build.ps1` | Builds the EXE |
| `design/` | Logo, icon and banner |

## Troubleshooting

- **"The Claude desktop app was not found"**: install or update the Claude desktop app, then try again.
- **Chats are not showing up**: check that Node.js is installed, then look in `%LOCALAPPDATA%\ClaudeDuo\mirror.log`. A line starting with `paused` names a chat that is no longer mirrored, and why.
- **A chat is missing from one app**: it may have been idle for more than 30 days. Send a message in it from the app that still lists it.
- **You replaced the EXE with a newer version**: quit the second app from its tray icon, wait about a minute, then open the new `Claude Duo.exe`. The old version keeps running until then.
- **The icon went back to Claude's**: close the second app and open it with `Claude Duo.exe`.

Logs contain folder names from your computer. Remove anything private before posting them in an issue.

## Uninstall

1. Quit the second app from its tray icon and wait about a minute.
2. **First** remove the links, so your original skills, agents and commands are not deleted with them. This removes only the links:

   ```powershell
   'skills','agents','commands' | ForEach-Object { cmd /c rmdir "$env:USERPROFILE\.claude-work\$_" }
   ```

3. Delete `%USERPROFILE%\.claude-work`, `%APPDATA%\Claude-Work` and `%LOCALAPPDATA%\ClaudeDuo`, then the EXE.

Mirrored copies already in your original `.claude` folder stay there.

## Contributing

Claude Duo is open source, and issues and pull requests are welcome. For changes to the mirror, please add a check to `test.mjs` and make sure all of them pass.

## License

Released under the [MIT License](LICENSE).
