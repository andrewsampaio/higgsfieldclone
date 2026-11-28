import { tinyMp4 } from "./harness"

/** A fake Runware API plus the CDN its video URLs point at. */
export class FakeRunware {
  tasks = new Map<string, Record<string, unknown>>()
  results = new Map<string, Record<string, unknown>>()
  submits: Record<string, unknown>[] = []
  /** Media stored through mediaStorage, by the mediaUUID handed back. */
  media = new Map<string, string>()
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
      } else if (task.taskType === "mediaStorage") {
        const mediaUUID = `media-${this.media.size + 1}`
        this.media.set(mediaUUID, String(task.media).slice(0, 40))
        data.push({ taskType: "mediaStorage", taskUUID: id, mediaUUID })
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

/** Route the Runware client and global fetch (for video downloads) to a fake. */
export async function installFakeRunware(): Promise<FakeRunware> {
  const fake = new FakeRunware()
  const { createRunwareClient, setRunwareClientForTests } =
    await import("@/lib/providers/runware/client")
  setRunwareClientForTests(
    createRunwareClient({
      apiKey: "test-key",
      baseUrl: "https://runware.test/v1",
      fetch: (input, init) => fake.fetch(input, init),
      sleep: async () => undefined,
    })
  )
  return fake
}
