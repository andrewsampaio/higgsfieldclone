import "server-only"

import { randomUUID } from "node:crypto"

import { z } from "zod"

import type { SessionUser } from "@/lib/auth/session"
import { collections } from "@/lib/db/collections"
import { NotFoundError, UserFacingError } from "@/lib/errors"
import { submitGeneration } from "@/lib/generations/submit"
import type { GenerationView } from "@/lib/generations/view"
import { objectIdOrNotFound } from "@/lib/ids"

/**
 * Put a line in its speaker's voice: the voice changer over the human
 * recording (keeps timing, accent and delivery), or text to speech when
 * there is no recording. The generation is linked to the line right away so
 * the editor can attach the result when it finishes, even after a reload.
 */
const input = z.object({
  shotId: z.string(),
  index: z.number().int().min(0),
  mode: z.enum(["convert", "speak"]),
})

export async function applyVoiceToLine(
  user: SessionUser,
  raw: unknown
): Promise<GenerationView> {
  const { shotId, index, mode } = input.parse(raw)
  const { shots, characters } = await collections()
  const shot = await shots.findOne({
    _id: objectIdOrNotFound(shotId),
    userId: user.objectId,
  })
  const line = shot?.lines[index]
  if (!shot || !line) throw new NotFoundError("Line not found.")
  const speaker = await characters.findOne({
    _id: line.characterId,
    userId: user.objectId,
  })
  if (!speaker?.voiceId)
    throw new UserFacingError(
      `Give ${speaker?.name ?? "this character"} a voice first.`,
      "NO_VOICE"
    )
  if (mode === "convert" && !line.audio?.recordingUrl)
    throw new UserFacingError("Record the line first.", "NO_RECORDING")

  const generation = await submitGeneration(user, {
    submitKey: randomUUID(),
    voiceId: speaker.voiceId.toHexString(),
    ...(mode === "convert"
      ? {
          modelId: "voice-changer",
          prompt: "",
          settings: { removeBackgroundNoise: true },
          media: [{ role: "audio", url: line.audio!.recordingUrl! }],
        }
      : {
          modelId: "text-to-speech",
          prompt: line.text,
          settings: {},
          media: [],
        }),
  })
  await shots.updateOne(
    { _id: shot._id, userId: user.objectId },
    {
      $set: {
        [`lines.${index}.audio`]: {
          ...(line.audio?.recordingUrl
            ? {
                recordingUrl: line.audio.recordingUrl,
                ...(line.audio.recordingSec
                  ? { recordingSec: line.audio.recordingSec }
                  : {}),
              }
            : {}),
          conversionId: objectIdOrNotFound(generation.id),
        },
        updatedAt: new Date(),
      },
    }
  )
  return generation
}
