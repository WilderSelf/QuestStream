import { copyFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { IPC, type SceneInput, type ImportOpts } from '../../shared/ipc'
import { parseScenePadTriggerId } from '../../shared/keymap'
import type {
  RetagPayload,
  Song,
  ImportProgress,
  SoundboardItem,
  CookiesMode,
  CookieBrowser,
  CookiesStatus,
  ToolUpdateResult,
  YtDlpStatus
} from '../../shared/types'
import { copyIntoMedia, removeMedia, AUDIO_EXTS } from '../library/media'
import { PadStore, playableSong, requestSceneAmbience } from '../library/pad-store'
import { buildScenePack, buildPlaylistPack, validatePack, importPack } from '../library/packs'
import { probe, extractTrack, type ResolvedTrack } from '../bot/ytdlp'
import { toolStatus, setCookieArgs } from '../bot/binaries'
import {
  updateYtDlpSingleFlight,
  currentYtDlpVersion,
  latestYtDlpVersion,
  decide,
  ytDlpBusy
} from '../bot/updater'
import { buildCookieArgs, cookiesFilePath, isCookieBrowser } from '../bot/cookies'
import { desktopStatus, installDesktopEntry } from '../desktop'
import { checkForUpdates, quitAndInstall } from '../appUpdater'
import { ensureThemesDir, listThemes, readTheme } from '../themes'
import { isAbsolute, join } from 'node:path'
import type { IpcContext } from './context'

const MAX_PACK_BYTES = 8 * 1024 * 1024 // a metadata-only pack is KBs; reject anything absurd

/** Run an IPC op, turning a thrown error into the uniform { ok:false, error } result. */
async function guarded<T extends { ok: boolean }>(
  fn: () => Promise<T>
): Promise<T | { ok: false; error: string }> {
  try {
    return await fn()
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  }
}

const YTDLP_FIRST_CHECK_MS = 10_000
const PAD_WARM_DELAY_MS = 1500
const YTDLP_CHECK_EVERY_MS = 24 * 60 * 60 * 1000

// Set by registerLibraryIpc. index.ts calls startYtdlpScheduler() once, after the window
// exists, so registering the handlers never starts a timer or touches the network.
let startScheduler: (() => void) | null = null

/** Start the startup timers: the pad warm-up, then the yt-dlp update checks (one ~10 s from now, then every 24 h). Call from index.ts only. */
export function startYtdlpScheduler(): void {
  startScheduler?.()
}

/**
 * Library + content IPC: import (URL & local files), tagging, soundboard, playlists,
 * scenes, and shareable packs. All of these mutate the store and re-broadcast it.
 */
export function registerLibraryIpc(ctx: IpcContext): void {
  const { store, bot, config, mediaDir, userData, handle, send, broadcastLibrary, openDialog, saveDialog } = ctx
  const sendProgress = (p: ImportProgress): void => send(IPC.importProgress, p)

  // Serialize imports so their progress toasts can't interleave into garbage totals,
  // while each caller still receives its own result.
  let importChain: Promise<unknown> = Promise.resolve()
  const queueImport = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = importChain.then(fn)
    importChain = run.catch(() => undefined) // a failed import must not break the chain
    return run
  }

  // ---- library ----
  handle(IPC.libraryGet, () => store.view())

  // ---- external tools (yt-dlp updater) ----
  handle(IPC.toolsGetStatus, () => toolStatus())

  // ---- yt-dlp update check ----
  // One cached status. Main pushes every change; the renderer reads it with ytdlpGet on mount.
  let ytStatus: YtDlpStatus = { phase: 'idle' }
  let ytDismissed = false // the user closed the prompt: stay quiet until next launch
  const isUpdating = (): boolean => ytStatus.phase === 'updating'
  const pushYt = (patch: Partial<YtDlpStatus>): YtDlpStatus => {
    // versions carry over; `silent` and `error` belong to one phase and do not
    const { current, latest, phase } = ytStatus
    ytStatus = { phase, current, latest, ...patch, autoUpdate: config.ytdlpAutoUpdate }
    send(IPC.ytdlpStatus, ytStatus)
    return ytStatus
  }

  // Every update (button, banner, silent) goes through here, so only one runs at a time.
  const runYtUpdate = async (silent: boolean): Promise<ToolUpdateResult> => {
    pushYt({ phase: 'updating' })
    const res = await updateYtDlpSingleFlight(join(userData, 'bin'))
    if (res.ok) pushYt({ phase: 'updated', current: res.version, latest: res.version, silent })
    else pushYt({ phase: 'error', error: res.error })
    return res
  }

  const checkYtdlp = async (manual: boolean): Promise<YtDlpStatus> => {
    if (isUpdating()) return ytStatus
    if (manual) pushYt({ phase: 'checking' })
    // Each call blocks the main thread for about 13 ms (the yt-dlp spawn, the first fetch). Run them
    // in separate gaps between mixer frames, so the check cannot make a frame late.
    const inGap = <T>(fn: () => Promise<T>): Promise<T> => new Promise((res, rej) => bot.afterFrame(() => fn().then(res, rej)))
    const [current, latest] = await Promise.all([inGap(currentYtDlpVersion), inGap(latestYtDlpVersion)])
    if (isUpdating()) return ytStatus // an update began while we waited
    if (!latest) {
      return manual
        ? pushYt({ phase: 'error', current, error: 'Could not reach GitHub to check for a new version.' })
        : pushYt({ phase: 'idle', current })
    }
    // A manual check always shows the result, even after the user dismissed the prompt.
    const action = decide(config.ytdlpAutoUpdate, current, latest, manual ? false : ytDismissed)
    if (action === 'prompt') return pushYt({ phase: 'available', current, latest })
    if (action === 'silent-update') {
      if (ytDlpBusy()) {
        console.log('[yt-dlp] update skipped: yt-dlp is running. Will retry at the next check.')
        return pushYt({ phase: 'idle', current, latest })
      }
      await runYtUpdate(true)
      return ytStatus
    }
    return pushYt({ phase: 'idle', current, latest })
  }

  handle(IPC.toolsUpdateYtdlp, () => runYtUpdate(false))
  handle(IPC.ytdlpGet, () => ytStatus)
  handle(IPC.ytdlpCheck, () => checkYtdlp(true))
  handle(IPC.ytdlpSetAuto, (_e, on: boolean) => {
    config.ytdlpAutoUpdate = !!on
    return pushYt({ silent: ytStatus.silent, error: ytStatus.error })
  })
  handle(IPC.ytdlpDismiss, () => {
    ytDismissed = true
    return pushYt(ytStatus.phase === 'available' ? { phase: 'idle' } : { silent: ytStatus.silent, error: ytStatus.error })
  })

  startScheduler = () => {
    const tick = (): void => void checkYtdlp(false).catch((e) => console.error('[yt-dlp] check failed', e))
    // Decode the global soundboard once the window has had time to load (registering starts no timer).
    setTimeout(() => {
      for (const item of store.view().soundboard) warmSong(item.songId)
    }, PAD_WARM_DELAY_MS).unref()
    setTimeout(tick, YTDLP_FIRST_CHECK_MS).unref()
    setInterval(tick, YTDLP_CHECK_EVERY_MS).unref()
  }

  // ---- YouTube cookies (bypass the "confirm you're not a bot" wall) ----
  const cookieStatus = (): CookiesStatus => ({
    mode: config.cookiesMode,
    browser: isCookieBrowser(config.cookiesBrowser) ? config.cookiesBrowser : undefined,
    hasFile: existsSync(cookiesFilePath(userData))
  })
  // Rebuild the yt-dlp cookie args from the current setting (called after any change).
  const applyCookies = (): void =>
    setCookieArgs(
      buildCookieArgs({ mode: config.cookiesMode, browser: config.cookiesBrowser, userData })
    )

  handle(IPC.cookiesGet, () => cookieStatus())
  handle(IPC.cookiesSetMode, (_e, mode: CookiesMode, browser?: CookieBrowser) => {
    const b = mode === 'browser' && browser && isCookieBrowser(browser) ? browser : ''
    // 'browser' with no valid browser falls back to off, so we never emit a bad flag.
    config.setCookies(mode === 'browser' && !b ? 'none' : mode, b)
    applyCookies()
    return cookieStatus()
  })
  handle(IPC.cookiesImportFile, async (): Promise<{ ok: boolean; error?: string; status?: CookiesStatus }> => {
    const res = await openDialog({
      title: 'Choose a cookies.txt file',
      properties: ['openFile'],
      filters: [{ name: 'Cookies (Netscape txt)', extensions: ['txt'] }]
    })
    if (res.canceled || !res.filePaths[0]) return { ok: true } // cancelled — no change
    return guarded(async () => {
      const src = res.filePaths[0]
      const content = readFileSync(src, 'utf8')
      // A Netscape cookies file has the header and/or data lines of 7 tab-separated fields.
      // Requiring real structure (not merely "contains a tab") avoids copying arbitrary text
      // that yt-dlp would then silently ignore — a confusing failure to debug.
      const hasHeader = /# (Netscape|HTTP Cookie File)/i.test(content)
      const hasCookieLine = content
        .split('\n')
        .some((l) => l.trim() && !l.startsWith('#') && l.split('\t').length === 7)
      if (!hasHeader && !hasCookieLine) {
        return { ok: false, error: 'That doesn’t look like a cookies.txt (Netscape format) file.' }
      }
      copyFileSync(src, cookiesFilePath(userData))
      config.setCookies('file')
      applyCookies()
      return { ok: true, status: cookieStatus() }
    })
  })

  // ---- desktop integration (AppImage → applications menu) ----
  handle(IPC.desktopGetStatus, () => desktopStatus())
  handle(IPC.desktopInstall, () => {
    const r = installDesktopEntry()
    return { ...r, status: desktopStatus() }
  })

  // ---- auto-update (electron-updater) ----
  handle(IPC.updateCheck, () => checkForUpdates())
  handle(IPC.updateInstall, () => quitAndInstall())

  // ---- user themes (userData/themes/*.css) ----
  handle(IPC.themesList, () => listThemes(userData))
  handle(IPC.themesRead, (_e, name: string) => readTheme(userData, name))
  handle(IPC.themesReveal, async () => {
    // Dynamic import keeps electron out of this module's load graph (headless tests import it).
    const { shell } = await import('electron')
    await shell.openPath(ensureThemesDir(userData)) // create + seed THEME.md, then open the folder
  })

  const doImport = async (
    url: string,
    opts?: ImportOpts
  ): Promise<{ ok: boolean; error?: string }> => {
    const clean = (url ?? '').trim()
    if (!clean) return { ok: false, error: 'Empty URL' }
    if (!/^https?:\/\//i.test(clean)) return { ok: false, error: 'Enter an http(s) URL' }
    try {
      sendProgress({ url: clean, status: 'resolving' })
      const result = await probe(clean)
      const addedSongIds: string[] = []
      const stamp = (track: ResolvedTrack): void => {
        if (!track.videoId) return
        // Only newly-created songs go in addedSongIds — a re-imported URL is de-duped by
        // the store, and the import wizard would otherwise re-tag it (clobbering its tags).
        const isNew = !store.hasSong(track.videoId)
        const song = store.addSong({ ...track, kind: opts?.kind, tags: opts?.tags })
        if (isNew) addedSongIds.push(song.id)
      }

      // Single video: the probe already resolved it fully — no second network call.
      if (result.kind === 'video' && result.track) {
        const track = result.track
        if (track.videoId && store.hasSong(track.videoId)) {
          // The store de-dupes this; SAY so instead of a silent empty "done" — the
          // workbench row reads "Already in your library" (grimoire Phase 6).
          const existing = store.addSong({ ...track, kind: opts?.kind, tags: opts?.tags })
          sendProgress({ url: clean, status: 'duplicate', duplicateOfSongId: existing.id })
          return { ok: true }
        }
        stamp(track)
        broadcastLibrary()
        sendProgress({ url: clean, status: 'done', total: 1, completed: 1, addedSongIds })
        if (opts?.kind === 'sfx') for (const id of addedSongIds) warmSong(id) // a Soundboard import is stored for instant play
        return { ok: true }
      }

      // Playlist: resolve each entry (this is where the per-entry network cost lives).
      const total = result.entryUrls.length
      let completed = 0
      for (const entry of result.entryUrls) {
        try {
          stamp(await extractTrack(entry, result.playlistTitle))
        } catch (err) {
          console.error('[import] failed for', entry, (err as Error).message)
        }
        completed++
        sendProgress({ url: clean, status: 'importing', total, completed })
        if (addedSongIds.length && completed % 5 === 0) broadcastLibrary()
      }
      broadcastLibrary()
      sendProgress({ url: clean, status: 'done', total, completed, addedSongIds })
      if (opts?.kind === 'sfx') for (const id of addedSongIds) warmSong(id)
      return { ok: true }
    } catch (err) {
      const message = (err as Error).message
      sendProgress({ url: clean, status: 'error', message })
      return { ok: false, error: message }
    }
  }
  handle(IPC.libraryAddUrl, (_e, url: string, opts?: ImportOpts) =>
    queueImport(() => doImport(url, opts))
  )

  // Import local files by path. Shared by the dialog flow and the workbench's
  // drag-drop (library:addFilePaths); we copy each into the media dir immediately.
  const importFilePaths = (
    filePaths: string[],
    opts?: ImportOpts
  ): Promise<{ ok: boolean; added: number; error?: string }> =>
    queueImport(async () => {
      let added = 0
      const total = filePaths.length
      const addedSongIds: string[] = []
      sendProgress({ url: 'Local files', status: 'importing', total, completed: 0 })
      for (const [i, path] of filePaths.entries()) {
        try {
          const m = await copyIntoMedia(mediaDir, path)
          const isNew = !store.hasSong(`local:${m.sha1}`)
          const song = store.addSong({
            videoId: `local:${m.sha1}`,
            url: m.storedPath,
            title: m.title,
            artistName: m.artist ?? 'Unknown Artist',
            albumTitle: m.album ?? 'Local Files',
            duration: m.durationSec,
            sourceType: 'local',
            kind: opts?.kind,
            tags: opts?.tags
          })
          if (isNew) addedSongIds.push(song.id) // only new songs get tagged afterwards
          added++
        } catch (err) {
          console.error('[import] local file failed for', path, (err as Error).message)
        }
        sendProgress({ url: 'Local files', status: 'importing', total, completed: i + 1 })
      }
      broadcastLibrary()
      sendProgress({ url: 'Local files', status: 'done', total, completed: total, addedSongIds })
      return { ok: true, added }
    })

  // The dialog flow routes through the XDG Document portal under Flatpak, so only
  // the picked files are granted.
  handle(IPC.libraryAddFiles, async (_e, opts?: ImportOpts): Promise<{ ok: boolean; added: number; error?: string }> => {
    const result = await openDialog({
      title: 'Add local audio files',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: AUDIO_EXTS }]
    })
    if (result.canceled || result.filePaths.length === 0) return { ok: true, added: 0 }
    return importFilePaths(result.filePaths, opts)
  })

  // Dialog-less twin for drag-drop: paths come from the preload's webUtils
  // resolution. SECURITY: absolute paths only, audio extensions only — the
  // renderer can't feed traversal fragments or arbitrary files into the importer.
  handle(
    IPC.libraryAddFilePaths,
    (_e, paths: string[], opts?: ImportOpts): Promise<{ ok: boolean; added: number; error?: string }> => {
      const allowed = (Array.isArray(paths) ? paths : []).filter((p) => {
        if (typeof p !== 'string' || !isAbsolute(p)) return false
        const ext = p.slice(p.lastIndexOf('.') + 1).toLowerCase()
        return AUDIO_EXTS.includes(ext)
      })
      if (allowed.length === 0)
        return Promise.resolve({ ok: false, added: 0, error: 'No audio files in that drop' })
      return importFilePaths(allowed, opts)
    }
  )

  handle(IPC.librarySetEffect, (_e, songId: string, effect: string | null) => {
    store.setEffect(songId, effect)
    if (padSongIds().has(songId)) warmSong(songId) // the effect is in the cache key: decode again
    broadcastLibrary()
  })
  handle(IPC.libraryRetag, (_e, songId: string, payload: RetagPayload) => {
    store.retag(songId, payload)
    broadcastLibrary()
  })
  // Batch retag: funnels each id through the same normalization, then ONE
  // changed event (the store's debounced persist makes it one disk write too).
  handle(IPC.libraryRetagMany, (_e, songIds: string[], payload: RetagPayload) => {
    for (const id of Array.isArray(songIds) ? songIds : []) store.retag(id, payload)
    broadcastLibrary()
  })
  handle(IPC.libraryDeleteSong, (_e, songId: string) => {
    const song = store.getSong(songId)
    store.deleteSong(songId)
    dropUnusedPads()
    // Content-addressed media is 1:1 with its song, so deleting it orphans the file.
    if (song?.sourceType === 'local') removeMedia(mediaDir, song.url)
    // A link pad's stored copy goes with its song. A copy stays while its song is in the library,
    // even when no pad uses it: re-adding the pad is then instant, and one song holds one small file.
    if (song) padStore.remove(song, (p) => store.view().songs.some((s) => s.localCopy === p))
    broadcastLibrary()
  })

  // ---- soundboard ----
  // Pads are decoded ahead of time (PadCache, via the bot). Decode runs in the background and a
  // press that finds no decode streams as before, so none of this can fail a press.
  // A link pad is also stored on disk in the background (PadStore, unit P3b). Once stored, the pad
  // plays and decodes from that file, and the song keeps its link. A failure leaves it streaming.
  const padStore = new PadStore({
    mediaDir,
    getSong: (id) => store.getSong(id),
    setCopy: (id, path) => store.setLocalCopy(id, path ?? null),
    onFail: (song, reason) => {
      console.error('[pad-store] download failed for', song.url, reason)
      send(IPC.notice, {
        message: `Could not store “${song.title}” on disk. It will stream from its link instead.`,
        kind: 'info'
      })
    },
    onStored: (song) => {
      if (padSongIds().has(song.id)) bot.warmPad(playableSong(mediaDir, song)) // an ambience copy is no pad
      broadcastLibrary()
    }
  })
  const warmSong = (songId: string | undefined): void => {
    const song = songId ? store.getSong(songId) : undefined
    if (!song) return
    padStore.request(song)
    bot.warmPad(playableSong(mediaDir, song))
  }
  const warmScene = (sceneId: string): void => {
    const scene = store.view().scenes.find((s) => s.id === sceneId)
    for (const pad of scene?.pads ?? []) warmSong(pad.songId)
  }
  /** The scene went on air: store its link ambience for a loop with no gap. Only the scene on air is stored (unit M4). */
  const storeSceneAmbience = (sceneId: string): void => {
    const scene = store.view().scenes.find((s) => s.id === sceneId)
    if (scene) requestSceneAmbience(padStore, scene, (id) => store.getSong(id))
  }
  /** Song ids that any pad, global or in a scene, still uses. */
  const padSongIds = (): Set<string> => {
    const db = store.view()
    const ids = new Set(db.soundboard.map((i) => i.songId))
    for (const sc of db.scenes) for (const p of sc.pads ?? []) ids.add(p.songId)
    return ids
  }
  const dropUnusedPads = (): void => bot.retainPads(padSongIds())
  handle(IPC.soundboardAdd, (_e, songId: string) => {
    const item = store.addSoundboardItem(songId)
    warmSong(item.songId)
    broadcastLibrary()
    return item
  })
  handle(IPC.soundboardUpdate, (_e, id: string, patch: Partial<SoundboardItem>) => {
    store.updateSoundboardItem(id, patch)
    warmSong(store.getSoundboardItem(id)?.songId)
    dropUnusedPads()
    broadcastLibrary()
  })
  handle(IPC.soundboardRemove, (_e, id: string) => {
    store.removeSoundboardItem(id)
    dropUnusedPads()
    broadcastLibrary()
  })
  handle(IPC.soundboardTrigger, (_e, id: string) => {
    // A scenepad:<sceneId>:<index> id triggers a pad of that scene; anything else
    // is a global soundboard item id (same channel, one lookup fork).
    const padRef = parseScenePadTriggerId(id)
    if (padRef) {
      const scene = store.view().scenes.find((s) => s.id === padRef.sceneId)
      const pad = scene?.pads?.[padRef.index]
      const song = pad && store.getSong(pad.songId)
      if (pad && song) bot.playOneShot(playableSong(mediaDir, song), pad.gain ?? 1, pad.duckUnderMusic ?? false)
      return
    }
    const item = store.getSoundboardItem(id)
    if (!item) return
    const song = store.getSong(item.songId)
    if (song) bot.playOneShot(playableSong(mediaDir, song), item.gain ?? 1, item.duckUnderMusic ?? false)
  })

  // ---- playlists & scenes ----
  handle(IPC.playlistSave, (_e, name: string, songIds: string[], id?: string) => {
    const pl = store.savePlaylist(name, songIds, id)
    broadcastLibrary()
    return pl
  })
  handle(IPC.playlistDelete, (_e, id: string) => {
    store.deletePlaylist(id)
    broadcastLibrary()
  })
  handle(IPC.sceneSave, (_e, scene: SceneInput) => {
    const saved = store.saveScene(scene)
    warmScene(saved.id)
    dropUnusedPads()
    broadcastLibrary()
    return saved
  })
  handle(IPC.sceneDelete, (_e, id: string) => {
    store.deleteScene(id)
    dropUnusedPads()
    broadcastLibrary()
  })
  handle(IPC.sceneMarkPlayed, (_e, id: string) => {
    store.markScenePlayed(id)
    warmScene(id) // the scene went live: its pads are decoded before the first press
    storeSceneAmbience(id)
    broadcastLibrary() // the scene page shows "Last played" live
  })

  // ---- shareable packs (metadata-only .questpack JSON) ----
  const exportPack = async (
    pack: object | null,
    suggested: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!pack) return { ok: false, error: 'Nothing to export' }
    const res = await saveDialog({
      title: 'Export pack',
      defaultPath: `${suggested.replace(/[^\w.-]+/g, '_')}.questpack`,
      filters: [{ name: 'QuestStream pack', extensions: ['questpack', 'json'] }]
    })
    const { filePath } = res
    if (res.canceled || !filePath) return { ok: true }
    return guarded(async () => {
      writeFileSync(filePath, JSON.stringify(pack, null, 2), 'utf8')
      return { ok: true }
    })
  }
  handle(IPC.sceneExport, (_e, id: string) =>
    exportPack(buildScenePack(store.view(), id), store.view().scenes.find((s) => s.id === id)?.name ?? 'scene')
  )
  handle(IPC.playlistExport, (_e, id: string) =>
    exportPack(buildPlaylistPack(store.view(), id), store.view().playlists.find((p) => p.id === id)?.name ?? 'playlist')
  )
  handle(IPC.packImport, async (): Promise<{ ok: boolean; kind?: 'scene' | 'playlist'; name?: string; error?: string }> => {
    const res = await openDialog({
      title: 'Import a pack',
      properties: ['openFile'],
      filters: [{ name: 'QuestStream pack', extensions: ['questpack', 'json'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return { ok: true }
    return guarded(async () => {
      const file = res.filePaths[0]
      if (statSync(file).size > MAX_PACK_BYTES) return { ok: false, error: 'That file is too large to be a pack.' }
      const pack = validatePack(JSON.parse(readFileSync(file, 'utf8')))
      const created = importPack(store, pack)
      broadcastLibrary()
      return { ok: true, kind: created.kind, name: created.name }
    })
  })
}
