import type { TaskLabel, UserBrief } from '@/types'

/** Fold the usual Persian/Arabic variants so "علي" matches "علی", etc. */
export function normalizeName(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[ـ‌‏‎]/g, ' ')
    .replace(/[ً-ْ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const SELF = new Set(['me', 'myself', 'من', 'خودم', 'برای خودم'])

/**
 * Resolve spoken names to user ids. A hint matches a user when every word of
 * the hint starts one of the user's name words ("علی" → "علی محمدی").
 * Ambiguous or unknown hints are returned in `unmatched`.
 */
export function matchAssignees(
  hints: string[],
  users: Pick<UserBrief, 'id' | 'full_name' | 'username'>[],
  selfId: string,
): { ids: string[]; unmatched: string[] } {
  const ids: string[] = []
  const unmatched: string[] = []
  const indexed = users.map((u) => ({
    id: u.id,
    words: normalizeName(`${u.full_name} ${u.username}`).split(' '),
    full: normalizeName(u.full_name),
  }))

  for (const raw of hints) {
    const hint = normalizeName(raw)
    if (!hint) continue
    if (SELF.has(hint)) {
      if (!ids.includes(selfId)) ids.push(selfId)
      continue
    }
    const exact = indexed.filter((u) => u.full === hint)
    const candidates = exact.length
      ? exact
      : indexed.filter((u) => hint.split(' ').every((w) => u.words.some((uw) => uw.startsWith(w))))
    if (candidates.length === 1) {
      if (!ids.includes(candidates[0].id)) ids.push(candidates[0].id)
    } else {
      unmatched.push(raw)
    }
  }
  return { ids, unmatched }
}

export function matchLabels(hints: string[], labels: TaskLabel[]): { ids: string[]; unmatched: string[] } {
  const ids: string[] = []
  const unmatched: string[] = []
  for (const raw of hints) {
    const hint = normalizeName(raw)
    const found = labels.find((l) => normalizeName(l.title) === hint)
    if (found) {
      if (!ids.includes(found.id)) ids.push(found.id)
    } else if (hint) {
      unmatched.push(raw)
    }
  }
  return { ids, unmatched }
}
