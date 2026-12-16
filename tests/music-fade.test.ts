// Music start fade (unit M2): a crossfade only when another music input is audible. From silence
// (nothing playing, paused, still buffering) the new track ramps in over 30 ms. A seek still cuts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DiscordBot } from '../src/main/bot/DiscordBot.ts'
import type { Mixer } from '../src/main/bot/Mixer.ts'
import type { Song } from '../src/shared/types.ts'

const MEDIA = '/media'
const song = (id: string): Song => ({
  id, albumId: '', artistId: '', title: id, url: `https://example.test/${id}`, videoId: `yt:${id}`,
  duration: 200, tags: [], addedAt: 0, sourceType: 'youtube'
})

type Fake = { id: string; paused: boolean; done: boolean; onEnd?: () => void; onError?: () => void; gains: Array<[number, number]>; setGain(t: number, ms: number): void }

/** A bot whose mixer records calls and holds fake inputs, so no yt-dlp or ffmpeg starts. */
function rig() {
  const bot = new DiscordBot(MEDIA)
  const inputs = new Map<string, Fake>()
  const added: Array<{ id: string; gain?: number; fadeInMs?: number; seekSec?: number }> = []
  const removed: Array<[string, number]> = []
  const mixer = (bot as unknown as { mixer: Mixer }).mixer as unknown as Record<string, unknown>
  mixer.addInput = (id: string, _s: Song, opts: { gain?: number; fadeInMs?: number; seekSec?: number }) => {
    const f: Fake = { id, paused: false, done: false, gains: [], setGain(t, ms) { this.gains.push([t, ms]) } }
    inputs.set(id, f)
    added.push({ id, gain: opts.gain, fadeInMs: opts.fadeInMs, seekSec: opts.seekSec })
    return f
  }
  mixer.getInput = (id: string) => inputs.get(id)
  mixer.removeInput = (id: string, ms: number) => { removed.push([id, ms]) }
  // The heartbeat clears this flag when audio flows. The tests do it by hand.
  const flowing = (): void => { (bot as unknown as { musicBuffering: boolean }).musicBuffering = false }
  return { bot, inputs, added, removed, flowing }
}

test('from silence a track ramps in over 30 ms', async () => {
  const r = rig()
  try {
    await r.bot.play(song('a'))
    assert.equal(r.added[0].fadeInMs, 30)
    assert.deepEqual(r.removed, [])
  } finally { r.bot.dispose() }
})

test('a prefetched track from silence ramps in over 30 ms', async () => {
  const r = rig()
  try {
    r.bot.prefetch(song('b'))
    await r.bot.play(song('b'))
    const warm = r.inputs.get(r.added[0].id)!
    assert.deepEqual(warm.gains, [[1, 30]])
  } finally { r.bot.dispose() }
})

test('from a playing track it crossfades over the crossfade time', async () => {
  const r = rig()
  try {
    r.bot.setCrossfadeMs(3000)
    await r.bot.play(song('a'))
    r.flowing()
    await r.bot.play(song('b'))
    assert.equal(r.added[1].fadeInMs, 3000)
    assert.deepEqual(r.removed, [['music:1', 3000]]) // the old track fades out over the same time
  } finally { r.bot.dispose() }
})

test('from a paused track it ramps in over 30 ms and drops the paused track at once', async () => {
  const r = rig()
  try {
    r.bot.setCrossfadeMs(3000)
    await r.bot.play(song('a'))
    r.flowing()
    r.inputs.get('music:1')!.paused = true
    r.bot.pause()
    await r.bot.play(song('b'))
    assert.equal(r.added[1].fadeInMs, 30)
    assert.deepEqual(r.removed, [['music:1', 0]]) // a paused input never advances, so a fade would never end
  } finally { r.bot.dispose() }
})

test('from a track that has not made sound yet it ramps in over 30 ms', async () => {
  const r = rig()
  try {
    await r.bot.play(song('a')) // still buffering
    await r.bot.play(song('b'))
    assert.equal(r.added[1].fadeInMs, 30)
  } finally { r.bot.dispose() }
})

test('a seek keeps its immediate cut', async () => {
  const r = rig()
  try {
    await r.bot.play(song('a'))
    r.flowing()
    await r.bot.play(song('a'), 40)
    assert.equal(r.added[1].fadeInMs, 0)
    assert.deepEqual(r.removed, [['music:1', 0]])
  } finally { r.bot.dispose() }
})
