// Pad latency probe driver. `npm run demo:latency` (build first, sandbox off).
//
// Starts the built app in the demo profile with QS_LATENCY_PROBE=1, imports the chains clip as an
// audio file, pins it to the global soundboard on key 1 (like a file pad in the real app), then
// presses key 1 ten times, 3 s apart. The app prints one `[probe] <stage> <id> <wall ms>` line per
// stage. The same run is recorded from the default sink monitor. The script prints the median of
// each stage, counted from the key press, and the median from the capture.
// With --load the run first plays music and two ambience layers and presses key 1 every 300 ms for 60 s,
// and prints the underruns and overflows of the speaker ring, the settled ring fill (exit 1 if it is over the start buffer by more than 20 ms) and the mixer pull gaps (exit 1 above 30 ms). Then it stops the sounds and measures as above.
// With --link the pad is the chains clip imported by link as a Soundboard item (unit P3b). The script waits for the app to store the audio, then presses as above, 15 s apart because the whole 14 s clip plays.
// See scripts/demo/README.md. Exit code 0 when the speaker time (last stage plus output latency) and the capture agree within 40 ms.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { launchDemoApp, makeLog, acceptDisclaimer, DEMO_OUT } from './drive.mjs'

const REPO = resolve(DEMO_OUT, '..')
const MEDIA = resolve(DEMO_OUT, 'media')
const RAW = resolve(DEMO_OUT, 'raw')
const PRESSES = 10
const LINK = process.argv.includes('--link')
const GAP_MS = LINK ? 15_000 : 3000 // a link pad is the whole 14 s clip, so presses wait for it to end
const AGREE_MS = 40
const GAP_LIMIT_MS = 30 // the steady clock keeps every mixer pull within 30 ms of the last (unit P2b)
const CHAINS_URL = 'https://www.youtube.com/watch?v=JpA620wcPxA'
const CHAINS_FILE = resolve(MEDIA, 'Horror Chains Rattle Sound Effect.mp3')
// The full clip is 14 s. Presses 3 s apart would overlap, and the capture could not tell where
// one sound starts. The probe pad is the first 2 s of it. It takes the same path in the app.
const PAD_FILE = resolve(MEDIA, 'latency-probe-pad.mp3')
const LOAD = process.argv.includes('--load')
const LOAD_MS = 60_000
const LOAD_PRESS_MS = 300
const START_MS = 40 // the monitor's start buffer in src/renderer/src/pcm-player.ts
const FILL_MARGIN_MS = 20 // the trim (unit P2c) holds the settled ring fill within this much of the start buffer
const LOAD_FILES = [
  { name: 'load-music.mp3', kind: 'track', src: 'sine=f=220:d=150,volume=0.3[a];sine=f=330:d=150,volume=0.2[b];[a][b]amix=inputs=2' },
  { name: 'load-amb1.mp3', kind: 'ambience', src: 'anoisesrc=d=150:c=pink:a=0.2,lowpass=f=1200' },
  { name: 'load-amb2.mp3', kind: 'ambience', src: 'anoisesrc=d=150:c=brown:a=0.3' }
]
const STAGES = ['trigger', 'spawn', 'byte', 'mixed', 'sent', 'worklet', 'speaker']

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }

function ensurePadFile(log) {
  mkdirSync(MEDIA, { recursive: true })
  if (existsSync(PAD_FILE)) return
  if (!existsSync(CHAINS_FILE)) {
    log('setup: downloading the chains clip to demo-out/media (once)')
    execFileSync(resolve(REPO, 'bin/yt-dlp'), [
      '--ffmpeg-location', resolve(REPO, 'bin'), '--no-playlist', '-x', '--audio-format', 'mp3',
      '-o', resolve(MEDIA, 'Horror Chains Rattle Sound Effect.%(ext)s'), CHAINS_URL
    ], { stdio: 'ignore', timeout: 240_000 })
  }
  execFileSync(resolve(REPO, 'bin/ffmpeg'), ['-y', '-loglevel', 'error', '-i', CHAINS_FILE, '-t', '2', PAD_FILE])
}

/** Make three long synthetic sounds (music and two ambience layers) in demo-out/media, once. */
function ensureLoadFiles() {
  for (const f of LOAD_FILES) {
    const out = resolve(MEDIA, f.name)
    if (existsSync(out)) continue
    execFileSync(resolve(REPO, 'bin/ffmpeg'), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', f.src, '-ac', '2', '-ar', '48000', out])
  }
}

const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
/** Mixer pull gaps (ms between two produceFrame calls) recorded in the main process while the probe is on. */
const gapReset = (app) => app.evaluate(() => { globalThis.__QS_PULL_GAPS.length = 0 })
async function gapReport(app, label) {
  const g = await app.evaluate(() => [...globalThis.__QS_PULL_GAPS])
  if (!g.length) throw new Error('no mixer pull gaps recorded')
  console.log(`${label}: mixer pull gaps n ${g.length} median ${median(g).toFixed(1)} p95 ${pct(g, 0.95).toFixed(1)} max ${Math.max(...g).toFixed(1)} ms, ${g.filter((x) => x > 30).length} over 30 ms`)
  return Math.max(...g)
}

const ringStats = (page) => page.evaluate(() => globalThis.__QS_PROBE_STATS ?? null)

/** Play the load and press key 1 every 300 ms. Prints the ring's underruns and overflows over the load. */
async function runLoad(app, page, log) {
  ensureLoadFiles()
  for (const f of LOAD_FILES) {
    const r = await page.evaluate((a) => window.api.library.addFilePaths([a.p], { kind: a.kind }), { p: resolve(MEDIA, f.name), kind: f.kind })
    if (!r.ok || r.added !== 1) throw new Error(`load file import failed: ${f.name} ${JSON.stringify(r)}`)
  }
  await page.evaluate(async (names) => {
    const lib = await window.api.library.get()
    const find = (n) => { const s = lib.songs.find((x) => x.title.includes(n)); if (!s) throw new Error(`${n} is not in the library`); return s }
    await window.api.player.play(find(names[0]))
    await window.api.ambience.play('load1', find(names[1]), 0.5)
    await window.api.ambience.play('load2', find(names[2]), 0.5)
  }, LOAD_FILES.map((f) => f.name.replace('.mp3', '')))
  log('load: music and two ambience layers playing, warming up 6 s')
  await sleep(6000)
  const base = await ringStats(page)
  await gapReset(app)
  if (!base) throw new Error('no ring stats from the speaker worklet (is the monitor on?)')
  const fills = []
  let presses = 0
  const t0 = Date.now()
  let nextStat = t0 + 1000
  let seen = base.underruns
  const when = [] // seconds into the load at which the ring reported a new underrun
  while (Date.now() - t0 < LOAD_MS) {
    await page.keyboard.press('1')
    presses += 1
    if (Date.now() >= nextStat) { const s = await ringStats(page); if (s) { fills.push(s.fillMs); if (s.underruns > seen) { when.push(((Date.now() - t0) / 1000).toFixed(0)); seen = s.underruns } } nextStat += 1000 }
    await sleep(LOAD_PRESS_MS)
  }
  await sleep(1500)
  const end = await ringStats(page)
  const under = end.underruns - base.underruns
  const over = end.overflows - base.overflows
  console.log(`\nLoad: ${presses} presses in ${LOAD_MS / 1000} s, music + 2 ambience layers`)
  const maxGap = await gapReport(app, 'Load')
  console.log(`load underruns ${under} overflows ${over} ring fill ms min ${Math.min(...fills)} median ${median(fills)} max ${Math.max(...fills)}`)
  const settled = median(fills.slice(-10))
  console.log(`settled ring fill (median of the last 10 s of load): ${settled} ms, start buffer ${START_MS} ms, ${end.trims ?? 0} trims (limit ${START_MS + FILL_MARGIN_MS} ms): ${settled <= START_MS + FILL_MARGIN_MS ? 'OK' : 'FAIL'}`)
  if (when.length) console.log(`underrun seen at ${when.join(', ')} s into the load`)
  await page.evaluate(async () => {
    await window.api.player.stop()
    await window.api.ambience.stop('load1')
    await window.api.ambience.stop('load2')
  })
  await sleep(4000)
  if (under > 0 || maxGap > GAP_LIMIT_MS || settled > START_MS + FILL_MARGIN_MS) process.exitCode = 1
}

function monitorSource() {
  const sink = execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim()
  if (!sink) throw new Error('pactl reports no default sink')
  return `${sink}.monitor`
}

/** Compare the main-process clock with the renderer clock. Returns the smallest gap in ms. */
async function clockGap(app, page) {
  let best = Infinity
  for (let i = 0; i < 30; i += 1) {
    const a = await app.evaluate(() => Date.now())
    const r = await page.evaluate(() => performance.timeOrigin + performance.now())
    const b = await app.evaluate(() => Date.now())
    best = Math.min(best, Math.abs(r - (a + b) / 2) - (b - a) / 2)
  }
  return Math.max(0, best)
}

async function main() {
  const log = makeLog()
  if (!LINK) ensurePadFile(log)
  mkdirSync(RAW, { recursive: true })
  const lines = [] // { stage, id, ms }
  const outputs = [] // renderer: output and base latency in ms
  const onText = (text) => {
    for (const l of text.split('\n')) {
      let m = /^\[probe\] (\w+) (\S+) ([\d.]+)$/.exec(l.trim())
      if (m) lines.push({ stage: m[1], id: m[2], ms: Number(m[3]) })
      m = /^\[probe\] latency \S+ output=([\d.]+) base=([\d.]+)$/.exec(l.trim())
      if (m) outputs.push({ output: Number(m[1]), base: Number(m[2]) })
    }
  }
  let app
  try {
    const env = { ...process.env, XDG_CONFIG_HOME: resolve(DEMO_OUT, 'xdg-config'), QS_LATENCY_PROBE: '1' }
    const started = await launchDemoApp({ env })
    app = started.app
    const page = started.page
    app.on('console', (m) => onText(m.text()))
    page.on('console', (m) => onText(m.text()))
    await page.evaluate(() => { globalThis.__QS_LATENCY_PROBE = true })
    await acceptDisclaimer(page, log)
    if (LINK) {
      const res = await page.evaluate((u) => window.api.library.addUrl(u, { kind: 'sfx' }), CHAINS_URL)
      if (!res.ok) throw new Error(`link import failed: ${JSON.stringify(res)}`)
      const t0 = Date.now()
      let song
      while (Date.now() - t0 < 90_000) {
        song = await page.evaluate(async () => (await window.api.library.get()).songs.find((x) => /chains/i.test(x.title)))
        if (song?.localCopy) break
        await sleep(500)
      }
      if (!song?.localCopy) throw new Error('the app did not store the link audio within 90 s')
      log(`setup: link stored after ${((Date.now() - t0) / 1000).toFixed(1)} s as ${song.localCopy}, link kept: ${song.url} (${song.sourceType})`)
    } else {
      const res = await page.evaluate((p) => window.api.library.addFilePaths([p], { kind: 'sfx' }), PAD_FILE)
      if (!res.ok || res.added !== 1) throw new Error(`file import failed: ${JSON.stringify(res)}`)
    }
    const rss = () => app.evaluate(() => process.memoryUsage().rss / 1048576)
    const rssBefore = await rss()
    await page.evaluate(async () => {
      const lib = await window.api.library.get()
      const song = lib.songs.find((x) => /latency-probe-pad|chains/i.test(x.title))
      if (!song) throw new Error('probe pad is not in the library')
      const item = await window.api.soundboard.add(song.id)
      await window.api.soundboard.update(item.id, { hotkey: '1' })
    })
    log('setup: probe pad pinned to the global soundboard on key 1')
    await sleep(1500) // the app decodes the pad in the background (unit P3a)
    const rssAfter = await rss()
    console.log(`main process RSS: ${rssBefore.toFixed(0)} MB before the pad, ${rssAfter.toFixed(0)} MB after it is warm`)
    await page.evaluate(() => document.activeElement?.blur())

    if (LOAD) await runLoad(app, page, log)
    await page.evaluate(() => document.activeElement?.blur())

    const gap = await clockGap(app, page)
    log(`clock: main and renderer wall clocks differ by ${gap.toFixed(1)} ms (limit 5 ms)`)
    if (gap > 5) throw new Error(`the renderer and main clocks differ by ${gap.toFixed(1)} ms`)

    // One warm-up press, not counted: the first press of a session loads the codec and the cache.
    await page.keyboard.press('1')
    await sleep(GAP_MS + 1000)

    const file = resolve(RAW, 'latency-audio.mkv')
    const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-y', '-f', 'pulse', '-i', monitorSource(),
      '-ac', '2', '-ar', '48000', '-copyts', '-c:a', 'pcm_s16le', file], { stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    ff.stderr.on('data', (d) => { err += d })
    for (let i = 0; i < 100 && !/size=|time=/.test(err); i += 1) await sleep(50)
    if (!/size=|time=/.test(err)) throw new Error(`audio capture did not start:\n${err}`)
    await sleep(1500)
    const runStart = Date.now()
    await gapReset(app)
    const presses = []
    for (let i = 0; i < PRESSES; i += 1) {
      presses.push(Date.now())
      await page.keyboard.press('1')
      await sleep(GAP_MS)
    }
    await sleep(1500)
    await new Promise((res) => { ff.on('close', res); ff.stdin.write('q') })
    log(`run: ${PRESSES} presses done`)
    await gapReport(app, 'Run')

    // ---- capture: first sound after each press
    const start = Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_entries', 'stream=start_time', file],
      { encoding: 'utf8' })).streams[0].start_time)
    const sd = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-60dB:d=0.02', '-f', 'null', '-'],
      { encoding: 'utf8', maxBuffer: 1 << 28 })
    const ends = [...sd.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]))
      .map((e) => (e > 1e6 ? e * 1000 : (start + e) * 1000))
    if (start < 1e6) throw new Error(`capture clock is not wall-clock (start_time ${start}); cannot compare`)
    const capture = presses.map((p) => {
      const e = ends.find((x) => x >= p - 50)
      if (e === undefined || e - p > GAP_MS) throw new Error(`no sound found after press at ${p}`)
      return e - p
    })

    // ---- stage lines, paired by order after the run start
    const per = Object.fromEntries(STAGES.map((s) => [s, []]))
    for (const s of STAGES) {
      if ((s === 'spawn' || s === 'byte') && !lines.some((l) => l.stage === s && l.ms >= runStart - 50 && l.id.startsWith('sfx:'))) {
        per[s] = null // a warm pad (unit P3a) starts no ffmpeg, so these stages never fire
        continue
      }
      const got = lines.filter((l) => l.stage === s && l.ms >= runStart - 50 && (s === 'worklet' || s === 'speaker' || l.id.startsWith('sfx:')))
      got.sort((a, b) => a.ms - b.ms)
      if (s === 'worklet' || s === 'speaker') {
        // A long pad has quiet gaps, and the worklet reports each sound after 0.5 s of quiet. Take the first report after each press.
        presses.forEach((p, i) => {
          const l = got.find((x) => x.ms >= p - 50 && x.ms < (presses[i + 1] ?? Infinity) - 50)
          if (!l) throw new Error(`stage ${s}: no line after press ${i + 1}`)
          per[s].push(l.ms - p)
        })
        continue
      }
      if (got.length !== PRESSES) throw new Error(`stage ${s}: expected ${PRESSES} lines, got ${got.length}`)
      got.forEach((l, i) => per[s].push(l.ms - presses[i]))
    }
    const outLat = median(outputs.filter((_, i) => i >= outputs.length - PRESSES).map((o) => o.output))
    const baseLat = median(outputs.slice(-PRESSES).map((o) => o.base))

    // ---- table
    const rows = []
    let prev = 0
    for (const s of STAGES.slice(0, 6)) {
      if (!per[s]) { rows.push([s, null, null, null, null]); continue }
      const m = median(per[s])
      rows.push([s, m, m - prev, Math.min(...per[s]), Math.max(...per[s])])
      prev = m
    }
    const capM = median(capture)
    const ring = await ringStats(page)
    if (ring && !LOAD) console.log(`ring fill at the end of the run: ${ring.fillMs} ms, ${ring.trims ?? 0} trims, ${ring.underruns} underruns`)
    console.log('\nPad latency, key press to stage (median of 10 presses, ms)')
    console.log('stage      from press   step    min    max')
    for (const [s, m, step, lo, hi] of rows) {
      if (m === null) { console.log(`${s.padEnd(10)}       n/a (warm pad: no ffmpeg start)`); continue }
      console.log(`${s.padEnd(10)} ${m.toFixed(0).padStart(9)} ${step.toFixed(0).padStart(6)} ${lo.toFixed(0).padStart(6)} ${hi.toFixed(0).padStart(6)}`)
    }
    const sp = median(per.speaker)
    console.log(`speaker    ${sp.toFixed(0).padStart(9)}  (worklet sample at the output device: worklet + output latency)`)
    console.log(`capture    ${capM.toFixed(0).padStart(9)}  (PipeWire monitor, first sound above -60 dB; min ${Math.min(...capture).toFixed(0)}, max ${Math.max(...capture).toFixed(0)})`)
    console.log(`output latency (AudioContext.outputLatency): ${outLat.toFixed(1)} ms, base latency: ${baseLat.toFixed(1)} ms`)
    // The worklet is not the speaker: the sound still crosses the output latency. So the check
    // uses the speaker time (worklet + output latency). The raw worklet gap is printed too.
    const wl = rows[5][1]
    const diff = Math.abs(capM - sp)
    console.log(`worklet vs capture: ${Math.abs(capM - wl).toFixed(0)} ms apart (the output latency is the rest)`)
    console.log(`speaker ${sp.toFixed(0)} ms vs capture ${capM.toFixed(0)} ms: differ by ${diff.toFixed(0)} ms (limit ${AGREE_MS} ms): ${diff <= AGREE_MS ? 'OK' : 'FAIL'}`)
    if (diff > AGREE_MS) process.exitCode = 1
  } catch (e) {
    console.error('[latency] FAILED:', e)
    process.exitCode = 1
  } finally {
    await app?.close().catch(() => {})
  }
}

await main()
