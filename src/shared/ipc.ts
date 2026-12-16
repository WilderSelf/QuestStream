// Channel names + the typed surface exposed on window.api by the preload script.
import type {
  LibrarySnapshot,
  ImportProgress,
  Playlist,
  Scene,
  SoundboardItem,
  RetagPayload,
  GuildInfo,
  VoiceChannelInfo,
  BotStatus,
  PlayerStatus,
  AmbienceLayerStatus,
  Song,
  AppNotice,
  RemoteCommand,
  RemoteState,
  RemoteInfo,
  ItemKind,
  ToolStatus,
  ToolUpdateResult,
  YtDlpStatus,
  CookiesStatus,
  CookiesMode,
  CookieBrowser,
  DesktopStatus,
  UpdateState,
  PreviewRequest,
  PreviewStatus
} from './types'

export type SceneInput = Omit<Scene, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }

/** Kind + tags stamped onto every song an import creates (chosen in the import wizard). */
export interface ImportOpts {
  kind?: ItemKind
  tags?: string[]
}

export const IPC = {
  // library
  libraryGet: 'library:get',
  libraryAddUrl: 'library:addUrl',
  libraryAddFiles: 'library:addFiles', // opens a file picker, imports local audio
  libraryAddFilePaths: 'library:addFilePaths', // dialog-less twin (workbench drag-drop)
  libraryRetagMany: 'library:retagMany', // batch retag: one write, one changed event
  librarySetEffect: 'library:setEffect', // set a song's DSP effect preset
  libraryRetag: 'library:retag',
  libraryDeleteSong: 'library:deleteSong',
  libraryChanged: 'library:changed', // main -> renderer event
  importProgress: 'library:importProgress', // main -> renderer event

  // soundboard
  soundboardAdd: 'soundboard:add',
  soundboardUpdate: 'soundboard:update',
  soundboardRemove: 'soundboard:remove',
  soundboardTrigger: 'soundboard:trigger',

  // playlists
  playlistSave: 'playlist:save',
  playlistDelete: 'playlist:delete',
  playlistExport: 'playlist:export',

  // scenes
  sceneSave: 'scene:save',
  sceneDelete: 'scene:delete',
  sceneExport: 'scene:export',
  sceneMarkPlayed: 'scene:markPlayed', // stamp lastPlayedAt when a scene goes live

  // shareable packs (import auto-detects scene vs playlist)
  packImport: 'pack:import',

  // external tools (yt-dlp / ffmpeg / ffprobe)
  toolsGetStatus: 'tools:getStatus',
  toolsUpdateYtdlp: 'tools:updateYtdlp',

  // yt-dlp self-update check
  ytdlpGet: 'ytdlp:get', // last cached status
  ytdlpCheck: 'ytdlp:check', // manual "check now"
  ytdlpSetAuto: 'ytdlp:setAuto', // true = silent updates, false = ask each time
  ytdlpDismiss: 'ytdlp:dismiss', // hide the prompt until next launch
  ytdlpStatus: 'ytdlp:status', // main -> renderer event

  // YouTube cookies (bypass "confirm you're not a bot")
  cookiesGet: 'cookies:get',
  cookiesSetMode: 'cookies:setMode',
  cookiesImportFile: 'cookies:importFile',

  // desktop integration (AppImage → applications menu)
  desktopGetStatus: 'desktop:getStatus',
  desktopInstall: 'desktop:install',

  // user themes (userData/themes/*.css)
  themesList: 'themes:list',
  themesRead: 'themes:read',
  themesReveal: 'themes:reveal', // open the themes folder in the OS file manager

  // auto-update (electron-updater)
  updateInstall: 'update:install', // quit + install a downloaded update
  updateCheck: 'update:check', // manual "check now"
  updateStatus: 'update:status', // main -> renderer event

  // discord
  discordHasToken: 'discord:hasToken',
  discordSetToken: 'discord:setToken',
  discordConnect: 'discord:connect',
  discordDisconnect: 'discord:disconnect',
  discordGetGuilds: 'discord:getGuilds',
  discordGetVoiceChannels: 'discord:getVoiceChannels',
  discordJoin: 'discord:join',
  discordLeave: 'discord:leave',
  discordStatus: 'discord:status', // main -> renderer event

  // player
  playerPlay: 'player:play',
  playerSetUpNext: 'player:setUpNext', // the Up Next order; the main process keeps the head of each track
  playerPause: 'player:pause',
  playerResume: 'player:resume',
  playerStop: 'player:stop',
  playerSeek: 'player:seek',
  playerSetVolume: 'player:setVolume',
  playerSetMusicVolume: 'player:setMusicVolume',
  playerSetCrossfadeMs: 'player:setCrossfadeMs', // per-scene transition length
  playerDuck: 'player:duck', // manual narration duck
  playerStatus: 'player:status', // main -> renderer event
  playerEnded: 'player:ended', // main -> renderer event (current track finished)

  // ambience layers
  ambiencePlay: 'ambience:play',
  ambiencePlayRandom: 'ambience:playRandom',
  ambienceStop: 'ambience:stop',
  ambienceSetVolume: 'ambience:setVolume',
  ambienceSetPaused: 'ambience:setPaused',
  ambienceStatus: 'ambience:status', // main -> renderer event (per-layer progress heartbeat)

  // local monitoring
  monitorEnable: 'monitor:enable',
  monitorPcm: 'monitor:pcm', // main -> renderer event (mixed PCM)

  // preview bus (GM-only audition; isolated from the live mix)
  previewStart: 'preview:start',
  previewStop: 'preview:stop',
  previewSetVolume: 'preview:setVolume',
  previewPcm: 'preview:pcm', // main -> renderer event (preview PCM)
  previewStatus: 'preview:status', // main -> renderer event (playing/position heartbeat)

  // remote control (LAN web remote / Stream Deck)
  remoteCommand: 'remote:command', // main -> renderer event (a command to execute)
  remotePushState: 'remote:pushState', // renderer -> main (send; snapshot for /api/state)
  remoteGetInfo: 'remote:getInfo',
  remoteSetEnabled: 'remote:setEnabled',
  remoteGetToken: 'remote:getToken', // reveal the raw token for Stream Deck / HTTP automation
  remoteResetToken: 'remote:resetToken', // rotate the token (unpairs all devices)

  // app-level notices
  notice: 'app:notice' // main -> renderer event (toast)
} as const

/** Channels the MAIN process pushes to the renderer (no main-side handler/listener). */
export const EVENT_CHANNELS: readonly string[] = [
  IPC.libraryChanged,
  IPC.importProgress,
  IPC.discordStatus,
  IPC.playerStatus,
  IPC.playerEnded,
  IPC.ambienceStatus,
  IPC.monitorPcm,
  IPC.previewPcm,
  IPC.previewStatus,
  IPC.remoteCommand,
  IPC.notice,
  IPC.updateStatus,
  IPC.ytdlpStatus
]

/**
 * Channels the MAIN process must register a handler/listener for (renderer → main).
 * `registerIpc` asserts at startup that exactly these are wired — so decomposing the
 * IPC layer can't silently drop or duplicate a channel.
 */
export const MAIN_HANDLED_CHANNELS: readonly string[] = Object.values(IPC).filter(
  (c) => !EVENT_CHANNELS.includes(c)
)

// The shape bridged onto window.api in the renderer.
export interface RendererApi {
  library: {
    get(): Promise<LibrarySnapshot>
    addUrl(url: string, opts?: ImportOpts): Promise<{ ok: boolean; error?: string }>
    addFiles(opts?: ImportOpts): Promise<{ ok: boolean; added: number; error?: string }>
    addFilePaths(paths: string[], opts?: ImportOpts): Promise<{ ok: boolean; added: number; error?: string }>
    /** Preload-side sugar: resolves dropped File objects to OS paths (webUtils) → addFilePaths. */
    addDroppedFiles(files: File[], opts?: ImportOpts): Promise<{ ok: boolean; added: number; error?: string }>
    setEffect(songId: string, effect: string | null): Promise<void>
    retag(songId: string, payload: RetagPayload): Promise<void>
    retagMany(songIds: string[], payload: RetagPayload): Promise<void>
    deleteSong(songId: string): Promise<void>
    onChanged(cb: (snap: LibrarySnapshot) => void): () => void
    onImportProgress(cb: (p: ImportProgress) => void): () => void
  }
  soundboard: {
    add(songId: string): Promise<SoundboardItem>
    update(id: string, patch: Partial<Omit<SoundboardItem, 'id'>>): Promise<void>
    remove(id: string): Promise<void>
    trigger(id: string): Promise<void>
  }
  playlists: {
    save(name: string, songIds: string[], id?: string): Promise<Playlist>
    remove(id: string): Promise<void>
    export(id: string): Promise<{ ok: boolean; error?: string }>
  }
  scenes: {
    save(scene: SceneInput): Promise<Scene>
    remove(id: string): Promise<void>
    export(id: string): Promise<{ ok: boolean; error?: string }>
    markPlayed(id: string): Promise<void>
  }
  packs: {
    import(): Promise<{ ok: boolean; kind?: 'scene' | 'playlist'; name?: string; error?: string }>
  }
  tools: {
    getStatus(): Promise<ToolStatus[]>
    updateYtdlp(): Promise<ToolUpdateResult>
  }
  ytdlp: {
    get(): Promise<YtDlpStatus>
    check(): Promise<YtDlpStatus>
    setAutoUpdate(on: boolean): Promise<YtDlpStatus>
    dismiss(): Promise<YtDlpStatus>
    onStatus(cb: (s: YtDlpStatus) => void): () => void
  }
  cookies: {
    get(): Promise<CookiesStatus>
    setMode(mode: CookiesMode, browser?: CookieBrowser): Promise<CookiesStatus>
    importFile(): Promise<{ ok: boolean; error?: string; status?: CookiesStatus }>
  }
  desktop: {
    getStatus(): Promise<DesktopStatus>
    install(): Promise<{ ok: boolean; error?: string; status?: DesktopStatus }>
  }
  themes: {
    list(): Promise<string[]> // user theme file stems in userData/themes (without the .css)
    read(name: string): Promise<string> // the .css contents for a stem (throws on an invalid name)
    reveal(): Promise<void> // create if needed + open the themes folder in the file manager
  }
  update: {
    onStatus(cb: (s: UpdateState) => void): () => void
    install(): Promise<void>
    check(): Promise<void>
  }
  discord: {
    hasToken(): Promise<boolean>
    setToken(token: string): Promise<void>
    connect(): Promise<BotStatus>
    disconnect(): Promise<void>
    getGuilds(): Promise<GuildInfo[]>
    getVoiceChannels(guildId: string): Promise<VoiceChannelInfo[]>
    join(guildId: string, channelId: string): Promise<void>
    leave(): Promise<void>
    onStatus(cb: (s: BotStatus) => void): () => void
  }
  player: {
    play(song: Song): Promise<void>
    /** Tell the main process the Up Next order: current track first. It keeps the start of each in memory. */
    setUpNext(songs: Song[]): Promise<void>
    pause(): Promise<void>
    resume(): Promise<void>
    stop(): Promise<void>
    seek(seconds: number): Promise<void>
    setVolume(volume: number): Promise<void>
    setMusicVolume(volume: number): Promise<void>
    setCrossfadeMs(ms: number): Promise<void>
    duck(on: boolean): Promise<void>
    onStatus(cb: (s: PlayerStatus) => void): () => void
    onEnded(cb: (songId: string) => void): () => void
  }
  ambience: {
    play(slotId: string, song: Song, volume: number): Promise<void>
    playRandom(slotId: string, songs: Song[], volume: number, minSec: number, maxSec: number): Promise<void>
    stop(slotId: string): Promise<void>
    setVolume(slotId: string, volume: number): Promise<void>
    setPaused(slotId: string, paused: boolean): Promise<void>
    onStatus(cb: (layers: AmbienceLayerStatus[]) => void): () => void
  }
  monitor: {
    enable(on: boolean): Promise<void>
    onPcm(cb: (pcm: Uint8Array) => void): () => void
  }
  preview: {
    start(request: PreviewRequest): Promise<void>
    stop(): Promise<void>
    setVolume(volume: number): Promise<void>
    onPcm(cb: (pcm: Uint8Array) => void): () => void
    onStatus(cb: (s: PreviewStatus) => void): () => void
  }
  remote: {
    onCommand(cb: (cmd: RemoteCommand) => void): () => void
    pushState(state: RemoteState): void
    getInfo(): Promise<RemoteInfo>
    setEnabled(on: boolean): Promise<RemoteInfo>
    getToken(): Promise<string | null>
    resetToken(): Promise<RemoteInfo>
  }
  app: {
    onNotice(cb: (n: AppNotice) => void): () => void
    setZoomFactor(factor: number): void
  }
}
