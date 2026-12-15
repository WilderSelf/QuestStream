# Demo driver

`npm run demo:drive` plays a scripted tour of QuestStream. It is the base for the demo reel.

## What it does
1. Starts the built app with Playwright (`playwright-core`, no browser download).
2. Uses a throwaway profile at `demo-out/profile`. A run deletes it first.
3. Imports the five CC BY clips from `docs/guide/README.md` by link and sets their types:
   two Music, one Ambience, two Soundboard.
4. Builds a "Tavern" scene (F1) and a "Dungeon" scene (F2). Both scenes carry the chains
   pad on key `1` and the Wilhelm scream pad on key `2`.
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
Shot 2 pastes the Wilhelm scream link again. The library already has it, so the row ends on
"Already in your library". The shot is repeatable and needs no download. The real imports
happen in setup, off camera.

## Reuse
`drive.mjs` exports `launchDemoApp(options)`, `acceptDisclaimer`, `importClips`, `buildScenes`,
`playShots` and `runDemo({ app, page, log })`. A recorder can pass `recordVideo` in the launch
options, run setup first and call `playShots` on camera.

## Output
Everything goes under `demo-out/`, which git ignores.
