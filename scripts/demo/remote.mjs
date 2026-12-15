// Record the phone remote. See scripts/demo/README.md.
//
// 1. Launch the built app in the demo profile. Run the setup off camera (imports, scenes).
// 2. Turn on the remote through the app's own IPC (the call Settings -> Remote makes). It
//    returns the pairing link, as the QR code shows it.
// 3. Open a second app window with Electron's own Chromium. It holds the plain phone frame
//    and, inside it, the remote page in a 412x915 iframe. Touch emulation is on.
// 4. Record the desktop window and the phone window at the same time, tap a scene and a sound
//    button on the phone, and mux two clips with one time zero and one stop time.
//
// Picture: Playwright's page.screencast, per app window. Never the desktop.
// Writes demo-out/raw/phone.mp4 (silent) and demo-out/raw/phone-desktop.mp4 (with sound).
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CLIPS, launchDemoApp, acceptDisclaimer, importClips, buildScenes, makeLog
} from './drive.mjs'
import {
  RAW, WIDTH, HEIGHT, sleep, startAudio, startVideo, mux
} from './record.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
// The frame SVG is 460x995. Its transparent screen hole is 412x915 at (24, 40).
const FRAME = { w: 460, h: 995, screen: { x: 24, y: 40, w: 412, h: 915 } }
const SCALE = Number(process.env.DEMO_PHONE_SCALE ?? 2)
const PHONE_OUT = resolve(RAW, 'phone.mp4')
const DESKTOP_OUT = resolve(RAW, 'phone-desktop.mp4')

// Fixed waits of the take, in milliseconds.
const WAITS = {
  leadIn: 1500, // both windows still, before the first tap
  afterTavern: 9000, // the tavern music starts about 3 s after the tap
  afterDungeon: 8000, // the dungeon fades in
  afterPad: 5000 // a pad streams, about 3 s after the tap
}

/** The host page: the frame image on top of the remote page. Taps pass through the image. */
function hostHtml(remoteUrl, svg) {
  const { w, h, screen: s } = FRAME
  const img = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  return `<!doctype html><meta charset="utf-8"><title>Phone</title>
<style>
html,body{margin:0;background:#101216;overflow:hidden}
#phone{position:relative;width:${w}px;height:${h}px}
iframe{position:absolute;left:${s.x}px;top:${s.y}px;width:${s.w}px;height:${s.h}px;border:0;background:#2e3440}
img{position:absolute;inset:0;width:${w}px;height:${h}px;pointer-events:none}
</style>
<div id="phone"><iframe src="${remoteUrl}"></iframe><img src="${img}"></div>`
}

/** Open the phone window. Returns its Playwright page. */
async function openPhone(app, hostFile) {
  const winPromise = app.waitForEvent('window')
  await app.evaluate(({ BrowserWindow }, { file, w, h }) => {
    const win = new BrowserWindow({
      width: w, height: h, useContentSize: true, resizable: false, show: true,
      title: 'QuestStream phone', backgroundColor: '#101216', autoHideMenuBar: true,
      webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false }
    })
    return win.loadFile(file)
  }, { file: hostFile, w: FRAME.w, h: FRAME.h })
  const phone = await winPromise
  await phone.waitForLoadState('domcontentloaded')
  // Touch on (coarse pointer, touch events), phone-sized, sharp: one CDP session.
  const cdp = await phone.context().newCDPSession(phone)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: FRAME.w, height: FRAME.h, deviceScaleFactor: SCALE, mobile: false
  })
  return { phone, cdp }
}

/** Tap the centre of a locator inside the phone page, as a finger would. */
async function tap({ phone }, locator, log, label) {
  const box = await locator.boundingBox()
  if (!box) throw new Error(`no box for ${label}`)
  log(`tap: ${label}`)
  // page.touchscreen needs a Playwright context with hasTouch, and CDP touch events give no
  // click in an Electron window (tested: pointerdown and touchend arrive, the click does not).
  // So the finger is a mouse press of 80 ms. The remote page only listens for clicks.
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  // A soft dot shows where the finger lands. It lives in the host page, over the frame.
  await phone.evaluate(([px, py]) => {
    const d = document.createElement('div')
    d.style.cssText = `position:fixed;left:${px - 22}px;top:${py - 22}px;width:44px;height:44px;border-radius:50%;` +
      'background:rgba(236,239,244,.45);border:2px solid #eceff4;pointer-events:none;z-index:9;transition:opacity .5s'
    document.body.append(d)
    setTimeout(() => { d.style.opacity = '0' }, 350)
    setTimeout(() => d.remove(), 900)
  }, [x, y])
  await phone.mouse.move(x, y)
  await phone.mouse.down()
  await sleep(80)
  await phone.mouse.up()
}

async function main() {
  const log = makeLog()
  mkdirSync(RAW, { recursive: true })
  let app
  let audio
  try {
    log('launch: starting the built app in demo-out/profile')
    const started = await launchDemoApp()
    app = started.app
    const { page } = started

    // ---- off camera
    await acceptDisclaimer(page, log)
    await page.setViewportSize({ width: WIDTH, height: HEIGHT })
    await sleep(1000)
    await importClips({ page, log })
    await buildScenes({ page, log })

    // The remote lists the global soundboard, not scene pads. Pin the chains sound to it,
    // like a double-click on a Soundboard row in the library does.
    const chains = CLIPS.find((c) => c.key === 'chains').match
    await page.evaluate(async ([src, flags]) => {
      const lib = await window.api.library.get()
      const song = lib.songs.find((x) => new RegExp(src, flags).test(x.title))
      if (!song) throw new Error('chains clip is not in the library')
      await window.api.soundboard.add(song.id)
    }, [chains.source, chains.flags])
    log('setup: chains sound pinned to the soundboard')

    // The pairing, as a user does it: Settings -> Remote, Enable remote, read the pairing link.
    // The link carries a single-use code. The remote page swaps it for the token.
    await page.getByRole('button', { name: 'Remote control' }).click()
    await page.getByRole('button', { name: 'Enable remote' }).click()
    const shown = await page.locator('.remote-url').innerText({ timeout: 10_000 })
    const info = { port: new URL(shown).port, url: shown }
    await page.keyboard.press('Escape')
    await page.locator('.remote-url').waitFor({ state: 'detached' })
    const link = new URL(info.url)
    link.hostname = '127.0.0.1' // same machine: no network needed. The server accepts IP literals.
    log(`remote: on, port ${info.port}`)

    const hostFile = resolve(RAW, 'phone-host.html')
    writeFileSync(hostFile, hostHtml(link.href, readFileSync(resolve(HERE, 'phone-frame.svg'), 'utf8')))
    const touch = await openPhone(app, hostFile)
    const { phone } = touch
    const remote = phone.frameLocator('iframe')
    const err = remote.locator('#err')
    await remote.locator('#scenes button').first().waitFor({ timeout: 20_000 }).catch(async (e) => {
      const msg = (await err.innerText().catch(() => '')).trim()
      throw new Error(`the remote page did not list scenes (page error: "${msg || 'none'}"): ${e.message}`)
    })
    const msg = (await err.innerText()).trim()
    if (msg) throw new Error(`the remote page shows an error: ${msg}`)
    log('remote: paired, scenes listed on the phone')
    // The page window is on top now. Bring the desktop back so it shows in its own clip.
    await page.bringToFront()
    await sleep(1000)

    // ---- on camera
    audio = await startAudio(log)
    const desk = await startVideo(page, { dir: resolve(RAW, 'frames-phone-desktop') })
    const ph = await startVideo(phone, {
      dir: resolve(RAW, 'frames-phone'),
      size: { width: FRAME.w * SCALE, height: FRAME.h * SCALE }
    })
    await sleep(WAITS.leadIn)
    log('record: on camera')
    const marks = {}

    marks.tapTavern = Date.now()
    await tap(touch, remote.locator('#scenes button', { hasText: 'Tavern' }), log, 'scene Tavern')
    await page.locator('.bookmark.on-air', { hasText: 'Tavern' }).waitFor()
    await sleep(WAITS.afterTavern)

    marks.tapDungeon = Date.now()
    await tap(touch, remote.locator('#scenes button', { hasText: 'Dungeon' }), log, 'scene Dungeon')
    await page.locator('.bookmark.on-air', { hasText: 'Dungeon' }).waitFor()
    await sleep(WAITS.afterDungeon)

    marks.tapPad = Date.now()
    await tap(touch, remote.locator('#sfx button').first(), log, 'first sound button')
    await sleep(WAITS.afterPad)

    const videoStopMs = Date.now()
    await Promise.all([desk.stop(), ph.stop()])
    await audio.stop()
    audio = null
    log('record: stopped')

    writeFileSync(resolve(RAW, 'phone-take.json'), JSON.stringify({
      marks, videoStopMs, desktop: desk.times, phone: ph.times
    }, null, 1))
    const startMs = Math.min(desk.times[0].t, ph.times[0].t)
    return { marks, videoStopMs, startMs, desk: desk.times, ph: ph.times }
  } finally {
    await audio?.stop().catch(() => {}) // a failed take must not leave ffmpeg recording
    await app?.close().catch(() => {})
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const t = await main()
    const base = { videoStopMs: t.videoStopMs }
    const opts = { startMs: t.startMs }
    console.log(mux({ ...base, frames: t.ph }, {
      ...opts, frameDir: 'frames-phone', output: PHONE_OUT, audio: false,
      width: FRAME.w * SCALE, height: FRAME.h * SCALE
    }))
    console.log(mux({ ...base, frames: t.desk }, {
      ...opts, frameDir: 'frames-phone-desktop', output: DESKTOP_OUT, audio: true
    }))
    console.log('tap offsets from time zero (s):',
      Object.fromEntries(Object.entries(t.marks).map(([k, v]) => [k, ((v - t.startMs) / 1000).toFixed(2)])))
  } catch (err) {
    console.error('[remote] FAILED:', err)
    process.exitCode = 1
  }
}
