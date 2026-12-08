import type { TaskPriority, TaskRecurrence, TaskType } from '@/types'

/** Contract: docs/voice-to-task-ai.md (schema_version 1.0). */
export interface MediaTaskDraft {
  schema_version: '1.0'
  transcript: string
  confidence: number
  task: {
    title: string
    description?: string | null
    task_type?: TaskType | null
    priority?: TaskPriority | null
    estimate_minutes?: number | null
    due_date?: string | null
    reproduction_steps?: string | null
    screenshot_url?: string | null
    repo_name?: string | null
    recurrence?: TaskRecurrence | null
    recurrence_until?: string | null
    auto_approve?: boolean | null
  }
  hints: { assignees?: string[]; labels?: string[]; parent?: string | null }
  missing_required: string[]
  ambiguities?: string[]
}

/** The AI app reports no intermediate steps: accepted, then result or error. */
export type VoiceDraftEvent =
  | { type: 'accepted' }
  | { type: 'result'; draft: MediaTaskDraft }
  | { type: 'error'; code: string; message: string }

export interface VoiceDraftContext {
  locale: 'fa' | 'en'
  known_assignees: string[]
  known_labels: string[]
  known_repos?: string[]
}

export class VoiceDraftError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

/**
 * Upload a voice note and stream the AI's progress (SSE over a POST response,
 * so the bearer token travels in a header, not the URL).
 * Resolves once the stream ends; rejects with VoiceDraftError on failure/abort.
 */
export async function streamVoiceDraft(
  file: File,
  context: VoiceDraftContext,
  onEvent: (event: VoiceDraftEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8080'
  const token = typeof window !== 'undefined' ? localStorage.getItem('access_token') : null
  const form = new FormData()
  form.append('file', file, file.name)
  form.append('context', JSON.stringify(context))

  let response: Response
  try {
    response = await fetch(`${base}/api/v1/task-voice-drafts`, {
      method: 'POST',
      body: form,
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      signal,
    })
  } catch (e) {
    if (signal?.aborted) throw new VoiceDraftError('aborted', 'aborted')
    throw new VoiceDraftError('network', e instanceof Error ? e.message : 'network error')
  }

  if (!response.ok || !response.body) {
    let detail = `HTTP ${response.status}`
    try {
      detail = (await response.json()).detail ?? detail
    } catch { /* not JSON */ }
    throw new VoiceDraftError(response.status === 401 ? 'unauthorized' : `http_${response.status}`, String(detail))
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let failed: VoiceDraftError | null = null
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let cut: number
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue // keepalive comment
        const event = JSON.parse(data) as VoiceDraftEvent
        if (event.type === 'error') failed = new VoiceDraftError(event.code, event.message)
        onEvent(event)
      }
    }
  } catch (e) {
    if (signal?.aborted) throw new VoiceDraftError('aborted', 'aborted')
    throw new VoiceDraftError('network', e instanceof Error ? e.message : 'stream error')
  }
  if (failed) throw failed
}
