import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { publishStage } from '@/lib/crafttrack/publish-stage'
import { publishStageAndNotify } from '@/lib/crafttrack/publish-and-notify'
import { sendAndRecordStageNotification } from '@/lib/crafttrack/send-stage-notification'

export const runtime = 'nodejs'

// Bodyless POST — the stageId route param is the only input.
export async function POST(_request: Request, props: { params: Promise<{ stageId: string }> }) {
  const params = await props.params;
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const actor = actorEmail(auth.session)

  // The notification email is sent OUTSIDE the transaction, deliberately,
  // and only after it commits — see lib/crafttrack/publish-and-notify.ts for
  // exactly when an email goes out. A failed send never rolls back or fails
  // the publish; it is recorded as a FAILED Notification row an admin can
  // see and retry from the Notifications tab.
  const result = await publishStageAndNotify(
    { stageId: params.stageId, actor },
    {
      runPublish: (input) => prisma.$transaction((tx) => publishStage(tx, input)),
      loadJourney: (journeyId) =>
        prisma.journey.findUniqueOrThrow({
          where: { id: journeyId },
          include: { order: { include: { customer: true } } },
        }),
      notify: sendAndRecordStageNotification,
    },
  )

  if (!result.ok) {
    return NextResponse.json({ ok: false, error: 'Could not publish this stage. Please try again.' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, stage: result.stage })
}
