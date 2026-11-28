import "server-only"

import { asRecord } from "../errors"
import { PLATFORM_TERMINAL, type GenerationProvider } from "../types"

import { higgsfield } from "./client"

const REQUEST_ID = /^[a-f0-9-]{8,64}$/i

/** Higgsfield behind the provider interface. The client is resolved per call so tests can swap it. */
export const higgsfieldProvider: GenerationProvider = {
  id: "higgsfield",
  submit: (request, { webhookUrl }) =>
    higgsfield().submit(request.path, request.body, webhookUrl),
  status: (requestId) => higgsfield().status(requestId),
  cancel: (requestId) => higgsfield().cancel(requestId),
  estimate: (request) => higgsfield().estimate(request.path, request.body),
  createUpload: (contentType) => higgsfield().createUpload(contentType),
  /** docs: how-to/webhooks — `{request_id, status}` with a terminal status. */
  parseWebhook(payload) {
    const envelope = asRecord(payload)
    const requestId = envelope.request_id
    const status = envelope.status
    if (
      typeof requestId !== "string" ||
      !REQUEST_ID.test(requestId) ||
      typeof status !== "string" ||
      !PLATFORM_TERMINAL.has(status)
    )
      return null
    return { requestId, status }
  },
}
