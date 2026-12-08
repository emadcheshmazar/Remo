'use client'

import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileDropzone } from '@/components/ui/FileDropzone'
import { tasksService } from '@/services/tasks.service'
import { useT } from '@/hooks/useT'
import { getErrorMessage } from '@/utils/errors'
import type { ImportResult } from '@/types'

interface Props {
  open: boolean
  onClose: () => void
  onImported: (ids: string[]) => void
}

export function TaskImportDialog({ open, onClose, onImported }: Props) {
  if (!open || typeof document === 'undefined') return null
  // Mounted only while open, so every opening starts from a clean state.
  return <ImportDialogBody onClose={onClose} onImported={onImported} />
}

function ImportDialogBody({ onClose, onImported }: Omit<Props, 'open'>) {
  const t = useT()
  const qc = useQueryClient()
  const [result, setResult] = useState<ImportResult | null>(null)
  const [error, setError] = useState('')

  const upload = useMutation({
    mutationFn: (file: File) => tasksService.importExcel(file).then((r) => r.data),
    meta: { suppressToast: true },
    onMutate: () => setError(''),
    onSuccess: (data) => {
      setResult(data)
      qc.invalidateQueries({ queryKey: ['tasks'] })
    },
    onError: (err) => setError(getErrorMessage(err)),
  })
  const template = useMutation({
    mutationFn: () => tasksService.downloadTemplate(),
  })

  const busy = upload.isPending

  const dialog = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-import-title"
        className="flex max-h-[100dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-ink-200 bg-white shadow-lift animate-fade-up sm:max-h-[min(92dvh,760px)] sm:rounded-2xl dark:border-ink-700 dark:bg-ink-900"
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose() }}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-ink-100 px-5 py-3 dark:border-ink-800">
          <h2 id="task-import-title" className="font-display font-semibold text-ink-900 dark:text-ink-50">
            {t('task_import_title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('close')}
            className="remo-btn-ghost ms-auto !px-2 !py-1"
          >
            ✕
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!result ? (
            <>
              <p className="text-sm text-ink-600 dark:text-ink-300">{t('task_import_hint')}</p>
              <FileDropzone
                accept=".xlsx"
                maxSizeMb={5}
                disabled={busy}
                hint={busy ? t('task_import_uploading') : t('task_import_limits')}
                onFile={(file) => upload.mutate(file)}
              />
              {error && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
                  <span className="font-medium">{t('task_import_failed')}: </span>
                  {error}
                </div>
              )}
              <button
                type="button"
                onClick={() => template.mutate()}
                disabled={template.isPending}
                className="text-sm font-medium text-accent-700 underline-offset-4 hover:underline disabled:opacity-60 dark:text-accent-300"
              >
                ⤓ {template.isPending ? t('loading') : t('task_import_download_template')}
              </button>
            </>
          ) : (
            <ImportReport result={result} />
          )}
        </div>

        {result && (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-ink-100 px-5 py-3 dark:border-ink-800">
            <button
              type="button"
              onClick={() => { setResult(null); upload.reset() }}
              className="remo-btn-secondary"
            >
              {t('task_import_another')}
            </button>
            <button
              type="button"
              onClick={() => onImported(result.created.map((task) => task.id))}
              disabled={result.created.length === 0}
              className="remo-btn-primary"
            >
              {t('task_import_show_drafts')}
            </button>
          </div>
        )}
      </div>
    </div>
  )

  // Portal: <main> keeps a `transform` from its fade-up animation, which would
  // otherwise become the containing block for `position: fixed`.
  return createPortal(dialog, document.body)
}

function ImportReport({ result }: { result: ImportResult }) {
  const t = useT()
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-xl bg-accent-50 px-4 py-3 dark:bg-accent-900/30">
        <span className="font-display text-2xl font-semibold text-accent-800 dark:text-accent-200">
          {result.created.length}
        </span>
        <span className="text-sm text-accent-900 dark:text-accent-100">{t('task_import_created')}</span>
      </div>

      {result.skipped.length > 0 && (
        <section>
          <h3 className="mb-1.5 text-xs font-semibold text-ink-700 dark:text-ink-200">
            {t('task_import_skipped')} ({result.skipped.length})
          </h3>
          <ul className="space-y-1 text-sm">
            {result.skipped.map((item) => (
              <li
                key={`skip-${item.row}`}
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"
              >
                <span className="font-medium">{t('task_import_row')} {item.row}:</span> {item.reason}
              </li>
            ))}
          </ul>
        </section>
      )}

      {result.warnings.length > 0 && (
        <section>
          <h3 className="mb-1.5 text-xs font-semibold text-ink-700 dark:text-ink-200">
            {t('task_import_warnings')} ({result.warnings.length})
          </h3>
          <ul className="max-h-60 space-y-1 overflow-y-auto text-sm">
            {result.warnings.map((item, index) => (
              <li
                key={`warn-${item.row}-${item.field}-${index}`}
                className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
              >
                <span className="font-medium">{t('task_import_row')} {item.row}</span>
                <span className="mx-1 font-mono text-[11px] opacity-70">{item.field}</span>
                {item.message}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
