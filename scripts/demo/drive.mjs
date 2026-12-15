// Scripted demo driver for QuestStream.
//
// Starts the BUILT app (run `npm run build` first) in a throwaway profile at demo-out/profile,
// imports the five CC BY clips by link, builds a "Tavern" and a "Dungeon" scene (F1, F2), then
// plays the shot script with fixed waits. Exports pieces so the recorder (D2) can run setup
// off camera and the shots on camera. See scripts/demo/README.md.
import { _electron as electron } from 'playwright-core'
import { rmSync, mkdirSync } from 'node:fs'
import { resolve, relative, isAbsolute, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const DEMO_OUT = resolve(REPO, 'demo-out')
export const PROFILE = resolve(DEMO_OUT, 'profile')
// Belt and braces: even if --user-data-dir were ignored, config lookups land in demo-out.
const XDG_HOME = resolve(DEMO_OUT, 'xdg-config')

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
  endHold: 4000 // end of the take
}

// The five CC BY clips (docs/guide/README.md, screenshot credits). `match` finds the
// imported title in the library; `kind` is the type chosen on import.
export const CLIPS = [
  { key: 'ale', kind: 'Music', url: 'https://www.youtube.com/watch?v=y6v8TbhMWDE', match: /Ale and Anecdotes/i },
  { key: 'tavern', kind: 'Music', url: 'https://www.youtube.com/watch?v=s8AImDNsUMw', match: /Dwarven Tavern/i },
  { key: 'dungeon', kind: 'Ambience', url: 'https://www.youtube.com/watch?v=sSqwwrxfEEs', match: /Dungeon Ambience/i },
  { key: 'chains', kind: 'Soundboard', url: 'https://www.youtube.com/watch?v=JpA620wcPxA', match: /Chains/i },
  { key: 'scream', kind: 'Soundboard', url: 'https://www.youtube.com/watch?v=aKIG0ENvHU4', match: /Wilhelm/i }
]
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
  const app = await electron.launch({
    args: [REPO, `--user-data-dir=${PROFILE}`],
    cwd: REPO, // the app finds yt-dlp and ffmpeg in <cwd>/bin
    env: { ...process.env, XDG_CONFIG_HOME: XDG_HOME },
    ...launchOptions
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Never trust the flag: prove the app uses the demo profile before the driver does anything.
  // (The app seeds and writes only inside its own userData, so nothing real is touched yet.)
  const userData = await app.evaluate(({ app: a }) => a.getPath('userData'))
  if (resolve(userData) !== PROFILE) {
    await app.close().catch(() => {})
    throw new Error(`userData is ${userData}, expected ${PROFILE}. Aborting.`)
  }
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

/** Import the five clips with their types. Fails on any import error. */
export async function importClips({ page, log }) {
  await openImport(page)
  let added = 0
  for (const clip of CLIPS) {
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
  // Both scenes carry the two one-shots so the hotkeys work in either scene.
  await addToDraft(page, 'Soundboard', 'chains')
  await addToDraft(page, 'Soundboard', 'scream')
  await bindPadKey(page, 'chains', '1')
  await bindPadKey(page, 'scream', '2')
  await page.getByRole('button', { name: 'Save scene' }).click()
  await page.locator('.bookmark-name', { hasText: name }).waitFor()
  log(`setup: built scene ${name}`)
}

/** Build the Tavern scene (F1) and the Dungeon scene (F2). */
export async function buildScenes({ page, log }) {
  await buildScene(page, log, { name: 'Tavern', music: ['ale', 'tavern'], ambience: [] })
  await buildScene(page, log, { name: 'Dungeon', music: [], ambience: ['dungeon'] })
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
  await step(log, 'shot 1: hook — press F1, tavern music plays', 0)
  await page.keyboard.press('F1')
  // The sound starts several seconds after the key press, because the track buffers first.
  await waitForMusic(page)
  await step(log, 'shot 1: hold', WAITS.hookHold)

  // Shot 2 re-pastes the Wilhelm scream link. The library already has it, so the row ends on
  // "Already in your library" and nothing new is downloaded. See README for why.
  await step(log, 'shot 2: open the import page', WAITS.settle)
  await openImport(page)
  await page.locator('.kind-tabs .seg', { hasText: 'Soundboard' }).click()
  const box = await pasteLink(page, byKey('scream').url)
  await step(log, 'shot 2: link pasted', WAITS.pasteTyped)
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await box.waitFor()
  await step(log, 'shot 2: import row', WAITS.pasteResult)
  await backToLibrary(page)

  await step(log, 'shot 3: add an ambience layer and move the faders', WAITS.settle)
  await page.getByRole('button', { name: /Browse ambience/ }).click()
  await page.locator('.row.song', { hasText: byKey('dungeon').match }).dblclick()
  const layer = page.getByLabel(/^Volume for .*Dungeon Ambience/i)
  await layer.waitFor()
  await slide(layer, 0.3)
  await slide(layer, 0.9)
  await slide(page.getByLabel('Music layer volume'), 0.5)
  // A focused fader is an input, and the app ignores hotkeys while an input has focus.
  await page.evaluate(() => document.activeElement?.blur())
  await step(log, 'shot 3: hold', WAITS.afterFaders)

  // One-shots stream from the source on each press, so the sound starts about 3 s later.
  await step(log, 'shot 4: soundboard hotkey 1 (rattling chains)', 0)
  log(`PROBE_CLICK ${Date.now()}`)
  await page.keyboard.press('1')
  await sleep(WAITS.afterHotkey)
  await step(log, 'shot 4: soundboard hotkey 2 (Wilhelm scream)', 0)
  await page.keyboard.press('2')
  await sleep(WAITS.afterHotkey)

  await step(log, 'shot 5: press F2, tavern fades into the dungeon', 0)
  await page.keyboard.press('F2')
  await page.locator('.bookmark.on-air', { hasText: 'Dungeon' }).waitFor()
  await sleep(WAITS.sceneChange)

  await step(log, 'end: hold', WAITS.endHold)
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
  try {
    log('launch: starting the built app in demo-out/profile')
    const started = await launchDemoApp()
    app = started.app
    await runDemo({ app, page: started.page, log })
  } catch (err) {
    console.error('[demo] FAILED:', err)
    process.exitCode = 1
  } finally {
    await app?.close().catch(() => {})
  }
}
