import { handleProviderWebhook } from "@/lib/providers/webhook-handler"

export const runtime = "nodejs"

/** Runware task webhook (docs: models-api/webhooks). Unsigned; the URL carries our token. */
export function POST(request: Request) {
  return handleProviderWebhook("runware", request)
}
