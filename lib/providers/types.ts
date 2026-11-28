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
  /**
   * Work a synchronous provider still has to do. submit.ts runs it after
   * the response, then finalizes the generation.
   */
  run?: () => Promise<void>
}

export type PlatformArtifact = {
  kind: "image" | "video" | "audio" | "file"
  url: string
  contentType?: string
}

export type RequestStatus = {
  /** A PlatformStatus, or "not_found" when the provider has no such request. */
  status: string
  requestId: string
  artifacts: PlatformArtifact[]
  error?: string
  /** Provider facts worth keeping on the generation (real cost, draft id). */
  meta?: ProviderMeta
}

/** Stored on the generation as `providerMeta`. */
export type ProviderMeta = {
  /** What the provider actually charged, in USD. */
  costUsd?: number
  /** Id to finalize a draft with. */
  draftId?: string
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
  /**
   * The request id the provider will use, known before sending. When
   * present, it is stored first, so a lost reply is resolved by asking the
   * provider instead of refunding.
   */
  requestIdFor?(generationId: string): string
  submit(
    request: PlatformRequest,
    options: { generationId: string; webhookUrl?: string }
  ): Promise<QueuedRequest>
  status(requestId: string): Promise<RequestStatus>
  /** Absent when the provider cannot cancel; timeouts then only refund. */
  cancel?(requestId: string): Promise<void>
  /** Live cost of a request, for the price guard. */
  estimate?(request: PlatformRequest): Promise<Estimate>
  /** A signed URL the browser uploads a reference file to. */
  createUpload?(contentType: string): Promise<UploadTicket>
  /** The request id and terminal status in a webhook body, or null when it isn't one. */
  parseWebhook(payload: unknown): WebhookEnvelope | null
  /** What a finished speech output says, word by word, when the provider transcribed it. */
  transcript?(requestId: string): Promise<Transcript | null>
}

/** Words with their start and end in seconds from the start of the audio. */
export interface Transcript {
  text: string
  words: { text: string; start: number; end: number }[]
}
