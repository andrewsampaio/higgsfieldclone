import type { PlatformRequest, ProviderId } from "@/generation/catalog/types"
import type { UploadTicket } from "@/generation/upload-contract"

export type { PlatformRequest, ProviderId, UploadTicket }

/** Normalized request statuses (the Higgsfield vocabulary, docs: concepts/requests). */
export type PlatformStatus =
  "queued" | "in_progress" | "completed" | "failed" | "nsfw" | "canceled"

export const PLATFORM_TERMINAL: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "nsfw",
  "canceled",
])

export type QueuedRequest = {
  status: string
  requestId: string
}

export type PlatformArtifact = {
  kind: "image" | "video" | "audio" | "file"
  url: string
  contentType?: string
}

export type RequestStatus = {
  status: string
  requestId: string
  artifacts: PlatformArtifact[]
  error?: string
}

export type Estimate = { credits: number; usd: number }

/** What a webhook body says, before finalize re-fetches the status. */
export type WebhookEnvelope = { requestId: string; status: string }

/**
 * One generation provider. Everything outside `lib/providers` talks to
 * providers through this interface, never to a provider's client.
 *
 * Submits are not retried after an ambiguous failure: the implementation
 * throws AmbiguousSubmitError and the reconciler resolves the generation.
 */
export interface GenerationProvider {
  readonly id: ProviderId
  submit(request: PlatformRequest, webhookUrl?: string): Promise<QueuedRequest>
  status(requestId: string): Promise<RequestStatus>
  /** Absent when the provider cannot cancel; timeouts then only refund. */
  cancel?(requestId: string): Promise<void>
  /** Live cost of a request, for the price guard. */
  estimate?(request: PlatformRequest): Promise<Estimate>
  /** A signed URL the browser uploads a reference file to. */
  createUpload?(contentType: string): Promise<UploadTicket>
  /** The request id and terminal status in a webhook body, or null when it isn't one. */
  parseWebhook(payload: unknown): WebhookEnvelope | null
}
