'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { TaskLabel } from '@/types'
import { useT } from '@/hooks/useT'
import {
  JALALI_MONTHS,
  isoToJalali,
  jalaliMonthDays,
  jalaliToIso,
  todayJalali,
} from '@/utils/jalali'
import { formatDue } from '../taskUi'

/* ---------- cell shell ---------- */

/** Table cell carrying the grid state colours: dirty → amber background,
 * missing required value → red outline, both → amber + red outline. */
export function GridCell({
  dirty,
  missing,
  className = '',
  children,
}: {
  dirty?: boolean
  missing?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <td
      className={`px-2 py-2 align-top ${dirty ? 'bg-amber-50 dark:bg-amber-950/30' : ''} ${
        missing ? 'outline outline-2 -outline-offset-2 outline-red-400 dark:outline-red-500/80' : ''
      } ${className}`}
    >
      {children}
    </td>
  )
}

const displayBtn =
  'block w-full min-h-[28px] rounded-md px-1.5 py-1 text-start transition hover:bg-ink-100/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 dark:hover:bg-ink-800/60'
const cellInput =
  'w-full rounded-md border border-accent-400 bg-white px-1.5 py-1 text-sm text-ink-900 focus:outline-none focus:ring-2 focus:ring-accent-500/40 dark:bg-ink-950 dark:text-ink-50'
const invalidInput = '!border-red-400 !ring-red-400/40'

function Empty() {
  return <span className="text-ink-300 dark:text-ink-600">—</span>
}

/* ---------- inline text ---------- */

type Validate = (text: string) => { value: string | number | null } | { error: string }

/** Click-to-edit single-line text. Enter/blur commits, Escape cancels.
 * An invalid value keeps the editor open with the message. */
export function TextCell({
  value,
  editable,
  onCommit,
  validate,
  display,
  className = '',
  inputClassName = '',
  ariaLabel,
}: {
  value: string
  editable: boolean
  onCommit: (value: string | number | null) => void
  validate?: Validate
  display?: React.ReactNode
  className?: string
  inputClassName?: string
  ariaLabel: string
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState('')
  // Set on Enter/Escape so a blur fired while the input unmounts is ignored.
  const doneRef = useRef(false)

  const shown = display ?? (value ? value : <Empty />)
  if (!editable) return <div className={`px-1.5 py-1 ${className}`}>{shown}</div>

  if (!editing) {
    return (
      <button
        type="button"
        title={t('grid_edit_hint')}
        aria-label={ariaLabel}
        onClick={() => { setDraft(value); setError(''); doneRef.current = false; setEditing(true) }}
        className={`${displayBtn} ${className}`}
      >
        {shown}
      </button>
    )
  }

  const commit = () => {
    if (doneRef.current) return
    const result = validate ? validate(draft) : { value: draft.trim() || null }
    if ('error' in result) {
      setError(result.error)
      return
    }
    doneRef.current = true
    onCommit(result.value)
    setEditing(false)
  }

  return (
    <div>
      <input
        autoFocus
        aria-label={ariaLabel}
        aria-invalid={!!error || undefined}
        value={draft}
        onChange={(e) => { setDraft(e.target.value); if (error) setError('') }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          if (e.key === 'Escape') { e.preventDefault(); doneRef.current = true; setEditing(false) }
        }}
        className={`${cellInput} ${error ? invalidInput : ''} ${inputClassName}`}
      />
      {error && <p className="mt-1 text-[11px] leading-tight text-red-600 dark:text-red-400">{error}</p>}
    </div>
  )
}

/* ---------- native select ---------- */

export function SelectCell({
  value,
  options,
  editable,
  onChange,
  display,
  ariaLabel,
}: {
  value: string
  options: { value: string; label: string }[]
  editable: boolean
  onChange: (value: string) => void
  display: React.ReactNode
  ariaLabel: string
}) {
  if (!editable) return <div className="px-1.5 py-1">{display}</div>
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full min-w-[110px] cursor-pointer rounded-md border border-transparent bg-transparent px-1 py-1 text-sm text-ink-800 hover:border-ink-200 focus:border-accent-400 focus:outline-none focus:ring-2 focus:ring-accent-500/30 dark:text-ink-100 dark:hover:border-ink-700"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  )
}

/* ---------- popover (portaled: the table scroller would clip it) ---------- */

function Popover({
  anchor,
  onClose,
  width = 300,
  children,
}: {
  anchor: HTMLElement | null
  onClose: () => void
  width?: number
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  const place = useCallback(() => {
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))
    setPos({ top: rect.bottom + 4, left })
  }, [anchor, width])

  useLayoutEffect(() => { place() }, [place])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (ref.current?.contains(target) || anchor?.contains(target)) return
      onClose()
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [anchor, onClose, place])

  if (!pos) return null
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      style={{ top: pos.top, left: pos.left, width }}
      className="fixed z-50 rounded-xl border border-ink-200 bg-white p-3 shadow-lift animate-fade-up dark:border-ink-700 dark:bg-ink-900"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}
    >
      {children}
    </div>,
    document.body,
  )
}

function usePopover() {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  return { anchor, open: !!anchor, setAnchor, close }
}

/* ---------- description (textarea popover) ---------- */

export function TextareaCell({
  value,
  editable,
  onCommit,
  ariaLabel,
}: {
  value: string
  editable: boolean
  onCommit: (value: string | null) => void
  ariaLabel: string
}) {
  const t = useT()
  const pop = usePopover()
  const [draft, setDraft] = useState(value)
  const shown = value ? <span className="line-clamp-2 text-ink-600 dark:text-ink-300">{value}</span> : <Empty />

  if (!editable) return <div className="px-1.5 py-1 max-w-[260px]">{shown}</div>

  const save = () => {
    onCommit(draft.trim() || null)
    pop.close()
  }

  return (
    <>
      <button
        type="button"
        title={t('grid_edit_hint')}
        aria-label={ariaLabel}
        aria-expanded={pop.open}
        onClick={(e) => { setDraft(value); pop.setAnchor(e.currentTarget) }}
        className={`${displayBtn} max-w-[260px]`}
      >
        {shown}
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close} width={360}>
          <textarea
            autoFocus
            aria-label={ariaLabel}
            rows={6}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) save() }}
            className="remo-input min-h-[120px] text-sm"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={pop.close} className="remo-btn-ghost !px-2 !py-1 text-xs">{t('cancel')}</button>
            <button type="button" onClick={save} className="remo-btn-primary !px-3 !py-1 text-xs">{t('confirm')}</button>
          </div>
        </Popover>
      )}
    </>
  )
}

/* ---------- due date (Jalali picker popover) ---------- */

export function DateCell({
  value,
  editable,
  onCommit,
  ariaLabel,
}: {
  value: string | null
  editable: boolean
  onCommit: (value: string | null) => void
  ariaLabel: string
}) {
  const t = useT()
  const pop = usePopover()
  const [parts, setParts] = useState<[number, number, number]>(todayJalali())
  const shown = value ? <span className="whitespace-nowrap">{formatDue(value)}</span> : <Empty />

  if (!editable) return <div className="px-1.5 py-1">{shown}</div>

  const [jy, jm, jd] = parts
  const days = jalaliMonthDays(jy, jm)
  const safeDay = Math.min(jd, days)

  return (
    <>
      <button
        type="button"
        title={t('grid_edit_hint')}
        aria-label={ariaLabel}
        aria-expanded={pop.open}
        onClick={(e) => {
          setParts(value ? isoToJalali(value.slice(0, 10)) : todayJalali())
          pop.setAnchor(e.currentTarget)
        }}
        className={displayBtn}
      >
        {shown}
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close} width={280}>
          <div className="flex gap-1.5">
            <select aria-label={ariaLabel} value={safeDay} onChange={(e) => setParts([jy, jm, Number(e.target.value)])} className="remo-input !px-2 text-sm">
              {Array.from({ length: days }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <select value={jm} onChange={(e) => setParts([jy, Number(e.target.value), jd])} className="remo-input !px-2 text-sm">
              {JALALI_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </select>
            <select value={jy} onChange={(e) => setParts([Number(e.target.value), jm, jd])} className="remo-input !px-2 text-sm">
              {[jy - 1, jy, jy + 1, jy + 2].map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
          </div>
          <div className="mt-2 flex justify-between gap-2">
            <button
              type="button"
              onClick={() => { onCommit(null); pop.close() }}
              className="remo-btn-ghost !px-2 !py-1 text-xs"
            >
              {t('grid_clear')}
            </button>
            <button
              type="button"
              onClick={() => { onCommit(jalaliToIso(jy, jm, safeDay)); pop.close() }}
              className="remo-btn-primary !px-3 !py-1 text-xs"
            >
              {t('confirm')}
            </button>
          </div>
        </Popover>
      )}
    </>
  )
}

/* ---------- labels (multi-select popover) ---------- */

export function LabelsCell({
  value,
  labels,
  editable,
  onCommit,
  ariaLabel,
}: {
  value: string[]
  labels: TaskLabel[]
  editable: boolean
  onCommit: (value: string[]) => void
  ariaLabel: string
}) {
  const t = useT()
  const pop = usePopover()
  const chosen = labels.filter((label) => value.includes(label.id))
  const shown = chosen.length ? (
    <span className="flex flex-wrap gap-1">
      {chosen.map((label) => (
        <span key={label.id} className="remo-chip text-white" style={{ background: label.color }}>{label.title}</span>
      ))}
    </span>
  ) : <Empty />

  if (!editable) return <div className="px-1.5 py-1">{shown}</div>

  const toggle = (id: string) => {
    onCommit(value.includes(id) ? value.filter((item) => item !== id) : [...value, id])
  }

  return (
    <>
      <button
        type="button"
        title={t('grid_edit_hint')}
        aria-label={ariaLabel}
        aria-expanded={pop.open}
        onClick={(e) => pop.setAnchor(e.currentTarget)}
        className={`${displayBtn} min-w-[90px]`}
      >
        {shown}
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close} width={240}>
          <div className="max-h-60 space-y-1 overflow-y-auto">
            {labels.length === 0 && <Empty />}
            {labels.map((label) => (
              <label key={label.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-sm hover:bg-ink-50 dark:hover:bg-ink-800">
                <input
                  type="checkbox"
                  checked={value.includes(label.id)}
                  onChange={() => toggle(label.id)}
                  className="rounded border-ink-300 text-accent-700 focus:ring-accent-500"
                />
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: label.color }} />
                <span className="text-ink-800 dark:text-ink-100">{label.title}</span>
              </label>
            ))}
          </div>
          <div className="mt-2 flex justify-end">
            <button type="button" onClick={pop.close} className="remo-btn-secondary !px-3 !py-1 text-xs">{t('close')}</button>
          </div>
        </Popover>
      )}
    </>
  )
}
