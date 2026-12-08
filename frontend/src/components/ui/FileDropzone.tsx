'use client'

import { useId, useRef, useState } from 'react'
import { useT } from '@/hooks/useT'

interface Props {
  /** Comma-separated extensions, e.g. ".xlsx" or ".png,.jpg". */
  accept: string
  maxSizeMb: number
  onFile: (file: File) => void
  disabled?: boolean
  hint?: string
}

function extensionOk(file: File, accept: string): boolean {
  const allowed = accept
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  if (allowed.length === 0) return true
  const name = file.name.toLowerCase()
  return allowed.some((ext) => name.endsWith(ext))
}

/** Generic drag & drop + browse file input. Validates extension and size
 * before handing the file on, so a wrong file never triggers a request. */
export function FileDropzone({ accept, maxSizeMb, onFile, disabled, hint }: Props) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')

  const take = (file: File | undefined) => {
    if (!file || disabled) return
    if (!extensionOk(file, accept)) {
      setError(`${t('dropzone_err_type')} ${accept}`)
      return
    }
    if (file.size > maxSizeMb * 1024 * 1024) {
      setError(`${t('dropzone_err_size')} ${maxSizeMb}`)
      return
    }
    setError('')
    onFile(file)
  }

  const open = () => {
    if (!disabled) inputRef.current?.click()
  }

  return (
    <div>
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-disabled={disabled || undefined}
        aria-describedby={error ? errorId : undefined}
        onClick={open}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            open()
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          if (!disabled) setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          take(e.dataTransfer.files?.[0])
        }}
        className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 ${
          disabled
            ? 'cursor-not-allowed border-ink-200 opacity-60 dark:border-ink-700'
            : dragging
              ? 'cursor-copy border-accent-500 bg-accent-50 dark:border-accent-400 dark:bg-accent-900/30'
              : error
                ? 'cursor-pointer border-red-300 hover:border-red-400 dark:border-red-800'
                : 'cursor-pointer border-ink-200 hover:border-accent-400 hover:bg-accent-50/40 dark:border-ink-700 dark:hover:border-accent-500 dark:hover:bg-ink-800/40'
        }`}
      >
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-accent-50 text-lg text-accent-700 dark:bg-accent-900/40 dark:text-accent-200">
          ⇪
        </span>
        <span className="text-sm font-medium text-ink-800 dark:text-ink-100">
          {dragging ? t('dropzone_release') : t('dropzone_prompt')}
        </span>
        {hint && <span className="text-xs text-ink-500 dark:text-ink-400">{hint}</span>}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        disabled={disabled}
        onChange={(e) => {
          take(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      {error && (
        <p id={errorId} role="alert" className="mt-2 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  )
}
