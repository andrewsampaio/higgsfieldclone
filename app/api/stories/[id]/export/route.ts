import { requireUser } from "@/lib/auth/session"
import { errorResponse } from "@/lib/http"
import { enforceRateLimit, LIMITS } from "@/lib/rate-limit"
import { storyExport } from "@/lib/stories/sequence"

export const runtime = "nodejs"

/**
 * GET /api/stories/:id/export: a .zip of the story as it plays (spec 10):
 * numbered takes, each line's audio, captions and story.json.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser()
    await enforceRateLimit(
      `export:${user.id}`,
      LIMITS.exportPerUser.limit,
      LIMITS.exportPerUser.window
    )
    const { id } = await params
    const { name, stream } = await storyExport(user.objectId, id)
    return new Response(stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (caught) {
    return errorResponse(caught)
  }
}
