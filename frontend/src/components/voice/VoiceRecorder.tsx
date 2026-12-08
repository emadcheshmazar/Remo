'use client'

import { useState } from 'react'
import { useVoiceRecorder, type RecorderError, type VoiceRecording } from '@/hooks/useVoiceRecorder'
import { useT } from '@/hooks/useT'
import type { TKey } from '@/utils/translations'
import { LiveWaveform } from './Waveform'
import { VoiceNotePlayer, formatTime } from './VoiceNotePlayer'
import { CheckIcon, MicIcon, SendIcon, Spinner, StopIcon, TrashIcon } from './icons'

interface Props {
  /** Called with the finished clip. Throw/reject to keep the clip and show an error. */
  onSend: (recording: VoiceRecording) => Promise<void> | void
  /** Label for the send button; defaults to "Send". */
  sendLabel?: string
  /** `check` suits "add to list" flows where nothing leaves the page yet. */
  sendIcon?: 'send' | 'check'
  maxDurationMs?: number
  disabled?: boolean
  className?: string
}

const ERROR_KEYS: Record<RecorderError, TKey> = {
  unsupported: 'voice_err_unsupported',
  permission_denied: 'voice_err_permission',
  no_device: 'voice_err_no_device',
  unknown: 'voice_err_unknown',
}

const EXT: Record<string, string> = { webm: 'webm', ogg: 'ogg', mp4: 'm4a', mpeg: 'mp3', wav: 'wav' }

/** Wrap a recording as a File with a sensible name/extension for upload. */
export function recordingToFile(rec: VoiceRecording, prefix = 'voice'): File {
  const sub = rec.mimeType.split('/')[1]?.split(';')[0] ?? 'webm'
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return new File([rec.blob], `${prefix}-${stamp}.${EXT[sub] ?? 'webm'}`, { type: rec.mimeType })
}

const ghostBtn =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink-400 transition hover:bg-ink-100 hover:text-heat-500 disabled:opacity-40 dark:text-ink-500 dark:hover:bg-ink-800'
const roundBtn =
  'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white shadow-soft transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-50'

/**
 * Record → live waveform → stop → listen back → send.
 * The parent decides what "send" means (upload, attach to a draft, …).
 */
export function VoiceRecorder({ onSend, sendLabel, sendIcon = 'send', maxDurationMs, disabled, className = '' }: Props) {
  const t = useT()
  const rec = useVoiceRecorder({ maxDurationMs })
  const [sending, setSending] = useState(false)
  const [sendFailed, setSendFailed] = useState(false)
  const label = sendLabel ?? t('voice_send')

  const send = async () => {
    if (!rec.recording || sending) return
    setSending(true)
    setSendFailed(false)
    try {
      await onSend(rec.recording)
      rec.reset()
    } catch {
      setSendFailed(true)
    } finally {
      setSending(false)
    }
  }

  const discard = () => {
    setSendFailed(false)
    rec.reset()
  }

  const shell = `flex min-h-[3.5rem] items-center gap-2 rounded-2xl border border-ink-100 bg-white px-2 py-2 dark:border-ink-800 dark:bg-ink-900 ${className}`

  if (rec.status === 'recording') {
    const nearLimit = rec.maxDurationMs - rec.elapsedMs < 10_000
    return (
      <div className={shell}>
        <button type="button" onClick={rec.cancel} className={ghostBtn} aria-label={t('voice_cancel')} title={t('voice_cancel')}>
          <TrashIcon />
        </button>
        <div dir="ltr" className="flex min-w-0 flex-1 items-center gap-3 px-1">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-heat-500 opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-heat-500" />
          </span>
          <span className={`w-10 shrink-0 text-sm tabular-nums ${nearLimit ? 'text-heat-500' : 'text-ink-600 dark:text-ink-300'}`}>
            {formatTime(rec.elapsedMs)}
          </span>
          <LiveWaveform peaks={rec.livePeaks} className="min-w-0 flex-1 text-heat-500" />
        </div>
        <button
          type="button"
          onClick={rec.stop}
          className={`${roundBtn} bg-heat-500 hover:bg-heat-600`}
          aria-label={t('voice_stop')}
          title={t('voice_stop')}
        >
          <StopIcon />
        </button>
      </div>
    )
  }

  if (rec.status === 'recorded' && rec.recording) {
    return (
      <div className="space-y-1">
        <div className={shell}>
          <button
            type="button"
            onClick={discard}
            disabled={sending}
            className={ghostBtn}
            aria-label={t('voice_discard')}
            title={t('voice_discard')}
          >
            <TrashIcon />
          </button>
          <VoiceNotePlayer
            blob={rec.recording.blob}
            peaks={rec.recording.peaks}
            durationMs={rec.recording.durationMs}
            disabled={sending}
            className="flex-1 px-1"
          />
          <button
            type="button"
            onClick={send}
            disabled={sending || disabled}
            className={`${roundBtn} bg-accent-500 hover:bg-accent-600`}
            aria-label={sending ? t('voice_sending') : label}
            title={sending ? t('voice_sending') : label}
          >
            {sending ? <Spinner /> : sendIcon === 'check' ? <CheckIcon /> : <SendIcon />}
          </button>
        </div>
        {sendFailed && <p className="px-3 text-xs text-heat-500">{t('voice_err_send')}</p>}
      </div>
    )
  }

  // idle / requesting / error
  const busy = rec.status === 'requesting'
  return (
    <div className="space-y-1">
      <div className={shell}>
        <button
          type="button"
          onClick={() => void rec.start()}
          disabled={busy || disabled}
          className={`${roundBtn} bg-accent-500 hover:bg-accent-600`}
          aria-label={t('voice_record')}
          title={t('voice_record')}
        >
          {busy ? <Spinner /> : <MicIcon />}
        </button>
        <span className="px-1 text-sm text-ink-500 dark:text-ink-400">
          {busy ? t('voice_requesting') : rec.status === 'error' ? t('voice_retry') : t('voice_record_hint')}
        </span>
      </div>
      {rec.error && <p className="px-3 text-xs text-heat-500">{t(ERROR_KEYS[rec.error])}</p>}
    </div>
  )
}
