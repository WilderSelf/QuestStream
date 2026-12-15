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
Escalate if: a caption needs a font that the system does not have; a file pad still takes over 300 ms.
Depends: D3, D4

## Status table
| Unit | State | Commit subject |
|------|-------|----------------|
| [OWNER] O1 develop a new plan | done | docs: new plan |
| D1 | done | chore: add Playwright and a scripted demo driver |
| D2 | done | feat: record the demo with audio |
| D3 | done | feat: record the phone remote |
| [OWNER] D4 | todo | Discord demo account and bot |
| D5 | todo | feat: cut the reel |
