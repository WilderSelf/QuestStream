# 8. Settings

[← Phone and Stream Deck remote](remote.md) · Next: [Troubleshooting →](troubleshooting.md)

Select the gear icon in the top right to open **Settings**. It has five tabs.

| Tab | What it controls |
|---|---|
| **General** | The Discord bot token. See [Play into Discord](discord.md). |
| **Display** | Theme, interface size and text size. |
| **Audio** | The speakers or headphones for local playback. |
| **Remote** | The phone and Stream Deck remote. See [Remote](remote.md). |
| **Advanced** | The playback tools (yt-dlp, ffmpeg, ffprobe) and YouTube cookies. |

## Display

<img src="../images/settings-display.png" alt="Settings, Display tab, with three themes and size options" width="640">

- **Theme**: Select **Nord Refined**, **Torchlit** or **Daylight**. To add your own theme,
  select **Open themes folder**, put a `.css` file in it and select **Reload**.
- **Interface size**: Makes all controls, text and spaces larger or smaller.
  Use it if you read the screen from across the table.
- **Text size**: Makes only the text larger or smaller.

## Audio

<img src="../images/settings-audio.png" alt="Settings, Audio tab, with the Local output device list" width="640">

**Local output device** selects the speakers or headphones for local playback.
It does not change what Discord hears.

## Advanced

<img src="../images/settings-advanced.png" alt="Settings, Advanced tab, with the tool status and the Update yt-dlp button" width="640">

- **Playback tools** shows where each tool comes from and if it works (a green dot).
- **Update yt-dlp** downloads the newest yt-dlp. Use it when links stop playing.
  See [Troubleshooting](troubleshooting.md).
- **YouTube cookies** lets yt-dlp use your browser sign-in when YouTube asks
  "confirm you're not a bot". Select **Cookies file** or **From browser**.
