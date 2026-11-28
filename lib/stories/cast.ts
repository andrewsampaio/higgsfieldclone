import "server-only"

import { ObjectId } from "mongodb"
import { z } from "zod"

import { collections, type OwnedImage } from "@/lib/db/collections"
import { NotFoundError, UserFacingError } from "@/lib/errors"
import { resolveOwnedMedia } from "@/lib/generations/media"
import { objectIdOrNotFound } from "@/lib/ids"

import { toCharacterView, toSetView } from "./serialize"
import type { CharacterView, SetView } from "./view"

/**
 * Characters and sets: the recurring people and places a story is cast
 * from. Every query is scoped by userId; other users' ids are "not found".
 */

const MAX_PER_USER = 200
const MAX_IMAGES = 8

const name = z
  .string()
  .trim()
  .min(1, "Give it a name.")
  .max(60, "Names are up to 60 characters.")
const profile = z
  .string()
  .trim()
  .max(2000, "Descriptions are up to 2,000 characters.")
const imageUrl = z.url().max(2048)

const characterImages = z
  .array(z.object({ url: imageUrl, isSheet: z.boolean().default(false) }))
  .max(MAX_IMAGES, `Up to ${MAX_IMAGES} images.`)
const setImages = z
  .array(z.object({ url: imageUrl }))
  .max(MAX_IMAGES, `Up to ${MAX_IMAGES} images.`)

// Update schemas carry no defaults: Zod applies a default even inside
// .partial(), which would wipe fields an update didn't mention.
const characterCreate = z.object({
  name,
  profile: profile.default(""),
  images: characterImages.default([]),
})
const characterUpdate = z
  .object({ name, profile, images: characterImages })
  .partial()
const setCreate = z.object({
  name,
  profile: profile.default(""),
  images: setImages.default([]),
})
const setUpdate = z.object({ name, profile, images: setImages }).partial()

/** Keep only images this user owns (uploads or their outputs). */
async function ownedImages(
  userId: ObjectId,
  urls: string[]
): Promise<OwnedImage[]> {
  const media = await resolveOwnedMedia(
    userId,
    urls.map((url) => ({ role: "reference" as const, url }))
  )
  if (media.some((item) => item.kind !== "image"))
    throw new UserFacingError("Use images here, not video or audio.")
  return media.map((item) => ({ url: item.displayUrl }))
}

/* ── Characters ───────────────────────────────────────────────────────── */

export async function listCharacters(
  userId: ObjectId
): Promise<CharacterView[]> {
  const { characters } = await collections()
  const docs = await characters
    .find({ userId })
    .sort({ updatedAt: -1 })
    .limit(MAX_PER_USER)
    .toArray()
  return docs.map(toCharacterView)
}

export async function createCharacter(
  userId: ObjectId,
  raw: unknown
): Promise<CharacterView> {
  const input = characterCreate.parse(raw)
  const { characters } = await collections()
  if ((await characters.countDocuments({ userId })) >= MAX_PER_USER)
    throw new UserFacingError(`You can have up to ${MAX_PER_USER} characters.`)
  const owned = await ownedImages(
    userId,
    input.images.map((image) => image.url)
  )
  const now = new Date()
  const doc = {
    _id: new ObjectId(),
    userId,
    name: input.name,
    profile: input.profile,
    images: owned.map((image, index) => ({
      ...image,
      isSheet: input.images[index]!.isSheet,
    })),
    createdAt: now,
    updatedAt: now,
  }
  await characters.insertOne(doc)
  return toCharacterView(doc)
}

export async function updateCharacter(
  userId: ObjectId,
  id: string,
  raw: unknown
): Promise<CharacterView> {
  const input = characterUpdate.parse(raw)
  const { characters } = await collections()
  const images = input.images
    ? (
        await ownedImages(
          userId,
          input.images.map((image) => image.url)
        )
      ).map((image, index) => ({
        ...image,
        isSheet: input.images![index]!.isSheet,
      }))
    : undefined
  const updated = await characters.findOneAndUpdate(
    { _id: objectIdOrNotFound(id), userId },
    {
      $set: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.profile !== undefined ? { profile: input.profile } : {}),
        ...(images ? { images } : {}),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Character not found.")
  return toCharacterView(updated)
}

/** Refused while a shot still uses the character; otherwise also leaves every cast. */
export async function deleteCharacter(
  userId: ObjectId,
  id: string
): Promise<void> {
  const characterId = objectIdOrNotFound(id)
  const { characters, shots, stories } = await collections()
  const character = await characters.findOne({ _id: characterId, userId })
  if (!character) throw new NotFoundError("Character not found.")
  if (
    await shots.findOne({
      userId,
      $or: [
        { characterIds: characterId },
        { "lines.characterId": characterId },
      ],
    })
  )
    throw new UserFacingError(
      `${character.name} is still in a shot. Remove them from those shots first.`,
      "IN_USE"
    )
  await characters.deleteOne({ _id: characterId, userId })
  await stories.updateMany(
    { userId, characterIds: characterId },
    { $pull: { characterIds: characterId }, $set: { updatedAt: new Date() } }
  )
}

/* ── Sets ─────────────────────────────────────────────────────────────── */

export async function listSets(userId: ObjectId): Promise<SetView[]> {
  const { sets } = await collections()
  const docs = await sets
    .find({ userId })
    .sort({ updatedAt: -1 })
    .limit(MAX_PER_USER)
    .toArray()
  return docs.map(toSetView)
}

export async function createSet(
  userId: ObjectId,
  raw: unknown
): Promise<SetView> {
  const input = setCreate.parse(raw)
  const { sets } = await collections()
  if ((await sets.countDocuments({ userId })) >= MAX_PER_USER)
    throw new UserFacingError(`You can have up to ${MAX_PER_USER} sets.`)
  const now = new Date()
  const doc = {
    _id: new ObjectId(),
    userId,
    name: input.name,
    profile: input.profile,
    images: await ownedImages(
      userId,
      input.images.map((image) => image.url)
    ),
    createdAt: now,
    updatedAt: now,
  }
  await sets.insertOne(doc)
  return toSetView(doc)
}

export async function updateSet(
  userId: ObjectId,
  id: string,
  raw: unknown
): Promise<SetView> {
  const input = setUpdate.parse(raw)
  const { sets } = await collections()
  const images = input.images
    ? await ownedImages(
        userId,
        input.images.map((image) => image.url)
      )
    : undefined
  const updated = await sets.findOneAndUpdate(
    { _id: objectIdOrNotFound(id), userId },
    {
      $set: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.profile !== undefined ? { profile: input.profile } : {}),
        ...(images ? { images } : {}),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Set not found.")
  return toSetView(updated)
}

/** Refused while a shot still takes place there; otherwise also leaves every story. */
export async function deleteSet(userId: ObjectId, id: string): Promise<void> {
  const setId = objectIdOrNotFound(id)
  const { sets, shots, stories } = await collections()
  const set = await sets.findOne({ _id: setId, userId })
  if (!set) throw new NotFoundError("Set not found.")
  if (await shots.findOne({ userId, setId }))
    throw new UserFacingError(
      `A shot still takes place in ${set.name}. Change those shots first.`,
      "IN_USE"
    )
  await sets.deleteOne({ _id: setId, userId })
  await stories.updateMany(
    { userId, setIds: setId },
    { $pull: { setIds: setId }, $set: { updatedAt: new Date() } }
  )
}
