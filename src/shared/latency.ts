/**
 * Pad latency probe. With QS_LATENCY_PROBE=1 in the main process (or `globalThis.__QS_LATENCY_PROBE`
 * set in the renderer by the probe driver), `probeMark` prints one line per stage of a pad press:
 *   [probe] <stage> <id> <wall-clock ms>
 * With neither set it does nothing. It never changes any timing.
 */
export type ProbeStage = 'trigger' | 'spawn' | 'byte' | 'mixed' | 'sent' | 'worklet' | 'speaker'

type ProbeGlobal = { __QS_LATENCY_PROBE?: boolean }

/** True when the probe is on. The renderer has no `process`, so it reads the global instead. */
export function probeOn(): boolean {
  if ((globalThis as ProbeGlobal).__QS_LATENCY_PROBE) return true
  return typeof process !== 'undefined' && process.env?.QS_LATENCY_PROBE === '1'
}

/** Print one stage line. `speaker` is extra: the same sample at the output device. `wallMs` overrides the clock (the worklet stage maps its own time). */
export function probeMark(stage: ProbeStage, id: string, wallMs?: number): void {
  if (!probeOn()) return
  console.log(`[probe] ${stage} ${id} ${(wallMs ?? Date.now()).toFixed(1)}`)
}
