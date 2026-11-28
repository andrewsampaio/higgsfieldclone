import type { Metadata } from "next"
import { notFound, redirect } from "next/navigation"

import { StoryEditor } from "@/components/stories/story-editor"
import { currentUser } from "@/lib/auth/session"
import { listCharacters, listSets } from "@/lib/stories/cast"
import { getStory } from "@/lib/stories/stories"
import { listVoices } from "@/lib/voice/voices"

export const metadata: Metadata = { title: "Story" }

export default async function StoryPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const user = await currentUser()
  const { id } = await params
  if (!user) redirect(`/login?callbackUrl=/stories/${id}`)
  // Someone else's (or a missing) story is simply "not found".
  const story = await getStory(user.objectId, id).catch(() => null)
  if (!story) notFound()
  const [characters, sets, voices] = await Promise.all([
    listCharacters(user.objectId),
    listSets(user.objectId),
    listVoices(user.objectId),
  ])
  return (
    <StoryEditor
      initial={story}
      allCharacters={characters}
      allSets={sets}
      allVoices={voices}
    />
  )
}
