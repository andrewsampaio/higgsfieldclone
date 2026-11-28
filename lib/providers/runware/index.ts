import "server-only"

import { randomUUID } from "node:crypto"

import { asRecord } from "../errors"
import type {
  GenerationProvider,
  PlatformArtifact,
  RequestStatus,
} from "../types"

import { runware, type RunwareReply } from "./client"
import { uuidV5 } from "./uuid"

/**
 * Runware behind the provider interface. Facts from
 * https://runware.ai/docs/models/bytedance-seedance-2-5 and
 * https://runware.ai/docs/models-api/task-polling (read 2026-11-28). Not yet
 * checked against the live API (spec P0): the error codes for moderation and
 * for an unknown task, and the webhook body's exact shape.
 */

/** Media keys inside `inputs` that hold URLs Runware must fetch. */
const MEDIA_INPUTS = [
  "frameImages",
  "referenceImages",
  "referenceVideos",
  "referenceAudios",
  "video",
]

const LOCAL_URL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//

/** Our pricing-only fields start with "_" and never reach Runware. */
function sendable(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => !key.startsWith("_"))
  )
}

/**
 * Runware can't fetch localhost: upload such media first and use the
 * returned mediaUUID. Only needed when the API is remote and media is local
 * (development without R2).
 */
async function hostLocalMedia(
  body: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const client = runware()
  const inputs = asRecord(body.inputs)
  if (client.isLocal() || !Object.keys(inputs).length) return body
  const host = async (url: unknown): Promise<unknown> => {
    if (typeof url !== "string" || !LOCAL_URL.test(url)) return url
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
    if (!response.ok)
      throw new Error(`Could not read ${url} (${response.status})`)
    const type =
      response.headers.get("content-type") ?? "application/octet-stream"
    const data = Buffer.from(await response.arrayBuffer()).toString("base64")
    return client.uploadMedia(`data:${type};base64,${data}`, randomUUID())
  }
  const hosted: Record<string, unknown> = { ...inputs }
  for (const key of MEDIA_INPUTS) {
    const value = inputs[key]
    if (Array.isArray(value))
      hosted[key] = await Promise.all(
        value.map(async (item) =>
          item && typeof item === "object"
            ? { ...asRecord(item), image: await host(asRecord(item).image) }
            : host(item)
        )
      )
    else if (value !== undefined) hosted[key] = await host(value)
  }
  return { ...body, inputs: hosted }
}

const MODERATION = /safety|moderat|nsfw|content.?(block|flag|polic)/i
const NOT_FOUND = /not.?found|unknown.?task|no.?task/i

/** getResponse reply → our status vocabulary. */
export function mapRunwareReply(
  taskUUID: string,
  reply: RunwareReply
): RequestStatus {
  const error =
    reply.errors.find((entry) => entry.taskUUID === taskUUID) ??
    reply.errors.find((entry) => entry.taskUUID === undefined)
  if (error) {
    const code = String(error.code ?? "")
    const message = typeof error.message === "string" ? error.message : code
    const status = NOT_FOUND.test(code)
      ? "not_found"
      : MODERATION.test(code) || MODERATION.test(message)
        ? "nsfw"
        : "failed"
    return {
      status,
      requestId: taskUUID,
      artifacts: [],
      ...(message ? { error: message } : {}),
    }
  }
  const item = reply.data.find(
    (entry) => entry.taskUUID === taskUUID && entry.taskType !== "getResponse"
  )
  // Accepted but not picked up yet.
  if (!item) return { status: "queued", requestId: taskUUID, artifacts: [] }
  const outputs = asRecord(item.outputs)
  const cost = Number(item.cost)
  const draftId = outputs.draftId ?? item.draftId
  const meta = {
    ...(Number.isFinite(cost) && cost > 0 ? { costUsd: cost } : {}),
    ...(typeof draftId === "string" ? { draftId } : {}),
  }
  const artifacts: PlatformArtifact[] =
    typeof item.videoURL === "string"
      ? [{ kind: "video", url: item.videoURL, contentType: "video/mp4" }]
      : []
  const status =
    item.status === "success"
      ? "completed"
      : item.status === "error"
        ? "failed"
        : "in_progress"
  return {
    status,
    requestId: taskUUID,
    artifacts,
    ...(Object.keys(meta).length ? { meta } : {}),
  }
}

export const runwareProvider: GenerationProvider = {
  id: "runware",
  requestIdFor: (generationId) => uuidV5(generationId),
  async submit(request, { generationId, webhookUrl }) {
    const taskUUID = uuidV5(generationId)
    const body = await hostLocalMedia(sendable(request.body))
    await runware().submit({
      ...body,
      taskType: "videoInference",
      taskUUID,
      deliveryMethod: "async",
      includeCost: true,
      ...(webhookUrl ? { webhookURL: webhookUrl } : {}),
    })
    return { status: "queued", requestId: taskUUID }
  },
  async status(requestId) {
    return mapRunwareReply(requestId, await runware().getResponse(requestId))
  },
  /** docs: models-api/webhooks — the complete task response, per task. */
  parseWebhook(payload) {
    const record = asRecord(payload)
    const item = Array.isArray(record.data)
      ? asRecord(record.data[0])
      : Array.isArray(record.errors)
        ? asRecord(record.errors[0])
        : record
    const taskUUID = item.taskUUID
    if (typeof taskUUID !== "string" || !/^[a-f0-9-]{36}$/i.test(taskUUID))
      return null
    const status =
      item.status === "success"
        ? "completed"
        : item.status === "error" || Array.isArray(record.errors)
          ? "failed"
          : undefined
    return status ? { requestId: taskUUID, status } : null
  },
}
