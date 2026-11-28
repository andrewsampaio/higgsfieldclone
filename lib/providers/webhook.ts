import "server-only"

import { createHmac, timingSafeEqual } from "node:crypto"

import { webhookConfig } from "@/lib/env"

import type { ProviderId } from "./types"

/**
 * Not every provider signs its webhooks, so each webhook URL carries the
 * generation id and an HMAC of it; the handler recomputes and compares in
 * constant time, then re-fetches the status instead of trusting the payload.
 */
export function webhookToken(generationId: string, secret: string): string {
  return createHmac("sha256", secret).update(generationId).digest("hex")
}

export function verifyWebhookToken(
  generationId: string,
  token: string,
  secret: string
): boolean {
  if (!/^[a-f0-9]{24}$/.test(generationId) || !/^[a-f0-9]{64}$/.test(token))
    return false
  const expected = Buffer.from(webhookToken(generationId, secret), "hex")
  const given = Buffer.from(token, "hex")
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** Full webhook URL for a generation, or undefined when webhooks are off. */
export function webhookUrlFor(
  provider: ProviderId,
  generationId: string
): string | undefined {
  const { baseUrl, secret } = webhookConfig()
  if (!baseUrl || !secret) return undefined
  const url = new URL(`/api/webhooks/${provider}`, baseUrl)
  url.searchParams.set("gid", generationId)
  url.searchParams.set("t", webhookToken(generationId, secret))
  return url.toString()
}
