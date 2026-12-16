// Theme showcase. See scripts/demo/README.md.
//
// Puts the demo app in one mid-session state (Tavern on air, queue filled, pads visible).
// Captures the app window once per built-in theme at 2560x1440. Joins the three captures in
// diagonal bands with thin light seams. Each band has a chip "01 | DAYLIGHT" with the two
// swatch colours of the theme. Writes demo-out/final/themes.png, themes-1080.png and
// themes-sweep.mp4. The captures are real: the only edits are the band masks, seams and chips.
//
// `--compose-only` skips the capture and joins the last three captures in demo-out/themes/.
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchDemoApp, makeLog, importClips, buildScenes, waitForMusic, acceptDisclaimer, DEMO_OUT } from './drive.mjs'
import { silentSink } from './sink.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const FINAL = resolve(DEMO_OUT, 'final')
const SHOTS = resolve(DEMO_OUT, 'themes')
const W = 2560
const H = 1440
const SLANT = 0.3 // band edges lean: d = x + SLANT * y
const SWEEP_S = 6 // length of the sweep video
const SWEEP_MOVE_S = 5 // the seams move for this long, then hold
const CHIP_TOP = 1040 // chip top at 2560x1440: above the soundboard pads and the player bar
const ORDER = ['daylight', 'torchlit', 'nord-refined'] // left to right
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** BUILTIN_THEMES from store.ts, in ORDER. The source file is the single list of themes. */
function loadThemes() {
  const src = readFileSync(resolve(REPO, 'src/renderer/src/store.ts'), 'utf8')
  const re = /\{\s*id:\s*'([^']+)',\s*name:\s*'([^']+)',\s*swatch:\s*\['(#[0-9a-fA-F]{6})',\s*'(#[0-9a-fA-F]{6})'\]\s*\}/g
  const all = [...src.matchAll(re)].map((m) => ({ id: m[1], name: m[2], swatch: [m[3], m[4]] }))
  return ORDER.map((id) => {
    const t = all.find((x) => x.id === id)
    if (!t) throw new Error(`theme ${id} is not in BUILTIN_THEMES`)
    return t
  })
}

const ff = (args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`)
}
const fcFont = (pattern) => {
  const file = execFileSync('fc-match', ['-f', '%{file}', pattern], { encoding: 'utf8' }).trim()
  if (!file || !existsSync(file)) throw new Error(`no system font for "${pattern}"`)
  return file
}

// ---------------------------------------------------------------- capture (needs the GUI)

/** Put the app in the mid-session state: Tavern on air, queue filled, pads visible. */
async function midSession(page, log) {
  await page.keyboard.press('F1')
  await waitForMusic(page)
  log('state: Tavern on air')
  let queued = await page.locator('.queue-item').count()
  if (queued < 2) {
    // The scene did not fill Up Next. Queue the tracks from the library with a double click.
    for (const m of [/Ale and Anecdotes/i, /Dwarven Tavern/i]) {
      const row = page.locator('.row.song', { hasText: m })
      if (!(await row.count())) throw new Error(`no library row for ${m}: Up Next is not filled`)
      await row.first().dblclick()
    }
    await page.evaluate(() => window.getSelection()?.removeAllRanges())
    queued = await page.locator('.queue-item').count()
  }
  if (queued < 2) throw new Error(`Up Next holds ${queued} items, expected 2 or more`)
  log(`state: Up Next holds ${queued} items`)
  await page.evaluate(() => document.activeElement?.blur())
  await page.mouse.move(W / 2, H / 2)
}

/** Switch theme through the Settings dialog, the way a user does it. No restart. */
async function setTheme(page, theme) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.locator('.settings-tabs .seg', { hasText: 'Display' }).click()
  await page.getByRole('radio', { name: theme.name }).click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.locator('#settings-panel').waitFor({ state: 'detached' })
  await page.evaluate(() => document.activeElement?.blur())
  await page.mouse.move(W / 2, H / 2)
  await sleep(1200) // let transitions and the tag palette settle
  const attr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  const want = theme.id === 'nord-refined' ? null : theme.id
  if (attr !== want) throw new Error(`theme ${theme.id}: data-theme is ${attr}`)
}

async function capture(themes, log) {
  const silent = silentSink()
  let app
  try {
    log(`launch: ${silent.sink ? `silent, sink ${silent.sink}` : 'default sink'}`)
    const started = await launchDemoApp({ env: { ...process.env, ...silent.env } })
    app = started.app
    const { page } = started
    await acceptDisclaimer(page, log)
    await page.setViewportSize({ width: W, height: H })
    await sleep(1000)
    const vp = await page.evaluate(() => [innerWidth, innerHeight])
    if (vp[0] !== W || vp[1] !== H) throw new Error(`window is ${vp}, wanted ${W}x${H}`)
    await importClips({ page, log })
    await buildScenes({ page, log })
    await midSession(page, log)
    const files = []
    const hashes = new Set()
    for (const [i, t] of themes.entries()) {
      await setTheme(page, t)
      const file = shotPath(t, i)
      await page.screenshot({ path: file }) // the app window only
      const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
      if (hashes.has(hash)) throw new Error(`theme ${t.id} looks the same as an earlier capture`)
      hashes.add(hash)
      files.push(file)
      log(`capture: ${t.name} -> ${file}`)
    }
    return files
  } finally {
    await app?.close().catch(() => {})
    silent.close()
  }
}

const shotPath = (t, i) => resolve(SHOTS, `${String(i + 1).padStart(2, '0')}-${t.id}.png`)

// ---------------------------------------------------------------- composite (ffmpeg only)

/** Draw the chip "01 | NAME" and its two swatch squares on one capture. `cx` is the chip centre. */
function chipFilter(theme, index, cx, h, font) {
  const s = h / H
  const cw = Math.round(580 * s)
  const ch = Math.round(96 * s)
  const x = Math.round(cx - cw / 2)
  const y = Math.round(CHIP_TOP * s)
  const sq = Math.round(56 * s)
  const pad = Math.round(20 * s)
  const label = `${String(index + 1).padStart(2, '0')} | ${theme.name.toUpperCase()}`
  const textFile = resolve(SHOTS, `chip-${index}.txt`)
  writeFileSync(textFile, label)
  const [a, b] = theme.swatch.map((c) => `0x${c.slice(1)}`)
  const sy = y + Math.round((ch - sq) / 2)
  return [
    `drawbox=x=${x}:y=${y}:w=${cw}:h=${ch}:color=black@0.78:t=fill`,
    `drawbox=x=${x + pad - 2}:y=${sy - 2}:w=${sq * 2 + 4}:h=${sq + 4}:color=white@0.9:t=fill`,
    `drawbox=x=${x + pad}:y=${sy}:w=${sq}:h=${sq}:color=${a}:t=fill`,
    `drawbox=x=${x + pad + sq}:y=${sy}:w=${sq}:h=${sq}:color=${b}:t=fill`,
    `drawtext=fontfile=${font}:textfile=${textFile}:fontsize=${Math.round(44 * s)}:fontcolor=white:` +
      `x=${x + pad * 2 + sq * 2}:y=${y}+(${ch}-text_h)/2`
  ].join(',')
}

/**
 * Join three captures. `animate` false gives one frame with the final seams. `animate` true gives
 * a SWEEP_S video: both seams start at the right edge and move left to their final place.
 */
function composite({ files, themes, w, h, animate, out }) {
  const font = fcFont('Inter:bold')
  const s = w / W
  const D = w + SLANT * h // length of the d axis
  const finals = [D / 3, (2 * D) / 3]
  const start = D + 8 * s
  // Seam position along d. Animated: ease from the right edge to the final place.
  const u = `min(T/${SWEEP_MOVE_S},1)`
  const ease = `(3*${u}*${u}-2*${u}*${u}*${u})`
  const pos = (k) => (animate ? `(${start}-(${start}-${finals[k]})*${ease})` : String(finals[k]))
  const d = `(X+${SLANT}*Y)`
  const half = (3 * s).toFixed(2) // half seam width in d units
  // `past` is 255 where d is beyond the seam, with a soft edge. `seam` is 255 on the seam line.
  const past = (k) => `clip((${d}-${pos(k)})*128+128,0,255)`
  const seam = (k) => `clip((${half}-abs(${d}-${pos(k)}))*128,0,255)`
  const src = animate ? ['-loop', '1', '-framerate', '30', '-t', String(SWEEP_S)] : ['-loop', '1', '-framerate', '30', '-t', '0.2']
  const args = []
  for (const f of files) args.push(...src, '-i', f)
  const mask = (name, expr) => `color=c=black:s=${w}x${h}:r=30,format=gray,geq=lum='${expr}'${name}`
  const bounds = [[0, finals[0]], finals, [finals[1], D]]
  const chipRow = (CHIP_TOP + 48) * (h / H) // d = x + SLANT * y, so shift x by SLANT * y
  const chain = []
  for (const [i, t] of themes.entries()) {
    // The visible part of the band on the chip row, in x.
    const lo = Math.max(0, bounds[i][0] - SLANT * chipRow)
    const hi = Math.min(w, bounds[i][1] - SLANT * chipRow)
    const cx = (lo + hi) / 2
    chain.push(`[${i}:v]scale=${w}:${h}:flags=lanczos,format=rgba,${chipFilter(t, i, cx, h, font)}[img${i}]`)
  }
  chain.push(mask('[m1]', past(0)), mask('[m2]', past(1)), mask('[s1]', seam(0)), mask('[s2]', seam(1)))
  chain.push('[img1][m1]alphamerge[b1]', '[img2][m2]alphamerge[b2]')
  for (const k of [1, 2]) chain.push(`color=c=0xf2f4f8:s=${w}x${h}:r=30,format=rgba[white${k}]`, `[white${k}][s${k}]alphamerge[w${k}]`)
  chain.push('[img0][b1]overlay=shortest=1[o1]', '[o1][b2]overlay=shortest=1[o2]', '[o2][w1]overlay=shortest=1[o3]',
    `[o3][w2]overlay=shortest=1,format=${animate ? 'yuv420p' : 'rgb24'}[v]`) // yuv420p for H.264 only
  args.push('-filter_complex', chain.join(';'), '-map', '[v]')
  if (animate) args.push('-t', String(SWEEP_S), '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', out)
  else args.push('-frames:v', '1', out)
  ff(args)
}

function probeSize(file) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' }))
  return { w: j.streams[0].width, h: j.streams[0].height, dur: Number(j.format.duration) }
}

async function main() {
  const log = makeLog()
  const themes = loadThemes()
  mkdirSync(FINAL, { recursive: true })
  mkdirSync(SHOTS, { recursive: true })
  const files = process.argv.includes('--compose-only') ? themes.map(shotPath) : await capture(themes, log)
  for (const f of files) if (!existsSync(f)) throw new Error(`missing capture ${f}`)
  const still = resolve(FINAL, 'themes.png')
  const small = resolve(FINAL, 'themes-1080.png')
  const sweep = resolve(FINAL, 'themes-sweep.mp4')
  composite({ files, themes, w: W, h: H, animate: false, out: still })
  composite({ files, themes, w: 1920, h: 1080, animate: false, out: small })
  composite({ files, themes, w: 1920, h: 1080, animate: true, out: sweep })
  for (const [f, w, h] of [[still, W, H], [small, 1920, 1080], [sweep, 1920, 1080]]) {
    const got = probeSize(f)
    if (got.w !== w || got.h !== h) throw new Error(`${f} is ${got.w}x${got.h}, wanted ${w}x${h}`)
    log(`output: ${f} ${got.w}x${got.h}${f === sweep ? ` ${got.dur.toFixed(2)} s` : ''}`)
  }
}

try {
  await main()
} catch (err) {
  console.error('[themes] FAILED:', err)
  process.exitCode = 1
}
