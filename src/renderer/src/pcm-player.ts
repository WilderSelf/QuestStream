/**
 * Plays a 48kHz s16le stereo PCM stream on the host's own speakers. One instance per
 * stream: the local monitor (the bot's live mix) and the preview bus (GM-only audition)
 * each own a PcmPlayer with its own AudioContext, gain, and output device.
 *
 * Plain 1:1 ring buffer — samples are copied straight to the output with NO
 * drift-correction resampling, so playback can't warble. Incoming PCM is fixed
 * 48kHz s16le stereo (Discord's mandatory Opus rate), and the AudioContext is
 * created at 48kHz to MATCH it (see start()); Chromium then statically resamples
 * 48kHz → the hardware rate in its output thread, the same way the OS mixer does.
 * Because context rate == producer rate, the 1:1 copy is correct on every device
 * (not just 48kHz ones). The buffer just absorbs IPC jitter; under/overflow are
 * handled discretely and counted so a real clock drift would still be visible.
 */
import { clamp01 } from '@shared/num'
import { DEFAULT_VOLUME } from '@shared/constants'
import { probeMark, probeOn } from '@shared/latency'

/**
 * Start buffer by player label, in ms of sound queued before the worklet plays. Others use the default.
 * The monitor gets one mixer frame (20 ms) per message, sent as the steady 20 ms clock makes it (unit P2b).
 * 40 ms had zero underruns in three 60 s load runs (`npm run demo:latency -- --load`). 20 ms also had none,
 * but that is one frame of margin, so the value keeps a second frame.
 */
const DEFAULT_START_MS = 250
const START_MS: Record<string, number> = { monitor: 40 }
/**
 * Players that trim the ring back to the start buffer (unit P2c). The start-up burst leaves a fill of
 * 33-95 ms against the 40 ms target, and that spread is the run-to-run latency. The preview keeps its fill.
 */
const TRIM_LABELS = new Set(['monitor'])

/** Interleaved stereo sample count for a start buffer of `ms` at 48 kHz. */
export function primeSamples(ms: number): number {
  return Math.floor((ms / 1000) * 48000) * 2
}

export const WORKLET_SRC = `
class PCMRing extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const ms = (options && options.processorOptions && options.processorOptions.startMs) || ${DEFAULT_START_MS}
    this._cap = 48000 * 8 * 2                  // 8s capacity, interleaved stereo
    this._buf = new Float32Array(this._cap)
    this._r = 0                                 // read index (interleaved)
    this._w = 0                                 // write index (interleaved)
    this._count = 0                             // interleaved samples queued
    this._prime = Math.floor((ms / 1000) * 48000) * 2 // start after startMs buffered (also after an underrun)
    this._primed = false
    // Trim (unit P2c): over each 500 ms window (188 blocks) track the lowest fill. The fill rises by one 20 ms frame
    // when a message arrives, so the lowest fill is about one frame under the fill a listener hears. If the lowest
    // fill is over the target by more than 10 ms (960 samples), jump the read point ahead by the excess, so the lowest fill falls to the target.
    // The old read point fades out over 5 ms (240 frames), so the cut makes no click and cannot cause an underrun.
    this._trim = !!(options && options.processorOptions && options.processorOptions.trim)
    this._minCount = Infinity
    this._win = 0
    this._ro = 0                                // old read index, kept during a fade
    this._fade = 0                              // frames of fade left
    this._trims = 0
    this._underruns = 0
    this._overflows = 0
    this._proc = 0
    this._written = 0                           // probe: interleaved samples ever queued
    this._probeAt = -1                          // probe: queue index of the first pad sample
    this.port.onmessage = (e) => {
      const d = e.data
      if (!(d instanceof Float32Array)) { this._probeAt = d.probeAt; return } // probe marker
      this._written += d.length
      const cap = this._cap, buf = this._buf
      for (let i = 0; i < d.length; i++) {
        buf[this._w] = d[i]
        if (++this._w === cap) this._w = 0
        if (this._count < cap) this._count++
        else { if (++this._r === cap) this._r = 0; this._overflows++ } // overwrite oldest
      }
    }
  }
  process(_inputs, outputs) {
    const out = outputs[0]
    const ch0 = out[0]
    const ch1 = out[1] || out[0]
    const frames = ch0.length
    if (++this._proc >= 375) {
      this._proc = 0
      this.port.postMessage({ stats: { fillMs: Math.round((this._count / 2 / 48000) * 1000), trims: this._trims, underruns: this._underruns, overflows: this._overflows } })
    }
    if (!this._primed) {
      if (this._count < this._prime) { ch0.fill(0); ch1.fill(0); return true }
      this._primed = true
    }
    if (this._probeAt >= 0) {                   // probe: report when the marked sample is read
      const readTotal = this._written - this._count
      if (this._probeAt < readTotal + frames * 2) {
        const off = Math.max(0, (this._probeAt - readTotal) >> 1)
        this.port.postMessage({ probe: { frame: currentFrame + off } })
        this._probeAt = -1
      }
    }
    const cap = this._cap, buf = this._buf
    if (this._trim) {
      if (this._count < this._minCount) this._minCount = this._count
      if (++this._win >= 188) {
        const extra = this._minCount - this._prime
        if (extra > 960 && this._fade === 0) {
          this._ro = this._r
          this._r = (this._r + extra) % cap
          this._count -= extra
          this._fade = 240
          this._trims++
        }
        this._win = 0
        this._minCount = Infinity
      }
    }
    for (let i = 0; i < frames; i++) {
      if (this._count < 2) {                    // underrun → silence, re-prime
        for (; i < frames; i++) { ch0[i] = 0; ch1[i] = 0 }
        this._underruns++
        this._primed = false
        this._fade = 0
        this._minCount = Infinity
        this._win = 0
        return true
      }
      let l = buf[this._r], r = buf[this._r + 1]
      if (this._fade > 0) {
        const t = 1 - this._fade / 240
        l = buf[this._ro] * (1 - t) + l * t
        r = buf[this._ro + 1] * (1 - t) + r * t
        this._ro += 2; if (this._ro === cap) this._ro = 0
        this._fade--
      }
      ch0[i] = l; ch1[i] = r
      this._r += 2; if (this._r === cap) this._r = 0
      this._count -= 2
    }
    return true
  }
}
registerProcessor('pcm-ring', PCMRing)
`

/** AudioContext.setSinkId is shipping in Electron's Chromium but not yet in the TS DOM lib. */
type SinkCapableContext = AudioContext & { setSinkId?: (id: string) => Promise<void> }

export class PcmPlayer {
  private ctx: AudioContext | null = null
  private node: AudioWorkletNode | null = null
  private gain: GainNode | null = null
  private localVolume = DEFAULT_VOLUME // independent volume for THIS local path (NOT the Discord send level)
  private sinkId = '' // chosen output device ('' = system default)
  private starting = false
  // Latency probe state (only used when probeOn()).
  private probeWritten = 0 // interleaved samples sent to the worklet so far
  private probeQuiet = 0 // interleaved samples in a row below the pad threshold
  private probeSeq = 0

  /** `label` only prefixes console diagnostics (e.g. '[monitor]', '[preview]'). */
  constructor(private readonly label: string) {}

  async start(): Promise<void> {
    if (this.ctx || this.starting) return
    this.starting = true
    try {
      // Force the context to the producer rate (48 kHz). The worklet copies PCM 1:1
      // with NO resampling, so it is only correct when context rate == producer rate.
      // Requesting 48000 makes that true on EVERY device: Chromium inserts a static
      // sample-rate converter to the hardware rate in its output thread (the same path
      // the OS mixer uses) — a fixed ratio, NOT the forbidden drift-feedback loop.
      // See HANDOFF §5.4 / gotcha #3 for why this is safe and distinct from warble.
      const ctx = new AudioContext({ sampleRate: 48000 })
      // 48000 is honoured in practice (it's the common hardware rate and Chromium's
      // preferred). If a device ever refuses it, the 1:1 copy would mis-pitch — warn
      // loudly rather than fail silently. (Fallback if it ever fires: resample
      // 48k → ctx.sampleRate in the worklet via libsamplerate-js — see HANDOFF.)
      if (ctx.sampleRate !== 48000) {
        console.warn(
          `[${this.label}] AudioContext came back at ${ctx.sampleRate}Hz, not 48000 — local output ` +
            `will be wrong-pitched. Needs the worklet-resampler fallback (HANDOFF §5.4).`
        )
      } else {
        console.log(`[${this.label}] AudioContext @ 48000Hz (platform resamples to the device)`)
      }
      const blob = new Blob([WORKLET_SRC], { type: 'application/javascript' })
      const url = URL.createObjectURL(blob)
      await ctx.audioWorklet.addModule(url)
      URL.revokeObjectURL(url)

      const node = new AudioWorkletNode(ctx, 'pcm-ring', {
        outputChannelCount: [2],
        processorOptions: { startMs: START_MS[this.label] ?? DEFAULT_START_MS, trim: TRIM_LABELS.has(this.label) }
      })
      // Master volume for local output lives here: the worklet stays a 1:1 copy, and a
      // GainNode scales the whole mix before the speakers. (The Discord path applies the
      // same master volume via the AudioResource; the monitor taps the mix before that,
      // so without this node the master slider had no effect on local playback.)
      const gain = new GainNode(ctx, { gain: this.localVolume })
      node.connect(gain)
      gain.connect(ctx.destination)
      this.gain = gain
      // Warn only if the buffer actually starves/overflows (real clock drift).
      let lastBad = 0
      node.port.onmessage = (e) => {
        if (e.data?.probe) this.probeWorklet(ctx, e.data.probe.frame)
        const s = e.data?.stats
        if (!s) return
        if (probeOn()) (globalThis as { __QS_PROBE_STATS?: unknown }).__QS_PROBE_STATS = { label: this.label, ...s }
        const bad = s.underruns + s.overflows
        if (bad > lastBad) {
          console.warn(`[${this.label}] glitch — buffer=${s.fillMs}ms underruns=${s.underruns} overflows=${s.overflows}`)
          lastBad = bad
        }
      }
      this.ctx = ctx
      this.node = node
      await ctx.resume()
      // Re-target the chosen output device on (re)start. The monitor stops/starts on every
      // Discord join/leave, so a device picked once must be re-applied each time.
      if (this.sinkId) await this.applySink(ctx)
    } catch (err) {
      console.error(`[${this.label}] failed to start:`, err)
    } finally {
      this.starting = false
    }
  }

  stop(): void {
    this.node?.disconnect()
    this.gain?.disconnect()
    void this.ctx?.close()
    this.ctx = null
    this.node = null
    this.gain = null
  }

  /** Volume for local playback (0..1), independent of the Discord send level. Ramped to avoid zipper noise. */
  setVolume(v: number): void {
    this.localVolume = clamp01(v)
    if (this.gain && this.ctx) {
      this.gain.gain.setTargetAtTime(this.localVolume, this.ctx.currentTime, 0.015)
    }
  }

  /**
   * Choose which output device this player plays to ('' = system default).
   * Applied immediately if running, and re-applied on the next start(). deviceId strings
   * can rotate across reboots/unplugs, so a stale id just falls back to default (the catch).
   */
  async setSinkId(deviceId: string): Promise<void> {
    this.sinkId = deviceId || ''
    if (this.ctx) await this.applySink(this.ctx)
  }

  private async applySink(ctx: AudioContext): Promise<void> {
    const c = ctx as SinkCapableContext
    if (typeof c.setSinkId !== 'function') return
    try {
      await c.setSinkId(this.sinkId)
    } catch (err) {
      console.warn(`[${this.label}] setSinkId failed (device gone?) — falling back to default:`, err)
    }
  }

  feed(bytes: Uint8Array): void {
    const ctx = this.ctx
    if (!ctx || !this.node) return
    // CRITICAL: only push while the context is actually running. A suspended
    // context (autoplay policy, before a gesture) doesn't consume frames, so
    // accumulating here builds a multi-second backlog → startup delay + long tail.
    if (ctx.state !== 'running') {
      void ctx.resume()
      return
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const n = bytes.byteLength >> 1 // int16 sample count
    const f = new Float32Array(n)
    for (let i = 0; i < n; i++) f[i] = view.getInt16(i * 2, true) / 32768
    if (probeOn()) this.probeScan(f)
    this.node.port.postMessage(f, [f.buffer])
    this.probeWritten += n
  }

  /** Probe: find the first sound after at least 0.5 s of quiet and tell the worklet to report it. */
  private probeScan(f: Float32Array): void {
    for (let i = 0; i < f.length; i++) {
      if (Math.abs(f[i]) > 0.001) {
        if (this.probeQuiet >= 48000) {
          this.node?.port.postMessage({ probeAt: this.probeWritten + i })
        }
        this.probeQuiet = 0
      } else this.probeQuiet++
    }
  }

  /** Probe: map the worklet's sample time to wall-clock ms. The output timestamp pairs a context time with a clock time. */
  private probeWorklet(ctx: AudioContext, frame: number): void {
    const ts = ctx.getOutputTimestamp()
    const speakerMs = performance.timeOrigin + (ts.performanceTime ?? 0) + (frame / ctx.sampleRate - (ts.contextTime ?? 0)) * 1000
    const id = `pad:${++this.probeSeq}`
    const outMs = ctx.outputLatency * 1000
    probeMark('worklet', id, speakerMs - outMs)
    probeMark('speaker', id, speakerMs)
    console.log(`[probe] latency ${id} output=${outMs.toFixed(1)} base=${(ctx.baseLatency * 1000).toFixed(1)}`)
  }
}
