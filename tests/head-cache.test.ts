// Heads of Up Next (unit M3): the cap, eviction, lookup refresh, and the exact join of the head
// with the stream. The join tests run the real ffmpeg on a generated clip (and on the demo clips
// when demo-out/media has them). No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HeadCache, ffmpegHead, HEAD_BYTES, MAX_HEADS, HEAD_CONCURRENCY, LOOKUP_MAX_AGE_MS, RETRY_AFTER_MS
} from '../src/main/bot/head-cache.ts'
import { MixerInput, FRAME_BYTES } from '../src/main/bot/Mixer.ts'
import { padDecodeArgs } from '../src/main/bot/pad-cache.ts'
import { FFMPEG } from '../src/main/bot/binaries.ts'
import type { Song } from '../src/shared/types.ts'

const song = (id: string, over: Partial<Song> = {}): Song => ({
  id, albumId: '', artistId: '', title: id, url: `https://example.test/${id}`, videoId: `yt:${id}`,
  duration: 200, tags: [], addedAt: 0, sourceType: 'youtube', ...over
})

interface Rig {
  cache: HeadCache
  decodes: string[]
  lookups: string[]
  now: { t: number }
  release: () => void
  releaseLookup: () => void
  active: () => number
  peak: () => number
  done: () => void
}

/** A cache with fake lookup and decode. With `hold`, each decode waits until `release()`. */
function rig(opts: { holdLookup?: boolean; hold?: boolean; bytes?: number; maxBytes?: number; failLookup?: boolean; failDecode?: boolean } = {}): Rig {
  const dir = mkdtempSync(join(tmpdir(), 'qs-heads-test-'))
  const now = { t: 1_000_000 }
  const decodes: string[] = []
  const lookups: string[] = []
  const waiting: Array<() => void> = []
  const lookupWaiting: Array<() => void> = []
  let active = 0
  let peak = 0
  const cache = new HeadCache({
    mediaDir: '/media', dir, now: () => now.t, maxBytes: opts.maxBytes,
    lookup: async (s) => {
      lookups.push(s.id)
      if (opts.holdLookup) await new Promise<void>((r) => lookupWaiting.push(r))
      return !opts.failLookup
    },
    decode: async (s, info, signal) => {
      decodes.push(s.id)
      active++
      peak = Math.max(peak, active)
      if (opts.hold) await new Promise<void>((r) => { waiting.push(r); signal.addEventListener('abort', () => r(), { once: true }) })
      active--
      if (opts.failDecode || signal.aborted) return null
      assert.ok(info === null || info.startsWith(dir), 'the lookup file is in the cache folder')
      return { pcm: Buffer.alloc(opts.bytes ?? 1000, 1), complete: false }
    }
  })
  return {
    cache, decodes, lookups, now,
    release: () => { while (waiting.length) waiting.shift()!() },
    releaseLookup: () => { while (lookupWaiting.length) lookupWaiting.shift()!() },
    active: () => active, peak: () => peak,
    done: () => { cache.dispose(); rmSync(dir, { recursive: true, force: true }) }
  }
}

test('a head is kept for at most 4 items, in order', async () => {
  const r = rig()
  try {
    const all = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => song(x))
    r.cache.setOrder(all)
    await r.cache.idle()
    assert.equal(MAX_HEADS, 4)
    assert.deepEqual(['a', 'b', 'c', 'd'].map((x) => !!r.cache.take(song(x))), [true, true, true, true])
    assert.equal(r.cache.take(song('e')), undefined)
    assert.equal(r.cache.stats.heads, 4)
  } finally { r.done() }
})

test('the byte cap is enforced: the item last in the order goes first', async () => {
  const r = rig({ bytes: 1000, maxBytes: 2500 })
  try {
    r.cache.setOrder(['a', 'b', 'c', 'd'].map((x) => song(x)))
    await r.cache.idle()
    assert.ok(r.cache.stats.bytes <= 2500, `held ${r.cache.stats.bytes} bytes`)
    assert.equal(r.cache.stats.heads, 2)
    assert.ok(r.cache.take(song('a')), 'the first item stays')
  } finally { r.done() }
})

test('a head over the cap alone is refused', async () => {
  const r = rig({ bytes: 1000, maxBytes: 500 })
  try {
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.equal(r.cache.stats.heads, 0)
  } finally { r.done() }
})

test('a new order drops the heads that left it and stops a running decode', async () => {
  const r = rig({ hold: true })
  try {
    r.cache.setOrder([song('a'), song('b')])
    await new Promise((x) => setTimeout(x, 20))
    r.release()
    await r.cache.idle()
    assert.equal(r.cache.stats.heads, 2)
    r.cache.setOrder([song('b'), song('c')]) // a leaves, c arrives
    assert.equal(r.cache.take(song('a')), undefined)
    assert.ok(r.cache.take(song('b')))
    await new Promise((x) => setTimeout(x, 20))
    r.cache.setOrder([song('b')]) // c leaves while it decodes
    await r.cache.idle()
    assert.equal(r.cache.take(song('c')), undefined)
    assert.equal(r.cache.stats.heads, 1)
  } finally { r.done() }
})

test('two decodes run at a time', async () => {
  const r = rig({ hold: true })
  try {
    r.cache.setOrder(['a', 'b', 'c', 'd'].map((x) => song(x)))
    await new Promise((x) => setTimeout(x, 30))
    assert.equal(HEAD_CONCURRENCY, 2)
    assert.equal(r.active(), 2)
    r.release()
    await new Promise((x) => setTimeout(x, 30))
    r.release()
    await r.cache.idle()
    assert.equal(r.peak(), 2)
    assert.equal(r.cache.stats.heads, 4)
  } finally { r.done() }
})

test('a lookup older than 4 hours is made again with its head, and is not used meanwhile', async () => {
  const r = rig()
  try {
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.deepEqual(r.lookups, ['a'])
    const first = r.cache.take(song('a'))!.infoJson
    r.now.t += LOOKUP_MAX_AGE_MS - 1
    assert.ok(r.cache.take(song('a')), 'just under 4 h is still good')
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.deepEqual(r.lookups, ['a'], 'no new lookup under 4 h')
    r.now.t += 2
    assert.equal(r.cache.take(song('a')), undefined, 'over 4 h is a miss')
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.deepEqual(r.lookups, ['a', 'a'])
    const second = r.cache.take(song('a'))!.infoJson
    assert.notEqual(second, first, 'a new lookup file, so a running stream never reads a half-written one')
  } finally { r.done() }
})

test('a failed lookup (from the stream) makes the lookup and head again', async () => {
  const r = rig()
  try {
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    r.cache.lookupFailed(song('a'))
    assert.equal(r.cache.take(song('a')), undefined)
    await r.cache.idle()
    assert.deepEqual(r.lookups, ['a', 'a'])
    assert.ok(r.cache.take(song('a')))
  } finally { r.done() }
})

test('a head that failed is tried again only after a minute', async () => {
  const r = rig({ failDecode: true })
  try {
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.deepEqual(r.decodes, ['a'])
    r.now.t += RETRY_AFTER_MS + 1
    r.cache.setOrder([song('a')])
    await r.cache.idle()
    assert.deepEqual(r.decodes, ['a', 'a'])
  } finally { r.done() }
})

test('a local file takes the same path with no lookup, and a file outside the media folder is refused', async () => {
  const r = rig()
  try {
    const inside = song('l', { sourceType: 'local', url: '/media/x.mp3' })
    // keyOf stats the file, so give it one.
    const c = new HeadCache({
      mediaDir: '/media', stat: () => ({ mtimeMs: 1, size: 1 }),
      decode: async (_s, info) => { assert.equal(info, null); return { pcm: Buffer.alloc(100), complete: true } },
      lookup: async () => { throw new Error('a local file needs no lookup') }
    })
    c.setOrder([inside, song('o', { sourceType: 'local', url: '/etc/passwd' }), song('f', { url: 'file:///etc/passwd' })])
    await c.idle()
    assert.deepEqual(c.take(inside)?.complete, true)
    assert.equal(c.stats.heads, 1)
    c.dispose()
  } finally { r.done() }
})

test('dispose removes the saved lookups', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qs-heads-test-'))
  const c = new HeadCache({
    mediaDir: '/media', dir: join(dir, 'h'),
    lookup: async (_s, file) => { writeFileSync(file, '{}'); return true },
    decode: async () => ({ pcm: Buffer.alloc(100), complete: false })
  })
  c.setOrder([song('a'), song('b')])
  await c.idle()
  assert.equal(readdirSync(join(dir, 'h')).length, 2)
  c.setOrder([song('a')])
  assert.equal(readdirSync(join(dir, 'h')).length, 1, 'a head that leaves takes its lookup with it')
  c.dispose()
  assert.equal(existsSync(join(dir, 'h')), false)
  rmSync(dir, { recursive: true, force: true })
})

// ---------------------------------------------------------------- Play during a running job (ready)

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))

test('Play while the job runs waits for it and gets the head', async () => {
  // A local file has no lookup: the head is the only thing to wait for.
  let finish!: () => void
  const c = new HeadCache({
    mediaDir: '/media', stat: () => ({ mtimeMs: 1, size: 1 }),
    decode: async () => { await new Promise<void>((r) => { finish = r }); return { pcm: Buffer.alloc(100, 2), complete: false } }
  })
  try {
    const local = song('l', { sourceType: 'local', url: '/media/x.mp3' })
    c.setOrder([local])
    await tick()
    const t0 = Date.now()
    const got = c.ready(local, 2000)
    await tick(60)
    finish()
    const res = await got
    assert.ok(res?.head, 'the head')
    assert.equal(res.head.pcm.length, 100)
    assert.ok(Date.now() - t0 < 1000, 'ends when the head is ready, not at the bound')
  } finally { c.dispose() }
})

test('Play with the lookup saved but no head yet streams from the lookup at once', async () => {
  const r = rig({ holdLookup: true, hold: true })
  try {
    r.cache.setOrder([song('a')])
    await tick()
    const got = r.cache.ready(song('a'), 2000)
    r.releaseLookup()
    const t0 = Date.now()
    const res = await got // the decode is held: this ends on the lookup alone
    assert.ok(Date.now() - t0 < 500)
    assert.equal(res?.head, undefined)
    assert.ok(res?.infoJson, 'the saved lookup')
    // A second Play now finds the lookup with no wait.
    assert.ok((await r.cache.ready(song('a'), 2000))?.infoJson)
    r.release()
    await r.cache.idle()
    assert.ok(r.cache.take(song('a')), 'the head still arrives for the next play')
  } finally { r.done() }
})

test('Play falls back to a cold start when the job fails, when the wait ends, and when no job runs', async () => {
  const failed = rig({ holdLookup: true, failLookup: true })
  try {
    failed.cache.setOrder([song('a')])
    await tick()
    const got = failed.cache.ready(song('a'), 2000)
    failed.releaseLookup()
    const t0 = Date.now()
    assert.equal(await got, undefined)
    assert.ok(Date.now() - t0 < 500, 'a failed job ends the wait at once')
  } finally { failed.done() }
  const slow = rig({ holdLookup: true })
  try {
    slow.cache.setOrder([song('a')])
    await tick()
    const t0 = Date.now()
    assert.equal(await slow.cache.ready(song('a'), 60), undefined)
    assert.ok(Date.now() - t0 >= 55, 'the wait is bounded by maxMs')
  } finally { slow.done() }
  const none = rig()
  try {
    assert.equal(await none.cache.ready(song('z'), 2000), undefined, 'no job')
    assert.equal(await none.cache.ready(song('z', { url: 'file:///etc/passwd' }), 2000), undefined, 'not allowed')
  } finally { none.done() }
})

test('Play does not wait for a job that still waits for a free slot', async () => {
  const r = rig({ holdLookup: true })
  try {
    r.cache.setOrder(['a', 'b', 'c'].map((x) => song(x))) // a and b run, c is queued
    await tick()
    const t0 = Date.now()
    assert.equal(await r.cache.ready(song('c'), 2000), undefined)
    assert.ok(Date.now() - t0 < 200)
  } finally { r.done() }
})

test('DiscordBot.play waits for the running job and passes the head to the input', async () => {
  const { DiscordBot } = await import('../src/main/bot/DiscordBot.ts')
  const bot = new DiscordBot('/media')
  const added: Array<{ head?: unknown; infoJson?: string }> = []
  const mixer = (bot as unknown as { mixer: Record<string, unknown> }).mixer
  mixer.addInput = (_id: string, _s: Song, opts: { head?: unknown; infoJson?: string }) => { added.push(opts); return { setGain() {} } }
  mixer.getInput = () => undefined
  mixer.removeInput = () => {}
  const head = { pcm: Buffer.alloc(8), complete: false, infoJson: '/x.json' }
  const bin = bot as unknown as { heads: Record<string, unknown> }
  const real = bin.heads
  try {
    // A job that ends 40 ms after Play: the input gets the head.
    bin.heads = { ...real, take: () => undefined, ready: async () => { await tick(40); return { head } }, dispose: () => {} }
    await bot.play(song('a'))
    assert.equal(added[0].head && (added[0].head as { pcm: Buffer }).pcm, head.pcm)
    assert.equal(added[0].infoJson, '/x.json')
    // Only the lookup is ready: no head, but the saved lookup.
    bin.heads = { ...real, take: () => undefined, ready: async () => ({ infoJson: '/y.json' }), dispose: () => {} }
    await bot.play(song('b'))
    assert.equal(added[1].head, undefined)
    assert.equal(added[1].infoJson, '/y.json')
    // The job fails or times out: a cold start, as before.
    bin.heads = { ...real, take: () => undefined, ready: async () => undefined, dispose: () => {} }
    await bot.play(song('c'))
    assert.equal(added[2].head, undefined)
    assert.equal(added[2].infoJson, undefined)
    // A newer Play that came while this one waited wins.
    bin.heads = { ...real, take: () => undefined, ready: async () => { await tick(40); return { head } }, dispose: () => {} }
    const first = bot.play(song('d'))
    await tick(5)
    bin.heads = { ...real, take: () => undefined, ready: async () => undefined, dispose: () => {} }
    await bot.play(song('e'))
    await first
    assert.equal(added.length, 4, 'the stale play added nothing')
  } finally { bin.heads = real; bot.dispose() }
})

test('DiscordBot.play shows buffering at once while it waits, when nothing is audible', async () => {
  const { DiscordBot } = await import('../src/main/bot/DiscordBot.ts')
  const bot = new DiscordBot('/media')
  const mixer = (bot as unknown as { mixer: Record<string, unknown> }).mixer
  mixer.addInput = () => ({ setGain() {} })
  mixer.getInput = () => undefined
  mixer.removeInput = () => {}
  const states: string[] = []
  bot.on('playerStatus', (s: { state: string }) => states.push(s.state))
  const bin = bot as unknown as { heads: Record<string, unknown> }
  const real = bin.heads
  try {
    bin.heads = { ...real, take: () => undefined, ready: async () => { await tick(40); return undefined }, dispose: () => {} }
    const p = bot.play(song('a'))
    await tick(5)
    assert.deepEqual(states, ['buffering'], 'the status says buffering before the wait ends')
    await p
  } finally { bin.heads = real; bot.dispose() }
})

// ---------------------------------------------------------------- the join, with the real ffmpeg

const hasFfmpeg = spawnSync(FFMPEG, ['-version']).status === 0

/** Decode a whole local file with the stream args. This is what the stream path produces. */
function fullDecode(file: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, padDecodeArgs({ ...song('x'), sourceType: 'local', url: file }))
    const chunks: Buffer[] = []
    p.stdout.on('data', (c: Buffer) => chunks.push(c))
    p.stderr.on('data', () => {})
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg ${code}`))))
  })
}

/** Pull frames from the input the way the mixer does, until it ends. Returns the PCM it produced. */
async function drain(input: MixerInput): Promise<Buffer> {
  const out: Buffer[] = []
  const acc = new Int32Array(FRAME_BYTES / 2)
  const state = input as unknown as { realBytes: number }
  const t0 = Date.now()
  while (!input.done) {
    if (Date.now() - t0 > 60_000) throw new Error('the input did not end')
    acc.fill(0)
    const before = state.realBytes
    input.readFrame(acc)
    const n = state.realBytes - before
    if (n === 0) { await new Promise((r) => setTimeout(r, 2)); continue }
    const frame = Buffer.alloc(n)
    for (let i = 0; i < n / 2; i++) frame.writeInt16LE(acc[i], i * 2)
    out.push(frame)
  }
  return Buffer.concat(out)
}

function makeClips(dir: string): string[] {
  const clips: string[] = []
  const sine = join(dir, 'sine.wav')
  const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=22', '-ac', '2', '-ar', '48000', sine])
  assert.equal(r.status, 0, 'ffmpeg made the sine clip')
  clips.push(sine)
  const demo = join(process.cwd(), 'demo-out', 'media', 'Horror Chains Rattle Sound Effect.mp3')
  if (existsSync(demo)) clips.push(demo) // a demo clip, when the demo has been set up on this machine
  return clips
}

test('the head and the stream join with no gap and no repeat', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qs-join-test-'))
  try {
    for (const file of makeClips(dir)) {
      const full = await fullDecode(file)
      assert.ok(full.length > HEAD_BYTES + 3 * FRAME_BYTES, 'the clip is longer than the head')
      const head = await ffmpegHead({ ...song('x'), sourceType: 'local', url: file }, null, new AbortController().signal)
      assert.ok(head && !head.complete)
      assert.equal(head.pcm.length, HEAD_BYTES)
      assert.ok(head.pcm.equals(full.subarray(0, HEAD_BYTES)), `${file}: the head is the first 8 s of the full decode`)
      const input = new MixerInput('t', { ...song('x'), sourceType: 'local', url: file }, { head: { pcm: head.pcm, complete: false } })
      const joined = await drain(input)
      assert.equal(joined.length, full.length, `${file}: same length`)
      assert.ok(joined.equals(full), `${file}: the joined PCM is the full decode`)
      input.kill()
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a sine has no step across the join', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qs-join-test-'))
  try {
    const file = makeClips(dir)[0]
    const url = file
    const head = (await ffmpegHead({ ...song('x'), sourceType: 'local', url }, null, new AbortController().signal))!
    const joined = await drain(new MixerInput('s', { ...song('x'), sourceType: 'local', url }, { head: { pcm: head.pcm, complete: false } }))
    const left = (i: number): number => joined.readInt16LE(i * 4)
    const at = HEAD_BYTES / 4 // the first sample from the stream
    let max = 0
    for (let i = 1000; i < 2000; i++) max = Math.max(max, Math.abs(left(i) - left(i - 1)))
    for (let i = at - 3; i <= at + 3; i++) assert.ok(Math.abs(left(i) - left(i - 1)) <= max * 1.05, `step at the join, sample ${i - at}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a head the size of a short track plays to its end with no stream', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qs-join-test-'))
  try {
    const file = join(dir, 'short.wav')
    assert.equal(spawnSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=330:d=3', '-ac', '2', '-ar', '48000', file]).status, 0)
    const s = { ...song('x'), sourceType: 'local' as const, url: file }
    const head = (await ffmpegHead(s, null, new AbortController().signal))!
    assert.equal(head.complete, true)
    assert.ok(head.pcm.equals(await fullDecode(file)))
    let ended = false
    const input = new MixerInput('c', s, { head: { pcm: head.pcm, complete: true }, onEnd: () => { ended = true } })
    const out = await drain(input)
    assert.ok(out.equals(head.pcm) && ended)
    assert.equal((input as unknown as { ffmpeg: unknown }).ffmpeg, null, 'no process started')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
