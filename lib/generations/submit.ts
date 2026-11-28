import "server-only"

import { after } from "next/server"
import { ObjectId } from "mongodb"
import { z } from "zod"

import { findModel, parseSettings } from "@/generation/catalog"
import { groupMedia, inferInputMode } from "@/generation/catalog/media-inputs"
import type { GenerationPlane } from "@/generation/catalog/types"
import { toPlatform } from "@/generation/to-platform"
import { UserFacingError } from "@/lib/errors"
import type { SessionUser } from "@/lib/auth/session"
import { NotFoundError } from "@/lib/errors"
import {
  debitGeneration,
  isDuplicateKey,
  refundGeneration,
  withTransaction,
} from "@/lib/billing/ledger"
import { planOf } from "@/lib/billing/plans"
import {
  extraItems,
  factorFor,
  priceKey,
  quoteRequest,
  usdForRequest,
} from "@/lib/billing/price"
import { pricingContext } from "@/lib/billing/pricing"
import {
  collections,
  IN_FLIGHT,
  type GenerationDoc,
} from "@/lib/db/collections"
import { env } from "@/lib/env"
import { provider } from "@/lib/providers"
import {
  AmbiguousSubmitError,
  describePlatformError,
  PlatformError,
  PlatformNotConfiguredError,
} from "@/lib/providers/errors"
import type { PlatformRequest } from "@/lib/providers/types"
import { webhookUrlFor } from "@/lib/providers/webhook"
import { enforceRateLimit, LIMITS } from "@/lib/rate-limit"

import { shotSubmitInput } from "@/lib/stories/shot-submit"

import { finalizeGeneration } from "./finalize"

import { resolveOwnedMedia } from "./media"
import { toGenerationView } from "./serialize"
import type { GenerationView } from "./view"

export const submitSchema = z.object({
  submitKey: z.uuid({ message: "Invalid submission." }),
  modelId: z.string().min(1).max(80),
  prompt: z.string().max(12_000, "That prompt is too long."),
  settings: z.record(z.string(), z.unknown()).default({}),
  media: z
    .array(
      z.object({
        role: z.enum(["start", "end", "reference", "video", "audio", "source"]),
        url: z.url().max(2048),
        name: z.string().max(200).optional(),
      })
    )
    .max(60)
    .default([]),
  projectId: z.string().nullish(),
  presetId: z.string().max(80).optional(),
  /** A finished draft of this model to finalize (drafts only). */
  fromDraft: z.string().optional(),
  /**
   * Generate a story shot: the server assembles prompt, media and framing
   * from the shot (lib/stories/plane.ts); the client's are ignored.
   */
  shotId: z.string().optional(),
  /** One of the user's voices, for voice models. */
  voiceId: z.string().optional(),
})

export type SubmitInput = z.input<typeof submitSchema>

function aspectOf(settings: Record<string, unknown>): number {
  const raw = settings.aspectRatio ?? settings.aspect_ratio
  if (typeof raw !== "string") return 1
  const [w, h] = raw.split(/[:x/]/).map(Number)
  return w && h ? w / h : 1
}

/** Live estimate drift above this blocks the submit (margin would be unsafe). */
const BLOCK_DRIFT = 1.25
/** Any drift above this flags the model for repricing in admin. */
const FLAG_DRIFT = 1.01

/**
 * Compare the provider's live estimate with the USD basis our price was
 * computed from. Small drift flags admin; large drift refuses the submit.
 * Providers without an estimate endpoint skip the guard.
 */
async function guardPrice(
  modelId: string,
  request: PlatformRequest,
  ourUsd: number
): Promise<void> {
  const estimate = provider(request.provider).estimate
  if (!env().HF_PRICE_GUARD || !estimate) return
  const path = priceKey(request)
  let liveUsd: number
  try {
    liveUsd = (
      await Promise.race([
        estimate(request),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("estimate timeout")), 1_500)
        ),
      ])
    ).usd
  } catch {
    return // fail open: the table price stands
  }
  const { modelPricing } = await collections()
  if (liveUsd <= ourUsd * FLAG_DRIFT) {
    // Back in line (e.g. after `pnpm pricing:sync`): clear a stale flag.
    await modelPricing.updateOne(
      { modelId, "repriceNeeded.path": path },
      { $unset: { repriceNeeded: "" }, $set: { updatedAt: new Date() } }
    )
    return
  }
  await modelPricing.updateOne(
    { modelId },
    {
      $set: {
        repriceNeeded: { path, liveUsd, ourUsd, at: new Date() },
        updatedAt: new Date(),
      },
      $setOnInsert: { enabled: true },
    },
    { upsert: true }
  )
  console.error(
    `[pricing] live cost $${liveUsd} exceeds our price basis $${ourUsd} for ${path}`
  )
  if (liveUsd <= ourUsd * BLOCK_DRIFT) return
  throw new UserFacingError(
    "This setting is being repriced. Try again shortly or pick another model.",
    "REPRICING"
  )
}

export async function submitGeneration(
  user: SessionUser,
  raw: unknown
): Promise<GenerationView> {
  const parsed = submitSchema.parse(raw)
  const shot = parsed.shotId
    ? await shotSubmitInput(user.objectId, parsed.shotId)
    : undefined
  const input = shot
    ? {
        ...parsed,
        modelId: shot.modelId,
        prompt: shot.prompt,
        media: shot.media,
        settings: { ...parsed.settings, ...shot.settings },
        projectId: shot.story.projectId?.toHexString() ?? null,
      }
    : parsed
  await enforceRateLimit(
    `submit:${user.id}`,
    LIMITS.submitPerUser.limit,
    LIMITS.submitPerUser.window,
    "You're generating very fast. Wait a moment and try again."
  )
  const { generations, users, projects } = await collections()

  // Same Generate press twice (double click, retry, two tabs): one generation.
  const existing = await generations.findOne({
    userId: user.objectId,
    submitKey: input.submitKey,
  })
  if (existing) return toGenerationView(existing)

  const model = findModel(input.modelId)
  if (!model) throw new UserFacingError("Unknown model.", "UNKNOWN_MODEL")
  const pricing = await pricingContext()
  if (pricing.disabled.has(model.id))
    throw new UserFacingError(
      "This model is currently unavailable.",
      "MODEL_DISABLED"
    )

  const media = await resolveOwnedMedia(user.objectId, input.media)
  const draft = input.fromDraft
    ? await ownedDraft(user, model.id, input.fromDraft)
    : undefined
  const voice = input.voiceId
    ? await ownedVoice(user.objectId, input.voiceId)
    : undefined
  let plane: GenerationPlane
  let request: PlatformRequest
  try {
    plane = {
      model: model.id,
      inputMode: inferInputMode(model, media),
      prompt: { text: input.prompt.trim() },
      media: groupMedia(media),
      settings: parseSettings(model, input.settings),
      ...(draft ? { draft: draft.plane } : {}),
      ...(voice ? { voice } : {}),
    }
    // Paths and bodies come from the catalog, never from the client.
    request = toPlatform(plane)
  } catch (caught) {
    throw new UserFacingError(
      caught instanceof Error ? caught.message : "Invalid request.",
      "INVALID_INPUT"
    )
  }

  const key = priceKey(request)
  const usdRule = pricing.usd[key]
  const creditRule = pricing.credits[key]
  if (!usdRule || !creditRule)
    throw new UserFacingError(
      "This option isn't available yet. Try another model or setting.",
      "UNPRICED"
    )
  const quote = quoteRequest(request, media, pricing.credits)
  const priceUsd = usdForRequest(usdRule, request, media, quote.units)
  await guardPrice(model.id, request, priceUsd)

  let projectId: ObjectId | null = null
  if (input.projectId) {
    if (!ObjectId.isValid(input.projectId))
      throw new NotFoundError("Project not found.")
    const project = await projects.findOne({
      _id: new ObjectId(input.projectId),
      userId: user.objectId,
    })
    if (!project) throw new NotFoundError("Project not found.")
    projectId = project._id
  }

  const generationId = new ObjectId()
  const now = new Date()
  const doc: GenerationDoc = {
    _id: generationId,
    userId: user.objectId,
    projectId,
    submitKey: input.submitKey,
    surface: model.surface,
    modelId: model.id,
    modelLabel: model.label,
    provider: request.provider,
    modelPath: request.path,
    requestBody: request.body,
    ...(draft ? { parentGenerationId: draft.parentId } : {}),
    ...(shot ? { shotId: shot.shot._id } : {}),
    prompt: draft?.prompt ?? plane.prompt.text,
    settings: plane.settings,
    media: media.map(({ role, kind, displayUrl, name }) => ({
      role,
      kind,
      url: displayUrl,
      ...(name ? { name } : {}),
    })),
    status: "pending_submit",
    cost: quote.credits,
    costSplit: { subscription: 0, topup: 0 },
    refunded: 0,
    priceUsd,
    billing: {
      units: quote.units,
      provisional: quote.provisional,
      creditsPerUnit: creditRule.credits * factorFor(creditRule, request.body),
      unitScale: quote.unitScale,
      unitOffset: quote.unitOffset,
      extraCredits:
        (creditRule.perItem?.credits ?? 0) * extraItems(creditRule, media),
    },
    outputs: [],
    aspect: aspectOf(plane.settings),
    isPublic: false,
    ...(input.presetId ? { presetId: input.presetId } : {}),
    createdAt: now,
    updatedAt: now,
    finalizeAttempts: 0,
  }

  try {
    await withTransaction(async (session) => {
      const account = await users.findOne(
        { _id: user.objectId },
        { session, projection: { plan: 1 } }
      )
      const limit = planOf(account?.plan).concurrency[model.surface]
      const running = await generations.countDocuments(
        {
          userId: user.objectId,
          surface: model.surface,
          status: { $in: [...IN_FLIGHT] },
        },
        { session }
      )
      if (running >= limit)
        throw new UserFacingError(
          `Your plan runs ${limit} ${model.surface} generation${limit === 1 ? "" : "s"} at a time. Wait for one to finish or upgrade for more.`,
          "CONCURRENCY"
        )
      // The debit writes the user document, so concurrent submits for one
      // user conflict and serialize: balance and concurrency stay exact.
      doc.costSplit = await debitGeneration(
        user.objectId,
        generationId,
        doc.cost,
        session
      )
      await generations.insertOne(doc, { session })
    })
  } catch (caught) {
    if (isDuplicateKey(caught)) {
      const again = await generations.findOne({
        userId: user.objectId,
        submitKey: input.submitKey,
      })
      if (again) return toGenerationView(again)
    }
    throw caught
  }

  return toGenerationView(await sendToPlatform(doc))
}

/** A voice the user owns, as the provider knows it. */
async function ownedVoice(userId: ObjectId, id: string) {
  const { voices } = await collections()
  const voice = ObjectId.isValid(id)
    ? await voices.findOne({ _id: new ObjectId(id), userId })
    : null
  if (!voice) throw new NotFoundError("Voice not found.")
  return { providerVoiceId: voice.providerVoiceId }
}

/** A finished draft of this model that the user owns, ready to finalize. */
async function ownedDraft(user: SessionUser, modelId: string, id: string) {
  const { generations } = await collections()
  const parent = ObjectId.isValid(id)
    ? await generations.findOne({
        _id: new ObjectId(id),
        userId: user.objectId,
      })
    : null
  if (!parent) throw new NotFoundError("Draft not found.")
  const draftId = parent.providerMeta?.draftId
  if (parent.modelId !== modelId || parent.status !== "completed" || !draftId)
    throw new UserFacingError(
      "Only a finished draft of this model can be finalized.",
      "NOT_A_DRAFT"
    )
  const seconds = Number(parent.settings.duration)
  return {
    parentId: parent._id,
    prompt: parent.prompt,
    plane: {
      id: draftId,
      seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 5,
    },
  }
}

/**
 * A synchronous provider's work runs after the response (Next's `after`),
 * then the generation is finalized. Outside a request (scripts) it runs
 * detached. Errors are recorded by the provider and refunded by finalize.
 */
function runAfterResponse(id: ObjectId, run: () => Promise<void>) {
  const work = async () => {
    try {
      await run()
      await finalizeGeneration(id)
    } catch (error) {
      // The reconciler finishes or refunds anything left in flight.
      console.error(
        `[submit] deferred work failed for ${id.toHexString()}`,
        error
      )
    }
  }
  try {
    after(work)
  } catch {
    void work()
  }
}

/** Submit a pending generation. Definite failures refund; ambiguous ones wait for the reconciler. */
export async function sendToPlatform(
  doc: GenerationDoc
): Promise<GenerationDoc> {
  const { generations } = await collections()
  const id = doc._id
  const providerId = doc.provider ?? "higgsfield"
  const target = provider(providerId)
  try {
    // Providers that name the request up front get it stored before the
    // send, so a lost reply is resolved by asking them, never by a resend.
    const known = target.requestIdFor?.(id.toHexString())
    if (known && !doc.providerRequestId) {
      await generations.updateOne(
        { _id: id, status: "pending_submit" },
        { $set: { providerRequestId: known, updatedAt: new Date() } }
      )
      doc = { ...doc, providerRequestId: known }
    }
    const queued = await target.submit(
      { provider: providerId, path: doc.modelPath, body: doc.requestBody },
      {
        generationId: id.toHexString(),
        webhookUrl: webhookUrlFor(providerId, id.toHexString()),
      }
    )
    if (queued.run) runAfterResponse(id, queued.run)
    const status = queued.status === "in_progress" ? "in_progress" : "queued"
    const updated = await generations.findOneAndUpdate(
      { _id: id, status: "pending_submit" },
      {
        $set: {
          status,
          providerRequestId: queued.requestId,
          submittedAt: new Date(),
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" }
    )
    return updated ?? doc
  } catch (caught) {
    if (caught instanceof AmbiguousSubmitError) {
      console.warn(
        `[submit] ambiguous submit for ${id.toHexString()}; reconciler will resolve`
      )
      return doc
    }
    const described =
      caught instanceof PlatformNotConfiguredError
        ? { message: "Generation isn't configured on this server yet." }
        : describePlatformError(providerId, caught)
    if ("operatorAlert" in described && described.operatorAlert)
      console.error(`[submit] OPERATOR ALERT: ${described.operatorAlert}`)
    if (caught instanceof PlatformError)
      console.warn(
        `[submit] platform rejected ${doc.modelPath}: ${caught.status} ${caught.message}`
      )
    await generations.updateOne(
      { _id: id, status: "pending_submit" },
      {
        $set: {
          status: "failed",
          errorKind: "submit",
          error: `${described.message.replace(/\.?$/, ".")}${
            described.message.includes("refunded") ? "" : " Credits refunded."
          }`,
          finishedAt: new Date(),
          updatedAt: new Date(),
        },
      }
    )
    await refundGeneration(id, "generation_refund")
    return (await generations.findOne({ _id: id })) ?? doc
  }
}
