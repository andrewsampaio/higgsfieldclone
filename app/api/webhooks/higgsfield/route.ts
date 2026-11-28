import { handleProviderWebhook } from "@/lib/providers/webhook-handler"

export const runtime = "nodejs"

/** Higgsfield completion webhook (docs: how-to/webhooks). */
export function POST(request: Request) {
  return handleProviderWebhook("higgsfield", request)
}
