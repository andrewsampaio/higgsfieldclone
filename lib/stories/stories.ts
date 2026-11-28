import "server-only"

import { ObjectId, type ClientSession } from "mongodb"
import { z } from "zod"

import { findModel } from "@/generation/catalog"
import { withTransaction } from "@/lib/billing/ledger"
import {
  collections,
  STORY_ASPECTS,
  type ShotDoc,
  type StoryDoc,
} from "@/lib/db/collections"
import { NotFoundError, UserFacingError } from "@/lib/errors"
import { resolveOwnedMedia } from "@/lib/generations/media"
import { provider } from "@/lib/providers"
import { objectIdOrNotFound } from "@/lib/ids"

import {
  toCharacterView,
  toSetView,
  toShotView,
  toStoryView,
} from "./serialize"
import { matchScore } from "./captions"
import type { ShotView, StoryDetailView, StoryView } from "./view"

/**
 * Stories and their shots. Shot `order` is 0-based and contiguous; every
 * change to it runs in a transaction that also writes the story document,
 * so concurrent edits to one story serialize instead of colliding.
 */

const MAX_STORIES = 200
const MAX_SHOTS = 60
const MAX_CAST = 20
/** Story shots need frames, references and voices in one request. */
const DEFAULT_MODEL = "seedance-2.5-runware"

const idList = z.array(z.string()).max(MAX_CAST)

const storyFields = {
  title: z
    .string()
    .trim()
    .min(1, "Give the story a title.")
    .max(120, "Titles are up to 120 characters."),
  script: z.string().max(20_000, "Scripts are up to 20,000 characters."),
  aspectRatio: z.enum(STORY_ASPECTS),
  modelId: z.string().max(80),
  characterIds: idList,
  setIds: idList,
}

const shotFields = {
  action: z
    .string()
    .trim()
    .max(2500, "Describe the shot in up to 2,500 characters."),
  /** Empty clears it. */
  camera: z.string().trim().max(300),
  lines: z
    .array(
      z.object({
        characterId: z.string(),
        text: z
          .string()
          .trim()
          .min(1, "A line needs words.")
          .max(600, "Lines are up to 600 characters."),
      })
    )
    .max(10, "Up to 10 lines per shot."),
  characterIds: idList,
  /** Null clears it. */
  setId: z.string().nullable(),
  durationSec: z
    .number()
    .int("Shots last a whole number of seconds.")
    .min(4, "Shots last 4 to 30 seconds.")
    .max(30, "Shots last 4 to 30 seconds."),
  transition: z.enum(["continuous", "cut"]),
}

// Update schemas carry no defaults: Zod applies a default even inside
// .partial(), which would wipe fields an update didn't mention.
const storyCreate = z.object({
  ...storyFields,
  script: storyFields.script.default(""),
  aspectRatio: storyFields.aspectRatio.default("9:16"),
  modelId: storyFields.modelId.default(DEFAULT_MODEL),
  characterIds: idList.default([]),
  setIds: idList.default([]),
})
const storyUpdate = z.object(storyFields).partial()
const shotCreate = z.object({
  ...shotFields,
  action: shotFields.action.default(""),
  camera: shotFields.camera.optional(),
  lines: shotFields.lines.default([]),
  characterIds: idList.default([]),
  setId: shotFields.setId.optional(),
  durationSec: shotFields.durationSec.default(5),
  transition: shotFields.transition.optional(),
})
const shotUpdate = z.object(shotFields).partial()

/* ── Helpers ──────────────────────────────────────────────────────────── */

async function ownStory(
  userId: ObjectId,
  id: string,
  session?: ClientSession
): Promise<StoryDoc> {
  const { stories } = await collections()
  const story = await stories.findOne(
    { _id: objectIdOrNotFound(id), userId },
    { session }
  )
  if (!story) throw new NotFoundError("Story not found.")
  return story
}

/** Parse ids and require every one to be this user's character (or set). */
async function ownIds(
  userId: ObjectId,
  ids: string[],
  kind: "characters" | "sets"
): Promise<ObjectId[]> {
  const parsed = [...new Set(ids)].map(objectIdOrNotFound)
  if (!parsed.length) return []
  const found = await (
    await collections()
  )[kind].countDocuments({
    _id: { $in: parsed },
    userId,
  })
  if (found !== parsed.length)
    throw new NotFoundError(
      kind === "characters" ? "Character not found." : "Set not found."
    )
  return parsed
}

function requireModel(modelId: string): string {
  const model = findModel(modelId)
  if (!model || model.surface !== "video" || !model.unifiedTray)
    throw new UserFacingError(
      "Pick a video model that takes frames, references and voices together."
    )
  return model.id
}

/** Touch the story inside a transaction so concurrent shot edits conflict and retry. */
async function lockStory(story: StoryDoc, session: ClientSession) {
  const { stories } = await collections()
  await stories.updateOne(
    { _id: story._id },
    { $set: { updatedAt: new Date() } },
    { session }
  )
}

/**
 * A continuous shot starts from its predecessor's last frame, so when the
 * shot before it changes (including to none), what it was made from no
 * longer matches. Returns the ids of shots that became stale going from
 * `before` to `after` order.
 */
export function staleAfterReorder(
  before: { id: string; transition: ShotDoc["transition"] }[],
  after: string[]
): string[] {
  const previousBefore = new Map(
    before.map((shot, index) => [shot.id, before[index - 1]?.id])
  )
  const transition = new Map(before.map((shot) => [shot.id, shot.transition]))
  return after.filter(
    (id, index) =>
      transition.get(id) === "continuous" &&
      previousBefore.get(id) !== after[index - 1]
  )
}

/* ── Stories ──────────────────────────────────────────────────────────── */

export async function listStories(userId: ObjectId): Promise<StoryView[]> {
  const { stories, shots } = await collections()
  const docs = await stories
    .find({ userId })
    .sort({ updatedAt: -1 })
    .limit(MAX_STORIES)
    .toArray()
  if (!docs.length) return []
  const counts = await shots
    .aggregate<{ _id: ObjectId; count: number }>([
      { $match: { userId, storyId: { $in: docs.map((doc) => doc._id) } } },
      { $group: { _id: "$storyId", count: { $sum: 1 } } },
    ])
    .toArray()
  const byStory = new Map(
    counts.map((row) => [row._id.toHexString(), row.count])
  )
  return docs.map((doc) =>
    toStoryView(doc, byStory.get(doc._id.toHexString()) ?? 0)
  )
}

export async function getStory(
  userId: ObjectId,
  id: string
): Promise<StoryDetailView> {
  const story = await ownStory(userId, id)
  const { shots, characters, sets } = await collections()
  const [shotDocs, characterDocs, setDocs] = await Promise.all([
    shots.find({ userId, storyId: story._id }).sort({ order: 1 }).toArray(),
    characters.find({ userId, _id: { $in: story.characterIds } }).toArray(),
    sets.find({ userId, _id: { $in: story.setIds } }).toArray(),
  ])
  // Keep the story's cast order, not the database's.
  const rank = (ids: ObjectId[], id: ObjectId) =>
    ids.findIndex((candidate) => candidate.equals(id))
  return {
    story: toStoryView(story, shotDocs.length),
    shots: shotDocs.map(toShotView),
    characters: characterDocs
      .sort(
        (a, b) =>
          rank(story.characterIds, a._id) - rank(story.characterIds, b._id)
      )
      .map(toCharacterView),
    sets: setDocs
      .sort((a, b) => rank(story.setIds, a._id) - rank(story.setIds, b._id))
      .map(toSetView),
  }
}

export async function createStory(
  userId: ObjectId,
  raw: unknown
): Promise<StoryView> {
  const input = storyCreate.parse(raw)
  const { stories } = await collections()
  if ((await stories.countDocuments({ userId })) >= MAX_STORIES)
    throw new UserFacingError(`You can have up to ${MAX_STORIES} stories.`)
  const now = new Date()
  const doc: StoryDoc = {
    _id: new ObjectId(),
    userId,
    title: input.title,
    script: input.script,
    aspectRatio: input.aspectRatio,
    modelId: requireModel(input.modelId),
    characterIds: await ownIds(userId, input.characterIds, "characters"),
    setIds: await ownIds(userId, input.setIds, "sets"),
    createdAt: now,
    updatedAt: now,
  }
  await stories.insertOne(doc)
  return toStoryView(doc, 0)
}

export async function updateStory(
  userId: ObjectId,
  id: string,
  raw: unknown
): Promise<StoryView> {
  const input = storyUpdate.parse(raw)
  const story = await ownStory(userId, id)
  const { stories, shots } = await collections()
  const characterIds = input.characterIds
    ? await ownIds(userId, input.characterIds, "characters")
    : undefined
  const setIds = input.setIds
    ? await ownIds(userId, input.setIds, "sets")
    : undefined
  if (characterIds) {
    const leaving = story.characterIds.filter(
      (old) => !characterIds.some((kept) => kept.equals(old))
    )
    if (
      leaving.length &&
      (await shots.findOne({
        userId,
        storyId: story._id,
        $or: [
          { characterIds: { $in: leaving } },
          { "lines.characterId": { $in: leaving } },
        ],
      }))
    )
      throw new UserFacingError(
        "A character you removed is still in a shot. Take them out of the shot first.",
        "IN_USE"
      )
  }
  if (setIds) {
    const leaving = story.setIds.filter(
      (old) => !setIds.some((kept) => kept.equals(old))
    )
    if (
      leaving.length &&
      (await shots.findOne({
        userId,
        storyId: story._id,
        setId: { $in: leaving },
      }))
    )
      throw new UserFacingError(
        "A set you removed is still used by a shot. Change the shot first.",
        "IN_USE"
      )
  }
  const updated = await stories.findOneAndUpdate(
    { _id: story._id, userId },
    {
      $set: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.script !== undefined ? { script: input.script } : {}),
        ...(input.aspectRatio ? { aspectRatio: input.aspectRatio } : {}),
        ...(input.modelId ? { modelId: requireModel(input.modelId) } : {}),
        ...(characterIds ? { characterIds } : {}),
        ...(setIds ? { setIds } : {}),
        updatedAt: new Date(),
      },
    },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Story not found.")
  return toStoryView(
    updated,
    await shots.countDocuments({ userId, storyId: story._id })
  )
}

/** Deletes the story and its shots; generations stay in the library. */
export async function deleteStory(userId: ObjectId, id: string): Promise<void> {
  const story = await ownStory(userId, id)
  const { stories, shots, generations } = await collections()
  const shotIds = (
    await shots
      .find({ userId, storyId: story._id }, { projection: { _id: 1 } })
      .toArray()
  ).map((shot) => shot._id)
  await withTransaction(async (session) => {
    await shots.deleteMany({ userId, storyId: story._id }, { session })
    await stories.deleteOne({ _id: story._id, userId }, { session })
  })
  await generations.updateMany(
    { userId, shotId: { $in: shotIds } },
    { $unset: { shotId: "" } }
  )
}

/* ── Shots ────────────────────────────────────────────────────────────── */

/** Check a shot's references against the story's cast and sets. */
function castFor(
  story: StoryDoc,
  characterIds: string[],
  lines: { characterId: string; text: string }[],
  setId: string | null | undefined
) {
  const inCast = (raw: string) => {
    const id = objectIdOrNotFound(raw)
    const member = story.characterIds.find((candidate) => candidate.equals(id))
    if (!member)
      throw new UserFacingError(
        "Add the character to the story's cast first.",
        "NOT_IN_CAST"
      )
    return member
  }
  const onScreen = [...new Set(characterIds)].map(inCast)
  const spoken = lines.map((line) => ({
    characterId: inCast(line.characterId),
    text: line.text,
  }))
  for (const line of spoken)
    if (!onScreen.some((id) => id.equals(line.characterId)))
      throw new UserFacingError(
        "Only characters in the shot can have lines in it.",
        "NOT_IN_SHOT"
      )
  let set: ObjectId | undefined
  if (setId) {
    const id = objectIdOrNotFound(setId)
    set = story.setIds.find((candidate) => candidate.equals(id))
    if (!set)
      throw new UserFacingError(
        "Add the set to the story first.",
        "NOT_IN_STORY"
      )
  }
  return { characterIds: onScreen, lines: spoken, setId: set }
}

export async function addShot(
  userId: ObjectId,
  storyId: string,
  raw: unknown
): Promise<ShotView> {
  const input = shotCreate.parse(raw)
  const { shots } = await collections()
  return withTransaction(async (session) => {
    const story = await ownStory(userId, storyId, session)
    await lockStory(story, session)
    const order = await shots.countDocuments(
      { userId, storyId: story._id },
      { session }
    )
    if (order >= MAX_SHOTS)
      throw new UserFacingError(`A story can have up to ${MAX_SHOTS} shots.`)
    const cast = castFor(story, input.characterIds, input.lines, input.setId)
    const now = new Date()
    const doc: ShotDoc = {
      _id: new ObjectId(),
      userId,
      storyId: story._id,
      order,
      action: input.action,
      ...(input.camera ? { camera: input.camera } : {}),
      lines: cast.lines,
      characterIds: cast.characterIds,
      ...(cast.setId ? { setId: cast.setId } : {}),
      durationSec: input.durationSec,
      // The first shot has nothing to continue from.
      transition: input.transition ?? (order === 0 ? "cut" : "continuous"),
      extraMedia: [],
      stale: false,
      createdAt: now,
      updatedAt: now,
    }
    await shots.insertOne(doc, { session })
    return toShotView(doc)
  })
}

export async function updateShot(
  userId: ObjectId,
  shotId: string,
  raw: unknown
): Promise<ShotView> {
  const input = shotUpdate.parse(raw)
  const { shots } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const story = await ownStory(userId, shot.storyId.toHexString())
  const cast = castFor(
    story,
    input.characterIds ?? shot.characterIds.map((id) => id.toHexString()),
    input.lines ??
      shot.lines.map((line) => ({
        characterId: line.characterId.toHexString(),
        text: line.text,
      })),
    input.setId === undefined ? shot.setId?.toHexString() : input.setId
  )
  // A line keeps its audio while its speaker and words stay the same.
  const lines = cast.lines.map((line, index) => {
    const before = shot.lines[index]
    return before?.audio &&
      before.characterId.equals(line.characterId) &&
      before.text === line.text
      ? { ...line, audio: before.audio }
      : line
  })
  const unset = {
    ...(input.camera === "" ? { camera: "" as const } : {}),
    ...(cast.setId ? {} : { setId: "" as const }),
  }
  const updated = await shots.findOneAndUpdate(
    { _id: shot._id, userId },
    {
      $set: {
        ...(input.action !== undefined ? { action: input.action } : {}),
        ...(input.durationSec ? { durationSec: input.durationSec } : {}),
        ...(input.transition ? { transition: input.transition } : {}),
        ...(input.camera ? { camera: input.camera } : {}),
        characterIds: cast.characterIds,
        lines,
        ...(cast.setId ? { setId: cast.setId } : {}),
        updatedAt: new Date(),
      },
      // MongoDB rejects an empty $unset.
      ...(Object.keys(unset).length ? { $unset: unset } : {}),
    },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Shot not found.")
  return toShotView(updated)
}

/** `shotIds` is the story's whole shot list in its new order. */
export async function reorderShots(
  userId: ObjectId,
  storyId: string,
  shotIds: unknown
): Promise<ShotView[]> {
  const ids = z.array(z.string()).max(MAX_SHOTS).parse(shotIds)
  const { shots } = await collections()
  return withTransaction(async (session) => {
    const story = await ownStory(userId, storyId, session)
    await lockStory(story, session)
    const current = await shots
      .find({ userId, storyId: story._id }, { session })
      .sort({ order: 1 })
      .toArray()
    const currentIds = current.map((shot) => shot._id.toHexString())
    if (
      ids.length !== currentIds.length ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => currentIds.includes(id))
    )
      throw new UserFacingError(
        "The shot list changed. Reload the story and try again.",
        "STALE_ORDER"
      )
    const stale = new Set(
      staleAfterReorder(
        current.map((shot) => ({
          id: shot._id.toHexString(),
          transition: shot.transition,
        })),
        ids
      )
    )
    const now = new Date()
    await shots.bulkWrite(
      ids.map((id, order) => ({
        updateOne: {
          filter: { _id: new ObjectId(id), userId },
          update: {
            $set: {
              order,
              updatedAt: now,
              ...(stale.has(id) ? { stale: true } : {}),
            },
          },
        },
      })),
      { session }
    )
    const after = await shots
      .find({ userId, storyId: story._id }, { session })
      .sort({ order: 1 })
      .toArray()
    return after.map(toShotView)
  })
}

/* ── A line's audio ───────────────────────────────────────────────────── */

async function ownShotLine(userId: ObjectId, shotId: string, index: number) {
  const { shots } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const line = Number.isInteger(index) ? shot.lines[index] : undefined
  if (!line) throw new NotFoundError("Line not found.")
  return { shot, line }
}

async function saveLineAudio(
  userId: ObjectId,
  shot: ShotDoc,
  index: number,
  audio: ShotDoc["lines"][number]["audio"]
): Promise<ShotView> {
  const { shots } = await collections()
  const updated = await shots.findOneAndUpdate(
    { _id: shot._id, userId },
    audio
      ? { $set: { [`lines.${index}.audio`]: audio, updatedAt: new Date() } }
      : {
          $unset: { [`lines.${index}.audio`]: "" },
          $set: { updatedAt: new Date() },
        },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Shot not found.")
  return toShotView(updated)
}

/** The human recording of a line (an audio file the user owns), or none. */
export async function setLineRecording(
  userId: ObjectId,
  shotId: string,
  index: number,
  recordingUrl: string | null
): Promise<ShotView> {
  const { shot } = await ownShotLine(userId, shotId, index)
  if (!recordingUrl) return saveLineAudio(userId, shot, index, undefined)
  const [item] = await resolveOwnedMedia(userId, [
    { role: "audio", url: recordingUrl },
  ])
  if (item!.kind !== "audio")
    throw new UserFacingError("A recording is an audio file.", "WRONG_KIND")
  // A new recording replaces any earlier conversion.
  return saveLineAudio(userId, shot, index, {
    recordingUrl: item!.displayUrl,
    ...(item!.durationSec ? { recordingSec: item!.durationSec } : {}),
  })
}

/** Use a finished voice generation (voice changer or text to speech) as the line's audio. */
export async function attachLineConversion(
  userId: ObjectId,
  shotId: string,
  index: number,
  generationId: string
): Promise<ShotView> {
  const { shot, line } = await ownShotLine(userId, shotId, index)
  const { generations } = await collections()
  const generation = await generations.findOne({
    _id: objectIdOrNotFound(generationId),
    userId,
  })
  if (
    !generation ||
    (generation.modelId !== "voice-changer" &&
      generation.modelId !== "text-to-speech")
  )
    throw new NotFoundError("Voice take not found.")
  const output = generation.outputs.find((item) => item.kind === "audio")
  if (generation.status !== "completed" || !output)
    throw new UserFacingError("That voice take isn't finished yet.", "NOT_DONE")
  const { characters } = await collections()
  const [speaker, transcript] = await Promise.all([
    characters.findOne({ _id: line.characterId, userId }),
    generation.providerRequestId
      ? (provider(generation.provider).transcript?.(
          generation.providerRequestId
        ) ?? null)
      : null,
  ])
  return saveLineAudio(userId, shot, index, {
    ...(line.audio?.recordingUrl
      ? {
          recordingUrl: line.audio.recordingUrl,
          ...(line.audio.recordingSec
            ? { recordingSec: line.audio.recordingSec }
            : {}),
        }
      : {}),
    convertedUrl: output.url,
    ...(output.durationSec ? { convertedSec: output.durationSec } : {}),
    conversionId: generation._id,
    ...(speaker?.voiceId ? { voiceId: speaker.voiceId } : {}),
    ...(transcript?.words.length
      ? {
          words: transcript.words,
          transcriptMatch: matchScore(line.text, transcript.text),
        }
      : {}),
  })
}

/* ── A shot's media tray and takes ────────────────────────────────────── */

const trayInput = z.object({
  /** Image for the first frame; null clears it. */
  startFrame: z.url().max(2048).nullable().optional(),
  endFrame: z.url().max(2048).nullable().optional(),
  /** Extra references (images, videos, voices) with what they show. */
  extraMedia: z
    .array(
      z.object({
        role: z.enum(["reference", "video", "audio"]),
        url: z.url().max(2048),
        name: z.string().trim().max(120).optional(),
      })
    )
    .max(20)
    .optional(),
})

/** Set a shot's own frames and extra media; every URL must be the user's. */
export async function setShotMedia(
  userId: ObjectId,
  shotId: string,
  raw: unknown
): Promise<ShotView> {
  const input = trayInput.parse(raw)
  const { shots } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const frame = async (url: string) => {
    const [item] = await resolveOwnedMedia(userId, [{ role: "start", url }])
    if (item!.kind !== "image")
      throw new UserFacingError("Frames are images.", "NOT_AN_IMAGE")
    return { url: item!.displayUrl }
  }
  const set: Record<string, unknown> = { updatedAt: new Date() }
  const unset: Record<string, ""> = {}
  if (input.startFrame === null) unset.startFrame = ""
  else if (input.startFrame)
    set.startFrame = { ...(await frame(input.startFrame)), source: "upload" }
  if (input.endFrame === null) unset.endFrame = ""
  else if (input.endFrame) set.endFrame = await frame(input.endFrame)
  if (input.extraMedia) {
    const owned = await resolveOwnedMedia(
      userId,
      input.extraMedia.map(({ role, url }) => ({ role, url }))
    )
    set.extraMedia = owned.map((item, index) => {
      const expected = input.extraMedia![index]!.role
      const kind = expected === "reference" ? "image" : expected
      if (item.kind !== kind)
        throw new UserFacingError(
          `That file isn't ${kind === "image" ? "an image" : `a ${kind}`}.`,
          "WRONG_KIND"
        )
      const name = input.extraMedia![index]!.name
      return {
        role: expected,
        kind: item.kind,
        url: item.displayUrl,
        ...(name ? { name } : {}),
      }
    })
  }
  const updated = await shots.findOneAndUpdate(
    { _id: shot._id, userId },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
    { returnDocument: "after" }
  )
  if (!updated) throw new NotFoundError("Shot not found.")
  return toShotView(updated)
}

/**
 * Choose a finished take for its shot: a final when it finalized a draft,
 * otherwise the draft. `lastFrameUrl` is the take's last frame, extracted in
 * the browser and uploaded; when it changes, every continuous shot after this
 * one, up to the next cut, is marked stale.
 */
export async function approveTake(
  userId: ObjectId,
  shotId: string,
  generationId: string,
  lastFrameUrl?: string
): Promise<ShotView[]> {
  const { shots, generations } = await collections()
  const shot = await shots.findOne({ _id: objectIdOrNotFound(shotId), userId })
  if (!shot) throw new NotFoundError("Shot not found.")
  const take = await generations.findOne({
    _id: objectIdOrNotFound(generationId),
    userId,
    shotId: shot._id,
  })
  if (!take) throw new NotFoundError("Take not found.")
  if (take.status !== "completed")
    throw new UserFacingError(
      "Only a finished take can be approved.",
      "NOT_DONE"
    )
  let lastFrame: { url: string } | undefined
  if (lastFrameUrl) {
    const [item] = await resolveOwnedMedia(userId, [
      { role: "start", url: lastFrameUrl },
    ])
    if (item!.kind !== "image")
      throw new UserFacingError(
        "The last frame must be an image.",
        "NOT_AN_IMAGE"
      )
    lastFrame = { url: item!.displayUrl }
  }
  const changed = Boolean(lastFrame && lastFrame.url !== shot.lastFrame?.url)
  const now = new Date()
  await withTransaction(async (session) => {
    const story = await ownStory(userId, shot.storyId.toHexString(), session)
    await lockStory(story, session)
    await shots.updateOne(
      { _id: shot._id, userId },
      {
        $set: {
          ...(take.parentGenerationId
            ? { finalGenerationId: take._id }
            : { draftGenerationId: take._id }),
          ...(lastFrame ? { lastFrame } : {}),
          stale: false,
          updatedAt: now,
        },
      },
      { session }
    )
    if (!changed) return
    const after = await shots
      .find(
        { userId, storyId: story._id, order: { $gt: shot.order } },
        { session }
      )
      .sort({ order: 1 })
      .toArray()
    const dependent = []
    for (const next of after) {
      if (next.transition !== "continuous") break
      dependent.push(next._id)
    }
    if (dependent.length)
      await shots.updateMany(
        { _id: { $in: dependent }, userId },
        { $set: { stale: true, updatedAt: now } },
        { session }
      )
  })
  const all = await shots
    .find({ userId, storyId: shot.storyId })
    .sort({ order: 1 })
    .toArray()
  return all.map(toShotView)
}

/** Removes a shot and closes the gap; a continuous shot that followed it goes stale. */
export async function deleteShot(
  userId: ObjectId,
  shotId: string
): Promise<void> {
  const { shots } = await collections()
  await withTransaction(async (session) => {
    const shot = await shots.findOne(
      { _id: objectIdOrNotFound(shotId), userId },
      { session }
    )
    if (!shot) throw new NotFoundError("Shot not found.")
    const story = await ownStory(userId, shot.storyId.toHexString(), session)
    await lockStory(story, session)
    await shots.deleteOne({ _id: shot._id, userId }, { session })
    const now = new Date()
    await shots.updateOne(
      {
        userId,
        storyId: story._id,
        order: shot.order + 1,
        transition: "continuous",
      },
      { $set: { stale: true, updatedAt: now } },
      { session }
    )
    await shots.updateMany(
      { userId, storyId: story._id, order: { $gt: shot.order } },
      { $inc: { order: -1 }, $set: { updatedAt: now } },
      { session }
    )
  })
}
