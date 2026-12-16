# Demo driver

`npm run demo:drive` plays a scripted tour of QuestStream. It is the base for the demo reel.

## What it does
1. Starts the built app with Playwright (`playwright-core`, no browser download).
2. Uses a throwaway profile at `demo-out/profile`. A run deletes it first.
3. Imports the five CC BY clips from `docs/guide/README.md` and sets their types: two Music,
   one Ambience, two Soundboard. Music and ambience go in by link. The two sound effects go
   in as audio files: setup downloads them once into `demo-out/media/` with the app's own
   yt-dlp. A link pad streams and starts about 3 s late, a file pad does not. Then it tags
   every clip, so the sidebar shows no "to tag" warning.
4. Builds a "Tavern" scene (F1) and a "Dungeon" scene (F2). Both scenes carry the Wilhelm
   scream pad on key `2`. The chains sound is one global soundboard pad on key `1`, so it
   shows once. Setup then measures the file pad delay (see "File pad delay").
5. Plays the shot script and logs one line per step. Exit code 0 means success.

## Needs
- Run `npm run build` first. The driver starts `out/main/index.js`.
- A desktop session, an audio output and network access. In Claude Code, turn the sandbox off.
- `bin/yt-dlp` and `bin/ffmpeg` (`npm run pack:binaries`).

## Safety
- The app runs with `--user-data-dir=demo-out/profile` and `XDG_CONFIG_HOME=demo-out/xdg-config`.
- The driver checks `app.getPath('userData')` and stops if it is not the demo profile.
- The legacy-profile seed (`seedFromLegacyProfile`) only reads siblings of the profile folder.
  Here that folder is `demo-out`, so it cannot reach `~/.config/QuestStream`.

## Tuning
All fixed waits are in the `WAITS` table at the top of `drive.mjs`.

## On-camera "paste a link" step
Shot 2 pastes the Ale and Anecdotes link again. The library already has it, so the row ends on
"Already in your library". The shot is repeatable and needs no download. The real imports
happen in setup, off camera.

## Reuse
`drive.mjs` exports `launchDemoApp(options)`, `acceptDisclaimer`, `importClips`, `buildScenes`,
`measurePadDelay`, `probeBeep`, `playShots` and `runDemo({ app, page, log })`. `record.mjs` runs the setup
functions off camera and `playShots` on camera.

## Record with sound
`npm run demo:record` runs the driver and writes `demo-out/raw/desktop.mp4`. It needs the same
things as the driver, plus `ffmpeg`, `ffprobe` and `pactl` on the PATH and PipeWire or PulseAudio.

1. Run `npm run build`.
2. The scripts record silently. `silentSink()` in `sink.mjs` loads a null sink named `qs_rec`
   and starts the app with `PULSE_SINK=qs_rec`. The capture reads `qs_rec.monitor`. The speakers
   stay quiet and no other app is in the reel. The helper reuses a `qs_rec` that exists. It
   unloads its own module on exit, on error, on SIGINT and on SIGTERM. The default sink never
   changes. Set `DEMO_SILENT=0` for the old path: the app plays to the default sink, the capture
   reads `pactl get-default-sink` plus `.monitor`, and you must silence every other app.
   `DEMO_SINK` still names a sink to capture. To check for a leftover module, run
   `pactl list short modules | grep sink_name=qs_rec`.
3. Run `npm run demo:record` with the sandbox off. It takes about 1.5 minutes.
4. Check the result: `ffprobe demo-out/raw/desktop.mp4` shows one 2560x1440 h264 stream at
   30 fps and one aac stream, 55 to 75 s long.
5. Check the sync: `node scripts/demo/sync-probe.mjs`. It exits 0 when the offset is 40 ms or less.

### How the setup stays off camera
One launch does everything. Imports and scene building run first, with no capture. Then the
recorder starts the audio capture and the page screencast (`page.screencast.start`). The video
holds the shot script only. `recordVideo` on `_electron.launch` is not used. It needs a
Playwright ffmpeg build that `playwright-core` does not download.

### What it captures
- Picture: only the app page. The screencast gives JPEG frames with wall-clock times. The
  recorder joins them into a constant 30 fps video. It never records the desktop.
- Window size: the app runs under XWayland (`--ozone-platform=x11`), because Wayland does not
  let an app place its window. `launchDemoApp` calls `setBounds` to put it full screen on
  monitor 1 (HDMI-A-1, 2560x1440 at x=1920, y=0, from `kscreen-doctor -o`). It logs the bounds
  and stops if they differ. The recorder sets the page viewport to 2560x1440. Old 1080p clips
  go to `demo-out/raw-1080/`.
- Sound: ffmpeg records the output monitor with wall-clock stamps. The mux cuts the audio so
  that its time zero is the first video frame.

### Sync
The take starts with a 1 s quiet lead-in, then a probe: one white frame and a 100 ms beep
(`probeBeep` in `drive.mjs`). `sync-probe.mjs` finds the first white frame (`signalstats`) and
the beep (`silencedetect`, -60 dB) in the muxed file and prints the offset. Calibrate on the
null sink: make one take and run the probe. If the offset is over 20 ms either way, make two
more takes and set the mean as the default of `AUDIO_SHIFT_MS` in `record.mjs`. Then run
`record.mjs --mux-only` and probe again. Measured on the null sink on 2026-12-16: +22.7, +15.1
and +19.6 ms. The silent-mode default is -19 ms, and the probe then reads +0.6 ms. With
`DEMO_SILENT=0` the default stays -32 ms. `DEMO_AUDIO_SHIFT_MS` overrides the default, in
milliseconds (negative moves the sound earlier).
To see the probe fail, run `DEMO_AUDIO_DELAY_MS=200 node scripts/demo/record.mjs --mux-only`
and then the probe. It reads +230 ms and exits 1. `--mux-only` joins the last take again.
D5 cuts the first 2.5 s (the probe lead-in) off the front of the take.

The probe does not use an app sound on purpose. The app starts a track or a soundboard sound
several seconds after the key press (it streams the source), and the delay changes between
runs. Hotkey 1 and 2 do produce sound, about 3 s after the key press. The shot script waits
long enough that each sound rings out on camera.

## Record the phone remote
`npm run demo:remote` records the web remote on a phone and the desktop app that reacts to it.
It needs the same things as `demo:record`.

1. Run `npm run build`, silence other apps, and run `npm run demo:remote` with the sandbox off.
   It takes about 1.5 minutes.
2. The script sets up the demo profile off camera. It also pins the chains sound to the global
   soundboard, because the remote lists that board and not scene pads.
3. It pairs like a user: it clicks Remote control, then Enable remote, and reads the pairing
   link that Settings shows. It changes the host to `127.0.0.1`. The server accepts IP literals.
   The demo profile is the only profile touched.
4. It opens a second app window (Electron's own Chromium, no browser download). The window
   holds `phone-frame.svg` over the remote page in a 412x915 iframe. Touch emulation is on
   (CDP, device scale 2).
5. It records both windows from one time zero, taps the Tavern scene, the Dungeon scene and the
   sound button, and stops both at the same time.
6. Output: `demo-out/raw/phone.mp4` (920x1990, silent) and `demo-out/raw/phone-desktop.mp4`
   (2560x1440 with sound). Both clips have the same length, so D5 can show them side by side.
   The script prints the tap times from time zero.

The tap is a short mouse press. A CDP touch tap in an Electron window gives `touchstart` and
`touchend` but no `click`, and the remote page only listens for clicks. The page fails the take
if it shows an error, for example a pairing error.

`record.mjs` exports `startAudio`, `startVideo` and `mux` for this script. `mux` takes
`frameDir`, `output`, `startMs`, `audio`, `width` and `height`.

## Measure pad latency

Run `npm run build && npm run demo:latency` with the sound of other apps off.

- The script presses key 1 ten times, 3 s apart, after one warm-up press. The pad is a 2 s cut of the chains clip, stored in `demo-out/media/latency-probe-pad.mp3`.
- With `QS_LATENCY_PROBE=1` the app logs one `[probe]` line per stage of each press. The script prints the median time from the key press to each stage.
- The `capture` row comes from the PipeWire output monitor. The script compares it with the `speaker` row and fails if they differ by more than 40 ms.
- The milestone-2 target is a median of 150 ms or less for `capture` (`docs/plan.md`).
- `--link` imports the chains clip by link as a Soundboard pad, waits for the app to store a copy, and measures that pad. Presses are 15 s apart, because the whole clip plays.
- `--ambience` puts a scene with a short looping link layer on air, waits for its stored copy, and captures 3 loops. It fails if any loop point holds more than 20 ms of silence, or if a copy exists before the scene is on air.
- `--load` plays music, two ambience layers and fast pad presses for 60 s. It fails on any underrun, a mixer pull gap over 30 ms, or a settled ring fill over 60 ms.
- A warm file pad (unit P3a) starts no ffmpeg, so the `spawn` and `byte` rows print `n/a`. The script also prints the RSS of the main process before the pad and after it is warm. Set `QS_PAD_CACHE=0` to stream every pad as before, to compare.
- `--music` measures a music start the way a user does it (units M1 and M3). It imports four link tracks, plays "Ale and Anecdotes", and drags "Dwarven Tavern" from the library into Up Next with the mouse (dnd-kit pointer path). Then it clicks the Play button of the second item in Up Next. It runs 5 starts in each mode, by the time from the drop to the Play click: `cold` (about 0.8 s), `drop1` (about 1 s), `drop2` (about 2 s) and `head` (10 s, the head is ready). `--modes=drop1,drop2` runs only the modes you name. The run prints the real click delay per mode. `--select` also clicks the row before Play, which is what the old prefetch used as its trigger.
  - Per start it prints the time from the click to the first sound (a 50 ms window above -60 dBFS) and to "audible" (the first 50 ms window within 10 dB of the track's own level, read as a 1 s span 3 s after its first sound). Both come from the PipeWire monitor capture. It also prints the probe stages from the `trigger` mark in `DiscordBot.play` to the `worklet` and `speaker` marks of the speaker worklet.
  - A clip can hold silence at its start, and the app cannot play what the clip lacks. The run decodes the clip's first 12 s with the app's stream args and finds the same times in the clip. It prints them as the clip lead. The `app` columns are the capture times minus the clip lead.
  - The "first sound" window of 50 ms RMS comes late on a quiet start (about 100 ms after the first sample). So the run also finds the first sample over -60 dBFS in the capture, in the clip and in the speaker worklet. The speaker stage already includes the clip's quiet start, so the lead comes off both sides. The run fails if the two app times differ by more than 40 ms.
  - The first track is paused, not stopped, because stopping empties the Up Next order. The run fails if sound is heard in the second before a click, so silence other apps.
  - After the starts it counts the yt-dlp and ffmpeg children of the app: with the head of the queued item ready, the count must equal the count with the current track alone. Then it clears the queue, sends an Up Next order of 4 tracks, waits for the 4 heads, and prints the main process RSS and the child count (0, since nothing plays) before and after.
  - `QS_HEAD_CACHE=0` turns the heads off, so every start is cold.

## File pad delay
`buildScenes` ends with `measurePadDelay`. Nothing else plays. It records the output monitor,
presses key `1`, and finds the first sound with `silencedetect` (-60 dB). It prints
`PAD_DELAY <ms>` and stops the run when the delay is over 150 ms (`PAD_LIMIT_MS`).
`DEMO_ALLOW_SLOW_PADS=1`
lets the take go on with a warning. The result is the key press to the first sound. It
includes the capture latency (the sync probe reads the capture 3 to 40 ms late) and the 44 ms
lead of the chains mp3. Measured on the null sink at 2560x1440 on 2026-12-16: 121, 104, 120 and 124 ms. That is
inside the 150 ms limit. The probe records the monitor of `DEMO_SINK`, so on a silent take it
hears the null sink.

## Cut the reel
`npm run demo:cut` needs no GUI and no network. It needs `ffmpeg`, `ffprobe` and `fc-match`
on the PATH, the Inter and Hack fonts (it asks `fc-match`), and the raw clips from
`demo:record` and `demo:remote`. It writes `demo-out/final/`:

- `reel.mp4`: 1920x1080, 30 fps, with sound, about 60 s.
- `reel-silent.mp4`: the same picture without sound.
- `scene-change.gif`: the F2 shot, 800 px wide.
- `ATTRIBUTION.txt`: the five CC BY credits (read from `docs/guide/README.md`) and the
  "not affiliated with YouTube or Discord" line.

`captions.json` lists the shots in order, with the caption, the start and the length of each.
`mark` names a shot start. `record.mjs` runs `playShots`, which writes the marks to
`demo-out/raw/shots.json`. The phone marks come from `demo-out/raw/phone-take.json`.
A slice keeps the picture and the sound of the same take time. Nothing is retimed or moved.
Shots 1 to 5 start at their marks, so the probe flash and beep (first 2.5 s) are never in the
reel. Cuts remove dead time between shots only, so no caption claims an instant response.

Layout: the app picture is scaled to 1760x990. A dark band with the caption sits under it, in
the bottom third, so it never covers the interface. The extras are the phone beside the
desktop, the Discord shot and the export shot.

- Discord: if `demo-out/raw/discord.mp4` exists, the cut uses it, scaled and padded to fit,
  with its own sound if it has any. If not, it shows a still card.
- Export: the driver clicks the export button of the Tavern scene. The native save dialog is
  not in the page and the demo never captures the desktop, so the driver answers the dialog
  with `demo-out/export/Tavern.questpack`. The cut shows that real file (links only, local
  file paths left out).
- End card: the name, "Free and open source" and `github.com/<owner>/<repo>/releases/latest`.
  The owner and repo come from the download links in `README.md`.

### Upload checklist
1. Watch `reel.mp4` once with sound. Check every caption and the end card.
2. Post `ATTRIBUTION.txt` with the reel, for example in the description.
3. Keep the "not affiliated with YouTube or Discord" line with it.
4. Use `reel-silent.mp4` where autoplay is silent. Use `scene-change.gif` for chat threads.
5. When the Discord clip exists, record it, run `npm run demo:cut` again and check the shot.

## Theme showcase
`npm run demo:themes` shows the three built-in themes in one picture. It needs the same things
as `demo:record`, plus `ffmpeg`, `ffprobe`, `fc-match` and the Inter font. In Claude Code, turn
the sandbox off.

1. Run `npm run build`, then `npm run demo:themes`.
2. The script starts the app silent (sink `qs_rec`), sets the window to 2560x1440 and builds
   the demo library and scenes. Then it presses F1, so the Tavern is on air with Up Next filled.
3. For each theme it opens Settings, Display, picks the theme and closes the dialog. The app
   does not restart. It saves the app window (no desktop) to `demo-out/themes/NN-<id>.png`.
   It stops if a theme did not apply, or if two captures are identical.
4. The order is Daylight, Torchlit, Nord Refined. Names and swatch colours come from
   `BUILTIN_THEMES` in `src/renderer/src/store.ts`.
5. ffmpeg joins the captures in diagonal bands with thin light seams. Each band has a chip,
   for example "01 | DAYLIGHT", with the two swatch colours. The captures are not retouched.
6. Output in `demo-out/final/`: `themes.png` (2560x1440), `themes-1080.png` (1920x1080) and
   `themes-sweep.mp4` (1920x1080, 6 s, silent). In the video both seams start at the right
   edge and move left to their place in 5 s.
7. Check the sizes with `ffprobe`. The script also checks them and exits 1 on a mismatch.

`node scripts/demo/themes.mjs --compose-only` joins the last three captures again. It needs no
GUI. Use it to tune the layout.

## Output
Everything goes under `demo-out/`, which git ignores. Raw takes are in `demo-out/raw/`
(`desktop.mp4`, `phone.mp4`, `phone-desktop.mp4`, `take.json`, `shots.json`, and the work files `audio.mkv`, `frames/`).
The cut writes `demo-out/final/` and uses `demo-out/cut/` for work files. The one-shot clips are
in `demo-out/media/` and the export is in `demo-out/export/`.
