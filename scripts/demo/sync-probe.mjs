// Measure the picture-to-sound offset of demo-out/raw/desktop.mp4. See scripts/demo/README.md.
//
// Picture event: the first white frame. The driver (probeBeep) shows a white frame and plays a
// beep in the same task, in the quiet lead-in. The app is dark, so the first frame with a high
// mean luma is the flash. Found with ffmpeg signalstats.
// Sound event: the first sound in the muxed audio, found with ffmpeg silencedetect. The take
// starts with silence, so the first silence_end is the start of the beep.
// Offset = sound time - picture time. Positive: the sound is late.
// Exit code 0 when the offset is within the limit, 1 when it is not.
import { spawnSync } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const RAW = resolve(dirname(fileURLToPath(import.meta.url)), '../../demo-out/raw')
const LIMIT_MS = 40
const NOISE_DB = -60

const video = resolve(RAW, 'desktop.mp4')

function ffmpegText(args) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
  if (r.status !== 0) {
    console.error(`ffmpeg failed:\n${r.stderr}`)
    process.exit(1)
  }
  return r.stderr + r.stdout
}

// Sound start.
const sil = ffmpegText(['-t', '6', '-i', video, '-vn', '-af', `silencedetect=noise=${NOISE_DB}dB:d=0.05`, '-f', 'null', '-'])
const ends = [...sil.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]))
if (!ends.length) {
  console.error('FAIL: no sound found in the first 6 s of the audio')
  process.exit(1)
}
const soundS = ends[0]

// Picture start: first frame with mean luma above 200 (an 8-bit scale, the app is dark).
const stats = ffmpegText([
  '-t', '6', '-i', video, '-an', '-vf',
  'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-'
])
let pictureS = null
for (const m of stats.matchAll(/pts_time:([\d.]+)\s+lavfi\.signalstats\.YAVG=([\d.]+)/g)) {
  if (Number(m[2]) > 200) {
    pictureS = Number(m[1])
    break
  }
}
if (pictureS === null) {
  console.error('FAIL: no white frame found in the first 6 s of the video')
  process.exit(1)
}
const offsetMs = (soundS - pictureS) * 1000
const ok = Math.abs(offsetMs) <= LIMIT_MS
console.log(`picture event (first white frame): ${pictureS.toFixed(3)} s`)
console.log(`sound start (silencedetect ${NOISE_DB} dB): ${soundS.toFixed(3)} s`)
console.log(`offset: ${offsetMs.toFixed(1)} ms (limit ${LIMIT_MS} ms) -> ${ok ? 'PASS' : 'FAIL'}`)
process.exit(ok ? 0 : 1)
