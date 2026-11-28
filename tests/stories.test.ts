import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  clearDatabase,
  createUser,
  setupEnv,
  startDatabase,
  stopDatabase,
} from "./support/harness"

setupEnv()

const cast = await import("@/lib/stories/cast")
const stories = await import("@/lib/stories/stories")
const { collections } = await import("@/lib/db/collections")
const { NotFoundError } = await import("@/lib/errors")
const { ObjectId } = await import("mongodb")

beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)
beforeEach(clearDatabase)

type User = Awaited<ReturnType<typeof createUser>>

async function upload(user: User, url: string) {
  const { uploads } = await collections()
  await uploads.insertOne({
    _id: new ObjectId(),
    userId: user.objectId,
    kind: "image",
    url,
    platformUrl: url,
    contentType: "image/png",
    bytes: 10,
    name: "reference",
    createdAt: new Date(),
  })
  return url
}

/** A story with Ana and Lia cast, the office as its set, and `shots` empty shots. */
async function scene(user: User, shots = 0) {
  const ana = await cast.createCharacter(user.objectId, {
    name: "Ana",
    profile: "Psychologist, curly hair, terracotta cardigan.",
    images: [
      {
        url: await upload(user, "https://media.example.com/ana.png"),
        isSheet: true,
      },
    ],
  })
  const lia = await cast.createCharacter(user.objectId, { name: "Lia" })
  const office = await cast.createSet(user.objectId, { name: "Office" })
  const story = await stories.createStory(user.objectId, {
    title: "Agenda cheia",
    characterIds: [ana.id, lia.id],
    setIds: [office.id],
  })
  const ids: string[] = []
  for (let index = 0; index < shots; index++)
    ids.push(
      (
        await stories.addShot(user.objectId, story.id, {
          action: `Shot ${index + 1}`,
        })
      ).id
    )
  return { ana, lia, office, story, shotIds: ids }
}

const order = async (user: User, storyId: string) =>
  (await stories.getStory(user.objectId, storyId)).shots.map((shot) => [
    shot.action,
    shot.order,
    shot.stale,
  ])

describe("cast", () => {
  it("creates characters with owned images and keeps the story's cast order", async () => {
    const user = await createUser()
    const { story, ana, lia, office } = await scene(user)
    expect(ana.images).toEqual([
      { url: "https://media.example.com/ana.png", isSheet: true },
    ])
    const detail = await stories.getStory(user.objectId, story.id)
    expect(detail.characters.map((c) => c.id)).toEqual([ana.id, lia.id])
    expect(detail.sets.map((s) => s.id)).toEqual([office.id])
    expect(detail.story).toMatchObject({
      aspectRatio: "9:16",
      modelId: "seedance-2.5-runware",
      shotCount: 0,
    })
  })

  it("refuses images the user doesn't own", async () => {
    const user = await createUser()
    await expect(
      cast.createCharacter(user.objectId, {
        name: "Ana",
        images: [{ url: "https://elsewhere.example.com/x.png" }],
      })
    ).rejects.toMatchObject({ code: "MEDIA_NOT_FOUND" })
  })

  it("keeps fields a partial update doesn't mention", async () => {
    const user = await createUser()
    const { ana } = await scene(user)
    const renamed = await cast.updateCharacter(user.objectId, ana.id, {
      name: "Ana Lúcia",
    })
    expect(renamed.profile).toBe(ana.profile)
    expect(renamed.images).toEqual(ana.images)
  })

  it("won't delete a character a shot still uses, then removes them from the cast", async () => {
    const user = await createUser()
    const { story, ana, lia } = await scene(user, 1)
    const [shotId] = (
      await stories.getStory(user.objectId, story.id)
    ).shots.map((shot) => shot.id)
    await stories.updateShot(user.objectId, shotId!, {
      characterIds: [ana.id],
      lines: [{ characterId: ana.id, text: "Nossa!" }],
    })
    await expect(
      cast.deleteCharacter(user.objectId, ana.id)
    ).rejects.toMatchObject({ code: "IN_USE" })
    await cast.deleteCharacter(user.objectId, lia.id)
    const detail = await stories.getStory(user.objectId, story.id)
    expect(detail.story.characterIds).toEqual([ana.id])
  })
})

describe("shots", () => {
  it("appends in order: the first is a cut, the rest continue", async () => {
    const user = await createUser()
    const { story } = await scene(user, 3)
    expect(await order(user, story.id)).toEqual([
      ["Shot 1", 0, false],
      ["Shot 2", 1, false],
      ["Shot 3", 2, false],
    ])
    const detail = await stories.getStory(user.objectId, story.id)
    expect(detail.shots.map((shot) => shot.transition)).toEqual([
      "cut",
      "continuous",
      "continuous",
    ])
  })

  it("keeps order contiguous when shots are added at the same time", async () => {
    const user = await createUser()
    const { story } = await scene(user)
    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        stories.addShot(user.objectId, story.id, { action: `Shot ${index}` })
      )
    )
    const detail = await stories.getStory(user.objectId, story.id)
    expect(detail.shots.map((shot) => shot.order)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it("only lets cast members on screen have lines", async () => {
    const user = await createUser()
    const { story, ana, lia } = await scene(user, 1)
    const shotId = (await stories.getStory(user.objectId, story.id)).shots[0]!
      .id
    await expect(
      stories.updateShot(user.objectId, shotId, {
        characterIds: [ana.id],
        lines: [{ characterId: lia.id, text: "Oi" }],
      })
    ).rejects.toMatchObject({ code: "NOT_IN_SHOT" })
    const outsider = await cast.createCharacter(user.objectId, { name: "Rui" })
    await expect(
      stories.updateShot(user.objectId, shotId, {
        characterIds: [outsider.id],
      })
    ).rejects.toMatchObject({ code: "NOT_IN_CAST" })
  })

  it("updates one field without touching the others, and clears with null or empty", async () => {
    const user = await createUser()
    const { story, ana, office } = await scene(user, 1)
    const shotId = (await stories.getStory(user.objectId, story.id)).shots[0]!
      .id
    await stories.updateShot(user.objectId, shotId, {
      characterIds: [ana.id],
      lines: [{ characterId: ana.id, text: "Nossa!" }],
      setId: office.id,
      camera: "Slow push-in",
    })
    const moved = await stories.updateShot(user.objectId, shotId, {
      durationSec: 8,
    })
    expect(moved).toMatchObject({
      durationSec: 8,
      setId: office.id,
      camera: "Slow push-in",
      lines: [{ characterId: ana.id, text: "Nossa!" }],
    })
    const cleared = await stories.updateShot(user.objectId, shotId, {
      setId: null,
      camera: "",
    })
    expect(cleared.setId).toBeUndefined()
    expect(cleared.camera).toBeUndefined()
    expect(cleared.lines).toHaveLength(1)
  })

  it("reorders and marks continuous shots whose previous shot changed", async () => {
    const user = await createUser()
    const { story, shotIds } = await scene(user, 4)
    const [one, two, three, four] = shotIds as [string, string, string, string]
    // 1 2 3 4 → 1 3 2 4: shots 3, 2 and 4 each follow a different shot now.
    await stories.reorderShots(user.objectId, story.id, [one, three, two, four])
    expect(await order(user, story.id)).toEqual([
      ["Shot 1", 0, false],
      ["Shot 3", 1, true],
      ["Shot 2", 2, true],
      ["Shot 4", 3, true],
    ])
  })

  it("rejects a reorder that doesn't list exactly the story's shots", async () => {
    const user = await createUser()
    const { story, shotIds } = await scene(user, 2)
    await expect(
      stories.reorderShots(user.objectId, story.id, [shotIds[0]!])
    ).rejects.toMatchObject({ code: "STALE_ORDER" })
    await expect(
      stories.reorderShots(user.objectId, story.id, [shotIds[0]!, shotIds[0]!])
    ).rejects.toMatchObject({ code: "STALE_ORDER" })
  })

  it("closes the gap on delete and marks the continuous shot after it stale", async () => {
    const user = await createUser()
    const { story, shotIds } = await scene(user, 3)
    await stories.deleteShot(user.objectId, shotIds[1]!)
    expect(await order(user, story.id)).toEqual([
      ["Shot 1", 0, false],
      ["Shot 3", 1, true],
    ])
  })

  it("refuses to drop a cast member a shot still uses", async () => {
    const user = await createUser()
    const { story, ana, lia } = await scene(user, 1)
    const shotId = (await stories.getStory(user.objectId, story.id)).shots[0]!
      .id
    await stories.updateShot(user.objectId, shotId, { characterIds: [ana.id] })
    await expect(
      stories.updateStory(user.objectId, story.id, { characterIds: [lia.id] })
    ).rejects.toMatchObject({ code: "IN_USE" })
  })

  it("deletes a story with its shots", async () => {
    const user = await createUser()
    const { story } = await scene(user, 2)
    await stories.deleteStory(user.objectId, story.id)
    const { shots } = await collections()
    expect(await shots.countDocuments({ userId: user.objectId })).toBe(0)
    expect(await stories.listStories(user.objectId)).toEqual([])
  })
})

describe("staleAfterReorder", () => {
  const before = [
    { id: "a", transition: "cut" as const },
    { id: "b", transition: "continuous" as const },
    { id: "c", transition: "continuous" as const },
  ]
  it("marks nothing when the order is unchanged", () => {
    expect(stories.staleAfterReorder(before, ["a", "b", "c"])).toEqual([])
  })
  it("marks a continuous shot moved to the front, and never a cut", () => {
    expect(stories.staleAfterReorder(before, ["b", "a", "c"])).toEqual([
      "b",
      "c",
    ])
  })
})

describe("isolation", () => {
  it("treats another user's stories, shots and cast as not found", async () => {
    const owner = await createUser()
    const other = await createUser()
    const { story, ana, office, shotIds } = await scene(owner, 1)
    const notFound = expect.any(NotFoundError)

    await expect(stories.getStory(other.objectId, story.id)).rejects.toEqual(
      notFound
    )
    await expect(
      stories.updateStory(other.objectId, story.id, { title: "Mine" })
    ).rejects.toEqual(notFound)
    await expect(
      stories.addShot(other.objectId, story.id, { action: "x" })
    ).rejects.toEqual(notFound)
    await expect(
      stories.updateShot(other.objectId, shotIds[0]!, { action: "x" })
    ).rejects.toEqual(notFound)
    await expect(
      stories.reorderShots(other.objectId, story.id, shotIds)
    ).rejects.toEqual(notFound)
    await expect(
      stories.deleteShot(other.objectId, shotIds[0]!)
    ).rejects.toEqual(notFound)
    await expect(stories.deleteStory(other.objectId, story.id)).rejects.toEqual(
      notFound
    )
    await expect(
      cast.updateCharacter(other.objectId, ana.id, { name: "x" })
    ).rejects.toEqual(notFound)
    await expect(cast.deleteSet(other.objectId, office.id)).rejects.toEqual(
      notFound
    )
    await expect(
      stories.createStory(other.objectId, {
        title: "Borrowed cast",
        characterIds: [ana.id],
      })
    ).rejects.toEqual(notFound)

    expect(await stories.listStories(other.objectId)).toEqual([])
    expect(await cast.listCharacters(other.objectId)).toEqual([])
    // The owner's data is untouched.
    expect(
      (await stories.getStory(owner.objectId, story.id)).shots
    ).toHaveLength(1)
  })

  it("rejects malformed ids as not found, and empty titles with a message", async () => {
    const user = await createUser()
    await expect(stories.getStory(user.objectId, "nope")).rejects.toEqual(
      expect.any(NotFoundError)
    )
    await expect(
      stories.createStory(user.objectId, { title: " " })
    ).rejects.toThrow("Give the story a title.")
  })
})
