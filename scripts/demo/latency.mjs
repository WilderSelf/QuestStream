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
// With --music the script measures a music start the way a user does it (units M1, M3): while track A plays, it drags link
// track B from the library into Up Next with the mouse, and clicks B's Play button. It runs 5 cold starts (Play about 1 s after the
// drop, before the head of B is ready) and 5 head starts (Play 10 s after the drop), and prints the first-sound and audible medians,
// the speaker stage, the count of yt-dlp and ffmpeg children, and the main process RSS before and after 4 heads.
// With --select the head starts also click B's row before Play (the old prefetch trigger, to show the held processes of the old code).
// With --ambience the script measures the loop point of an ambience layer (unit M4). It serves a 4 s tone from 127.0.0.1 and imports it
// as a link. First it plays the layer from the link, with no scene on air (nothing is stored), and captures 3 loop points: the respawn gap.
// Then it puts a scene with that layer on air, waits for the stored copy, plays the layer again and captures 3 loops. Both captures
// print each silence over 20 ms after the first sound. The stored loop must have none (exit 1 if it has).
// See scripts/demo/README.md. Exit code 0 when the speaker time (last stage plus output latency) and the capture agree within 40 ms.
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { silentSink } from './record.mjs'
import { launchDemoApp, makeLog, acceptDisclaimer, DEMO_OUT, CLIPS } from './drive.mjs'

// A capture stops itself after this long, even if this script dies without cleanup. Without it, a
// crashed run left ffmpeg recording all desktop sound for hours (found 2026-12-15).
const MAX_CAPTURE_SEC = 900

// Each live pulse capture. A SIGINT or SIGTERM handler (Playwright's, or silentSink()'s) calls
// process.exit, so the finally blocks that send 'q' never run. The exit handler stops the rest.
const captures = new Set()
process.on('exit', () => { for (const ff of captures) ff.kill('SIGTERM') })

/** Start an ffmpeg pulse capture with these args. The exit handler kills it if it is still live. */
function startCapture(args) {
  const ff = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] })
  captures.add(ff)
  ff.on('close', () => captures.delete(ff))
  return ff
}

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
const MUSIC = process.argv.includes('--music')
const AMBIENCE = process.argv.includes('--ambience')
const SELECT = process.argv.includes('--select')
// Modes of --music, by how long after the drop Play is clicked: cold about 0.8 s, drop1 about 1 s, drop2 about 2 s, head 10 s (unit M3).
const MODES = (process.argv.find((a) => a.startsWith('--modes='))?.slice(8) ?? 'cold,drop1,drop2,head').split(',')
const EXTRA_WAIT_MS = { cold: 0, drop1: 300, drop2: 1300 } // after the drop and its 0.5 s animation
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
  // DEMO_SINK names a sink to capture in place of the default, for example a null sink for a silent take.
  const sink = process.env.DEMO_SINK || execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim()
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


// ---------------------------------------------------------------- --music (unit M1)

const MUSIC_RUNS = 5 // per mode
const HEAD_WAIT_MS = 10_000 // Play comes this long after the drop in the head mode: the head of B is ready by then
const MUSIC_TAIL_MS = 12_000 // capture time kept after the click: covers a cold start plus the level 3 s later
const WIN_MS = 50
const HEAD_AUDIBLE_LIMIT_MS = 150 // the milestone-3 target for a start with its head ready
const AUDIBLE_DB = 10 // audible = within this many dB of the track's own level
const FLOOR_DB = -60 // first sound = a window above this level
const LEVEL_AFTER_MS = 3000 // the track's level is read this long after its first sound
const LEVEL_SPAN_MS = 1000
const track = (key) => CLIPS.find((c) => c.key === key)

/** Pointer path with small steps, so dnd-kit's 5 px activation distance is met and the drop target sees the move. */
async function dragTo(page, from, to) {
  const a = await from.boundingBox()
  const b = await to.boundingBox()
  if (!a || !b) throw new Error('drag: source or target has no box')
  const [ax, ay, bx, by] = [a.x + a.width / 2, a.y + a.height / 2, b.x + b.width / 2, b.y + b.height / 2]
  await page.mouse.move(ax, ay)
  await page.mouse.down()
  for (let i = 1; i <= 12; i += 1) { await page.mouse.move(ax + ((bx - ax) * i) / 12, ay + ((by - ay) * i) / 12); await sleep(20) }
  await page.mouse.up()
  const up = Date.now() - 0
  await sleep(500) // the drop animation and the store update
  return up
}

/** 50 ms RMS (dBFS) of a mono s16 capture, one value per 10 ms hop. Window k starts at k * 10 ms. */
function levels(pcm) {
  const n = pcm.length >> 1
  const hop = 480
  const win = (48 * WIN_MS)
  const cum = new Float64Array(n + 1)
  for (let i = 0; i < n; i += 1) { const v = pcm.readInt16LE(i * 2) / 32768; cum[i + 1] = cum[i] + v * v }
  const db = []
  for (let s = 0; s + win <= n; s += hop) db.push(10 * Math.log10(Math.max(1e-12, (cum[s + win] - cum[s]) / win)))
  return db
}

/** First sound and audible window in a level list, scanning windows from..to. Returns window indexes and the track level. */
function findOnset(db, from, to, label) {
  let first = -1
  for (let k = from; k < to; k += 1) if (db[k] > FLOOR_DB) { first = k; break }
  if (first < 0) throw new Error(`${label}: no sound`)
  // The track's level: mean power over a 1 s span, 3 s after its first sound.
  const l0 = first + LEVEL_AFTER_MS / 10
  const l1 = Math.min(db.length, l0 + LEVEL_SPAN_MS / 10)
  if (l1 - l0 < LEVEL_SPAN_MS / 10 / 2) throw new Error(`${label}: the audio ends before the level span`)
  const ref = 10 * Math.log10(db.slice(l0, l1).reduce((a, d) => a + 10 ** (d / 10), 0) / (l1 - l0))
  if (ref < FLOOR_DB + 20) throw new Error(`${label}: the track is quiet at +3 s (${ref.toFixed(0)} dBFS)`)
  let aud = -1
  for (let k = first; k < to; k += 1) if (db[k] >= ref - AUDIBLE_DB) { aud = k; break }
  if (aud < 0) throw new Error(`${label}: the sound never became audible (level ${ref.toFixed(1)} dBFS)`)
  return { first, aud, ref }
}

/**
 * The clip's own lead: decode its first seconds the way the app streams it (yt-dlp pipe, then ffmpeg with the same
 * -af chain, 48 kHz stereo s16le) and find the first sound and audible windows. The app cannot play sound the clip does not hold.
 */
function clipLead(url) {
  const src = readFileSync(resolve(REPO, 'src/main/bot/effects.ts'), 'utf8')
  const af = /const LOUDNORM = '([^']+)'/.exec(src)?.[1]
  if (!af) throw new Error('LOUDNORM not found in src/main/bot/effects.ts')
  let ff
  for (let attempt = 0; attempt < 3; attempt += 1) { // YouTube sometimes answers 403 once
    ff = spawnSync('sh', ['-c', '"$0" -f bestaudio/best -o - --quiet --no-warnings --no-playlist -- "$1" | "$2" -i pipe:0 -t 12 -af "$3" -ar 48000 -ac 2 -f s16le -loglevel error pipe:1',
    resolve(REPO, 'bin/yt-dlp'), url, resolve(REPO, 'bin/ffmpeg'), af], { maxBuffer: 1 << 28 })
    if (ff.status === 0) break
  }
  if (ff.status !== 0) throw new Error(`lead decode failed: ${ff.stderr}`)
  const mono = Buffer.alloc(ff.stdout.length / 2)
  for (let i = 0; i < mono.length / 2; i += 1) mono.writeInt16LE(Math.round((ff.stdout.readInt16LE(i * 4) + ff.stdout.readInt16LE(i * 4 + 2)) / 2), i * 2)
  const o = findOnset(levels(mono), 0, Infinity, url)
  return { first: o.first * 10, audible: o.aud * 10, level: o.ref, peak: peakOnset(mono, 0) }
}

const PEAK_LIMIT = 0.001 * 32768 // the speaker worklet reports the first sample above this (-60 dBFS peak)

/** Index of the first mono s16 sample at or after `from` whose size is over the worklet's threshold, as ms from sample 0. */
function peakOnset(pcm, from) {
  const n = pcm.length >> 1
  for (let i = from; i < n; i += 1) if (Math.abs(pcm.readInt16LE(i * 2)) > PEAK_LIMIT) return i / 48
  return -1
}

/** Read the capture, and for each click return first-sound and audible times in ms from the click. */
function analyseMusic(file, clicks) {
  const start = Number(JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_entries', 'stream=start_time', file],
    { encoding: 'utf8' })).streams[0].start_time)
  if (start < 1e6) throw new Error(`capture clock is not wall-clock (start_time ${start}); cannot compare`)
  const raw = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-ac', '1', '-f', 's16le', '-'],
    { maxBuffer: 1 << 30 })
  if (raw.status !== 0) throw new Error(`ffmpeg decode of the capture failed: ${raw.stderr}`)
  const db = levels(raw.stdout)
  const at = (wallMs) => Math.round((wallMs - start * 1000) / 10) // window index at a wall time
  return clicks.map((t0, i) => {
    const from = Math.max(0, at(t0 - 50))
    const to = Math.min(db.length, at(t0 + MUSIC_TAIL_MS))
    // The capture is the whole output. Another app (or a track that did not pause) would give a false first sound.
    const before = db.slice(Math.max(0, at(t0 - 1000)), from)
    if (before.some((d) => d > FLOOR_DB)) throw new Error(`run ${i + 1}: sound before the click (peak window ${Math.max(...before).toFixed(0)} dBFS): another app is playing, or the old track did not pause`)
    const { first, aud, ref } = findOnset(db, from, to, `run ${i + 1}`)
    // The same detector as the speaker worklet: the first sample over -60 dBFS (peak). It starts a little before the RMS window.
    const p0 = Math.max(0, Math.round(((t0 - 50) - start * 1000) * 48))
    const peak = peakOnset(raw.stdout, p0)
    if (peak < 0) throw new Error(`run ${i + 1}: no sample over the worklet threshold`)
    return { first: (start * 1000 + first * 10) - t0, audible: (start * 1000 + aud * 10) - t0, level: ref, peak: (start * 1000 + peak) - t0 }
  })
}

/** Drive one start. mode is 'cold' or 'head'. Returns the wall time of the click on B's Play button. */
async function musicRun(app, page, mode, log, kids, drops) {
  const A = track('ale')
  const B = track('tavern')
  const lib = (c) => page.locator('.row.song', { hasText: c.match }).first()
  const queue = page.locator('.pane-body').filter({ has: page.locator('.queue-item, .empty-hint') }).first()
  // A clean start: clear Up Next (this stops the player and empties the Up Next order).
  const clear = page.getByRole('button', { name: 'Clear queue' })
  if (await clear.isEnabled()) await clear.click()
  await sleep(500)
  // Track A: drag it in, press its Play, wait until it sounds.
  await dragTo(page, lib(A), queue)
  // force: a demo window that is not in front stops animation frames, so the stability wait times out.
  await page.getByRole('button', { name: /^Play .*Ale and Anecdotes/i }).click({ force: true })
  await page.waitForFunction(() => document.querySelector('.np-info .a')?.textContent?.includes('Streaming to voice'), null, { polling: 100, timeout: 60_000 })
  // A's own head job may still run: wait until it ends, so only A's stream is counted.
  for (let i = 0; i < 100 && ((await app.evaluate(() => globalThis.__QS_HEADS?.().jobs ?? 0)) > 0); i += 1) await sleep(100)
  await sleep(3000)
  const kidsA = await childCount(app) // A's own yt-dlp and ffmpeg
  if (mode !== 'head') {
    // Silence A first, so Play can come soon after the drop: the head of B (a lookup of 1.1-1.4 s, then a decode) is not ready yet.
    await page.evaluate(() => window.api.player.pause())
    await sleep(1500)
  }
  // Track B: drag it from the library into Up Next while A plays.
  const dropAt = await dragTo(page, lib(B), queue)
  const row = page.locator('.queue-item', { hasText: B.match })
  await row.waitFor({ timeout: 5000 })
  if (mode === 'head') {
    if (SELECT) await row.locator('.title, .meta').first().click() // select the row (not its Play button): the old code prefetched it
    await sleep(HEAD_WAIT_MS)
    const st = await app.evaluate(() => globalThis.__QS_HEADS?.() ?? null)
    kids.push({ before: kidsA, after: await childCount(app), heads: st?.heads ?? -1, jobs: st?.jobs ?? -1 })
    // Silence A so B's first sound can be heard in the capture.
    await page.evaluate(() => window.api.player.pause())
    await sleep(1500)
  }
  if (mode !== 'head') await sleep(EXTRA_WAIT_MS[mode])
  const btn = page.getByRole('button', { name: /^Play .*Dwarven Tavern/i })
  const box = await btn.boundingBox()
  if (!box) throw new Error('B Play button has no box')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await sleep(200)
  const t0 = Date.now()
  await page.mouse.click(x, y)
  drops.push(t0 - dropAt)
  log(`music ${mode}: clicked Play on B, ${t0 - dropAt} ms after the drop`)
  await sleep(MUSIC_TAIL_MS)
  return t0
}

/** yt-dlp and ffmpeg processes below the app's main process, at any depth. Electron's own helpers are not counted. */
async function childCount(app) {
  const pid = await app.evaluate(() => process.pid)
  // yt-dlp is a Python zipapp, so its command name is python3: match the program name anywhere in the arguments.
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), args: m[3] }))
  const below = new Set([pid])
  for (let grew = true; grew;) { grew = false; for (const r of rows) if (below.has(r.ppid) && !below.has(r.pid)) { below.add(r.pid); grew = true } }
  return rows.filter((r) => below.has(r.pid) && /(^|\/)(yt-dlp|ffmpeg)(\s|$)/.test(r.args.split(' --')[0])).length
}

/** Four heads at once: main process RSS and child count before and after, and the bytes the cache reports. */
async function headMemory(app, page, log) {
  const clear = page.getByRole('button', { name: 'Clear queue' })
  if (await clear.isEnabled()) await clear.click() // stops the player and sends an empty Up Next order
  await sleep(3000)
  const rss = () => app.evaluate(() => process.memoryUsage().rss / 1048576)
  const before = { rss: await rss(), kids: await childCount(app) }
  const titles = [/Ale and Anecdotes/i, /Dwarven Tavern/i, /Dungeon Ambience/i, /Chains/i]
  const songs = await page.evaluate(async (res) => {
    const lib = await window.api.library.get()
    return res.map((r) => lib.songs.find((s) => new RegExp(r[0], r[1]).test(s.title)))
  }, titles.map((t) => [t.source, t.flags]))
  if (songs.some((x) => !x)) throw new Error('four library tracks are needed for the memory check')
  const t0 = Date.now()
  await page.evaluate((list) => window.api.player.setUpNext(list), songs) // the order the store sends for a queue of 4
  let st
  while (Date.now() - t0 < 90_000) {
    st = await app.evaluate(() => globalThis.__QS_HEADS())
    if (st.heads === 4 && st.jobs === 0) break
    await sleep(250)
  }
  if (st.heads !== 4 || st.jobs !== 0) throw new Error(`the 4 heads were not ready in 90 s: ${JSON.stringify(st)}`)
  const readyMs = Date.now() - t0
  await sleep(1500)
  const after = { rss: await rss(), kids: await childCount(app) }
  console.log(`\n4 heads ready ${(readyMs / 1000).toFixed(1)} s after the order was sent. Cache: ${st.heads} heads, ${(st.bytes / 1048576).toFixed(2)} MB (cap 6.5 MB).`)
  console.log(`main process RSS ${before.rss.toFixed(0)} MB before, ${after.rss.toFixed(0)} MB after (${(after.rss - before.rss).toFixed(1)} MB). yt-dlp and ffmpeg children (nothing plays): ${before.kids} before, ${after.kids} after.`)
  if (after.kids !== 0) process.exitCode = 1
  if (st.bytes > 6.5 * 1048576) process.exitCode = 1
}

async function runMusic(app, page, lines, log) {
  page.on('dialog', (d) => void d.accept()) // "Clear the queue?"
  for (const key of ['ale', 'tavern', 'dungeon', 'chains']) { // the last two only fill the 4-head memory check
    const c = track(key)
    const r = await page.evaluate((u) => window.api.library.addUrl(u, { kind: 'track' }), c.url)
    if (!r.ok) throw new Error(`import of ${key} failed: ${JSON.stringify(r)}`)
  }
  const t0 = Date.now()
  while (Date.now() - t0 < 240_000) {
    const n = await page.evaluate(() => window.api.library.get().then((l) => l.songs.filter((s) => /Ale and Anecdotes|Dwarven Tavern|Dungeon Ambience|Chains/i.test(s.title)).length))
    if (n >= 4) break
    await sleep(1000)
  }
  log('music: the four tracks are in the library')
  await page.locator('.row.song', { hasText: track('tavern').match }).first().waitFor({ timeout: 10_000 })
  await sleep(1500) // let the list settle after the import toasts
  const gap = await clockGap(app, page)
  log(`clock: main and renderer wall clocks differ by ${gap.toFixed(1)} ms (limit 5 ms)`)
  if (gap > 5) throw new Error(`the renderer and main clocks differ by ${gap.toFixed(1)} ms`)
  const lead = clipLead(track('tavern').url)
  console.log(`clip lead (decoded with the app's stream args): first sound ${lead.first} ms, audible ${lead.audible} ms, level ${lead.level.toFixed(1)} dBFS`)
  const file = resolve(RAW, 'latency-music.mkv')
  const ff = startCapture(['-hide_banner', '-loglevel', 'info', '-y', '-f', 'pulse', '-t', String(MAX_CAPTURE_SEC), '-i', monitorSource(),
    '-ac', '2', '-ar', '48000', '-copyts', '-c:a', 'pcm_s16le', file])
  let err = ''
  ff.stderr.on('data', (d) => { err += d })
  for (let i = 0; i < 100 && !/size=|time=/.test(err); i += 1) await sleep(50)
  if (!/size=|time=/.test(err)) throw new Error(`audio capture did not start:\n${err}`)
  const plan = MODES.flatMap((m) => Array(MUSIC_RUNS).fill(m))
  const drops = [] // ms from the drop to the Play click, per run
  const clicks = []
  const kids = [] // per head run: yt-dlp and ffmpeg children before the drop (A only) and after the head of B is ready
  try {
    for (const mode of plan) clicks.push(await musicRun(app, page, mode, log, kids, drops))
  } catch (e) {
    await page.screenshot({ path: resolve(RAW, 'latency-music-fail.png') }).catch(() => {}) // app window only
    throw e
  } finally {
    await new Promise((res) => { ff.on('close', res); ff.stdin.write('q') })
  }
  const res = analyseMusic(file, clicks)
  const out = Object.fromEntries(MODES.map((m) => [m, []]))
  const stages = ['trigger', 'spawn', 'byte', 'mixed', 'sent', 'worklet', 'speaker']
  plan.forEach((mode, i) => {
    const t = clicks[i]
    const trig = lines.find((l) => l.stage === 'trigger' && l.ms >= t - 50 && /^music:/.test(l.id))
    const st = {}
    if (trig) for (const s of stages) { const l = lines.find((x) => x.stage === s && x.id === trig.id); if (l) st[s] = l.ms - t }
    // The speaker worklet marks the first sound after 0.5 s of quiet. Take the first mark after this click.
    const wl = lines.find((l) => l.stage === 'worklet' && l.ms >= t - 50 && l.ms < (clicks[i + 1] ?? Infinity) - 50)
    const sp = wl && lines.find((l) => l.stage === 'speaker' && l.id === wl.id)
    if (!wl || !sp) throw new Error(`run ${i + 1}: the speaker worklet marked no sound after the click`)
    st.worklet = wl.ms - t
    st.speaker = sp.ms - t
    out[mode].push({ ...res[i], drop: drops[i], app: res[i].first - lead.first, appAudible: res[i].audible - lead.audible, appPeak: res[i].peak - lead.peak, st })
  })
  console.log('\nMusic start, click on Play in Up Next to sound (ms). capture = as heard. app = capture minus the clip lead.')
  console.log('mode         run  capture first  capture audible  app first  app audible  level dBFS')
  for (const mode of MODES) {
    out[mode].forEach((r, i) => console.log(`${mode.padEnd(12)} ${String(i + 1).padStart(3)} ${r.first.toFixed(0).padStart(14)} ${r.audible.toFixed(0).padStart(16)} ${r.app.toFixed(0).padStart(10)} ${r.appAudible.toFixed(0).padStart(12)} ${r.level.toFixed(1).padStart(11)}`))
  }
  console.log(`\nmedian of ${MUSIC_RUNS}   capture first  capture audible  app first  app audible`)
  for (const mode of MODES) {
    const m = (k) => median(out[mode].map((r) => r[k])).toFixed(0)
    console.log(`${mode.padEnd(12)} ${m('first').padStart(14)} ${m('audible').padStart(16)} ${m('app').padStart(10)} ${m('appAudible').padStart(12)}`)
  }
  // The speaker stage marks the first sample over -60 dBFS in the mix, and the clip's own quiet start is part of it. So the clip lead comes off both sides.
  console.log(`\nclip lead, first sample over -60 dBFS: ${lead.peak.toFixed(0)} ms. The same detector runs on the capture (peak) and in the speaker worklet.`)
  console.log('mode         run  capture peak  speaker  app (capture peak - lead)  app (speaker - lead)')
  for (const mode of MODES) {
    out[mode].forEach((r, i) => console.log(`${mode.padEnd(12)} ${String(i + 1).padStart(3)} ${r.peak.toFixed(0).padStart(13)} ${r.st.speaker.toFixed(0).padStart(8)} ${r.appPeak.toFixed(0).padStart(26)} ${(r.st.speaker - lead.peak).toFixed(0).padStart(20)}`))
  }
  console.log('\nprobe stages, median ms from the click (mark in the main process and the renderer; negative = before the click)')
  console.log('mode         ' + stages.map((s) => s.padStart(9)).join(''))
  for (const mode of MODES) {
    const cells = stages.map((s) => { const v = out[mode].map((r) => r.st[s]).filter((x) => x !== undefined); return (v.length ? median(v).toFixed(0) : 'n/a').padStart(9) })
    console.log(`${mode.padEnd(12)} ${cells.join('')}`)
  }
  // The old "first sound" window is late on a quiet start: a 50 ms RMS window needs more energy than one sample over the threshold.
  console.log(`\nthe 50 ms RMS window finds the first sound ${median(Object.values(out).flat().map((r) => r.first - r.peak)).toFixed(0)} ms after the first sample over -60 dBFS (median of all runs). The clip's own RMS-versus-peak gap is ${(lead.first - lead.peak).toFixed(0)} ms.`)
  // The probe must agree with itself: the lead-corrected capture and the lead-corrected speaker stage are the same time.
  for (const mode of MODES) {
    const diff = median(out[mode].map((r) => r.appPeak)) - median(out[mode].map((r) => r.st.speaker - lead.peak))
    console.log(`${mode}: app time from the capture minus app time from the speaker stage: ${diff.toFixed(0)} ms (limit ${AGREE_MS} ms): ${Math.abs(diff) <= AGREE_MS ? 'OK' : 'FAIL'}`)
    if (Math.abs(diff) > AGREE_MS) process.exitCode = 1
  }
  // The target (unit M3): with the head ready, the start is audible within 150 ms once the clip's own quiet start is taken off.
  if (out.head) {
  const headAudible = median(out.head.map((r) => r.appAudible))
  console.log(`\nhead start, app audible (capture minus the clip lead) median ${headAudible.toFixed(0)} ms (limit ${HEAD_AUDIBLE_LIMIT_MS} ms): ${headAudible <= HEAD_AUDIBLE_LIMIT_MS ? 'OK' : 'FAIL'}`)
  if (headAudible > HEAD_AUDIBLE_LIMIT_MS) process.exitCode = 1
  }
  console.log('\nPlay click after the drop (ms), median: ' + MODES.map((m) => `${m} ${median(out[m].map((r) => r.drop)).toFixed(0)}`).join(', '))
  if (!out.head) return
  // No process stays open for a queued item: with B ready in Up Next, the children are the same as with A alone.
  console.log('\nyt-dlp and ffmpeg children of the app, head runs: A playing alone / after the head of B is ready (10 s after the drop)')
  kids.forEach((k, i) => console.log(`head ${i + 1}: ${k.before} / ${k.after}   (cache: ${k.heads} heads, ${k.jobs} jobs)`))
  const held = kids.filter((k) => k.after !== k.before)
  console.log(`children held for the queued item: ${held.length ? `${held.length} of ${kids.length} runs differ` : 'none'}: ${held.length ? 'FAIL' : 'OK'}`)
  if (held.length) process.exitCode = 1
  await headMemory(app, page, log)
}

// ---------------------------------------------------------------- --ambience (unit M4)
const LOOP_SEC = 4
const SILENCE_LIMIT_MS = 20

/** Capture the default sink for `sec` seconds (the `-t` is on the input side, so it stops by itself). Returns the file. */
async function captureFor(file, sec, during) {
  const ff = startCapture(['-hide_banner', '-loglevel', 'info', '-y', '-f', 'pulse', '-t', String(sec + 5), '-i', monitorSource(),
    '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', file])
  let err = ''
  ff.stderr.on('data', (d) => { err += d })
  for (let i = 0; i < 100 && !/size=|time=/.test(err); i += 1) await sleep(50)
  if (!/size=|time=/.test(err)) throw new Error(`audio capture did not start:\n${err}`)
  await during()
  await sleep(sec * 1000)
  await new Promise((res) => { ff.on('close', res); ff.stdin.write('q') })
}

/** Silences over the limit that sit between the first sound and the end of the capture's last sound. Times in seconds from the first sound. */
function silencesAfterFirstSound(file) {
  const sd = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', `silencedetect=noise=-60dB:d=${SILENCE_LIMIT_MS / 1000}`, '-f', 'null', '-'],
    { encoding: 'utf8', maxBuffer: 1 << 28 })
  const starts = [...sd.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]))
  const ends = [...sd.stderr.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)].map((m) => ({ end: Number(m[1]), dur: Number(m[2]) }))
  const first = ends[0]?.end // the lead silence ends at the first sound
  if (first === undefined) throw new Error('no sound in the capture')
  const out = []
  for (let i = 1; i < ends.length; i += 1) out.push({ at: starts[i] - first, ms: ends[i].dur * 1000 })
  return { first, gaps: out }
}

async function runAmbience(app, page, log) {
  mkdirSync(MEDIA, { recursive: true })
  const tone = resolve(MEDIA, 'amb-loop-tone.mp3')
  execFileSync(resolve(REPO, 'bin/ffmpeg'), ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=f=440:d=${LOOP_SEC}:sample_rate=48000,volume=0.5`, '-ac', '2', tone])
  const bytes = readFileSync(tone)
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': bytes.length }); res.end(req.method === 'HEAD' ? undefined : bytes) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${server.address().port}/amb-loop-tone.mp3`
    const res = await page.evaluate((u) => window.api.library.addUrl(u, { kind: 'ambience' }), url)
    if (!res.ok) throw new Error(`link import failed: ${JSON.stringify(res)}`)
    const getSong = () => page.evaluate(async () => (await window.api.library.get()).songs.find((x) => /amb-loop-tone/i.test(x.title + x.url)))
    let song = await getSong()
    if (!song) throw new Error('the tone link is not in the library')
    if (song.localCopy) throw new Error('an ambience import must not store a copy before its scene is on air')
    log(`setup: tone imported as a link (${song.url})`)

    // A: the link streams and respawns at each loop end.
    const fileA = resolve(RAW, 'ambience-stream.mkv')
    await captureFor(fileA, LOOP_SEC * 4 + 12, async () => {
      await sleep(500)
      await page.evaluate((s) => window.api.ambience.play('amb1', s, 0.6), song)
    })
    await page.evaluate(() => window.api.ambience.stop('amb1'))
    await sleep(1500)
    song = await getSong()
    if (song.localCopy) throw new Error('the song was stored with no scene on air')

    // B: a scene goes on air, the app stores the copy, and the layer loops inside one ffmpeg.
    const scene = await page.evaluate((s) => window.api.scenes.save({ name: 'Loop probe', songIds: [], musicVolume: 0.8, currentIndex: 0,
      ambience: [{ songId: s.id, volume: 0.6, playing: true }] }), song)
    await page.evaluate((id) => window.api.scenes.markPlayed(id), scene.id)
    const t0 = Date.now()
    while (Date.now() - t0 < 90_000) { song = await getSong(); if (song?.localCopy) break; await sleep(500) }
    if (!song?.localCopy) throw new Error('the app did not store the ambience within 90 s')
    log(`setup: stored ${((Date.now() - t0) / 1000).toFixed(1)} s after the scene went on air: ${song.localCopy}`)
    const fileB = resolve(RAW, 'ambience-stored.mkv')
    await captureFor(fileB, LOOP_SEC * 3 + 4, async () => {
      await sleep(500)
      await page.evaluate((s) => window.api.ambience.play('amb1', s, 0.6), song)
    })
    await page.evaluate(() => window.api.ambience.stop('amb1'))
    await sleep(1000)

    const a = silencesAfterFirstSound(fileA)
    const b = silencesAfterFirstSound(fileB)
    const show = (r) => (r.gaps.length ? r.gaps.map((g) => `${g.ms.toFixed(0)} ms at ${g.at.toFixed(1)} s`).join(', ') : 'none')
    console.log(`\nAmbience loop point, a ${LOOP_SEC} s tone (silences over ${SILENCE_LIMIT_MS} ms after the first sound)`)
    console.log(`streamed from the link (respawn): ${show(a)}`)
    console.log(`stored copy, 3 loops (one ffmpeg):  ${show(b)}`)
    const worst = Math.max(0, ...b.gaps.map((g) => g.ms))
    console.log(`longest silence of the stored loop: ${worst.toFixed(0)} ms (limit ${SILENCE_LIMIT_MS} ms): ${worst <= SILENCE_LIMIT_MS ? 'OK' : 'FAIL'}`)
    if (worst > SILENCE_LIMIT_MS) process.exitCode = 1
  } finally {
    server.close()
  }
}

async function main() {
  const log = makeLog()
  if (!LINK && !MUSIC && !AMBIENCE) ensurePadFile(log)
  mkdirSync(RAW, { recursive: true })
  const lines = [] // { stage, id, ms }
  const outputs = [] // renderer: output and base latency in ms
  const onText = (text) => {
    for (const l of text.split('\n')) {
      if (l.startsWith('[heads] ')) console.log(`${l} (wall ${Date.now() % 100000} ms)`)
      let m = /^\[probe\] (\w+) (\S+) ([\d.]+)$/.exec(l.trim())
      if (m) lines.push({ stage: m[1], id: m[2], ms: Number(m[3]) })
      m = /^\[probe\] latency \S+ output=([\d.]+) base=([\d.]+)$/.exec(l.trim())
      if (m) outputs.push({ output: Number(m[1]), base: Number(m[2]) })
    }
  }
  let app
  const silent = silentSink()
  try {
    const env = { ...process.env, ...silent.env, XDG_CONFIG_HOME: resolve(DEMO_OUT, 'xdg-config'), QS_LATENCY_PROBE: '1' }
    const started = await launchDemoApp({ env })
    app = started.app
    const page = started.page
    app.on('console', (m) => onText(m.text()))
    page.on('console', (m) => onText(m.text()))
    await page.evaluate(() => { globalThis.__QS_LATENCY_PROBE = true })
    if (MUSIC) {
      // A forced click: the stability check waits for animation frames, and a window that is not in front can stop them.
      await page.getByRole('button', { name: 'Get started' }).click({ force: true, timeout: 10_000 }).catch(() => {})
    } else await acceptDisclaimer(page, log)
    if (MUSIC) {
      await runMusic(app, page, lines, log)
      return
    }
    if (AMBIENCE) {
      await runAmbience(app, page, log)
      return
    }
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
    const ff = startCapture(['-hide_banner', '-loglevel', 'info', '-y', '-f', 'pulse', '-t', String(MAX_CAPTURE_SEC), '-i', monitorSource(),
      '-ac', '2', '-ar', '48000', '-copyts', '-c:a', 'pcm_s16le', file])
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
    silent.close()
  }
}

await main()
