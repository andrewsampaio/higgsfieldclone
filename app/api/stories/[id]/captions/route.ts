import { requireUser } from "@/lib/auth/session"
import { NotFoundError } from "@/lib/errors"
import { errorResponse } from "@/lib/http"
import {
  captionLines,
  fileSlug,
  playedShots,
  sequenceCues,
  shotCues,
  toSrt,
} from "@/lib/stories/captions"
import { getStory } from "@/lib/stories/stories"

/**
 * GET /api/stories/:id/captions[?shot=<id>]: SubRip captions for one shot,
 * or for the shots the story plays, one after another (spec 9.5).
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireUser()
    const { id } = await params
    const detail = await getStory(user.objectId, id)
    const shotId = new URL(request.url).searchParams.get("shot")
    const base = fileSlug(detail.story.title)
    let srt: string
    let name: string
    if (shotId) {
      const shot = detail.shots.find((item) => item.id === shotId)
      if (!shot) throw new NotFoundError("Shot not found.")
      srt = toSrt(shotCues(captionLines(shot.lines)))
      name = `${base}-shot-${String(shot.order + 1).padStart(2, "0")}.srt`
    } else {
      srt = toSrt(
        sequenceCues(
          playedShots(detail.shots).map((shot) => ({
            durationSec: shot.durationSec,
            lines: captionLines(shot.lines),
          }))
        )
      )
      name = `${base}.srt`
    }
    return new Response(srt, {
      headers: {
        "Content-Type": "application/x-subrip; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (caught) {
    return errorResponse(caught)
  }
}
