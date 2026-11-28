import { randomUUID } from "node:crypto"

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import {
  clearDatabase,
  createUser,
  setupEnv,
  startDatabase,
  stopDatabase,
} from "./support/harness"
import { installFakeRunware, type FakeRunware } from "./support/runware"

setupEnv()
process.env.RUNWARE_API_KEY = "test-key"
process.env.RUNWARE_API_BASE_URL = "https://runware.test/v1"

const { buildShotPlane } = await import("@/lib/stories/plane")
const cast = await import("@/lib/stories/cast")
const stories = await import("@/lib/stories/stories")
const { quoteShot, shotTakes } = await import("@/lib/stories/shot-submit")
const { submitGeneration } = await import("@/lib/generations/submit")
const { finalizeGeneration } = await import("@/lib/generations/finalize")
const { uuidV5 } = await import("@/lib/providers/runware/uuid")
const { collections } = await import("@/lib/db/collections")
const { NotFoundError } = await import("@/lib/errors")
const { ObjectId } = await import("mongodb")

let fake: FakeRunware
beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)
beforeEach(async () => {
  await clearDatabase()
  fake = await installFakeRunware()
  vi.stubGlobal("fetch", fake.fetch)
})

type User = Awaited<ReturnType<typeof createUser>>

async function upload(user: User, name: string) {
  const url = `https://media.example.com/${user.id}/${name}`
  const { uploads } = await collections()
  await uploads.insertOne({
    _id: new ObjectId(),
    userId: user.objectId,
    kind: "image",
    url,
    platformUrl: url,
    contentType: "image/png",
    bytes: 10,
    name,
    createdAt: new Date(),
  })
  return url
}

/** Ana and Lia in the office, two continuous shots. */
async function office(user: User) {
  const ana = await cast.createCharacter(user.objectId, {
    name: "Ana",
    profile: "Psychologist, curly hair, terracotta cardigan.",
    images: [{ url: await upload(user, "ana-sheet.png"), isSheet: true }],
  })
  const lia = await cast.createCharacter(user.objectId, {
    name: "Lia",
    profile: "Colleague, glasses, green blazer.",
    images: [{ url: await upload(user, "lia.png") }],
  })
  const room = await cast.createSet(user.objectId, {
    name: "Office",
    profile: "Night, city window, golden lamp.",
    images: [{ url: await upload(user, "office.png") }],
  })
  const story = await stories.createStory(user.objectId, {
    title: "Agenda cheia",
    characterIds: [ana.id, lia.id],
    setIds: [room.id],
  })
  const first = await stories.addShot(user.objectId, story.id, {
    action: "@Ana smiles with relief, looking at @Lia.",
    camera: "Slow push-in",
    characterIds: [ana.id, lia.id],
    setId: room.id,
    lines: [{ characterId: ana.id, text: "Nossa! Isso mudaria minha rotina." }],
  })
  const second = await stories.addShot(user.objectId, story.id, {
    action: "Lia points at the laptop.",
    characterIds: [lia.id],
  })
  return { ana, lia, room, story, first, second }
}

const shotSubmit = (
  shotId: string,
  settings: Record<string, unknown> = {}
) => ({
  submitKey: randomUUID(),
  // The server ignores these for a shot.
  modelId: "soul-2",
  prompt: "ignored",
  media: [],
  settings: { draft: true, ...settings },
  shotId,
})

describe("buildShotPlane", () => {
  it("writes action, camera, profiles, set and lines, and names every image", async () => {
    const user = await createUser({ topup: 1000 })
    const { story, first } = await office(user)
    const { stories: storyDocs, shots, characters, sets } = await collections()
    const plane = buildShotPlane({
      story: (await storyDocs.findOne({ _id: new ObjectId(story.id) }))!,
      shot: (await shots.findOne({ _id: new ObjectId(first.id) }))!,
      characters: await characters.find({ userId: user.objectId }).toArray(),
      sets: await sets.find({ userId: user.objectId }).toArray(),
    })
    expect(plane.prompt).toBe(
      [
        "Ana smiles with relief, looking at Lia.",
        "Camera: Slow push-in.",
        "Ana: Psychologist, curly hair, terracotta cardigan.",
        "Lia: Colleague, glasses, green blazer.",
        "Setting, Office: Night, city window, golden lamp.",
        'Ana says in natural Brazilian Portuguese: "Nossa! Isso mudaria minha rotina."',
      ].join("\n")
    )
    expect(plane.media.map((item) => [item.role, item.name])).toEqual([
      ["reference", "the character sheet for Ana"],
      ["reference", "a reference photo of Lia"],
      ["reference", "the Office location"],
    ])
    expect(plane.settings).toEqual({ aspectRatio: "9:16", duration: 5 })
  })
})

describe("shot generations", () => {
  it("submits the assembled shot, ignoring the client's prompt and model", async () => {
    const user = await createUser({ topup: 5000 })
    const { first } = await office(user)
    const view = await submitGeneration(user, shotSubmit(first.id))
    const sent = fake.submits[0]!
    expect(view.modelId).toBe("seedance-2.5-runware")
    expect(sent.settings).toMatchObject({ draft: true })
    expect(String(sent.positivePrompt)).toContain(
      'Ana says in natural Brazilian Portuguese: "Nossa!'
    )
    expect(String(sent.positivePrompt)).toContain(
      "@Image1 is the character sheet for Ana."
    )
    expect(
      (sent.inputs as { referenceImages: string[] }).referenceImages
    ).toHaveLength(3)
    expect(await shotTakes(user.objectId, first.id)).toMatchObject([
      { id: view.id, shotId: first.id },
    ])
  })

  it("quotes a draft cheaper than a 1080p take", async () => {
    const user = await createUser({ topup: 5000 })
    const { first } = await office(user)
    const draft = await quoteShot(user.objectId, first.id, { draft: true })
    const hd = await quoteShot(user.objectId, first.id, {
      draft: false,
      resolution: "1080p",
    })
    expect(draft.credits).toBeLessThan(hd.credits)
  })

  it("approving a take sets the last frame, opens the next shot on it and marks it stale", async () => {
    const user = await createUser({ topup: 5000 })
    const { first, second, story } = await office(user)
    const take = await submitGeneration(user, shotSubmit(first.id))
    fake.succeed(uuidV5(take.id), { outputs: { draftId: "d-1" } })
    await finalizeGeneration(new ObjectId(take.id))
    const frame = await upload(user, "last-frame.png")

    const shots = await stories.approveTake(
      user.objectId,
      first.id,
      take.id,
      frame
    )
    expect(shots[0]).toMatchObject({
      draftGenerationId: take.id,
      lastFrameUrl: frame,
      stale: false,
    })
    expect(shots[1]).toMatchObject({ id: second.id, stale: true })

    // The next shot now opens on that frame.
    await submitGeneration(user, shotSubmit(second.id))
    const sent = fake.submits.at(-1)!
    expect(String(sent.positivePrompt)).toContain(
      "@Image1 is the exact first frame."
    )
    expect(
      (sent.inputs as { referenceImages: string[] }).referenceImages[0]
    ).toBe(frame)
    expect(
      (await stories.getStory(user.objectId, story.id)).shots[1]!.stale
    ).toBe(true)
  })

  it("refuses another user's shot and unfinished takes", async () => {
    const owner = await createUser({ topup: 5000 })
    const other = await createUser({ topup: 5000 })
    const { first } = await office(owner)
    await expect(
      submitGeneration(other, shotSubmit(first.id))
    ).rejects.toBeInstanceOf(NotFoundError)
    const take = await submitGeneration(owner, shotSubmit(first.id))
    await expect(
      stories.approveTake(owner.objectId, first.id, take.id)
    ).rejects.toMatchObject({ code: "NOT_DONE" })
    await expect(
      stories.approveTake(other.objectId, first.id, take.id)
    ).rejects.toBeInstanceOf(NotFoundError)
  })

  it("sets a shot's own frames and extra media from the user's files only", async () => {
    const user = await createUser({ topup: 5000 })
    const { first } = await office(user)
    const opening = await upload(user, "opening.png")
    const updated = await stories.setShotMedia(user.objectId, first.id, {
      startFrame: opening,
    })
    expect(updated.startFrame).toEqual({ url: opening, source: "upload" })
    await expect(
      stories.setShotMedia(user.objectId, first.id, {
        endFrame: "https://elsewhere.example.com/x.png",
      })
    ).rejects.toMatchObject({ code: "MEDIA_NOT_FOUND" })
    const cleared = await stories.setShotMedia(user.objectId, first.id, {
      startFrame: null,
    })
    expect(cleared.startFrame).toBeUndefined()
  })
})

const { crc32 } = await import("node:zlib")
const { storyExport, storySequence } = await import("@/lib/stories/sequence")
const { zipStream } = await import("@/lib/export/zip")

/** Read a stored zip: each file's name and bytes, checking every CRC. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.length - 22
  expect(zip.readUInt32LE(end)).toBe(0x06054b50)
  const count = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)
  const files = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50)
    const crc = zip.readUInt32LE(at + 16)
    const size = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength)
    expect(zip.readUInt32LE(local)).toBe(0x04034b50)
    const start = local + 30 + zip.readUInt16LE(local + 26)
    const data = zip.subarray(start, start + size)
    expect(crc32(data)).toBe(crc)
    files.set(name, data)
    at += 46 + nameLength
  }
  return files
}

const collect = async (stream: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(stream).arrayBuffer())

describe("zipStream", () => {
  it("stores files and notes the ones it couldn't read", async () => {
    const files = unzip(
      await collect(
        zipStream([
          { name: "a.txt", open: async () => new TextEncoder().encode("olá") },
          { name: "gone.mp4", open: async () => null },
          {
            name: "dir/b.bin",
            open: async () => new Blob([new Uint8Array(70_000)]).stream(),
          },
        ])
      )
    )
    expect([...files.keys()]).toEqual(["a.txt", "dir/b.bin", "MISSING.txt"])
    expect(files.get("a.txt")!.toString("utf8")).toBe("olá")
    expect(files.get("dir/b.bin")!.length).toBe(70_000)
    expect(files.get("MISSING.txt")!.toString()).toContain("gone.mp4")
  })
})

describe("the story as it plays", () => {
  it("previews and exports the approved takes with captions and a manifest", async () => {
    const user = await createUser({ topup: 5000 })
    const { first, story } = await office(user)
    const take = await submitGeneration(user, shotSubmit(first.id))
    fake.succeed(uuidV5(take.id), { outputs: { draftId: "d-1" } })
    await finalizeGeneration(new ObjectId(take.id))
    await stories.approveTake(
      user.objectId,
      first.id,
      take.id,
      await upload(user, "last.png")
    )

    // Only the approved shot plays once any shot has a take.
    const sequence = await storySequence(user.objectId, story.id)
    expect(sequence.shots).toHaveLength(1)
    expect(sequence.shots[0]).toMatchObject({
      shotId: first.id,
      takeKind: "draft",
      videoUrl: expect.any(String),
    })

    const { name, stream } = await storyExport(user.objectId, story.id)
    expect(name).toBe("agenda-cheia.zip")
    const files = unzip(await collect(stream))
    expect([...files.keys()].sort()).toEqual([
      "01-shot.mp4",
      "captions/01.srt",
      "captions/agenda-cheia.srt",
      "story.json",
    ])
    expect(files.get("01-shot.mp4")!.length).toBeGreaterThan(0)
    expect(files.get("captions/01.srt")!.toString()).toContain(
      "Nossa! Isso mudaria minha rotina."
    )
    const manifest = JSON.parse(files.get("story.json")!.toString())
    expect(manifest.shots[0]).toMatchObject({
      number: 1,
      video: "01-shot.mp4",
      take: "draft",
      lines: [{ speaker: "Ana", text: "Nossa! Isso mudaria minha rotina." }],
    })
  })

  it("won't export another user's story", async () => {
    const owner = await createUser()
    const other = await createUser()
    const { story } = await office(owner)
    await expect(storyExport(other.objectId, story.id)).rejects.toBeInstanceOf(
      NotFoundError
    )
  })
})
