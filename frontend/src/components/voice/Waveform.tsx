'use client'

import { useEffect, useRef, type MutableRefObject } from 'react'

const BAR_W = 3
const GAP = 2
const MIN_BAR = 2

/**
 * Bars take the canvas's CSS `color` (so `text-*` / `dark:text-*` classes work);
 * unplayed bars are drawn at reduced opacity.
 */
function setupCanvas(canvas: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1
  const { width, height } = canvas.getBoundingClientRect()
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
  }
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = getComputedStyle(canvas).color
  return { ctx, width, height, slots: Math.max(1, Math.floor((width + GAP) / (BAR_W + GAP))) }
}

function drawBar(ctx: CanvasRenderingContext2D, i: number, level: number, height: number) {
  const h = Math.max(MIN_BAR, level * height)
  const x = i * (BAR_W + GAP)
  const y = (height - h) / 2
  ctx.beginPath()
  ctx.roundRect(x, y, BAR_W, h, BAR_W / 2)
  ctx.fill()
}

/** Bucket `peaks` into `n` bars, keeping each bucket's maximum. */
function resample(peaks: number[], n: number): number[] {
  if (peaks.length === 0) return new Array(n).fill(0)
  const out = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * peaks.length) / n)
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / n))
    let max = 0
    for (let j = from; j < to && j < peaks.length; j++) max = Math.max(max, peaks[j])
    out[i] = max
  }
  // Stretch so the loudest bar reaches the top: short or quiet clips stay readable.
  const top = Math.max(...out)
  return top > 0.05 ? out.map((v) => v / top) : out
}

/** Scrolling waveform while recording: newest sample on the right. */
export function LiveWaveform({
  peaks,
  className = '',
  heightClass = 'h-10',
}: {
  peaks: MutableRefObject<number[]>
  className?: string
  heightClass?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let raf = 0
    const draw = () => {
      const canvas = canvasRef.current
      if (canvas) {
        const { ctx, height, slots } = setupCanvas(canvas)
        const data = peaks.current
        const visible = data.slice(-slots)
        const offset = slots - visible.length
        ctx.globalAlpha = 0.25
        for (let i = 0; i < offset; i++) drawBar(ctx, i, 0, height)
        ctx.globalAlpha = 1
        visible.forEach((v, i) => drawBar(ctx, offset + i, v, height))
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [peaks])

  return <canvas ref={canvasRef} className={`block w-full ${heightClass} ${className}`} aria-hidden />
}

/** Static waveform of a finished clip, filled up to `progress` (0..1); click to seek. */
export function PlaybackWaveform({
  peaks,
  progress,
  onSeek,
  className = '',
  label,
}: {
  peaks: number[]
  progress: number
  onSeek?: (ratio: number) => void
  className?: string
  label?: string
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const draw = () => {
      const { ctx, height, slots } = setupCanvas(canvas)
      const bars = resample(peaks, slots)
      const playedUpTo = progress * slots
      bars.forEach((v, i) => {
        ctx.globalAlpha = i < playedUpTo ? 1 : 0.3
        drawBar(ctx, i, v, height)
      })
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [peaks, progress])

  const seekFromPointer = (clientX: number) => {
    const canvas = canvasRef.current
    if (!canvas || !onSeek) return
    const { left, width } = canvas.getBoundingClientRect()
    onSeek(Math.min(1, Math.max(0, (clientX - left) / width)))
  }

  return (
    <canvas
      ref={canvasRef}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      tabIndex={onSeek ? 0 : -1}
      onPointerDown={(e) => seekFromPointer(e.clientX)}
      onKeyDown={(e) => {
        if (!onSeek) return
        if (e.key === 'ArrowRight') onSeek(Math.min(1, progress + 0.05))
        if (e.key === 'ArrowLeft') onSeek(Math.max(0, progress - 0.05))
      }}
      className={`block h-10 w-full ${onSeek ? 'cursor-pointer' : ''} rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-400/60 ${className}`}
    />
  )
}
