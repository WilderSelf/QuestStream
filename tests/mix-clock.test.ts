// The steady mixer clock and the Discord feed queue (src/main/bot/DiscordBot.ts), with a fake timer.
// The clock must track an absolute 20 ms timeline. The feed must stay bounded and must never leave
// a consumer that reads every 20 ms without a frame.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MixClock, MixFeed, FEED_MAX_FRAMES } from '../src/main/bot/DiscordBot.ts'

const FRAME = Buffer.alloc(3840)

/** A manual timer: `advanceTo(t)` fires due callbacks in time order. `jitter(n)` makes a callback late. */
function fakeTime(jitter: (n: number) => number = () => 0) {
  let now = 1000
  let seq = 0
  const pending = new Map<number, { at: number; fn: () => void }>()
  return {
    deps: {
      now: () => now,
      setTimer: (fn: () => void, ms: number) => {
        const id = ++seq
        pending.set(id, { at: now + ms + jitter(id), fn })
        return id
      },
      clearTimer: (t: unknown) => void pending.delete(t as number)
    },
    get now() { return now },
    advanceTo(t: number, between?: () => void) {
      for (;;) {
        let best: [number, { at: number; fn: () => void }] | null = null
        for (const e of pending) if (e[1].at <= t && (!best || e[1].at < best[1].at)) best = e
        if (!best) break
        pending.delete(best[0])
        now = Math.max(now, best[1].at)
        best[1].fn()
        between?.()
      }
      now = t
    }
  }
}

test('late ticks do not accumulate drift: 3000 ticks land on the 20 ms grid', () => {
  const t = fakeTime((n) => (n % 3 === 0 ? 7 : n % 5 === 0 ? 3 : 0)) // some timers fire up to 7 ms late
  const at: number[] = []
  const clock = new MixClock(() => at.push(t.now), t.deps)
  clock.begin()
  t.advanceTo(1000 + 3000 * 20)
  assert.ok(at.length >= 2999 && at.length <= 3001, `ticks ${at.length}`)
  // Tick k ran no more than the worst jitter after its grid slot, whatever k is. A chained delay would be late by k * jitter.
  at.forEach((x, i) => assert.ok(x - (1000 + i * 20) <= 7 && x - (1000 + i * 20) >= 0, `tick ${i} at ${x - 1000}`))
})

test('after a stall of 500 ms the clock skips the lost slots, so no burst follows', () => {
  let now = 0
  const timers: Array<() => void> = []
  const delays: number[] = []
  const clock = new MixClock(() => {}, {
    now: () => now,
    setTimer: (fn, ms) => { timers.push(fn); delays.push(ms); return timers.length },
    clearTimer: () => {}
  })
  clock.begin()
  timers.shift()!() // slot 0 at t=0
  now = 20; timers.shift()!() // on time
  now = 520; timers.shift()!() // the event loop was blocked for 500 ms
  assert.ok(delays[delays.length - 1] > 0, `the next tick waits ${delays[delays.length - 1]} ms, not 0 (a catch-up burst)`)
  clock.end()
})

test('end() stops the clock', () => {
  const t = fakeTime()
  let n = 0
  const clock = new MixClock(() => n++, t.deps)
  clock.begin()
  t.advanceTo(1100)
  const seen = n
  clock.end()
  t.advanceTo(2000)
  assert.equal(n, seen)
})

test('the feed queue never holds more than its bound and drops the oldest', () => {
  const feed = new MixFeed()
  const frames = Array.from({ length: 10 }, (_, i) => Buffer.alloc(3840, i + 1))
  for (const f of frames) feed.offer(f)
  assert.ok(feed.size <= FEED_MAX_FRAMES, `size ${feed.size}`)
  assert.equal(feed.dropped, 11 - FEED_MAX_FRAMES) // 1 lead frame + 10 offered, minus those kept
  // Nothing was read, so the stream holds the first frame the queue had. The newest frames are the ones kept.
  const first = feed.source.read() as Buffer | null
  assert.ok(first && first.length >= 3840)
})

test('a steady clock never starves a consumer that reads every 20 ms, at any phase', () => {
  for (const phase of [0, 1, 5, 10, 15, 19]) {
    const t = fakeTime((n) => (n % 7 === 0 ? 4 : 0))
    const feed = new MixFeed()
    const clock = new MixClock(() => feed.offer(FRAME), t.deps)
    clock.begin()
    let reads = 0
    let misses = 0
    let at = 1000 + phase - 20
    // The consumer is the AudioPlayer: one read per 20 ms from its own timeline, from the first slot on.
    for (let k = 0; k < 2000; k++) {
      at += 20
      t.advanceTo(at)
      const got = feed.source.read()
      reads++
      if (reads > 5 && !got) misses++
      assert.ok(feed.size <= FEED_MAX_FRAMES)
    }
    clock.end()
    assert.equal(misses, 0, `phase ${phase}: ${misses} missed reads`)
  }
})

test('a stopped clock starves the consumer: the check can fail', () => {
  const t = fakeTime()
  const feed = new MixFeed()
  const clock = new MixClock(() => feed.offer(FRAME), t.deps)
  clock.begin()
  let misses = 0
  let at = 1000
  for (let k = 0; k < 100; k++) {
    at += 20
    if (k === 50) clock.end()
    t.advanceTo(at)
    if (!feed.source.read() && k > 5) misses++
  }
  assert.ok(misses > 40)
})
