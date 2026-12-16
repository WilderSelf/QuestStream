// Record the demo with picture and sound. See scripts/demo/README.md.
//
// 1. Launch the built app in the demo profile and run the setup OFF camera (imports, scenes).
// 2. Size the window to 2560x1440, start the audio capture, then start the page screencast.
//    The screencast only starts here, so the video holds the shot script and nothing else.
// 3. Play the probe click and the shots, stop both captures.
// 4. Mux the JPEG frames (constant 30 fps) and the audio into demo-out/raw/desktop.mp4.
//
// Picture: Playwright's page.screencast (the app window only, never the desktop).
// Sound: the PipeWire output monitor, through ffmpeg's pulse input.
// `--mux-only` repeats step 4 on the files of the last take. `DEMO_AUDIO_DELAY_MS` delays the
// audio on purpose, to prove the sync probe goes red.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DEMO_OUT, launchDemoApp, acceptDisclaimer, importClips, buildScenes, probeBeep, playShots, makeLog
} from './drive.mjs'

// A capture stops itself after this long (an input option: with -copyts an output -t would stop it at once), even if this script dies without cleanup. Without it, a
// crashed run left ffmpeg recording all desktop sound for hours (found 2026-12-15).
const MAX_CAPTURE_SEC = 900

export const RAW = resolve(DEMO_OUT, 'raw')
export const FRAMES = resolve(RAW, 'frames')
export const AUDIO = resolve(RAW, 'audio.mkv')
export const TAKE = resolve(RAW, 'take.json')
export const OUTPUT = resolve(RAW, 'desktop.mp4')
export const FPS = 30
export const WIDTH = 2560
export const HEIGHT = 1440
// Fixed audio correction, in milliseconds. Positive moves the sound later, negative earlier.
// Set from the sync probe (README, "Sync"). Silent takes (null sink, 2560x1440): -19, the mean
// of three takes on 2026-12-16 (+22.7, +15.1, +19.6 ms, sound late). DEMO_SILENT=0 (speakers,
// 1920x1080): -32, the mean of three takes on 2026-12-15 (+28.6, +24.3, +41.8 ms).
export const AUDIO_SHIFT_MS = Number(process.env.DEMO_AUDIO_SHIFT_MS ?? (process.env.DEMO_SILENT === '0' ? -32 : -19))

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SILENT_SINK = 'qs_rec'

/**
 * Silent recording. Unless `DEMO_SILENT=0`, load a null sink named `qs_rec` (or reuse one that
 * exists), and point `DEMO_SINK` at it so the capture reads `qs_rec.monitor`. Returns
 * `{ sink, env, close }`. `env` holds `PULSE_SINK` for the app. The default sink never changes.
 * `close` unloads the module that this call loaded. It also runs on exit, SIGINT and SIGTERM.
 * With `DEMO_SILENT=0` it loads nothing: `sink` is null and `env` is empty.
 */
export function silentSink() {
  if (process.env.DEMO_SILENT === '0') return { sink: null, env: {}, close() {} }
  const pactl = (...a) => execFileSync('pactl', a, { encoding: 'utf8' })
  const exists = pactl('list', 'short', 'modules').split('\n').some((l) => l.includes(`sink_name=${SILENT_SINK}`))
  let moduleId = null
  if (!exists) {
    moduleId = pactl('load-module', 'module-null-sink', `sink_name=${SILENT_SINK}`,
      'sink_properties=device.description=QuestStream-recording').trim()
  }
  const previous = process.env.DEMO_SINK
  process.env.DEMO_SINK = SILENT_SINK
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    if (previous === undefined) delete process.env.DEMO_SINK
    else process.env.DEMO_SINK = previous
    if (moduleId) {
      try { pactl('unload-module', moduleId) } catch { /* already gone */ }
    }
  }
  process.on('exit', close)
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { close(); process.exit(sig === 'SIGINT' ? 130 : 143) })
  }
  return { sink: SILENT_SINK, env: { PULSE_SINK: SILENT_SINK }, close }
}

/** The monitor of the default output, for example `alsa_output.pci-....analog-stereo.monitor`. */
function monitorSource() {
  // DEMO_SINK names a sink to capture in place of the default, for example a null sink for a silent take.
  const sink = process.env.DEMO_SINK || execFileSync('pactl', ['get-default-sink'], { encoding: 'utf8' }).trim()
  if (!sink) throw new Error('pactl reports no default sink')
  return `${sink}.monitor`
}

/** Start ffmpeg on the monitor. Pulse timestamps are wall-clock, and -copyts keeps them. */
export async function startAudio(log) {
  const source = monitorSource()
  log(`audio: capturing ${source}`)
  const ff = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'info', '-y',
    '-f', 'pulse', '-t', String(MAX_CAPTURE_SEC), '-i', source,
    '-ac', '2', '-ar', '48000', '-copyts', '-c:a', 'pcm_s16le', AUDIO
  ], { stdio: ['pipe', 'ignore', 'pipe'] })
  let err = ''
  ff.stderr.on('data', (d) => { err += d })
  // Wait until ffmpeg writes its first output, so the capture runs before the first shot.
  for (let i = 0; i < 100 && !/size=|time=/.test(err); i += 1) await sleep(50)
  if (!/size=|time=/.test(err)) throw new Error(`audio capture did not start:\n${err}`)
  return {
    stop: () =>
      new Promise((res) => {
        ff.on('close', res)
        ff.stdin.write('q')
      })
  }
}

/** Start the screencast. Saves each JPEG frame with its arrival time in epoch milliseconds. */
export async function startVideo(page, { dir = FRAMES, size = { width: WIDTH, height: HEIGHT } } = {}) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const times = []
  let n = 0
  const sc = await page.screencast.start({
    size,
    quality: 95,
    onFrame: ({ data, timestamp }) => {
      const name = `f${String(n).padStart(6, '0')}.jpg`
      n += 1
      writeFileSync(resolve(dir, name), data)
      times.push({ name, t: timestamp })
    }
  })
  return { times, stop: () => page.screencast.stop().then(() => sc) }
}

const probeJson = (file, args) =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', ...args, file], { encoding: 'utf8' }))

/**
 * Join frames and audio. Frames become a constant-rate video. Audio is aligned by wall-clock.
 * Options (the phone recorder passes them): `frameDir` (relative to demo-out/raw), `output`,
 * `startMs` (time zero, default the first frame), `audio` (false for a silent clip), `width`
 * and `height`. Two clips muxed with the same `startMs` and the same stop time share a timeline.
 */
export function mux(take, opts = {}) {
  const { frameDir = 'frames', output = OUTPUT, audio = true, width = WIDTH, height = HEIGHT } = opts
  const frames = take.frames
  const startMs = opts.startMs ?? frames[0].t
  // Concat list: each frame lasts until the next one. The last frame lasts to the stop time.
  // The first frame also covers any gap between the start time and its arrival.
  const lines = ['ffconcat version 1.0']
  frames.forEach((f, i) => {
    const from = i === 0 ? startMs : f.t
    const next = i + 1 < frames.length ? frames[i + 1].t : take.videoStopMs
    const dur = Math.max(0.001, (next - from) / 1000)
    lines.push(`file ${frameDir}/${f.name}`, `duration ${dur.toFixed(4)}`)
  })
  lines.push(`file ${frameDir}/${frames.at(-1).name}`)
  const list = resolve(RAW, `${frameDir}.txt`)
  writeFileSync(list, lines.join('\n') + '\n')
  const durS = (take.videoStopMs - startMs) / 1000
  const vf = `[0:v]fps=${FPS},scale=${width}:${height},format=yuv420p[v]`
  let info = { videoStartMs: startMs }
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list]

  if (audio) {
    // Audio time zero is the first video frame. The audio file keeps wall-clock stamps.
    const first = probeJson(AUDIO, ['-show_entries', 'stream=start_time'])
    const audioStartMs = Number(first.streams[0].start_time) * 1000
    const shiftMs = startMs - audioStartMs - AUDIO_SHIFT_MS - Number(process.env.DEMO_AUDIO_DELAY_MS ?? 0)
    // atrim drops the audio before the first frame. adelay pads when the audio starts late.
    const afilter = shiftMs >= 0
      ? `atrim=start=${(shiftMs / 1000).toFixed(4)},asetpts=PTS-STARTPTS,apad`
      : `adelay=${Math.round(-shiftMs)}:all=1,apad`
    args.push('-i', AUDIO, '-filter_complex', `${vf};[1:a]${afilter}[a]`, '-map', '[v]', '-map', '[a]')
    info = { audioStartMs, videoStartMs: startMs, shiftMs }
  } else {
    args.push('-filter_complex', vf, '-map', '[v]')
  }
  args.push('-t', durS.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
    '-r', String(FPS), '-fps_mode', 'cfr')
  if (audio) args.push('-c:a', 'aac', '-b:a', '192k')
  args.push('-movflags', '+faststart', output)
  execFileSync('ffmpeg', args, { stdio: 'inherit' })
  return info
}

async function main() {
  const log = makeLog()
  mkdirSync(RAW, { recursive: true })
  let app
  const silent = silentSink()
  try {
    log(`launch: starting the built app in demo-out/profile (${silent.sink ? `silent, sink ${silent.sink}` : 'default sink'})`)
    const started = await launchDemoApp({ env: { ...process.env, ...silent.env } })
    app = started.app
    const { page } = started

    // ---- off camera
    await acceptDisclaimer(page, log)
    // The window is full screen on monitor 1. Set the viewport so the screencast is exactly 2560x1440.
    await page.setViewportSize({ width: WIDTH, height: HEIGHT })
    await sleep(1000)
    const vp = await page.evaluate(() => [innerWidth, innerHeight])
    log(`setup: window content ${vp[0]}x${vp[1]}`)
    if (vp[0] !== WIDTH || vp[1] !== HEIGHT) throw new Error(`window is ${vp}, wanted ${WIDTH}x${HEIGHT}`)
    await importClips({ page, log })
    await buildScenes({ page, log })

    // ---- on camera
    const audio = await startAudio(log)
    const video = await startVideo(page)
    await sleep(1000) // quiet lead-in: the probe needs silence before the beep
    log('record: on camera')
    const beepMs = await probeBeep({ page, log })
    await sleep(1500) // D5 cuts this lead-in (about 2.5 s) off the front of the take
    await playShots({ page, log })
    const videoStopMs = Date.now()
    await video.stop()
    await audio.stop()
    log('record: stopped')

    // Frame timestamps are epoch milliseconds, the same clock as Date.now() and the audio.
    const take = { beepMs, videoStopMs, frames: video.times }
    writeFileSync(TAKE, JSON.stringify(take, null, 1))
    return take
  } finally {
    await app?.close().catch(() => {})
    silent.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  try {
    if (process.argv.includes('--mux-only')) {
      const take = JSON.parse(readFileSync(TAKE, 'utf8'))
      console.log(mux(take))
    } else {
      const take = await main()
      console.log(mux(take))
    }
  } catch (err) {
    console.error('[record] FAILED:', err)
    process.exitCode = 1
  }
}
