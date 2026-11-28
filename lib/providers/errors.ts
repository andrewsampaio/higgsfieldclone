import "server-only"

import type { ProviderId } from "./types"

/** A provider answered with an error status. */
export class PlatformError extends Error {
  readonly status: number
  readonly body: unknown
  readonly correlationId?: string

  constructor(status: number, body: unknown, correlationId?: string) {
    super(messageFromBody(status, body))
    this.name = "PlatformError"
    this.status = status
    this.body = body
    this.correlationId = correlationId
  }
}

/** The request may or may not have reached the provider (timeout, network, 502/504). */
export class AmbiguousSubmitError extends Error {
  constructor(readonly cause: unknown) {
    super("The platform did not confirm the submission.")
    this.name = "AmbiguousSubmitError"
  }
}

export class PlatformNotConfiguredError extends Error {
  constructor(variable: string) {
    super(`${variable} is not set, so generation is disabled.`)
    this.name = "PlatformNotConfiguredError"
  }
}

const OPERATOR_NAMES: Record<ProviderId, { name: string; key: string }> = {
  higgsfield: { name: "Higgsfield", key: "HF_CREDENTIALS" },
  runware: { name: "Runware", key: "RUNWARE_API_KEY" },
  elevenlabs: { name: "ElevenLabs", key: "ELEVENLABS_API_KEY" },
}

/**
 * Provider errors → plain messages for the prompt dock
 * (https://docs.higgsfield.ai/docs/concepts/errors). Operator problems
 * (bad key, provider balance) are logged loudly but shown generically.
 */
export function describePlatformError(
  provider: ProviderId,
  error: unknown
): {
  message: string
  operatorAlert?: string
} {
  if (!(error instanceof PlatformError))
    return {
      message: "Something went wrong starting this generation. Try again.",
    }
  const { name, key } = OPERATOR_NAMES[provider]
  const detail = error.message
  switch (error.status) {
    case 400:
      if (/concurren/i.test(detail))
        return {
          message:
            "Our studio is at capacity right now. Try again in a minute — your credits were refunded.",
          operatorAlert: `${name} concurrency limit reached: ${detail}`,
        }
      return { message: `The model rejected this request: ${trim(detail)}` }
    case 401:
      return {
        message:
          "Generation is temporarily unavailable. Please try again soon.",
        operatorAlert: `${name} rejected ${key} (401).`,
      }
    case 403:
      return {
        message:
          "Generation is temporarily unavailable. Please try again soon.",
        operatorAlert: `${name} account is out of credits (403). Top up the platform balance.`,
      }
    case 404:
      return {
        message: "This model isn't available right now. Pick another model.",
      }
    case 422:
      return { message: `Some settings weren't accepted: ${trim(detail)}` }
    case 423:
      return { message: "This model is temporarily paused. Try another model." }
    case 429:
      return { message: "The studio is busy. Try again in a moment." }
    case 503:
      return {
        message: "This model is warming up. Try again in a few minutes.",
      }
    default:
      return {
        message: "The model service had a problem. Try again in a moment.",
      }
  }
}

function trim(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim()
  return clean.length > 180 ? `${clean.slice(0, 177)}…` : clean
}

/** Terminal failure text → the message we store on the tile. */
export function describeTerminal(status: string, error?: string): string {
  if (status === "nsfw") return "Blocked by content filter. Credits refunded."
  if (status === "canceled") return "Canceled. Credits refunded."
  const reason = error ? trim(error) : "The generation failed"
  return `${reason.replace(/\.$/, "")}. Credits refunded.`
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function messageFromBody(status: number, body: unknown): string {
  const detail = asRecord(body).detail
  if (typeof detail === "string" && detail) return detail
  if (Array.isArray(detail) && detail.length) {
    const first = asRecord(detail[0])
    if (typeof first.msg === "string") return first.msg
  }
  return `Platform request failed (${status})`
}
