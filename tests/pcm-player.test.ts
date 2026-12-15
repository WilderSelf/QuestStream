// The speaker ring (the worklet source in src/renderer/src/pcm-player.ts). The source is a string,
// so the test runs it in node with a stub AudioWorkletProcessor and drives process() by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// pcm-player.ts imports the `@shared` alias, which node cannot resolve. So read the worklet string out of the file.
const file = readFileSync(new URL('../src/renderer/src/pcm-player.ts', import.meta.url), 'utf8')
const WORKLET_SRC = /const WORKLET_SRC = `([\s\S]*?)\n`\n/.exec(file)![1].replace('${DEFAULT_START_MS}', '250')

type Ring = { process(i: unknown[], o: Float32Array[][]): boolean; port: { onmessage: (e: { data: unknown }) => void } }

function makeRing(startMs?: number): Ring {
  let ctor: new (o?: unknown) => Ring = null as never
  const stub = class { port = { onmessage: (_e: unknown) => {}, postMessage: (_m: unknown) => {} } }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'currentFrame', WORKLET_SRC)(
    stub, (_n: string, c: typeof ctor) => (ctor = c), 0
  )
  return new ctor(startMs === undefined ? undefined : { processorOptions: { startMs } })
}

const feed = (r: Ring, frames: number) => r.port.onmessage({ data: new Float32Array(frames * 2).fill(0.5) })
/** Run one 128-frame block and return the left channel. */
function block(r: Ring): Float32Array {
  const out = [new Float32Array(128), new Float32Array(128)]
  r.process([], [out])
  return out[0]
}
const sounding = (b: Float32Array) => b.some((x) => x !== 0)

test('the ring stays silent until the start buffer is queued, then plays', () => {
  const r = makeRing(60) // 2880 frames
  feed(r, 2879)
  assert.equal(sounding(block(r)), false)
  feed(r, 1)
  assert.equal(sounding(block(r)), true)
})

test('the default start buffer is 250 ms', () => {
  const r = makeRing()
  feed(r, 11999)
  assert.equal(sounding(block(r)), false)
  feed(r, 1)
  assert.equal(sounding(block(r)), true)
})

test('after an underrun the ring waits for the start buffer again', () => {
  const r = makeRing(60)
  feed(r, 2880)
  while (sounding(block(r))) { /* drain until the ring starves */ }
  feed(r, 2000) // below the 2880 threshold
  assert.equal(sounding(block(r)), false)
  feed(r, 880)
  assert.equal(sounding(block(r)), true)
})
