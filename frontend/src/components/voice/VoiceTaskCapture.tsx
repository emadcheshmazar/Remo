'use client'

import { useEffect, useRef, useState } from 'react'
import { useVoiceRecorder, type RecorderError, type VoiceRecording } from '@/hooks/useVoiceRecorder'
import { useT } from '@/hooks/useT'
import type { TKey } from '@/utils/translations'
import {
  streamVoiceDraft,
  VoiceDraftError,
  type MediaTaskDraft,
  type VoiceDraftContext,
} from '@/services/voiceDraft.service'
import { LiveWaveform } from './Waveform'
import { VoiceNotePlayer, formatTime } from './VoiceNotePlayer'
import { recordingToFile } from './VoiceRecorder'
import { CheckIcon, MicIcon, Spinner, StopIcon, TrashIcon } from './icons'

interface Props {
  context: VoiceDraftContext
  /** AI finished: pre-fill the form. `file` is the voice to attach on save. */
  onDraft: (draft: MediaTaskDraft, file: File) => void
  /** The voice was discarded after a draft was applied (detach it). */
  onReset?: () => void
  className?: string
}

/** How long "response arrived" stays on screen before the panel collapses. */
const ARRIVED_MS = 700

const RECORDER_ERRORS: Record<RecorderError, TKey> = {
  unsupported: 'voice_err_unsupported',
  permission_denied: 'voice_err_permission',
  no_device: 'voice_err_no_device',
  unknown: 'voice_err_unknown',
}

const AUDIO_ERRORS = new Set([
  'audio_too_large', 'request_too_large', 'unsupported_audio_format', 'invalid_audio', 'empty_audio', 'http_413', 'http_415',
])
const BUSY_ERRORS = new Set([
  'server_busy', 'upstream_rate_limited', 'upstream_unavailable', 'upstream_timeout', 'generation_timeout',
])

function aiErrorKey(code: string): TKey {
  if (code === 'not_configured') return 'voice_ai_err_not_configured'
  if (code === 'no_task_content') return 'voice_ai_err_no_content'
  if (AUDIO_ERRORS.has(code)) return 'voice_ai_err_bad_audio'
  if (BUSY_ERRORS.has(code)) return 'voice_ai_err_busy'
  if (code === 'timeout') return 'voice_ai_err_timeout'
  if (code === 'network' || code === 'unreachable') return 'voice_ai_err_network'
  return 'voice_ai_err_generic'
}

type Phase =
  | { kind: 'capture' } // idle / requesting / recording — driven by the recorder
  | { kind: 'recorded' }
  /** sending → accepted (AI working) → arrived (result in, form filled) */
  | { kind: 'processing'; status: 'sending' | 'accepted' | 'arrived'; startedAt: number }
  | { kind: 'ready'; draft: MediaTaskDraft }
  | { kind: 'failed'; code: string }

const SparkIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M12 2l1.8 5.6L19.5 9.5l-5.7 1.9L12 17l-1.8-5.6L4.5 9.5l5.7-1.9L12 2Zm7 12l.9 2.6 2.6.9-2.6.9L19 21l-.9-2.6-2.6-.9 2.6-.9L19 14ZM5 15l.7 1.8 1.8.7-1.8.7L5 20l-.7-1.8-1.8-.7 1.8-.7L5 15Z" />
  </svg>
)

/**
 * Big "say the task" panel at the top of the create sheet:
 * record → listen back → send to AI → wait (SSE) → form pre-filled.
 */
export function VoiceTaskCapture({ context, onDraft, onReset, className = '' }: Props) {
  const t = useT()
  const rec = useVoiceRecorder()
  const [phase, setPhase] = useState<Phase>({ kind: 'capture' })
  const [now, setNow] = useState(() => Date.now())
  const abortRef = useRef<AbortController | null>(null)
  const recording = useRef<VoiceRecording | null>(null)
  const fileRef = useRef<File | null>(null)

  // Recorder finished → "recorded".
  useEffect(() => {
    if (rec.status === 'recorded' && rec.recording && phase.kind === 'capture') {
      recording.current = rec.recording
      fileRef.current = recordingToFile(rec.recording)
      setPhase({ kind: 'recorded' })
    }
  }, [rec.status, rec.recording, phase.kind])

  // Elapsed-time ticker while processing.
  useEffect(() => {
    if (phase.kind !== 'processing') return
    const id = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(id)
  }, [phase.kind])

  useEffect(() => () => abortRef.current?.abort(), [])

  const process = async () => {
    const file = fileRef.current
    if (!file) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setNow(Date.now())
    setPhase({ kind: 'processing', status: 'sending', startedAt: Date.now() })
    const setStatus = (status: 'accepted' | 'arrived') =>
      setPhase((p) => (p.kind === 'processing' ? { ...p, status } : p))

    let draft: MediaTaskDraft | null = null
    try {
      await streamVoiceDraft(
        file,
        context,
        (event) => {
          if (event.type === 'accepted') setStatus('accepted')
          if (event.type === 'result') draft = event.draft
        },
        controller.signal,
      )
      if (!draft) throw new VoiceDraftError('invalid_response', 'no draft')
      const result: MediaTaskDraft = draft
      // Fill the form right away; keep "response arrived" visible for a beat.
      onDraft(result, file)
      setStatus('arrived')
      setTimeout(() => {
        if (!controller.signal.aborted) setPhase({ kind: 'ready', draft: result })
      }, ARRIVED_MS)
    } catch (e) {
      if (controller.signal.aborted) return
      setPhase({ kind: 'failed', code: e instanceof VoiceDraftError ? e.code : 'internal' })
    }
  }

  const startOver = () => {
    abortRef.current?.abort()
    const hadDraft = phase.kind === 'ready'
    recording.current = null
    fileRef.current = null
    rec.reset()
    setPhase({ kind: 'capture' })
    if (hadDraft) onReset?.()
  }

  const cancelProcessing = () => {
    abortRef.current?.abort()
    setPhase({ kind: 'recorded' })
  }

  const card = `relative overflow-hidden rounded-2xl border border-accent-200/70 bg-gradient-to-b from-accent-50 to-white p-4 dark:border-accent-900/50 dark:from-accent-950/40 dark:to-ink-900 ${className}`

  /* ---------- capture: idle / requesting / recording ---------- */
  if (phase.kind === 'capture') {
    if (rec.status === 'recording') {
      const nearLimit = rec.maxDurationMs - rec.elapsedMs < 10_000
      return (
        <div className={card}>
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-medium text-heat-600">
              <span className="relative flex h-2.5 w-2.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-heat-500 opacity-60" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-heat-500" />
              </span>
              {t('voice_listening')}
            </span>
            <span dir="ltr" className={`text-lg font-semibold tabular-nums ${nearLimit ? 'text-heat-500' : 'text-ink-700 dark:text-ink-200'}`}>
              {formatTime(rec.elapsedMs)}
            </span>
          </div>
          <div dir="ltr" className="my-4">
            <LiveWaveform peaks={rec.livePeaks} heightClass="h-16" className="text-heat-500" />
          </div>
          <div className="flex items-center justify-center gap-6">
            <button
              type="button"
              onClick={rec.cancel}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-400 transition hover:bg-ink-100 hover:text-heat-500 dark:hover:bg-ink-800"
              aria-label={t('voice_cancel')}
              title={t('voice_cancel')}
            >
              <TrashIcon />
            </button>
            <button
              type="button"
              onClick={rec.stop}
              className="inline-flex h-16 w-16 items-center justify-center rounded-full bg-heat-500 text-white shadow-lift transition hover:bg-heat-600 active:scale-95"
              aria-label={t('voice_stop')}
              title={t('voice_stop')}
            >
              <StopIcon />
            </button>
            <span className="h-11 w-11" />
          </div>
        </div>
      )
    }

    const busy = rec.status === 'requesting'
    return (
      <div className={card}>
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <button
            type="button"
            onClick={() => void rec.start()}
            disabled={busy}
            className="group relative inline-flex h-16 w-16 items-center justify-center rounded-full bg-accent-600 text-white shadow-lift transition hover:bg-accent-700 active:scale-95 disabled:opacity-60 dark:bg-accent-500 dark:text-ink-950"
            aria-label={t('voice_record')}
          >
            <span className="absolute inset-0 rounded-full ring-8 ring-accent-500/15 transition group-hover:ring-accent-500/25" />
            {busy ? <Spinner size={22} /> : <span className="scale-125"><MicIcon /></span>}
          </button>
          <div>
            <p className="font-display text-base font-semibold text-ink-900 dark:text-ink-50">{t('voice_ai_title')}</p>
            <p className="mt-0.5 text-xs text-ink-500 dark:text-ink-400">
              {busy ? t('voice_requesting') : t('voice_ai_hint')}
            </p>
          </div>
          {rec.error && <p className="text-xs text-heat-600">{t(RECORDER_ERRORS[rec.error])}</p>}
        </div>
      </div>
    )
  }

  const rc = recording.current
  const player = rc && (
    <VoiceNotePlayer
      blob={rc.blob}
      peaks={rc.peaks}
      durationMs={rc.durationMs}
      disabled={phase.kind === 'processing'}
      className="flex-1"
    />
  )

  /* ---------- recorded: listen back, then send ---------- */
  if (phase.kind === 'recorded') {
    return (
      <div className={card}>
        <div className="flex items-center gap-2 rounded-xl bg-white/80 px-3 py-2 dark:bg-ink-900/60">
          {player}
          <button
            type="button"
            onClick={startOver}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-heat-500 dark:hover:bg-ink-800"
            aria-label={t('voice_discard')}
            title={t('voice_discard')}
          >
            <TrashIcon />
          </button>
        </div>
        <button type="button" onClick={process} className="remo-btn-primary mt-3 w-full !py-2.5">
          <SparkIcon />
          {t('voice_ai_process')}
        </button>
      </div>
    )
  }

  /* ---------- processing: one waiting state, no fake steps ---------- */
  if (phase.kind === 'processing') {
    const seconds = Math.max(0, Math.floor((now - phase.startedAt) / 1000))
    const arrived = phase.status === 'arrived'
    return (
      <div className={card} aria-live="polite" aria-busy={!arrived}>
        <div className="flex items-center gap-2 rounded-xl bg-white/80 px-3 py-2 dark:bg-ink-900/60">{player}</div>
        <div className="mt-4 flex items-center gap-3">
          <span
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
              arrived
                ? 'bg-accent-600 text-white dark:bg-accent-500 dark:text-ink-950'
                : 'bg-accent-100 text-accent-700 dark:bg-accent-900/50 dark:text-accent-300'
            }`}
          >
            {arrived ? <CheckIcon /> : <Spinner size={20} />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-ink-900 dark:text-ink-50">
              {arrived
                ? t('voice_ai_arrived')
                : phase.status === 'sending'
                  ? t('voice_ai_sending')
                  : t('voice_ai_processing')}
            </p>
            <p className="text-xs text-ink-500 dark:text-ink-400">
              {arrived ? t('voice_ai_filling') : t('voice_ai_wait_hint')}
            </p>
          </div>
          {!arrived && <span dir="ltr" className="text-xs tabular-nums text-ink-400">{seconds}s</span>}
        </div>
        <div dir="ltr" className="mt-3 h-1 overflow-hidden rounded-full bg-accent-100 dark:bg-accent-900/40">
          <div className={`h-full rounded-full bg-accent-500 ${arrived ? 'w-full transition-all duration-300' : 'w-1/3 animate-indeterminate'}`} />
        </div>
        {!arrived && (
          <button type="button" onClick={cancelProcessing} className="remo-btn-ghost mt-2 w-full text-xs">
            {t('cancel')}
          </button>
        )}
      </div>
    )
  }

  /* ---------- failed ---------- */
  if (phase.kind === 'failed') {
    return (
      <div className={card}>
        <div className="flex items-center gap-2 rounded-xl bg-white/80 px-3 py-2 dark:bg-ink-900/60">{player}</div>
        <p role="alert" className="mt-3 text-sm text-heat-600">{t(aiErrorKey(phase.code))}</p>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={process} className="remo-btn-primary flex-1">{t('voice_retry')}</button>
          <button type="button" onClick={startOver} className="remo-btn-secondary">{t('voice_ai_rerecord')}</button>
        </div>
      </div>
    )
  }

  /* ---------- ready: form has been filled ---------- */
  const { draft } = phase
  const confidence = Math.round(draft.confidence * 100)
  const lowConfidence = draft.confidence < 0.7
  return (
    <div className={card}>
      <div className="flex items-center gap-2 rounded-xl bg-white/80 px-3 py-2 dark:bg-ink-900/60">
        {player}
        <button
          type="button"
          onClick={startOver}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-ink-100 hover:text-heat-500 dark:hover:bg-ink-800"
          aria-label={t('voice_ai_rerecord')}
          title={t('voice_ai_rerecord')}
        >
          <TrashIcon />
        </button>
      </div>
      <div className="mt-3 flex items-center gap-2 text-sm font-medium text-accent-700 dark:text-accent-300">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent-600 text-white dark:bg-accent-500 dark:text-ink-950">
          <span className="scale-[0.7]"><CheckIcon /></span>
        </span>
        {t('voice_ai_filled')}
        <span
          className={`ms-auto rounded-full px-2 py-0.5 text-[11px] tabular-nums ${lowConfidence ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300' : 'bg-accent-100 text-accent-700 dark:bg-accent-900/40 dark:text-accent-300'}`}
          title={t('voice_ai_confidence')}
        >
          {t('voice_ai_confidence')} {confidence}%
        </span>
      </div>
      {draft.transcript && (
        <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-ink-500 dark:text-ink-400">«{draft.transcript}»</p>
      )}
      {(draft.ambiguities?.length ?? 0) > 0 && (
        <ul className="mt-2 space-y-0.5 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          {draft.ambiguities!.map((a) => <li key={a}>• {a}</li>)}
        </ul>
      )}
    </div>
  )
}
