"use server"

import { runAction } from "@/lib/action-result"
import type { ActionResult } from "@/lib/action-types"
import { requireUser } from "@/lib/auth/session"
import {
  createCharacter,
  createSet,
  deleteCharacter,
  deleteSet,
  listCharacters,
  listSets,
  updateCharacter,
  updateSet,
} from "@/lib/stories/cast"
import { storySequence, type SequenceView } from "@/lib/stories/sequence"
import { quoteShot, shotTakes } from "@/lib/stories/shot-submit"
import {
  addShot,
  approveTake,
  createStory,
  deleteShot,
  deleteStory,
  getStory,
  listStories,
  reorderShots,
  setShotMedia,
  updateShot,
  updateStory,
} from "@/lib/stories/stories"
import type { GenerationView } from "@/lib/generations/view"
import type {
  CharacterView,
  SetView,
  ShotView,
  StoryDetailView,
  StoryView,
} from "@/lib/stories/view"

const userId = async () => (await requireUser()).objectId

/* ── Stories ──────────────────────────────────────────────────────────── */

export async function listStoriesAction(): Promise<ActionResult<StoryView[]>> {
  return runAction(async () => listStories(await userId()))
}

export async function getStoryAction(
  id: string
): Promise<ActionResult<StoryDetailView>> {
  return runAction(async () => getStory(await userId(), id))
}

/** The story as it plays: approved takes in order, for the preview. */
export async function storySequenceAction(
  id: string
): Promise<ActionResult<SequenceView>> {
  return runAction(async () => storySequence(await userId(), id))
}

export async function createStoryAction(
  input: unknown
): Promise<ActionResult<StoryView>> {
  return runAction(async () => createStory(await userId(), input))
}

export async function updateStoryAction(
  id: string,
  input: unknown
): Promise<ActionResult<StoryView>> {
  return runAction(async () => updateStory(await userId(), id, input))
}

export async function deleteStoryAction(
  id: string
): Promise<ActionResult<null>> {
  return runAction(async () => {
    await deleteStory(await userId(), id)
    return null
  })
}

/* ── Shots ────────────────────────────────────────────────────────────── */

export async function addShotAction(
  storyId: string,
  input: unknown
): Promise<ActionResult<ShotView>> {
  return runAction(async () => addShot(await userId(), storyId, input))
}

export async function updateShotAction(
  id: string,
  input: unknown
): Promise<ActionResult<ShotView>> {
  return runAction(async () => updateShot(await userId(), id, input))
}

export async function reorderShotsAction(
  storyId: string,
  shotIds: string[]
): Promise<ActionResult<ShotView[]>> {
  return runAction(async () => reorderShots(await userId(), storyId, shotIds))
}

export async function deleteShotAction(
  id: string
): Promise<ActionResult<null>> {
  return runAction(async () => {
    await deleteShot(await userId(), id)
    return null
  })
}

export async function setShotMediaAction(
  id: string,
  input: unknown
): Promise<ActionResult<ShotView>> {
  return runAction(async () => setShotMedia(await userId(), id, input))
}

export async function shotTakesAction(
  id: string
): Promise<ActionResult<GenerationView[]>> {
  return runAction(async () => shotTakes(await userId(), id))
}

export async function quoteShotAction(
  id: string,
  input: unknown
): Promise<ActionResult<{ credits: number; prompt: string }>> {
  return runAction(async () => quoteShot(await userId(), id, input))
}

export async function approveTakeAction(
  shotId: string,
  generationId: string,
  lastFrameUrl?: string
): Promise<ActionResult<ShotView[]>> {
  return runAction(async () =>
    approveTake(await userId(), shotId, generationId, lastFrameUrl)
  )
}

/* ── Characters ───────────────────────────────────────────────────────── */

export async function listCharactersAction(): Promise<
  ActionResult<CharacterView[]>
> {
  return runAction(async () => listCharacters(await userId()))
}

export async function createCharacterAction(
  input: unknown
): Promise<ActionResult<CharacterView>> {
  return runAction(async () => createCharacter(await userId(), input))
}

export async function updateCharacterAction(
  id: string,
  input: unknown
): Promise<ActionResult<CharacterView>> {
  return runAction(async () => updateCharacter(await userId(), id, input))
}

export async function deleteCharacterAction(
  id: string
): Promise<ActionResult<null>> {
  return runAction(async () => {
    await deleteCharacter(await userId(), id)
    return null
  })
}

/* ── Sets ─────────────────────────────────────────────────────────────── */

export async function listSetsAction(): Promise<ActionResult<SetView[]>> {
  return runAction(async () => listSets(await userId()))
}

export async function createSetAction(
  input: unknown
): Promise<ActionResult<SetView>> {
  return runAction(async () => createSet(await userId(), input))
}

export async function updateSetAction(
  id: string,
  input: unknown
): Promise<ActionResult<SetView>> {
  return runAction(async () => updateSet(await userId(), id, input))
}

export async function deleteSetAction(id: string): Promise<ActionResult<null>> {
  return runAction(async () => {
    await deleteSet(await userId(), id)
    return null
  })
}
