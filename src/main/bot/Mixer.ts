import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { performance } from 'node:perf_hooks'
import { ytDlp, cookieArgs, FFMPEG, YT_CLIENT_ARGS, SPAWN_ENV } from './binaries'
import { trackYtDlpChild } from './updater'
import { buildAfChain } from './effects'
import { clamp01 } from '../../shared/num'
import { probeMark, probeOn } from '../../shared/latency'
import type { Song } from '../../shared/types'

// Re-export so existing importers (DiscordBot) keep `import { clamp01 } from './Mixer'`.
export { clamp01 }

// Discord voice PCM format: 48kHz, 16-bit, stereo, 20ms frames.
export const SAMPLE_RATE = 48000
export const CHANNELS = 2
const FRAME_MS = 20
const SAMPLES_PER_FRAME = (SAMPLE_RATE * FRAME_MS) / 1000 // 960 per channel
const INT16_PER_FRAME = SAMPLES_PER_FRAME * CHANNELS // 1920
export const FRAME_BYTES = INT16_PER_FRAME * 2 // 3840
export const BYTES_PER_SEC = SAMPLE_RATE * CHANNELS * 2 // 192000

// Bound buffered PCM to a few seconds — ffmpeg decodes faster than realtime, so
// without backpressure a long track would buffer entirely into RAM.
const HIGH_WATER = BYTES_PER_SEC * 6
const LOW_WATER = BYTES_PER_SEC * 2

// If a freshly-spawned input produces no PCM within this window, treat it as a dead
// stream (network hang, removed/blocked video) and fail it instead of buffering forever.
const FIRST_BYTE_TIMEOUT_MS = 25_000

// Fallback attempts of the initial resolve get a shorter first-byte budget than the first
// attempt — the URL has already shown it resolves, so a silent hang shouldn't burn another
// full 25s. Bounds the all-hang worst case to 25 + 12 + 12s instead of 3×25s.
const FALLBACK_FIRST_BYTE_TIMEOUT_MS = 12_000

// If a looping input respawns this many times in a row producing zero PCM, its source
// has died mid-session — stop instead of churning yt-dlp/ffmpeg forever.
const MAX_EMPTY_LOOPS = 2

const GENERIC_NO_AUDIO = 'no audio produced — the video may be unavailable, private, or region-blocked'

/**
 * Turn yt-dlp's captured stderr into a concise, actionable failure reason. yt-dlp prints
 * the true cause (bad/locked cookies, a bot-wall, a removed video) to stderr even under
 * `--quiet`; without this the renderer only ever sees the generic GENERIC_NO_AUDIO message.
 */
export function ytdlpFailReason(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean)
  const errLine = [...lines].reverse().find((l) => /^ERROR:/i.test(l)) ?? lines[lines.length - 1] ?? ''
  const msg = errLine.replace(/^ERROR:\s*/i, '').trim()
  if (!msg) return GENERIC_NO_AUDIO
  const brief = msg.length > 180 ? msg.slice(0, 177) + '…' : msg
  if (/cookies? database|could not find .*cookies|could not copy.*cookie|cookies? file/i.test(msg))
    return `couldn't read your YouTube cookies — check Settings → YouTube Cookies (${brief})`
  if (/sign in to confirm|confirm you.?re not a bot|consent/i.test(msg))
    return `YouTube is gating this with a bot check — set up YouTube cookies in Settings (${brief})`
  // A 403 on the media download (not extraction) is YouTube blocking the unauthenticated
  // fetch from this IP/session — cookies are by far the most reliable fix.
  if (/\b403\b|forbidden/i.test(msg))
    return `YouTube blocked the download (HTTP 403) — set up YouTube cookies in Settings to play from an authenticated session (${brief})`
  return `yt-dlp couldn't fetch audio: ${brief}`
}

/**
 * The ordered list of yt-dlp fetch configs to try for a source. Non-YouTube sources get a
 * single attempt (cookies as configured). YouTube gets fallbacks: drop cookies (a video may
 * only offer DRM/restricted formats to an authenticated session), then switch to the
 * android_vr player client (beats a PO-token 403 on the default client).
 */
export function buildResolveAttempts(
  sourceType: Song['sourceType'],
  hasCookies: boolean
): ResolveAttempt[] {
  if (sourceType !== 'youtube') return [{ cookies: hasCookies, client: null }]
  const list: ResolveAttempt[] = [{ cookies: hasCookies, client: null }]
  if (hasCookies) list.push({ cookies: false, client: null })
  list.push({ cookies: false, client: 'android_vr' })
  return list
}

/** yt-dlp args that stream the audio of a saved lookup to stdout. The head decode and the stream use the same ones. */
export function streamFromLookupArgs(infoJson: string): string[] {
  return ['--load-info-json', infoJson, '-f', 'bestaudio/best', '-o', '-', '--quiet', '--no-warnings', '--no-playlist']
}

interface InputOpts {
  gain?: number
  fadeInMs?: number
  loop?: boolean
  seekSec?: number
  onEnd?: () => void
  onError?: (reason: string) => void
  /** The first seconds of the track as decoded PCM (unit M3). It plays at once. The stream joins at its end. */
  head?: { pcm: Buffer; complete: boolean }
  /** A saved yt-dlp lookup. The stream starts from it first, with the default fetch as the fallback. */
  infoJson?: string
  /** With a head, start the stream through this, so the spawn runs between two mixed frames. */
  spawnAfter?: (fn: () => void) => void
  /** The stream from `infoJson` failed before any sound, so the lookup is old or bad. */
  onLookupFailed?: () => void
  /** A looping layer asks at each respawn for its song again. A link that got a stored copy meanwhile comes back as a local song (unit M4). */
  refreshSong?: () => Song | undefined
}

/**
 * One yt-dlp fetch configuration. On a YouTube initial-resolve failure we fall through a
 * short list of these before giving up: cookies can make a video expose only DRM/restricted
 * formats (so we retry without them), and the default player client can 403 for want of a PO
 * token (so we retry with android_vr, which serves a plain downloadable stream).
 */
interface ResolveAttempt {
  cookies: boolean
  client: string | null
  /** Saved lookup: yt-dlp reads it with `--load-info-json` and does not look the video up again. */
  info?: string
}

const PROBE = probeOn() // read once: the per-frame check must cost nothing when the probe is off

/** Latency probe: ids whose first pad frame was mixed. DiscordBot drains it when it sends the frame. */
export const probeMixedIds: string[] = []

/** Latency probe: ms between two `produceFrame` calls. The probe driver reads it from the main process. */
export const probePullGaps: number[] = []
if (PROBE) (globalThis as { __QS_PULL_GAPS?: number[] }).__QS_PULL_GAPS = probePullGaps

/** A gain that moves toward a target by a fixed step per 20 ms frame (click-free fades). */
class GainRamp {
  private gain: number
  private target: number
  private step = 1

  constructor(initial: number) {
    this.gain = clamp01(initial)
    this.target = this.gain
  }

  set(target: number, rampMs: number): void {
    this.target = clamp01(target)
    if (rampMs <= 0) {
      this.gain = this.target
      this.step = 1
    } else {
      const frames = Math.max(1, rampMs / FRAME_MS)
      this.step = Math.abs(this.target - this.gain) / frames
    }
  }

  /** Move one frame and return the gain to use for it. */
  advance(): number {
    if (this.gain < this.target) this.gain = Math.min(this.target, this.gain + this.step)
    else if (this.gain > this.target) this.gain = Math.max(this.target, this.gain - this.step)
    return this.gain
  }

  get silent(): boolean {
    return this.gain === 0 && this.target === 0
  }
}

/** What the mixer needs from an input. MixerInput streams from ffmpeg. PcmInput plays a cached buffer. */
export interface MixSource {
  readonly id: string
  paused: boolean
  removeWhenSilent: boolean
  readonly done: boolean
  readFrame(out: Int32Array): void
  setGain(target: number, rampMs: number): void
  kill(): void
}

/** Sum one 20 ms frame of 16-bit PCM into `out`, scaled by `gain`. */
function sumFrame(out: Int32Array, data: Buffer, gain: number): void {
  const samples = data.length >> 1
  for (let i = 0; i < samples; i++) out[i] += data.readInt16LE(i * 2) * gain
}

/**
 * One mixer input: yt-dlp downloads the audio, ffmpeg loudness-normalizes it to
 * raw PCM (real-time `loudnorm`, no perceptible delay), and we buffer the PCM so
 * the mixer can pull fixed 20ms frames on demand. Gain is interpolated per frame
 * for click-free fades/crossfades.
 */
export class MixerInput implements MixSource {
  private chunks: Buffer[] = []
  private queued = 0
  private closed = false
  private ended = false
  private readonly ramp: GainRamp
  private ytdlp: ChildProcessWithoutNullStreams | null = null
  private ffmpeg: ChildProcessWithoutNullStreams | null = null
  private realBytes = 0
  private flowPaused = false
  private gotData = false
  private watchdog: NodeJS.Timeout | null = null
  private cycleBytes = 0 // PCM produced by the current (re)spawn; resets each spawn
  private emptyLoops = 0 // consecutive loop respawns that produced nothing
  private gen = 0 // increments each (re)spawn; stale child handlers bail on mismatch
  private head: Buffer | null = null // PCM that plays before the stream; the stream's first head.length bytes are dropped
  private headLen = 0
  private headPos = 0
  private loopSec = 0 // length of one in-process loop, read from ffmpeg's own input report (0 = unknown)
  private skip = 0 // stream bytes still to drop at the start of this spawn
  private lastSeek = 0
  private probeMixed = false // latency probe: first mixed frame of this input already marked
  private probeByte = false
  private attempts: ResolveAttempt[] = [] // YouTube fetch fallbacks, tried in order
  private attemptIdx = 0
  removeWhenSilent = false
  paused = false
  onEnd?: () => void // reassignable so a prefetched input can be adopted as the current track
  onError?: (reason: string) => void // reassignable for the same reason

  constructor(
    readonly id: string,
    public song: Song, // only a looping layer changes it, from a link to its stored copy
    private readonly opts: InputOpts = {}
  ) {
    this.ramp = new GainRamp(opts.gain ?? 1)
    this.onEnd = opts.onEnd
    this.onError = opts.onError
    this.attempts = buildResolveAttempts(song.sourceType, cookieArgs().length > 0)
    if (opts.infoJson && song.sourceType !== 'local') this.attempts.unshift({ cookies: false, client: null, info: opts.infoJson })
    if (opts.head && !opts.seekSec && !opts.loop) {
      this.head = opts.head.pcm
      this.headLen = opts.head.pcm.length
    }
    if (opts.head?.complete && this.head) this.closed = true // the head is the whole track: no stream
    else if (this.head && opts.spawnAfter) {
      // The head plays first. The spawn waits for the next mixed frame, so it cannot delay that frame.
      this.closed = false
      opts.spawnAfter(() => { if (!this.ended) this.spawn(0) })
    } else this.spawn(opts.seekSec ?? 0)
    if (opts.fadeInMs && opts.fadeInMs > 0) this.setGain(opts.gain ?? 1, opts.fadeInMs)
  }

  private spawn(seekSec: number): void {
    this.closed = false
    this.flowPaused = false
    this.cycleBytes = 0
    this.realBytes = 0 // reset so a looping input's positionSec restarts each loop (no unbounded growth)
    this.lastSeek = seekSec
    this.skip = this.headLen // the stream starts again at 0: its first headLen bytes are the head
    // Stale child processes (killed when we fall through to the next attempt) still emit
    // close/end; their handlers compare this captured gen and bail if we've moved on.
    const gen = ++this.gen
    const attempt = this.attempts[this.attemptIdx] ?? { cookies: cookieArgs().length > 0, client: null }

    // Local files: ffmpeg reads the path directly (no yt-dlp, no network). This is
    // safe — the static-ffmpeg HTTPS-segfault (HANDOFF §5.1) only affects network
    // input; a local pipe/file is fine. YouTube/url sources still go yt-dlp → pipe.
    //
    // SECURITY INVARIANT: handing the path straight to `-i` is only safe because every
    // caller routes through DiscordBot.playable() → isInMediaDir(), so for a local song
    // `url` is always an absolute, normalized path inside the media dir — it can never be
    // `-`-leading (mistaken for an ffmpeg option) or a `proto:`/`http:` input. The assert
    // below is defense-in-depth in case a future caller forgets that precondition.
    const isLocal = this.song.sourceType === 'local'
    if (isLocal && !isAbsolute(this.song.url)) {
      this.fail('refusing to play a non-absolute local path')
      return
    }
    let ytdlp: ChildProcessWithoutNullStreams | null = null
    if (!isLocal) {
      const clientArgs = attempt.client
        ? ['--extractor-args', `youtube:player_client=${attempt.client}`]
        : YT_CLIENT_ARGS
      ytdlp = spawn(
        ytDlp(),
        attempt.info
          ? streamFromLookupArgs(attempt.info)
          : [
          '-f', 'bestaudio/best',
          '-o', '-',
          '--quiet', '--no-warnings', '--no-playlist',
          ...(attempt.cookies ? cookieArgs() : []),
          ...clientArgs,
          '--', // stop option parsing: a URL can never be misread as a yt-dlp flag (e.g. --exec)
          this.song.url
        ],
        { windowsHide: true, env: SPAWN_ENV }
      )
    }
    if (ytdlp) trackYtDlpChild(ytdlp)
    // A looping local file loops inside this one ffmpeg (unit M4): no respawn, so no gap at the loop point.
    // The filter chain runs on across the loop point, so loudnorm does not restart.
    const loopInProc = isLocal && !!this.opts.loop && seekSec === 0
    const ffArgs = [
      ...(loopInProc ? ['-stream_loop', '-1'] : []),
      '-i', isLocal ? this.song.url : 'pipe:0',
      ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
      '-af', buildAfChain(this.song.effect),
      '-ar', String(SAMPLE_RATE),
      '-ac', String(CHANNELS),
      '-f', 's16le',
      // The info level prints the input length. The level prefix lets the log below keep only real problems.
      ...(loopInProc ? ['-hide_banner', '-loglevel', 'level+info'] : ['-loglevel', 'error']),
      'pipe:1'
    ]
    this.loopSec = 0
    const ffmpeg = spawn(FFMPEG, ffArgs, { windowsHide: true, env: SPAWN_ENV })
    this.ytdlp = ytdlp
    this.ffmpeg = ffmpeg
    if (gen === 1) probeMark('spawn', this.id)

    // Capture yt-dlp's stderr so a fetch failure (bad/locked cookies, bot-wall, removed
    // video) surfaces its real cause instead of the generic "no audio produced" message.
    let ytStderr = ''
    if (ytdlp) {
      ytdlp.stdout.on('error', () => {})
      ffmpeg.stdin.on('error', () => {})
      ytdlp.stdout.pipe(ffmpeg.stdin)
      ytdlp.stderr.on('data', (d: Buffer) => {
        // Keep the TAIL: yt-dlp prints its decisive ERROR line last (after any traceback),
        // so capping the front would drop the very line ytdlpFailReason needs.
        ytStderr = (ytStderr + d.toString()).slice(-4096)
      })
      ytdlp.on('error', (e) => console.error('[mixer:yt-dlp]', e.message))
      // A non-zero exit before any PCM means the fetch failed outright. (A clean exit, or
      // a SIGTERM/SIGKILL from our own kill(), has code 0/null — don't treat those as errors.)
      ytdlp.on('close', (code) => {
        if (gen !== this.gen) return // a newer attempt is running; ignore this stale child
        if (code && !this.gotData) this.onResolveFailure(ytdlpFailReason(ytStderr))
      })
    }
    ffmpeg.on('error', (e) => console.error('[mixer:ffmpeg]', e.message))
    ffmpeg.stderr.on('data', (d) => {
      const text = d.toString()
      if (loopInProc) {
        const dur = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text)
        if (dur && gen === this.gen) this.loopSec = Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])
        for (const line of text.split('\n')) if (/^\[(warning|error|fatal|panic)\]/.test(line.trim())) console.error('[mixer:ffmpeg]', line.trim())
        return
      }
      const m = text.trim()
      if (m) console.error('[mixer:ffmpeg]', m)
    })

    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      if (gen !== this.gen) return // a newer attempt is running; ignore this stale child
      if (this.cycleBytes === 0) this.clearWatchdog() // first byte of this (re)spawn → it's alive
      if (!this.probeByte) {
        this.probeByte = true
        probeMark('byte', this.id)
      }
      this.gotData = true
      this.cycleBytes += chunk.length
      // The first headLen bytes of the stream are the head, which already plays from memory: drop them.
      if (this.skip > 0) {
        if (chunk.length <= this.skip) {
          this.skip -= chunk.length
          return
        }
        chunk = chunk.subarray(this.skip)
        this.skip = 0
      }
      this.chunks.push(chunk)
      this.queued += chunk.length
      if (!this.flowPaused && this.queued >= HIGH_WATER) {
        this.flowPaused = true
        ffmpeg.stdout.pause() // backpressure → ffmpeg blocks → yt-dlp throttles download
      }
    })
    ffmpeg.stdout.on('end', () => {
      if (gen !== this.gen) return // a newer attempt is running; ignore this stale child
      this.closed = true
      // Ended having produced nothing → the stream was dead from the start. ytdlpFailReason
      // surfaces yt-dlp's own error, falling back to GENERIC_NO_AUDIO when stderr is empty.
      if (!this.gotData) this.onResolveFailure(ytdlpFailReason(ytStderr))
    })

    // One-shot watchdog: the first byte of THIS (re)spawn must arrive within the budget. This
    // is NOT a mixer clock (gotcha #5 is about driving frame production) — it just bounds how
    // long we wait for byte 0. Armed on every spawn so a looping respawn that hangs open
    // (never closes, never produces audio) fails instead of stalling silently forever.
    this.clearWatchdog()
    const timeoutMs =
      !this.gotData && this.attemptIdx > 0 ? FALLBACK_FIRST_BYTE_TIMEOUT_MS : FIRST_BYTE_TIMEOUT_MS
    this.watchdog = setTimeout(() => {
      if (gen === this.gen) this.onSpawnTimeout(timeoutMs)
    }, timeoutMs)
  }

  /**
   * An initial resolve produced no audio. For YouTube we fall through to the next fetch
   * config (no cookies, then android_vr) before surfacing the error — this is what lets a
   * cookie-poisoned or PO-token-403 video still play. Only reached while !gotData, so it
   * never fires mid-stream or on a looping respawn (those latch gotData=true).
   */
  private onResolveFailure(reason: string): void {
    if (this.ended) return
    if (this.attempts[this.attemptIdx]?.info) this.opts.onLookupFailed?.() // the saved lookup is old or bad
    if (this.attemptIdx < this.attempts.length - 1) {
      this.attemptIdx++
      const next = this.attempts[this.attemptIdx]
      console.error(
        `[mixer:${this.id}] resolve failed (${reason}); retrying [cookies=${next.cookies}, client=${next.client ?? 'default'}]`
      )
      this.killProcs()
      this.spawn(this.lastSeek)
      return
    }
    this.fail(reason)
  }

  /**
   * The first-byte watchdog expired for the current (re)spawn. A looping respawn that
   * connected but produced nothing is counted as an empty cycle (same MAX_EMPTY_LOOPS
   * accounting as a cleanly-closing loop) so a mid-session source death stops the layer
   * instead of hanging silently forever. An initial resolve falls through to the next
   * fetch config (or fails) via onResolveFailure.
   */
  private onSpawnTimeout(timeoutMs: number): void {
    if (this.ended) return
    const secs = Math.round(timeoutMs / 1000)
    if (this.opts.loop && this.gotData) {
      this.emptyLoops++
      if (this.emptyLoops >= MAX_EMPTY_LOOPS) {
        this.fail('looping source stopped producing audio')
        return
      }
      this.killProcs()
      this.spawn(0)
      return
    }
    this.onResolveFailure(`timed out resolving audio (no data after ${secs}s)`)
  }

  private clearWatchdog(): void {
    if (this.watchdog) {
      clearTimeout(this.watchdog)
      this.watchdog = null
    }
  }

  /** Abort this input after an unrecoverable error; the mixer drops it next frame. */
  private fail(reason: string): void {
    if (this.ended) return
    console.error(`[mixer:${this.id}] ${reason}`)
    this.kill() // stops processes + marks ended
    this.onError?.(reason)
  }

  /** Set a new target gain reached over `rampMs` (0 = immediate). */
  setGain(target: number, rampMs: number): void {
    this.ramp.set(target, rampMs)
  }

  private take(n: number): Buffer {
    const headLeft = this.head ? this.head.length - this.headPos : 0
    const len = Math.min(n, headLeft + this.queued)
    if (len === 0) return Buffer.alloc(0)
    const out = Buffer.alloc(len)
    let off = 0
    if (this.head && headLeft > 0) {
      off = Math.min(headLeft, len)
      this.head.copy(out, 0, this.headPos, this.headPos + off)
      this.headPos += off
      if (this.headPos >= this.head.length) this.head = null // the cache keeps its own copy of the reference
    }
    const fromStream = len - off
    let got = 0
    while (got < fromStream && this.chunks.length) {
      const c = this.chunks[0]
      const need = fromStream - got
      if (c.length <= need) {
        c.copy(out, off + got)
        got += c.length
        this.chunks.shift()
      } else {
        c.copy(out, off + got, 0, need)
        this.chunks[0] = c.subarray(need)
        got += need
      }
    }
    this.queued -= fromStream
    if (this.flowPaused && this.queued <= LOW_WATER) {
      this.flowPaused = false
      this.ffmpeg?.stdout.resume()
    }
    return out
  }

  /** True once this input has finished and fully drained (mixer should drop it). */
  get done(): boolean {
    return this.ended
  }

  get isSilent(): boolean {
    return this.ramp.silent
  }

  get positionSec(): number {
    const sec = this.realBytes / BYTES_PER_SEC
    // An in-process loop never resets realBytes, so the position wraps at the loop length.
    // The length comes from the input report (or the song's own length when ffmpeg gave none).
    const len = this.loopSec || (this.opts.loop && this.song.sourceType === 'local' ? this.song.duration : 0)
    return (this.opts.seekSec ?? 0) + (len > 0 && this.opts.loop ? sec % len : sec)
  }

  /** Pull exactly FRAME_BYTES, applying gain, summing into `out`. No-op once dead. */
  readFrame(out: Int32Array): void {
    if (this.ended) return
    const data = this.take(FRAME_BYTES)
    this.realBytes += data.length

    if (data.length < FRAME_BYTES) {
      if (this.closed && this.queued === 0) {
        if (this.opts.loop) {
          // Track empty respawns: a source that died mid-session would otherwise
          // respawn forever. After MAX_EMPTY_LOOPS productive-failures in a row, stop.
          if (this.cycleBytes > 0) this.emptyLoops = 0
          else this.emptyLoops++
          if (this.emptyLoops >= MAX_EMPTY_LOOPS) this.fail('looping source stopped producing audio')
          else {
            // A link that was stored since the last spawn loops from its file now (in-process, no gap).
            const next = this.opts.refreshSong?.()
            if (next && next.sourceType === 'local' && this.song.sourceType !== 'local') this.song = next
            this.spawn(0) // restart for a looping link; a local file loops inside ffmpeg and reaches here only after a failure
          }
        } else {
          // natural end: emit once, then mark dead next cycle
          if (!this.ended) {
            this.ended = true
            this.onEnd?.()
          }
        }
      }
      // pad the rest of the frame with silence (zeros already in `out` accumulation)
    }

    if (!this.probeMixed && data.length > 0 && PROBE) {
      this.probeMixed = true
      probeMark('mixed', this.id)
      probeMixedIds.push(this.id)
    }
    sumFrame(out, data, this.ramp.advance())
    if (this.removeWhenSilent && this.isSilent) this.kill()
  }

  /** Tear down the current yt-dlp/ffmpeg pair and drop buffered PCM, WITHOUT ending the
   *  input — so spawn() can start a fresh attempt over the top. */
  private killProcs(): void {
    this.clearWatchdog()
    this.ffmpeg?.kill('SIGKILL')
    this.ytdlp?.kill('SIGKILL')
    this.ffmpeg = null
    this.ytdlp = null
    this.chunks = []
    this.queued = 0
    this.flowPaused = false
  }

  kill(): void {
    this.ended = true
    this.killProcs()
  }
}

/**
 * A one-shot that plays from decoded PCM in memory (a warm soundboard pad). It has no child
 * process, so adding it costs nothing and its first frame is mixed on the next tick. Gain, the
 * end callback and removal work as for MixerInput.
 */
export class PcmInput implements MixSource {
  private pos = 0
  private ended = false
  private readonly ramp: GainRamp
  private probeMixed = false
  removeWhenSilent = false
  paused = false
  onEnd?: () => void

  constructor(
    readonly id: string,
    private readonly pcm: Buffer,
    opts: { gain?: number; onEnd?: () => void } = {}
  ) {
    this.ramp = new GainRamp(opts.gain ?? 1)
    this.onEnd = opts.onEnd
  }

  get done(): boolean {
    return this.ended
  }

  setGain(target: number, rampMs: number): void {
    this.ramp.set(target, rampMs)
  }

  readFrame(out: Int32Array): void {
    if (this.ended) return
    const end = Math.min(this.pos + FRAME_BYTES, this.pcm.length)
    const data = this.pcm.subarray(this.pos, end)
    this.pos = end
    if (!this.probeMixed && data.length > 0 && PROBE) {
      this.probeMixed = true
      probeMark('mixed', this.id)
      probeMixedIds.push(this.id)
    }
    sumFrame(out, data, this.ramp.advance())
    if (this.pos >= this.pcm.length) {
      this.ended = true
      this.onEnd?.()
    }
    if (this.removeWhenSilent && this.ramp.silent) this.kill()
  }

  kill(): void {
    this.ended = true
  }
}

/**
 * Sums any number of MixerInputs into a single continuous PCM stream for Discord.
 * The stream never ends — it emits silence when idle — so the voice connection
 * stays warm and inputs can come and go (music crossfades, ambience loops) live.
 */
export class Mixer {
  /** Optional tap on every mixed frame (used for local monitoring). */
  onFrame: ((frame: Buffer) => void) | null = null
  private inputs = new Map<string, MixSource>()
  private acc = new Int32Array(INT16_PER_FRAME)
  // Frame-cadence diagnostics (A3): the AudioPlayer pulls a frame every ~20ms. A pull that
  // arrives much later means the producer/event loop fell behind — the root cause of the
  // "audio slows / pitch-shifts under CPU load" class of bug. We count late pulls so it's
  // diagnosable instead of an invisible artifact.
  private lastFrameAt = 0
  private underruns = 0
  private framesProduced = 0

  get size(): number {
    return this.inputs.size
  }

  /** Frame-cadence diagnostics — see the underruns/lastFrameAt fields. */
  getStats(): { framesProduced: number; underruns: number } {
    return { framesProduced: this.framesProduced, underruns: this.underruns }
  }

  /** Advance every input by one 20ms frame and return the mixed PCM (silence if idle). */
  produceFrame(): Buffer {
    const now = performance.now()
    if (PROBE && this.lastFrameAt && probePullGaps.length < 200_000) probePullGaps.push(now - this.lastFrameAt)
    if (this.lastFrameAt && now - this.lastFrameAt > FRAME_MS * 2) this.underruns++
    this.lastFrameAt = now
    this.framesProduced++
    this.acc.fill(0)
    for (const input of this.inputs.values()) {
      if (input.done) {
        this.inputs.delete(input.id) // reap finished/failed inputs (incl. paused prefetch)
        continue
      }
      if (input.paused) continue // true pause: don't advance, contribute silence
      input.readFrame(this.acc)
      if (input.done) this.inputs.delete(input.id)
    }
    const out = Buffer.allocUnsafe(FRAME_BYTES)
    for (let i = 0; i < INT16_PER_FRAME; i++) {
      let s = this.acc[i]
      if (s > 32767) s = 32767
      else if (s < -32768) s = -32768
      out.writeInt16LE(s, i * 2)
    }
    this.onFrame?.(out)
    return out
  }

  setPaused(id: string, paused: boolean): void {
    const input = this.inputs.get(id)
    if (input) input.paused = paused
  }

  addInput(id: string, song: Song, opts: InputOpts = {}): MixerInput {
    this.removeInput(id, 0)
    const input = new MixerInput(id, song, opts)
    this.inputs.set(id, input)
    return input
  }

  /** Add a one-shot that plays from decoded PCM (no ffmpeg). Replaces any input with the same id. */
  addPcmInput(id: string, pcm: Buffer, opts: { gain?: number; onEnd?: () => void } = {}): PcmInput {
    this.removeInput(id, 0)
    const input = new PcmInput(id, pcm, opts)
    this.inputs.set(id, input)
    return input
  }

  /** A streaming input by id. Cached pad inputs are not returned (nothing asks for them). */
  getInput(id: string): MixerInput | undefined {
    const input = this.inputs.get(id)
    return input instanceof MixerInput ? input : undefined
  }

  setGain(id: string, gain: number, rampMs = 0): void {
    this.inputs.get(id)?.setGain(gain, rampMs)
  }

  /** Fade out then drop an input (rampMs 0 = immediate). */
  removeInput(id: string, rampMs = 0): void {
    const input = this.inputs.get(id)
    if (!input) return
    if (rampMs <= 0) {
      input.kill()
      this.inputs.delete(id)
    } else {
      input.removeWhenSilent = true
      input.setGain(0, rampMs)
    }
  }

  destroy(): void {
    for (const input of this.inputs.values()) input.kill()
    this.inputs.clear()
  }
}
