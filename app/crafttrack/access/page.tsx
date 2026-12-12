import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { CUSTOMER_SESSION_COOKIE, verifyCustomerSession } from '@/lib/crafttrack/session'
import AccessForm from './AccessForm'
import { isSamplePath, safeCustomerNext } from '@/lib/crafttrack/safe-next'

export const metadata = { robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

export default async function CraftTrackAccessPage(props: { searchParams: Promise<{ next?: string }> }) {
  const next = safeCustomerNext((await props.searchParams).next)
  const token = (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value
  const session = token ? await verifyCustomerSession(token) : null

  // A sample link needs a full account login: an order-number session (scope "order") cannot open samples, so it
  // is shown the login form instead of being bounced back and forth.
  if (session && !(isSamplePath(next) && session.scope !== 'account')) {
    redirect(next ?? '/crafttrack/dashboard')
  }

  return (
    <div className="min-h-screen bg-ivory font-body flex items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm">
        <h1 className="font-display text-3xl text-ink text-center mb-2">
          CraftTrack<span className="text-gold">™</span>
        </h1>
        <p className="text-center text-sm text-ink-m mb-10">Track the Craft. Trust the Process.</p>
        <AccessForm next={next} startWithAccount={isSamplePath(next)} />
      </div>
    </div>
  )
}
