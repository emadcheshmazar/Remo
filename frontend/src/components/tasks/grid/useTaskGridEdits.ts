'use client'

import { useCallback, useMemo, useState } from 'react'
import type { TaskItem } from '@/types'
import type { BulkUpdateItem, TaskWriteBody } from '@/services/tasks.service'

export type GridField =
  | 'title'
  | 'description'
  | 'assignee_ids'
  | 'epic_key'
  | 'estimate_minutes'
  | 'due_date'
  | 'priority'
  | 'task_type'
  | 'label_ids'

export type GridEdits = Record<string, Partial<TaskWriteBody>>

/** Server value of a grid field, in the shape the write API takes. */
export function serverValue(task: TaskItem, field: GridField): unknown {
  switch (field) {
    case 'title':
      return task.title
    case 'description':
      return task.description || null
    case 'assignee_ids':
      return task.assignees.map((a) => a.id)
    case 'epic_key':
      return task.epic_key || null
    case 'estimate_minutes':
      return task.estimate_minutes ?? null
    case 'due_date':
      return task.due_date ? task.due_date.slice(0, 10) : null
    case 'priority':
      return task.priority
    case 'task_type':
      return task.task_type
    case 'label_ids':
      return task.labels.map((l) => l.id)
  }
}

function normalize(value: unknown): unknown {
  if (value === undefined || value === '') return null
  if (Array.isArray(value)) return [...value].map(String).sort()
  return value
}

function sameValue(a: unknown, b: unknown): boolean {
  const left = normalize(a)
  const right = normalize(b)
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, i) => item === right[i])
  }
  return left === right
}

/** Grid edits keyed by task id, kept apart from the query data so a background
 * refetch never overwrites what the user typed. Setting a cell back to its
 * server value drops the edit. */
export function useTaskGridEdits(tasks: TaskItem[]) {
  const [edits, setEdits] = useState<GridEdits>({})

  const byId = useMemo(() => {
    const map = new Map<string, TaskItem>()
    for (const task of tasks) map.set(task.id, task)
    return map
  }, [tasks])

  const setCell = useCallback(
    (taskId: string, field: GridField, value: unknown) => {
      const task = byId.get(taskId)
      // Emptied cells are sent as null so the backend clears the field.
      const next = value === '' || value === undefined ? null : value
      setEdits((prev) => {
        const row = { ...(prev[taskId] || {}) } as Record<string, unknown>
        if (task && sameValue(serverValue(task, field), next)) delete row[field]
        else row[field] = next
        const copy = { ...prev }
        if (Object.keys(row).length === 0) delete copy[taskId]
        else copy[taskId] = row as Partial<TaskWriteBody>
        return copy
      })
    },
    [byId],
  )

  const isDirty = useCallback(
    (taskId: string, field: GridField) => {
      const row = edits[taskId]
      return !!row && field in row
    },
    [edits],
  )

  const valueOf = useCallback(
    (task: TaskItem, field: GridField): unknown => {
      const row = edits[task.id] as Record<string, unknown> | undefined
      if (row && field in row) return row[field]
      return serverValue(task, field)
    },
    [edits],
  )

  const dirtyCount = useMemo(
    () => Object.values(edits).reduce((sum, row) => sum + Object.keys(row).length, 0),
    [edits],
  )

  const clear = useCallback((taskIds?: string[]) => {
    if (!taskIds) {
      setEdits({})
      return
    }
    setEdits((prev) => {
      const copy = { ...prev }
      for (const id of taskIds) delete copy[id]
      return copy
    })
  }, [])

  /** Drop only the fields that just saved, so newer edits on the same row stay. */
  const settle = useCallback((items: BulkUpdateItem[]) => {
    setEdits((prev) => {
      const copy = { ...prev }
      for (const item of items) {
        const { id, ...fields } = item
        const row = copy[id]
        if (!row) continue
        const next = { ...row } as Record<string, unknown>
        for (const key of Object.keys(fields)) delete next[key]
        if (Object.keys(next).length === 0) delete copy[id]
        else copy[id] = next as Partial<TaskWriteBody>
      }
      return copy
    })
  }, [])

  const toItems = useCallback(
    (taskIds?: string[]): BulkUpdateItem[] => {
      const ids = taskIds ? taskIds.filter((id) => id in edits) : Object.keys(edits)
      return ids.map((id) => ({ id, ...edits[id] }))
    },
    [edits],
  )

  return { edits, setCell, valueOf, isDirty, dirtyCount, clear, settle, toItems }
}

export type TaskGridEdits = ReturnType<typeof useTaskGridEdits>
