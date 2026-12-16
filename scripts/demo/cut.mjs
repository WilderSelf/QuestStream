// Cut the demo reel from the raw clips. See scripts/demo/README.md.
//
// Reads demo-out/raw (desktop.mp4, phone.mp4, phone-desktop.mp4, optional discord.mp4) and
// scripts/demo/captions.json. Writes demo-out/final: reel.mp4, reel-silent.mp4,
// scene-change.gif and ATTRIBUTION.txt.
//
// Each shot becomes one 1920x1080, 30 fps segment. A slice keeps the picture and the sound of
// the same take time, so nothing moves against its sound. Segments join with the concat demuxer.
// The sync-probe lead-in (white frame and beep) is before the first shot mark and never used.
import { spawnSync, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const RAW = resolve(REPO, 'demo-out/raw')
const FINAL = resolve(REPO, 'demo-out/final')
const WORK = resolve(REPO, 'demo-out/cut')
const EXPORT_FILE = resolve(REPO, 'demo-out/export/Tavern.questpack')
const W = 1920
const H = 1080
const FPS = 30
// The caption band sits in the bottom third. The app picture is scaled to leave room for it,
// so the band never covers the interface.
const BAND_H = 90
const APP_W = 1760
const APP_H = H - BAND_H // 990
const BG = '0x0b0d11'

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 1 << 28 })
const ffmpeg = (args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.join(' ')}`)
}
const fcFont = (pattern) => {
  const file = sh('fc-match', ['-f', '%{file}', pattern]).trim()
  if (!file || !existsSync(file)) throw new Error(`no system font for "${pattern}"`)
  return file
}
const BOLD = fcFont('Inter:bold')
const REGULAR = fcFont('Inter:regular')
const MONO = fcFont('Hack:regular')

const cfg = JSON.parse(readFileSync(resolve(REPO, 'scripts/demo/captions.json'), 'utf8'))
mkdirSync(WORK, { recursive: true })
mkdirSync(FINAL, { recursive: true })

// ---------------------------------------------------------------- marks
// Shot marks are wall-clock epoch milliseconds. A clip's time zero is its first frame.
function loadMarks() {
  const desk = JSON.parse(readFileSync(resolve(RAW, 'take.json'), 'utf8'))
  const shots = JSON.parse(readFileSync(resolve(RAW, 'shots.json'), 'utf8'))
  const t0 = desk.frames[0].t
  const desktop = Object.fromEntries(Object.entries(shots).map(([k, v]) => [k, (v - t0) / 1000]))
  // The probe flash and beep come first. Shot 1 must start after them.
  if (desktop.shot1 < (desk.beepMs - t0) / 1000 + 0.5) throw new Error('shot 1 starts before the sync probe ends')
  const pt = JSON.parse(readFileSync(resolve(RAW, 'phone-take.json'), 'utf8'))
  const p0 = Math.min(pt.desktop[0].t, pt.phone[0].t)
  const phone = Object.fromEntries(Object.entries(pt.marks).map(([k, v]) => [k, (v - p0) / 1000]))
  return { desktop, phone }
}

// ---------------------------------------------------------------- pieces of a filter graph
/** Write caption text to a file, so drawtext needs no escaping. */
function textFile(name, text) {
  const f = resolve(WORK, `${name}.txt`)
  writeFileSync(f, text)
  return f
}

/** The semi-opaque band and the caption text, at the bottom of the frame. */
function captionFilter(id, text) {
  const f = textFile(`cap-${id}`, text)
  return `drawbox=x=0:y=${APP_H}:w=${W}:h=${BAND_H}:color=black@0.78:t=fill,` +
    `drawtext=fontfile=${BOLD}:textfile=${f}:fontsize=42:fontcolor=white:x=(w-text_w)/2:y=${APP_H}+(${BAND_H}-text_h)/2`
}

const audioFx = (dur) => `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=in:d=0.02,afade=t=out:st=${(dur - 0.02).toFixed(3)}:d=0.02`
const ENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', String(FPS),
  '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2']
const silent = (dur) => ['-f', 'lavfi', '-t', dur.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo']
const bgInput = (dur) => ['-f', 'lavfi', '-t', dur.toFixed(3), '-i', `color=c=${BG}:s=${W}x${H}:r=${FPS}`]

// ---------------------------------------------------------------- segments
function desktopSeg(shot, out, marks) {
  const ss = marks.desktop[shot.mark] + shot.start
  const v = `[0:v]scale=${APP_W}:${APP_H},pad=${W}:${H}:${(W - APP_W) / 2}:0:color=${BG},${captionFilter(shot.id, shot.caption)}[v]`
  ffmpeg(['-ss', ss.toFixed(3), '-t', String(shot.dur), '-i', resolve(RAW, 'desktop.mp4'),
    '-filter_complex', `${v};[0:a]${audioFx(shot.dur)}[a]`, '-map', '[v]', '-map', '[a]', ...ENC, out])
}

function phoneSeg(shot, out, marks) {
  const ss = marks.phone[shot.mark] + shot.start
  const ph = 930
  const pw = Math.round((920 / 1990) * ph / 2) * 2
  const dw = 1380
  const dh = Math.round((dw * 9) / 16)
  const graph =
    `[0:v]scale=${dw}:${dh}[d];[1:v]scale=${pw}:${ph}[p];` +
    `[2:v][d]overlay=40:${Math.round((APP_H - dh) / 2)}[a1];[a1][p]overlay=${W - pw - 50}:${Math.round((APP_H - ph) / 2)},` +
    `${captionFilter(shot.id, shot.caption)}[v];[0:a]${audioFx(shot.dur)}[a]`
  const seek = ['-ss', ss.toFixed(3), '-t', String(shot.dur)]
  ffmpeg([...seek, '-i', resolve(RAW, 'phone-desktop.mp4'), ...seek, '-i', resolve(RAW, 'phone.mp4'),
    ...bgInput(shot.dur), '-filter_complex', graph, '-map', '[v]', '-map', '[a]', ...ENC, out])
}

function stillCard(shot) {
  const { title, lines } = shot.still
  const t = textFile(`still-title-${shot.id}`, title)
  const parts = [`drawtext=fontfile=${BOLD}:textfile=${t}:fontsize=110:fontcolor=white:x=(w-text_w)/2:y=330`]
  lines.forEach((line, i) => {
    const f = textFile(`still-line-${shot.id}-${i}`, line)
    parts.push(`drawtext=fontfile=${REGULAR}:textfile=${f}:fontsize=52:fontcolor=0xc9d1e0:x=(w-text_w)/2:y=${500 + i * 80}`)
  })
  return parts.join(',')
}

function discordSeg(shot, out) {
  const clip = resolve(RAW, 'discord.mp4')
  const cap = captionFilter(shot.id, shot.caption)
  if (existsSync(clip)) {
    // A window capture of any size: scale to fit and pad, so nothing is stretched or cropped.
    const hasAudio = sh('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', clip]).trim() !== ''
    const dur = Math.min(shot.dur, Number(sh('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', clip])) - shot.start)
    const v = `[0:v]scale=${APP_W}:${APP_H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(${W}-iw)/2:(${APP_H}-ih)/2:color=${BG},${cap},setsar=1[v]`
    const args = ['-ss', String(shot.start), '-t', dur.toFixed(3), '-i', clip]
    if (hasAudio) ffmpeg([...args, '-filter_complex', `${v};[0:a]${audioFx(dur)}[a]`, '-map', '[v]', '-map', '[a]', ...ENC, out])
    else ffmpeg([...args, ...silent(dur), '-filter_complex', v, '-map', '[v]', '-map', '1:a', ...ENC, out])
    return 'clip'
  }
  ffmpeg([...bgInput(shot.dur), ...silent(shot.dur), '-vf', `${stillCard(shot)},${cap}`, '-map', '0:v', '-map', '1:a', ...ENC, out])
  return 'still'
}

/** The real exported file, as text. Local file paths stay out: only links show. */
function packExcerpt() {
  if (!existsSync(EXPORT_FILE)) throw new Error(`no export at ${EXPORT_FILE}: run npm run demo:record first`)
  const pack = JSON.parse(readFileSync(EXPORT_FILE, 'utf8'))
  const view = {
    kind: pack.kind,
    version: pack.version,
    name: pack.name,
    musicVolume: pack.musicVolume,
    songs: pack.songs.map((s) => ({
      title: s.title.length > 46 ? `${s.title.slice(0, 45)}...` : s.title,
      url: /^https:/.test(s.url) ? s.url : '(local file, linked again on import)',
      tags: s.tags
    }))
  }
  // Tag lists stay on one line, so the excerpt fits the card.
  return JSON.stringify(view, null, 2).replace(/\[\s+("[^\]]*?)\s+\]/g, (m, inner) => `[${inner.replace(/\s*\n\s*/g, ' ')}]`)
}

function packSeg(shot, out) {
  const body = [...packExcerpt().split('\n').slice(0, 18), '    ...'].join('\n')
  const head = textFile('pack-head', 'Tavern.questpack')
  const sub = textFile('pack-sub', 'The file QuestStream saved (excerpt)')
  const f = textFile('pack-body', body)
  const vf = [
    `drawtext=fontfile=${BOLD}:textfile=${head}:fontsize=54:fontcolor=white:x=140:y=60`,
    `drawtext=fontfile=${REGULAR}:textfile=${sub}:fontsize=30:fontcolor=0xc9d1e0:x=140:y=130`,
    `drawbox=x=120:y=185:w=${W - 240}:h=${APP_H - 215}:color=0x161a22:t=fill`,
    `drawtext=fontfile=${MONO}:textfile=${f}:fontsize=27:line_spacing=6:fontcolor=0xd8dee9:x=160:y=205`,
    captionFilter(shot.id, shot.caption)
  ].join(',')
  ffmpeg([...bgInput(shot.dur), ...silent(shot.dur), '-vf', vf, '-map', '0:v', '-map', '1:a', ...ENC, out])
}

function endSeg(shot, out) {
  const url = downloadLink()
  const t1 = textFile('end-title', shot.title)
  const t2 = textFile('end-sub', shot.subtitle)
  const t3 = textFile('end-url', url.replace(/^https:\/\//, ''))
  const vf = [
    `drawtext=fontfile=${BOLD}:textfile=${t1}:fontsize=140:fontcolor=white:x=(w-text_w)/2:y=330`,
    `drawtext=fontfile=${REGULAR}:textfile=${t2}:fontsize=60:fontcolor=0xc9d1e0:x=(w-text_w)/2:y=520`,
    `drawtext=fontfile=${BOLD}:textfile=${t3}:fontsize=50:fontcolor=0x88c0d0:x=(w-text_w)/2:y=660`
  ].join(',')
  ffmpeg([...bgInput(shot.dur), ...silent(shot.dur), '-vf', vf, '-map', '0:v', '-map', '1:a', ...ENC, out])
  return url
}

/** The download page, taken from the real download links in README.md. */
function downloadLink() {
  const readme = readFileSync(resolve(REPO, 'README.md'), 'utf8')
  const m = readme.match(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\/download\//)
  if (!m) throw new Error('no download link in README.md')
  return `https://github.com/${m[1]}/releases/latest`
}

// ---------------------------------------------------------------- attribution
function attribution() {
  const guide = readFileSync(resolve(REPO, 'docs/guide/README.md'), 'utf8')
  const rows = [...guide.matchAll(/^\| (.+?) \| \[(.+?)\]\((.+?)\) \| (.+?) \|$/gm)]
  if (rows.length !== 5) throw new Error(`expected 5 credits in docs/guide/README.md, found ${rows.length}`)
  const lines = [
    'QuestStream demo reel: audio credits',
    '',
    'The reel uses these Creative Commons Attribution (CC BY) recordings from YouTube.',
    ''
  ]
  for (const [, , title, link, creator] of rows) {
    lines.push(`${title}`, `  Link: ${link}`, `  Creator: ${creator}`, '  Licence: CC BY', '')
  }
  lines.push('QuestStream is not affiliated with YouTube or Discord.', '')
  writeFileSync(resolve(FINAL, 'ATTRIBUTION.txt'), lines.join('\n'))
}

// ---------------------------------------------------------------- main
const marks = loadMarks()
const parts = []
let discordMode = ''
let link = ''
for (const [i, shot] of cfg.shots.entries()) {
  const out = resolve(WORK, `seg-${String(i).padStart(2, '0')}-${shot.id}.mp4`)
  rmSync(out, { force: true })
  if (shot.source === 'desktop') desktopSeg(shot, out, marks)
  else if (shot.source === 'phone') phoneSeg(shot, out, marks)
  else if (shot.source === 'discord') discordMode = discordSeg(shot, out)
  else if (shot.source === 'packfile') packSeg(shot, out)
  else if (shot.source === 'end') link = endSeg(shot, out)
  else throw new Error(`unknown source "${shot.source}"`)
  parts.push(out)
  console.log(`cut: ${shot.id} (${shot.source}${shot.source === 'discord' ? `, ${discordMode}` : ''})`)
}

const list = resolve(WORK, 'parts.txt')
writeFileSync(list, parts.map((p) => `file '${p}'`).join('\n') + '\n')
ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', resolve(FINAL, 'reel.mp4')])
ffmpeg(['-i', resolve(FINAL, 'reel.mp4'), '-an', '-c:v', 'copy', '-movflags', '+faststart', resolve(FINAL, 'reel-silent.mp4')])

// The F2 shot as a GIF, 800 px wide, from the raw desktop clip (no caption band).
const f2 = cfg.shots.find((s) => s.id === 'scene-change')
const f2Start = marks.desktop[f2.mark] + f2.start
ffmpeg(['-ss', f2Start.toFixed(3), '-t', String(f2.dur), '-i', resolve(RAW, 'desktop.mp4'), '-an',
  '-vf', 'fps=12,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4',
  resolve(FINAL, 'scene-change.gif')])

attribution()
console.log(`cut: done. Discord shot: ${discordMode}. Download link: ${link}`)
