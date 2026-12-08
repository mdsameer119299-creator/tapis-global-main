import { NextResponse } from 'next/server'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { publishProductionUpdate } from '@/lib/crafttrack/publish-production-update'

export const runtime = 'nodejs'

// Publication, version allocation and the "nothing new to publish" decision are
// one atomic, row-locked unit in publishProductionUpdate, so a double click or two
// admins publishing at once cannot create two versions or send two emails.
export async function POST(_request: Request, props: { params: Promise<{ updateId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  try {
    const outcome = await publishProductionUpdate({ updateId: params.updateId, actor: actorEmail(auth.session) })
    if (outcome.kind === 'not-found') {
      return NextResponse.json({ ok: false, error: 'Production update not found.' }, { status: 404 })
    }
    return NextResponse.json({
      ok: true,
      updateId: outcome.updateId,
      version: outcome.version,
      unchanged: outcome.kind === 'unchanged',
      notification: outcome.notification,
    })
  } catch (error) {
    console.error('[crafttrack] production update publish failed', error)
    return NextResponse.json({ ok: false, error: 'Could not publish this update. Refresh and try again.' }, { status: 409 })
  }
}
