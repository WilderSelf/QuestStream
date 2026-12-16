// Mock of the Electron preload bridge (window.api) for browser-only visual review.
// Seeds a realistic library so the faceted browser, soundboard, scenes and playlists populate.
// Every IPC method resolves to a sane default; every subscription is a no-op unsubscribe.
;(function () {
  const now = 1_700_000_000_000
  const song = (id, artistId, albumId, title, kind, tags, duration) => ({
    id,
    artistId,
    albumId,
    title,
    url: 'https://example.com/' + id,
    videoId: id,
    duration,
    tags,
    addedAt: now,
    sourceType: 'youtube',
    kind
  })

  const artists = [
    { id: 'ar1', name: 'Adventurer’s Guild' },
    { id: 'ar2', name: 'Ambient Forge' },
    { id: 'ar3', name: 'Foley Works' }
  ]
  const albums = [
    { id: 'al1', artistId: 'ar1', title: 'Campaign Themes Vol. I' },
    { id: 'al2', artistId: 'ar1', title: 'Battle & Boss' },
    { id: 'al3', artistId: 'ar2', title: 'Places & Weather' },
    { id: 'al4', artistId: 'ar3', title: 'One-Shots' }
  ]
  const songs = [
    song('s1', 'ar1', 'al1', 'The Sleeping Dragon Inn', 'track', ['genre:fantasy', 'activity:social', 'mood:peace'], 213),
    song('s2', 'ar1', 'al1', 'Crossroads at Dusk', 'track', ['genre:fantasy', 'activity:travel', 'mood:mysterious'], 188),
    song('s3', 'ar1', 'al2', 'The Lich Awakens', 'track', ['genre:fantasy', 'activity:boss', 'mood:epic'], 247),
    song('s4', 'ar1', 'al2', 'Steel & Thunder', 'track', ['genre:fantasy', 'activity:combat', 'mood:tense'], 201),
    song('s5', 'ar1', 'al1', 'Neon Rain Bazaar', 'track', ['genre:cyberpunk', 'activity:shopping', 'mood:whimsical'], 175),
    song('s6', 'ar1', 'al2', 'Last Stand', 'track', ['genre:fantasy', 'activity:combat', 'mood:triumphant'], 220),
    song('a1', 'ar2', 'al3', 'Tavern Crowd', 'ambience', ['location:tavern', 'weather:crowd'], 600),
    song('a2', 'ar2', 'al3', 'Forest Night', 'ambience', ['location:woods', 'weather:night'], 600),
    song('a3', 'ar2', 'al3', 'Heavy Rain', 'ambience', ['location:town', 'weather:rain'], 600),
    song('a4', 'ar2', 'al3', 'Dripping Cavern', 'ambience', ['location:cave', 'weather:water'], 600),
    song('x1', 'ar3', 'al4', 'Sword Clash', 'sfx', ['category:combat'], 3),
    song('x2', 'ar3', 'al4', 'Fireball', 'sfx', ['category:magic'], 4),
    song('x3', 'ar3', 'al4', 'Wooden Door', 'sfx', ['category:door'], 2),
    song('x4', 'ar3', 'al4', 'Dramatic Sting', 'sfx', ['category:sting'], 5),
    // Untagged arrivals so the workbench inbox + triage flows have real fodder.
    song('u1', 'ar1', 'al1', 'March of the Iron Legion', 'track', [], 214),
    song('u2', 'ar2', 'al3', 'Whispering Crypt', 'ambience', [], 187)
  ]
  const playlists = [
    { id: 'p1', name: 'Tavern Night', songIds: ['s1', 's5'], createdAt: now, updatedAt: now },
    { id: 'p2', name: 'Final Boss', songIds: ['s3', 's6', 's4'], createdAt: now, updatedAt: now }
  ]
  const scenes = [
    {
      id: 'sc1',
      name: 'Ambush on the Road',
      songIds: ['s4', 's6'],
      musicVolume: 0.8,
      currentIndex: 0,
      ambience: [{ songId: 'a2', volume: 0.5, playing: true }],
      note: 'Bandits spring from the treeline — hit the sting when the leader appears.',
      pads: [{ songId: 'x4', hotkey: '3', gain: 0.9, duckUnderMusic: true }],
      crossfadeMs: 4000,
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'sc2',
      name: 'Quiet Tavern',
      songIds: ['s1'],
      musicVolume: 0.6,
      currentIndex: 0,
      ambience: [{ songId: 'a1', volume: 0.7, playing: true }],
      createdAt: now,
      updatedAt: now
    }
  ]
  const soundboard = [
    { id: 'sb1', songId: 'x1', hotkey: '1', duckUnderMusic: false },
    { id: 'sb2', songId: 'x2', hotkey: '2', duckUnderMusic: true },
    { id: 'sb3', songId: 'x3', hotkey: 'd', duckUnderMusic: false }
  ]

  const library = { artists, albums, songs, playlists, scenes, soundboard }

  const ok = () => Promise.resolve({ ok: true })
  const noop = () => () => {}

  window.api = {
    library: {
      get: () => Promise.resolve(library),
      addUrl: ok,
      addFilePaths: () => Promise.resolve({ ok: true, added: 0 }),
      addDroppedFiles: () => Promise.resolve({ ok: true, added: 0 }),
      retagMany: ok,
      addFiles: () => Promise.resolve({ ok: true, added: 0 }),
      setEffect: ok,
      retag: ok,
      deleteSong: ok,
      onChanged: noop,
      // Seed a little arriving-table history so the import workbench screenshots
      // show every row state (in progress / done / duplicate / error).
      onImportProgress: (cb) => {
        const evs = [
          { url: 'https://youtu.be/tavern-set', status: 'resolving' },
          { url: 'https://youtu.be/tavern-set', status: 'importing', total: 12, completed: 4 },
          {
            url: 'https://youtu.be/battle-drums',
            status: 'done',
            total: 1,
            completed: 1,
            addedSongIds: ['s3']
          },
          { url: 'https://youtu.be/old-favourite', status: 'duplicate', duplicateOfSongId: 's1' },
          { url: 'https://youtu.be/gone-video', status: 'error', message: 'Video unavailable' }
        ]
        evs.forEach((ev, i) => setTimeout(() => cb(ev), 150 + i * 60))
        return () => {}
      }
    },
    soundboard: { add: ok, update: ok, remove: ok, trigger: ok },
    playlists: { save: ok, remove: ok, export: ok },
    scenes: { save: ok, remove: ok, export: ok, markPlayed: ok },
    packs: { import: () => Promise.resolve({ ok: true }) },
    tools: {
      getStatus: () =>
        Promise.resolve([
          { name: 'yt-dlp', path: '/usr/bin/yt-dlp', found: true, source: 'system' },
          { name: 'ffmpeg', path: '/usr/bin/ffmpeg', found: true, source: 'system' },
          { name: 'ffprobe', path: '/usr/bin/ffprobe', found: true, source: 'system' }
        ]),
      updateYtdlp: () => Promise.resolve({ ok: true, version: '2026.06.20' })
    },
    ytdlp: {
      get: () => Promise.resolve({ phase: 'idle', current: '2026.06.20', latest: '2026.06.20' }),
      check: () => Promise.resolve({ phase: 'idle', current: '2026.06.20', latest: '2026.06.20' }),
      setAutoUpdate: (on) => Promise.resolve({ phase: 'idle', current: '2026.06.20', autoUpdate: on }),
      dismiss: () => Promise.resolve({ phase: 'idle', current: '2026.06.20' }),
      onStatus: noop
    },
    cookies: {
      get: () => Promise.resolve({ mode: 'none', hasFile: false, browser: 'firefox' }),
      setMode: () => Promise.resolve({ ok: true, status: { mode: 'none', hasFile: false, browser: 'firefox' } }),
      importFile: ok
    },
    desktop: {
      getStatus: () => Promise.resolve({ isAppImage: false, installed: false }),
      install: ok
    },
    update: { onStatus: noop, install: ok, check: ok },
    discord: {
      hasToken: () => Promise.resolve(false),
      setToken: ok,
      connect: ok,
      disconnect: ok,
      getGuilds: () => Promise.resolve([]),
      getVoiceChannels: () => Promise.resolve([]),
      join: ok,
      leave: ok,
      onStatus: noop
    },
    player: {
      play: ok,
      setUpNext: ok,
      pause: ok,
      resume: ok,
      stop: ok,
      seek: ok,
      setVolume: ok,
      setMusicVolume: ok,
      setCrossfadeMs: ok,
      duck: ok,
      onStatus: noop,
      onEnded: noop
    },
    ambience: { play: ok, playRandom: ok, stop: ok, setVolume: ok, setPaused: ok, onStatus: noop },
    monitor: { enable: ok, onPcm: noop },
    // Preview mock with synthetic audio: start() streams a decaying-sine PCM burst
    // (so the triage waveform draws) plus advancing status heartbeats.
    preview: (() => {
      const pcmSubs = new Set()
      const statusSubs = new Set()
      let timers = []
      let playing = null // { durationSec, positionSec }
      const emitStatus = () => {
        const s = playing
          ? { playing: true, positionSec: playing.positionSec, durationSec: playing.durationSec }
          : { playing: false, positionSec: 0, durationSec: 0 }
        statusSubs.forEach((cb) => cb(s))
      }
      const stopAll = () => {
        timers.forEach(clearTimeout)
        timers = []
        playing = null
        emitStatus()
      }
      return {
        start: (req) => {
          timers.forEach(clearTimeout)
          timers = []
          const durationSec = req?.layers?.[0]?.song?.duration ?? 30
          playing = { durationSec, positionSec: 0 }
          emitStatus()
          // ~2s of synthetic audio in 20 chunks, amplitude shaped per chunk.
          for (let c = 0; c < 20; c++) {
            timers.push(
              setTimeout(() => {
                const n = 9600 // 100ms of 48kHz stereo
                const buf = new Int16Array(n)
                const amp = 12000 * (0.35 + 0.65 * Math.abs(Math.sin(c * 0.7)))
                for (let i = 0; i < n; i++) buf[i] = Math.sin(i * 0.05 + c) * amp
                pcmSubs.forEach((cb) => cb(new Uint8Array(buf.buffer)))
                if (playing) {
                  playing.positionSec = Math.min(durationSec, playing.positionSec + 0.1)
                  emitStatus()
                }
              }, 100 + c * 100)
            )
          }
          return Promise.resolve()
        },
        stop: () => {
          stopAll()
          return Promise.resolve()
        },
        setVolume: ok,
        onPcm: (cb) => {
          pcmSubs.add(cb)
          return () => pcmSubs.delete(cb)
        },
        onStatus: (cb) => {
          statusSubs.add(cb)
          return () => statusSubs.delete(cb)
        }
      }
    })(),
    remote: {
      onCommand: noop,
      pushState: () => {},
      getInfo: () => Promise.resolve({ enabled: false, port: 8723, url: '', error: undefined }),
      setEnabled: () => Promise.resolve({ enabled: false, port: 8723, url: '', error: undefined }),
      getToken: () => Promise.resolve('preview-token'),
      resetToken: () => Promise.resolve({ enabled: false, port: 8723, url: '', error: undefined })
    },
    app: { onNotice: noop, setZoomFactor: () => {} },
    themes: {
      // A couple of fake user themes so the preview shows the picker's user-theme section.
      list: () => Promise.resolve(['moonlit', 'parchment']),
      read: (name) => Promise.resolve(`:root[data-theme="${name}"]{ --primary:#b48ead }`),
      reveal: () => Promise.resolve()
    }
  }
})()
