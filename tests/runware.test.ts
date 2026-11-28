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
  balanceOf,
  clearDatabase,
  createUser,
  setupEnv,
  startDatabase,
  stopDatabase,
  tinyMp4,
} from "./support/harness"

setupEnv()
process.env.RUNWARE_API_KEY = "test-key"
process.env.RUNWARE_API_BASE_URL = "https://runware.test/v1"

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>()
  return { ...actual, after: (work: () => Promise<unknown>) => void work() }
})

const { submitGeneration } = await import("@/lib/generations/submit")
const { finalizeGeneration } = await import("@/lib/generations/finalize")
const { reconcile } = await import("@/lib/generations/reconcile")
const { createRunwareClient, setRunwareClientForTests } =
  await import("@/lib/providers/runware/client")
const { mapRunwareReply } = await import("@/lib/providers/runware")
const { uuidV5 } = await import("@/lib/providers/runware/uuid")
const { webhookToken } = await import("@/lib/providers/webhook")
const { POST: runwareWebhook } =
  await import("@/app/api/webhooks/runware/route")
const { collections } = await import("@/lib/db/collections")
const { ObjectId } = await import("mongodb")

/** A fake Runware API plus the CDN its video URLs point at. */
class FakeRunware {
  tasks = new Map<string, Record<string, unknown>>()
  results = new Map<string, Record<string, unknown>>()
  submits: Record<string, unknown>[] = []
  /** Next submit: accepted, rejected with a status, or lost on the network. */
  next: "ok" | "network" | number = "ok"

  succeed(id: string, extra: Record<string, unknown> = {}) {
    this.results.set(id, {
      taskType: "videoInference",
      taskUUID: id,
      status: "success",
      videoURL: `https://vm.runware.test/${id}.mp4`,
      cost: 0.52,
      ...extra,
    })
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input))
    if (url.host === "vm.runware.test")
      return new Response(tinyMp4(5), {
        headers: { "content-type": "video/mp4" },
      })
    if (url.host !== "runware.test") return new Response(null, { status: 404 })
    const list = JSON.parse(String(init?.body ?? "[]")) as Record<
      string,
      unknown
    >[]
    const data: unknown[] = []
    const errors: unknown[] = []
    for (const task of list) {
      const id = String(task.taskUUID)
      if (task.taskType === "videoInference") {
        const outcome = this.next
        this.next = "ok"
        if (outcome === "network") throw new TypeError("fetch failed")
        if (typeof outcome === "number")
          return Response.json(
            { errors: [{ code: "rejected", message: "Rejected by test" }] },
            { status: outcome }
          )
        this.tasks.set(id, task)
        this.submits.push(task)
        data.push({ taskType: "videoInference", taskUUID: id })
      } else if (task.taskType === "getResponse") {
        const result = this.results.get(id)
        if (result?.status === "error") errors.push(result)
        else if (result) data.push(result)
        else if (this.tasks.has(id))
          data.push({
            taskType: "videoInference",
            taskUUID: id,
            status: "processing",
          })
        else
          errors.push({
            taskUUID: id,
            code: "taskNotFound",
            message: "Unknown task",
          })
      }
    }
    return Response.json({ data, ...(errors.length ? { errors } : {}) })
  }
}

let fake: FakeRunware
beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)
beforeEach(async () => {
  await clearDatabase()
  fake = new FakeRunware()
  setRunwareClientForTests(
    createRunwareClient({
      apiKey: "test-key",
      baseUrl: "https://runware.test/v1",
      fetch: fake.fetch,
      sleep: async () => undefined,
    })
  )
  vi.stubGlobal("fetch", fake.fetch)
})

const shot = (overrides: Record<string, unknown> = {}) => ({
  submitKey: randomUUID(),
  modelId: "seedance-2.5-runware",
  prompt: "Ana smiles with relief and speaks to Lia.",
  settings: { duration: 5, resolution: "720p", aspectRatio: "9:16" },
  media: [],
  ...overrides,
})

const docOf = async (id: string) =>
  (await collections()).generations.findOne({ _id: new ObjectId(id) })

describe("Runware submit", () => {
  it("stores the task id before sending, prices at the 720p rate and strips pricing fields", async () => {
    const user = await createUser({ topup: 1000 })
    const view = await submitGeneration(user, shot())
    const doc = await docOf(view.id)
    expect(doc).toMatchObject({
      provider: "runware",
      status: "queued",
      providerRequestId: uuidV5(view.id),
    })
    // $0.23305/s × 5 s × 2 markup / $0.01 per credit = 233.05 → 234.
    expect(view.cost).toBe(234)
    const sent = fake.submits[0]!
    expect(sent).toMatchObject({
      taskType: "videoInference",
      taskUUID: uuidV5(view.id),
      deliveryMethod: "async",
      model: "bytedance:seedance@2.5",
      width: 720,
      height: 1280,
      webhookURL: expect.stringContaining("/api/webhooks/runware?gid="),
    })
    expect(Object.keys(sent).filter((key) => key.startsWith("_"))).toEqual([])
  })

  it("completes from getResponse, copies the video and keeps the real cost", async () => {
    const user = await createUser({ topup: 1000 })
    const view = await submitGeneration(user, shot())
    fake.succeed(uuidV5(view.id))
    expect(await finalizeGeneration(new ObjectId(view.id))).toBe("completed")
    const doc = await docOf(view.id)
    expect(doc!.outputs[0]).toMatchObject({ kind: "video", durationSec: 5 })
    expect(doc!.providerMeta).toEqual({ costUsd: 0.52 })
  })

  it("refunds a definite rejection once", async () => {
    const user = await createUser({ topup: 1000 })
    fake.next = 400
    const view = await submitGeneration(user, shot())
    expect(view.status).toBe("failed")
    expect(await balanceOf(user.objectId)).toEqual({
      subscription: 0,
      topup: 1000,
    })
  })

  it("resolves a lost reply by asking Runware: arrived → finalize, never resent", async () => {
    const user = await createUser({ topup: 1000 })
    const original = fake.fetch
    // The task reaches Runware but the reply is lost.
    fake.fetch = async (input, init) => {
      await original(input, init)
      throw new TypeError("socket hang up")
    }
    setRunwareClientForTests(
      createRunwareClient({
        apiKey: "k",
        baseUrl: "https://runware.test/v1",
        fetch: (input, init) => fake.fetch(input, init),
        sleep: async () => undefined,
      })
    )
    const view = await submitGeneration(user, shot())
    expect((await docOf(view.id))!.status).toBe("pending_submit")
    fake.fetch = original
    fake.succeed(uuidV5(view.id))
    await reconcile({ pendingSeconds: 0 })
    expect((await docOf(view.id))!.status).toBe("completed")
    expect(fake.submits).toHaveLength(1)
  })

  it("resolves a lost submit that never arrived by refunding once", async () => {
    const user = await createUser({ topup: 1000 })
    fake.next = "network"
    const view = await submitGeneration(user, shot())
    expect((await docOf(view.id))!).toMatchObject({
      status: "pending_submit",
      providerRequestId: uuidV5(view.id),
    })
    const summary = await reconcile({ pendingSeconds: 0 })
    expect(summary.unconfirmed).toBe(1)
    expect((await docOf(view.id))!.status).toBe("failed")
    await reconcile({ pendingSeconds: 0 })
    expect(await balanceOf(user.objectId)).toEqual({
      subscription: 0,
      topup: 1000,
    })
  })

  it("finishes through the webhook route", async () => {
    const user = await createUser({ topup: 1000 })
    const view = await submitGeneration(user, shot())
    const taskUUID = uuidV5(view.id)
    fake.succeed(taskUUID)
    const response = await runwareWebhook(
      new Request(
        `https://vireo.test/api/webhooks/runware?gid=${view.id}&t=${webhookToken(view.id, "webhook-secret")}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            taskType: "videoInference",
            taskUUID,
            status: "success",
          }),
        }
      )
    )
    expect(response.status).toBe(200)
    await vi.waitFor(async () =>
      expect((await docOf(view.id))!.status).toBe("completed")
    )
  })
})

describe("drafts", () => {
  it("finalizes a finished draft at 1080p from its draft id, billed on the draft's length", async () => {
    const user = await createUser({ topup: 5000 })
    const draft = await submitGeneration(
      user,
      shot({ settings: { duration: 8, draft: true, aspectRatio: "9:16" } })
    )
    // Draft: 480p rate, $0.10366 × 8 × 2 / 0.01 = 165.9 → 166.
    expect(draft.cost).toBe(166)
    fake.succeed(uuidV5(draft.id), { outputs: { draftId: "draft-abc" } })
    await finalizeGeneration(new ObjectId(draft.id))
    expect((await docOf(draft.id))!.providerMeta).toMatchObject({
      draftId: "draft-abc",
    })

    const final = await submitGeneration(
      user,
      shot({
        prompt: "",
        settings: { resolution: "1080p" },
        fromDraft: draft.id,
      })
    )
    const doc = await docOf(final.id)
    expect(doc).toMatchObject({
      modelPath: "seedance-2.5/finalize",
      parentGenerationId: new ObjectId(draft.id),
      prompt: "Ana smiles with relief and speaks to Lia.",
    })
    expect(fake.submits.at(-1)).toMatchObject({
      inputs: { draftId: "draft-abc" },
      resolution: "1080p",
    })
    // $0.61354 × 8 s × 2 / 0.01 = 981.66 → 982.
    expect(final.cost).toBe(982)
  })

  it("only finalizes the user's own finished drafts", async () => {
    const owner = await createUser({ topup: 1000 })
    const other = await createUser({ topup: 1000 })
    const plain = await submitGeneration(owner, shot())
    await expect(
      submitGeneration(
        other,
        shot({ settings: { resolution: "1080p" }, fromDraft: plain.id })
      )
    ).rejects.toThrow(/Draft not found/)
    await expect(
      submitGeneration(
        owner,
        shot({ settings: { resolution: "1080p" }, fromDraft: plain.id })
      )
    ).rejects.toMatchObject({ code: "NOT_A_DRAFT" })
  })
})

describe("mapRunwareReply", () => {
  it("maps moderation to nsfw, an unknown task to not_found and processing to in_progress", () => {
    expect(
      mapRunwareReply("t", {
        data: [],
        errors: [{ taskUUID: "t", code: "contentModerated", message: "x" }],
      }).status
    ).toBe("nsfw")
    expect(
      mapRunwareReply("t", {
        data: [],
        errors: [{ taskUUID: "t", code: "taskNotFound" }],
      }).status
    ).toBe("not_found")
    expect(
      mapRunwareReply("t", {
        data: [
          { taskUUID: "t", taskType: "videoInference", status: "processing" },
        ],
        errors: [],
      }).status
    ).toBe("in_progress")
  })

  it("derives one stable task id per generation", () => {
    expect(uuidV5("abc")).toBe(uuidV5("abc"))
    expect(uuidV5("abc")).not.toBe(uuidV5("abd"))
    expect(uuidV5("abc")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
  })
})
