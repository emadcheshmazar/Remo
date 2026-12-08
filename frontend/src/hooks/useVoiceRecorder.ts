'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

export type RecorderStatus = 'idle' | 'requesting' | 'recording' | 'recorded' | 'error'
export type RecorderError = 'unsupported' | 'permission_denied' | 'no_device' | 'unknown'

export interface VoiceRecording {
  blob: Blob
  mimeType: string
  durationMs: number
  /** Normalised loudness samples (0..1), one per SAMPLE_INTERVAL_MS. */
  peaks: number[]
}

interface Options {
  /** Recording stops by itself after this long. Default: 2 minutes. */
  maxDurationMs?: number
}

export const SAMPLE_INTERVAL_MS = 50

// First match wins. Opus/webm on Chromium & Firefox, mp4 on Safari.
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

function pickMimeType(): string | undefined {
  return MIME_CANDIDATES.find((t) => MediaRecorder.isTypeSupported(t))
}

function toRecorderError(e: unknown): RecorderError {
  const name = e instanceof DOMException ? e.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission_denied'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no_device'
  return 'unknown'
}

/** RMS of a time-domain frame, mapped to a perceptually friendlier 0..1. */
function levelOf(frame: Float32Array): number {
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  const rms = Math.sqrt(sum / frame.length)
  return Math.min(1, Math.sqrt(rms) * 1.8)
}

/**
 * Microphone recorder with live loudness sampling.
 *
 * `livePeaks` is a ref (not state) so a canvas can read it every frame
 * without re-rendering the tree.
 */
export function useVoiceRecorder({ maxDurationMs = 120_000 }: Options = {}) {
  const [status, setStatus] = useState<RecorderStatus>('idle')
  const [error, setError] = useState<RecorderError | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [recording, setRecording] = useState<VoiceRecording | null>(null)

  const livePeaks = useRef<number[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const mountedRef = useRef(true)

  const releaseMedia = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    void ctxRef.current?.close().catch(() => {})
    ctxRef.current = null
    recorderRef.current = null
  }, [])

  const stop = useCallback(() => {
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') rec.stop()
  }, [])

  /** Stop without keeping anything. */
  const cancel = useCallback(() => {
    const rec = recorderRef.current
    if (rec) {
      rec.onstop = null
      if (rec.state !== 'inactive') rec.stop()
    }
    releaseMedia()
    livePeaks.current = []
    setElapsedMs(0)
    setStatus('idle')
  }, [releaseMedia])

  /** Drop the finished recording and go back to idle. */
  const reset = useCallback(() => {
    cancel()
    setRecording(null)
    setError(null)
  }, [cancel])

  const start = useCallback(async () => {
    if (recorderRef.current) return
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setError('unsupported')
      setStatus('error')
      return
    }

    setRecording(null)
    setError(null)
    setElapsedMs(0)
    setStatus('requesting')

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
    } catch (e) {
      if (!mountedRef.current) return
      setError(toRecorderError(e))
      setStatus('error')
      return
    }
    if (!mountedRef.current) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }

    try {
      const ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      ctx.createMediaStreamSource(stream).connect(analyser)
      const frame = new Float32Array(analyser.fftSize)

      const mimeType = pickMimeType()
      const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      const chunks: Blob[] = []
      livePeaks.current = []

      streamRef.current = stream
      ctxRef.current = ctx
      recorderRef.current = rec

      let startedAt = 0

      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data)
      }
      rec.onstop = () => {
        const durationMs = performance.now() - startedAt
        releaseMedia()
        if (!mountedRef.current) return
        const type = rec.mimeType || mimeType || 'audio/webm'
        const blob = new Blob(chunks, { type })
        setRecording({ blob, mimeType: type, durationMs, peaks: [...livePeaks.current] })
        setElapsedMs(durationMs)
        setStatus('recorded')
      }

      rec.start(250)
      startedAt = performance.now()
      timerRef.current = setInterval(() => {
        analyser.getFloatTimeDomainData(frame)
        livePeaks.current.push(levelOf(frame))
        const elapsed = performance.now() - startedAt
        setElapsedMs(elapsed)
        if (elapsed >= maxDurationMs) stop()
      }, SAMPLE_INTERVAL_MS)

      setStatus('recording')
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop())
      releaseMedia()
      setError(toRecorderError(e))
      setStatus('error')
    }
  }, [maxDurationMs, releaseMedia, stop])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const rec = recorderRef.current
      if (rec) {
        rec.onstop = null
        if (rec.state !== 'inactive') rec.stop()
      }
      releaseMedia()
    }
  }, [releaseMedia])

  return { status, error, elapsedMs, maxDurationMs, recording, livePeaks, start, stop, cancel, reset }
}
