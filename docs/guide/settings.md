# 8. Settings

[← Phone and Stream Deck remote](remote.md) · Next: [Troubleshooting →](troubleshooting.md)

Click the gear icon in the top right to open **Settings**. It has five tabs.

| Tab | What you set there |
|---|---|
| **General** | The Discord bot token, and the playback tools (including yt-dlp updates). |
| **Display** | Theme, interface size and text size. |
| **Audio** | Which speakers or headphones QuestStream plays through. |
| **Remote** | The phone and Stream Deck remote. See [Remote](remote.md). |
| **Advanced** | YouTube cookies, for when YouTube asks if you are a robot. |

## General

<img src="../images/settings-general.png" alt="Settings, General tab, with the Bot Token field and the Playback tools section" width="640">

- **Bot Token**: connects QuestStream to Discord. See [Play into Discord](discord.md).
- **Playback tools**: shows the helper programs QuestStream uses to play audio, and whether each
  one works (a green dot means it does). See the next section.

## Keep yt-dlp up to date

**yt-dlp** is the helper program that fetches audio from links such as YouTube.
Sites like YouTube change often, and an old yt-dlp can stop links from playing.
QuestStream checks for a new yt-dlp when it starts and once a day after that.

When a new version is out, a blue banner appears at the top of the window:

<img src="../images/ytdlp-banner.png" alt="A banner that says a newer yt-dlp is available, with Update and Not now buttons" width="880">

- Click **Update** to get it now. It takes a few seconds.
- Click **Not now** to wait. QuestStream asks again the next time you open it.
- The first time, the banner also has a checkbox: **Update yt-dlp automatically from now on**.
  Check it if you never want to be asked again. QuestStream then updates yt-dlp by itself and
  shows a short message when it does.

You can change your choice later in **Settings** → **General** → **Playback tools**:

- **Update yt-dlp automatically** turns automatic updates on or off.
- **Check now** checks right away. It shows **Up to date** or the new version number.
- **Update yt-dlp** downloads the newest version now.

## Display

<img src="../images/settings-display.png" alt="Settings, Display tab, with three themes and size options" width="640">

- **Theme**: pick **Nord Refined**, **Torchlit** or **Daylight**. To add your own, click
  **Open themes folder**, put a `.css` theme file in it, then click **Reload**.
- **Interface size**: makes everything bigger or smaller. Handy if you read the screen from
  across the table.
- **Text size**: makes only the text bigger or smaller.

## Audio

<img src="../images/settings-audio.png" alt="Settings, Audio tab, with the Local output device list" width="640">

**Local output device** picks the speakers or headphones that the **Local** volume slider
controls. It does not change what Discord hears.

## Advanced

<img src="../images/settings-advanced.png" alt="Settings, Advanced tab, with the YouTube cookies options" width="640">

**YouTube cookies**: sometimes YouTube asks yt-dlp to "confirm you're not a bot". Cookies are
small files your browser keeps to show that you are signed in. Giving them to yt-dlp makes
its requests look like they come from your browser. See
[Troubleshooting](troubleshooting.md#youtube-asks-you-to-confirm-you-are-not-a-bot).
