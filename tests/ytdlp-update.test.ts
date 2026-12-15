import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  isNewerVersion,
  parseTagFromUrl,
  decide,
  updateYtDlpSingleFlight,
  trackYtDlpChild,
  ytDlpBusy
} from '../src/main/bot/updater.ts'
import { IPC, EVENT_CHANNELS } from '../src/shared/ipc.ts'
import { registerLibraryIpc } from '../src/main/ipc/library.ts'
import type { IpcContext } from '../src/main/ipc/context.ts'
import { EventEmitter } from 'node:events'

test('isNewerVersion compares numerically per dot segment', () => {
  assert.equal(isNewerVersion('2026.12.12.1', '2026.12.12'), true)
  assert.equal(isNewerVersion('2026.12.12', '2026.06.09'), true)
  assert.equal(isNewerVersion('2026.06.09', '2026.12.12'), false)
  assert.equal(isNewerVersion('2026.12.12', '2026.12.12'), false)
  // a string compare would call "9" greater than "10"
  assert.equal(isNewerVersion('2026.10.1', '2026.9.1'), true)
})

test('parseTagFromUrl reads the tag and rejects other URLs', () => {
  assert.equal(parseTagFromUrl('https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12'), '2026.12.12')
  assert.equal(parseTagFromUrl('https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12.1/'), '2026.12.12.1')
  assert.equal(parseTagFromUrl('https://github.com/yt-dlp/yt-dlp/releases/latest'), null)
  assert.equal(parseTagFromUrl('https://example.com/login'), null)
  assert.equal(parseTagFromUrl(''), null)
})

test('decide returns silent-update, prompt or none', () => {
  assert.equal(decide(true, '2026.06.09', '2026.12.12', false), 'silent-update')
  assert.equal(decide(undefined, '2026.06.09', '2026.12.12', false), 'prompt')
  assert.equal(decide(false, '2026.06.09', '2026.12.12', false), 'prompt')
  assert.equal(decide(true, '2026.12.12', '2026.12.12', false), 'none')
  assert.equal(decide(false, '2026.12.12.1', '2026.12.12', false), 'none')
  assert.equal(decide(undefined, undefined, '2026.12.12', false), 'prompt')
})

test('decide returns none after a dismissal', () => {
  assert.equal(decide(undefined, '2026.06.09', '2026.12.12', true), 'none')
  assert.equal(decide(false, '2026.06.09', '2026.12.12', true), 'none')
})

test('single-flight shares one update between concurrent callers', async () => {
  let runs = 0
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const run = async (): Promise<{ ok: boolean; version: string }> => {
    runs++
    await gate
    return { ok: true, version: '1' }
  }
  const a = updateYtDlpSingleFlight('/x', run)
  const b = updateYtDlpSingleFlight('/x', run)
  release()
  assert.deepEqual(await a, await b)
  assert.equal(runs, 1)
  await updateYtDlpSingleFlight('/x', run) // a later call starts a new run
  assert.equal(runs, 2)
})

test('ytDlpBusy is true while a tracked child runs', () => {
  const child = new EventEmitter()
  assert.equal(ytDlpBusy(), false)
  trackYtDlpChild(child as never)
  assert.equal(ytDlpBusy(), true)
  child.emit('close', 0)
  child.emit('close', 0) // a second event must not drive the count negative
  assert.equal(ytDlpBusy(), false)
})

test('the ytdlp status channel is an event and the control channels are handled', () => {
  assert.ok(EVENT_CHANNELS.includes(IPC.ytdlpStatus))
  for (const c of [IPC.ytdlpGet, IPC.ytdlpCheck, IPC.ytdlpSetAuto, IPC.ytdlpDismiss]) {
    assert.ok(!EVENT_CHANNELS.includes(c))
  }
})

test('registering the library IPC starts no timer and makes no network call', () => {
  const realSetTimeout = globalThis.setTimeout
  const realSetInterval = globalThis.setInterval
  const realFetch = globalThis.fetch
  let timers = 0
  let fetches = 0
  globalThis.setTimeout = ((...a: Parameters<typeof setTimeout>) => (timers++, realSetTimeout(...a))) as typeof setTimeout
  globalThis.setInterval = ((...a: Parameters<typeof setInterval>) => (timers++, realSetInterval(...a))) as typeof setInterval
  globalThis.fetch = (() => (fetches++, Promise.reject(new Error('no network in test')))) as typeof fetch
  try {
    const ctx = {
      store: {},
      bot: {},
      config: {},
      mediaDir: '/tmp/quest-stub',
      userData: '/tmp/quest-stub',
      appVersion: '0.0.0-test',
      getWindow: () => null,
      send: () => {},
      broadcastLibrary: () => {},
      handle: () => {},
      on: () => {},
      openDialog: async () => ({ canceled: true, filePaths: [] }),
      saveDialog: async () => ({ canceled: true })
    } as unknown as IpcContext
    registerLibraryIpc(ctx)
  } finally {
    globalThis.setTimeout = realSetTimeout
    globalThis.setInterval = realSetInterval
    globalThis.fetch = realFetch
  }
  assert.equal(timers, 0, 'registerLibraryIpc must not start timers')
  assert.equal(fetches, 0, 'registerLibraryIpc must not call the network')
})
