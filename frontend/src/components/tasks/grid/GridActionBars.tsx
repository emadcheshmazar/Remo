'use client'

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { TaskItem } from '@/types'
import { tasksService, type BulkError, type BulkUpdateItem } from '@/services/tasks.service'
import { useT } from '@/hooks/useT'
import { useToastStore } from '@/store/toast.store'
import { getErrorMessage } from '@/utils/errors'
import type { TKey } from '@/utils/translations'
import type { TaskGridEdits } from './useTaskGridEdits'

type Busy = 'save' | 'publish' | 'discard' | null

const MISSING_FIELD_KEY: Record<string, TKey> = {
  title: 'task_title',
  description: 'task_description',
  assignee: 'task_assignees',
  epic: 'grid_epic',
  estimate: 'task_estimate',
  due_date: 'task_due',
}

function patchErrors(
  setRowErrors: Dispatch<SetStateAction<Record<string, string>>>,
  okIds: string[],
  errors: Record<string, string>,
) {
  setRowErrors((prev) => {
    const next = { ...prev }
    for (const id of okIds) delete next[id]
    return { ...next, ...errors }
  })
}

/** Save / publish / discard for the task grid. Errors land on rows; rows whose save failed
 * stay dirty and are left out of the publish. */
export function useGridBulkActions({
  rows,
  edits,
  selected,
  setSelected,
  setRowErrors,
}: {
  rows: TaskItem[]
  edits: TaskGridEdits
  selected: Set<string>
  setSelected: Dispatch<SetStateAction<Set<string>>>
  setRowErrors: Dispatch<SetStateAction<Record<string, string>>>
}) {
  const t = useT()
  const qc = useQueryClient()
  const [busy, setBusy] = useState<Busy>(null)
  const toast = useToastStore.getState().push

  const describe = useCallback(
    (error: BulkError) => {
      if (!error.missing_fields?.length) return error.message
      const fields = error.missing_fields.map((f) => (MISSING_FIELD_KEY[f] ? t(MISSING_FIELD_KEY[f]) : f)).join('، ')
      return `${error.message} — ${t('grid_missing')}: ${fields}`
    },
    [t],
  )
  const errorMap = (errors: BulkError[]) => Object.fromEntries(errors.map((e) => [e.id, describe(e)]))

  /** Sends edits; returns the items that saved and the ids that failed. */
  const sendEdits = async (items: BulkUpdateItem[]) => {
    if (!items.length) return { saved: [] as BulkUpdateItem[], failed: new Set<string>() }
    const { data } = await tasksService.bulkUpdate(items)
    const failed = new Set(data.errors.map((e) => e.id))
    const saved = items.filter((item) => !failed.has(item.id))
    patchErrors(setRowErrors, saved.map((i) => i.id), errorMap(data.errors))
    return { saved, failed }
  }

  /** Refetch first, then drop the saved edits — the cells never flash the old value. */
  const refreshThenSettle = async (saved: BulkUpdateItem[]) => {
    try {
      await qc.invalidateQueries({ queryKey: ['tasks'] })
    } finally {
      edits.settle(saved)
    }
  }

  const save = async () => {
    const items = edits.toItems()
    if (!items.length || busy) return
    setBusy('save')
    try {
      const { saved, failed } = await sendEdits(items)
      await refreshThenSettle(saved)
      if (failed.size) toast(`${failed.size} ${t('grid_save_failed')}`, 'error')
      else toast(t('grid_saved'), 'success')
    } catch (error) {
      toast(getErrorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const selectedDrafts = () => {
    const byId = new Map(rows.map((row) => [row.id, row]))
    const ids = Array.from(selected)
    const drafts = ids.filter((id) => byId.get(id)?.is_draft)
    return { drafts, skipped: ids.length - drafts.length }
  }

  const publish = async () => {
    if (busy) return
    const { drafts, skipped } = selectedDrafts()
    setBusy('publish')
    let saved: BulkUpdateItem[] = []
    try {
      const sent = await sendEdits(edits.toItems(drafts))
      saved = sent.saved
      const ids = drafts.filter((id) => !sent.failed.has(id))
      let published: string[] = []
      let failed = sent.failed.size
      if (ids.length) {
        const { data } = await tasksService.bulkPublish(ids)
        published = data.published.map((task) => task.id)
        failed += data.errors.length
        patchErrors(setRowErrors, published, errorMap(data.errors))
        setSelected((prev) => {
          const next = new Set(prev)
          for (const id of published) next.delete(id)
          return next
        })
      }
      const parts = [`${published.length} ${t('grid_published')}`]
      if (failed) parts.push(`${failed} ${t('grid_publish_failed')}`)
      if (skipped) parts.push(`${skipped} ${t('grid_skipped')}`)
      toast(parts.join(' · '), failed ? 'error' : 'success')
    } catch (error) {
      toast(getErrorMessage(error), 'error')
    } finally {
      await refreshThenSettle(saved).catch(() => undefined)
      setBusy(null)
    }
  }

  const discard = async () => {
    if (busy) return
    const { drafts, skipped } = selectedDrafts()
    setBusy('discard')
    try {
      let discarded: string[] = []
      let failed = 0
      if (drafts.length) {
        const { data } = await tasksService.bulkDiscard(drafts)
        discarded = data.discarded
        failed = data.errors.length
        patchErrors(setRowErrors, discarded, errorMap(data.errors))
        edits.clear(discarded)
        setSelected((prev) => {
          const next = new Set(prev)
          for (const id of discarded) next.delete(id)
          return next
        })
        // Immediately patch every tasks cache entry so rows disappear before
        // the background refetch completes (optimistic removal).
        const gone = new Set(discarded)
        qc.setQueriesData<TaskItem[] | { items: TaskItem[] }>(
          { queryKey: ['tasks'] },
          (old) => {
            if (!old) return old
            if (Array.isArray(old)) return old.filter((t) => !gone.has(t.id))
            return { ...old, items: old.items.filter((t) => !gone.has(t.id)) }
          },
        )
        await qc.invalidateQueries({ queryKey: ['tasks'] })
      }
      const parts = [`${discarded.length} ${t('grid_discarded')}`]
      if (failed) parts.push(`${failed} ${t('grid_discard_failed')}`)
      if (skipped) parts.push(`${skipped} ${t('grid_skipped')}`)
      toast(parts.join(' · '), failed ? 'error' : 'success')
    } catch (error) {
      toast(getErrorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  return { busy, save, publish, discard }
}

/** Warns before leaving the page (reload/close) or following an in-app link while dirty. */
export function useUnsavedChangesGuard(active: boolean, message: string) {
  useEffect(() => {
    if (!active) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return
      const url = new URL(anchor.href, window.location.href)
      if (url.origin !== window.location.origin) return
      if (url.pathname === window.location.pathname && url.search === window.location.search) return
      if (!window.confirm(message)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [active, message])
}

/** Sticky bars under the grid: save bar while dirty, bulk bar while rows are ticked. */
export function GridActionBars({
  dirtyCount,
  selectedCount,
  busy,
  onSave,
  onDiscardChanges,
  onPublish,
  onDiscardDrafts,
  onClearSelection,
}: {
  dirtyCount: number
  selectedCount: number
  busy: Busy
  onSave: () => void
  onDiscardChanges: () => void
  onPublish: () => void
  onDiscardDrafts: () => void
  onClearSelection: () => void
}) {
  const t = useT()
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    if (selectedCount === 0) setConfirming(false)
  }, [selectedCount])

  if (dirtyCount === 0 && selectedCount === 0) return null

  return (
    <div className="sticky bottom-4 z-20 space-y-2" role="region" aria-live="polite">
      {dirtyCount > 0 && (
        <div className="remo-panel flex flex-wrap items-center gap-2 border-amber-300 bg-amber-50/95 px-4 py-2.5 dark:border-amber-700/70 dark:bg-amber-950/80">
          <span className="text-sm font-medium text-amber-900 dark:text-amber-100">
            {dirtyCount} {t('grid_changes')}
          </span>
          <span className="flex-1" />
          <button type="button" onClick={onDiscardChanges} disabled={!!busy} className="remo-btn-ghost !px-3 !py-1.5 text-xs">
            {t('grid_discard_changes')}
          </button>
          <button type="button" onClick={onSave} disabled={!!busy} className="remo-btn-primary !px-4 !py-1.5 text-xs">
            {busy === 'save' ? t('grid_saving') : t('grid_save')}
          </button>
        </div>
      )}
      {selectedCount > 0 && (
        <div className="remo-panel flex flex-wrap items-center gap-2 bg-white/95 px-4 py-2.5 dark:bg-ink-900/95">
          <span className="text-sm font-medium text-ink-800 dark:text-ink-100">
            {selectedCount} {t('grid_selected')}
          </span>
          <span className="flex-1" />
          {confirming ? (
            <>
              <span className="text-xs text-red-700 dark:text-red-300">{t('grid_discard_confirm')}</span>
              <button type="button" onClick={() => setConfirming(false)} disabled={!!busy} className="remo-btn-ghost !px-3 !py-1.5 text-xs">
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => { setConfirming(false); onDiscardDrafts() }}
                disabled={!!busy}
                className="remo-btn !px-3 !py-1.5 text-xs bg-red-600 text-white hover:bg-red-500"
              >
                {t('grid_discard_yes')}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={onClearSelection} disabled={!!busy} className="remo-btn-ghost !px-3 !py-1.5 text-xs">
                {t('grid_clear_selection')}
              </button>
              <button type="button" onClick={() => setConfirming(true)} disabled={!!busy} className="remo-btn-secondary !px-3 !py-1.5 text-xs text-red-700 dark:text-red-300">
                {t('grid_discard_drafts')}
              </button>
              <button type="button" onClick={onPublish} disabled={!!busy} className="remo-btn-primary !px-4 !py-1.5 text-xs">
                {busy === 'publish' ? t('grid_publishing') : t('task_publish')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

