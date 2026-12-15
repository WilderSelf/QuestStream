# 9. Troubleshooting

[← Settings](settings.md) · [Guide home](README.md)

## A link does not play (HTTP 403)

QuestStream shows **Couldn't play this track: YouTube blocked the download (HTTP 403)**.

YouTube changes often, and an old yt-dlp then stops working. To fix it:

1. Open **Settings** → **Advanced**.
2. Select **Update yt-dlp**.
3. Wait for the message **yt-dlp updated to …**, then play the track again.

If the error continues, set up **YouTube cookies** on the same tab.

## YouTube asks "confirm you're not a bot"

1. Open **Settings** → **Advanced**.
2. Under **YouTube cookies**, select one option:
   - **From browser**: yt-dlp reads the cookies from your browser. This works only outside the Flatpak.
   - **Cookies file**: Export a `cookies.txt` file from your browser, then select it. This works everywhere.

## Windows shows "Windows protected your PC"

The installer is not signed. Select **More info**, then **Run anyway**.

## The AppImage does not start on Linux

- Make sure the file is executable: `chmod +x QuestStream-*.AppImage`.
- If you see an error about FUSE, start it with
  `./QuestStream-*.AppImage --appimage-extract-and-run`.

## I hear nothing

- Make sure **Monitor** in the transport bar is on.
- Check the two volume sliders in the transport bar.
- Open **Settings** → **Audio** and select the correct output device.
- If you stream into Discord, make sure the bot is in the voice channel and has the **Speak** permission.

## A local file does not play after I moved it

QuestStream copies local files into its own folder when you import them, so a move does not
affect them. If you deleted the QuestStream data folder, import the files again.
See [Where your data is](install.md#where-your-data-is).

## Report a problem

Open an issue on [GitHub](https://github.com/WilderSelf/QuestStream/issues).
Tell us your system, your QuestStream version and the steps that cause the problem.
