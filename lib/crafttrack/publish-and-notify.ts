import type { publishStage } from './publish-stage'
import type { sendAndRecordStageNotification } from './send-stage-notification'

type PublishResult = Awaited<ReturnType<typeof publishStage>>

type JourneyRecipient = {
  order: { orderNumber: string; customer: { email: string; name: string } }
}

type Deps = {
  /** Runs publishStage inside a DB transaction and resolves only once it has
   * committed. Throws if the publish failed (nothing was committed). */
  runPublish: (input: { stageId: string; actor: string }) => Promise<PublishResult>
  loadJourney: (journeyId: string) => Promise<JourneyRecipient>
  notify: typeof sendAndRecordStageNotification
  logError?: (message: string, err: unknown) => void
}

export type PublishAndNotifyResult =
  | { ok: true; stage: PublishResult['stage']; notified: boolean }
  | { ok: false }

/** Publish a stage, then — strictly after the transaction has committed —
 * email the customer about it. The email is sent only when:
 *   - the publish succeeded (a failed publish never emails), and
 *   - this is the stage's first publish (edits never re-notify), and
 *   - the stage is the journey's current stage after publishing, so the
 *     email always describes the same stage the dashboards show.
 * The stage name in the email is the just-published name, never a draft.
 * A notification failure never turns a successful publish into an error:
 * sendAndRecordStageNotification records SENT/FAILED and never throws. */
export async function publishStageAndNotify(
  input: { stageId: string; actor: string },
  deps: Deps,
): Promise<PublishAndNotifyResult> {
  const logError = deps.logError ?? ((message, err) => console.error(message, err))

  let result: PublishResult
  try {
    result = await deps.runPublish(input)
  } catch (err) {
    logError('[crafttrack] stage publish failed', err)
    return { ok: false }
  }

  if (!result.isFirstPublish || !result.isCurrentStage || !result.stage.publishedName) {
    return { ok: true, stage: result.stage, notified: false }
  }

  try {
    const journey = await deps.loadJourney(result.journeyId)
    const outcome = await deps.notify({
      journeyId: result.journeyId,
      stageId: input.stageId,
      stageName: result.stage.publishedName,
      orderNumber: journey.order.orderNumber,
      customerEmail: journey.order.customer.email,
      customerName: journey.order.customer.name,
    })
    return { ok: true, stage: result.stage, notified: outcome.ok }
  } catch (err) {
    // The stage IS published; only the follow-up email step failed.
    logError('[crafttrack] stage notification step failed', err)
    return { ok: true, stage: result.stage, notified: false }
  }
}
