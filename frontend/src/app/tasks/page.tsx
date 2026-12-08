'use client'

import { Suspense, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuthStore } from '@/store/auth.store'
import { AppLayout } from '@/components/AppLayout'
import { TaskBoard } from '@/components/tasks/TaskBoard'
import { TaskInsights } from '@/components/tasks/TaskInsights'
import { TaskImportDialog } from '@/components/tasks/TaskImportDialog'
import { TaskSheet } from '@/components/tasks/TaskSheet'
import { TaskTable } from '@/components/tasks/TaskTable'
import { TaskToolbar, type TaskFilterState } from '@/components/tasks/TaskToolbar'
import { GridActionBars, useGridBulkActions, useUnsavedChangesGuard } from '@/components/tasks/grid/GridActionBars'
import { useTaskGridEdits } from '@/components/tasks/grid/useTaskGridEdits'
import { tasksService } from '@/services/tasks.service'
import { jiraService } from '@/services/jira.service'
import { useT } from '@/hooks/useT'
import { useToastStore } from '@/store/toast.store'
import type { TaskItem } from '@/types'

function TasksContent() {
  const { user, hydrated } = useAuthStore()
  const router = useRouter()
  const params = useSearchParams()
  const t = useT()
  const qc = useQueryClient()
  const canManageJira = user?.role === 'MANAGER'
  const canInbox = user?.role === 'MANAGER' || user?.role === 'SUPERVISOR'

  const [filters, setFiltersState] = useState<TaskFilterState>({
    scope: params.get('scope') === 'mine' || params.get('scope') === 'inbox' ? (params.get('scope') as 'mine' | 'inbox') : 'team',
    status: params.get('status') || '',
    priority: '',
    taskType: (params.get('task_type') as TaskFilterState['taskType']) || '',
    due: (params.get('due') as TaskFilterState['due']) || '',
    pipeline: (params.get('pipeline') as TaskFilterState['pipeline']) || '',
    unsynced: false,
    drafts: params.get('drafts') === '1',
    labelId: '',
    assigneeId: '',
    q: '',
    view: params.get('view') === 'board' ? 'board' : 'table',
    sprintId: '',
  })
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [highlightIds, setHighlightIds] = useState<string[]>([])
  const [editing, setEditing] = useState<TaskItem | null>(null)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const highlightSet = useMemo(() => new Set(highlightIds), [highlightIds])
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  const setFilters = (patch: Partial<TaskFilterState>) => {
    setFiltersState((prev) => ({ ...prev, ...patch }))
    setPage(1)
  }

  useEffect(() => {
    if (!hydrated) return
    if (!user) router.push('/login')
    else if (user.role === 'ADMIN') router.push('/admin')
  }, [user, hydrated, router])

  const listParams = {
    scope: filters.scope,
    status: filters.status || undefined,
    priority: filters.priority || undefined,
    task_type: filters.taskType || undefined,
    due: (filters.due || undefined) as 'overdue' | 'week' | 'ets' | 'today' | 'hot' | undefined,
    pipeline: filters.pipeline || undefined,
    label_id: filters.labelId || undefined,
    unsynced: filters.unsynced || undefined,
    drafts: filters.drafts || undefined,
    roots_only: true,
    assignee_id: filters.assigneeId || undefined,
    q: filters.q || undefined,
    page,
    page_size: pageSize,
  }

  const tasks = useQuery({
    queryKey: ['tasks', listParams],
    queryFn: () => tasksService.list(listParams).then((r) => ({
      items: r.data,
      total: parseInt(r.headers['x-total-count'] || '0', 10),
    })),
    enabled: !!user && user.role !== 'ADMIN',
    refetchInterval: (query) => {
      const items = query.state.data?.items
      if (Array.isArray(items) && items.some((row) => row.jira_sync_status === 'pending')) return 3000
      return 30_000
    },
  })

  const edits = useTaskGridEdits(tasks.data?.items || [])

  const people = useQuery({
    queryKey: ['task-assignable'],
    queryFn: () => tasksService.assignable().then((r) => r.data),
    enabled: !!user && user.role !== 'ADMIN',
  })

  const labels = useQuery({
    queryKey: ['task-labels'],
    queryFn: () => tasksService.labels().then((r) => r.data),
    enabled: !!user && user.role !== 'ADMIN',
  })
  const jiraConnection = useQuery({
    queryKey: ['jira-connection'],
    queryFn: () => jiraService.connection().then((r) => r.data),
    enabled: !!canManageJira,
  })
  const sprints = useQuery({
    queryKey: ['jira-sprints', jiraConnection.data?.board_id],
    queryFn: () => jiraService.sprints(jiraConnection.data?.board_id, 'active,closed').then((r) => r.data),
    enabled: !!jiraConnection.data?.board_id,
  })

  const move = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) => tasksService.transition(id, next),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  })
  const pullSprint = useMutation({
    mutationFn: () => jiraService.pull(filters.sprintId ? Number(filters.sprintId) : null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['jira-connection'] })
      useToastStore.getState().push(t('jira_pull'), 'success')
    },
  })
  const approve = useMutation({
    mutationFn: (id: string) => tasksService.approve(id, true),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      useToastStore.getState().push(t('task_updated'), 'success')
    },
  })

  const rows = useMemo(() => tasks.data?.items || [], [tasks.data])
  const totalTasks = tasks.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(totalTasks / pageSize))

  // Ticks only apply to visible rows: drop ids that left the list (filter change, discard, publish elsewhere).
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev
      const visible = new Set(rows.map((row) => row.id))
      const next = new Set(Array.from(prev).filter((id) => visible.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [rows])

  const bulk = useGridBulkActions({ rows, edits, selected, setSelected, setRowErrors })
  useUnsavedChangesGuard(edits.dirtyCount > 0, t('grid_unsaved_leave'))

  const toggleRow = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const toggleAll = (ids: string[]) =>
    setSelected((prev) => {
      const next = new Set(prev)
      const all = ids.length > 0 && ids.every((id) => prev.has(id))
      for (const id of ids) {
        if (all) next.delete(id)
        else next.add(id)
      }
      return next
    })

  const activeFilterCount = useMemo(() => {
    let count = 0
    if (filters.status) count += 1
    if (filters.priority) count += 1
    if (filters.taskType) count += 1
    if (filters.due) count += 1
    if (filters.pipeline) count += 1
    if (filters.unsynced) count += 1
    if (filters.drafts) count += 1
    if (filters.labelId) count += 1
    if (filters.assigneeId) count += 1
    if (filters.q.trim()) count += 1
    return count
  }, [filters])

  if (!hydrated || !user || user.role === 'ADMIN') return null

  const canCreateLabel = user.role === 'MANAGER' || user.role === 'SUPERVISOR'
  const boardColumns = jiraConnection.data?.board_columns || []

  return (
    <AppLayout>
      <div className="space-y-5">
        <TaskToolbar
          filters={filters}
          setFilters={setFilters}
          people={people.data || []}
          labels={labels.data || []}
          canInbox={!!canInbox}
          canAssigneeFilter={!!canInbox}
          canManageJira={!!canManageJira && !!jiraConnection.data?.board_id}
          sprints={sprints.data || []}
          showAdvanced={showAdvanced}
          onToggleAdvanced={() => setShowAdvanced((v) => !v)}
          onClear={() => setFilters({
            status: '',
            priority: '',
            taskType: '',
            due: '',
            pipeline: '',
            unsynced: false,
            drafts: false,
            labelId: '',
            assigneeId: '',
            q: '',
          })}
          onNew={() => { setEditing(null); setSheetOpen(true) }}
          onImport={() => setImportOpen(true)}
          onPull={() => pullSprint.mutate()}
          pulling={pullSprint.isPending}
          activeFilterCount={activeFilterCount}
        />

        <TaskInsights
          tasks={rows}
          showInbox={!!canInbox}
          onHot={() => setFilters({ due: 'hot', taskType: '' })}
          onBacklog={() => setFilters({ pipeline: 'backlog' })}
          onUnsynced={() => setFilters({ unsynced: true })}
          onInbox={() => setFilters({ scope: 'inbox' })}
        />

        {tasks.isLoading ? (
          <div className="remo-panel h-52 animate-pulse bg-ink-100/60 dark:bg-ink-900/50" />
        ) : filters.view === 'board' ? (
          <TaskBoard tasks={rows} columns={boardColumns} onMove={(id, next) => move.mutate({ id, next })} />
        ) : (
          <TaskTable
            tasks={rows}
            onApprove={(id) => approve.mutate(id)}
            edits={edits}
            selected={selected}
            onToggle={toggleRow}
            onToggleAll={toggleAll}
            highlightIds={highlightSet}
            rowErrors={rowErrors}
            people={people.data || []}
            labels={labels.data || []}
          />
        )}

        {filters.view === 'table' && totalTasks > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-2 text-sm text-ink-500 dark:text-ink-400">
            <span>{totalTasks} {t('task_total')}</span>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span className="text-xs">{t('pagination_per_page')}</span>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={pageSize}
                  onChange={(e) => {
                    const v = Math.max(1, Math.min(500, parseInt(e.target.value) || 25))
                    setPageSize(v)
                    setPage(1)
                  }}
                  className="remo-input !py-0.5 !px-2 text-xs w-16 text-center"
                />
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="remo-btn-ghost !px-2 !py-1 text-xs disabled:opacity-40"
                >
                  &#8249;
                </button>
                <span className="tabular-nums">{page} / {totalPages}</span>
                <button
                  type="button"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="remo-btn-ghost !px-2 !py-1 text-xs disabled:opacity-40"
                >
                  &#8250;
                </button>
              </div>
            </div>
          </div>
        )}

        <GridActionBars
          dirtyCount={edits.dirtyCount}
          selectedCount={filters.view === 'board' ? 0 : selected.size}
          busy={bulk.busy}
          onSave={bulk.save}
          onDiscardChanges={() => edits.clear()}
          onPublish={bulk.publish}
          onDiscardDrafts={bulk.discard}
          onClearSelection={() => setSelected(new Set())}
        />
      </div>

      <TaskImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(ids) => {
          setHighlightIds(ids)
          setFilters({ drafts: true })
          setImportOpen(false)
          qc.invalidateQueries({ queryKey: ['tasks'] })
        }}
      />

      <TaskSheet
        open={sheetOpen}
        task={editing}
        assignable={people.data || []}
        labels={labels.data || []}
        canCreateLabel={canCreateLabel}
        selfId={user.id}
        canLeaveUnassigned={user.role === 'MANAGER' || user.role === 'SUPERVISOR'}
        canApprove={user.role === 'MANAGER' || user.role === 'SUPERVISOR'}
        onClose={() => setSheetOpen(false)}
      />
    </AppLayout>
  )
}

export default function TasksPage() {
  return (
    <Suspense>
      <TasksContent />
    </Suspense>
  )
}
