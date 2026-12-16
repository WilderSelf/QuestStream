import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ytDlp, cookieArgs, FFMPEG, YT_CLIENT_ARGS, SPAWN_ENV } from './binaries'
import { padDecodeArgs } from './pad-cache'
import { trackYtDlpChild } from './updater'
import { isInMediaDir } from '../library/media'
import { probeOn } from '../../shared/latency'
import { BYTES_PER_SEC, streamFromLookupArgs } from './Mixer'
import type { Song } from '../../shared/types'

/** The head is this many seconds of decoded sound from the start of a track. */
export const HEAD_SEC = 8
export const HEAD_BYTES = HEAD_SEC * BYTES_PER_SEC
/** The current track and the next three. Heads of other tracks are dropped. */
export const MAX_HEADS = 4
/** All heads together stay under this (4 heads are about 6.1 MB). */
export const MAX_HEAD_BYTES = 6.5 * 1024 * 1024
/** A saved yt-dlp lookup older than this is made again. The format links in it expire. */
export const LOOKUP_MAX_AGE_MS = 4 * 60 * 60 * 1000
/** Head jobs running at once (each is one lookup plus one decode). */
export const HEAD_CONCURRENCY = 2
/** A head that failed is not tried again for this long. */
export const RETRY_AFTER_MS = 60_000
const LOOKUP_TIMEOUT_MS = 30_000
const DECODE_TIMEOUT_MS = 30_000

/** What `take` gives to the player: the PCM of the head, and the saved lookup for the stream. */
export interface Head {
  pcm: Buffer
  /** True when the head holds the whole track (a track shorter than HEAD_SEC). No stream is needed. */
  complete: boolean
  /** Path of the saved yt-dlp lookup (`--load-info-json`), or null for a local file. */
  infoJson: string | null
}

export interface HeadCacheOpts {
  mediaDir: string
  /** Folder for the saved lookups. Made when first used and removed by `dispose`. */
  dir?: string
  maxHeads?: number
  maxBytes?: number
  concurrency?: number
  maxAgeMs?: number
  retryAfterMs?: number
  now?: () => number
  /** Run `fn` when it is safe to spawn a process. The bot runs it right after a mixer frame. */
  gate?: (fn: () => void) => void
  /** Save the yt-dlp lookup of `song` into `file`. Resolves false on failure. */
  lookup?: (song: Song, file: string, signal: AbortSignal) => Promise<boolean>
  /** Decode the head. `infoJson` is the saved lookup for a link, null for a local file. */
  decode?: (song: Song, infoJson: string | null, signal: AbortSignal) => Promise<{ pcm: Buffer; complete: boolean } | null>
  /** Local file identity. null when the file is gone. */
  stat?: (path: string) => { mtimeMs: number; size: number } | null
}

/** Save the lookup of a link: the whole video record that yt-dlp makes in its first 1 to 1.4 s. */
export function ytdlpLookup(song: Song, file: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      ytDlp(),
      [
        '--dump-single-json', '-f', 'bestaudio/best', '--quiet', '--no-warnings', '--no-playlist',
        ...cookieArgs(), ...YT_CLIENT_ARGS, '--', song.url
      ],
      { windowsHide: true, env: SPAWN_ENV }
    )
    trackYtDlpChild(child)
    const chunks: Buffer[] = []
    const stop = guard(child, signal, LOOKUP_TIMEOUT_MS)
    child.stdout.on('data', (c: Buffer) => chunks.push(c))
    child.stderr.on('data', () => {})
    child.on('error', () => resolve(false))
    child.on('close', (code) => {
      stop()
      if (code !== 0 || signal.aborted || !chunks.length) return resolve(false)
      try {
        writeFileSync(file, Buffer.concat(chunks), { mode: 0o600 })
        resolve(true)
      } catch {
        resolve(false)
      }
    })
  })
}

/** Kill `child` on abort or after `ms`. Returns a function that clears the timer. */
function guard(child: ChildProcess, signal: AbortSignal, ms: number): () => void {
  const kill = (): void => void child.kill('SIGKILL')
  if (signal.aborted) kill()
  else signal.addEventListener('abort', kill, { once: true })
  const timer = setTimeout(kill, ms)
  return () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', kill)
  }
}

/**
 * Decode the first HEAD_SEC seconds of a song, with the same ffmpeg args as the stream path.
 * A link comes from yt-dlp with its saved lookup. Both processes end when the head is read.
 */
export function ffmpegHead(song: Song, infoJson: string | null, signal: AbortSignal): Promise<{ pcm: Buffer; complete: boolean } | null> {
  return new Promise((resolve) => {
    const isLink = song.sourceType !== 'local'
    if (isLink && !infoJson) return resolve(null)
    const ff = spawn(FFMPEG, padDecodeArgs(isLink ? { ...song, url: 'pipe:0' } : song), { windowsHide: true, env: SPAWN_ENV })
    let yt: ChildProcess | null = null
    let ytCode: number | null | undefined
    if (isLink) {
      yt = spawn(ytDlp(), streamFromLookupArgs(infoJson!), { windowsHide: true, env: SPAWN_ENV })
      trackYtDlpChild(yt)
      yt.stdout!.on('error', () => {})
      ff.stdin!.on('error', () => {})
      yt.stdout!.pipe(ff.stdin!)
      yt.stderr!.on('data', () => {})
      yt.on('error', () => {})
      yt.on('close', (code) => { ytCode = code })
    }
    const stopFf = guard(ff, signal, DECODE_TIMEOUT_MS)
    const chunks: Buffer[] = []
    let bytes = 0
    let full = false
    const killAll = (): void => {
      ff.kill('SIGKILL')
      yt?.kill('SIGKILL')
    }
    ff.stderr!.on('data', () => {})
    ff.stdout!.on('data', (c: Buffer) => {
      if (full) return
      chunks.push(c)
      bytes += c.length
      if (bytes >= HEAD_BYTES) {
        full = true
        killAll() // the head is read: nothing stays open
      }
    })
    ff.on('error', () => { yt?.kill('SIGKILL'); resolve(null) })
    ff.on('close', (code) => {
      stopFf()
      yt?.kill('SIGKILL')
      if (signal.aborted) return resolve(null)
      if (full) return resolve({ pcm: Buffer.concat(chunks, HEAD_BYTES), complete: false })
      // The decode ended before HEAD_SEC: the track is short, or the fetch failed. Only a clean end of both counts as short.
      const clean = code === 0 && (yt === null || ytCode === 0 || ytCode === null)
      if (!clean || bytes === 0) return resolve(null)
      resolve({ pcm: Buffer.concat(chunks, bytes - (bytes % 4)), complete: true })
    })
  })
}

interface Entry {
  key: string
  song: Song
  head: Head
  at: number
}

interface Job {
  key: string
  abort: AbortController
  /** queued: waits for a free slot. lookup and decode: processes run. */
  phase: 'queued' | 'lookup' | 'decode'
  /** The saved lookup, once it is on disk. */
  info: string | null
  /** Callbacks for `ready`: called when the lookup is saved and when the job ends. */
  waiters: Set<() => void>
}

/**
 * How long Play waits for a job that is running (ms). A cold start does the same lookup again, and it
 * starts later than the job, so waiting is never slower than a cold start unless the lookup is stuck.
 * Measured in the app: the lookup saves 2.8 to 3.2 s after the job starts (1.5 s in a quiet shell), and
 * the stream from it gives its first byte 0.5 s later. 5 s is 1.6 times the longest lookup measured.
 */
export const READY_WAIT_MS = 5000

/**
 * The start of the current track and of the next Up Next items, decoded to PCM and kept in
 * memory, plus the saved yt-dlp lookup for each link. `take` is a plain lookup and starts no
 * process, so Play mixes the head at once. Jobs run in the background, two at a time, and every
 * process they start ends when the head is read. A queue change calls `setOrder`: it keeps the
 * first MAX_HEADS items, drops the rest and starts jobs for the new ones. A lookup older than
 * `maxAgeMs`, or one that failed, is made again with its head. Only a link or a file in the media
 * folder is accepted.
 */
export class HeadCache {
  private readonly entries = new Map<string, Entry>()
  private readonly jobs = new Map<string, Job>()
  private readonly failedAt = new Map<string, number>()
  private readonly queue: Array<() => void> = []
  private order: Array<{ song: Song; key: string }> = []
  private running = 0
  private total = 0
  private dirMade = false
  private readonly dir: string
  private readonly maxHeads: number
  private readonly maxBytes: number
  private readonly concurrency: number
  private readonly maxAgeMs: number
  private readonly retryAfterMs: number
  private readonly now: () => number
  private readonly gate: (fn: () => void) => void
  private readonly lookup: NonNullable<HeadCacheOpts['lookup']>
  private readonly decode: NonNullable<HeadCacheOpts['decode']>
  private readonly stat: NonNullable<HeadCacheOpts['stat']>
  private readonly mediaDir: string
  /** When false, nothing is stored and every lookup misses. */
  enabled = true

  constructor(opts: HeadCacheOpts) {
    this.mediaDir = opts.mediaDir
    this.dir = opts.dir ?? join(tmpdir(), `queststream-heads-${process.pid}`)
    this.maxHeads = opts.maxHeads ?? MAX_HEADS
    this.maxBytes = opts.maxBytes ?? MAX_HEAD_BYTES
    this.concurrency = opts.concurrency ?? HEAD_CONCURRENCY
    this.maxAgeMs = opts.maxAgeMs ?? LOOKUP_MAX_AGE_MS
    this.retryAfterMs = opts.retryAfterMs ?? RETRY_AFTER_MS
    this.now = opts.now ?? Date.now
    this.gate = opts.gate ?? ((fn) => fn())
    this.lookup = opts.lookup ?? ytdlpLookup
    this.decode = opts.decode ?? ffmpegHead
    this.stat = opts.stat ?? ((p) => {
      try {
        const s = statSync(p)
        return { mtimeMs: s.mtimeMs, size: s.size }
      } catch {
        return null
      }
    })
  }

  /** The cache key of a song, or null when it cannot have a head. */
  keyOf(song: Song): string | null {
    if (!song?.url) return null
    if (song.sourceType === 'local') {
      if (!isInMediaDir(this.mediaDir, song.url)) return null
      const st = this.stat(song.url)
      if (!st) return null
      return [song.id, song.effect ?? '', song.url, st.mtimeMs, st.size].join('|')
    }
    if (!/^https?:\/\//i.test(song.url)) return null
    return [song.id, song.effect ?? '', song.url].join('|')
  }

  /** The head of this song, or undefined. Starts no process. A head with an old lookup is a miss. */
  take(song: Song): Head | undefined {
    if (!this.enabled) return undefined
    const key = this.keyOf(song)
    const e = key ? this.entries.get(key) : undefined
    if (!e || this.now() - e.at > this.maxAgeMs) return undefined
    return e.head
  }

  /**
   * For Play: the head if it is ready. Else, when a job for this song is running, wait up to `maxMs`
   * for its saved lookup or its head, whichever comes first. A saved lookup lets the stream start at
   * once (about 0.8 s to the first byte) without a new lookup. Returns undefined when there is no
   * job, the job waits for a slot, the job fails or the wait ends: the caller starts a cold stream.
   */
  async ready(song: Song, maxMs: number = READY_WAIT_MS): Promise<{ head?: Head; infoJson?: string } | undefined> {
    if (!this.enabled) return undefined
    const key = this.keyOf(song)
    if (!key) return undefined
    const now = (): { head?: Head; infoJson?: string } | undefined => {
      const head = this.take(song)
      if (head) return { head }
      const info = this.jobs.get(key)?.info
      return info ? { infoJson: info } : undefined
    }
    const got = now()
    if (got) return got
    const job = this.jobs.get(key)
    if (!job || job.phase === 'queued') return undefined
    await new Promise<void>((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        job.waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, maxMs)
      job.waiters.add(done)
    })
    return now()
  }

  /** Set the Up Next order: current track first, then the next items. Starts jobs for the new ones. */
  setOrder(songs: readonly Song[]): void {
    if (!this.enabled) return
    const seen = new Set<string>()
    const order: Array<{ song: Song; key: string }> = []
    for (const song of songs) {
      const key = this.keyOf(song)
      if (!key || seen.has(key)) continue
      seen.add(key)
      order.push({ song, key })
      if (order.length >= this.maxHeads) break
    }
    this.order = order
    for (const key of [...this.entries.keys()]) if (!seen.has(key)) this.drop(key)
    for (const [key, job] of this.jobs) if (!seen.has(key)) job.abort.abort()
    for (const { song, key } of order) {
      const e = this.entries.get(key)
      if (e && this.now() - e.at <= this.maxAgeMs) continue
      if (this.jobs.has(key)) continue
      const failed = this.failedAt.get(key)
      if (failed !== undefined && this.now() - failed < this.retryAfterMs) continue
      this.start(song, key)
    }
  }

  /** The stream from this song's saved lookup failed: the lookup is old or bad. Make it and the head again. */
  lookupFailed(song: Song): void {
    const key = this.keyOf(song)
    if (!key) return
    this.drop(key)
    this.failedAt.delete(key)
    const item = this.order.find((o) => o.key === key)
    if (item && !this.jobs.has(key)) this.start(item.song, key)
  }

  /** Test and diagnostics: heads held, bytes, running and queued jobs. */
  get stats(): { heads: number; bytes: number; jobs: number } {
    return { heads: this.entries.size, bytes: this.total, jobs: this.jobs.size }
  }

  /** Resolves when no job is queued or running. */
  async idle(): Promise<void> {
    while (this.jobs.size > 0) await new Promise((r) => setTimeout(r, 5))
  }

  /** Stop every job and remove the saved lookups. */
  dispose(): void {
    this.enabled = false
    for (const job of this.jobs.values()) job.abort.abort()
    this.queue.length = 0
    this.entries.clear()
    this.total = 0
    this.order = []
    if (this.dirMade) rmSync(this.dir, { recursive: true, force: true })
    this.dirMade = false
  }

  /** A new file name for a lookup. Never reused, so an old lookup that a stream still reads is never overwritten. */
  private lookupFile(key: string): string {
    return join(this.dir, `${createHash('sha1').update(key).digest('hex').slice(0, 16)}-${++this.seq}.json`)
  }
  private seq = 0

  private drop(key: string): void {
    const e = this.entries.get(key)
    if (!e) return
    this.total -= e.head.pcm.length
    this.entries.delete(key)
    if (e.head.infoJson) rmSync(e.head.infoJson, { force: true })
  }

  private start(song: Song, key: string): void {
    const job: Job = { key, abort: new AbortController(), phase: 'queued', info: null, waiters: new Set() }
    this.jobs.set(key, job)
    this.queue.push(() => void this.run(song, job))
    this.pump()
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length > 0) {
      this.running++
      this.queue.shift()!()
    }
  }

  private notify(job: Job): void {
    for (const w of [...job.waiters]) w()
  }

  private wait(job: Job): Promise<boolean> {
    return new Promise((resolve) => this.gate(() => resolve(!job.abort.signal.aborted)))
  }

  private async run(song: Song, job: Job): Promise<void> {
    const { signal } = job.abort
    let result: { pcm: Buffer; complete: boolean } | null = null
    let info: string | null = null
    const t0 = Date.now()
    const lap = (what: string): void => { if (probeOn()) console.log(`[heads] ${song.id} ${what} at ${Date.now() - t0} ms`) }
    try {
      if (await this.wait(job)) {
        lap('start')
        job.phase = 'lookup'
        if (song.sourceType !== 'local') {
          if (!this.dirMade) {
            mkdirSync(this.dir, { recursive: true, mode: 0o700 })
            this.dirMade = true
          }
          info = this.lookupFile(job.key)
          const ok = await this.lookup(song, info, signal)
          lap(`lookup ${ok ? 'saved' : 'failed'}`)
          if (!ok) info = null
          else {
            job.info = info // Play can stream from it now
            this.notify(job)
            if (!(await this.wait(job))) {
              rmSync(info, { force: true })
              info = null
              job.info = null
            }
          }
        }
        job.phase = 'decode'
        if ((song.sourceType === 'local' || info) && !signal.aborted) result = await this.decode(song, info, signal)
      }
    } catch {
      result = null
    }
    lap(result ? 'head ready' : 'no head')
    this.running--
    // The job ran for a key that left the order meanwhile: drop the result.
    const wanted = !signal.aborted && this.order.some((o) => o.key === job.key) && this.enabled
    this.jobs.delete(job.key)
    if (wanted && result) this.store(job.key, song, result, info)
    else if (wanted) this.failedAt.set(job.key, this.now())
    if (!(wanted && result) && info) rmSync(info, { force: true })
    job.info = null
    this.notify(job) // after the store, so a waiter finds the head
    this.pump()
  }

  private store(key: string, song: Song, r: { pcm: Buffer; complete: boolean }, info: string | null): void {
    if (r.pcm.length > this.maxBytes) {
      this.failedAt.set(key, this.now())
      return
    }
    this.drop(key)
    // Over the byte cap: the item last in the order goes first, and never the new one.
    while (this.total + r.pcm.length > this.maxBytes) {
      const victim = [...this.entries.keys()].sort((a, b) => this.rank(b) - this.rank(a))[0]
      if (victim === undefined || victim === key) break
      this.drop(victim)
    }
    this.entries.set(key, { key, song, head: { pcm: r.pcm, complete: r.complete, infoJson: info }, at: this.now() })
    this.total += r.pcm.length
  }

  private rank(key: string): number {
    const i = this.order.findIndex((o) => o.key === key)
    return i < 0 ? Infinity : i
  }
}
