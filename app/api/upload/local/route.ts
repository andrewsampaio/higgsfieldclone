import { errorResponse, json } from "@/lib/http"
import { receiveLocalUpload } from "@/lib/uploads"

export const runtime = "nodejs"

/**
 * Development only: the PUT target of a local upload ticket (no R2). The
 * signed query string is the authority; the browser sends no cookie.
 */
export async function PUT(request: Request) {
  try {
    await receiveLocalUpload(request)
    return json({ ok: true })
  } catch (caught) {
    return errorResponse(caught)
  }
}
