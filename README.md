# QuestStream

QuestStream is a free sound mixer for people who run tabletop games. You bring the audio:
your own files, or links from sites like YouTube. Play music, add background sound such as rain
or a busy tavern, and fire sound effects at the right moment. Save the whole mix as a **scene**
and bring it back later with one key. It plays on your speakers, or in a Discord voice channel.

![QuestStream with music, ambience and a sound effect loaded](docs/images/hero-live-mix.png)

## Download

Click the link for your computer. You do not need a GitHub account.

| System | Download | Notes |
|---|---|---|
| Windows 10 or 11 (64-bit) | [QuestStream for Windows](https://github.com/WilderSelf/QuestStream/releases/download/v0.6.1/QuestStream-0.6.1-Setup.exe) | The installer is not signed yet, so Windows warns you before it runs. Click **More info**, then **Run anyway**. |
| Linux (64-bit) | [QuestStream for Linux](https://github.com/WilderSelf/QuestStream/releases/download/v0.6.1/QuestStream-0.6.1-x86_64.AppImage) | One file, no install. Allow it to run as a program once. |
| macOS | Not available yet | |

New to this? The [install guide](docs/guide/install.md) walks you through each step.
Everything QuestStream needs is in the download, and it updates itself after that.

## Start in four steps

1. **[Install](docs/guide/install.md)** QuestStream and open it.
2. **[Add audio](docs/guide/adding-audio.md)**: paste a link or drop in audio files, then pick Music, Ambience or Soundboard.
3. **[Build a live mix](docs/guide/live-mix.md)**: queue music, layer background sound and add sound-effect buttons.
4. **[Save it as a scene](docs/guide/scenes.md)** and bring it back with one key (`F1` to `F8`).

You do not need Discord to start. QuestStream plays through your own speakers.
To send the sound to a Discord voice channel, see [Play into Discord](docs/guide/discord.md).

## User guide

| Page | What you learn |
|---|---|
| [Install](docs/guide/install.md) | Download and install on Windows or Linux. |
| [First launch](docs/guide/first-launch.md) | The parts of the main window and the seeker. |
| [Add audio](docs/guide/adding-audio.md) | Import links and files, tag them and rename them. |
| [Build a live mix](docs/guide/live-mix.md) | Music queue, ambience layers, soundboard and duck. |
| [Scenes and playlists](docs/guide/scenes.md) | Save a mix, play it with one key and share it. |
| [Play into Discord](docs/guide/discord.md) | Make a bot and stream into a voice channel. |
| [Phone and Stream Deck remote](docs/guide/remote.md) | Control QuestStream from across the table. |
| [Settings](docs/guide/settings.md) | Theme, size, output device and playback tools. |
| [Troubleshooting](docs/guide/troubleshooting.md) | Fix links that do not play, and other problems. |

The guide also lists all [keyboard shortcuts](docs/guide/README.md#keyboard-shortcuts).

## Features

- **Your own audio**: audio files (MP3, FLAC, OGG, WAV) and links from YouTube, SoundCloud,
  Bandcamp and [many other sites](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md).
- **Live mixer**: a music queue that fades from one track to the next, background layers that
  loop or play now and then, and sound-effect buttons with keyboard shortcuts.
- **Scenes**: save music, background sound and volumes together. Play a scene with one key
  (`F1` to `F8`), or listen to it privately first.
- **Discord**: send the full mix to a voice channel through your own Discord bot.
- **Remote control**: run QuestStream from your phone or a Stream Deck on the same Wi-Fi.
- **Share scenes**: export a scene or playlist as a small `.questpack` file. It holds names and
  links only, never audio.
- **Private**: your library, audio and settings stay on your computer. No account, no cloud.

## Responsibility

QuestStream is a **player, not a content library**. You are responsible for
complying with the terms of service of any source you use and with the copyright of
the material you play; it’s intended for content you own or are licensed to use.
Shared `.questpack` files contain metadata and links only, never audio. Not
affiliated with YouTube or Discord.

## Support

QuestStream is free and every feature is unlocked — there’s no paid tier.

## For developers

### External tools

The app shells out to standalone prebuilt binaries (no native npm modules):

- **Node.js** 22 LTS · **yt-dlp** (link resolution & metadata) · **ffmpeg/ffprobe**
  (audio decode/normalize).

In the packaged **AppImage** (and Flatpak) these are bundled — nothing to install. Running
from source, put them on `PATH` (or set `QUESTSTREAM_YTDLP_PATH` / `QUESTSTREAM_FFMPEG_PATH`
/ `QUESTSTREAM_FFPROBE_PATH`), or just drop them in the repo's `bin/` (see
[PACKAGING.md](PACKAGING.md)). yt-dlp can also be updated in-app from ⚙ Settings.

### Run from source (development)

```bash
npm install        # one time
npm run dev        # development (hot reload)

npm run build      # production bundle into ./out
npm start          # preview the production build
```

> In a sandboxed container Electron needs `--no-sandbox`
> (`npm run build && npx electron . --no-sandbox`). On a normal desktop
> `npm run dev` works as-is.

### Architecture

```
src/
  shared/        types + IPC contract + effect/pack definitions
  main/          Electron main process (Node)
    index.ts         app bootstrap, window, lifecycle
    config.ts        local token/settings store (encrypted at rest)
    library/
      store.ts       JSON library (songs/playlists/scenes/soundboard; no native deps)
      media.ts       local-file import (copy into sandbox) + ffprobe metadata
      packs.ts       export/import shareable scene & playlist packs
    bot/
      DiscordBot.ts  voice connection + mixer orchestration (music/ambience/SFX/duck/random)
      Mixer.ts       pure-JS PCM mixer (local files + yt-dlp sources + DSP)
      effects.ts     DSP preset → ffmpeg filter chain
      random.ts      organic one-shot scheduling helpers
      ytdlp.ts       link resolution + metadata
      binaries.ts    locates yt-dlp / ffmpeg / ffprobe
    remote/
      server.ts      LAN HTTP remote (token-gated) — Stream Deck + phone
      page.ts        the phone-facing remote web page
    ipc/handlers.ts  wires store + bot + import + packs + remote to the renderer
  preload/       contextBridge → window.api
  renderer/      React UI (Nord theme, dnd-kit drag-and-drop)
```

#### Why no SQLite / native modules

The build environment has no C compiler, so every native module is replaced by a
pure-JS equivalent: a JSON library store instead of `better-sqlite3`, `opusscript`
instead of `@discordjs/opus`, `libsodium-wrappers` for voice encryption. `yt-dlp`
and `ffmpeg` are standalone prebuilt binaries.

### Notes & caveats

- Link playback depends on `yt-dlp` staying current. The app checks for a newer yt-dlp and
  offers to update it (Settings → General → Playback tools). Local files keep working offline.
- The phone remote binds to your LAN and is gated by a private token in its pairing
  link — only share that link with people you trust on your network.
