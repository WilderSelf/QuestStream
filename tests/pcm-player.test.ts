// The speaker ring (the worklet source in src/renderer/src/pcm-player.ts). The source is a string,
// so the test runs it in node with a stub AudioWorkletProcessor and drives process() by hand.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// pcm-player.ts imports the `@shared` alias, which node cannot resolve. So read the worklet string out of the file.
const file = readFileSync(new URL('../src/renderer/src/pcm-player.ts', import.meta.url), 'utf8')
const WORKLET_SRC = /const WORKLET_SRC = `([\s\S]*?)\n`\n/.exec(file)![1].replace('${DEFAULT_START_MS}', '250')

type Ring = { process(i: unknown[], o: Float32Array[][]): boolean; port: { onmessage: (e: { data: unknown }) => void } }

function makeRing(startMs?: number, trim = false): Ring {
  let ctor: new (o?: unknown) => Ring = null as never
  const stub = class { port = { onmessage: (_e: unknown) => {}, postMessage: (_m: unknown) => {} } }
  new Function('AudioWorkletProcessor', 'registerProcessor', 'currentFrame', WORKLET_SRC)(
    stub, (_n: string, c: typeof ctor) => (ctor = c), 0
  )
  return new ctor(startMs === undefined ? undefined : { processorOptions: { startMs, trim } })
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

// ---- trim (unit P2c). 20 ms = 960 frames = 7.5 blocks of 128. Fill is read from the stats message.
const BLOCKS_500MS = 188
function fillOf(r: Ring & { _count?: number }): number { return (r as unknown as { _count: number })._count / 2 }
/** Feed `frames` per tick and run `blocks` blocks, keeping the fill steady. Returns the left output of every block. */
function run(r: Ring, blocks: number, feedPerBlock: number, wave?: (n: number) => number, start = 0): Float32Array[] {
  const outs: Float32Array[] = []
  let n = start
  for (let b = 0; b < blocks; b++) {
    const f = new Float32Array(feedPerBlock * 2)
    for (let i = 0; i < feedPerBlock; i++) { const v = wave ? wave(n++) : 0.5; f[2 * i] = v; f[2 * i + 1] = v }
    r.port.onmessage({ data: f })
    outs.push(block(r))
  }
  return outs
}
const sine = (n: number) => 0.5 * Math.sin((2 * Math.PI * 440 * n) / 48000)

test('trim: a ring held 60 ms over the target falls to the target', () => {
  const r = makeRing(40, true) // target 1920 frames
  feed(r, 1920 + 2880) // 100 ms queued, 60 ms over
  run(r, 5 * BLOCKS_500MS, 128)
  assert.ok(fillOf(r) <= 1920 && fillOf(r) >= 1920 - 128, `fill ${fillOf(r)}`)
})

test('trim: a ring within 10 ms of the target is left alone', () => {
  const r = makeRing(40, true)
  feed(r, 1920 + 300) // 9 ms over at the block start, under the 10 ms margin
  run(r, 5 * BLOCKS_500MS, 128)
  assert.equal(fillOf(r), 1920 + 300)
})

test('trim: a fill that dips to the target inside the window is left alone', () => {
  const r = makeRing(40, true)
  feed(r, 1920 + 2880)
  for (let w = 0; w < 4; w++) {
    run(r, 100, 128)
    run(r, 20, 0) // a dip: 20 blocks with no feed drains 2560 frames, to under the target
    feed(r, 2560)
  }
  assert.ok(fillOf(r) >= 1920 + 2880 - 128 * 8, `fill ${fillOf(r)}`) // nothing was dropped
})

test('trim: the trim never drops below the target, so no underrun', () => {
  const r = makeRing(40, true)
  feed(r, 1920 + 2880)
  const outs = run(r, 6 * BLOCKS_500MS, 128)
  assert.ok(outs.every(sounding))
  assert.ok(fillOf(r) >= 1920 - 128) // the lowest fill is the target, read at a block start
})

test('trim: the cut makes no step over 0.1 in a sine', () => {
  const r = makeRing(40, true)
  const head = 1920 + 2880 // 100 ms of sine queued first
  const f = new Float32Array(head * 2)
  for (let i = 0; i < head; i++) { f[2 * i] = sine(i); f[2 * i + 1] = sine(i) }
  r.port.onmessage({ data: f })
  const outs = run(r, 6 * BLOCKS_500MS, 128, sine, head)
  const all = Float32Array.from(outs.flatMap((b) => [...b]))
  let worst = 0
  for (let i = 1; i < all.length; i++) worst = Math.max(worst, Math.abs(all[i] - all[i - 1]))
  assert.ok(worst < 0.1, `largest step ${worst}`)
  assert.ok(fillOf(r) < 1920 + 480, 'it trimmed')
})
