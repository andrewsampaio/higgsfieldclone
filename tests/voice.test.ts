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
  balanceOf,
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
process.env.ELEVENLABS_API_KEY = "test-key"
process.env.ELEVENLABS_API_BASE_URL = "https://elevenlabs.test"

// Deferred work (after the response) runs inline in tests.
const pending: Promise<unknown>[] = []
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>()
  return {
    ...actual,
    after: (work: () => Promise<unknown>) => void pending.push(work()),
  }
})
const settle = async () => {
  while (pending.length) await pending.shift()
}

const { probeMp3 } = await import("@/lib/storage/probe")
const voices = await import("@/lib/voice/voices")
const { applyVoiceToLine } = await import("@/lib/voice/lines")
const cast = await import("@/lib/stories/cast")
const stories = await import("@/lib/stories/stories")
const { submitGeneration } = await import("@/lib/generations/submit")
const { createElevenLabsClient, setElevenLabsClientForTests } =
  await import("@/lib/providers/elevenlabs/client")
const { collections } = await import("@/lib/db/collections")
const { readObject } = await import("@/lib/storage")
const { ObjectId } = await import("mongodb")

/** Minimal MPEG-1 layer III: `frames` frames at 128 kbps, 44.1 kHz. */
function mp3(frames: number): Buffer {
  const frame = Buffer.alloc(417)
  frame.writeUInt32BE(0xfffb9000, 0)
  return Buffer.concat(Array.from({ length: frames }, () => frame))
}

/** A fake ElevenLabs API that echoes recordings back as "converted" audio. */
class FakeElevenLabs {
  calls: { path: string; form?: FormData }[] = []
  failNext = false
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    const path = url.pathname
    const form = init?.body instanceof FormData ? init.body : undefined
    this.calls.push({ path, ...(form ? { form } : {}) })
    if (this.failNext) {
      this.failNext = false
      return Response.json(
        { detail: { message: "Voice rejected by test" } },
        { status: 422 }
      )
    }
    if (path === "/v1/voices")
      return Response.json({
        voices: [
          {
            voice_id: "lib-1",
            name: "Clara",
            preview_url: "https://cdn.elevenlabs.test/clara.mp3",
            labels: { accent: "brazilian" },
          },
        ],
      })
    if (path === "/v1/voices/add")
      return Response.json({
        voice_id: "clone-1",
        requires_verification: false,
      })
    if (
      path.startsWith("/v1/voice-changer/") ||
      path.startsWith("/v1/text-to-speech/")
    )
      return new Response(new Uint8Array(mp3(200)), {
        headers: { "content-type": "audio/mpeg" },
      })
    if (path === "/v1/speech-to-text")
      return Response.json({
        text: this.heard,
        words: this.heard.split(" ").map((text, index) => ({
          text,
          type: "word",
          start: index * 0.5,
          end: index * 0.5 + 0.4,
        })),
      })
    return Response.json({ detail: "Unhandled" }, { status: 404 })
  }
  /** What the transcription "hears" in any speech. */
  heard = "Nossa! Isso mudaria minha rotina."
}

let fakeRunware: FakeRunware
let fake: FakeElevenLabs
beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)
beforeEach(async () => {
  await clearDatabase()
  fake = new FakeElevenLabs()
  setElevenLabsClientForTests(
    createElevenLabsClient({
      apiKey: "k",
      baseUrl: "https://elevenlabs.test",
      fetch: (input, init) => fake.fetch(input, init),
    })
  )
  fakeRunware = await installFakeRunware()
  // Global fetch: provider previews, recordings and our local media URLs.
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      if (
        url.host === "cdn.elevenlabs.test" ||
        url.host === "media.example.com"
      )
        return new Response(new Uint8Array(mp3(100)), {
          headers: { "content-type": "audio/mpeg" },
        })
      if (url.href.startsWith("http://localhost:3000/api/media/"))
        return new Response(
          new Uint8Array(
            await readObject(url.pathname.slice("/api/media/".length), 1e8)
          ),
          { headers: { "content-type": "audio/mpeg" } }
        )
      return fakeRunware.fetch(input, init)
    }
  )
})

type User = Awaited<ReturnType<typeof createUser>>

async function audioUpload(user: User, name: string, durationSec = 2.61) {
  const url = `https://media.example.com/${user.id}/${name}`
  const { uploads } = await collections()
  await uploads.insertOne({
    _id: new ObjectId(),
    userId: user.objectId,
    kind: "audio",
    url,
    platformUrl: url,
    contentType: "audio/mpeg",
    bytes: 41_700,
    name,
    durationSec,
    createdAt: new Date(),
  })
  return url
}

async function scene(user: User) {
  const ana = await cast.createCharacter(user.objectId, { name: "Ana" })
  const story = await stories.createStory(user.objectId, {
    title: "Voices",
    characterIds: [ana.id],
  })
  const shot = await stories.addShot(user.objectId, story.id, {
    action: "@Ana smiles.",
    characterIds: [ana.id],
    lines: [{ characterId: ana.id, text: "Nossa! Isso mudaria minha rotina." }],
  })
  return { ana, story, shot }
}

describe("probeMp3", () => {
  it("measures duration from the frame headers", () => {
    // 100 frames × 1152 samples / 44,100 Hz.
    expect(probeMp3(mp3(100)).durationSec).toBeCloseTo(2.61, 2)
    expect(probeMp3(Buffer.from("not audio")).durationSec).toBeUndefined()
  })
})

describe("voices", () => {
  it("adds a library voice and keeps its preview as the user's sample", async () => {
    const user = await createUser()
    const voice = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    expect(voice).toMatchObject({ name: "Clara", source: "library" })
    const { uploads } = await collections()
    expect(
      await uploads.findOne({ userId: user.objectId, url: voice.sampleUrl })
    ).toMatchObject({ kind: "audio", name: "Voice sample · Clara" })
  })

  it("refuses a clone without consent, and records the consent when given", async () => {
    const user = await createUser()
    const sample = await audioUpload(user, "me.mp3", 70)
    await expect(
      voices.cloneVoice(user.objectId, {
        name: "Me",
        sampleUrls: [sample],
        consent: { statement: "own_voice", subjectName: "Me", accepted: false },
      })
    ).rejects.toThrow(/Confirm you may clone/)
    const cloned = await voices.cloneVoice(
      user.objectId,
      {
        name: "Me",
        sampleUrls: [sample],
        consent: {
          statement: "own_voice",
          subjectName: "André",
          accepted: true,
        },
      },
      "203.0.113.7"
    )
    expect(cloned).toMatchObject({ source: "cloned", sampleUrl: sample })
    const { voiceConsents } = await collections()
    expect(
      await voiceConsents.findOne({ userId: user.objectId })
    ).toMatchObject({
      statement: "own_voice",
      subjectName: "André",
      ip: "203.0.113.7",
    })
  })

  it("won't clone from someone else's files", async () => {
    const user = await createUser()
    const other = await createUser()
    const theirs = await audioUpload(other, "them.mp3")
    await expect(
      voices.cloneVoice(user.objectId, {
        name: "Them",
        sampleUrls: [theirs],
        consent: {
          statement: "has_permission",
          subjectName: "X",
          accepted: true,
        },
      })
    ).rejects.toMatchObject({ code: "MEDIA_NOT_FOUND" })
  })
})

describe("a line in the character's voice", () => {
  it("records, converts after the response, attaches, and the shot sends the speech", async () => {
    const user = await createUser({ topup: 5000 })
    const { ana, shot } = await scene(user)
    const voice = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    await voices.assignVoice(user.objectId, ana.id, voice.id)
    const recording = await audioUpload(user, "line-1.mp3", 4.1)
    await stories.setLineRecording(user.objectId, shot.id, 0, recording)

    const before = (await balanceOf(user.objectId)).topup
    const take = await applyVoiceToLine(user, {
      shotId: shot.id,
      index: 0,
      mode: "convert",
    })
    // $0.002/s × 5 s × 2 / $0.01 = 2 credits.
    expect(take.cost).toBe(2)
    expect((await balanceOf(user.objectId)).topup).toBe(before - 2)
    await settle()

    const { generations } = await collections()
    const done = await generations.findOne({ _id: new ObjectId(take.id) })
    expect(done).toMatchObject({ status: "completed", provider: "elevenlabs" })
    expect(done!.outputs[0]).toMatchObject({ kind: "audio", durationSec: 5.22 })
    const call = fake.calls.find((entry) =>
      entry.path.startsWith("/v1/voice-changer/lib-1")
    )!
    expect(call.form!.get("model_id")).toBe("eleven_multilingual_sts_v2")

    const updated = await stories.attachLineConversion(
      user.objectId,
      shot.id,
      0,
      take.id
    )
    expect(updated.lines[0]!.audio).toMatchObject({
      recordingUrl: recording,
      convertedUrl: done!.outputs[0]!.url,
      conversionId: take.id,
      transcriptMatch: 1,
    })
    // The take was transcribed with word times, for captions.
    expect(updated.lines[0]!.audio!.words).toHaveLength(5)
    expect(updated.lines[0]!.audio!.words![1]).toEqual({
      text: "Isso",
      start: 0.5,
      end: 0.9,
    })

    // Editing another field keeps the line's audio.
    const edited = await stories.updateShot(user.objectId, shot.id, {
      durationSec: 6,
    })
    expect(edited.lines[0]!.audio?.convertedUrl).toBe(done!.outputs[0]!.url)

    const shotTake = await submitGeneration(user, {
      submitKey: crypto.randomUUID(),
      modelId: "ignored",
      prompt: "",
      media: [],
      settings: { draft: true },
      shotId: shot.id,
    })
    expect(shotTake).toMatchObject({ status: "queued" })
    const sent = fakeRunware.submits.at(-1)!
    // The converted audio is on localhost here, so the adapter uploaded it
    // to Runware first and sent the returned mediaUUID.
    expect(
      (sent.inputs as { referenceAudios: string[] }).referenceAudios
    ).toEqual(["media-1"])
    expect(fakeRunware.media.get("media-1")).toMatch(
      /^data:audio\/mpeg;base64,/
    )
    expect(String(sent.positivePrompt)).toContain(
      "@Audio1 is Ana's exact speech for line 1."
    )
    expect(String(sent.positivePrompt)).toContain("Lip-sync each speaker")
  })

  it("flags takes that don't say the line, and marks speech stale when the voice changes", async () => {
    const user = await createUser({ topup: 5000 })
    const { ana, story, shot } = await scene(user)
    const clara = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    await voices.assignVoice(user.objectId, ana.id, clara.id)
    await stories.setLineRecording(
      user.objectId,
      shot.id,
      0,
      await audioUpload(user, "line.mp3")
    )
    fake.heard = "Bom dia a todos"
    const take = await applyVoiceToLine(user, {
      shotId: shot.id,
      index: 0,
      mode: "convert",
    })
    await settle()
    const attached = await stories.attachLineConversion(
      user.objectId,
      shot.id,
      0,
      take.id
    )
    expect(attached.lines[0]!.audio!.transcriptMatch).toBe(0)

    // A take of the shot exists; then Ana gets another voice.
    const { shots } = await collections()
    await shots.updateOne(
      { _id: new ObjectId(shot.id) },
      { $set: { draftGenerationId: new ObjectId() } }
    )
    const other = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    await voices.assignVoice(user.objectId, ana.id, other.id)
    const after = (await stories.getStory(user.objectId, story.id)).shots[0]!
    expect(after.stale).toBe(true)
    expect(after.lines[0]!.audio).toMatchObject({ stale: true })

    // The stale speech no longer drives the shot; the new voice's sample does.
    await submitGeneration(user, {
      submitKey: crypto.randomUUID(),
      modelId: "ignored",
      prompt: "",
      media: [],
      settings: { draft: true },
      shotId: shot.id,
    })
    const prompt = String(fakeRunware.submits.at(-1)!.positivePrompt)
    expect(prompt).not.toContain("exact speech")
    expect(prompt).toContain("a sample of Ana's voice")
  })

  it("refunds a conversion the provider rejects", async () => {
    const user = await createUser({ topup: 5000 })
    const { ana, shot } = await scene(user)
    const voice = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    await voices.assignVoice(user.objectId, ana.id, voice.id)
    await stories.setLineRecording(
      user.objectId,
      shot.id,
      0,
      await audioUpload(user, "line.mp3")
    )
    const before = await balanceOf(user.objectId)
    fake.failNext = true
    const take = await applyVoiceToLine(user, {
      shotId: shot.id,
      index: 0,
      mode: "convert",
    })
    await settle()
    const { generations } = await collections()
    expect(
      await generations.findOne({ _id: new ObjectId(take.id) })
    ).toMatchObject({
      status: "failed",
      error: expect.stringContaining("Voice rejected by test"),
    })
    expect(await balanceOf(user.objectId)).toEqual(before)
  })

  it("needs a voice and a recording", async () => {
    const user = await createUser({ topup: 5000 })
    const { ana, shot } = await scene(user)
    await expect(
      applyVoiceToLine(user, { shotId: shot.id, index: 0, mode: "convert" })
    ).rejects.toMatchObject({ code: "NO_VOICE" })
    const voice = await voices.addLibraryVoice(user.objectId, {
      providerVoiceId: "lib-1",
    })
    await voices.assignVoice(user.objectId, ana.id, voice.id)
    await expect(
      applyVoiceToLine(user, { shotId: shot.id, index: 0, mode: "convert" })
    ).rejects.toMatchObject({ code: "NO_RECORDING" })
    // Without a recording, text to speech reads the line.
    const spoken = await applyVoiceToLine(user, {
      shotId: shot.id,
      index: 0,
      mode: "speak",
    })
    expect(spoken.modelId).toBe("text-to-speech")
    await settle()
  })
})
