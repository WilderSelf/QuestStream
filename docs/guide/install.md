# 1. Install

[← Guide](README.md) · Next: [First launch →](first-launch.md)

QuestStream is free. You download one file, open it, and you are ready to go.
You do not need a GitHub account.

## Download

Click the link for your computer. Your browser saves the file to your **Downloads** folder.

| System | Download | Notes |
|---|---|---|
| Windows 10 or 11 (64-bit) | [QuestStream for Windows](https://github.com/WilderSelf/QuestStream/releases/download/v0.7.0/QuestStream-0.7.0-Setup.exe) (about 230 MB) | The installer is not signed yet, so Windows warns you before it runs. This is expected. Click **More info**, then **Run anyway**. |
| Linux (64-bit, x86_64) | [QuestStream for Linux](https://github.com/WilderSelf/QuestStream/releases/download/v0.7.0/QuestStream-0.7.0-x86_64.AppImage) (about 210 MB) | An AppImage: one file that runs without an install. You must allow it to run once (see below). |
| macOS | Not available yet | |

Want an older version or the release notes? Open the
[releases page](https://github.com/WilderSelf/QuestStream/releases). Each version lists its files
under **Assets** at the bottom of its section.

Both downloads include the helper tools that QuestStream uses to play audio:
**yt-dlp** (it fetches audio from links such as YouTube) and **ffmpeg** (it decodes audio files).
You do not need to install anything else.

## Install on Windows

1. Open your **Downloads** folder and double-click `QuestStream-0.7.0-Setup.exe`.
2. Windows may show a blue box that says **Windows protected your PC**.
   This shows because the installer does not have a paid code-signing certificate yet.
   Click **More info**, then click **Run anyway**.
3. Follow the installer steps. The default choices are fine. Click **Install**.
4. When it finishes, start QuestStream from the **Start** menu.

## Install on Linux

An AppImage is a single file that contains the whole app. Linux will not run a downloaded file
until you mark it as a program. You do this one time.

**With your file manager:**

1. Open your **Downloads** folder.
2. Right-click `QuestStream-0.7.0-x86_64.AppImage` and open **Properties**.
3. Turn on **Allow executing file as program** (on some desktops it is called **Is executable**).
4. Close the window and double-click the file to start QuestStream.

**With a terminal:**

```bash
cd ~/Downloads
chmod +x QuestStream-*.AppImage
./QuestStream-*.AppImage
```

If QuestStream does not start and the terminal mentions **FUSE**, your system is missing a small
library that AppImages use. Start it this way instead:

```bash
./QuestStream-*.AppImage --appimage-extract-and-run
```

On the first launch, QuestStream offers to add itself to your applications menu.
Click **Add to applications menu** to find it there later.

A Flatpak version is also available for advanced users. See [PACKAGING.md](../../PACKAGING.md).

## Updates

You only install QuestStream once. After that it updates itself:

1. When a new version comes out, QuestStream downloads it in the background.
2. A banner says the update is ready. Click **Restart to update**.
3. If you do not restart, the update installs the next time you close QuestStream.

QuestStream also checks for new versions of yt-dlp. See
[Keep yt-dlp up to date](settings.md#keep-yt-dlp-up-to-date).

## Where your data is

Your library, scenes, imported audio and settings stay on your computer.
There is no account and no cloud.

| System | Folder |
|---|---|
| Windows | `%APPDATA%\QuestStream` (paste this into the File Explorer address bar) |
| Linux (AppImage) | `~/.config/QuestStream` |
| Linux (Flatpak) | `~/.var/app/io.github.WilderSelf.QuestStream` |
