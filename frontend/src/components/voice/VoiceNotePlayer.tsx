'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '@/hooks/useT'
import { PlaybackWaveform } from './Waveform'
import { PauseIcon, PlayIcon, Spinner } from './icons'

export function formatTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Decode a clip into `buckets` loudness bars plus its true duration. */
async function analyse(blob: Blob, buckets = 160): Promise<{ peaks: number[]; durationMs: number }> {
  const ctx = new AudioContext()
  try {
    const audio = await ctx.decodeAudioData(await blob.arrayBuffer())
    const data = audio.getChannelData(0)
    const size = Math.max(1, Math.floor(data.length / buckets))
    const peaks: number[] = []
    for (let i = 0; i < buckets; i++) {
      let sum = 0
      const end = Math.min(data.length, (i + 1) * size)
      for (let j = i * size; j < end; j++) sum += data[j] * data[j]
      peaks.push(Math.min(1, Math.sqrt(Math.sqrt(sum / size)) * 1.8))
    }
    return { peaks, durationMs: audio.duration * 1000 }
  } finally {
    void ctx.close().catch(() => {})
  }
}

/**
 * Plays an object URL. Progress uses the known clip length, because Chromium
 * reports `duration = Infinity` for MediaRecorder webm blobs.
 */
function usePlayback(url: string | null, durationMs: number) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState(false)
  const [positionMs, setPositionMs] = useState(0)

  useEffect(() => {
    setPlaying(false)
    setPositionMs(0)
    if (!url) return
    const audio = new Audio(url)
    audio.preload = 'auto'
    audioRef.current = audio
    let raf = 0
    const tick = () => {
      setPositionMs(Math.min(durationMs || Infinity, audio.currentTime * 1000))
      raf = requestAnimationFrame(tick)
    }
    const onPlay = () => {
      setPlaying(true)
      raf = requestAnimationFrame(tick)
    }
    const onPause = () => {
      setPlaying(false)
      cancelAnimationFrame(raf)
    }
    const onEnded = () => {
      onPause()
      audio.currentTime = 0
      setPositionMs(0)
    }
    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('ended', onEnded)
    return () => {
      cancelAnimationFrame(raf)
      audio.pause()
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('ended', onEnded)
      audio.src = ''
      audioRef.current = null
    }
  }, [url, durationMs])

  const toggle = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) void audio.play().catch(() => setPlaying(false))
    else audio.pause()
  }, [])

  const pause = useCallback(() => audioRef.current?.pause(), [])

  const seek = useCallback(
    (ratio: number) => {
      const audio = audioRef.current
      if (!audio || !durationMs) return
      audio.currentTime = (ratio * durationMs) / 1000
      setPositionMs(ratio * durationMs)
    },
    [durationMs],
  )

  return { playing, positionMs, toggle, pause, seek }
}

interface Props {
  /** The clip itself, or a loader for one (e.g. an authenticated download). */
  blob?: Blob
  load?: () => Promise<Blob>
  /** Known waveform/length (from the recorder); decoded from the clip when missing. */
  peaks?: number[]
  durationMs?: number
  /** Pauses playback and blocks interaction. */
  disabled?: boolean
  className?: string
}

/** Play button + seekable waveform + time. Lays out LTR regardless of page direction. */
export function VoiceNotePlayer({ blob, load, peaks, durationMs, disabled, className = '' }: Props) {
  const t = useT()
  const [clip, setClip] = useState<Blob | null>(blob ?? null)
  const [meta, setMeta] = useState<{ peaks: number[]; durationMs: number } | null>(
    peaks && durationMs ? { peaks, durationMs } : null,
  )
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  // Resolve the clip.
  useEffect(() => {
    if (blob) {
      setClip(blob)
      return
    }
    if (!load) return
    let alive = true
    load()
      .then((b) => alive && setClip(b))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
    // `load` is usually an inline closure; only reload when the clip identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blob])

  // Object URL for the clip.
  useEffect(() => {
    if (!clip) return
    const u = URL.createObjectURL(clip)
    setUrl(u)
    return () => URL.revokeObjectURL(u)
  }, [clip])

  // Waveform + duration, when the caller didn't supply them.
  useEffect(() => {
    if (!clip || meta) return
    let alive = true
    analyse(clip)
      .then((m) => alive && setMeta(m))
      .catch(() => alive && setMeta({ peaks: [], durationMs: 0 }))
    return () => {
      alive = false
    }
  }, [clip, meta])

  const total = meta?.durationMs ?? 0
  const player = usePlayback(url, total)
  const ready = Boolean(url && meta)

  const { pause } = player
  useEffect(() => {
    if (disabled) pause()
  }, [disabled, pause])

  const progress = total > 0 ? player.positionMs / total : 0

  return (
    <div dir="ltr" className={`flex min-w-0 items-center gap-3 ${className}`}>
      <button
        type="button"
        onClick={player.toggle}
        disabled={!ready || disabled || failed}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-50 text-accent-700 transition hover:bg-accent-100 disabled:opacity-50 dark:bg-accent-900/40 dark:text-accent-300"
        aria-label={player.playing ? t('voice_pause') : t('voice_play')}
      >
        {!ready && !failed ? <Spinner size={14} /> : player.playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <PlaybackWaveform
        peaks={meta?.peaks ?? []}
        progress={progress}
        onSeek={ready && !disabled ? player.seek : undefined}
        label={t('voice_play')}
        className="min-w-0 flex-1 text-accent-500"
      />
      <span className="w-9 shrink-0 text-end text-xs tabular-nums text-ink-500 dark:text-ink-400">
        {failed ? '—' : formatTime(player.playing || player.positionMs > 0 ? player.positionMs : total)}
      </span>
    </div>
  )
}
