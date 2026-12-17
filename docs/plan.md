# Plan — demo reel

<!-- plan-format: units-v1 -->

Milestone: a 60-second 16:9 demo reel for community posts. No voiceover, captions only.
Scripts are committed. Rendered output goes to the gitignored `demo-out/` folder.
Approved by the owner on 2026-12-15.

Shot script (60 s): hook with tavern music playing → paste a YouTube link and see it import →
add rain and crowd ambience and move faders → soundboard hotkeys (sword hit, scream) → press F2,
tavern fades into the dungeon scene → quick cuts of the phone remote, the Discord voice channel
and a `.questpack` export → end card with name, "free and open source" and the download link.

Clips: the five CC BY recordings listed in `docs/guide/README.md` (screenshot credits table).

Host facts for every unit: GUI, network and audio need the Bash sandbox off. Never write to the
owner's real QuestStream profile. Put scratch output under `demo-out/`, never `/tmp/<name>`.

### D1 — chore: add Playwright and a scripted demo driver
Goal: `npm run demo:drive` starts the built app through `playwright-core`'s `_electron` in a
throwaway profile at `demo-out/profile`. It imports the five CC BY clips by link, sets their
types (music, ambience, soundboard), builds a "Tavern" scene and a "Dungeon" scene on F1 and F2,
then plays the shot script with fixed waits and logs one line per step. A re-run starts from a
clean profile. The owner's real profile is never read or written. Check first that
`seedFromLegacyProfile` in `src/main/index.ts` cannot copy the real profile into the demo one.
Use `playwright-core` (no browser download at install), so CI stays unchanged.
Files:
- package.json — add `playwright-core` dev dependency and the `demo:drive` script.
- package-lock.json — lock the new dependency.
- scripts/demo/drive.mjs — the driver.
- scripts/demo/README.md — how to run it, what it needs, where output goes.
- .gitignore — add `demo-out/`.
Acceptance:
- The driver runs the full script and exits 0 — check: `npm run build && npm run demo:drive` with the sandbox off — red on: a missing selector or a failed import.
- The real profile is untouched — check: sha256 of every file in the real userData folder before and after a run are equal — red on: the driver or the legacy-profile seed uses the real profile.
- CI install is unchanged — check: `npm ci` downloads no browser — red on: `playwright` or `@playwright/test` used instead of `playwright-core`.
Validate: workflow.json
Risk: low
Escalate if: the app has no stable selectors for a needed control and a renderer change would be needed; `--user-data-dir` does not move `userData`; a clip import fails for a reason that is not network.
Depends: none

### D2 — feat: record the demo with audio
Goal: `npm run demo:record` runs the D1 driver with Playwright `recordVideo` (1920×1080 window)
and records the app's sound from the PipeWire output monitor at the same time. It writes
`demo-out/raw/desktop.mp4` with picture and sound in sync. A probe measures the sync: it logs
the wall-clock time of a soundboard click and finds the sound's start in the audio with
`ffmpeg silencedetect`.
Files:
- scripts/demo/record.mjs — starts the audio capture, runs the driver with video on, muxes.
- scripts/demo/sync-probe.mjs — measures the picture-to-sound offset.
- scripts/demo/drive.mjs — export the driver so record.mjs can reuse it; add the probe click.
- package.json — add the `demo:record` script.
- scripts/demo/README.md — record steps.
Acceptance:
- The output has one 1080p video stream and one audio stream, 55–75 s long — check: `ffprobe demo-out/raw/desktop.mp4` — red on: a missing audio stream.
- Sound and picture are within 40 ms — check: `node scripts/demo/sync-probe.mjs` — red on: a 200 ms delay added to the audio on purpose (show this red once, then remove it).
Validate: workflow.json
Risk: low
Escalate if: Playwright cannot record an Electron window on Wayland; the offset stays over 40 ms after one correction.
Depends: D1

### D3 — feat: record the phone remote
Goal: `npm run demo:remote` turns on the remote in the demo profile, opens the remote page at a
phone size (412×915, touch on) with Electron's own Chromium (no browser download), taps a
scene and a sound button, and records it. It writes `demo-out/raw/phone.mp4` with the page
inside a plain phone frame, and the desktop app reacting in a separate clip.
Files:
- scripts/demo/remote.mjs — opens and drives the remote page and records it.
- scripts/demo/phone-frame.svg — the phone frame.
- package.json — add the `demo:remote` script.
- scripts/demo/README.md — remote steps.
Acceptance:
- The clip shows the remote page inside the frame and the tap changes the app — check: extract one frame before and one after the tap and look at them — red on: the remote page shows a pairing error.
Validate: workflow.json
Risk: low
Escalate if: the remote page refuses the connection from the same machine.
Depends: D2

### D4 [OWNER] — Discord demo account and bot
Goal: a demo Discord account, an empty "QuestStream Demo" server with a "Tavern" voice channel,
and a new demo bot whose token is in `~/.config/queststream-demo/bot-token` (mode 600). The
owner sets these up. Claude never prints the token. Then Claude records the voice-channel shot
to `demo-out/raw/discord.mp4`.
Depends: D2

### D5 — feat: cut the reel
Goal: `npm run demo:cut` joins the raw clips with ffmpeg into the final reel. It adds captions
for each shot, the end card and an attribution file. If `demo-out/raw/discord.mp4` is missing,
it uses a still with a caption in its place.
Outputs in `demo-out/final/`: `reel.mp4` (1920×1080, sound), `reel-silent.mp4` (no sound),
`scene-change.gif` (the F2 shot, 800 px wide), `ATTRIBUTION.txt`.
Polish first (decided 2026-12-15): link-based soundboard pads start about 3 s after a press,
because they stream. Do not retime sound in the edit. In setup, download the chains and scream
clips once with the app's yt-dlp into `demo-out/media/`, and import them as audio files
instead of links. Measure the key-press-to-sound delay of a file pad with the D2 audio
capture. Also tag every clip in setup, so the sidebar shows no "to tag" warning, and remove
the duplicate chains pad (the remote's global pad must not show twice on the desktop).
Files:
- scripts/demo/drive.mjs — file-based pads, tags, no duplicate pad.
- scripts/demo/cut.mjs — the edit.
- scripts/demo/captions.json — caption text and times.
- package.json — add the `demo:cut` script.
- scripts/demo/README.md — cut steps and the upload checklist.
Acceptance:
- All four outputs exist, and the reel is 1920×1080, 55–65 s, with sound — check: `ffprobe` on each — red on: a missing input clip.
- Each caption is readable and inside the frame — check: extract one frame per caption and look at them — red on: text off the edge.
- A file pad sounds within 300 ms of its key press — check: the delay measured from the audio capture, printed by the driver — red on: the pads still import as links.
Validate: workflow.json
Risk: low
Size-exception: the pad and polish changes must land with the cut that shows them.
Update 2026-12-15: the pad limit is the 150 ms milestone-2 target. The master is 2560×1440
with a 1920×1080 downscale. Each shot gets a slow zoom onto its active panel (shot marks in
`raw/shots.json`). The theme sweep may close the reel before the end card.
Escalate if: a caption needs a font that the system does not have; a file pad still takes over 300 ms.
Depends: D3, D4, R1, T1

## Milestone 2 — pad latency, then re-shoot (approved 2026-12-15)

Order: P1 → P2 → P2b → P3a → P2c → P3b → P4 (only if needed) → R1 → T1 → D4 → D5.
Target (owner-approved 2026-12-15): key press to local sound at 150 ms or less, measured by
the P1 probe as the median of 10 presses. Discord delay is measured and reported, not targeted.
Finding before P1 (code read): `src/renderer/src/pcm-player.ts` waits for about 250 ms of sound
before it plays and then stays about that far behind. Every pad press also starts a new
`ffmpeg` with `loudnorm`. File pads measured 356–416 ms on 2026-12-15.

### P1 — feat: add a pad latency probe
Goal: with `QS_LATENCY_PROBE=1`, the app logs one line per stage of a pad press, in
wall-clock ms: trigger IPC received, ffmpeg spawned, first PCM byte, first mixed frame with
the pad, frame sent to the renderer, and first pad sample out of the speaker worklet. Stage
lines carry the pad's input id so one press can be followed. `npm run demo:latency` starts
the demo profile (D1 helpers), presses key 1 ten times with 3 s gaps, and prints a per-stage
median table plus the end-to-end median from the PipeWire capture (reuse `measurePadDelay`).
With the variable unset, nothing is logged and no work is done. This unit changes no timing.
Files:
- src/shared/latency.ts — `probeMark(stage, id)`, a no-op unless the variable is set.
- src/main/bot/Mixer.ts — marks for spawn, first PCM byte and first mixed frame.
- src/main/bot/DiscordBot.ts — marks for trigger and frame sent to the renderer.
- src/renderer/src/pcm-player.ts — mark for the first pad sample out of the worklet.
- scripts/demo/latency.mjs — the 10-press run and the median table.
Acceptance:
- The probe prints all six stages for 10 presses and an end-to-end median — check: `npm run build && npm run demo:latency` with the sandbox off — red on: a stage that never logs.
- The probe agrees with the capture within 40 ms — check: compare the last-stage median with the capture median in the printed table — red on: a mark at the wrong place.
- With the variable unset there is no output and no timing change — check: `npm test` plus a run of `demo:drive` with no probe lines in its log — red on: a mark that logs always.
Validate: workflow.json
Risk: low
Size-exception: package.json gets the `demo:latency` script (6th file, one line).
Escalate if: a stage cannot be marked without a timing change; the renderer clock and the main clock disagree by more than 5 ms.
Depends: none

### P2 — fix: shrink the speaker start buffer
Goal: lower the start buffer in `src/renderer/src/pcm-player.ts` from about 250 ms to the
smallest value that has no underruns. Try 40, 60, 80 and 120 ms under load: music, two
ambience layers and pad presses every 300 ms for 60 s. The worklet already reports underruns
and overflows. Pick the smallest value with zero underruns in three runs, and record the table
of values tried in the commit body. The preview player (`preview-player.ts`) does not change.
Files:
- src/renderer/src/pcm-player.ts — the new start buffer.
- scripts/demo/latency.mjs — a `--load` mode that runs the load and prints underruns.
- tests/pcm-player.test.ts — a test of the ring's prime threshold, if the ring logic can run in node; else note why not.
Acceptance:
- Zero underruns in three `--load` runs at the chosen value — check: `npm run demo:latency -- --load` — red on: the 40 ms value, if it shows underruns (show it).
- The end-to-end median drops by the buffer cut, within 30 ms — check: `npm run demo:latency` before and after — red on: no change (wrong buffer).
Validate: workflow.json
Risk: high
Escalate if: no value under 120 ms has zero underruns; the music path glitches at the chosen value.
Depends: P1

### P2b — fix: clock the mixer at a steady 20 ms
Goal: the mixer makes one 20 ms frame every 20 ms, not bursts. Today the Discord
`AudioPlayer` pulls through `createAudioResource` (inline volume and Opus stream buffers of
about 16 KB), so `produceFrame` runs about 5 frames at once every 100 ms (P2 finding,
2026-12-15). That makes a pad wait up to 100 ms to be mixed, and it forces the 140 ms speaker
start buffer. Drive `produceFrame` from a steady drift-corrected 20 ms clock in the main
process. Send each frame to the monitor at once, and feed the Discord resource from a small
queue fed by that clock. Then lower the monitor start buffer to the smallest value with zero
underruns, as in P2.
Files:
- src/main/bot/DiscordBot.ts — the steady clock, the monitor send and the Discord feed queue.
- src/main/bot/Mixer.ts — only if `produceFrame` needs a change for the clock.
- src/renderer/src/pcm-player.ts — the lower monitor start buffer.
- scripts/demo/latency.mjs — log mixer pull gaps when the probe is on, and print their max.
- tests/mix-clock.test.ts — drift correction and the queue bound, with a fake timer.
Acceptance:
- Mixer pulls are 20 ms apart, with max gap 30 ms or less under load — check: `npm run demo:latency -- --load` — red on: the old pull path (100 ms gaps).
- Zero underruns in three `--load` runs at the new start buffer — check: `npm run demo:latency -- --load` — red on: 40 ms, if it underruns.
- The capture median falls by at least 80 ms from 326 ms — check: `npm run demo:latency` — red on: no change.
- Discord playback still works — check: `tests/mix-clock.test.ts` proves the Discord feed queue stays at 3 frames or fewer and never starves at a steady clock — red on: an unbounded queue.
Validate: workflow.json
Risk: high
Escalate if: the Discord resource cannot be fed from the clock without changing its pacing; the steady clock drifts more than 1 ms per minute.
Depends: P2

### P3a — feat: decode pads ahead of time
Goal: the main process keeps each soundboard pad (global and scene pads) decoded as PCM in
memory, loudness filter and effect already applied. A press then mixes that PCM at once, with
no ffmpeg start. Decode happens when a pad is added or changed, and when a scene loads. A pad
longer than 30 s, or a cache over 64 MB, falls back to the current streaming path. A link pad
that is not stored on disk also streams (P3b). A cache miss always falls back, never fails.
Files:
- src/main/bot/pad-cache.ts — the cache: decode, size cap, evict, lookup.
- src/main/bot/Mixer.ts — an input that plays from a PCM buffer.
- src/main/bot/DiscordBot.ts — `playOneShot` uses the cache first.
- src/main/ipc/library.ts — warm the cache on pad add, change and scene load.
- tests/pad-cache.test.ts — cap, evict, fallback and effect-key tests.
Acceptance:
- A warm file pad meets the 150 ms target — check: `npm run demo:latency` median — red on: the cache disabled (show it).
- A pad over the cap still plays through the old path — check: `tests/pad-cache.test.ts` — red on: a cap that rejects instead of falls back.
- No change for music and ambience — check: `npm test` and a `demo:drive` run — red on: a music input routed through the cache.
- Mixer pull gaps stay at 30 ms or less in three `--load` runs (carried from P2b, where a 32 ms gap after a pad's ffmpeg start broke it) — check: `npm run demo:latency -- --load` — red on: the streaming pad path.
Validate: workflow.json
Risk: high
Escalate if: memory stays over 64 MB with the cap on; the loudness of a cached pad differs from the streamed pad by more than 1 LU.
Depends: P2b

### P2c — fix: trim the speaker ring to its start buffer
Goal: the speaker ring in `src/renderer/src/pcm-player.ts` holds about its start buffer at
steady state, not whatever the start-up burst left in it. P2b measured a settled fill of 73 ms
against a 40 ms start buffer, and 53–95 ms across runs. When the fill stays over the target plus
one frame for 500 ms, drop the extra samples at a zero crossing, or over a short fade, so no
click is heard. The preview player does not change.
Files:
- src/renderer/src/pcm-player.ts — the trim.
- tests/pcm-player.test.ts — trim to target, no trim under target, no trim while the fill falls.
- scripts/demo/latency.mjs — print the settled ring fill after the trim.
Acceptance:
- Settled ring fill is within 20 ms of the start buffer in three `--load` runs — check: `npm run demo:latency -- --load` — red on: the trim off (73 ms).
- No underruns in those runs — check: same run — red on: a trim that drops to zero.
- The trim makes no click — check: the test feeds a sine and checks no sample step over 0.1 at the cut — red on: a hard cut mid-wave.
Validate: workflow.json
Risk: low
Escalate if: the trim causes underruns at any target.
Depends: P3a

### P3b — feat: store link pads on disk at import
Goal: when an item becomes a soundboard pad (import as Soundboard type, or added to the
soundboard), the app downloads its audio once with yt-dlp into the media folder and plays the
local copy from then on. The library item keeps its link for packs and re-download. A failed
download leaves the item as a streaming link and shows one notice. Removing the item removes
the stored copy.
Files:
- src/main/library/pad-store.ts — download, store, remove.
- src/main/ipc/library.ts — call it on import and soundboard add.
- src/shared/types.ts — the item field for the stored copy.
- tests/pad-store.test.ts — path, cleanup and failure tests.
- docs/guide/adding-audio.md — say that soundboard links are stored for instant play.
Acceptance:
- A link pad meets the 150 ms target after import — check: `npm run demo:latency` with a link pad — red on: the pad still streams.
- A `.questpack` export still holds the link, not a file path — check: `tests/pad-store.test.ts` — red on: a local path in the export.
Validate: workflow.json
Risk: high
Escalate if: the media folder would grow over 500 MB from pads alone.
Depends: P2c

### P4 — docs: call out the remaining pad delay
Goal: only if P3a/P3b leave the median over 150 ms. The README and
`docs/guide/troubleshooting.md` say what causes the delay and how to avoid it. The app shows a
one-time, dismissible tip beside the soundboard (not a modal) the first time a slow pad plays,
with a link to the guide. Skip this unit, and record "skipped" in the status table, if the
target is met.
Files:
- README.md — the cause, in one short paragraph.
- docs/guide/troubleshooting.md — cause and fix.
- src/renderer/src/components/SoundboardTip.tsx — the tip.
- src/renderer/src/store.ts — the shown-once flag.
Acceptance:
- The tip shows once and never again after dismiss — check: preview MCP screenshot before and after — red on: the tip after dismiss.
Validate: workflow.json
Risk: low
Escalate if: none.
Depends: P3b

### R1 — feat: re-shoot at 2560×1440 on monitor 1
Goal: `npm run demo:record` and `npm run demo:remote` capture at 2560×1440, 30 fps, with the
window full screen on monitor 1 (HDMI-A-1, 2560×1440 at x=1920, y=0, read with
`kscreen-doctor -o` on 2026-12-15; DP-2 is at 0,184). Wayland does not let an app place its own
window, and the KWin rules file is off limits, so run the demo app under XWayland
(`--ozone-platform=x11`) and place it with `setBounds`. Capture stays window only. The probe
flash and beep stay in the lead-in. Every take is silent (unit R1a). Set `PAD_LIMIT_MS` in
`drive.mjs` to 150, the milestone-2 target, and replace the old readings in the README section
"File pad delay" with the new ones. Before the first take, move the old 1080p clips from
`demo-out/raw/` to `demo-out/raw-1080/`. Calibrate the sync on the null sink: make one take and
run `sync-probe.mjs`. If the offset is over 20 ms either way, make 2 more takes, set their mean
as the silent-mode default of `AUDIO_SHIFT_MS` in `record.mjs`, run `record.mjs --mux-only` and
probe again. Then record the final clips: `desktop.mp4`, `phone.mp4`, `phone-desktop.mp4` and
`shots.json` in `demo-out/raw/`. The implementer writes the code and runs validate only. It
does not launch the app. /advance runs each check below with the sandbox off.
Files:
- scripts/demo/drive.mjs — size and place the window, the 150 ms pad limit.
- scripts/demo/record.mjs — 2560×1440 capture, the silent-mode shift.
- scripts/demo/remote.mjs — 2560×1440 desktop clip.
- scripts/demo/README.md — the monitor setup, the calibration and the new pad readings.
Acceptance:
- `desktop.mp4` and `phone-desktop.mp4` are 2560×1440, 30 fps, with sound — check: `ffprobe` on both — red on: 1920×1080.
- Sync within 40 ms — check: `node scripts/demo/sync-probe.mjs` — red on: the 200 ms test delay (`DEMO_AUDIO_DELAY_MS=200 node scripts/demo/record.mjs --mux-only`, then the probe; re-mux without it after).
- The window is on monitor 1 — check: the driver logs window bounds x=1920, y=0, 2560×1440 — red on: a window on DP-2.
- The app fills each shot — check: extract one frame per mark in `demo-out/raw/shots.json` to `demo-out/checks/r1-<shot>.png` with `ffmpeg -ss`, and look at each — red on: black bars, a cropped app or another window.
- A file pad sounds within 150 ms — check: the `PAD_DELAY` line of the take — red on: pads imported as links.
Validate: workflow.json
Risk: low
Escalate if: XWayland cannot place the window on monitor 1; sync is over 40 ms after calibration; a file pad takes over 150 ms (the target belongs to the owner: report the numbers, do not change the limit).
Depends: R1a

### T1 — feat: add the theme showcase
Goal: `npm run demo:themes` puts the demo app in one mid-session state (Tavern on air, queue
filled, pads visible) and captures it once per built-in theme (Daylight, Torchlit, Nord
Refined, from `BUILTIN_THEMES` in `store.ts`) at 2560×1440, window only. It composites them in
diagonal bands with thin light seams. Each band gets a chip "01 | DAYLIGHT" with its two swatch
colours. Outputs in `demo-out/final/`: `themes.png` (2560×1440), `themes-1080.png`, and
`themes-sweep.mp4` (6 s, the diagonal sweeps across). Real captures only, no retouching. The app runs silent (unit R1a), and the stills need no
sound. The implementer writes the code and runs validate only. /advance runs the checks with
the sandbox off.
Files:
- scripts/demo/themes.mjs — capture and composite.
- package.json — the `demo:themes` script.
- scripts/demo/README.md — theme steps.
Acceptance:
- All three outputs exist at the right sizes — check: `ffprobe` — red on: a missing theme.
- The bands show three different themes with readable chips — check: look at `themes.png` — red on: the same theme twice.
Validate: workflow.json
Risk: low
Escalate if: a theme cannot be set without restarting the app.
Depends: R1

## Milestone 3 — instant music and ambience start (approved 2026-12-15)

Order: M1 → M2 → M3 → M4 → release v0.7.1 (owner runs the upload) → R1 → T1 → D4 → D5.
Target (owner-approved): click Play to audible sound at 150 ms or less, as for pads, on the
local speaker path. Discord delay is reported only.
Finding (code read, 2026-12-15): a track dragged into Up Next and then started with its Play
button is not prefetched. The app prefetches only on select, or for the first queue item
when nothing plays (`store.ts`). It starts cold: yt-dlp lookup 1.1–1.4 s, Python start
0.3 s, then the app path. Also, `DiscordBot.play` fades in over the crossfade time (2.5 s,
linear) even from silence, so the first half second is barely audible. A link ambience loop
restarts yt-dlp and ffmpeg at the end of each loop (`Mixer.ts` readFrame), which leaves a
1–1.5 s gap.

### M1 — feat: add a music start probe
Goal: `npm run demo:latency -- --music` measures click Play on an Up Next item to sound, the
way the owner does it: drag a link track from the library into Up Next while another track
plays, then click that item's Play button. It runs 5 cold starts and 5 prefetched starts
(item selected 10 s before Play). For each it prints the time to first sound and the time to
"audible", which is the first 50 ms window within 10 dB of the track's level 3 s later. It adds
a `trigger` mark in `DiscordBot.play`. This unit changes no timing.
Files:
- scripts/demo/latency.mjs — the `--music` mode.
- src/main/bot/DiscordBot.ts — the `trigger` probe mark in `play`.
- scripts/demo/README.md — the `--music` mode.
Acceptance:
- The run prints first-sound and audible medians for cold and prefetched starts — check: `npm run build && npm run demo:latency -- --music` — red on: a start that never reaches audible.
- The audible time includes the fade-in — check: the prefetched audible median is over 500 ms on today's code — red on: an audible rule that ignores level.
Validate: workflow.json
Risk: low
Escalate if: the drag-and-drop cannot be driven by Playwright (then use the same store action the drop calls, and say so).
Depends: none

### M2 — fix: start music at full level from silence
Goal: `DiscordBot.play` uses the crossfade only when another track is audible on the music
channel. From silence (nothing playing, paused, or the old track at gain 0) it uses a 30 ms
ramp, enough to stop a click. A crossfade between two playing tracks does not change. Seeks
keep their current behaviour.
Files:
- src/main/bot/DiscordBot.ts — the fade choice in `play`.
- tests/music-fade.test.ts — fade from silence, crossfade from a playing track, from a paused track.
Acceptance:
- A prefetched start is audible within 150 ms — check: `npm run demo:latency -- --music` prefetched audible median — red on: today's 2.5 s fade.
- A crossfade between two playing tracks still takes the crossfade time — check: `tests/music-fade.test.ts` — red on: a 30 ms cut between playing tracks.
Validate: workflow.json
Risk: low
Escalate if: none.
Depends: M1

### M3 — feat: keep the start of Up Next in memory
Goal: the main process keeps the first 8 s of the current track and the next 3 Up Next items
decoded as PCM in memory, with the same ffmpeg arguments as the stream path. It also keeps the
yt-dlp video lookup (`--load-info-json`) for those items, refreshed when older than 4 h or when
it fails. Play mixes the head from memory at once and starts the real stream from the saved
lookup at the same time. The stream's PCM joins exactly at the end of the head: drop its first
8 s of bytes, as both decodes are the same (P3a found the decode byte-identical). If the
stream is not ready at 8 s, the input waits as a cold stream does today. The renderer sends
the Up Next order on every queue change (add, drag, reorder, remove, play). This replaces the
one-track `prefetch`, which keeps a yt-dlp and ffmpeg pair open. Play on an item whose head job is running waits for it, up to 5 s (measured in the app: the
lookup saves 2.8 to 3.2 s after its start, and a cold start repeats the same lookup). When the lookup is saved, the stream starts from it at
once, even before the head is done. A failed job or a longer wait falls back to the cold start. Decode runs in the background,
2 at a time. The decode processes exit after the head. Cap: 4 items, about 6 MB. Local files
take the same path. Their start is a local ffmpeg spawn, so the head also hides that.
Files:
- src/main/bot/head-cache.ts — head decode, lookup cache, cap and eviction.
- src/main/bot/Mixer.ts — an input that plays a head and then joins the stream at the head end.
- src/main/bot/DiscordBot.ts — `play` uses the head; `setUpNext(songs)` replaces `prefetch`.
- src/main/ipc/playback.ts, src/preload/index.ts, src/renderer/preview-api.js — the up-next IPC (the preview mock must match the preload).
- src/shared/ipc.ts — the `setUpNext` channel and its typed API (replaces `prefetch`).
- tests/music-fade.test.ts — drop the "prefetched track" case: `DiscordBot.prefetch` no longer exists.
- src/renderer/src/store.ts — send the Up Next order on every queue change.
- tests/head-cache.test.ts — cap, eviction, lookup refresh, and an exact join (a sine across the join has no step).
Size-exception: the IPC and its preview mock must land with the cache that uses them, and latency.mjs takes the probe fix.
First (carried from M2, 2026-12-15): find why a prefetched music start is heard at 272 ms
when a pad is heard at about 145 ms, with both mixed within 10 ms of the click. Make the
`--music` probe agree with itself: its lead-corrected "app audible" (92 ms) is below the
speaker path alone (about 110 ms), so the clip-lead correction is wrong. Add the worklet and
speaker stages to the music run, as for pads.
Acceptance:
- The music probe agrees with itself: the capture first sound minus the clip lead is within 40 ms of the speaker stage — check: `npm run demo:latency -- --music` — red on: today's correction.
- A cold drag-and-play reaches audible within 150 ms once its head is ready — check: `npm run demo:latency -- --music` (head ready 10 s after the drag) — red on: the head disabled.
- The join at 8 s has no gap and no repeat — check: `tests/head-cache.test.ts` with a real ffmpeg decode of a demo clip, comparing the joined PCM with one full decode — red on: an off-by-one-frame join.
- No held processes: after the heads are ready, no yt-dlp or ffmpeg child is open for queued items — check: the probe prints the child count — red on: today's paused prefetch.
- Memory stays within the cap — check: the probe prints main RSS before and after 4 heads — red on: a cap that is not enforced.
Validate: workflow.json
Risk: high
Escalate if: a stream started from a saved lookup does not decode byte-identical to the head; the YouTube lookup expires sooner than 4 h.
Depends: M2

### M4 — feat: store and loop the ambience of the scene on air
Goal: when a scene goes on air, its link ambience layers get a stored copy on disk, as P3b does
for pads (same PadStore rules: background, 2 at a time, failure keeps the link). Nothing
outside the scene on air is stored or buffered. A looping layer with a local file or a stored
copy loops inside one ffmpeg process (`-stream_loop -1`), so a loop has no gap and no respawn.
A link layer with no stored copy yet loops as today. Loudness and effects stay the same.
Files:
- src/main/ipc/library.ts — request stored copies for the ambience of the scene on air.
- src/main/library/pad-store.ts — allow ambience items, with their own size cap (60 MB, 15 min).
- src/main/bot/Mixer.ts — the in-process loop for local sources.
- src/main/bot/DiscordBot.ts — ambience uses the stored copy.
- tests/ambience-loop.test.ts — the loop has no gap (a real ffmpeg loop of a short clip, PCM continuous across the loop point).
Acceptance:
- A stored ambience layer loops with no silence over 20 ms at the loop point — check: `tests/ambience-loop.test.ts` and a 3-loop capture in `demo:latency -- --load` — red on: today's respawn loop.
- Only the scene on air is stored — check: a test that a scene not on air triggers no download — red on: a store request for every scene.
- Loudness of a looped stored layer matches the streamed layer within 1 LU — check: ebur128 on both — red on: a different filter chain.
Validate: workflow.json
Risk: high
Escalate if: `loudnorm` across the loop point audibly pumps (then measure and report, do not hide it).
Depends: M3

## Milestone 4 — silent overnight re-shoot (approved 2026-12-15)

Order: R1a → R1 → T1, run overnight by `run.sh`. The loop then stops at D4, which needs the
owner. Rules for every unit of this run:
- The owner approved this overnight run on 2026-12-15. Work through the night. The bedtime rule
  does not apply to these units.
- Every take is silent: the app plays into the null sink `qs_rec`, never into the speakers. Never
  change the default sink.
- Capture the app window through Playwright only. Never take a desktop screenshot or recording.
- Every ffmpeg pulse capture keeps its input-side `-t` limit. Do not wait with `pgrep -f` loops.
  Leave no app, ffmpeg or yt-dlp process running at the end of a unit.
- Never read the token in `~/.config/queststream-demo/bot-token`. Never write to
  `~/.config/QuestStream`.
- A subagent cannot get a sandbox-off call in a headless run. The implementer writes the code
  and runs validate only. /advance runs each `check:` itself, with the sandbox off.

### R1a — feat: record silently into a null sink
Goal: when `DEMO_SILENT` is not `0`, the demo scripts load a null sink named `qs_rec`
(`pactl load-module module-null-sink sink_name=qs_rec
sink_properties=device.description=QuestStream-recording`), start the app with
`PULSE_SINK=qs_rec`, and capture `qs_rec.monitor` (the `DEMO_SINK` override already in
`record.mjs` and `latency.mjs`). One helper in `record.mjs`, `silentSink()`, returns
`{ sink, env, close }`. It reuses a `qs_rec` module that already exists, and unloads the module
on exit, on error, on SIGINT and on SIGTERM. `DEMO_SILENT=0` keeps the old path: the default
sink, no module. The default sink never changes. A manual test on 2026-12-15 showed the method
works: speakers at -91 dB, the latency run passed (capture 127 ms, speaker 114 ms). The
implementer writes the code and runs validate only. It does not launch the app. /advance runs
each check below with the sandbox off.
Files:
- scripts/demo/record.mjs — `silentSink()` and the capture of its monitor.
- scripts/demo/drive.mjs — start the app with the helper's env.
- scripts/demo/latency.mjs — use the helper.
- scripts/demo/remote.mjs — use the helper.
- scripts/demo/README.md — the silent mode and `DEMO_SILENT=0`.
Acceptance:
- The speakers stay silent — check: run `node scripts/demo/latency.mjs` while `ffmpeg -f pulse -t 120 -i "$(pactl get-default-sink).monitor" demo-out/logs/speakers.wav` records, then `ffmpeg -i demo-out/logs/speakers.wav -af volumedetect -f null -` shows max_volume of -80 dB or lower — red on: the same run with `DEMO_SILENT=0`.
- The silent run measures the app — check: the same `latency.mjs` run exits 0 (capture and speaker within 40 ms) — red on: a capture of the default sink, which hears no sound.
- No module is left — check: `pactl list short modules | grep -c sink_name=qs_rec` prints 0 after a normal run and after a run stopped with SIGINT at 20 s — red on: no cleanup handler.
Validate: workflow.json
Risk: low
Escalate if: the app's sound reaches the default sink while `PULSE_SINK` is set.
Depends: none

### R1b — fix: stop the latency capture on SIGINT
Goal: a `latency.mjs` run stopped with SIGINT or SIGTERM stops its `ffmpeg` capture before the
process exits. Today Playwright's SIGINT handler calls `process.exit(130)`, so the `finally`
blocks that send `q` to the capture never run. The capture keeps recording until the
`MAX_CAPTURE_SEC` cap (900 s). Found in R1a on 2026-12-15: two SIGINT runs at 20 s left two
`ffmpeg -f pulse -t 900 -i qs_rec.monitor` processes. Kill each live capture from an `exit`
handler, the same way `silentSink()` unloads its module. Keep the 900 s cap as a safety net.
Files:
- scripts/demo/latency.mjs — track each live capture and kill it on exit.
Acceptance:
- No capture is left — check: start `node scripts/demo/latency.mjs` with the sandbox off, send SIGINT at 20 s, wait 2 s, then `ps -eo args | grep -c '[f]fmpeg .*-f pulse'` prints 0 — red on: the code on main before this unit (prints 1).
- A normal run still passes — check: `node scripts/demo/latency.mjs` exits 0 — red on: a capture killed before its analysis.
Validate: workflow.json
Risk: low
Escalate if: the capture must also stop in `record.mjs` or `remote.mjs` for the same cause.
Depends: R1a

### R1c — fix: let the demo driver start again
Goal: `npm run demo:drive` runs the shot script again. Today it exits 13 before the app starts,
with "Detected unsettled top-level await". Since R1a, the CLI block of `drive.mjs` loads
`silentSink` with `await import('./record.mjs')`. `record.mjs` imports `drive.mjs`, the entry
module that has not finished, so the import never settles. Found in R1 on 2026-12-16. Move
`silentSink` and its `pactl` helper to a new `scripts/demo/sink.mjs` that imports nothing from
the other demo scripts. `drive.mjs`, `record.mjs`, `remote.mjs` and `latency.mjs` import it
statically. Keep the behaviour of `silentSink` the same.
Files:
- scripts/demo/sink.mjs — new: `silentSink` and `pactl`.
- scripts/demo/drive.mjs — static import from `sink.mjs`.
- scripts/demo/record.mjs — remove `silentSink`, import it from `sink.mjs`.
- scripts/demo/remote.mjs — import `silentSink` from `sink.mjs`.
- scripts/demo/latency.mjs — import `silentSink` from `sink.mjs`.
Acceptance:
- The driver runs — check: `npm run build && npm run demo:drive` with the sandbox off exits 0 — red on: the code on main before this unit (exit 13).
- Takes stay silent — check: `npm run demo:record` with the sandbox off logs `silent, sink qs_rec` and exits 0, and `pactl list short modules | grep -c sink_name=qs_rec` prints 0 after it — red on: a `silentSink` that loads no module.
Validate: workflow.json
Risk: low
Escalate if: a demo script needs `silentSink` to keep state shared with `record.mjs`.
Depends: R1

## Status table
| Unit | State | Commit subject |
|------|-------|----------------|
| [OWNER] O1 develop a new plan | done | docs: new plan |
| D1 | done | chore: add Playwright and a scripted demo driver |
| D2 | done | feat: record the demo with audio |
| D3 | done | feat: record the phone remote |
| P1 | done | feat: add a pad latency probe |
| P2 | done | fix: shrink the speaker start buffer |
| P2b | done | fix: clock the mixer at a steady 20 ms |
| P3a | done | feat: decode pads ahead of time |
| P2c | done | fix: trim the speaker ring to its start buffer |
| P3b | done | feat: store link pads on disk at import |
| P4 | skipped | docs: call out the remaining pad delay (target met: file pads 143–149 ms, link pads 139–154 ms, median 146) |
| P4 | void | 2026-12-15: skipped, the target is met. `void` is the final state that /advance reads. |
| R1a | done | feat: record silently into a null sink (speakers -91 dB silent, -5 dB with DEMO_SILENT=0; latency speaker 110 ms vs capture 124 ms; 0 modules left after a normal run and after SIGINT at 20 s) |
| R1a | ready-to-ship | subject "feat: record silently into a null sink"; body: null sink qs_rec, PULSE_SINK for the app, capture of qs_rec.monitor, DEMO_SILENT=0 keeps the old path; speakers -91 dB, latency exit 0, 0 modules left after SIGINT. resume: feat/silent-null-sink@d7f3c8a |
| R1b | ready | fix: stop the latency capture on SIGINT — R1a finding 2026-12-15: SIGINT leaves the capture ffmpeg running until its 900 s cap |
| R1a | shipped | 2026-12-15: merged as PR #58. |
| R1b | done | fix: stop the latency capture on SIGINT (SIGINT at 20 s: 1 pulse capture left on main, 0 with the fix; normal run exit 0, speaker 110 ms vs capture 123 ms) |
| R1b | ready-to-ship | subject "fix: stop the latency capture on SIGINT"; body: startCapture() tracks each pulse capture, an exit handler kills each live one, 900 s cap kept; SIGINT at 20 s leaves 0 captures (1 on main), normal run exit 0. resume: feat/stop-capture-on-sigint@14c2bc5 |
| R1 | todo | feat: re-shoot at 2560×1440 on monitor 1 |
| R1c | ready | fix: let the demo driver start again — R1 finding 2026-12-16: `demo:drive` exits 13 on an import cycle with `record.mjs` (from R1a) |
| T1 | todo | feat: add the theme showcase |
| M1 | done | feat: add a music start probe |
| M2 | done | fix: start music at full level from silence (prefetched start as heard 272–312 ms, was 616; the 150 ms target is not proven, the lead-corrected probe disagrees with itself, see M3) |
| M3 | done | feat: keep the start of Up Next in memory (head start audible at 91 ms after the clip's own 220 ms lead, speaker mark 159 ms from click; cold 3117 ms) |
| M4 | done | feat: store and loop the ambience of the scene on air (loop point silence 740 ms streamed, 60 ms local respawn, 0 ms stored; loudness 0.1 LU apart) |
| [OWNER] D4 | todo | Discord demo account and bot |
| D5 | todo | feat: cut the reel |
| R1b | shipped | 2026-12-16: merged as PR #59. |
| R1 | done | feat: re-shoot at 2560×1440 on monitor 1 (bounds x=1920, y=0, 2560x1440, red on DP-2; desktop.mp4 and phone-desktop.mp4 2560x1440 30 fps with sound; sync +22.7/+15.1/+19.6 ms, silent shift -19, then +0.6 ms, red 198.6 ms on the 200 ms delay; PAD_DELAY 121/104/120/124 ms; 6 shot frames fill the app. Also fixed: the pad probe recorded the default sink, not qs_rec, and read 15907 ms. Phone window not placed: no fix needed, its clip is a 920x1990 page screencast) |
| R1 | ready-to-ship | subject "feat: re-shoot at 2560×1440 on monitor 1"; body: XWayland window placed full screen on monitor 1 (bounds checked, red on DP-2), 2560x1440 30 fps capture, PAD_LIMIT_MS 150, pad probe records DEMO_SINK, silent shift -19 ms; sync +0.6 ms, pads 104–124 ms; new unit R1c. resume: feat/reshoot-1440@1f73e45 |
| R1 | shipped | 2026-12-16: merged as PR #60. |
| R1c | done | fix: let the demo driver start again (main: `drive.mjs` exit 13; branch: `demo:drive` exit 0, `demo:record` exit 0 with "silent, sink qs_rec", 0 qs_rec modules left after each run; README now names `sink.mjs` as the home of `silentSink`) |
| R1c | ready-to-ship | subject "fix: let the demo driver start again"; body: silentSink and pactl move to sink.mjs, which imports no demo script; drive, record, remote and latency import it statically; main exits 13, branch demo:drive and demo:record exit 0, 0 qs_rec modules left; README names sink.mjs. resume: feat/demo-driver-start@6892c57 |
| R1c | shipped | 2026-12-16: merged as PR #61. |
| T1 | done | feat: add the theme showcase (real run exit 0: Tavern on air, Up Next 2, PAD_DELAY 119 ms, 3 captures with different hashes; themes.png 2560x1440, themes-1080.png 1920x1080, both rgb24; themes-sweep.mp4 1920x1080 30 fps 6.00 s; a missing capture exits 1. Review fixes: chips moved up off the soundboard pads, stills kept in RGB. 0 app or ffmpeg processes and 0 qs_rec modules left) |
| T1 | ready-to-ship | subject "feat: add the theme showcase"; body: demo:themes captures the demo app once per built-in theme at 2560x1440 (window only) and joins them in diagonal bands with seams and chips; outputs themes.png, themes-1080.png, themes-sweep.mp4 6 s; real run exit 0, 3 different captures, missing capture exits 1. resume: feat/theme-showcase@de8308c |
| T1 | shipped | 2026-12-16: merged as PR #62. |
| [OWNER] D4 | awaiting-owner | 2026-12-16: D5 depends on D4. The bot token file exists (mode 600, 2026-12-15). The owner must confirm the account, server and "Tavern" channel, and choose who records `discord.mp4`. |
| [OWNER] D4 | awaiting-owner | 2026-12-16: the owner moved D4 to 2026-12-17. Claude takes the owner through D4 step by step in an interactive session, then records `discord.mp4`. D5 runs after that. The re-shoot clips in `demo-out/raw/` (2560×1440) are ready for D5. |
