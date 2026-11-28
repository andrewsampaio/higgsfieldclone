import "server-only"

import { ObjectId } from "mongodb"
import { z } from "zod"

import { collections, type VoiceDoc } from "@/lib/db/collections"
import { NotFoundError, UserFacingError } from "@/lib/errors"
import { resolveOwnedMedia } from "@/lib/generations/media"
import { objectIdOrNotFound } from "@/lib/ids"
import {
  elevenlabs,
  type LibraryVoice,
} from "@/lib/providers/elevenlabs/client"
import { copyFromUrl } from "@/lib/storage"

/**
 * The user's voices: picked from the provider's library or cloned from
 * samples with a recorded consent. Characters speak with one of them.
 */

export interface VoiceView {
  id: string
  name: string
  source: VoiceDoc["source"]
  sampleUrl?: string
}

const toVoiceView = (doc: VoiceDoc): VoiceView => ({
  id: doc._id.toHexString(),
  name: doc.name,
  source: doc.source,
  ...(doc.sampleUrl ? { sampleUrl: doc.sampleUrl } : {}),
})

const MAX_VOICES = 100

export async function listVoices(userId: ObjectId): Promise<VoiceView[]> {
  const { voices } = await collections()
  const docs = await voices
    .find({ userId })
    .sort({ createdAt: -1 })
    .limit(MAX_VOICES)
    .toArray()
  return docs.map(toVoiceView)
}

/** Ready-made voices the provider account offers. */
export async function libraryVoices(): Promise<LibraryVoice[]> {
  return elevenlabs().voices()
}

async function roomFor(userId: ObjectId) {
  const { voices } = await collections()
  if ((await voices.countDocuments({ userId })) >= MAX_VOICES)
    throw new UserFacingError(`You can have up to ${MAX_VOICES} voices.`)
}

/** Keep a copy of a provider preview as the user's own upload, so it can be a reference. */
async function keepSample(userId: ObjectId, url: string, name: string) {
  const id = new ObjectId()
  const stored = await copyFromUrl(
    url,
    `u/${userId.toHexString()}/uploads/${id.toHexString()}`,
    { contentType: "audio/mpeg", maxBytes: 10 * 1024 * 1024 }
  )
  const { uploads } = await collections()
  await uploads.insertOne({
    _id: id,
    userId,
    kind: "audio",
    url: stored.url,
    platformUrl: stored.url,
    key: stored.key,
    contentType: stored.contentType,
    bytes: stored.bytes,
    name: `Voice sample · ${name}`,
    ...(stored.durationSec ? { durationSec: stored.durationSec } : {}),
    createdAt: new Date(),
  })
  return stored.url
}

const libraryInput = z.object({
  providerVoiceId: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(60).optional(),
})

export async function addLibraryVoice(
  userId: ObjectId,
  raw: unknown
): Promise<VoiceView> {
  const input = libraryInput.parse(raw)
  await roomFor(userId)
  const voice = (await libraryVoices()).find(
    (entry) => entry.voiceId === input.providerVoiceId
  )
  if (!voice) throw new NotFoundError("Voice not found.")
  const name = input.name ?? voice.name
  const doc: VoiceDoc = {
    _id: new ObjectId(),
    userId,
    name,
    source: "library",
    provider: "elevenlabs",
    providerVoiceId: voice.voiceId,
    ...(voice.previewUrl
      ? { sampleUrl: await keepSample(userId, voice.previewUrl, name) }
      : {}),
    createdAt: new Date(),
  }
  const { voices } = await collections()
  await voices.insertOne(doc)
  return toVoiceView(doc)
}

const cloneInput = z.object({
  name: z.string().trim().min(1, "Name the voice.").max(60),
  sampleUrls: z.array(z.url()).min(1, "Add at least one sample.").max(5),
  consent: z.object({
    statement: z.enum(["own_voice", "has_permission"]),
    subjectName: z.string().trim().min(1, "Whose voice is it?").max(120),
    accepted: z.literal(true, {
      message: "Confirm you may clone this voice.",
    }),
  }),
})

/**
 * Clone a voice from the user's own audio uploads. Refused without the
 * user's statement that the voice is theirs or that they have permission;
 * the statement is stored with the time and IP.
 */
export async function cloneVoice(
  userId: ObjectId,
  raw: unknown,
  ip?: string
): Promise<VoiceView> {
  const input = cloneInput.parse(raw)
  await roomFor(userId)
  const samples = await resolveOwnedMedia(
    userId,
    input.sampleUrls.map((url) => ({ role: "audio" as const, url }))
  )
  if (samples.some((item) => item.kind !== "audio"))
    throw new UserFacingError("Voice samples are audio files.", "WRONG_KIND")
  const { voices, voiceConsents } = await collections()
  const consentId = new ObjectId()
  await voiceConsents.insertOne({
    _id: consentId,
    userId,
    statement: input.consent.statement,
    subjectName: input.consent.subjectName,
    acceptedAt: new Date(),
    ...(ip ? { ip } : {}),
  })
  const blobs = await Promise.all(
    samples.map(async (item) => {
      const response = await fetch(item.url, {
        signal: AbortSignal.timeout(60_000),
      })
      if (!response.ok) throw new UserFacingError("Couldn't read a sample.")
      return response.blob()
    })
  )
  const cloned = await elevenlabs().cloneVoice({
    name: input.name,
    samples: blobs,
    description: `Cloned with consent (${input.consent.statement}) for ${input.consent.subjectName}`,
  })
  const doc: VoiceDoc = {
    _id: new ObjectId(),
    userId,
    name: input.name,
    source: "cloned",
    provider: "elevenlabs",
    providerVoiceId: cloned.voiceId,
    sampleUrl: samples[0]!.displayUrl,
    consentId,
    createdAt: new Date(),
  }
  await voices.insertOne(doc)
  return toVoiceView(doc)
}

/** Removes the voice; characters that used it stop having one. */
export async function deleteVoice(userId: ObjectId, id: string): Promise<void> {
  const voiceId = objectIdOrNotFound(id)
  const { voices, characters } = await collections()
  const result = await voices.deleteOne({ _id: voiceId, userId })
  if (!result.deletedCount) throw new NotFoundError("Voice not found.")
  await characters.updateMany(
    { userId, voiceId },
    { $unset: { voiceId: "" }, $set: { updatedAt: new Date() } }
  )
}

/** Give a character one of the user's voices, or none. */
export async function assignVoice(
  userId: ObjectId,
  characterId: string,
  voiceId: string | null
): Promise<void> {
  const { voices, characters } = await collections()
  let voice: ObjectId | undefined
  if (voiceId) {
    voice = objectIdOrNotFound(voiceId)
    if (!(await voices.findOne({ _id: voice, userId })))
      throw new NotFoundError("Voice not found.")
  }
  const now = new Date()
  const before = await characters.findOneAndUpdate(
    { _id: objectIdOrNotFound(characterId), userId },
    voice
      ? { $set: { voiceId: voice, updatedAt: now } }
      : { $unset: { voiceId: "" }, $set: { updatedAt: now } },
    { returnDocument: "before" }
  )
  if (!before) throw new NotFoundError("Character not found.")
  if (!before.voiceId || (voice && before.voiceId.equals(voice))) return
  // Spec 9.6: speech made in the old voice is out of date, and so are the
  // takes that used it.
  const { shots } = await collections()
  const spoke = {
    userId,
    lines: {
      $elemMatch: {
        characterId: before._id,
        "audio.convertedUrl": { $exists: true },
      },
    },
  }
  await shots.updateMany(
    {
      ...spoke,
      $or: [
        { draftGenerationId: { $exists: true } },
        { finalGenerationId: { $exists: true } },
      ],
    },
    { $set: { stale: true, updatedAt: now } }
  )
  await shots.updateMany(
    spoke,
    { $set: { "lines.$[line].audio.stale": true, updatedAt: now } },
    {
      arrayFilters: [
        {
          "line.characterId": before._id,
          "line.audio.convertedUrl": { $exists: true },
        },
      ],
    }
  )
}
