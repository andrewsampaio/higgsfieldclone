/**
 * Local mock of the Runware task API, enough for development and E2E:
 * videoInference (async), getResponse, mediaStorage, webhooks and drafts.
 *
 *   pnpm mock:runware               # http://localhost:4020
 *   RUNWARE_API_BASE_URL=http://localhost:4020  RUNWARE_API_KEY=mock
 *
 * Prompt tokens steer outcomes: "[fail]" → error, "[nsfw]" → a moderation
 * error, "[slow]" → stays processing for 20 s, "[lost]" → accepts nothing
 * (simulates a submit that never arrived). Otherwise completes in ~6 s with
 * a sample video from /public/media/loops. Draft tasks return outputs.draftId.
 */
import { randomUUID } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http"
import { join } from "node:path"

const PORT = Number(process.env.MOCK_RUNWARE_PORT ?? 4020)
const BASE = `http://localhost:${PORT}`
const LOOPS = join(process.cwd(), "public", "media", "loops")
const videos = readdirSync(LOOPS).filter((file) => file.endsWith(".mp4"))

type Task = {
  task: Record<string, unknown>
  createdAt: number
  outcome: "success" | "error" | "moderated"
  slow: boolean
  delivered: boolean
}

const tasks = new Map<string, Task>()
const media = new Map<string, Buffer>()

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(data))
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** The task's current result: `data` item or `errors` item, Runware-shaped. */
function resultOf(id: string, entry: Task): Record<string, unknown> {
  const age = Date.now() - entry.createdAt
  const done = age > (entry.slow ? 20_000 : 6_000)
  if (!done)
    return {
      data: [
        {
          taskType: "videoInference",
          taskUUID: id,
          status: "processing",
          progress: Math.min(95, Math.round((age / 6_000) * 100)),
        },
      ],
    }
  if (entry.outcome !== "success")
    return {
      errors: [
        {
          taskType: "videoInference",
          taskUUID: id,
          status: "error",
          code:
            entry.outcome === "moderated"
              ? "contentModerated"
              : "inferenceError",
          message:
            entry.outcome === "moderated"
              ? "Blocked by content safety (mock)"
              : "Generation failed (mock)",
        },
      ],
    }
  const seed = [...id].reduce((sum, c) => sum + c.charCodeAt(0), 0)
  const settings = (entry.task.settings ?? {}) as Record<string, unknown>
  const seconds = Number(entry.task.duration ?? 5) || 5
  return {
    data: [
      {
        taskType: "videoInference",
        taskUUID: id,
        status: "success",
        videoUUID: randomUUID(),
        videoURL: `${BASE}/video/${videos[seed % videos.length]}`,
        cost: Math.round(seconds * 0.10366 * 1e4) / 1e4,
        ...(settings.draft ? { outputs: { draftId: `draft-${id}` } } : {}),
      },
    ],
  }
}

async function deliver(id: string, entry: Task) {
  const url = entry.task.webhookURL
  if (typeof url !== "string" || entry.delivered) return
  entry.delivered = true
  const result = resultOf(id, entry)
  const body = Array.isArray(result.data) ? result.data[0] : result
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  } catch (error) {
    console.warn(
      `[mock-runware] webhook to ${url} failed`,
      (error as Error).message
    )
  }
}

// Fire webhooks once tasks finish.
setInterval(() => {
  for (const [id, entry] of tasks)
    if (
      !entry.delivered &&
      Date.now() - entry.createdAt > (entry.slow ? 20_000 : 6_000)
    )
      void deliver(id, entry)
}, 1_000).unref()

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE)
  if (req.method === "GET" && url.pathname.startsWith("/video/")) {
    const file = url.pathname.slice("/video/".length)
    if (!videos.includes(file)) return json(res, 404, { error: "Not found" })
    res.writeHead(200, { "content-type": "video/mp4" })
    return res.end(readFileSync(join(LOOPS, file)))
  }
  if (req.method === "GET" && url.pathname.startsWith("/media/")) {
    const bytes = media.get(url.pathname.slice("/media/".length))
    if (!bytes) return json(res, 404, { error: "Not found" })
    res.writeHead(200, { "content-type": "application/octet-stream" })
    return res.end(bytes)
  }
  if (req.method !== "POST" || url.pathname !== "/")
    return json(res, 404, { error: "Not found" })
  if (!/^Bearer \S+/.test(req.headers.authorization ?? ""))
    return json(res, 401, {
      errors: [{ code: "invalidApiKey", message: "Missing API key (mock)" }],
    })

  let list: Record<string, unknown>[]
  try {
    list = JSON.parse((await readBody(req)).toString() || "[]")
  } catch {
    return json(res, 400, {
      errors: [{ code: "invalidJson", message: "Bad JSON" }],
    })
  }
  const data: unknown[] = []
  const errors: unknown[] = []
  for (const task of list) {
    const id = String(task.taskUUID ?? "")
    if (task.taskType === "videoInference") {
      const prompt = String(task.positivePrompt ?? "")
      if (prompt.includes("[lost]")) continue
      if (tasks.has(id)) {
        errors.push({
          taskUUID: id,
          code: "duplicatedTaskUUID",
          message: "Task exists (mock)",
        })
        continue
      }
      tasks.set(id, {
        task,
        createdAt: Date.now(),
        outcome: prompt.includes("[fail]")
          ? "error"
          : prompt.includes("[nsfw]")
            ? "moderated"
            : "success",
        slow: prompt.includes("[slow]"),
        delivered: false,
      })
      data.push({ taskType: "videoInference", taskUUID: id })
    } else if (task.taskType === "getResponse") {
      const entry = tasks.get(id)
      if (!entry) {
        errors.push({
          taskUUID: id,
          code: "taskNotFound",
          message: "Unknown task (mock)",
        })
        continue
      }
      const result = resultOf(id, entry)
      data.push(...((result.data as unknown[]) ?? []))
      errors.push(...((result.errors as unknown[]) ?? []))
    } else if (task.taskType === "mediaStorage") {
      const mediaUUID = randomUUID()
      const raw = String(task.media ?? "")
      const base64 = raw.includes(",") ? raw.slice(raw.indexOf(",") + 1) : raw
      media.set(mediaUUID, Buffer.from(base64, "base64"))
      data.push({
        taskType: "mediaStorage",
        taskUUID: id,
        mediaUUID,
        mediaURL: `${BASE}/media/${mediaUUID}`,
      })
    } else {
      errors.push({
        taskUUID: id,
        code: "unsupportedTaskType",
        message: `Mock has no ${String(task.taskType)}`,
      })
    }
  }
  json(res, 200, { data, ...(errors.length ? { errors } : {}) })
})

server.listen(PORT, () =>
  console.log(
    `[mock-runware] listening on ${BASE} (${videos.length} sample videos)`
  )
)
