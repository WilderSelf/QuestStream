// Silent recording sink. This file imports nothing from the other demo scripts, so that drive.mjs
// can import it without a cycle.
import { execFileSync } from 'node:child_process'

const pactl = (...a) => execFileSync('pactl', a, { encoding: 'utf8' })

const SILENT_SINK = 'qs_rec'

/**
 * Silent recording. Unless `DEMO_SILENT=0`, load a null sink named `qs_rec` (or reuse one that
 * exists), and point `DEMO_SINK` at it so the capture reads `qs_rec.monitor`. Returns
 * `{ sink, env, close }`. `env` holds `PULSE_SINK` for the app. The default sink never changes.
 * `close` unloads the module that this call loaded. It also runs on exit, SIGINT and SIGTERM.
 * With `DEMO_SILENT=0` it loads nothing: `sink` is null and `env` is empty.
 */
export function silentSink() {
  if (process.env.DEMO_SILENT === '0') return { sink: null, env: {}, close() {} }
  const exists = pactl('list', 'short', 'modules').split('\n').some((l) => l.includes(`sink_name=${SILENT_SINK}`))
  let moduleId = null
  if (!exists) {
    moduleId = pactl('load-module', 'module-null-sink', `sink_name=${SILENT_SINK}`,
      'sink_properties=device.description=QuestStream-recording').trim()
  }
  const previous = process.env.DEMO_SINK
  process.env.DEMO_SINK = SILENT_SINK
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    if (previous === undefined) delete process.env.DEMO_SINK
    else process.env.DEMO_SINK = previous
    if (moduleId) {
      try { pactl('unload-module', moduleId) } catch { /* already gone */ }
    }
  }
  process.on('exit', close)
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => { close(); process.exit(sig === 'SIGINT' ? 130 : 143) })
  }
  return { sink: SILENT_SINK, env: { PULSE_SINK: SILENT_SINK }, close }
}
