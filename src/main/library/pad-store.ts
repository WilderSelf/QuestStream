import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join, extname } from 'node:path'
import { ytDlp, cookieArgs, YT_CLIENT_ARGS, SPAWN_ENV } from '../bot/binaries'
import { trackYtDlpChild } from '../bot/updater'
import { AUDIO_EXTS, isInMediaDir, removeMedia } from './media'
import type { Song } from '../../shared/types'

/** A link longer than this is not stored. It streams. (A pad over 30 s is not decoded either.) */
export const MAX_STORE_SEC = 60
/** yt-dlp skips a download over this size. With the length cap, 50 pads stay under 500 MB at worst. */
export const MAX_STORE_BYTES = 8 * 1024 * 1024
/** An ambience item of the scene on air: longer and larger than a pad, still capped (unit M4). */
export const MAX_AMBIENCE_SEC = 15 * 60
export const MAX_AMBIENCE_BYTES = 60 * 1024 * 1024
/** Downloads running at once. */
export const STORE_CONCURRENCY = 2
const DOWNLOAD_TIMEOUT_MS = 120_000
const STORE_EXTS = [...AUDIO_EXTS, 'webm', 'mka']

/** True when the song is a link that should have a stored copy and has none yet. */
export function wantsStoredCopy(song: Song, maxSec = MAX_STORE_SEC): boolean {
  if (song.sourceType === 'local' || song.localCopy) return false
  if (!/^https?:\/\//i.test(song.url ?? '')) return false
  return !(song.duration > maxSec)
}

/** The size and length caps of one stored item. A pad uses the defaults. */
export interface StoreLimits {
  maxSec: number
  maxBytes: number
}
export const AMBIENCE_LIMITS: StoreLimits = { maxSec: MAX_AMBIENCE_SEC, maxBytes: MAX_AMBIENCE_BYTES }

/** The song ids of a scene's ambience layers: each layer's song, and the pool of a random layer. */
export function sceneAmbienceIds(scene: { ambience?: Array<{ songId: string; pool?: string[] }> }): string[] {
  const ids = new Set<string>()
  for (const a of scene.ambience ?? []) {
    ids.add(a.songId)
    for (const id of a.pool ?? []) ids.add(id)
  }
  return [...ids]
}

/**
 * The song to play or decode. A song with a stored copy in the media folder plays from that
 * file, as a local song. Otherwise the song is returned as it is, and it streams from its link.
 * The library item itself is never changed.
 */
export function playableSong(mediaDir: string, song: Song): Song {
  const copy = song.localCopy
  if (!copy || song.sourceType === 'local' || !isInMediaDir(mediaDir, copy) || !existsSync(copy)) return song
  return { ...song, sourceType: 'local', url: copy }
}

export function padDownloadArgs(url: string, template: string, maxBytes = MAX_STORE_BYTES): string[] {
  return [
    '-f', 'bestaudio/best', // the stream as it is: no re-encode. ffmpeg reads it at decode time.
    '--no-playlist', '--no-warnings', '--no-progress',
    '--max-filesize', String(maxBytes),
    ...cookieArgs(), ...YT_CLIENT_ARGS,
    '-o', template,
    '--', // a URL can never be read as a flag
    url
  ]
}

/**
 * Download the audio of a link into the media folder with the app's own yt-dlp. The file name is
 * the sha1 of its bytes, as in `copyIntoMedia`. Returns the stored path. Throws on any failure.
 */
export async function downloadPad(mediaDir: string, url: string, maxBytes = MAX_STORE_BYTES): Promise<string> {
  mkdirSync(mediaDir, { recursive: true })
  const prefix = `.import-${randomUUID()}`
  const mine = (): string[] => readdirSync(mediaDir).filter((n) => n.startsWith(`${prefix}.`))
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ytDlp(), padDownloadArgs(url, join(mediaDir, `${prefix}.%(ext)s`), maxBytes), { windowsHide: true, env: SPAWN_ENV })
      trackYtDlpChild(child)
      let err = ''
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        reject(new Error('yt-dlp timed out'))
      }, DOWNLOAD_TIMEOUT_MS)
      child.stdout.on('data', () => {})
      child.stderr.on('data', (d) => (err += d.toString()))
      child.on('error', (e) => { clearTimeout(timer); reject(e) })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve()
        else reject(new Error(err.trim().split('\n').pop() || `yt-dlp exited with code ${code}`))
      })
    })
    const file = mine().find((n) => !n.endsWith('.part') && !n.endsWith('.ytdl'))
    if (!file) throw new Error('yt-dlp wrote no file (over the size cap?)')
    const tmp = join(mediaDir, file)
    const hash = createHash('sha1')
    for await (const chunk of createReadStream(tmp)) hash.update(chunk as Buffer)
    const ext = extname(file).replace(/^\./, '').toLowerCase()
    const stored = join(mediaDir, `${hash.digest('hex')}${STORE_EXTS.includes(ext) ? `.${ext}` : '.audio'}`)
    if (existsSync(stored)) rmSync(tmp, { force: true })
    else renameSync(tmp, stored)
    return stored
  } finally {
    for (const n of mine()) rmSync(join(mediaDir, n), { force: true })
  }
}

/** Request stored copies for the ambience of one scene. Call it for the scene on air only. */
export function requestSceneAmbience(
  store: Pick<PadStore, 'request'>,
  scene: { ambience?: Array<{ songId: string; pool?: string[] }> },
  getSong: (id: string) => Song | undefined
): void {
  for (const id of sceneAmbienceIds(scene)) {
    const song = getSong(id)
    if (song) store.request(song, AMBIENCE_LIMITS)
  }
}

export interface PadStoreOpts {
  mediaDir: string
  /** The live song, or undefined when it was deleted. */
  getSong: (id: string) => Song | undefined
  /** Record (or clear, with undefined) the stored copy of a song and save the library. */
  setCopy: (id: string, path: string | undefined) => void
  /** Called once per session, on the first failure. */
  onFail: (song: Song, reason: string) => void
  /** Called after a copy is stored and recorded. */
  onStored: (song: Song) => void
  download?: (mediaDir: string, url: string, maxBytes: number) => Promise<string>
  concurrency?: number
}

/**
 * Stores soundboard link pads, and the ambience of the scene on air, on disk, in the background. `request` never blocks and never throws.
 * A failed song is not tried again in this session and keeps streaming from its link.
 */
export class PadStore {
  private readonly queue: Array<{ song: Song; limits: StoreLimits }> = []
  private readonly queued = new Set<string>()
  private readonly failed = new Set<string>()
  private running = 0
  private noticed = false
  private readonly download: (mediaDir: string, url: string, maxBytes: number) => Promise<string>
  private readonly concurrency: number

  constructor(private readonly o: PadStoreOpts) {
    this.download = o.download ?? downloadPad
    this.concurrency = o.concurrency ?? STORE_CONCURRENCY
  }

  /** Store a song. The limits default to a pad's. An ambience item of the scene on air passes AMBIENCE_LIMITS. */
  request(song: Song, limits: StoreLimits = { maxSec: MAX_STORE_SEC, maxBytes: MAX_STORE_BYTES }): void {
    // A recorded copy that vanished from disk is stored again.
    const hasCopy = !!song.localCopy && playableSong(this.o.mediaDir, song) !== song
    if (hasCopy || !wantsStoredCopy({ ...song, localCopy: undefined }, limits.maxSec)) return
    if (this.queued.has(song.id) || this.failed.has(song.id)) return
    this.queued.add(song.id)
    this.queue.push({ song, limits })
    this.pump()
  }

  /** Delete the stored copy of a song, unless another song uses the same file. */
  remove(song: Song, isShared: (path: string) => boolean): void {
    if (song.localCopy && !isShared(song.localCopy)) removeMedia(this.o.mediaDir, song.localCopy)
  }

  /** Resolves when nothing is queued or running. */
  async idle(): Promise<void> {
    while (this.running > 0 || this.queue.length > 0) await new Promise((r) => setTimeout(r, 5))
  }

  private pump(): void {
    while (this.running < this.concurrency && this.queue.length > 0) {
      this.running++
      const job = this.queue.shift()!
      void this.run(job.song, job.limits)
    }
  }

  private async run(song: Song, limits: StoreLimits): Promise<void> {
    try {
      const path = await this.download(this.o.mediaDir, song.url, limits.maxBytes)
      const live = this.o.getSong(song.id)
      if (!live) {
        removeMedia(this.o.mediaDir, path) // the song was deleted while it downloaded
      } else {
        this.o.setCopy(song.id, path)
        this.o.onStored(live)
      }
    } catch (err) {
      this.failed.add(song.id)
      if (!this.noticed) {
        this.noticed = true
        this.o.onFail(song, (err as Error).message)
      }
    } finally {
      this.queued.delete(song.id)
      this.running--
      this.pump()
    }
  }
}
