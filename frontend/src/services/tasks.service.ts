import api from './api'
import type {
  BulkDiscardResult,
  BulkError,
  BulkPublishResult,
  BulkUpdateResult,
  ImportResult,
  TaskAttachment,
  TaskDetail,
  TaskItem,
  TaskLabel,
  TaskPriority,
  TaskRecurrence,
  TaskType,
  UserBrief,
} from '@/types'

export type { BulkError }

export interface TaskListParams {
  scope?: 'mine' | 'team' | 'inbox'
  status?: string
  priority?: TaskPriority
  task_type?: TaskType
  due?: 'overdue' | 'week' | 'ets' | 'today' | 'hot'
  pipeline?: 'backlog' | 'approved'
  label_id?: string
  unsynced?: boolean
  drafts?: boolean
  needs_assignment?: boolean
  parent_task_id?: string
  roots_only?: boolean
  assignee_id?: string
  q?: string
  page?: number
  page_size?: number
}

export interface TaskPageResult { items: TaskItem[]; total: number }

export interface TaskWriteBody {
  title: string
  estimate_minutes?: number | null
  due_date?: string | null
  description?: string | null
  priority?: TaskPriority
  task_type?: TaskType
  reproduction_steps?: string | null
  screenshot_url?: string | null
  recurrence?: TaskRecurrence
  recurrence_until?: string | null
  parent_task_id?: string | null
  repo_name?: string | null
  epic_key?: string | null
  auto_approve?: boolean
  draft?: boolean
  assignee_ids?: string[]
  label_ids?: string[]
}

export interface TaskCreateResult {
  tasks: TaskDetail[]
}

export type BulkUpdateItem = { id: string } & Partial<TaskWriteBody>

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

export const tasksService = {
  list: (params: TaskListParams = {}) =>
    api.get<TaskItem[]>('/api/v1/tasks', { params }),

  get: (id: string) =>
    api.get<TaskDetail>(`/api/v1/tasks/${id}`),

  create: (body: TaskWriteBody) =>
    api.post<TaskCreateResult>('/api/v1/tasks', body),

  update: (id: string, body: Partial<TaskWriteBody>) =>
    api.patch<TaskDetail>(`/api/v1/tasks/${id}`, body),

  transition: (id: string, status: string) =>
    api.post<TaskDetail>(`/api/v1/tasks/${id}/transition`, { status }),

  cancel: (id: string) =>
    api.delete<TaskDetail>(`/api/v1/tasks/${id}`),

  publish: (id: string) =>
    api.post<TaskDetail>(`/api/v1/tasks/${id}/publish`),

  retrySync: (id: string) =>
    api.post<TaskDetail>(`/api/v1/tasks/${id}/sync/retry`),

  approve: (id: string, approve = true) =>
    api.post<TaskDetail>(`/api/v1/tasks/${id}/approve`, { approve }),

  assignable: () =>
    api.get<UserBrief[]>('/api/v1/tasks/assignable-users'),

  labels: () =>
    api.get<TaskLabel[]>('/api/v1/task-labels'),

  createLabel: (title: string, color: string) =>
    api.post<TaskLabel>('/api/v1/task-labels', { title, color }),

  uploadAttachment: (taskId: string, file: File | Blob, filename?: string) => {
    const form = new FormData()
    form.append('file', file, filename || (file instanceof File ? file.name : 'recording.webm'))
    return api.post<TaskAttachment>(`/api/v1/tasks/${taskId}/attachments`, form)
  },

  deleteAttachment: (attachmentId: string) =>
    api.delete(`/api/v1/tasks/attachments/${attachmentId}`),

  fetchAttachmentBlob: (attachmentId: string) =>
    api
      .get<Blob>(`/api/v1/tasks/attachments/${attachmentId}/file`, { responseType: 'blob' })
      .then((r) => r.data),

  downloadAttachment: async (attachmentId: string, filename: string) => {
    const response = await api.get(`/api/v1/tasks/attachments/${attachmentId}/file`, {
      responseType: 'blob',
    })
    saveBlob(response.data, filename)
  },

  importExcel: (file: File) => {
    const form = new FormData()
    form.append('file', file, file.name)
    return api.post<ImportResult>('/api/v1/tasks/import', form)
  },

  downloadTemplate: async () => {
    const response = await api.get<Blob>('/api/v1/tasks/import/template', { responseType: 'blob' })
    saveBlob(response.data, 'remo-task-template.xlsx')
  },

  bulkUpdate: (items: BulkUpdateItem[]) =>
    api.patch<BulkUpdateResult>('/api/v1/tasks/bulk', { items }),

  bulkPublish: (ids: string[]) =>
    api.post<BulkPublishResult>('/api/v1/tasks/bulk/publish', { ids }),

  bulkDiscard: (ids: string[]) =>
    api.post<BulkDiscardResult>('/api/v1/tasks/bulk/discard', { ids }),
}
