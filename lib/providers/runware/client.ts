import "server-only"

import { env } from "@/lib/env"

import {
  AmbiguousSubmitError,
  asRecord,
  PlatformError,
  PlatformNotConfiguredError,
} from "../errors"

/**
 * Thin client for the Runware task API (https://runware.ai/docs): one
 * endpoint, a JSON array of tasks, `Authorization: Bearer`. Responses carry
 * `data` (results) and `errors` (per-task failures).
 *
 * Submits are never retried after the body may have reached Runware: the
 * API does not deduplicate taskUUIDs, so a resend is a second paid run.
 */

export type RunwareTask = Record<string, unknown> & {
  taskType: string
  taskUUID: string
}
export type RunwareReply = {
  data: Record<string, unknown>[]
  errors: Record<string, unknown>[]
}

export type RunwareClientOptions = {
  apiKey: string
  baseUrl: string
  fetch?: typeof fetch
  timeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Requests in flight per instance (docs recommend 2–4). */
  concurrency?: number
}

const SAFE_RETRY = new Set([429, 500, 502, 503, 504])
/** Answers that prove Runware created nothing, so a submit may be resent. */
const SUBMIT_RETRY = new Set([429, 503])

export function createRunwareClient(options: RunwareClientOptions) {
  const baseUrl = options.baseUrl.replace(/\/$/, "")
  const fetchImpl = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const sleep =
    options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const limit = options.concurrency ?? 4
  let active = 0
  const waiting: (() => void)[] = []

  async function slot<T>(work: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((r) => waiting.push(r))
    active++
    try {
      return await work()
    } finally {
      active--
      waiting.shift()?.()
    }
  }

  async function once(
    tasks: RunwareTask[]
  ): Promise<{ status: number; reply: RunwareReply; retryAfter?: number }> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(tasks),
        signal: controller.signal,
        cache: "no-store",
      })
      const text = await response.text()
      let payload: unknown = null
      try {
        payload = text ? JSON.parse(text) : null
      } catch {
        payload = text
      }
      const record = asRecord(payload)
      const header = Number(response.headers.get("retry-after"))
      return {
        status: response.status,
        reply: {
          data: Array.isArray(record.data) ? record.data.map(asRecord) : [],
          errors: Array.isArray(record.errors)
            ? record.errors.map(asRecord)
            : [],
        },
        ...(Number.isFinite(header) && header > 0
          ? { retryAfter: header }
          : {}),
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async function send(
    tasks: RunwareTask[],
    retryable: Set<number>,
    retryNetwork: boolean,
    attempts = 3
  ): Promise<RunwareReply> {
    let lastError: unknown
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const result = await slot(() => once(tasks))
        if (result.status >= 200 && result.status < 300) return result.reply
        const first = result.reply.errors[0] ?? {}
        const error = new PlatformError(result.status, {
          detail: typeof first.message === "string" ? first.message : undefined,
          code: first.code,
        })
        if (!retryable.has(result.status)) throw error
        lastError = error
        await sleep(
          (result.retryAfter ?? 0) * 1000 || Math.random() * 400 * 2 ** attempt
        )
      } catch (caught) {
        if (caught instanceof PlatformError) throw caught
        if (!retryNetwork) throw new AmbiguousSubmitError(caught)
        lastError = caught
        await sleep(Math.random() * 400 * 2 ** attempt)
      }
    }
    throw lastError
  }

  /** The reply's error for a task, if any. */
  function taskError(reply: RunwareReply, taskUUID: string) {
    return (
      reply.errors.find((error) => error.taskUUID === taskUUID) ??
      reply.errors.find((error) => error.taskUUID === undefined)
    )
  }

  return {
    /** Queue an async task; throws PlatformError when Runware rejects it. */
    async submit(task: RunwareTask): Promise<void> {
      try {
        const reply = await send([task], SUBMIT_RETRY, false)
        const error = taskError(reply, task.taskUUID)
        if (error)
          throw new PlatformError(400, {
            detail: error.message,
            code: error.code,
          })
      } catch (caught) {
        // A gateway error after the body was sent is as ambiguous as a timeout.
        if (
          caught instanceof PlatformError &&
          (caught.status === 502 || caught.status === 504)
        )
          throw new AmbiguousSubmitError(caught)
        throw caught
      }
    },

    /** Current state of a task (getResponse). */
    async getResponse(taskUUID: string): Promise<RunwareReply> {
      return send([{ taskType: "getResponse", taskUUID }], SAFE_RETRY, true)
    },

    /** Store media (URL, data URI or base64) and return its mediaUUID. */
    async uploadMedia(media: string, taskUUID: string): Promise<string> {
      const reply = await send(
        [{ taskType: "mediaStorage", taskUUID, operation: "upload", media }],
        SAFE_RETRY,
        true
      )
      const error = taskError(reply, taskUUID)
      if (error)
        throw new PlatformError(400, {
          detail: error.message,
          code: error.code,
        })
      const item = reply.data.find((entry) => entry.taskUUID === taskUUID)
      const id = item?.mediaUUID
      if (typeof id !== "string")
        throw new PlatformError(502, { detail: "Upload returned no mediaUUID" })
      return id
    },

    /** True when the API is on this machine (the mock), which can read localhost URLs. */
    isLocal(): boolean {
      return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(baseUrl)
    },
  }
}

export type RunwareClient = ReturnType<typeof createRunwareClient>

let shared: RunwareClient | undefined

export function runware(): RunwareClient {
  if (shared) return shared
  const value = env()
  if (!value.RUNWARE_API_KEY)
    throw new PlatformNotConfiguredError("RUNWARE_API_KEY")
  shared = createRunwareClient({
    apiKey: value.RUNWARE_API_KEY,
    baseUrl: value.RUNWARE_API_BASE_URL,
  })
  return shared
}

/** Tests inject a client backed by a fake fetch. */
export function setRunwareClientForTests(client?: RunwareClient): void {
  shared = client
}
