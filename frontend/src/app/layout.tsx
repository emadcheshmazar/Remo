import type { Metadata } from 'next'
import { Vazirmatn } from 'next/font/google'
import { AppVersion } from '@/components/AppVersion'
import { Providers } from './providers'
import './globals.css'

const vazir = Vazirmatn({
  subsets: ['arabic', 'latin'],
  variable: '--font-sans',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'remo',
  description: 'کارتیمی از هر جایی',
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="fa" className={vazir.variable}>
      <body>
        <Providers>{children}</Providers>
        <AppVersion />
      </body>
    </html>
  )
}
