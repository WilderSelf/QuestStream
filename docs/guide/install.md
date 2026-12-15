# 1. Install

[← Guide](README.md) · Next: [First launch →](first-launch.md)

Download the file for your system from the
[latest release](https://github.com/WilderSelf/QuestStream/releases/latest).

| System | File |
|---|---|
| Windows 10 or 11 (64-bit) | `QuestStream-<version>-Setup.exe` |
| Linux (x86_64) | `QuestStream-<version>-x86_64.AppImage` |

Each download contains the tools that QuestStream needs (yt-dlp, ffmpeg, ffprobe and deno).
You do not need to install them.

macOS is not supported yet.

## Windows

1. Open `QuestStream-<version>-Setup.exe`.
2. The installer is not signed. Windows SmartScreen can show **Windows protected your PC**.
   Select **More info**, then select **Run anyway**.
3. Select an install folder and complete the installer.
4. Start QuestStream from the Start menu.

## Linux

1. Make the file executable:

   ```bash
   chmod +x QuestStream-*.AppImage
   ```

2. Start it:

   ```bash
   ./QuestStream-*.AppImage
   ```

   If your system does not have FUSE, use
   `./QuestStream-*.AppImage --appimage-extract-and-run`.

3. On the first launch, QuestStream asks to add itself to your applications menu.
   Select **Add to applications menu** if you want a menu entry.

A Flatpak build is also available. See [PACKAGING.md](../../PACKAGING.md).

## Updates

QuestStream checks GitHub Releases for a new version and downloads it in the background.
When the download is complete, a banner shows **Restart to update**. If you do not restart,
the update installs when you close QuestStream.

## Where your data is

QuestStream keeps your library, scenes, imported audio and settings on your computer only.
There is no account and no cloud.

| System | Folder |
|---|---|
| Windows | `%APPDATA%\QuestStream` |
| Linux (AppImage) | `~/.config/QuestStream` |
| Linux (Flatpak) | `~/.var/app/io.github.WilderSelf.QuestStream` |
