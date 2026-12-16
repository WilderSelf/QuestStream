// Scripted demo driver for QuestStream.
//
// Starts the BUILT app (run `npm run build` first) in a throwaway profile at demo-out/profile,
// imports the five CC BY clips by link, builds a "Tavern" and a "Dungeon" scene (F1, F2), then
// plays the shot script with fixed waits. Exports pieces so the recorder (D2) can run setup
// off camera and the shots on camera. See scripts/demo/README.md.
import { _electron as electron } from 'playwright-core'
import { rmSync, mkdirSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { resolve, relative, isAbsolute, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DEMO_OUT = resolve(REPO, 'demo-out')
export const PROFILE = resolve(DEMO_OUT, 'profile')
// Belt and braces: even if --user-data-dir were ignored, config lookups land in demo-out.
const XDG_HOME = resolve(DEMO_OUT, 'xdg-config')
export const MEDIA = resolve(DEMO_OUT, 'media') // the two one-shot clips, downloaded once
export const EXPORT_DIR = resolve(DEMO_OUT, 'export') // where the .questpack export lands
const RAW = resolve(DEMO_OUT, 'raw')
export const SHOTS_FILE = resolve(RAW, 'shots.json') // wall-clock marks of each shot, for cut.mjs
export const PAD_LIMIT_MS = 150 // a file pad must sound within this long of its key press
// Monitor 1 (HDMI-A-1), read with `kscreen-doctor -o` on 2026-12-15. The window fills it.
export const MONITOR = { x: 1920, y: 0, width: 2560, height: 1440 }

// Every fixed wait of the shot script, in milliseconds. Tune the timing here.
export const WAITS = {
  settle: 1500, // after any window or page change
  hookHold: 10000, // shot 1: tavern music plays, nothing else moves
  pasteTyped: 1200, // shot 2: link visible in the box before Import
  pasteResult: 5000, // shot 2: import row visible after Import
  faderStep: 250, // shot 3: pause between fader steps
  afterFaders: 3000, // shot 3: hold on the finished mix
  afterHotkey: 3500, // shot 4: let each sound ring out
  sceneChange: 14000, // shot 5: tavern fades into the dungeon
  exportHold: 2500, // shot 6: the export button after the click
  endHold: 4000 // end of the take
}

// The five CC BY clips (docs/guide/README.md, screenshot credits). `match` finds the
// imported title in the library; `kind` is the type chosen on import. `file` marks a clip that
// setup downloads once and imports as an audio file (a link pad streams and starts about 3 s
// late). `tags` fill the tag sidebar, so the library shows no "to tag" warning.
export const CLIPS = [
  { key: 'ale', kind: 'Music', url: 'https://www.youtube.com/watch?v=y6v8TbhMWDE', match: /Ale and Anecdotes/i,
    tags: ['genre:fantasy', 'location:tavern', 'mood:lively'] },
  { key: 'tavern', kind: 'Music', url: 'https://www.youtube.com/watch?v=s8AImDNsUMw', match: /Dwarven Tavern/i,
    tags: ['genre:fantasy', 'location:tavern', 'mood:lively'] },
  { key: 'dungeon', kind: 'Ambience', url: 'https://www.youtube.com/watch?v=sSqwwrxfEEs', match: /Dungeon Ambience/i,
    tags: ['genre:fantasy', 'location:dungeon', 'mood:tense'] },
  { key: 'chains', kind: 'Soundboard', url: 'https://www.youtube.com/watch?v=JpA620wcPxA', match: /Chains/i,
    file: 'Horror Chains Rattle Sound Effect', tags: ['genre:horror', 'location:dungeon'] },
  { key: 'scream', kind: 'Soundboard', url: 'https://www.youtube.com/watch?v=aKIG0ENvHU4', match: /Wilhelm/i,
    file: 'Wilhelm scream Sound FX', tags: ['genre:fantasy', 'mood:comic'] }
]
const KIND_OF = { Music: 'track', Ambience: 'ambience', Soundboard: 'sfx' }
const byKey = (k) => CLIPS.find((c) => c.key === k)

export const IMPORT_TIMEOUT_MS = 240_000

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** A logger that prints one line per step with the seconds since it was made. */
export function makeLog() {
  const t0 = Date.now()
  return (step) => console.log(`[demo +${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${step}`)
}

/** Delete the demo profile. Refuses any path outside demo-out. */
export function cleanProfile() {
  for (const dir of [PROFILE, XDG_HOME]) {
    const rel = relative(DEMO_OUT, dir)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`refusing to delete ${dir}`)
    rmSync(dir, { recursive: true, force: true })
  }
  mkdirSync(PROFILE, { recursive: true })
  mkdirSync(XDG_HOME, { recursive: true })
}

/**
 * Start the built app in the demo profile. `launchOptions` is merged in (D2 passes
 * recordVideo there). Returns { app, page }.
 */
export async function launchDemoApp(launchOptions = {}) {
  cleanProfile()
  // `launchOptions.env` (for example `PULSE_SINK` from silentSink) adds to the base env.
  const app = await electron.launch({
    // XWayland (`--ozone-platform=x11`) lets setBounds place the window. Wayland does not.
    args: [REPO, `--user-data-dir=${PROFILE}`, '--ozone-platform=x11'],
    cwd: REPO, // the app finds yt-dlp and ffmpeg in <cwd>/bin
    ...launchOptions,
    env: { ...process.env, XDG_CONFIG_HOME: XDG_HOME, ...launchOptions.env }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Place the window full screen on monitor 1, then prove where it is.
  const bounds = await app.evaluate(async ({ BrowserWindow }, m) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setBounds(m)
    win.setFullScreen(true)
    await new Promise((r) => setTimeout(r, 1500))
    win.setBounds(m)
    await new Promise((r) => setTimeout(r, 500))
    return win.getBounds()
  }, MONITOR)
  console.log(`[demo] window bounds x=${bounds.x}, y=${bounds.y}, ${bounds.width}x${bounds.height}`)
  for (const k of Object.keys(MONITOR)) {
    if (bounds[k] !== MONITOR[k]) {
      await app.close().catch(() => {})
      throw new Error(`window bounds ${JSON.stringify(bounds)}, expected ${JSON.stringify(MONITOR)}`)
    }
  }
  // Never trust the flag: prove the app uses the demo profile before the driver does anything.
  // (The app seeds and writes only inside its own userData, so nothing real is touched yet.)
  const userData = await app.evaluate(({ app: a }) => a.getPath('userData'))
  if (resolve(userData) !== PROFILE) {
    await app.close().catch(() => {})
    throw new Error(`userData is ${userData}, expected ${PROFILE}. Aborting.`)
  }
  // A native save dialog is not in the page, and the demo never captures the desktop. So the
  // export shot answers the dialog with a fixed path in demo-out/export. The app still builds
  // the pack and writes the file itself.
  mkdirSync(EXPORT_DIR, { recursive: true })
  await app.evaluate(({ dialog }, dir) => {
    dialog.showSaveDialog = async (...args) => {
      const opts = args.find((a) => a && typeof a === 'object' && !('webContents' in a)) ?? {}
      const name = String(opts.defaultPath ?? 'scene.questpack').split('/').pop()
      return { canceled: false, filePath: `${dir}/${name}` }
    }
  }, EXPORT_DIR)
  return { app, page }
}

// ---------------------------------------------------------------- setup (off camera)

async function acceptDisclaimer(page, log) {
  const btn = page.getByRole('button', { name: 'Get started' })
  if (await btn.isVisible().catch(() => false)) {
    await btn.click()
    log('setup: accepted the welcome dialog')
  }
}

async function openImport(page) {
  await page.getByRole('button', { name: /Add audio/ }).click()
  await page.getByRole('heading', { name: 'Import audio' }).waitFor()
}

async function backToLibrary(page) {
  await page.getByRole('button', { name: 'Back to library' }).click()
}

/** Paste one link into the import page and Import. Returns after the click. */
async function pasteLink(page, url) {
  const box = page.getByLabel('Audio URL')
  await box.fill(url)
  return box
}

/** Download the one-shot clips once into demo-out/media with the app's own yt-dlp and ffmpeg. */
export function ensureMedia(log) {
  mkdirSync(MEDIA, { recursive: true })
  for (const clip of CLIPS.filter((c) => c.file)) {
    const out = resolve(MEDIA, `${clip.file}.mp3`)
    if (existsSync(out)) continue
    log(`setup: downloading ${clip.key} to demo-out/media (once)`)
    execFileSync(resolve(REPO, 'bin/yt-dlp'), [
      '--ffmpeg-location', resolve(REPO, 'bin'), '--no-playlist', '-x', '--audio-format', 'mp3',
      '-o', resolve(MEDIA, `${clip.file}.%(ext)s`), clip.url
    ], { stdio: 'ignore', timeout: IMPORT_TIMEOUT_MS })
    if (!existsSync(out)) throw new Error(`download of ${clip.key} left no file at ${out}`)
  }
}

/**
 * Import the five clips with their types. The music and ambience clips go in by link, through
 * the Import page. The two one-shots go in as audio files from demo-out/media, so a pad sounds
 * at once. Then every clip gets its tags. Fails on any import error.
 */
export async function importClips({ page, log }) {
  ensureMedia(log)
  await openImport(page)
  let added = 0
  for (const clip of CLIPS.filter((c) => !c.file)) {
    await page.locator('.kind-tabs .seg', { hasText: clip.kind }).click()
    await pasteLink(page, clip.url)
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    log(`setup: importing ${clip.key} as ${clip.kind}`)
    added += 1
    const done = page.locator('.workbench-row .sub', { hasText: /^Added/ })
    const failed = page.locator('.workbench-error')
    await Promise.race([
      done.nth(added - 1).waitFor({ timeout: IMPORT_TIMEOUT_MS }),
      failed.first().waitFor({ timeout: IMPORT_TIMEOUT_MS }).then(async () => {
        throw new Error(`import of ${clip.key} failed: ${await failed.first().innerText()}`)
      })
    ])
    log(`setup: imported ${clip.key}`)
  }
  await backToLibrary(page)
  for (const clip of CLIPS.filter((c) => c.file)) {
    const res = await page.evaluate(
      ([path, kind]) => window.api.library.addFilePaths([path], { kind }),
      [resolve(MEDIA, `${clip.file}.mp3`), KIND_OF[clip.kind]]
    )
    if (!res.ok || res.added !== 1) throw new Error(`file import of ${clip.key} failed: ${JSON.stringify(res)}`)
    log(`setup: imported ${clip.key} as an audio file`)
  }
  // Tag every clip, so the sidebar shows no "to tag" warning.
  await page.evaluate(async (clips) => {
    const lib = await window.api.library.get()
    for (const c of clips) {
      const song = lib.songs.find((x) => new RegExp(c.source, c.flags).test(x.title))
      if (!song) throw new Error(`no library song for ${c.key}`)
      await window.api.library.retag(song.id, { tags: c.tags })
    }
  }, CLIPS.map((c) => ({ key: c.key, source: c.match.source, flags: c.match.flags, tags: c.tags })))
  const untagged = await page.evaluate(async () => (await window.api.library.get()).songs.filter((x) => !x.tags?.length).length)
  if (untagged) throw new Error(`${untagged} clips are still untagged`)
  log('setup: every clip is tagged')
}

/** Switch the builder palette to one type, then add one item with its Add button. */
async function addToDraft(page, kindLabel, clipKey) {
  const palette = page.getByRole('complementary', { name: 'Library palette' })
  await palette.locator('.seg', { hasText: kindLabel }).click()
  const row = palette.locator('.palette-row', { hasText: byKey(clipKey).match })
  await row.getByRole('button', { name: /^Add / }).click()
}

async function bindPadKey(page, clipKey, key) {
  const pad = page.locator('.draft-pad', { hasText: byKey(clipKey).match })
  await pad.getByRole('button', { name: 'Bind a hotkey' }).click()
  await page.getByRole('button', { name: /Press a key to bind/ }).waitFor()
  await page.keyboard.press(key)
}

async function buildScene(page, log, { name, music, ambience }) {
  await page.getByRole('button', { name: 'New scene' }).click()
  await page.getByLabel('Scene name').fill(name)
  for (const k of music) await addToDraft(page, 'Music', k)
  for (const k of ambience) await addToDraft(page, 'Ambience', k)
  // Both scenes carry the scream pad, so key 2 works in either scene. The chains sound is a
  // global soundboard pad on key 1 (see pinChains), so it shows once.
  await addToDraft(page, 'Soundboard', 'scream')
  await bindPadKey(page, 'scream', '2')
  await page.getByRole('button', { name: 'Save scene' }).click()
  await page.locator('.bookmark-name', { hasText: name }).waitFor()
  log(`setup: built scene ${name}`)
}

/**
 * Pin the chains sound to the global soundboard on key 1. The remote lists that board, so the
 * phone shows it too. A scene pad would show a second chains pad next to it.
 */
async function pinChains({ page, log }) {
  const m = CLIPS.find((c) => c.key === 'chains').match
  await page.evaluate(async ([src, flags]) => {
    const lib = await window.api.library.get()
    const song = lib.songs.find((x) => new RegExp(src, flags).test(x.title))
    if (!song) throw new Error('chains clip is not in the library')
    const item = await window.api.soundboard.add(song.id)
    await window.api.soundboard.update(item.id, { hotkey: '1' })
  }, [m.source, m.flags])
  log('setup: chains sound pinned to the global soundboard on key 1')
}

/** The monitor of DEMO_SINK (the null sink of a silent take), else of the default sink. */
function monitorSource() {
  const sink = process.env.DEMO_SINK || execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim()
  if (!sink) throw new Error('pactl reports no default sink')
  return `${sink}.monitor`
}

/**
 * Measure the delay from a key press to the sound of a file pad, with the output monitor. Nothing
 * else plays. Presses key 1 (the chains pad), then finds the first sound with silencedetect.
 * Pulse stamps are wall-clock, so the audio file start is comparable with Date.now().
 * Throws if the delay is over PAD_LIMIT_MS. Returns the delay in milliseconds.
 */
export async function measurePadDelay({ page, log }) {
  mkdirSync(RAW, { recursive: true })
  const file = resolve(RAW, 'pad-audio.mkv')
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-y', '-f', 'pulse', '-t', '60', '-i', monitorSource(),
    '-ac', '2', '-ar', '48000', '-copyts', '-c:a', 'pcm_s16le', file], { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  ff.stderr.on('data', (d) => { err += d })
  for (let i = 0; i < 100 && !/size=|time=/.test(err); i += 1) await sleep(50)
  if (!/size=|time=/.test(err)) throw new Error(`pad measurement: audio capture did not start:\n${err}`)
  await sleep(1500) // silence before the press
  const pressMs = Date.now()
  await page.keyboard.press('1')
  // Let the whole clip ring out, so no sound leaks into the take that follows.
  const clip = resolve(MEDIA, `${CLIPS.find((c) => c.key === 'chains').file}.mp3`)
  const clipS = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clip], { encoding: 'utf8' }))
  await sleep(Math.ceil(clipS * 1000) + 1500)
  await new Promise((res) => { ff.on('close', res); ff.stdin.write('q') })
  const start = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_entries', 'stream=start_time', file],
    { encoding: 'utf8' })).streams[0].start_time
  const r = spawnSyncText(['-i', file, '-af', 'silencedetect=noise=-60dB:d=0.02', '-f', 'null', '-'])
  const ends = [...r.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]))
  if (!ends.length) throw new Error('pad measurement: the key press made no sound')
  // silence_end is on the stream clock. That clock starts at `start` (epoch seconds) or at 0.
  const soundMs = ends[0] > 1e6 ? ends[0] * 1000 : Number(start) * 1000 + ends[0] * 1000
  const delay = Math.round(soundMs - pressMs)
  log(`PAD_DELAY ${delay} ms (file pad, key 1 to first sound, limit ${PAD_LIMIT_MS} ms)`)
  if (delay > PAD_LIMIT_MS) {
    // Never hide a slow pad. DEMO_ALLOW_SLOW_PADS=1 lets a take go on so the owner can see it.
    const msg = `file pad sounds ${delay} ms after the key press, over ${PAD_LIMIT_MS} ms`
    if (!process.env.DEMO_ALLOW_SLOW_PADS) throw new Error(msg)
    log(`WARNING ${msg} (continuing: DEMO_ALLOW_SLOW_PADS is set)`)
  }
  return delay
}

function spawnSyncText(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (r.status !== 0) throw new Error(`ffmpeg failed:\n${r.stderr}`)
  return r.stderr
}

/** Build the Tavern scene (F1) and the Dungeon scene (F2), pin chains, measure the file pad. */
export async function buildScenes({ page, log }) {
  await buildScene(page, log, { name: 'Tavern', music: ['ale', 'tavern'], ambience: [] })
  await buildScene(page, log, { name: 'Dungeon', music: [], ambience: ['dungeon'] })
  await pinChains({ page, log })
  await measurePadDelay({ page, log })
}

// ---------------------------------------------------------------- shots (on camera)

async function step(log, label, ms) {
  log(label)
  if (ms) await sleep(ms)
}

/** Move a range input from its value to `to` in small steps, so the fader visibly slides. */
async function slide(slider, to, steps = 6) {
  const from = Number(await slider.inputValue())
  for (let i = 1; i <= steps; i += 1) {
    await slider.fill(String(from + ((to - from) * i) / steps))
    await sleep(WAITS.faderStep)
  }
}

/**
 * Wait until the player sounds: the transport label changes from "Buffering…" to "Streaming to
 * voice". The first play of a track buffers for several seconds.
 */
export async function waitForMusic(page) {
  await page.waitForFunction(
    () => document.querySelector('.np-info .a')?.textContent?.includes('Streaming to voice'),
    null,
    { polling: 100, timeout: 60_000 }
  )
}

/**
 * Sync probe. In the same task the page shows a white frame and plays a 1 kHz beep for 100 ms.
 * The beep goes through the Web Audio output, like the app sound, so the capture records it.
 * `sync-probe.mjs` finds the first white frame and the beep in the muxed file and compares them.
 * The app's own sounds are not usable for this: a hotkey sound starts about 3 s after the key
 * press, and the delay changes from run to run. Logs the wall-clock time of the probe.
 */
export async function probeBeep({ page, log }) {
  const t = await page.evaluate(async () => {
    const ctx = new AudioContext()
    await ctx.resume()
    const flash = document.createElement('div')
    flash.style.cssText = 'position:fixed;inset:0;background:#fff;z-index:2147483647'
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = 1000
    gain.gain.value = 0.3
    osc.connect(gain).connect(ctx.destination)
    const now = Date.now()
    document.body.append(flash)
    osc.start()
    osc.stop(ctx.currentTime + 0.1)
    setTimeout(() => {
      flash.remove()
      void ctx.close()
    }, 250)
    return now
  })
  log(`PROBE_BEEP ${t}`)
  return t
}

/** The shot script. Needs the library and both scenes from setup. */
export async function playShots({ page, log }) {
  // Wall-clock start of each shot (epoch ms, the clock of the recorder's frames). cut.mjs reads
  // them to find each shot in the take.
  const marks = {}
  const mark = (name) => { marks[name] = Date.now() }
  mark('shot1')
  await step(log, 'shot 1: hook — press F1, tavern music plays', 0)
  await page.keyboard.press('F1')
  // The sound starts several seconds after the key press, because the track buffers first.
  await waitForMusic(page)
  await step(log, 'shot 1: hold', WAITS.hookHold)

  mark('shot2')
  // Shot 2 re-pastes the Ale and Anecdotes link. The library already has it, so the row ends on
  // "Already in your library" and nothing new is downloaded. See README for why.
  await step(log, 'shot 2: open the import page', WAITS.settle)
  await openImport(page)
  await page.locator('.kind-tabs .seg', { hasText: 'Music' }).click()
  const box = await pasteLink(page, byKey('ale').url)
  await step(log, 'shot 2: link pasted', WAITS.pasteTyped)
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await box.waitFor()
  await step(log, 'shot 2: import row', WAITS.pasteResult)
  await backToLibrary(page)

  mark('shot3')
  await step(log, 'shot 3: add an ambience layer and move the faders', WAITS.settle)
  await page.getByRole('button', { name: /Browse ambience/ }).click()
  await page.locator('.row.song', { hasText: byKey('dungeon').match }).dblclick()
  // A double click selects a word. Clear it, so no tag chip shows as highlighted.
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const layer = page.getByLabel(/^Volume for .*Dungeon Ambience/i)
  await layer.waitFor()
  await slide(layer, 0.3)
  await slide(layer, 0.9)
  await slide(page.getByLabel('Music layer volume'), 0.5)
  // A focused fader is an input, and the app ignores hotkeys while an input has focus.
  await page.evaluate(() => document.activeElement?.blur())
  await step(log, 'shot 3: hold', WAITS.afterFaders)

  mark('shot4')
  // Both pads are audio files, so each sound starts within PAD_LIMIT_MS of its key press.
  await step(log, 'shot 4: soundboard hotkey 1 (rattling chains)', 0)
  log(`PROBE_CLICK ${Date.now()}`)
  await page.keyboard.press('1')
  await sleep(WAITS.afterHotkey)
  await step(log, 'shot 4: soundboard hotkey 2 (Wilhelm scream)', 0)
  await page.keyboard.press('2')
  await sleep(WAITS.afterHotkey)

  mark('shot5')
  await step(log, 'shot 5: press F2, tavern fades into the dungeon', 0)
  await page.keyboard.press('F2')
  await page.locator('.bookmark.on-air', { hasText: 'Dungeon' }).waitFor()
  await sleep(WAITS.sceneChange)

  // Shot 6: export the Tavern scene as a .questpack. The save dialog is answered by the stub
  // in launchDemoApp, so the file lands in demo-out/export.
  mark('shot6')
  await step(log, 'shot 6: export the Tavern scene as a .questpack', 0)
  const tavern = page.locator('.bookmark', { hasText: 'Tavern' })
  await tavern.hover()
  await sleep(WAITS.settle)
  await page.getByRole('button', { name: 'Export scene Tavern', exact: true }).click()
  const packFile = resolve(EXPORT_DIR, 'Tavern.questpack')
  for (let i = 0; i < 50 && !existsSync(packFile); i += 1) await sleep(100)
  if (!existsSync(packFile)) throw new Error(`the export wrote no file at ${packFile}`)
  const pack = JSON.parse(readFileSync(packFile, 'utf8'))
  log(`shot 6: saved ${packFile} (${JSON.stringify(pack).length} bytes)`)
  await sleep(WAITS.exportHold)
  mark('end')
  await step(log, 'end: hold', WAITS.endHold)
  mkdirSync(RAW, { recursive: true })
  writeFileSync(SHOTS_FILE, JSON.stringify(marks, null, 1))
}

/** Setup plus shots in one call. `app` is only used by callers that want to close it. */
export async function runDemo({ app, page, log = makeLog() }) {
  await acceptDisclaimer(page, log)
  await importClips({ page, log })
  await buildScenes({ page, log })
  await playShots({ page, log })
  log('done')
  return { app, page }
}

export { acceptDisclaimer }

// ---------------------------------------------------------------- CLI

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const log = makeLog()
  let app
  // Dynamic import: record.mjs imports this file, so a static import would be a cycle.
  const silent = (await import('./record.mjs')).silentSink()
  try {
    log('launch: starting the built app in demo-out/profile')
    const started = await launchDemoApp({ env: { ...process.env, ...silent.env } })
    app = started.app
    await runDemo({ app, page: started.page, log })
  } catch (err) {
    console.error('[demo] FAILED:', err)
    process.exitCode = 1
  } finally {
    await app?.close().catch(() => {})
    silent.close()
  }
}
