import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { isInMediaDir } from '../library/media'
import { Client, GatewayIntentBits, ChannelType } from 'discord.js'
import {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  StreamType,
  VoiceConnectionStatus,
  entersState,
  NoSubscriberBehavior,
  AudioPlayerStatus,
  generateDependencyReport,
  type VoiceConnection,
  type AudioPlayer,
  type AudioResource
} from '@discordjs/voice'
import { Mixer, FRAME_BYTES, clamp01, probeMixedIds } from './Mixer'
import { PadCache } from './pad-cache'
import { HeadCache, type Head } from './head-cache'
import { pickNextDelay, pickFromPool } from './random'
import type {
  GuildInfo,
  VoiceChannelInfo,
  BotStatus,
  PlayerStatus,
  AmbienceLayerStatus,
  Song,
  AppNotice
} from '../../shared/types'
import { DEFAULT_VOLUME } from '../../shared/constants'
import { probeMark, probeOn } from '../../shared/latency'
import { nextPumpDelay, FRAME_MS } from './preview-clock'

/** A pull this far behind its slot re-anchors the clock instead of bursting to catch up. */
const MAX_LAG_MS = 100
/** Most frames the Discord feed holds. Older frames drop first, so the feed never grows. */
export const FEED_MAX_FRAMES = 3
/** Frames of PCM per monitor IPC message. One frame is 20 ms. */
const MONITOR_BATCH_FRAMES = 1

interface ClockDeps {
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (t: unknown) => void
}

/**
 * One steady 20 ms clock for the mixer. Each tick targets `start + n * 20 ms` on a monotonic
 * clock, so a late tick shortens the next wait and no lateness adds up. setInterval would drift
 * and clump. After a stall of more than MAX_LAG_MS the clock skips the lost slots, so a long
 * stall does not flood the monitor and the feed with a burst.
 */
export class MixClock {
  private start = 0
  private n = 0
  private timer: unknown = null
  private running = false
  private readonly deps: ClockDeps

  constructor(private readonly onTick: () => void, deps?: Partial<ClockDeps>) {
    this.deps = {
      now: deps?.now ?? (() => performance.now()),
      setTimer: deps?.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: deps?.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout))
    }
  }

  /** Frames made since start. */
  get frames(): number {
    return this.n
  }

  begin(): void {
    if (this.running) return
    this.running = true
    this.start = this.deps.now()
    this.n = 0
    this.arm()
  }

  end(): void {
    this.running = false
    if (this.timer !== null) this.deps.clearTimer(this.timer)
    this.timer = null
  }

  private arm(): void {
    const delay = nextPumpDelay(this.start, this.n, this.deps.now())
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      if (!this.running) return
      const late = this.deps.now() - (this.start + this.n * FRAME_MS)
      if (late > MAX_LAG_MS) this.start += Math.floor(late / FRAME_MS) * FRAME_MS // skip the lost slots
      this.n++
      this.onTick()
      if (this.running) this.arm()
    }, delay)
  }
}

/**
 * The Discord side of the mix: a small bounded queue the clock fills, read by the AudioPlayer
 * through createAudioResource. `read()` pushes only what the queue holds. It never pushes
 * silence, so the stream buffers hold no filler. When the player pulls with nothing queued, the
 * player sends one silence frame itself (5 in a row stop it, which the bot restarts). One silence
 * frame is queued first, so the player has one frame of lead and clock jitter does not starve it.
 */
export class MixFeed {
  readonly source: Readable
  private queue: Buffer[] = []
  private wanted = false
  dropped = 0

  constructor(private readonly max = FEED_MAX_FRAMES) {
    this.source = new Readable({
      highWaterMark: FRAME_BYTES,
      read: () => {
        this.wanted = true
        this.flush()
      }
    })
    this.queue.push(Buffer.alloc(FRAME_BYTES)) // lead frame
  }

  get size(): number {
    return this.queue.length
  }

  /** Queue one frame. When the queue is over its bound, the oldest frame drops. */
  offer(frame: Buffer): void {
    this.queue.push(frame)
    while (this.queue.length > this.max) {
      this.queue.shift()
      this.dropped++
    }
    this.flush()
  }

  end(): void {
    this.queue = []
    this.source.push(null)
  }

  private flush(): void {
    while (this.wanted && this.queue.length) this.wanted = this.source.push(this.queue.shift())
  }
}
import { clampCrossfadeMs, DEFAULT_CROSSFADE_MS } from '../../shared/num'

/** A track that starts from silence ramps in over this long: enough to stop a click, short enough to hear at once. */
const START_RAMP_MS = 30
/** An old track below this gain does not count as audible, so the next track does not crossfade from it. */
const AUDIBLE_GAIN = 0.01

export declare interface DiscordBot {
  on(event: 'botStatus', l: (s: BotStatus) => void): this
  on(event: 'playerStatus', l: (s: PlayerStatus) => void): this
  on(event: 'ended', l: (songId: string) => void): this
  on(event: 'ambienceStatus', l: (layers: AmbienceLayerStatus[]) => void): this
  on(event: 'monitorPcm', l: (pcm: Buffer) => void): this
  on(event: 'notice', l: (n: AppNotice) => void): this
}

interface RandomLayer {
  songs: Song[]
  volume: number
  minSec: number
  maxSec: number
  paused: boolean
  timer: NodeJS.Timeout | null
  counter: number
  activeShots: Set<string>
  delayMs: number // the currently-scheduled interval until the next shot
  nextFireAt: number // Date.now() timestamp the next shot is due (drives the countdown bar)
}

// Cap how many one-shots a single random layer may have playing at once, so a short
// interval over long clips can't spawn an unbounded pile of ffmpeg/yt-dlp processes.
const MAX_CONCURRENT_RANDOM_SHOTS = 4

export class DiscordBot extends EventEmitter {
  private client: Client | null = null
  private connection: VoiceConnection | null = null
  private player: AudioPlayer
  private resource: AudioResource | null = null
  private readonly mixer = new Mixer()
  private readonly pads: PadCache
  private readonly heads: HeadCache
  private feed: MixFeed | null = null
  private readonly clock = new MixClock(() => this.mixTick())
  private disposed = false
  private playSeq = 0 // each play() and stop() takes the next number, so a play that waited can tell it is stale

  private status: BotStatus = { state: 'disconnected' }
  private daveChecked = false // DAVE/E2EE dependency self-check runs once
  private volume = DEFAULT_VOLUME
  private musicVolume = 1
  private currentSong: Song | null = null
  private currentMusicId: string | null = null
  private musicCounter = 0
  private musicPaused = false
  private musicBuffering = false // true between play() of a cold track and its first PCM
  private crossfadeMs = DEFAULT_CROSSFADE_MS
  private nearEndFired = false
  private statusTimer: NodeJS.Timeout | null = null
  private monitor = false
  private monitorBatch: Buffer[] = []
  private sfxCounter = 0
  // Ducking is reference-counted: each playing one-shot (and the manual narration
  // toggle) is a "holder". Music drops while ≥1 holder is active, restores at zero.
  private duckHolders = new Set<string>()
  private readonly duckLevel = 0.3
  private readonly duckRampMs = 400
  // Randomized ambience layers (organic one-shots). The timer only *triggers* shots —
  // it does NOT drive mixer frames (that's MixClock's job, see startMix).
  private randomLayers = new Map<string, RandomLayer>()
  // Slot ids of the looping ambience layers, so the heartbeat can report each one's
  // loop position (the mixer input is keyed `amb:<slotId>`).
  private loopSlots = new Set<string>()

  /** @param mediaDir absolute path of the app's local-media folder; local songs must live under it. */
  constructor(private readonly mediaDir: string) {
    super()
    this.pads = new PadCache({ mediaDir })
    // A head starts its processes right after a mixed frame, so the spawn never delays a frame.
    this.heads = new HeadCache({ mediaDir, gate: (fn) => this.afterFrame(fn) })
    if (process.env.QS_HEAD_CACHE === '0') this.heads.enabled = false // test switch: every start is cold
    if (probeOn()) (globalThis as { __QS_HEADS?: () => unknown }).__QS_HEADS = () => this.heads.stats
    if (process.env.QS_PAD_CACHE === '0') this.pads.enabled = false // test switch: always stream pads
    this.player = createAudioPlayer({
      behaviors: { noSubscriber: NoSubscriberBehavior.Play }
    })
    this.wirePlayer()
    this.startMix() // player runs continuously (its realtime clock drives the mixer)
  }

  /**
   * Run the mixer on one steady 20 ms clock (MixClock) for the app's lifetime. Each frame goes
   * to the local monitor at once (Mixer.onFrame) and into the Discord feed queue. The AudioPlayer
   * keeps pulling at its own 20 ms pace from that queue with NoSubscriberBehavior.Play, so the
   * local jukebox and monitor also run with no voice connection.
   */
  private startMix(): void {
    this.startFeed()
    this.clock.begin()
  }

  private mixTick(): void {
    this.feed?.offer(this.mixer.produceFrame())
    const job = this.frameJobs.shift()
    if (job) setImmediate(job) // runs right after this frame, with the whole 20 ms before the next one
  }

  private frameJobs: Array<() => void> = []

  /**
   * Run `fn` just after the next mixed frame. Work that blocks the main thread for 10 ms or more
   * (spawning yt-dlp, the first `fetch`) fits between two frames there, so it cannot make a frame
   * late. If no frame comes within 100 ms, `fn` runs anyway.
   */
  afterFrame(fn: () => void): void {
    let done = false
    const run = (): void => {
      if (done) return
      done = true
      fn()
    }
    this.frameJobs.push(run)
    setTimeout(run, 100).unref()
  }

  /** Make the Discord resource and give it to the player. Also used to restart a stopped player. */
  private startFeed(): void {
    const feed = new MixFeed()
    const resource = createAudioResource(feed.source, {
      inputType: StreamType.Raw,
      inlineVolume: true
    })
    resource.volume?.setVolume(this.volume)
    this.feed = feed
    this.resource = resource
    this.player.play(resource)
  }

  // ---------------------------------------------------------------- connection

  /**
   * Discord enforces the DAVE end-to-end-encryption protocol on all non-stage voice calls
   * (since 2026-03-01); a client that can't do DAVE is rejected with voice close code 4017.
   * The capability is delegated to @discordjs/voice ≥0.19 + a loadable @snazzah/davey native
   * binary — but in a packaged build that native .node can fail to unpack, which would only
   * surface as a cryptic mid-session join failure. Verify once at connect time and raise a
   * persistent banner up front instead. Logs the full report either way for diagnostics.
   */
  private verifyDaveSupport(): void {
    if (this.daveChecked) return
    this.daveChecked = true
    let report = ''
    try {
      report = generateDependencyReport()
    } catch (err) {
      console.error('[voice] dependency report failed:', (err as Error).message)
    }
    console.log('[voice] @discordjs/voice dependency report:\n' + report)
    const hasDave = /DAVE Libraries[\s\S]*@snazzah\/davey:\s*\d/.test(report)
    if (!hasDave) {
      this.emit('notice', {
        message:
          'Discord voice encryption (DAVE / @snazzah/davey) is missing — voice will be rejected ' +
          '(close code 4017). Reinstall QuestStream or rebuild so the native library is bundled.',
        kind: 'error',
        persistent: true // a missing library is a standing condition, not a passing event
      })
    }
  }

  async connect(token: string): Promise<BotStatus> {
    this.verifyDaveSupport() // surface a missing DAVE/E2EE library before a join can 4017
    if (!token) {
      this.setStatus({ state: 'error', error: 'No bot token configured' })
      return this.status
    }
    await this.disconnect()

    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates]
    })
    this.client = client
    this.setStatus({ state: 'connecting' })

    // discord.js emits transient ws 'error's it usually auto-recovers from. Don't let
    // one knock a working (ready) bot back to 'error' — that hides the whole guild/
    // channel UI for nothing. Always log; only surface as an error if we weren't
    // connected yet (i.e. the failure is during connect/login).
    client.on('error', (e) => {
      console.error('[discord] client error:', e.message)
      if (this.status.state !== 'ready') this.setStatus({ state: 'error', error: e.message })
    })
    // 'invalidated' is the genuinely fatal case (token revoked / forced logout) — the
    // client is unusable after this, so surface it clearly regardless of prior state.
    client.on('invalidated', () => {
      this.setStatus({ state: 'error', error: 'Discord session invalidated — re-check the bot token.' })
    })

    try {
      await client.login(token)
      await new Promise<void>((resolve) => {
        if (client.isReady()) resolve()
        else client.once('clientReady', () => resolve())
      })
      this.setStatus({ state: 'ready', username: client.user?.tag })
    } catch (err) {
      this.setStatus({ state: 'error', error: (err as Error).message })
    }
    return this.status
  }

  async disconnect(): Promise<void> {
    this.safeDestroy(this.connection) // unsubscribes; the mixer/player keep running locally
    this.connection = null
    if (this.client) {
      await this.client.destroy()
      this.client = null
    }
    // Clear the active channel/guild too — otherwise setStatus merges them forward and
    // the UI keeps claiming we're in a voice channel (and the local monitor stays off)
    // after e.g. re-saving the token while joined. Mirrors leave().
    this.setStatus({ state: 'disconnected', activeGuildId: undefined, activeChannelId: undefined })
  }

  getStatus(): BotStatus {
    return this.status
  }

  /** Destroy a voice connection without throwing if it's already destroyed. */
  private safeDestroy(conn: VoiceConnection | null): void {
    if (!conn) return
    try {
      if (conn.state.status !== VoiceConnectionStatus.Destroyed) conn.destroy()
    } catch (err) {
      console.error('[voice] destroy failed:', (err as Error).message)
    }
  }

  private setStatus(patch: Partial<BotStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit('botStatus', this.status)
  }

  // ---------------------------------------------------------------- discovery

  getGuilds(): GuildInfo[] {
    if (!this.client) return []
    return [...this.client.guilds.cache.values()].map((g) => ({
      id: g.id,
      name: g.name,
      icon: g.iconURL({ size: 64 }) ?? undefined
    }))
  }

  getVoiceChannels(guildId: string): VoiceChannelInfo[] {
    const guild = this.client?.guilds.cache.get(guildId)
    if (!guild) return []
    return [...guild.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildVoice || c.type === ChannelType.GuildStageVoice)
      .map((c) => ({ id: c.id, name: c.name, guildId }))
  }

  // ---------------------------------------------------------------- voice join

  async join(guildId: string, channelId: string): Promise<void> {
    const guild = this.client?.guilds.cache.get(guildId)
    if (!guild) throw new Error('Guild not found — is the bot in that server?')

    // Pre-flight: verify the bot can actually connect to this channel. Missing
    // Connect/View permission is the #1 cause of a join hanging in 'signalling'.
    const channel = guild.channels.cache.get(channelId)
    const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null))
    if (channel && me && 'permissionsFor' in channel) {
      const perms = channel.permissionsFor(me)
      const missing: string[] = []
      if (!perms?.has('ViewChannel')) missing.push('View Channel')
      if (!perms?.has('Connect')) missing.push('Connect')
      if (!perms?.has('Speak')) missing.push('Speak')
      if (missing.length) {
        throw new Error(
          `The bot is missing the ${missing.join(' + ')} permission on “${channel.name}”. ` +
            `Re-invite it with those permissions, or fix that channel's permission overrides.`
        )
      }
    }

    this.safeDestroy(this.connection)
    const connection = joinVoiceChannel({
      guildId,
      channelId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false
    })
    this.connection = connection

    connection.on('stateChange', (oldS, newS) => {
      console.log(`[voice] ${oldS.status} -> ${newS.status}`)
      // Surface the raw WS close code (helps diagnose future voice-gateway issues).
      const nw = (newS as { networking?: { __tapped?: boolean } & NodeJS.EventEmitter }).networking
      if (nw && !nw.__tapped) {
        nw.__tapped = true
        nw.on('close', (code: number) => console.log('[voice] WS closed, code:', code))
      }
    })
    connection.on('error', (e) => console.error('[voice] connection error:', e.message))

    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000)
    } catch {
      const last = connection.state.status
      this.safeDestroy(connection)
      this.connection = null
      let hint = ''
      if (last === VoiceConnectionStatus.Signalling) {
        hint =
          ' — stuck waiting for a voice server. Usually the bot lacks Connect permission on this channel, the channel is full, or the wrong voice region.'
      } else if (last === VoiceConnectionStatus.Connecting) {
        hint =
          ' — reached the voice server but the UDP audio handshake failed. Check for a VPN/firewall blocking UDP, or a restrictive NAT.'
      }
      throw new Error(`Failed to join within 20s (stalled at: ${last})${hint}`)
    }

    // Standard reconnection recipe: try to recover from transient disconnects
    // (e.g. the bot is moved between channels) before tearing down.
    connection.on(VoiceConnectionStatus.Disconnected, async () => {
      try {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(connection, VoiceConnectionStatus.Connecting, 5_000)
        ])
      } catch {
        this.safeDestroy(connection)
      }
    })

    connection.subscribe(this.player) // route the already-running mix to Discord
    this.setStatus({ activeGuildId: guildId, activeChannelId: channelId })
  }

  leave(): void {
    this.safeDestroy(this.connection) // unsubscribe; playback continues locally (jukebox/monitor)
    this.connection = null
    this.setStatus({ activeGuildId: undefined, activeChannelId: undefined })
  }

  // ---------------------------------------------------------------- playback

  private wirePlayer(): void {
    this.player.on('error', (err) => console.error('[player] error:', err.message))
    // The player stops itself after 5 pulls in a row with no frame. Give it a fresh feed.
    this.player.on('stateChange', (_old, now) => {
      if (now.status !== AudioPlayerStatus.Idle || this.disposed) return
      console.warn('[player] idle: restarting the Discord feed')
      this.feed?.end()
      this.startFeed()
    })
    // Poll position / near-end on a heartbeat.
    this.statusTimer = setInterval(() => this.tick(), 500)
  }

  /**
   * The Up Next order: the current track first, then the items after it. The main process keeps
   * the first seconds of each as PCM, and the yt-dlp lookup of each link, so a later play() of
   * one starts at once. The renderer sends this on every queue change.
   */
  setUpNext(songs: Song[]): void {
    this.heads.setOrder(Array.isArray(songs) ? songs.filter((s) => this.playable(s)) : [])
  }

  /**
   * Defense-in-depth: a non-local song may only ever be an http(s) URL handed to
   * yt-dlp (no file://, no flag-like). A local song must be an absolute path that
   * resolves *inside* the app's media dir — blocking path-traversal to arbitrary files.
   */
  private playable(song: Song | null | undefined): song is Song {
    if (!song?.url) return false
    if (song.sourceType === 'local') return isInMediaDir(this.mediaDir, song.url)
    return /^https?:\/\//i.test(song.url)
  }

  /** True when the current music input is playing, not paused, and its target gain is above silence. */
  private musicAudible(): boolean {
    if (!this.currentMusicId || this.musicPaused || this.musicBuffering) return false
    const old = this.mixer.getInput(this.currentMusicId)
    if (!old || old.done || old.paused) return false
    const gain = this.musicVolume * (this.ducked ? this.duckLevel : 1)
    return gain > AUDIBLE_GAIN
  }

  /** Play a song on the music channel. It crossfades from a playing track and ramps in from silence. */
  async play(song: Song, seekSec = 0): Promise<void> {
    if (!this.playable(song)) {
      this.emit('notice', { message: 'Refusing to play a track with an invalid URL.', kind: 'error' })
      return
    }
    const immediate = seekSec > 0
    // A head or a saved lookup, if the cache has one. A job that is running for this song is waited for, for
    // up to READY_WAIT_MS: a cold start would repeat the lookup that the job is already doing.
    const seq = ++this.playSeq
    let head: Head | undefined
    let infoJson: string | undefined
    if (!immediate) {
      head = this.heads.take(song)
      if (!head) {
        // The wait can last seconds. With nothing audible, show "buffering" now, as a cold start does,
        // so the click does not look ignored. An audible track keeps playing until this one is ready.
        if (!this.musicAudible()) this.emitPlayerStatus('buffering')
        const r = await this.heads.ready(song)
        if (seq !== this.playSeq) return // another play or a stop came while this one waited
        head = r?.head
        infoJson = r?.infoJson
      }
    }
    // Crossfade only when the old track is audible. From silence the new track starts at full level
    // after a short ramp, enough to stop a click. A seek keeps its immediate cut.
    const audible = this.musicAudible()
    const fade = immediate ? 0 : audible ? this.crossfadeMs : START_RAMP_MS

    // A saved head plays from memory at once, and the stream starts from the saved lookup at the same time.
    // With a saved lookup and no head, the stream starts from the lookup and no new lookup is made.
    // An audible old track fades out. A paused, silent or still buffering one has nothing to fade,
    // and a paused input never advances, so a fade would never end: drop it at once.
    if (this.currentMusicId) this.mixer.removeInput(this.currentMusicId, audible ? fade : 0)

    const id = `music:${++this.musicCounter}`
    this.mixer.addInput(id, song, {
      gain: this.musicVolume,
      fadeInMs: fade,
      seekSec,
      loop: false,
      head: head && { pcm: head.pcm, complete: head.complete },
      infoJson: head?.infoJson ?? infoJson,
      onLookupFailed: () => this.heads.lookupFailed(song),
      spawnAfter: (fn) => this.afterFrame(fn),
      onEnd: () => this.handleMusicEnd(id, song.id),
      onError: (reason) => this.handleMusicError(id, song.id, reason)
    })

    probeMark('trigger', id) // latency probe: the music start is counted from here (no timing change)
    this.currentMusicId = id
    this.currentSong = song
    this.nearEndFired = false
    this.musicPaused = false
    if (this.ducked) this.applyMusicGain(fade) // a narration duck spanning a track change stays applied
    // A track with a head plays at once. A cold one takes ~3s to first PCM (yt-dlp resolve);
    // report 'buffering' until audio actually flows (see tick()).
    this.musicBuffering = !head
    this.emitPlayerStatus(this.musicBuffering ? 'buffering' : 'playing')
    console.log(`[player] ${this.musicBuffering ? 'buffering' : 'playing'}${head ? ' (head in memory)' : ''}: ${song.title}`)
  }

  // Pause/resume the MUSIC channel only — ambience layers keep playing.
  pause(): void {
    if (this.currentMusicId) this.mixer?.setPaused(this.currentMusicId, true)
    this.musicPaused = true
    this.emitPlayerStatus('paused')
  }

  resume(): void {
    if (this.currentMusicId) this.mixer?.setPaused(this.currentMusicId, false)
    this.musicPaused = false
    this.emitPlayerStatus() // mapState() → 'buffering' if audio hasn't started yet, else 'playing'
  }

  stop(): void {
    this.playSeq++
    if (this.currentMusicId) this.mixer?.removeInput(this.currentMusicId, 300)
    this.currentMusicId = null
    this.currentSong = null
    this.nearEndFired = false
    this.musicPaused = false
    this.musicBuffering = false
    this.emitPlayerStatus('idle')
  }

  async seek(seconds: number): Promise<void> {
    if (this.currentSong) await this.play(this.currentSong, Math.max(0, seconds))
  }

  /** Master volume for the whole mix (per-track balance is handled in the mixer). */
  setVolume(volume: number): void {
    this.volume = clamp01(volume)
    this.resource?.volume?.setVolume(this.volume)
    this.emitPlayerStatus()
  }

  /** Volume of the music channel relative to ambience layers. */
  setMusicVolume(volume: number): void {
    this.musicVolume = clamp01(volume)
    this.applyMusicGain(120)
  }

  /**
   * Transition length for subsequent track changes (per-scene; reset to the default
   * for ad-hoc play). tickMusic's near-end 'ended' lead derives from this same field,
   * so a long fade starts early enough instead of clipping at the old fixed lead.
   */
  setCrossfadeMs(ms: number): void {
    this.crossfadeMs = clampCrossfadeMs(ms)
  }

  // ---- soundboard one-shots + ducking ----

  /** Fire a one-shot SFX over the mix (no loop, auto-reaped at its natural end). */
  playOneShot(song: Song, gain = 1, duckUnderMusic = false): void {
    if (!this.playable(song)) {
      this.emit('notice', { message: 'Refusing to play a sound with an invalid source.', kind: 'error' })
      return
    }
    const id = `sfx:${++this.sfxCounter}`
    probeMark('trigger', id)
    if (duckUnderMusic) this.addDuck(id)
    // A warm pad mixes from memory at once, with no ffmpeg start. A miss streams as before,
    // and starts a decode so the next press is warm.
    const pcm = this.pads.get(song)
    if (pcm) {
      this.mixer.addPcmInput(id, pcm, { gain: clamp01(gain), onEnd: () => this.removeDuck(id) })
      return
    }
    this.pads.warm(song)
    this.mixer.addInput(id, song, {
      gain: clamp01(gain),
      loop: false,
      onEnd: () => this.removeDuck(id),
      onError: (reason) => {
        this.removeDuck(id)
        this.emit('notice', { message: `Sound “${song.title}” failed: ${reason}`, kind: 'error', code: 'playback-failed' })
      }
    })
  }

  /** Decode a soundboard pad in the background so its next press starts at once. */
  warmPad(song: Song): void {
    if (this.playable(song)) this.pads.warm(song)
  }

  /** Drop every cached pad whose song id is not in `keep`. */
  retainPads(keep: ReadonlySet<string>): void {
    this.pads.retain(keep)
  }

  /** Manual "narration" duck: hold the music down while the GM talks. */
  duck(on: boolean): void {
    if (on) this.addDuck('manual')
    else this.removeDuck('manual')
  }

  private get ducked(): boolean {
    return this.duckHolders.size > 0
  }

  private addDuck(holder: string): void {
    const was = this.ducked
    this.duckHolders.add(holder)
    if (!was) this.applyMusicGain()
  }

  private removeDuck(holder: string): void {
    if (this.duckHolders.delete(holder) && !this.ducked) this.applyMusicGain()
  }

  /** Set the current music input's gain to its volume, attenuated while ducked. */
  private applyMusicGain(rampMs = this.duckRampMs): void {
    if (!this.currentMusicId) return
    const g = this.musicVolume * (this.ducked ? this.duckLevel : 1)
    this.mixer.setGain(this.currentMusicId, g, rampMs)
  }

  // ---- ambience layers (looping) ----

  /**
   * Start a looping layer. A local song (a file, or the stored copy of a link) loops inside one ffmpeg,
   * with no gap. `refresh` gives the song again at a respawn, so a link stored after the layer began
   * switches to its copy at the next loop end (unit M4).
   */
  playAmbience(slotId: string, song: Song, volume: number, refresh?: () => Song | undefined): void {
    if (!this.playable(song)) {
      this.emit('notice', { message: 'Refusing to loop a layer with an invalid URL.', kind: 'error' })
      return
    }
    this.clearRandomLayer(slotId) // switching a slot from random → loop
    this.loopSlots.add(slotId)
    this.mixer.addInput(`amb:${slotId}`, song, {
      gain: clamp01(volume),
      fadeInMs: 800,
      loop: true,
      refreshSong: refresh && (() => {
        const next = refresh()
        return this.playable(next) ? next : undefined
      }),
      onError: (reason) =>
        this.emit('notice', { message: `Ambience “${song.title}” failed: ${reason}`, kind: 'error', code: 'playback-failed' })
    })
  }

  setAmbienceVolume(slotId: string, volume: number): void {
    this.mixer.setGain(`amb:${slotId}`, clamp01(volume), 150)
    const layer = this.randomLayers.get(slotId)
    if (layer) layer.volume = clamp01(volume) // future shots; in-flight ones keep theirs
  }

  setAmbiencePaused(slotId: string, paused: boolean): void {
    this.mixer.setPaused(`amb:${slotId}`, paused)
    const layer = this.randomLayers.get(slotId)
    if (layer) {
      layer.paused = paused
      if (paused) this.cancelRandomTimer(layer)
      else if (!layer.timer) this.scheduleRandom(slotId) // resume scheduling
    }
  }

  stopAmbience(slotId: string): void {
    this.mixer?.removeInput(`amb:${slotId}`, 600)
    this.loopSlots.delete(slotId)
    this.clearRandomLayer(slotId)
  }

  // ---- randomized ambience (organic one-shots) ----

  /**
   * Start (or restart) a "random" layer: every [minSec, maxSec] a random track from
   * `songs` fires once over the mix. The scheduler timer only triggers shots — it
   * never drives mixer frames (gotcha §5.3 is about frame production, not triggers).
   */
  playRandomAmbience(slotId: string, songs: Song[], volume: number, minSec: number, maxSec: number): void {
    const playable = songs.filter((s) => this.playable(s))
    if (playable.length === 0) {
      this.emit('notice', { message: 'Random layer has no playable sounds.', kind: 'error' })
      return
    }
    this.mixer.removeInput(`amb:${slotId}`, 200) // a slot is either loop OR random, never both
    this.loopSlots.delete(slotId)
    this.clearRandomLayer(slotId)
    this.randomLayers.set(slotId, {
      songs: playable,
      volume: clamp01(volume),
      minSec,
      maxSec,
      paused: false,
      timer: null,
      counter: 0,
      activeShots: new Set(),
      delayMs: 0,
      nextFireAt: 0
    })
    this.scheduleRandom(slotId)
  }

  private scheduleRandom(slotId: string): void {
    const layer = this.randomLayers.get(slotId)
    if (!layer || layer.paused) return
    const delay = pickNextDelay(layer.minSec, layer.maxSec)
    layer.delayMs = delay
    layer.nextFireAt = Date.now() + delay
    layer.timer = setTimeout(() => {
      const l = this.randomLayers.get(slotId)
      if (!l || l.paused) return
      // Skip this tick (but keep scheduling) if too many shots are still playing.
      const song = l.activeShots.size >= MAX_CONCURRENT_RANDOM_SHOTS ? null : pickFromPool(l.songs)
      if (song) {
        const shotId = `ambshot:${slotId}:${++l.counter}`
        l.activeShots.add(shotId)
        this.mixer.addInput(shotId, song, {
          gain: l.volume,
          loop: false,
          onEnd: () => l.activeShots.delete(shotId),
          onError: () => l.activeShots.delete(shotId)
        })
      }
      this.scheduleRandom(slotId) // queue the next shot
    }, delay)
  }

  private cancelRandomTimer(layer: RandomLayer): void {
    if (layer.timer) {
      clearTimeout(layer.timer)
      layer.timer = null
    }
  }

  private clearRandomLayer(slotId: string): void {
    const layer = this.randomLayers.get(slotId)
    if (!layer) return
    this.cancelRandomTimer(layer)
    for (const shotId of layer.activeShots) this.mixer.removeInput(shotId, 300)
    this.randomLayers.delete(slotId)
  }

  // ---- local monitoring (play the mix on the host's own speakers) ----

  /** Enable/disable forwarding the mixed PCM to the renderer for local playback. */
  setMonitor(enabled: boolean): void {
    this.monitor = enabled
    if (enabled) this.attachMonitor()
    else {
      this.mixer.onFrame = null
      this.monitorBatch = []
    }
  }

  private attachMonitor(): void {
    this.mixer.onFrame = (frame) => {
      this.monitorBatch.push(frame)
      if (this.monitorBatch.length >= MONITOR_BATCH_FRAMES) {
        if (probeMixedIds.length) for (const id of probeMixedIds.splice(0)) probeMark('sent', id)
        this.emit('monitorPcm', Buffer.concat(this.monitorBatch))
        this.monitorBatch = []
      }
    }
  }

  /** A music track failed to stream (hang / dead / blocked). Notify, then advance. */
  private handleMusicError(id: string, songId: string, reason: string): void {
    if (id !== this.currentMusicId) return
    this.emit('notice', { message: `Couldn't play this track: ${reason}`, kind: 'error', code: 'playback-failed' })
    this.handleMusicEnd(id, songId) // clears state + emits 'ended' so the renderer advances
  }

  /** Natural end of a music track (ffmpeg drained). Ignored if superseded. */
  private handleMusicEnd(id: string, songId: string): void {
    if (id !== this.currentMusicId) return
    const advanced = this.nearEndFired
    this.currentMusicId = null
    this.currentSong = null
    this.nearEndFired = false
    this.musicBuffering = false
    this.emitPlayerStatus('idle')
    if (!advanced) this.emit('ended', songId)
  }

  /** 500ms heartbeat: report music + ambience position, trigger a crossfade near track end. */
  private tick(): void {
    this.tickMusic()
    this.emitAmbienceStatus()
  }

  private tickMusic(): void {
    if (!this.currentMusicId || !this.currentSong) return
    const input = this.mixer.getInput(this.currentMusicId)
    if (!input) return

    // First PCM has flowed → the cold-start buffering window is over.
    if (this.musicBuffering && input.positionSec > 0) this.musicBuffering = false

    const dur = this.currentSong.duration
    if (!this.nearEndFired && dur > 0) {
      const lead = Math.min(this.crossfadeMs / 1000, dur * 0.25)
      if (input.positionSec >= dur - lead) {
        this.nearEndFired = true
        this.emit('ended', this.currentSong.id) // ask the renderer to advance (→ crossfade)
      }
    }
    this.emitPlayerStatus()
  }

  /**
   * Emit each live ambience layer's progress for its card's bar. Loop layers report the
   * mixer input's loop position; random layers report a countdown to the next one-shot
   * (elapsed of the chosen interval). Only emits when at least one layer is live, so an
   * idle mixer stays quiet.
   */
  private emitAmbienceStatus(): void {
    const layers: AmbienceLayerStatus[] = []
    for (const slotId of this.loopSlots) {
      const input = this.mixer.getInput(`amb:${slotId}`)
      if (input) layers.push({ slotId, positionSec: input.positionSec, durationSec: input.song.duration })
    }
    const now = Date.now()
    for (const [slotId, layer] of this.randomLayers) {
      const total = layer.delayMs / 1000
      const remaining = Math.max(0, (layer.nextFireAt - now) / 1000)
      const elapsed = layer.paused ? 0 : Math.max(0, total - remaining)
      layers.push({ slotId, positionSec: elapsed, durationSec: total })
    }
    if (layers.length) this.emit('ambienceStatus', layers)
  }

  private emitPlayerStatus(state?: PlayerStatus['state']): void {
    const pos = this.currentMusicId
      ? (this.mixer?.getInput(this.currentMusicId)?.positionSec ?? 0)
      : 0
    const status: PlayerStatus = {
      state: state ?? this.mapState(),
      songId: this.currentSong?.id,
      positionSec: pos,
      durationSec: this.currentSong?.duration ?? 0,
      volume: this.volume
    }
    this.emit('playerStatus', status)
  }

  private mapState(): PlayerStatus['state'] {
    if (this.musicPaused) return 'paused'
    if (this.musicBuffering && this.currentMusicId) return 'buffering'
    return this.currentMusicId ? 'playing' : 'idle'
  }

  dispose(): void {
    if (this.statusTimer) clearInterval(this.statusTimer)
    for (const slotId of [...this.randomLayers.keys()]) this.clearRandomLayer(slotId)
    this.loopSlots.clear()
    this.disposed = true
    this.clock.end()
    this.player.stop(true)
    this.feed?.end()
    this.mixer.destroy()
    this.heads.dispose()
    void this.disconnect()
  }
}
