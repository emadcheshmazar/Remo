'use client'

import Link from 'next/link'
import type { TaskItem, TaskLabel, TaskPriority, TaskType, UserBrief } from '@/types'
import { useT } from '@/hooks/useT'
import type { TKey } from '@/utils/translations'
import {
  PRIORITIES,
  PRIORITY_CLASS,
  PRIORITY_KEY,
  SYNC_CLASS,
  SYNC_KEY,
  formatEstimate,
  parseEstimate,
  statusClass,
  statusText,
} from './taskUi'
import { DateCell, GridCell, LabelsCell, SelectCell, TextCell, TextareaCell } from './grid/EditableCell'
import type { GridField, TaskGridEdits } from './grid/useTaskGridEdits'

export function SyncBadge({ task }: { task: Pick<TaskItem, 'jira_sync_status' | 'jira_sync_error' | 'jira_issue_key'> }) {
  const t = useT()
  return (
    <span
      title={task.jira_sync_error || task.jira_issue_key || ''}
      className={`remo-chip ${SYNC_CLASS[task.jira_sync_status]}`}
    >
      {t(SYNC_KEY[task.jira_sync_status])}
    </span>
  )
}

function MetaChip({ children, className }: { children: React.ReactNode; className: string }) {
  return <span className={`remo-chip ${className}`}>{children}</span>
}

const EPIC_RE = /^[A-Z][A-Z0-9]+-\d+$/

/** `missing_fields` names → translation key of the matching column. */
export const MISSING_FIELD_KEY: Record<string, TKey> = {
  title: 'task_title',
  description: 'task_description',
  assignee: 'task_assignees',
  epic: 'task_epic',
  estimate: 'task_estimate',
  due_date: 'task_due',
}

/** `missing_fields` name → grid field holding that value. */
const MISSING_TO_GRID: Record<string, GridField> = {
  title: 'title',
  description: 'description',
  assignee: 'assignee_ids',
  epic: 'epic_key',
  estimate: 'estimate_minutes',
  due_date: 'due_date',
}

function isEmpty(value: unknown): boolean {
  if (value == null || value === '') return true
  return Array.isArray(value) && value.length === 0
}

function requiredFor(task: TaskItem, taskType: unknown, missingKey: string): boolean {
  if (taskType === 'urgent' && ['epic', 'estimate', 'due_date'].includes(missingKey)) return false
  if (task.parent_task_id && missingKey === 'epic') return false
  return true
}

export interface TaskTableProps {
  tasks: TaskItem[]
  onApprove?: (id: string) => void
  edits: TaskGridEdits
  selected: Set<string>
  onToggle: (id: string) => void
  onToggleAll: (ids: string[]) => void
  highlightIds?: Set<string>
  rowErrors: Record<string, string>
  people: UserBrief[]
  labels: TaskLabel[]
}

export function TaskTable({
  tasks,
  onApprove,
  edits,
  selected,
  onToggle,
  onToggleAll,
  highlightIds,
  rowErrors,
  people,
  labels,
}: TaskTableProps) {
  const t = useT()
  if (tasks.length === 0) {
    return (
      <div className="remo-panel px-6 py-16 text-center">
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-accent-50 text-accent-700 dark:bg-accent-900/40 dark:text-accent-200">
          ✓
        </div>
        <h3 className="font-display text-lg font-semibold text-ink-900 dark:text-ink-50">{t('task_empty')}</h3>
        <p className="mt-1 text-sm text-ink-500">{t('task_empty_hint')}</p>
      </div>
    )
  }

  const ids = tasks.map((task) => task.id)
  const allSelected = ids.every((id) => selected.has(id))
  const someSelected = !allSelected && ids.some((id) => selected.has(id))
  const th = 'text-start px-2 py-3 font-medium whitespace-nowrap'

  return (
    <div className="remo-panel overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-ink-100 text-[11px] uppercase tracking-wide text-ink-400 dark:border-ink-800">
              <th className="w-8 ps-4 pe-1 py-3">
                <input
                  type="checkbox"
                  aria-label={t('grid_select_all')}
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected }}
                  onChange={() => onToggleAll(ids)}
                  className="rounded border-ink-300 text-accent-700 focus:ring-accent-500"
                />
              </th>
              <th className={th}>{t('task_key')}</th>
              <th className={th}>{t('task_title')}</th>
              <th className={th}>{t('task_description')}</th>
              <th className={th}>{t('task_assignees')}</th>
              <th className={th}>{t('task_epic')}</th>
              <th className={th}>{t('task_estimate')}</th>
              <th className={th}>{t('task_due')}</th>
              <th className={th}>{t('task_priority')}</th>
              <th className={th}>{t('task_type')}</th>
              <th className={th}>{t('task_labels')}</th>
              <th className={th}>{t('task_status')}</th>
              <th className={th}>{t('task_sync')}</th>
              <th className={th} />
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                edits={edits}
                checked={selected.has(task.id)}
                onToggle={onToggle}
                highlighted={!!highlightIds?.has(task.id)}
                error={rowErrors[task.id]}
                people={people}
                labels={labels}
                onApprove={onApprove}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function TaskRow({
  task,
  edits,
  checked,
  onToggle,
  highlighted,
  error,
  people,
  labels,
  onApprove,
}: {
  task: TaskItem
  edits: TaskGridEdits
  checked: boolean
  onToggle: (id: string) => void
  highlighted: boolean
  error?: string
  people: UserBrief[]
  labels: TaskLabel[]
  onApprove?: (id: string) => void
}) {
  const t = useT()
  const editable = task.can_edit
  const value = (field: GridField) => edits.valueOf(task, field)
  const dirty = (field: GridField) => edits.isDirty(task.id, field)
  const set = (field: GridField) => (next: unknown) => edits.setCell(task.id, field, next)
  const excelDraft = task.is_draft && task.import_source === 'excel'

  // Server-flagged cells stay red until a dirty value fills them; for excel
  // drafts a required cell the user empties turns red right away.
  const missing = (missingKey: string) => {
    const field = MISSING_TO_GRID[missingKey]
    if (!dirty(field)) return task.missing_fields?.includes(missingKey) ?? false
    return excelDraft && requiredFor(task, value('task_type'), missingKey) && isEmpty(value(field))
  }

  const title = String(value('title') ?? '')
  const description = (value('description') as string | null) ?? ''
  const assigneeIds = (value('assignee_ids') as string[]) || []
  const epic = (value('epic_key') as string | null) ?? ''
  const estimate = value('estimate_minutes') as number | null
  const due = value('due_date') as string | null
  const priority = value('priority') as TaskPriority
  const taskType = value('task_type') as TaskType
  const labelIds = (value('label_ids') as string[]) || []

  const multiAssignee = !dirty('assignee_ids') && task.assignees.length > 1
  const assigneeOptions = [
    { value: '', label: t('grid_no_assignee') },
    ...people.map((person) => ({ value: person.id, label: person.full_name })),
    ...task.assignees
      .filter((a) => !people.some((person) => person.id === a.id))
      .map((a) => ({ value: a.id, label: a.full_name })),
  ]
  const assigneeNames =
    task.assignees.map((a) => a.full_name).join('، ') || (task.needs_assignment ? t('task_leave_unassigned') : '—')

  const rowTone = highlighted
    ? 'bg-accent-50/70 dark:bg-accent-900/20'
    : checked
      ? 'bg-ink-50/80 dark:bg-ink-800/30'
      : ''

  return (
    <>
      <tr className={`border-t border-ink-50/90 transition hover:bg-accent-50/30 dark:border-ink-800/80 dark:hover:bg-ink-800/30 ${rowTone}`}>
        <td className="ps-4 pe-1 py-3 align-top">
          <input
            type="checkbox"
            aria-label={`${t('grid_select_row')} ${task.key}`}
            checked={checked}
            onChange={() => onToggle(task.id)}
            className="rounded border-ink-300 text-accent-700 focus:ring-accent-500"
          />
        </td>
        <td className="px-2 py-3 align-top whitespace-nowrap">
          <Link href={`/tasks/${task.id}`} className="font-mono text-[11px] text-ink-400 hover:text-accent-700">
            {task.key}
          </Link>
        </td>
        <GridCell dirty={dirty('title')} missing={missing('title')} className="min-w-[220px]">
          <div className="flex flex-wrap items-center gap-1.5 px-1.5">
            {task.pipeline === 'backlog' && (
              <MetaChip className="bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200">{t('task_backlog')}</MetaChip>
            )}
            {task.approval_status === 'pending' && (
              <MetaChip className="bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">{t('task_waiting_approval')}</MetaChip>
            )}
            {task.needs_assignment && (
              <MetaChip className="bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-200">{t('task_inbox')}</MetaChip>
            )}
          </div>
          {editable ? (
            <TextCell
              value={title}
              editable
              ariaLabel={t('task_title')}
              className="font-medium text-ink-900 dark:text-ink-50"
              validate={(text) => (text.trim() ? { value: text.trim().slice(0, 255) } : { error: t('grid_invalid_title') })}
              onCommit={set('title')}
            />
          ) : (
            <Link
              href={`/tasks/${task.id}`}
              className="block px-1.5 py-1 font-medium text-ink-900 hover:text-accent-700 dark:text-ink-50 dark:hover:text-accent-300"
            >
              {title}
            </Link>
          )}
          {((task.children?.length || 0) > 0 || task.repo_name) && (
            <div className="flex flex-wrap items-center gap-2 px-1.5 text-[11px] text-ink-400">
              {task.repo_name && <span className="font-mono">{task.repo_name}</span>}
              {(task.children?.length || 0) > 0 && <span>· {task.children.length} {t('task_subtasks')}</span>}
            </div>
          )}
        </GridCell>
        <GridCell dirty={dirty('description')} missing={missing('description')}>
          <TextareaCell
            value={description}
            editable={editable}
            ariaLabel={t('task_description')}
            onCommit={set('description')}
          />
        </GridCell>
        <GridCell dirty={dirty('assignee_ids')} missing={missing('assignee')} className="min-w-[140px]">
          {multiAssignee ? (
            <div className="px-1.5 py-1 text-ink-600 dark:text-ink-300">{assigneeNames}</div>
          ) : (
            <SelectCell
              value={assigneeIds[0] || ''}
              options={assigneeOptions}
              editable={editable}
              ariaLabel={t('task_assignees')}
              display={<span className="text-ink-600 dark:text-ink-300">{assigneeNames}</span>}
              onChange={(next) => edits.setCell(task.id, 'assignee_ids', next ? [next] : [])}
            />
          )}
          {task.unmapped_assignee && (
            <div className="px-1.5 text-[11px] text-sky-700 dark:text-sky-300">{task.unmapped_assignee}</div>
          )}
        </GridCell>
        <GridCell dirty={dirty('epic_key')} missing={missing('epic')}>
          <TextCell
            value={epic}
            editable={editable}
            ariaLabel={t('task_epic')}
            className="font-mono text-xs whitespace-nowrap"
            inputClassName="font-mono uppercase min-w-[110px]"
            validate={(text) => {
              const key = text.trim().toUpperCase()
              if (!key) return { value: null }
              return EPIC_RE.test(key) ? { value: key } : { error: t('grid_invalid_epic') }
            }}
            onCommit={set('epic_key')}
          />
        </GridCell>
        <GridCell dirty={dirty('estimate_minutes')} missing={missing('estimate')}>
          <TextCell
            value={estimate != null ? formatEstimate(estimate) : ''}
            editable={editable}
            ariaLabel={t('task_estimate')}
            className="whitespace-nowrap"
            inputClassName="min-w-[90px]"
            validate={(text) => {
              if (!text.trim()) return { value: null }
              const minutes = parseEstimate(text)
              return minutes != null ? { value: minutes } : { error: t('grid_invalid_estimate') }
            }}
            onCommit={set('estimate_minutes')}
          />
        </GridCell>
        <GridCell dirty={dirty('due_date')} missing={missing('due_date')}>
          <DateCell value={due} editable={editable} ariaLabel={t('task_due')} onCommit={set('due_date')} />
        </GridCell>
        <GridCell dirty={dirty('priority')}>
          <SelectCell
            value={priority}
            options={PRIORITIES.map((item) => ({ value: item, label: t(PRIORITY_KEY[item]) }))}
            editable={editable}
            ariaLabel={t('task_priority')}
            display={<span className={`remo-chip ${PRIORITY_CLASS[priority]}`}>{t(PRIORITY_KEY[priority])}</span>}
            onChange={set('priority')}
          />
        </GridCell>
        <GridCell dirty={dirty('task_type')}>
          <SelectCell
            value={taskType}
            options={[
              { value: 'sprint', label: t('task_type_sprint') },
              { value: 'urgent', label: t('task_type_urgent') },
            ]}
            editable={editable}
            ariaLabel={t('task_type')}
            display={
              taskType === 'urgent' ? (
                <MetaChip className="bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">{t('task_type_urgent')}</MetaChip>
              ) : (
                <span className="text-ink-600 dark:text-ink-300">{t('task_type_sprint')}</span>
              )
            }
            onChange={set('task_type')}
          />
        </GridCell>
        <GridCell dirty={dirty('label_ids')}>
          <LabelsCell
            value={labelIds}
            labels={mergeLabels(labels, task.labels)}
            editable={editable}
            ariaLabel={t('task_labels')}
            onCommit={set('label_ids')}
          />
        </GridCell>
        <td className="px-2 py-3 align-top">
          <span className={`remo-chip whitespace-nowrap ${statusClass(task.status)}`}>
            {statusText(task.board_column || task.status, t)}
          </span>
        </td>
        <td className="px-2 py-3 align-top"><SyncBadge task={task} /></td>
        <td className="px-2 py-3 align-top">
          {onApprove && task.can_approve && task.approval_status !== 'approved' && !task.needs_assignment && (
            <button
              type="button"
              onClick={() => onApprove(task.id)}
              className="remo-btn-secondary !px-2 !py-1 text-[11px]"
            >
              {t('task_approve')}
            </button>
          )}
        </td>
      </tr>
      {error && (
        <tr className={rowTone}>
          <td />
          <td colSpan={13} className="px-2 pb-3 pt-0">
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
              {error}
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

/** Org labels plus any label already on the task that the list lacks. */
function mergeLabels(all: TaskLabel[], own: TaskLabel[]): TaskLabel[] {
  const extra = own.filter((label) => !all.some((item) => item.id === label.id))
  return extra.length ? [...all, ...extra] : all
}
