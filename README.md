# QuestStream

A bring-your-own-audio **mixer for tabletop game masters**. Play music from your own files or
links, layer ambience under it, fire sound effects, and save the whole mix as a **scene** that
one key restores. Play it on your own speakers or stream it into a Discord voice channel.

![QuestStream with music, ambience and a sound effect loaded](docs/images/hero-live-mix.png)

## Download

| System | File |
|---|---|
| Windows 10 or 11 (64-bit) | [`QuestStream-<version>-Setup.exe`](https://github.com/WilderSelf/QuestStream/releases/latest) |
| Linux (x86_64) | [`QuestStream-<version>-x86_64.AppImage`](https://github.com/WilderSelf/QuestStream/releases/latest) |

The tools that QuestStream needs are included. QuestStream updates itself.
For the install steps, read [Install](docs/guide/install.md). macOS is not supported yet.

## Start in four steps

1. **[Install](docs/guide/install.md)** QuestStream and start it.
2. **[Add audio](docs/guide/adding-audio.md)**: paste a link or drop audio files, and select Music, Ambience or Soundboard.
3. **[Build a live mix](docs/guide/live-mix.md)**: queue music, layer ambience and add soundboard buttons.
4. **[Save it as a scene](docs/guide/scenes.md)** and play it with `F1`–`F8`.

You do not need Discord to start. When you want to stream into a voice channel, read
[Play into Discord](docs/guide/discord.md).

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

- **Bring your own audio**: local files (MP3, FLAC, OGG, WAV) and links from YouTube, SoundCloud,
  Bandcamp and other sites that yt-dlp supports.
- **Live mixer**: a music queue with crossfade, ambience layers that loop or play at random
  times, and a soundboard with hotkeys.
- **Scenes**: save music, ambience, volumes and sound pads together. Play a scene with
  `F1`–`F8`, or preview it so that only you hear it.
- **Discord**: stream the full mix into a voice channel through your own bot.
- **Remote**: control playback from a phone or a Stream Deck on your network.
- **Share packs**: export a scene or playlist as a `.questpack` file (names and links, no audio).
- **Local-first**: your library, audio and token stay on your computer. No account, no cloud.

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

- Link playback depends on `yt-dlp` staying current; run `yt-dlp -U` (or re-download
  the binary) if a source stops resolving. Local files keep working offline.
- The phone remote binds to your LAN and is gated by a private token in its pairing
  link — only share that link with people you trust on your network.
