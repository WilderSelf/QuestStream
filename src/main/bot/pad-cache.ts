import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { FFMPEG, SPAWN_ENV } from './binaries'
import { buildAfChain } from './effects'
import { isInMediaDir } from '../library/media'
import { BYTES_PER_SEC, CHANNELS, SAMPLE_RATE } from './Mixer'
import type { Song } from '../../shared/types'

/** A pad longer than this streams. */
export const MAX_PAD_SEC = 30
/** All decoded pads together stay under this. The oldest-used pad goes first. */
export const MAX_CACHE_BYTES = 64 * 1024 * 1024
/** ffmpeg decodes running at once. */
export const DECODE_CONCURRENCY = 2

export interface PadCacheOpts {
  mediaDir: string
  maxPadBytes?: number
  maxBytes?: number
  concurrency?: number
  /** Decode a song to s16le PCM, or null on failure or when it is over `maxPadBytes`. */
  decode?: (song: Song, maxPadBytes: number) => Promise<Buffer | null>
  /** The source file's identity. null when the file is gone. */
  stat?: (path: string) => { mtimeMs: number; size: number } | null
}

/**
 * Decode ffmpeg args for a pad. They match the streaming path in MixerInput.spawn (same
 * `buildAfChain`, 48 kHz, stereo, s16le), so a cached pad sounds the same as a streamed one.
 */
export function padDecodeArgs(song: Song): string[] {
  return [
    '-i', song.url,
    '-af', buildAfChain(song.effect),
    '-ar', String(SAMPLE_RATE),
    '-ac', String(CHANNELS),
    '-f', 's16le',
    '-loglevel', 'error',
    'pipe:1'
  ]
}

/** Decode with a child ffmpeg. Stops and returns null when the output grows past `maxPadBytes`. */
export function ffmpegDecode(song: Song, maxPadBytes: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, padDecodeArgs(song), { windowsHide: true, env: SPAWN_ENV })
    const chunks: Buffer[] = []
    let bytes = 0
    let over = false
    child.stderr.on('data', () => {})
    child.stdout.on('data', (c: Buffer) => {
      bytes += c.length
      if (bytes > maxPadBytes) {
        over = true
        child.kill('SIGKILL')
        return
      }
      chunks.push(c)
    })
    child.on('error', () => resolve(null))
    child.on('close', (code) => {
      if (over || code !== 0 || bytes === 0) return resolve(null)
      // Own the memory: a concat of small chunks, 4-byte aligned in length (whole stereo samples).
      const whole = bytes - (bytes % 4)
      resolve(Buffer.concat(chunks, whole))
    })
  })
}

interface Entry {
  key: string
  pcm: Buffer
}

/**
 * Soundboard pads decoded to PCM in memory. `get` is a plain lookup. It never starts a
 * process, so a press that finds its pad mixes it at once. A miss, a pad over the length cap, a
 * pad that does not fit the cache, a stale pad (the source file changed) or a failed decode
 * all return undefined, and the caller streams as before.
 *
 * The key holds the song id, the effect, the path and the file's mtime and size. An edited
 * file or a changed effect is a different key, so it decodes again. Gain is not in the key:
 * the mixer applies it. Only local files in the media folder are cached.
 */
export class PadCache {
  private readonly entries = new Map<string, Entry>() // by song id; Map order is the use order
  private readonly pending = new Map<string, string>() // song id → key being decoded
  private readonly refused = new Set<string>() // keys that failed or were over the cap
  private readonly queue: Array<() => void> = []
  private running = 0
  private total = 0
  private readonly maxPadBytes: number
  private readonly maxBytes: number
  private readonly concurrency: number
  private readonly decode: (song: Song, maxPadBytes: number) => Promise<Buffer | null>
  private readonly stat: (path: string) => { mtimeMs: number; size: number } | null
  private readonly mediaDir: string
  /** When false, nothing is stored and every lookup misses. */
  enabled = true

  constructor(opts: PadCacheOpts) {
    this.mediaDir = opts.mediaDir
    this.maxPadBytes = opts.maxPadBytes ?? MAX_PAD_SEC * BYTES_PER_SEC
    this.maxBytes = opts.maxBytes ?? MAX_CACHE_BYTES
    this.concurrency = opts.concurrency ?? DECODE_CONCURRENCY
    this.decode = opts.decode ?? ffmpegDecode
    this.stat = opts.stat ?? ((p) => {
      try {
        const s = statSync(p)
        return { mtimeMs: s.mtimeMs, size: s.size }
      } catch {
        return null
      }
    })
  }

  /** The cache key of a song, or null when the song cannot be cached. */
  keyOf(song: Song): string | null {
    if (song.sourceType !== 'local' || !song.url) return null
    if (song.duration > this.maxPadBytes / BYTES_PER_SEC) return null // known too long: do not spawn
    if (!isInMediaDir(this.mediaDir, song.url)) return null
    const st = this.stat(song.url)
    if (!st) return null
    return [song.id, song.effect ?? '', song.url, st.mtimeMs, st.size].join('|')
  }

  /** Decoded PCM for this song, or undefined. Marks the pad as just used. */
  get(song: Song): Buffer | undefined {
    if (!this.enabled) return undefined
    const e = this.entries.get(song.id)
    if (!e) return undefined
    if (e.key !== this.keyOf(song)) return undefined // the file or effect changed since the decode
    this.entries.delete(song.id)
    this.entries.set(song.id, e) // most recently used goes last
    return e.pcm
  }

  /** Decode this song in the background. Does nothing when it is cached, queued or refused. */
  warm(song: Song): void {
    if (!this.enabled) return
    const key = this.keyOf(song)
    if (!key || this.refused.has(key)) return
    if (this.entries.get(song.id)?.key === key) return
    if (this.pending.get(song.id) === key) return
    this.pending.set(song.id, key)
    this.queue.push(() => void this.run(song, key))
    this.pump()
  }

  /** Forget a pad. */
  remove(songId: string): void {
    const e = this.entries.get(songId)
    if (e) {
      this.total -= e.pcm.length
      this.entries.delete(songId)
    }
    this.pending.delete(songId)
  }

  /** Forget every pad whose song id is not in `keep`. */
  retain(keep: ReadonlySet<string>): void {
    for (const id of [...this.entries.keys()]) if (!keep.has(id)) this.remove(id)
    for (const id of [...this.pending.keys()]) if (!keep.has(id)) this.remove(id)
  }

  /** Test and diagnostics: total PCM bytes held and the number of pads. */
  get stats(): { bytes: number; pads: number } {
    return { bytes: this.total, pads: this.entries.size }
  }

  /** Resolves when no decode is queued or running. */
  async idle(): Promise<void> {
    while (this.running > 0 || this.queue.length > 0) await new Promise((r) => setTimeout(r, 5))
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length > 0) {
      this.running++
      this.queue.shift()!()
    }
  }

  private async run(song: Song, key: string): Promise<void> {
    let pcm: Buffer | null = null
    if (this.pending.get(song.id) !== key) {
      this.running--
      this.pump()
      return // removed or changed while it waited in the queue
    }
    try {
      pcm = await this.decode(song, this.maxPadBytes)
    } catch {
      pcm = null
    }
    this.running--
    // The pad was removed, or changed again, while it decoded: drop this result.
    const current = this.pending.get(song.id) === key
    if (current) this.pending.delete(song.id)
    if (current && this.enabled) this.store(song.id, key, pcm)
    this.pump()
  }

  private store(songId: string, key: string, pcm: Buffer | null): void {
    if (!pcm || pcm.length > this.maxPadBytes || pcm.length > this.maxBytes) {
      this.refused.add(key) // do not decode it again on every press
      return
    }
    this.remove(songId) // replaces an older decode of the same song
    while (this.total + pcm.length > this.maxBytes) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.remove(oldest)
    }
    this.entries.set(songId, { key, pcm })
    this.total += pcm.length
  }
}
