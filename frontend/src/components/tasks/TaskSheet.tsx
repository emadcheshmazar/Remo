'use client'

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { tasksService, type TaskWriteBody } from '@/services/tasks.service'
import type { MediaTaskDraft, VoiceDraftContext } from '@/services/voiceDraft.service'
import { useToastStore } from '@/store/toast.store'
import { useLocaleStore } from '@/store/locale.store'
import { useT } from '@/hooks/useT'
import { jalaliMonthDays, jalaliToIso, todayJalali, isoToJalali, JALALI_MONTHS } from '@/utils/jalali'
import type { TKey } from '@/utils/translations'
import type { TaskItem, TaskLabel, TaskPriority, TaskRecurrence, TaskType, UserBrief } from '@/types'
import { LABEL_COLORS, PRIORITIES, PRIORITY_KEY } from './taskUi'
import { matchAssignees, matchLabels } from './draftMatch'
import { VoiceRecorder, recordingToFile } from '@/components/voice/VoiceRecorder'
import { VoiceNotePlayer } from '@/components/voice/VoiceNotePlayer'
import { VoiceTaskCapture } from '@/components/voice/VoiceTaskCapture'

interface Props {
  open: boolean
  task?: TaskItem | null
  parentTask?: Pick<TaskItem, 'id' | 'key' | 'title'> | null
  assignable: UserBrief[]
  labels: TaskLabel[]
  canCreateLabel: boolean
  selfId: string
  canLeaveUnassigned?: boolean
  canApprove?: boolean
  onClose: () => void
}

type ErrorField = 'title' | 'estimate' | 'assignee' | null

/** Form fields the AI can fill; also used to track what the user touched. */
type Field =
  | 'title' | 'type' | 'estimate' | 'due' | 'assignees' | 'priority' | 'description'
  | 'labels' | 'repo' | 'reproduction' | 'screenshot' | 'recurrence' | 'autoApprove'

interface AiNotes {
  missing: string[]
  unmatchedAssignees: string[]
  unmatchedLabels: string[]
  parent: string | null
}

function splitEstimate(minutes: number | null | undefined): [string, string] {
  if (!minutes) return ['', '']
  return [String(Math.floor(minutes / 60)), String(minutes % 60)]
}

const RECURRENCES: TaskRecurrence[] = ['none', 'daily', 'weekly', 'monthly']
const ESTIMATE_PRESETS = [30, 60, 120, 240, 480]
const DUE_PRESETS = [
  { key: 'task_due_today', days: 0 },
  { key: 'task_due_tomorrow', days: 1 },
  { key: 'task_due_next_week', days: 7 },
] as const
const MISSING_KEY: Record<string, TKey> = { estimate_minutes: 'task_estimate', due_date: 'task_due' }

function offsetIso(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatMinutes(m: number, t: (k: TKey) => string): string {
  return m < 60 ? `${m} ${t('task_mins')}` : `${m / 60} ${t('task_hours')}`
}

const errorRing = 'ring-2 ring-heat-500/30 ring-offset-2 ring-offset-white dark:ring-offset-ink-900'

export function TaskSheet({
  open,
  task,
  parentTask = null,
  assignable,
  labels,
  canCreateLabel,
  selfId,
  canLeaveUnassigned = false,
  canApprove = false,
  onClose,
}: Props) {
  const t = useT()
  const locale = useLocaleStore((s) => s.locale)
  const qc = useQueryClient()
  const fileRef = useRef<HTMLInputElement>(null)
  /** Waveform/length for voices recorded in this sheet, so their players skip decoding. */
  const voiceMeta = useRef(new WeakMap<File, { peaks: number[]; durationMs: number }>())
  /** Fields the user changed by hand — the AI never overwrites these. */
  const touched = useRef(new Set<Field>())
  /** The voice the AI draft came from; attached to the task on save. */
  const aiVoice = useRef<File | null>(null)

  const [title, setTitle] = useState('')
  const [hours, setHours] = useState('')
  const [mins, setMins] = useState('')
  const [dueJy, setDueJy] = useState(todayJalali()[0])
  const [dueJm, setDueJm] = useState(todayJalali()[1])
  const [dueJd, setDueJd] = useState(todayJalali()[2])
  const [priority, setPriority] = useState<TaskPriority>('medium')
  const [taskType, setTaskType] = useState<TaskType>('sprint')
  const [description, setDescription] = useState('')
  const [reproduction, setReproduction] = useState('')
  const [screenshotUrl, setScreenshotUrl] = useState('')
  const [repoName, setRepoName] = useState('')
  const [autoApprove, setAutoApprove] = useState(false)
  const [recurrence, setRecurrence] = useState<TaskRecurrence>('none')
  const [untilJy, setUntilJy] = useState(todayJalali()[0])
  const [untilJm, setUntilJm] = useState(todayJalali()[1])
  const [untilJd, setUntilJd] = useState(todayJalali()[2])
  const [hasUntil, setHasUntil] = useState(false)
  const [more, setMore] = useState(false)
  const [assigneeIds, setAssigneeIds] = useState<string[]>([])
  const [labelIds, setLabelIds] = useState<string[]>([])
  const [newLabel, setNewLabel] = useState('')
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
  const [error, setError] = useState('')
  const [errorField, setErrorField] = useState<ErrorField>(null)
  const [customEstimate, setCustomEstimate] = useState(false)
  const [customDue, setCustomDue] = useState(false)
  const [aiFilled, setAiFilled] = useState<Set<Field>>(new Set())
  const [aiNotes, setAiNotes] = useState<AiNotes | null>(null)

  const isUrgent = taskType === 'urgent'

  useEffect(() => {
    if (!open) return
    const [jy, jm, jd] = task?.due_date ? isoToJalali(task.due_date) : todayJalali()
    const [h, m] = splitEstimate(task?.estimate_minutes)
    const until = task?.recurrence_until ? isoToJalali(task.recurrence_until) : todayJalali()
    setTitle(task?.title || '')
    setHours(h)
    setMins(m)
    setDueJy(jy)
    setDueJm(jm)
    setDueJd(jd)
    setPriority(task?.priority || (task?.task_type === 'urgent' ? 'high' : 'medium'))
    setTaskType(task?.task_type || 'sprint')
    setDescription(task?.description || '')
    setReproduction(task?.reproduction_steps || '')
    setScreenshotUrl(task?.screenshot_url || '')
    setRepoName(task?.repo_name || '')
    setAutoApprove(false)
    setRecurrence(task?.recurrence || 'none')
    setHasUntil(Boolean(task?.recurrence_until))
    setUntilJy(until[0])
    setUntilJm(until[1])
    setUntilJd(until[2])
    setMore(Boolean(
      task?.description
      || task?.labels?.length
      || task?.attachments?.some((a) => a.kind !== 'audio')
      || task?.reproduction_steps
      || task?.screenshot_url
      || task?.repo_name
      || (task?.recurrence && task.recurrence !== 'none'),
    ))
    setAssigneeIds(task ? task.assignees.map((a) => a.id) : (canLeaveUnassigned ? [] : [selfId]))
    setLabelIds(task ? task.labels.map((l) => l.id) : [])
    setNewLabel('')
    setPendingFiles([])
    setError('')
    setErrorField(null)
    setCustomEstimate(false)
    setCustomDue(false)
    setAiFilled(new Set())
    setAiNotes(null)
    touched.current = new Set()
    aiVoice.current = null
  }, [open, task, selfId, canLeaveUnassigned])

  useEffect(() => {
    if (!open || task) return
    if (aiFilled.has('priority') || touched.current.has('priority')) return
    if (taskType === 'urgent' && priority === 'medium') setPriority('high')
    if (taskType === 'sprint' && priority === 'high' && !hours && !mins) setPriority('medium')
  }, [taskType, open, task, priority, hours, mins, aiFilled])

  // Lock page scroll behind the sheet.
  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  const days = useMemo(() => jalaliMonthDays(dueJy, dueJm), [dueJy, dueJm])
  const safeDay = Math.min(dueJd, days)
  const untilDays = useMemo(() => jalaliMonthDays(untilJy, untilJm), [untilJy, untilJm])
  const safeUntilDay = Math.min(untilJd, untilDays)
  const sortedAssignable = useMemo(
    () => [...assignable].sort((a, b) => Number(b.id === selfId) - Number(a.id === selfId)),
    [assignable, selfId],
  )
  const voiceContext = useMemo<VoiceDraftContext>(() => ({
    locale,
    known_assignees: assignable.map((u) => u.full_name),
    known_labels: labels.map((l) => l.title),
  }), [locale, assignable, labels])

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['tasks'] })
    qc.invalidateQueries({ queryKey: ['tasks-due-today'] })
    qc.invalidateQueries({ queryKey: ['task-labels'] })
    if (task?.id) qc.invalidateQueries({ queryKey: ['task', task.id] })
  }

  const uploadPending = async (taskIds: string[]) => {
    if (!pendingFiles.length) return
    for (const id of taskIds) {
      for (const file of pendingFiles) {
        await tasksService.uploadAttachment(id, file)
      }
    }
  }

  const save = useMutation({
    mutationFn: async ({ body, asDraft }: { body: TaskWriteBody; asDraft: boolean }) => {
      if (task) {
        const updated = await tasksService.update(task.id, {
          ...body,
          assignee_ids: body.assignee_ids?.slice(0, 1),
        })
        await uploadPending([task.id])
        if (task.is_draft && !asDraft) {
          const published = await tasksService.publish(task.id)
          return { tasks: [published.data] }
        }
        return { tasks: [updated.data] }
      }
      const created = await tasksService.create({ ...body, draft: asDraft })
      await uploadPending(created.data.tasks.map((row) => row.id))
      return created.data
    },
    onSuccess: (result) => {
      invalidate()
      const toast = useToastStore.getState()
      const first = result.tasks[0]
      const count = result.tasks.length
      if (first?.is_draft) {
        toast.push(t('task_draft_saved'), 'info')
      } else if (count > 1) {
        toast.push(`${t('task_created')} ×${count}`, 'success')
      } else if (first?.jira_issue_key && first.jira_sync_status === 'synced') {
        toast.push(`${t('task_synced_toast')} ${first.jira_issue_key}`, 'success')
      } else if (first?.jira_sync_status === 'pending') {
        toast.push(t('task_pending_toast'), 'info')
      } else if (first?.needs_assignment) {
        toast.push(t('task_inbox_saved'), 'info')
      } else {
        toast.push(task ? t('task_updated') : t('task_created'), 'success')
      }
      onClose()
    },
  })

  const addLabel = useMutation({
    mutationFn: () => tasksService.createLabel(newLabel.trim(), LABEL_COLORS[labels.length % LABEL_COLORS.length]),
    onSuccess: (res) => {
      setLabelIds((prev) => [...prev, res.data.id])
      setNewLabel('')
      qc.invalidateQueries({ queryKey: ['task-labels'] })
    },
  })

  if (!open) return null

  const fail = (field: ErrorField, message: string) => {
    setErrorField(field)
    setError(message)
  }

  /** Mark a field as hand-edited: drops its AI highlight and protects it from later drafts. */
  const touch = (field: Field) => {
    touched.current.add(field)
    if (aiFilled.has(field)) {
      setAiFilled((prev) => {
        const next = new Set(prev)
        next.delete(field)
        return next
      })
    }
  }

  const applyDraft = (draft: MediaTaskDraft, voice: File) => {
    const d = draft.task
    const filled = new Set<Field>()
    const free = (f: Field) => !touched.current.has(f)

    if (free('title') && d.title) { setTitle(d.title); filled.add('title') }
    if (free('type') && d.task_type) { setTaskType(d.task_type); filled.add('type') }
    if (free('priority') && d.priority) { setPriority(d.priority); filled.add('priority') }
    if (free('estimate') && d.estimate_minutes) {
      const [h, m] = splitEstimate(d.estimate_minutes)
      setHours(h)
      setMins(m)
      setCustomEstimate(false)
      filled.add('estimate')
    }
    if (free('due') && d.due_date) {
      const [jy, jm, jd] = isoToJalali(d.due_date)
      setDueJy(jy)
      setDueJm(jm)
      setDueJd(jd)
      setCustomDue(false)
      filled.add('due')
    }
    if (free('description') && d.description) { setDescription(d.description); filled.add('description') }
    if (free('repo') && d.repo_name) { setRepoName(d.repo_name); filled.add('repo') }
    if (free('reproduction') && d.reproduction_steps) { setReproduction(d.reproduction_steps); filled.add('reproduction') }
    if (free('screenshot') && d.screenshot_url) { setScreenshotUrl(d.screenshot_url); filled.add('screenshot') }
    if (free('recurrence') && d.recurrence && d.recurrence !== 'none') {
      setRecurrence(d.recurrence)
      if (d.recurrence_until) {
        const [uy, um, ud] = isoToJalali(d.recurrence_until)
        setHasUntil(true)
        setUntilJy(uy)
        setUntilJm(um)
        setUntilJd(ud)
      }
      filled.add('recurrence')
    }
    if (canApprove && free('autoApprove') && typeof d.auto_approve === 'boolean') {
      setAutoApprove(d.auto_approve)
      filled.add('autoApprove')
    }

    const people = matchAssignees(draft.hints.assignees ?? [], assignable, selfId)
    if (free('assignees') && people.ids.length) {
      setAssigneeIds(task ? people.ids.slice(0, 1) : people.ids)
      filled.add('assignees')
    }
    const tags = matchLabels(draft.hints.labels ?? [], labels)
    if (free('labels') && tags.ids.length) {
      setLabelIds((prev) => Array.from(new Set([...prev, ...tags.ids])))
      filled.add('labels')
    }

    if (['description', 'repo', 'reproduction', 'screenshot', 'recurrence', 'labels'].some((f) => filled.has(f as Field))) {
      setMore(true)
    }

    setAiFilled(filled)
    setAiNotes({
      missing: draft.missing_required,
      unmatchedAssignees: people.unmatched,
      unmatchedLabels: tags.unmatched,
      parent: draft.hints.parent ?? null,
    })
    setPendingFiles((prev) => [...prev.filter((f) => f !== aiVoice.current), voice])
    aiVoice.current = voice
    fail(null, '')
  }

  const detachAiVoice = () => {
    setPendingFiles((prev) => prev.filter((f) => f !== aiVoice.current))
    aiVoice.current = null
    setAiFilled(new Set())
    setAiNotes(null)
  }

  const submit = (asDraft = false) => {
    if (save.isPending) return
    const estimate = (Number(hours) || 0) * 60 + (Number(mins) || 0)
    if (!title.trim()) { fail('title', t('task_err_title')); return }
    if (!isUrgent && estimate < 1) { fail('estimate', t('task_err_estimate')); return }
    if (!canLeaveUnassigned && assigneeIds.length < 1) { fail('assignee', t('task_err_assignee')); return }
    if (task && assigneeIds.length > 1) { fail('assignee', t('task_one_assignee')); return }
    fail(null, '')
    save.mutate({ asDraft, body: {
      title: title.trim(),
      estimate_minutes: estimate > 0 ? estimate : null,
      due_date: jalaliToIso(dueJy, dueJm, safeDay),
      description: description.trim() || null,
      priority,
      task_type: taskType,
      reproduction_steps: reproduction.trim() || null,
      screenshot_url: screenshotUrl.trim() || null,
      repo_name: repoName.trim() || null,
      parent_task_id: parentTask?.id || task?.parent_task_id || null,
      auto_approve: canApprove ? autoApprove : undefined,
      recurrence,
      recurrence_until: recurrence !== 'none' && hasUntil
        ? jalaliToIso(untilJy, untilJm, safeUntilDay)
        : null,
      assignee_ids: assigneeIds,
      label_ids: labelIds,
    } })
  }

  const toggleAssignee = (id: string) => {
    touch('assignees')
    if (errorField === 'assignee') fail(null, '')
    if (task) {
      setAssigneeIds((prev) => (prev.includes(id) ? [] : [id]))
      return
    }
    setAssigneeIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const estimateMinutes = (Number(hours) || 0) * 60 + (Number(mins) || 0)
  const showCustomEstimate = customEstimate || (estimateMinutes > 0 && !ESTIMATE_PRESETS.includes(estimateMinutes))
  const dueIso = jalaliToIso(dueJy, dueJm, safeDay)
  const duePreset = DUE_PRESETS.find((p) => offsetIso(p.days) === dueIso)
  const showCustomDue = customDue || !duePreset
  const pendingVoices = pendingFiles.filter((f) => f.type.startsWith('audio/') && f !== aiVoice.current)
  const otherFiles = pendingFiles.filter((f) => !f.type.startsWith('audio/'))
  const savedVoices = task?.attachments?.filter((a) => a.kind === 'audio') ?? []
  const savedOthers = task?.attachments?.filter((a) => a.kind !== 'audio') ?? []
  const ai = (f: Field) => aiFilled.has(f)
  const missingNotes = [
    ...(aiNotes?.missing ?? []).map((m) => (MISSING_KEY[m] ? t(MISSING_KEY[m]) : m)),
    ...(aiNotes?.unmatchedAssignees ?? []).map((n) => `${t('task_assignees')}: «${n}»`),
    ...(aiNotes?.unmatchedLabels ?? []).map((n) => `${t('task_labels')}: «${n}»`),
    ...(aiNotes?.parent && !parentTask ? [`${t('task_parent')}: «${aiNotes.parent}»`] : []),
  ]

  const setEstimate = (minutes: number) => {
    touch('estimate')
    setHours(String(Math.floor(minutes / 60)))
    setMins(String(minutes % 60))
    setCustomEstimate(false)
    if (errorField === 'estimate') fail(null, '')
  }
  const setDueOffset = (offset: number) => {
    touch('due')
    const [jy, jm, jd] = isoToJalali(offsetIso(offset))
    setDueJy(jy)
    setDueJm(jm)
    setDueJd(jd)
    setCustomDue(false)
  }
  const removePending = (file: File) => setPendingFiles((prev) => prev.filter((f) => f !== file))

  const sheet = (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-sheet-title"
        className="flex max-h-[100dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border border-ink-200 bg-white shadow-lift animate-fade-up sm:max-h-[min(92dvh,900px)] sm:rounded-2xl dark:border-ink-700 dark:bg-ink-900"
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit(false)
        }}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center gap-3 border-b border-ink-100 px-5 py-3 dark:border-ink-800">
          <h2 id="task-sheet-title" className="font-display font-semibold text-ink-900 dark:text-ink-50">
            {task ? t('task_edit') : t('new_task')}
          </h2>
          <div className={`remo-seg ms-auto ${ai('type') ? 'ring-2 ring-accent-400/50' : ''}`}>
            {(['sprint', 'urgent'] as TaskType[]).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => { touch('type'); setTaskType(value) }}
                className={`remo-seg-item ${taskType === value ? (value === 'urgent' ? 'bg-heat-500 !text-white shadow-sm' : 'remo-seg-item-active') : ''}`}
              >
                {value === 'urgent' ? t('task_type_urgent') : t('task_type_sprint')}
              </button>
            ))}
          </div>
          <button onClick={onClose} className="remo-btn-ghost h-8 w-8 !p-0 text-lg" aria-label={t('close')}>×</button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
          {!task && (
            <>
              <VoiceTaskCapture context={voiceContext} onDraft={applyDraft} onReset={detachAiVoice} />
              {aiNotes && missingNotes.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-300">
                  <span className="font-medium">{t('task_ai_missing')}</span>{' '}
                  {missingNotes.join('، ')}
                </div>
              )}
              {!aiNotes && (
                <div className="flex items-center gap-3 text-[11px] text-ink-400">
                  <span className="h-px flex-1 bg-ink-100 dark:bg-ink-800" />
                  {t('task_or_manual')}
                  <span className="h-px flex-1 bg-ink-100 dark:bg-ink-800" />
                </div>
              )}
            </>
          )}

          {(parentTask || isUrgent) && (
            <div className="space-y-1">
              {parentTask && (
                <p className="text-[11px] text-accent-700 dark:text-accent-300">
                  {t('task_parent')}: {parentTask.key} · {parentTask.title}
                </p>
              )}
              {isUrgent && <p className="text-[11px] text-heat-600">{t('task_urgent_hint')}</p>}
            </div>
          )}

          <div className="relative">
            <input
              value={title}
              onChange={(e) => {
                touch('title')
                setTitle(e.target.value)
                if (errorField === 'title') fail(null, '')
              }}
              placeholder={t('task_title_placeholder')}
              aria-label={t('task_title')}
              className={`remo-input !py-3 !text-base font-medium ${ai('title') ? '!border-accent-400 !bg-accent-50/50 pe-12 dark:!bg-accent-950/20' : ''} ${errorField === 'title' ? '!border-heat-500 !ring-heat-500/20' : ''}`}
              autoFocus={Boolean(task)}
            />
            {ai('title') && <AiBadge className="absolute end-3 top-1/2 -translate-y-1/2" />}
          </div>

          {/* Voice notes (edit mode — create mode uses the capture panel above) */}
          {task && (
            <section>
              <SectionLabel>{t('task_voice_section')}</SectionLabel>
              <VoiceRecorder
                sendLabel={t('voice_attach')}
                sendIcon="check"
                onSend={(rec) => {
                  const file = recordingToFile(rec)
                  voiceMeta.current.set(file, { peaks: rec.peaks, durationMs: rec.durationMs })
                  setPendingFiles((prev) => [...prev, file])
                }}
              />
              {(savedVoices.length > 0 || pendingVoices.length > 0) && (
                <ul className="mt-2 space-y-1.5">
                  {savedVoices.map((att) => (
                    <li key={att.id} className="rounded-xl bg-ink-50 px-3 py-1.5 dark:bg-ink-950/50">
                      <VoiceNotePlayer load={() => tasksService.fetchAttachmentBlob(att.id)} />
                    </li>
                  ))}
                  {pendingVoices.map((file) => (
                    <li key={file.name} className="flex items-center gap-2 rounded-xl bg-accent-50 px-3 py-1.5 dark:bg-accent-950/30">
                      <VoiceNotePlayer
                        blob={file}
                        peaks={voiceMeta.current.get(file)?.peaks}
                        durationMs={voiceMeta.current.get(file)?.durationMs}
                        className="flex-1"
                      />
                      <RemoveButton onClick={() => removePending(file)} label={t('voice_discard')} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Estimate */}
          <section>
            <SectionLabel required={!isUrgent} optional={isUrgent ? t('task_optional') : undefined} ai={ai('estimate')}>
              {t('task_estimate')}
            </SectionLabel>
            <div className={`flex flex-wrap gap-1.5 rounded-xl ${errorField === 'estimate' ? errorRing : ''}`}>
              {ESTIMATE_PRESETS.map((m) => (
                <Chip key={m} on={!showCustomEstimate && estimateMinutes === m} ai={ai('estimate')} onClick={() => setEstimate(m)}>
                  {formatMinutes(m, t)}
                </Chip>
              ))}
              <Chip on={showCustomEstimate} ai={ai('estimate')} onClick={() => setCustomEstimate(true)}>{t('task_custom')}</Chip>
            </div>
            {showCustomEstimate && (
              <div className="mt-2 flex max-w-xs gap-2">
                <NumberField value={hours} onChange={(v) => { touch('estimate'); setHours(v) }} suffix={t('task_hours')} autoFocus={customEstimate} />
                <NumberField value={mins} onChange={(v) => { touch('estimate'); setMins(v) }} suffix={t('task_mins')} max={59} />
              </div>
            )}
          </section>

          {/* Due */}
          <section>
            <SectionLabel required ai={ai('due')}>{t('task_due')}</SectionLabel>
            <div className="flex flex-wrap gap-1.5">
              {DUE_PRESETS.map((p) => (
                <Chip key={p.key} on={!customDue && duePreset?.key === p.key} ai={ai('due')} onClick={() => setDueOffset(p.days)}>
                  {t(p.key)}
                </Chip>
              ))}
              <Chip on={showCustomDue} ai={ai('due')} onClick={() => setCustomDue(true)}>
                {showCustomDue ? `${safeDay} ${JALALI_MONTHS[dueJm - 1]}` : t('task_custom')}
              </Chip>
            </div>
            {showCustomDue && (
              <div className="mt-2 flex max-w-xs gap-1.5">
                <select value={safeDay} onChange={(e) => { touch('due'); setDueJd(Number(e.target.value)) }} className="remo-input !px-2 text-sm">
                  {Array.from({ length: days }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <select value={dueJm} onChange={(e) => { touch('due'); setDueJm(Number(e.target.value)) }} className="remo-input !px-2 text-sm">
                  {JALALI_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
                </select>
                <select value={dueJy} onChange={(e) => { touch('due'); setDueJy(Number(e.target.value)) }} className="remo-input !px-2 text-sm">
                  {[dueJy - 1, dueJy, dueJy + 1, dueJy + 2].map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </div>
            )}
          </section>

          {/* Assignees */}
          <section>
            <SectionLabel required={!canLeaveUnassigned} ai={ai('assignees')}>{t('task_assignees')}</SectionLabel>
            <div className={`flex flex-wrap gap-1.5 rounded-xl ${errorField === 'assignee' ? errorRing : ''}`}>
              {canLeaveUnassigned && (
                <button
                  type="button"
                  onClick={() => { touch('assignees'); setAssigneeIds([]) }}
                  className={`remo-toggle !py-1.5 ${assigneeIds.length === 0 ? 'remo-toggle-warn' : ''}`}
                >
                  {t('task_leave_unassigned')}
                </button>
              )}
              {sortedAssignable.map((user) => (
                <Chip key={user.id} on={assigneeIds.includes(user.id)} ai={ai('assignees')} onClick={() => toggleAssignee(user.id)}>
                  {user.full_name}
                </Chip>
              ))}
            </div>
            <p className="remo-hint mt-1.5 px-1">{task ? t('task_one_assignee') : t('task_multi_creates')}</p>
          </section>

          {/* Priority */}
          <section>
            <SectionLabel ai={ai('priority')}>{t('task_priority')}</SectionLabel>
            <div className={`remo-seg flex w-full ${ai('priority') ? 'ring-2 ring-accent-400/50' : ''}`}>
              {PRIORITIES.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => { touch('priority'); setPriority(item) }}
                  className={`remo-seg-item flex-1 ${priority === item ? 'remo-seg-item-active' : ''}`}
                >
                  {t(PRIORITY_KEY[item])}
                </button>
              ))}
            </div>
          </section>

          {/* More details */}
          <section className="rounded-xl border border-ink-100 dark:border-ink-800">
            <button
              type="button"
              onClick={() => setMore((v) => !v)}
              aria-expanded={more}
              className="flex w-full items-center gap-2 px-3 py-2.5 text-start"
            >
              <span className="text-sm font-medium text-ink-700 dark:text-ink-200">{t('task_more_details')}</span>
              {!more && <span className="remo-hint truncate">{t('task_more_details_hint')}</span>}
              <span className={`ms-auto text-ink-400 transition ${more ? 'rotate-180' : ''}`}>▾</span>
            </button>
            {more && (
              <div className="space-y-4 border-t border-ink-100 p-3 dark:border-ink-800">
                <label className="block">
                  <FieldLabel ai={ai('description')}>{t('task_description')}</FieldLabel>
                  <textarea
                    value={description}
                    onChange={(e) => { touch('description'); setDescription(e.target.value) }}
                    rows={3}
                    className={`remo-input mt-1 ${ai('description') ? aiInput : ''}`}
                  />
                </label>

                <div>
                  <FieldLabel ai={ai('labels')}>{t('task_labels')}</FieldLabel>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {labels.map((label) => {
                      const on = labelIds.includes(label.id)
                      return (
                        <button
                          key={label.id}
                          type="button"
                          onClick={() => {
                            touch('labels')
                            setLabelIds((prev) => (on ? prev.filter((id) => id !== label.id) : [...prev, label.id]))
                          }}
                          className="remo-chip border"
                          style={{ borderColor: label.color, background: on ? label.color : 'transparent', color: on ? '#fff' : label.color }}
                        >
                          {label.title}
                        </button>
                      )
                    })}
                    {canCreateLabel && (
                      <span className="flex gap-1">
                        <input
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && newLabel.trim()) {
                              e.preventDefault()
                              addLabel.mutate()
                            }
                          }}
                          placeholder={t('task_add_label')}
                          className="remo-input !w-32 !py-1 text-xs"
                        />
                        <button type="button" disabled={!newLabel.trim() || addLabel.isPending} onClick={() => addLabel.mutate()} className="remo-btn-secondary !px-2.5 !py-1">+</button>
                      </span>
                    )}
                  </div>
                </div>

                <div>
                  <span className="remo-label">{t('task_attachments')}</span>
                  <div className="mt-1.5 space-y-1.5">
                    {savedOthers.map((att) => (
                      <div key={att.id} className="flex items-center gap-2 rounded-lg bg-ink-50 px-2 py-1 text-xs dark:bg-ink-950/50">
                        <span className="remo-chip bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300">{att.kind}</span>
                        <span className="truncate text-ink-600 dark:text-ink-300">{att.filename}</span>
                      </div>
                    ))}
                    {otherFiles.map((file) => (
                      <div key={file.name} className="flex items-center gap-2 rounded-lg bg-accent-50 px-2 py-1 text-xs dark:bg-accent-950/30">
                        <span className="truncate text-ink-700 dark:text-ink-200">+ {file.name}</span>
                        <RemoveButton onClick={() => removePending(file)} label={t('voice_discard')} />
                      </div>
                    ))}
                    <button type="button" onClick={() => fileRef.current?.click()} className="remo-btn-secondary text-xs">
                      + {t('task_add_file')}
                    </button>
                    <input
                      ref={fileRef}
                      type="file"
                      multiple
                      accept="image/*,audio/*,.pdf,.txt,.doc,.docx,.png,.jpg,.jpeg,.webp"
                      className="hidden"
                      onChange={(e) => {
                        const files = Array.from(e.target.files || [])
                        if (files.length) setPendingFiles((prev) => [...prev, ...files])
                        e.target.value = ''
                      }}
                    />
                  </div>
                </div>

                <div>
                  <FieldLabel ai={ai('recurrence')}>{t('task_recurrence')}</FieldLabel>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {RECURRENCES.map((value) => (
                      <Chip key={value} on={recurrence === value} ai={ai('recurrence')} onClick={() => { touch('recurrence'); setRecurrence(value) }}>
                        {t(`task_recurrence_${value}` as 'task_recurrence_none')}
                      </Chip>
                    ))}
                  </div>
                  {recurrence !== 'none' && (
                    <label className="mt-2 flex flex-wrap items-center gap-2 remo-hint">
                      <input type="checkbox" checked={hasUntil} onChange={(e) => { touch('recurrence'); setHasUntil(e.target.checked) }} className="rounded border-ink-300 text-accent-700 focus:ring-accent-500" />
                      {t('task_recurrence_until')}
                      {hasUntil && (
                        <span className="flex gap-1">
                          <select value={safeUntilDay} onChange={(e) => { touch('recurrence'); setUntilJd(Number(e.target.value)) }} className="remo-input !w-auto !px-1.5 !py-1 text-xs">
                            {Array.from({ length: untilDays }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
                          </select>
                          <select value={untilJm} onChange={(e) => { touch('recurrence'); setUntilJm(Number(e.target.value)) }} className="remo-input !w-auto !px-1.5 !py-1 text-xs">
                            {JALALI_MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
                          </select>
                          <select value={untilJy} onChange={(e) => { touch('recurrence'); setUntilJy(Number(e.target.value)) }} className="remo-input !w-auto !px-1.5 !py-1 text-xs">
                            {[untilJy - 1, untilJy, untilJy + 1, untilJy + 2].map((y) => <option key={y} value={y}>{y}</option>)}
                          </select>
                        </span>
                      )}
                    </label>
                  )}
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <FieldLabel ai={ai('repo')}>{t('task_repo')}</FieldLabel>
                    <input value={repoName} onChange={(e) => { touch('repo'); setRepoName(e.target.value) }} className={`remo-input mt-1 ${ai('repo') ? aiInput : ''}`} placeholder="org/service" dir="ltr" />
                  </label>
                  <label className="block">
                    <FieldLabel ai={ai('screenshot')}>{t('task_screenshot_url')}</FieldLabel>
                    <input value={screenshotUrl} onChange={(e) => { touch('screenshot'); setScreenshotUrl(e.target.value) }} className={`remo-input mt-1 ${ai('screenshot') ? aiInput : ''}`} placeholder="https://" dir="ltr" />
                  </label>
                </div>
                <label className="block">
                  <FieldLabel ai={ai('reproduction')}>{t('task_reproduction')}</FieldLabel>
                  <textarea value={reproduction} onChange={(e) => { touch('reproduction'); setReproduction(e.target.value) }} rows={3} className={`remo-input mt-1 ${ai('reproduction') ? aiInput : ''}`} />
                </label>
              </div>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-ink-100 px-5 py-3 dark:border-ink-800">
          {error && <p role="alert" className="mb-2 text-xs text-heat-600">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {!task && canApprove ? (
              <label className="flex items-center gap-2 text-xs text-ink-600 dark:text-ink-300">
                <input
                  type="checkbox"
                  checked={autoApprove}
                  onChange={(e) => { touch('autoApprove'); setAutoApprove(e.target.checked) }}
                  className="rounded border-ink-300 text-accent-700 focus:ring-accent-500"
                />
                {t('task_auto_approve')}
                {ai('autoApprove') && <AiBadge />}
              </label>
            ) : (
              <span className="remo-hint hidden sm:inline">{t('task_shortcut_hint')}</span>
            )}
            <div className="ms-auto flex gap-2">
              <button onClick={onClose} className="remo-btn-ghost">{t('cancel')}</button>
              {(!task || task.is_draft) && (
                <button onClick={() => submit(true)} disabled={save.isPending} className="remo-btn-secondary">
                  {t('task_save_draft')}
                </button>
              )}
              <button onClick={() => submit(false)} disabled={save.isPending} className="remo-btn-primary min-w-[6.5rem]">
                {save.isPending ? t('saving') : task?.is_draft ? t('task_publish') : t('task_save')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )

  // Portal: <main> keeps a `transform` from its fade-up animation, which would
  // otherwise become the containing block for `position: fixed` and pin the
  // sheet to the middle of the page instead of the viewport.
  return createPortal(sheet, document.body)
}

/* ---------- small pieces ---------- */

const aiInput = '!border-accent-400 !bg-accent-50/50 dark:!bg-accent-950/20'

function AiBadge({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full bg-accent-100 px-1.5 py-px text-[10px] font-semibold text-accent-700 dark:bg-accent-900/50 dark:text-accent-300 ${className}`}>
      ✦ AI
    </span>
  )
}

function SectionLabel({ children, required, optional, ai }: {
  children: ReactNode
  required?: boolean
  optional?: string
  ai?: boolean
}) {
  return (
    <div className="mb-1.5 flex items-center gap-1 px-0.5">
      <span className="remo-label">{children}</span>
      {required && <span className="text-xs text-heat-500">*</span>}
      {optional && <span className="remo-hint">({optional})</span>}
      {ai && <AiBadge className="ms-1" />}
    </div>
  )
}

function FieldLabel({ children, ai }: { children: ReactNode; ai?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="remo-label">{children}</span>
      {ai && <AiBadge />}
    </span>
  )
}

function Chip({ on, ai, onClick, children }: { on: boolean; ai?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`remo-toggle !py-1.5 ${on ? `remo-toggle-on ${ai ? 'ring-2 ring-accent-300 ring-offset-1 dark:ring-accent-700 dark:ring-offset-ink-900' : ''}` : 'hover:border-ink-300 dark:hover:border-ink-600'}`}
    >
      {children}
    </button>
  )
}

function NumberField({ value, onChange, suffix, max, autoFocus }: {
  value: string
  onChange: (v: string) => void
  suffix: string
  max?: number
  autoFocus?: boolean
}) {
  return (
    <label className="relative block flex-1">
      <input
        type="number"
        min={0}
        max={max}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoFocus={autoFocus}
        className="remo-input pe-14"
      />
      <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-xs text-ink-400">{suffix}</span>
    </label>
  )
}

function RemoveButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="ms-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-ink-400 hover:bg-heat-500/10 hover:text-heat-600"
    >
      ×
    </button>
  )
}
