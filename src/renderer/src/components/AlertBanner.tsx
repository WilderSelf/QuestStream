import { useEffect, useState } from 'react'
import { firstTimeAutoChoice } from '@shared/ytdlp-prompt'
import { useStore } from '../store'
import { Icon } from './Icon'

interface Alert {
  key: string
  text: string
  dismiss: () => void
  action?: { label: string; run: () => void; busy?: boolean }
  secondary?: { label: string; run: () => void }
  extra?: JSX.Element
  /** 'info' for news that is not an error (blue, polite). Default: error (red, assertive). */
  tone?: 'info'
}

/**
 * Persistent, full-width banners for blocking app conditions — a required external
 * tool is missing, the Discord bot failed to connect, playback keeps failing, etc.
 * Unlike a toast these do NOT auto-dismiss: a standing problem the user must act on
 * should stay visible until they close it. Rendered at the top of the main area so
 * they push content down rather than overlaying it. Transient, per-event failures
 * (a single track that won't play) stay as toasts instead.
 */
export function AlertBanner(): JSX.Element | null {
  const blockingAlert = useStore((s) => s.blockingAlert)
  const dismissAlert = useStore((s) => s.dismissAlert)
  const bot = useStore((s) => s.bot)
  const botErrorDismissed = useStore((s) => s.botErrorDismissed)
  const dismissBotError = useStore((s) => s.dismissBotError)
  const setSettingsOpen = useStore((s) => s.setSettingsOpen)
  const updateYtdlp = useStore((s) => s.updateYtdlp)
  const updatingYtdlp = useStore((s) => s.updatingYtdlp)
  const suggestYtdlpUpdate = useStore((s) => s.suggestYtdlpUpdate)
  const dismissYtdlpSuggestion = useStore((s) => s.dismissYtdlpSuggestion)

  const ytdlp = useStore((s) => s.ytdlpStatus)
  const setYtdlpAutoUpdate = useStore((s) => s.setYtdlpAutoUpdate)
  const dismissYtdlpUpdate = useStore((s) => s.dismissYtdlpUpdate)
  const [autoChecked, setAutoChecked] = useState(false)
  // The user clicked Update in this alert: keep it on screen while that update runs.
  // A silent (automatic) update never shows the prompt.
  const [userStarted, setUserStarted] = useState(false)
  useEffect(() => {
    if (ytdlp.phase !== 'updating' && ytdlp.phase !== 'available') setUserStarted(false)
  }, [ytdlp.phase])
  const showAvailable = ytdlp.phase === 'available' || (ytdlp.phase === 'updating' && userStarted)

  // Save the first-time choice (if any) before acting on the button.
  async function saveChoice(): Promise<void> {
    const choice = firstTimeAutoChoice(ytdlp.autoUpdate, autoChecked)
    if (choice !== undefined) await setYtdlpAutoUpdate(choice)
  }

  const updateAction = {
    label: updatingYtdlp ? 'Updating…' : 'Update yt-dlp',
    run: () => void updateYtdlp(),
    busy: updatingYtdlp
  }

  const alerts: Alert[] = []

  // Missing external tools (yt-dlp/ffmpeg) — no playback at all until fixed. If yt-dlp
  // is the culprit, offer the one-click download fix right in the banner.
  if (blockingAlert) {
    alerts.push({
      key: 'tools',
      text: blockingAlert,
      dismiss: dismissAlert,
      action: /yt-dlp/i.test(blockingAlert) ? updateAction : undefined
    })
  }

  // A newer yt-dlp exists. Ask first; the user can also opt in to silent updates.
  if (showAvailable) {
    alerts.push({
      key: 'ytdlp-available',
      tone: 'info',
      text: `A newer yt-dlp (${ytdlp.latest ?? '?'}) is available. You have ${ytdlp.current ?? 'an older version'}. Old versions can stop YouTube links from playing.`,
      dismiss: () => void saveChoice().then(dismissYtdlpUpdate),
      action: {
        label: updatingYtdlp ? 'Updating…' : 'Update',
        busy: updatingYtdlp,
        run: () => {
          setUserStarted(true)
          void saveChoice().then(() => updateYtdlp())
        }
      },
      secondary: { label: 'Not now', run: () => void saveChoice().then(dismissYtdlpUpdate) },
      extra:
        ytdlp.autoUpdate === undefined ? (
          <label className="alert-check">
            <input
              type="checkbox"
              checked={autoChecked}
              onChange={(e) => setAutoChecked(e.target.checked)}
            />
            Update yt-dlp automatically from now on
          </label>
        ) : undefined
    })
  }

  // Repeated playback failures — usually a stale yt-dlp after YouTube changed something.
  if (suggestYtdlpUpdate && !showAvailable) {
    alerts.push({
      key: 'stale-ytdlp',
      text: 'Playback keeps failing — your yt-dlp may be out of date.',
      dismiss: dismissYtdlpSuggestion,
      action: updateAction
    })
  }

  // Discord connection failed (bad/revoked token, missing permissions). The local
  // jukebox still works, so it's dismissible; the action jumps to where it's fixed.
  if (bot.state === 'error' && bot.error && bot.error !== botErrorDismissed) {
    alerts.push({
      key: 'discord',
      text: `Discord connection failed: ${bot.error}`,
      dismiss: dismissBotError,
      action: { label: 'Open settings', run: () => setSettingsOpen(true) }
    })
  }

  if (alerts.length === 0) return null

  return (
    <div className="alert-stack">
      {alerts.map((a) => (
        <div
          key={a.key}
          className={`alert-banner${a.tone === 'info' ? ' info' : ''}`}
          role={a.tone === 'info' ? 'status' : 'alert'}
          aria-live={a.tone === 'info' ? 'polite' : 'assertive'}
        >
          <span className="alert-icon" aria-hidden="true">
            <Icon name={a.tone === 'info' ? 'info' : 'warning'} size={16} />
          </span>
          <span className="alert-text">{a.text}</span>
          {a.extra}
          {a.action && (
            <button className="alert-action" disabled={a.action.busy} onClick={a.action.run}>
              {a.action.label}
            </button>
          )}
          {a.secondary && (
            <button className="alert-secondary" disabled={a.action?.busy} onClick={a.secondary.run}>
              {a.secondary.label}
            </button>
          )}
          <button className="alert-close" title="Dismiss" aria-label="Dismiss" onClick={a.dismiss}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
