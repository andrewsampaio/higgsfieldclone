"use client"

import { useState } from "react"
import type { FormEvent } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Clapperboard, Loader2, Trash2 } from "lucide-react"

import { createStoryAction, deleteStoryAction } from "@/app/actions/stories"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { StoryView } from "@/lib/stories/view"

/** The user's stories and a form to start one. */
export function StoriesList({ initial }: { initial: StoryView[] }) {
  const router = useRouter()
  const [stories, setStories] = useState(initial)
  const [title, setTitle] = useState("")
  const [aspectRatio, setAspectRatio] = useState("9:16")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await createStoryAction({ title, aspectRatio })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    router.push(`/stories/${result.data.id}`)
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 overflow-y-auto p-6">
      <div>
        <h1 className="font-display text-2xl">Stories</h1>
        <p className="text-sm text-muted-foreground">
          Shots with the same characters, one after another, each starting where
          the last one ended.
        </p>
      </div>

      <form
        onSubmit={create}
        className="flex flex-wrap items-end gap-2 rounded-2xl bg-panel p-4"
      >
        <label className="flex min-w-60 flex-1 flex-col gap-1 text-xs text-muted-foreground">
          Title
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="A full week at the practice"
            maxLength={120}
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Format
          <select
            value={aspectRatio}
            onChange={(e) => setAspectRatio(e.target.value)}
            className="h-9 rounded-lg border border-hairline bg-surface px-2 text-sm text-foreground"
          >
            <option value="9:16">9:16 vertical</option>
            <option value="16:9">16:9 horizontal</option>
            <option value="1:1">1:1 square</option>
          </select>
        </label>
        <Button type="submit" disabled={busy || !title.trim()}>
          {busy ? <Loader2 className="animate-spin" /> : null} New story
        </Button>
        {error ? (
          <p className="w-full text-xs text-[#ff8fb3]">{error}</p>
        ) : null}
      </form>

      {stories.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
          <Clapperboard className="size-8" />
          No stories yet.
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {stories.map((story) => (
            <li
              key={story.id}
              className="flex items-center gap-3 rounded-xl bg-surface p-3"
            >
              <Link href={`/stories/${story.id}`} className="min-w-0 flex-1">
                <span className="block truncate text-sm">{story.title}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {story.aspectRatio} · {story.shotCount} shots
                </span>
              </Link>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Delete ${story.title}`}
                onClick={async () => {
                  const result = await deleteStoryAction(story.id)
                  if (!result.ok) return setError(result.error)
                  setStories(stories.filter((item) => item.id !== story.id))
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
