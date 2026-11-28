import type { Metadata } from "next"
import { redirect } from "next/navigation"

import { StoriesList } from "@/components/stories/stories-list"
import { currentUser } from "@/lib/auth/session"
import { listStories } from "@/lib/stories/stories"

export const metadata: Metadata = { title: "Stories" }

export default async function StoriesPage() {
  const user = await currentUser()
  if (!user) redirect("/login?callbackUrl=/stories")
  return <StoriesList initial={await listStories(user.objectId)} />
}
