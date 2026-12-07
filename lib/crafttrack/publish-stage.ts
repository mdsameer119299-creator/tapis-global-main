import type { Prisma } from '@prisma/client'

type TxClient = Prisma.TransactionClient

type PublishStageInput = {
  stageId: string
  actor: string
}

/** The publish transaction itself, extracted from the route handler so it
 * can be unit-tested against an injected fake tx (see
 * scripts/crafttrack-publish-stage.test.mjs) the same way
 * lib/crafttrack/journey-creation.ts's createJourneyWithStages already is.
 * Must be called inside an existing prisma.$transaction — sending the
 * notification email is the caller's job, done strictly after this
 * transaction commits (see stages/[stageId]/publish/route.ts). */
export async function publishStage(tx: TxClient, input: PublishStageInput) {
  const stage = await tx.journeyStage.findUniqueOrThrow({
    where: { id: input.stageId },
    include: { journey: { include: { stages: { orderBy: { sequence: 'asc' } } } } },
  })

  const isFirstPublish = stage.publishedAt === null
  const fromStatus = stage.publishedStatus

  const updated = await tx.journeyStage.update({
    where: { id: input.stageId },
    data: {
      publishedName: stage.draftName,
      publishedMessage: stage.draftMessage,
      publishedStatus: stage.draftStatus,
      publishedAt: new Date(),
      publishedBy: input.actor,
    },
  })

  // Publish this stage's own media only — the journey-level cover has its
  // own always-live lifecycle (see journeys/[journeyId]/cover/route.ts).
  await tx.journeyMedia.updateMany({
    where: { stageId: input.stageId },
    data: { isPublished: true },
  })

  await tx.stageEvent.create({
    data: {
      stageId: input.stageId,
      type: 'STAGE_PUBLISHED',
      summary: `${updated.publishedName} published`,
      fromStatus: fromStatus ?? undefined,
      toStatus: updated.publishedStatus ?? undefined,
      actor: input.actor,
    },
  })

  // "Last stage" is determined by actual sequence position within this
  // journey's real stages, never a hardcoded count — a future
  // non-standard template must not silently break Journey.completedAt.
  const journeyStages = stage.journey.stages
  const isLastStage = journeyStages[journeyStages.length - 1]?.id === input.stageId

  // Advance the journey's current-stage pointer to this stage on its FIRST
  // publish, when it is further along than the stage currently marked
  // current (or nothing is current yet). This keeps Journey.currentStageId —
  // what the admin header, order pages and the customer's order list show —
  // in step with what was just published and announced by email, in the same
  // transaction. Re-publishing (editing) a stage never moves the pointer, and
  // publishing an earlier stage out of order never moves it backwards; the
  // admin's "Set as current stage" action stays available for manual changes.
  const currentStageId = stage.journey.currentStageId ?? null
  const currentSequence = journeyStages.find((s: { id: string; sequence: number }) => s.id === currentStageId)?.sequence
  const advancesCurrentStage = isFirstPublish && (currentSequence === undefined || stage.sequence > currentSequence)

  if (advancesCurrentStage) {
    await tx.journey.update({
      where: { id: stage.journeyId },
      data: { currentStageId: input.stageId },
    })
  }

  const isCurrentStage = advancesCurrentStage || currentStageId === input.stageId

  if (isLastStage && updated.publishedStatus === 'COMPLETE') {
    await tx.journey.update({
      where: { id: stage.journeyId },
      data: { completedAt: new Date() },
    })
    await tx.stageEvent.create({
      data: { stageId: input.stageId, type: 'STAGE_COMPLETED', summary: 'Journey completed', actor: input.actor },
    })
  }

  return { stage: updated, isFirstPublish, isCurrentStage, journeyId: stage.journeyId }
}
