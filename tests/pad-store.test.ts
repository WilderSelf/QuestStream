// Pad store (unit P3b): a soundboard link is stored in the media folder, plays from that copy,
// keeps its link, and never puts a local path in a .questpack.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { PadStore, wantsStoredCopy, playableSong, downloadPad, padDownloadArgs, MAX_STORE_SEC } from '../src/main/library/pad-store.ts'
import { setDownloadedYtDlp } from '../src/main/bot/binaries.ts'
import { LibraryStore } from '../src/main/library/store.ts'
import { buildScenePack, buildPlaylistPack } from '../src/main/library/packs.ts'
import { sweepMediaTemp } from '../src/main/library/media.ts'
import type { Song } from '../src/shared/types.ts'

const dirs: string[] = []
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'qs-padstore-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  setDownloadedYtDlp(null)
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const link = (id: string, over: Partial<Song> = {}): Song => ({
  id, albumId: '', artistId: '', title: id, url: `https://www.youtube.com/watch?v=${id}`, videoId: id,
  duration: 5, tags: [], addedAt: 0, sourceType: 'youtube', ...over
})

test('only a short link without a copy is stored', () => {
  assert.equal(wantsStoredCopy(link('a')), true)
  assert.equal(wantsStoredCopy(link('a', { duration: 0 })), true) // unknown length: the size cap decides
  assert.equal(wantsStoredCopy(link('a', { duration: MAX_STORE_SEC + 1 })), false)
  assert.equal(wantsStoredCopy(link('a', { localCopy: '/m/x.webm' })), false)
  assert.equal(wantsStoredCopy(link('a', { sourceType: 'local', url: '/m/x.mp3' })), false)
})

test('playableSong uses the stored copy, and the link when the copy is missing or outside the media folder', () => {
  const media = tmp()
  const file = join(media, 'abc.webm')
  writeFileSync(file, 'x')
  const song = link('a', { localCopy: file })
  const p = playableSong(media, song)
  assert.equal(p.sourceType, 'local')
  assert.equal(p.url, file)
  assert.equal(p.id, song.id)
  assert.equal(song.url, 'https://www.youtube.com/watch?v=a') // the library item is not changed
  assert.equal(playableSong(media, link('a', { localCopy: join(media, 'gone.webm') })).url, song.url)
  assert.equal(playableSong(media, link('a', { localCopy: '/etc/passwd' })).sourceType, 'youtube')
  assert.equal(playableSong(media, link('a')).sourceType, 'youtube')
})

/** A PadStore on fake downloads. `songs` is the live library. */
function rig(download: (dir: string, url: string) => Promise<string>, concurrency = 2) {
  const media = tmp()
  const songs = new Map<string, Song>()
  const log = { fails: [] as string[], stored: [] as string[] }
  const store = new PadStore({
    mediaDir: media,
    getSong: (id) => songs.get(id),
    setCopy: (id, path) => { const s = songs.get(id); if (s) s.localCopy = path },
    onFail: (s) => log.fails.push(s.id),
    onStored: (s) => log.stored.push(s.id),
    download: (dir, url) => download(dir, url),
    concurrency
  })
  const add = (s: Song): Song => { songs.set(s.id, s); return s }
  return { media, songs, store, log, add }
}

test('a stored copy is recorded and the link is kept', async () => {
  const r = rig(async (dir) => { const p = join(dir, 'h.webm'); writeFileSync(p, 'x'); return p })
  const s = r.add(link('a'))
  r.store.request(s)
  await r.store.idle()
  assert.equal(s.localCopy, join(r.media, 'h.webm'))
  assert.equal(s.url, 'https://www.youtube.com/watch?v=a')
  assert.equal(s.sourceType, 'youtube')
  assert.deepEqual(r.log.stored, ['a'])
})

test('a failed download leaves a streaming link, gives one notice, and is not tried again', async () => {
  let calls = 0
  const r = rig(async () => { calls++; throw new Error('boom') })
  const a = r.add(link('a'))
  const b = r.add(link('b'))
  r.store.request(a)
  r.store.request(b)
  await r.store.idle()
  r.store.request(a) // no retry loop
  await r.store.idle()
  assert.equal(calls, 2)
  assert.deepEqual(r.log.fails, ['a']) // one notice for the session
  assert.equal(a.localCopy, undefined)
  assert.equal(playableSong(r.media, a), a)
})

test('requests for one song queue once, and downloads respect the concurrency', async () => {
  let live = 0
  let peak = 0
  let calls = 0
  const r = rig(async (dir) => {
    calls++; live++; peak = Math.max(peak, live)
    await new Promise((x) => setTimeout(x, 10))
    live--
    return join(dir, `f${calls}.webm`)
  }, 2)
  const songs = ['a', 'b', 'c', 'd'].map((id) => r.add(link(id)))
  for (const s of songs) { r.store.request(s); r.store.request(s) }
  await r.store.idle()
  assert.equal(calls, 4)
  assert.equal(peak, 2)
})

test('a song deleted during its download leaves no file', async () => {
  const r = rig(async (dir) => { const p = join(dir, 'h.webm'); writeFileSync(p, 'x'); r.songs.delete('a'); return p })
  r.store.request(r.add(link('a')))
  await r.store.idle()
  assert.deepEqual(readdirSync(r.media), [])
})

test('deleting a song removes its copy, unless another song uses the same file', () => {
  const r = rig(async () => '')
  const p = join(r.media, 'h.webm')
  writeFileSync(p, 'x')
  r.store.remove(link('a', { localCopy: p }), () => true)
  assert.equal(existsSync(p), true)
  r.store.remove(link('a', { localCopy: p }), () => false)
  assert.equal(existsSync(p), false)
  const outside = join(tmp(), 'keep.webm')
  writeFileSync(outside, 'x')
  r.store.remove(link('a', { localCopy: outside }), () => false) // never outside the media folder
  assert.equal(existsSync(outside), true)
})

test('downloadPad stores the file under its sha1 and leaves no temp file', async () => {
  const bin = tmp()
  const fake = join(bin, 'yt-dlp')
  // Writes "audio" to the -o template with %(ext)s = webm, plus a .part file like a real run leaves.
  writeFileSync(fake, '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\nf=$(echo "$out" | sed "s/%(ext)s/webm/")\nprintf audio > "$f"\nprintf junk > "$f.part"\n')
  chmodSync(fake, 0o755)
  setDownloadedYtDlp(fake)
  const media = join(tmp(), 'media')
  const path = await downloadPad(media, 'https://example.com/a')
  const sha = createHash('sha1').update('audio').digest('hex')
  assert.equal(path, join(media, `${sha}.webm`))
  assert.deepEqual(readdirSync(media), [`${sha}.webm`])
  assert.equal(await downloadPad(media, 'https://example.com/a'), path) // same bytes: same file
  assert.deepEqual(readdirSync(media), [`${sha}.webm`])
})

test('downloadPad fails when yt-dlp exits non-zero or writes nothing', async () => {
  const bin = tmp()
  const fake = join(bin, 'yt-dlp')
  chmodSync(bin, 0o755)
  writeFileSync(fake, '#!/bin/sh\necho "ERROR: nope" >&2\nexit 1\n')
  chmodSync(fake, 0o755)
  setDownloadedYtDlp(fake)
  const media = join(tmp(), 'media')
  await assert.rejects(downloadPad(media, 'https://example.com/a'), /nope/)
  writeFileSync(fake, '#!/bin/sh\nexit 0\n')
  await assert.rejects(downloadPad(media, 'https://example.com/a'), /wrote no file/)
  assert.deepEqual(readdirSync(media), [])
})

test('the download uses a flag-safe URL, a size cap and no playlist', () => {
  const a = padDownloadArgs('https://example.com/a', '/m/.import-x.%(ext)s')
  assert.equal(a[a.length - 2], '--')
  assert.equal(a[a.length - 1], 'https://example.com/a')
  assert.ok(a.includes('--max-filesize') && a.includes('--no-playlist'))
})

test('a .questpack holds the link, never the stored path', () => {
  const dir = tmp()
  const store = new LibraryStore(join(dir, 'library.json'))
  const stored = join(dir, 'media', 'deadbeef.webm')
  const s = store.addSong({ videoId: 'v1', url: 'https://www.youtube.com/watch?v=v1', title: 'Door', artistName: 'A', albumTitle: 'B', duration: 3, kind: 'sfx' })
  store.view().songs.find((x) => x.id === s.id)!.localCopy = stored
  const sb = store.addSoundboardItem(s.id)
  const scene = store.saveScene({ name: 'S', songIds: [s.id], musicVolume: 1, currentIndex: 0, ambience: [], pads: [{ songId: s.id, hotkey: '1' }] })
  const pl = store.savePlaylist('P', [s.id])
  for (const pack of [buildScenePack(store.snapshot(), scene.id), buildPlaylistPack(store.snapshot(), pl.id)]) {
    const text = JSON.stringify(pack)
    assert.ok(!text.includes(stored), 'the pack holds a local path')
    assert.ok(!text.includes('localCopy'))
    assert.equal(pack!.songs[0].url, 'https://www.youtube.com/watch?v=v1')
  }
  assert.ok(sb.id)
})

test('the startup sweep removes a pad download cut short, and keeps stored files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'qs-sweep-'))
  writeFileSync(join(dir, '.import-1234.webm.part'), 'x')
  writeFileSync(join(dir, '.import-5678.tmp'), 'x')
  writeFileSync(join(dir, 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3.webm'), 'x')
  sweepMediaTemp(dir)
  assert.deepEqual(readdirSync(dir), ['a94a8fe5ccb19ba61c4c0873d391e987982fbbd3.webm'])
  rmSync(dir, { recursive: true, force: true })
})
