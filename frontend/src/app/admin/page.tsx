'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/store/auth.store'
import { AppLayout } from '@/components/AppLayout'
import { UserTable } from '@/components/UserTable'
import { useT } from '@/hooks/useT'

export default function AdminPage() {
  const { user, hydrated } = useAuthStore()
  const router = useRouter()
  const t = useT()

  useEffect(() => {
    if (!hydrated) return
    if (!user) router.push('/login')
    else if (user.role !== 'ADMIN') router.push('/dashboard')
  }, [user, hydrated, router])

  if (!hydrated || !user || user.role !== 'ADMIN') return null

  return (
    <AppLayout>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-gray-800 dark:text-slate-100">{t('admin')}</h1>
        <Link href="/settings/jira" className="remo-btn-secondary text-xs">
          {t('jira_people_sync')}
        </Link>
      </div>
      <UserTable title={t('admin')} creatableRoles={['MANAGER', 'SUPERVISOR', 'MEMBER']} />
    </AppLayout>
  )
}
