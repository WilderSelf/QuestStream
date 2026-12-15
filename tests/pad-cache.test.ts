// Pad cache (unit P3a): soundboard pads decoded to PCM ahead of time. The cache never fails a
// press: a miss, a pad over the cap, a stale file or a failed decode returns undefined and the
// bot streams as before.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PadCache, padDecodeArgs } from '../src/main/bot/pad-cache.ts'
import { Mixer, MixerInput, BYTES_PER_SEC, FRAME_BYTES } from '../src/main/bot/Mixer.ts'
import { DiscordBot } from '../src/main/bot/DiscordBot.ts'
import { buildAfChain } from '../src/main/bot/effects.ts'
import { FFMPEG } from '../src/main/bot/binaries.ts'
import type { Song } from '../src/shared/types.ts'

const MEDIA = '/media'
const song = (id: string, over: Partial<Song> = {}): Song => ({
  id, albumId: '', artistId: '', title: id, url: `${MEDIA}/${id}.wav`, videoId: `local:${id}`,
  duration: 1, tags: [], addedAt: 0, sourceType: 'local', ...over
})

/** A cache with a fake decoder and a fake file system. `files` maps path → mtime. */
function rig(opts: { maxPadBytes?: number; maxBytes?: number; concurrency?: number; size?: number } = {}) {
  const files = new Map<string, number>()
  const calls: string[] = []
  let live = 0
  let peak = 0
  const cache = new PadCache({
    mediaDir: MEDIA,
    maxPadBytes: opts.maxPadBytes,
    maxBytes: opts.maxBytes,
    concurrency: opts.concurrency,
    stat: (p) => (files.has(p) ? { mtimeMs: files.get(p)!, size: 1 } : null),
    decode: async (s) => {
      calls.push(`${s.id}:${s.effect ?? ''}`)
      live++
      peak = Math.max(peak, live)
      await new Promise((r) => setTimeout(r, 10))
      live--
      return Buffer.alloc(opts.size ?? 100, 1)
    }
  })
  const add = (s: Song, mtime = 1): Song => (files.set(s.url, mtime), s)
  return { cache, files, calls, add, peak: () => peak }
}

test('a warmed pad is returned, and a second warm does not decode again', async () => {
  const r = rig()
  const a = r.add(song('a'))
  assert.equal(r.cache.get(a), undefined) // cold: miss, no throw
  r.cache.warm(a)
  r.cache.warm(a) // already queued
  await r.cache.idle()
  r.cache.warm(a) // already cached
  await r.cache.idle()
  assert.equal(r.cache.get(a)?.length, 100)
  assert.deepEqual(r.calls, ['a:'])
})

test('a pad over the per-pad cap falls back (undefined) and is not decoded again', async () => {
  const r = rig({ maxPadBytes: 50 }) // the fake decoder returns 100 bytes
  const a = r.add(song('a', { duration: 0 })) // length unknown, so the decode runs and the byte cap decides
  r.cache.warm(a)
  await r.cache.idle()
  assert.equal(r.cache.get(a), undefined)
  assert.equal(r.cache.stats.bytes, 0)
  r.cache.warm(a)
  await r.cache.idle()
  assert.equal(r.calls.length, 1)
})

test('a song known to be longer than the cap is never decoded', async () => {
  const r = rig({ maxPadBytes: 2 * BYTES_PER_SEC })
  const a = r.add(song('a', { duration: 3 }))
  r.cache.warm(a)
  await r.cache.idle()
  assert.equal(r.calls.length, 0)
  assert.equal(r.cache.get(a), undefined)
})

test('total cap: the least recently used pad is evicted', async () => {
  const r = rig({ maxBytes: 250 })
  const [a, b, c] = ['a', 'b', 'c'].map((n) => r.add(song(n)))
  r.cache.warm(a); r.cache.warm(b)
  await r.cache.idle()
  assert.ok(r.cache.get(a)) // touch a, so b is now the oldest
  r.cache.warm(c)
  await r.cache.idle()
  assert.equal(r.cache.get(b), undefined)
  assert.ok(r.cache.get(a))
  assert.ok(r.cache.get(c))
  assert.ok(r.cache.stats.bytes <= 250)
})

test('a pad larger than the whole cache falls back', async () => {
  const r = rig({ maxBytes: 50 })
  const a = r.add(song('a'))
  r.cache.warm(a)
  await r.cache.idle()
  assert.equal(r.cache.get(a), undefined)
  assert.equal(r.cache.stats.bytes, 0)
})

test('the effect is in the key: a changed effect misses, then decodes again', async () => {
  const r = rig()
  const dry = r.add(song('a'))
  r.cache.warm(dry)
  await r.cache.idle()
  const wet = { ...dry, effect: 'cavern' }
  assert.equal(r.cache.get(wet), undefined)
  r.cache.warm(wet)
  await r.cache.idle()
  assert.ok(r.cache.get(wet))
  assert.equal(r.cache.get(dry), undefined) // one entry per song: the new decode replaced the old
  assert.deepEqual(r.calls, ['a:', 'a:cavern'])
  assert.equal(r.cache.stats.pads, 1)
})

test('an edited file (new mtime) misses and decodes again', async () => {
  const r = rig()
  const a = r.add(song('a'), 1)
  r.cache.warm(a)
  await r.cache.idle()
  r.files.set(a.url, 2)
  assert.equal(r.cache.get(a), undefined)
  r.cache.warm(a)
  await r.cache.idle()
  assert.ok(r.cache.get(a))
  assert.equal(r.calls.length, 2)
})

test('remove and retain forget pads', async () => {
  const r = rig()
  const [a, b, c] = ['a', 'b', 'c'].map((n) => r.add(song(n)))
  for (const s of [a, b, c]) r.cache.warm(s)
  await r.cache.idle()
  r.cache.remove('a')
  r.cache.retain(new Set(['b']))
  assert.equal(r.cache.get(a), undefined)
  assert.ok(r.cache.get(b))
  assert.equal(r.cache.get(c), undefined)
  assert.equal(r.cache.stats.bytes, 100)
})

test('a pad removed while it decodes is not stored', async () => {
  const r = rig()
  const a = r.add(song('a'))
  r.cache.warm(a)
  r.cache.remove('a')
  await r.cache.idle()
  assert.equal(r.cache.get(a), undefined)
  assert.equal(r.cache.stats.bytes, 0)
})

test('at most 2 decodes run at once', async () => {
  const r = rig()
  for (const n of ['a', 'b', 'c', 'd', 'e']) r.cache.warm(r.add(song(n)))
  await r.cache.idle()
  assert.equal(r.calls.length, 5)
  assert.equal(r.peak(), 2)
})

test('only local files inside the media folder are cached', async () => {
  const r = rig()
  const link = r.add(song('l', { sourceType: 'youtube', url: 'https://example.com/x' }))
  const outside = r.add(song('o', { url: '/etc/passwd' }))
  r.cache.warm(link); r.cache.warm(outside)
  await r.cache.idle()
  assert.equal(r.calls.length, 0)
})

test('a failed decode is a miss, not an error', async () => {
  const cache = new PadCache({ mediaDir: MEDIA, stat: () => ({ mtimeMs: 1, size: 1 }), decode: async () => { throw new Error('boom') } })
  const a = song('a')
  cache.warm(a)
  await cache.idle()
  assert.equal(cache.get(a), undefined)
})

test('decode uses the streaming filter chain, rate and format', () => {
  const s = song('a', { effect: 'cavern' })
  const args = padDecodeArgs(s)
  assert.equal(args[args.indexOf('-af') + 1], buildAfChain('cavern'))
  assert.equal(args[args.indexOf('-ar') + 1], '48000')
  assert.equal(args[args.indexOf('-ac') + 1], '2')
  assert.equal(args[args.indexOf('-f') + 1], 's16le')
})

test('PcmInput mixes frames at the set gain, ends once, and the mixer reaps it', () => {
  const mixer = new Mixer()
  const pcm = Buffer.alloc(FRAME_BYTES * 2 + 100)
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(1000, i)
  let ends = 0
  mixer.addPcmInput('p', pcm, { gain: 0.5, onEnd: () => ends++ })
  const f1 = mixer.produceFrame()
  assert.equal(f1.readInt16LE(0), 500)
  assert.equal(mixer.size, 1)
  mixer.produceFrame()
  const f3 = mixer.produceFrame() // the short tail
  assert.equal(f3.readInt16LE(0), 500)
  assert.equal(f3.readInt16LE(FRAME_BYTES - 2), 0)
  assert.equal(ends, 1)
  assert.equal(mixer.size, 0)
  mixer.produceFrame()
  assert.equal(ends, 1)
  assert.equal(mixer.getInput('p'), undefined)
})

// ---- routing through the bot, with real ffmpeg
function ffmpegAvailable(): boolean {
  try { return spawnSync(FFMPEG, ['-version'], { stdio: 'ignore' }).status === 0 } catch { return false }
}
function writeWav(path: string, sec: number): void {
  const dataLen = BYTES_PER_SEC * sec
  const buf = Buffer.alloc(44 + dataLen)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataLen, 4); buf.write('WAVE', 8); buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(48000, 24)
  buf.writeUInt32LE(BYTES_PER_SEC, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(dataLen, 40)
  writeFileSync(path, buf)
}
const tmp = mkdtempSync(join(tmpdir(), 'qs-pads-'))
const media = join(tmp, 'media')
mkdirSync(media)
after(() => rmSync(tmp, { recursive: true, force: true }))
const HAS_FFMPEG = ffmpegAvailable()

async function padInput(botPads: DiscordBot, s: Song): Promise<'pcm' | 'stream'> {
  const mixer = (botPads as unknown as { mixer: Mixer }).mixer
  botPads.playOneShot(s)
  const kind = mixer.getInput('sfx:1') instanceof MixerInput ? 'stream' : 'pcm'
  assert.equal(mixer.size, 1)
  return kind
}

test('bot: a warm pad plays from memory, a cold or over-cap pad streams', { skip: !HAS_FFMPEG }, async () => {
  const short = join(media, 'short.wav')
  const long = join(media, 'long.wav')
  writeWav(short, 1)
  writeWav(long, 31) // 31 s: over the 30 s cap (duration left at 0, so the byte cap stops the decode)
  const mk = (url: string, id: string): Song => song(id, { url, duration: 0 })

  const bot = new DiscordBot(media)
  try {
    const pads = (bot as unknown as { pads: PadCache }).pads
    const s = mk(short, 'short')
    assert.equal(await padInput(bot, s), 'stream') // cold: falls back, never fails
    ;(bot as unknown as { mixer: Mixer }).mixer.removeInput('sfx:1', 0)
    await pads.idle() // that miss started a decode
    assert.ok(pads.get(s))
    ;(bot as unknown as { sfxCounter: number }).sfxCounter = 0
    assert.equal(await padInput(bot, s), 'pcm') // warm: no ffmpeg

    ;(bot as unknown as { mixer: Mixer }).mixer.removeInput('sfx:1', 0)
    ;(bot as unknown as { sfxCounter: number }).sfxCounter = 0
    const l = mk(long, 'long')
    bot.warmPad(l)
    await pads.idle()
    assert.equal(pads.get(l), undefined) // over the cap
    assert.equal(await padInput(bot, l), 'stream') // still plays, through the old path
  } finally {
    bot.dispose()
  }
})
