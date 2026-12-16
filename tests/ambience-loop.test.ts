// Ambience of the scene on air (unit M4): a looping local layer loops inside one ffmpeg, so the loop
// point has no gap. The loop tests run the real ffmpeg on a generated clip. No network.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MixerInput, FRAME_BYTES } from '../src/main/bot/Mixer.ts'
import { PadStore, requestSceneAmbience, sceneAmbienceIds, wantsStoredCopy, MAX_AMBIENCE_SEC, MAX_AMBIENCE_BYTES, AMBIENCE_LIMITS, padDownloadArgs } from '../src/main/library/pad-store.ts'
import { FFMPEG } from '../src/main/bot/binaries.ts'

// The hosted CI runner has no ffmpeg (bin/ is fetched only for releases). Tests that decode for real skip there.
const hasFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0
import type { Song } from '../src/shared/types.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const CLIP_SEC = 1.5

/** A 440 Hz sine of whole cycles (660), so the clip's end joins its start with no step. */
function makeClip(): string {
  const dir = mkdtempSync(join(tmpdir(), 'qs-amb-loop-'))
  dirs.push(dir)
  const file = join(dir, 'tone.wav')
  const r = spawnSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', `sine=f=440:d=${CLIP_SEC}:sample_rate=48000`, '-ac', '2', file])
  assert.equal(r.status, 0, 'ffmpeg made the clip')
  return file
}

const localSong = (url: string, over: Partial<Song> = {}): Song => ({
  id: 'amb', albumId: '', artistId: '', title: 'tone', url, videoId: 'amb',
  duration: Math.round(CLIP_SEC), tags: [], addedAt: 0, sourceType: 'local', ...over
})

/** Pull frames at the mixer's own pace for `sec` seconds. Returns the mixed 16-bit samples (left channel). */
async function capture(input: MixerInput, sec: number): Promise<Int16Array> {
  const frames: Int16Array[] = []
  const out = new Int32Array(FRAME_BYTES / 2)
  const t0 = Date.now()
  let n = 0
  while (Date.now() - t0 < sec * 1000) {
    out.fill(0)
    input.readFrame(out)
    const left = new Int16Array(out.length / 2)
    for (let i = 0; i < left.length; i++) left[i] = out[i * 2]
    frames.push(left)
    n++
    await new Promise((r) => setTimeout(r, Math.max(0, t0 + n * 20 - Date.now())))
  }
  const all = new Int16Array(frames.length * frames[0].length)
  frames.forEach((f, i) => all.set(f, i * f.length))
  return all
}

/** Longest run of exact zero samples after the first sound, in ms. A 440 Hz sine has runs of 1 to 2 samples. */
function longestSilenceMs(pcm: Int16Array): number {
  let i = 0
  while (i < pcm.length && pcm[i] === 0) i++
  let best = 0
  let run = 0
  for (; i < pcm.length; i++) {
    if (pcm[i] === 0) run++
    else {
      best = Math.max(best, run)
      run = 0
    }
  }
  return (Math.max(best, run) / 48000) * 1000
}

/** The biggest step between two samples, after the first sound. A splice that is not smooth shows as a large step. */
function maxStep(pcm: Int16Array): number {
  let i = 0
  while (i < pcm.length && pcm[i] === 0) i++
  let m = 0
  for (; i + 1 < pcm.length; i++) m = Math.max(m, Math.abs(pcm[i + 1] - pcm[i]))
  return m
}

test('a looping local layer has no silence at the loop point, over 3 loops, and the PCM is smooth across it', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const clip = makeClip()
  const input = new MixerInput('amb:t', localSong(clip), { loop: true })
  try {
    const pcm = await capture(input, CLIP_SEC * 3.4)
    assert.ok(pcm.length / 48000 >= CLIP_SEC * 3.3, 'captured more than 3 loops')
    // Sine of amplitude A: the biggest step is A * 2 * pi * 440 / 48000, about 0.058 * A.
    const peak = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    assert.ok(peak > 1000, `the layer is audible (peak ${peak})`)
    const gap = longestSilenceMs(pcm)
    assert.ok(gap <= 20, `longest silence after the first sound is ${gap.toFixed(1)} ms`)
    const step = maxStep(pcm)
    assert.ok(step <= peak * 0.058 * 1.5, `the biggest sample step is ${step}, peak ${peak}: a splice is not smooth`)
    // The position reported to the layer card wraps at the loop length, not at the song's rounded length.
    const pos = input.positionSec
    assert.ok(pos >= 0 && pos < CLIP_SEC + 0.05, `loop position ${pos.toFixed(2)} s is inside one loop`)
  } finally {
    input.kill()
  }
})

test('the loop runs in one ffmpeg: it is not respawned at the loop point', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const clip = makeClip()
  const input = new MixerInput('amb:t2', localSong(clip), { loop: true })
  try {
    const first = (input as unknown as { ffmpeg: unknown }).ffmpeg
    await capture(input, CLIP_SEC * 2.5)
    assert.equal((input as unknown as { ffmpeg: unknown }).ffmpeg, first, 'the same ffmpeg process after 2 loops')
  } finally {
    input.kill()
  }
})

// ---- store requests: only the scene on air ----

const link = (id: string, over: Partial<Song> = {}): Song => ({
  id, albumId: '', artistId: '', title: id, url: `https://www.youtube.com/watch?v=${id}`, videoId: id,
  duration: 300, tags: [], addedAt: 0, sourceType: 'youtube', ...over
})

function storeRig() {
  const downloads: Array<{ url: string; maxBytes: number }> = []
  const songs = new Map<string, Song>()
  const store = new PadStore({
    mediaDir: '/nonexistent-media',
    getSong: (id) => songs.get(id),
    setCopy: () => {},
    onFail: () => {},
    onStored: () => {},
    download: async (_dir, url, maxBytes) => {
      downloads.push({ url, maxBytes })
      return '/nonexistent-media/x.webm'
    }
  })
  return { store, songs, downloads }
}

test('ambience items have their own caps: 15 min and 60 MB', async () => {
  assert.equal(MAX_AMBIENCE_SEC, 900)
  assert.equal(MAX_AMBIENCE_BYTES, 60 * 1024 * 1024)
  assert.ok(wantsStoredCopy(link('a', { duration: 800 }), AMBIENCE_LIMITS.maxSec))
  assert.ok(!wantsStoredCopy(link('a', { duration: 901 }), AMBIENCE_LIMITS.maxSec))
  assert.ok(!wantsStoredCopy(link('a', { duration: 300 })), 'a pad cap of 60 s still holds for a pad')
  assert.ok(padDownloadArgs('https://x.test/a', 'o', AMBIENCE_LIMITS.maxBytes).includes(String(60 * 1024 * 1024)))
  const { store, songs, downloads } = storeRig()
  songs.set('a', link('a'))
  songs.set('b', link('b', { duration: 901 }))
  store.request(songs.get('a')!, AMBIENCE_LIMITS)
  store.request(songs.get('b')!, AMBIENCE_LIMITS)
  await store.idle()
  assert.deepEqual(downloads, [{ url: songs.get('a')!.url, maxBytes: MAX_AMBIENCE_BYTES }])
})

test('only the scene on air is stored', async () => {
  const { store, songs, downloads } = storeRig()
  for (const id of ['a', 'b', 'c', 'd']) songs.set(id, link(id))
  const onAir = { ambience: [{ songId: 'a' }, { songId: 'b', pool: ['c'] }] }
  // Scene 'other' holds song d. It is saved but never on air, so nothing requests it.
  requestSceneAmbience(store, onAir, (id) => songs.get(id))
  await store.idle()
  assert.deepEqual(downloads.map((d) => d.url.split('=')[1]).sort(), ['a', 'b', 'c'])
  assert.deepEqual(sceneAmbienceIds(onAir).sort(), ['a', 'b', 'c'])
})

test('library.ts asks for ambience copies from sceneMarkPlayed only', () => {
  const src = readFileSync(new URL('../src/main/ipc/library.ts', import.meta.url), 'utf8')
  const calls = [...src.matchAll(/storeSceneAmbience\(/g)]
  assert.equal(calls.length, 1, 'one call')
  const handler = src.slice(src.indexOf('handle(IPC.sceneMarkPlayed'))
  assert.ok(handler.slice(0, handler.indexOf('\n  })')).includes('storeSceneAmbience(id)'), 'the call is in the sceneMarkPlayed handler')
})
