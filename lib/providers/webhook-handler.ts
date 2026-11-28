import "server-only"

import { after } from "next/server"
import { ObjectId } from "mongodb"

import { isDuplicateKey } from "@/lib/billing/ledger"
import { collections } from "@/lib/db/collections"
import { webhookConfig } from "@/lib/env"
import { finalizeGeneration } from "@/lib/generations/finalize"
import { json } from "@/lib/http"
import { provider } from "@/lib/providers"

import type { ProviderId } from "./types"
import { verifyWebhookToken } from "./webhook"

/**
 * Completion webhook for any provider. The URL carries the generation id and
 * an HMAC token; the payload itself is never trusted — finalizeGeneration
 * re-fetches the status. Replies fast (< 10 s) and does the copy work after
 * the response.
 */
export async function handleProviderWebhook(
  id: ProviderId,
  request: Request
): Promise<Response> {
  const url = new URL(request.url)
  const gid = url.searchParams.get("gid") ?? ""
  const token = url.searchParams.get("t") ?? ""
  const { secret } = webhookConfig()
  if (!secret || !verifyWebhookToken(gid, token, secret))
    return json({ error: "Invalid webhook token" }, 401)

  const envelope = provider(id).parseWebhook(
    await request.json().catch(() => null)
  )
  if (!envelope) return json({ error: "Invalid webhook envelope" }, 400)
  const { requestId, status } = envelope

  const { generations, providerWebhookEvents } = await collections()
  const generationId = new ObjectId(gid)
  let duplicate = false
  try {
    await providerWebhookEvents.insertOne({
      _id: new ObjectId(),
      provider: id,
      requestId,
      status,
      generationId,
      receivedAt: new Date(),
    })
  } catch (error) {
    if (!isDuplicateKey(error)) throw error
    duplicate = true
  }

  const gen = await generations.findOne({ _id: generationId })
  if (!gen) return json({ ok: true, ignored: "unknown generation" })
  if ((gen.provider ?? "higgsfield") !== id)
    return json({ ok: true, ignored: "provider mismatch" })
  if (gen.providerRequestId && gen.providerRequestId !== requestId)
    return json({ ok: true, ignored: "request mismatch" })

  if (!gen.providerRequestId) {
    // The submit response never arrived (ambiguous); adopt the request now.
    await generations.updateOne(
      { _id: gen._id, providerRequestId: { $exists: false } },
      { $set: { providerRequestId: requestId, updatedAt: new Date() } }
    )
  }
  if (
    status === "completed" &&
    gen.status === "failed" &&
    (gen.errorKind === "submit" || gen.errorKind === "timeout")
  ) {
    // Late success for a run we already refunded: deliver it anyway.
    console.warn(
      `[webhook] late delivery for ${gid}; delivering without re-charging`
    )
    await generations.updateOne(
      { _id: gen._id, status: "failed" },
      {
        $set: {
          status: "in_progress",
          providerRequestId: requestId,
          updatedAt: new Date(),
        },
        $unset: { error: "", errorKind: "", finishedAt: "" },
      }
    )
  }

  if (!duplicate || gen.status !== "completed")
    after(async () => {
      try {
        await finalizeGeneration(gen._id)
      } catch (error) {
        // The reconciler retries anything left in flight.
        console.error(`[webhook] finalize failed for ${gid}`, error)
      }
    })
  return json({ ok: true })
}
