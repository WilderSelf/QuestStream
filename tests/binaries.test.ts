import { test } from 'node:test'
import assert from 'node:assert/strict'
import { binaryName, binaryCandidates, buildSpawnEnv } from '../src/main/bot/binaries.ts'

test('binaryName adds .exe on win32 only', () => {
  assert.equal(binaryName('yt-dlp', 'win32'), 'yt-dlp.exe')
  assert.equal(binaryName('ffmpeg', 'linux'), 'ffmpeg')
})

test('binaryCandidates on win32 uses .exe and no Unix paths', () => {
  const list = binaryCandidates('ffmpeg', 'C:\\app\\bin', 'C:\\Users\\a', 'win32')
  assert.equal(list.length, 1)
  assert.ok(list[0].endsWith('ffmpeg.exe'))
  assert.ok(!list.some((p) => p.includes('/usr/')))
})

test('binaryCandidates on linux keeps bare names and Unix paths', () => {
  const list = binaryCandidates('ffmpeg', '/app/bin', '/home/a', 'linux')
  assert.deepEqual(list, [
    '/app/bin/ffmpeg',
    '/home/a/.local/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/usr/bin/ffmpeg'
  ])
})

test('buildSpawnEnv joins with the given delimiter', () => {
  assert.equal(buildSpawnEnv({ PATH: '/x' }, ['/a', '/b'], ':').PATH, '/a:/b:/x')
  assert.equal(buildSpawnEnv({ PATH: 'C:\\x' }, ['C:\\a'], ';').PATH, 'C:\\a;C:\\x')
})

test('buildSpawnEnv keeps the value of a Windows `Path` key', () => {
  const env = buildSpawnEnv({ Path: 'C:\\Windows' }, ['C:\\a'], ';')
  assert.equal(env.Path, 'C:\\a;C:\\Windows')
  assert.equal(env.PATH, undefined)
})
