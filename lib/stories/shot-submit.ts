import "server-only"

import type { ObjectId } from "mongodb"
import { z } from "zod"

import { getModel, parseSettings } from "@/generation/catalog"
import { groupMedia, inferInputMode } from "@/generation/catalog/media-inputs"
import { toPlatform } from "@/generation/to-platform"
import { quoteRequest } from "@/lib/billing/price"
import { pricingContext } from "@/lib/billing/pricing"
import { collections } from "@/lib/db/collections"
import { NotFoundError, UserFacingError } from "@/lib/errors"
import { resolveOwnedMedia, type ClientMedia } from "@/lib/generations/media"
import { toGenerationView } from "@/lib/generations/serialize"
import type { GenerationView } from "@/lib/generations/view"
import { objectIdOrNotFound } from "@/lib/ids"

import { buildShotPlane } from "./plane"

/**
 * What a shot submits: the story's model, the prompt and media assembled by
 * buildShotPlane, and the shot's framing and length. The browser chooses only
 * draft or not, and the resolution.
 */
export async function shotSubmitInput(userId: ObjectId, shotId: string) {
  const { shots, stories, characters, sets, voices } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const story = await stories.findOne({ _id: shot.storyId, userId })
  if (!story) throw new NotFoundError("Story not found.")
  const [cast, places, previous] = await Promise.all([
    characters.find({ userId, _id: { $in: shot.characterIds } }).toArray(),
    sets
      .find({ userId, _id: { $in: shot.setId ? [shot.setId] : [] } })
      .toArray(),
    shot.order > 0
      ? shots.findOne({ userId, storyId: story._id, order: shot.order - 1 })
      : null,
  ])
  const voiceIds = cast.flatMap((character) =>
    character.voiceId ? [character.voiceId] : []
  )
  const plane = buildShotPlane({
    story,
    shot,
    characters: cast,
    sets: places,
    voices: voiceIds.length
      ? await voices.find({ userId, _id: { $in: voiceIds } }).toArray()
      : [],
    ...(previous ? { previous } : {}),
  })
  if (!plane.prompt.trim())
    throw new UserFacingError(
      "Describe what happens in this shot first.",
      "EMPTY_SHOT"
    )
  return {
    shot,
    story,
    modelId: story.modelId,
    prompt: plane.prompt,
    media: plane.media as ClientMedia[],
    settings: plane.settings,
  }
}

const quoteInput = z.object({
  draft: z.boolean().default(true),
  resolution: z.enum(["480p", "720p", "1080p", "4k"]).default("720p"),
})

/** Credits a shot would cost as a draft or at a resolution, for the button labels. */
export async function quoteShot(
  userId: ObjectId,
  shotId: string,
  raw: unknown
): Promise<{ credits: number; prompt: string }> {
  const options = quoteInput.parse(raw)
  const input = await shotSubmitInput(userId, shotId)
  const model = getModel(input.modelId)
  const media = await resolveOwnedMedia(userId, input.media)
  const request = toPlatform({
    model: model.id,
    inputMode: inferInputMode(model, media),
    prompt: { text: input.prompt },
    media: groupMedia(media),
    settings: parseSettings(model, {
      ...input.settings,
      resolution: options.resolution,
      draft: options.draft,
    }),
  })
  const pricing = await pricingContext()
  const sent = request.body.positivePrompt ?? request.body.prompt
  return {
    credits: quoteRequest(request, media, pricing.credits).credits,
    // The prompt as the model receives it, with the media roles appended.
    prompt: typeof sent === "string" ? sent : input.prompt,
  }
}

/** Every generation made for a shot, newest first. */
export async function shotTakes(
  userId: ObjectId,
  shotId: string
): Promise<GenerationView[]> {
  const { generations, shots } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const docs = await generations
    .find({ userId, shotId: shot._id })
    .sort({ createdAt: -1 })
    .limit(40)
    .toArray()
  return docs.map(toGenerationView)
}
