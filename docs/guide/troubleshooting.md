# 9. Troubleshooting

[← Settings](settings.md) · [Guide home](README.md)

## A link does not play (HTTP 403)

You see: **Couldn't play this track: YouTube blocked the download (HTTP 403)**.

This usually means yt-dlp, the helper program that fetches audio from links, is out of date.

1. Open **Settings** → **General**.
2. Under **Playback tools**, click **Update yt-dlp**.
3. Wait for the message **yt-dlp updated to …**, then play the track again.

To stop this from happening again, turn on **Update yt-dlp automatically** in the same place.
See [Keep yt-dlp up to date](settings.md#keep-yt-dlp-up-to-date).

If the error comes back after an update, set up YouTube cookies (next section).

## YouTube asks you to confirm you are not a bot

1. Open **Settings** → **Advanced**.
2. Under **YouTube cookies**, pick one:
   - **From browser**: yt-dlp reads the cookies straight from your web browser. This is the
     easiest choice. It does not work in the Flatpak version.
   - **Cookies file**: use a browser add-on to save your YouTube cookies as a `cookies.txt` file,
     then pick that file. This works everywhere.

## Windows says "Windows protected your PC"

This is expected. The installer is not signed yet. Click **More info**, then **Run anyway**.

## The AppImage does not start on Linux

- Make sure you allowed it to run as a program. See [Install on Linux](install.md#install-on-linux).
- If a terminal message mentions **FUSE**, start it with
  `./QuestStream-*.AppImage --appimage-extract-and-run`.

## I hear nothing

- Check that the headphones icon next to **Local** in the player bar is not muted.
  QuestStream mutes it when it joins a Discord voice channel.
- Check that the **Local** slider is not all the way down.
- Open **Settings** → **Audio** and pick the right speakers or headphones.
- If you play into Discord, check that the bot is in the voice channel and has the **Speak**
  permission.

## Players in Discord hear nothing

- Check that you clicked **Join** in the top bar and the bot shows in the voice channel.
- Check that the **Discord** slider in the player bar is not all the way down.
- In Discord, check that the bot is not muted by the server.

## An audio file stopped working

QuestStream keeps its own copy of every audio file you import, so moving or deleting the
original does not matter. If you deleted the QuestStream data folder, import the file again.
See [Where your data is](install.md#where-your-data-is).

## Something else

Open an issue on [GitHub](https://github.com/WilderSelf/QuestStream/issues). Tell us your
system (Windows or Linux), your QuestStream version and the steps that cause the problem.
You need a free GitHub account to do this.
