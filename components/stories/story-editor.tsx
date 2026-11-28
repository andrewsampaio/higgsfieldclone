"use client"

import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from "lucide-react"

import {
  addShotAction,
  deleteShotAction,
  getStoryAction,
  reorderShotsAction,
  updateStoryAction,
} from "@/app/actions/stories"
import { SequencePreview } from "@/components/stories/sequence-preview"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type {
  CharacterView,
  SetView,
  ShotView,
  StoryDetailView,
  StoryView,
} from "@/lib/stories/view"
import { uploadToLibraryItem, useUploads } from "@/lib/studio/uploads"
import type { VoiceView } from "@/lib/voice/voices"
import { cn } from "@/lib/utils"

import { CastPanel } from "./cast-panel"
import { ShotPanel } from "./shot-panel"

/**
 * The story editor: shots in order on the left, the selected shot in the
 * middle, the cast and sets on the right. Everything saves through server
 * actions; the server assembles what each shot sends to the model.
 */
export function StoryEditor({
  initial,
  allCharacters,
  allSets,
  allVoices,
}: {
  initial: StoryDetailView
  allCharacters: CharacterView[]
  allSets: SetView[]
  allVoices: VoiceView[]
}) {
  const [story, setStory] = useState<StoryView>(initial.story)
  const [shots, setShots] = useState<ShotView[]>(initial.shots)
  const [characters, setCharacters] = useState(allCharacters)
  const [sets, setSets] = useState(allSets)
  const [voices, setVoices] = useState(allVoices)
  const [selectedId, setSelectedId] = useState<string | null>(
    initial.shots[0]?.id ?? null
  )
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState(initial.story.title)

  const uploads = useUploads((state) => state.uploads)
  const loadUploads = useUploads((state) => state.load)
  useEffect(() => {
    void loadUploads()
  }, [loadUploads])
  const library = useMemo(() => uploads.map(uploadToLibraryItem), [uploads])

  const selectedIndex = shots.findIndex((shot) => shot.id === selectedId)
  const selected = shots[selectedIndex]
  const totalSeconds = shots.reduce((sum, shot) => sum + shot.durationSec, 0)

  const fail = (message: string) => setError(message)

  const saveStory = async (input: Record<string, unknown>) => {
    setError(null)
    const result = await updateStoryAction(story.id, input)
    if (!result.ok) return fail(result.error)
    setStory(result.data)
  }

  // One add at a time, and from the current list: a second add that lands
  // late must neither drop a shot nor steal the selection.
  const addShot = async () => {
    if (adding) return
    setAdding(true)
    setError(null)
    const result = await addShotAction(story.id, {
      characterIds: selected?.characterIds ?? [],
      ...(selected?.setId ? { setId: selected.setId } : {}),
    }).finally(() => setAdding(false))
    if (!result.ok) return fail(result.error)
    setShots((current) => [...current, result.data])
    setSelectedId(result.data.id)
  }

  const move = async (index: number, by: -1 | 1) => {
    const order = shots.map((shot) => shot.id)
    const [moved] = order.splice(index, 1)
    order.splice(index + by, 0, moved!)
    setError(null)
    const result = await reorderShotsAction(story.id, order)
    if (!result.ok) return fail(result.error)
    setShots(result.data)
  }

  const remove = async (shot: ShotView) => {
    setError(null)
    const result = await deleteShotAction(shot.id)
    if (!result.ok) return fail(result.error)
    const rest = shots
      .filter((item) => item.id !== shot.id)
      .map((item, order) => ({
        ...item,
        order,
        // The continuous shot after a removed one goes stale on the server too.
        stale:
          item.stale ||
          (item.order === shot.order + 1 && item.transition === "continuous"),
      }))
    setShots(rest)
    setSelectedId(rest[Math.min(shot.order, rest.length - 1)]?.id ?? null)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-white/5 px-4 py-3">
        <Link
          href="/stories"
          className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> Stories
        </Link>
        <Input
          aria-label="Story title"
          value={title}
          maxLength={120}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() =>
            title.trim() && title !== story.title && saveStory({ title })
          }
          className="max-w-sm"
        />
        <select
          aria-label="Aspect ratio"
          value={story.aspectRatio}
          onChange={(e) => saveStory({ aspectRatio: e.target.value })}
          className="h-9 rounded-lg border border-hairline bg-surface px-2 text-sm"
        >
          <option value="9:16">9:16 vertical</option>
          <option value="16:9">16:9 horizontal</option>
          <option value="1:1">1:1 square</option>
        </select>
        <span className="ml-auto font-mono text-xs text-muted-foreground">
          {shots.length} shots · {totalSeconds} s
        </span>
        <SequencePreview storyId={story.id} />
        <a
          href={`/api/stories/${story.id}/captions`}
          download
          className={buttonVariants({ size: "sm", variant: "ghost" })}
        >
          Captions (.srt)
        </a>
        <a
          href={`/api/stories/${story.id}/export`}
          download
          className={buttonVariants({ size: "sm", variant: "secondary" })}
        >
          Export (.zip)
        </a>
      </header>

      {error ? (
        <p
          role="alert"
          className="mx-4 mt-3 rounded-xl bg-[#ff005b]/10 p-3 text-xs text-[#ff8fb3]"
        >
          {error}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 lg:flex-row lg:overflow-hidden">
        <nav
          aria-label="Shots"
          className="flex shrink-0 flex-col gap-2 lg:w-64 lg:overflow-y-auto"
        >
          <ol className="flex flex-col gap-2">
            {shots.map((shot, index) => (
              <li key={shot.id}>
                <div
                  className={cn(
                    "flex gap-2 rounded-xl p-2 transition-colors",
                    shot.id === selectedId
                      ? "bg-raised"
                      : "bg-surface hover:bg-raised"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedId(shot.id)}
                    className="flex min-w-0 flex-1 gap-2 text-left"
                    aria-current={shot.id === selectedId ? "true" : undefined}
                  >
                    {shot.lastFrameUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- user media
                      <img
                        src={shot.lastFrameUrl}
                        alt=""
                        className="h-14 w-10 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-md bg-panel font-mono text-xs text-muted-foreground">
                        {index + 1}
                      </div>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-mono text-[11px] text-muted-foreground">
                        Shot {index + 1} · {shot.durationSec} s ·{" "}
                        {shot.transition === "continuous" && index > 0
                          ? "continues"
                          : "cut"}
                      </span>
                      <span className="line-clamp-2 text-xs">
                        {shot.action || "No action yet"}
                      </span>
                      {shot.stale ? (
                        <span className="mt-1 inline-block rounded bg-[#f3c977]/15 px-1.5 text-[10px] text-[#f3c977]">
                          Outdated
                        </span>
                      ) : null}
                    </span>
                  </button>
                  <div className="flex flex-col">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move shot ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Move shot ${index + 1} down`}
                      disabled={index === shots.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`Delete shot ${index + 1}`}
                      onClick={() => remove(shot)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <Button variant="secondary" disabled={adding} onClick={addShot}>
            <Plus /> Add shot
          </Button>
        </nav>

        <section
          aria-label="Shot"
          className="min-w-0 flex-1 rounded-[20px] border border-hairline bg-panel p-4 lg:overflow-y-auto"
        >
          {selected ? (
            <>
              <h2 className="font-display mb-3 text-lg">
                Shot {selectedIndex + 1}
              </h2>
              <ShotPanel
                key={selected.id}
                story={story}
                shot={selected}
                {...(selectedIndex > 0
                  ? { previous: shots[selectedIndex - 1] }
                  : {})}
                characters={characters}
                sets={sets}
                library={library}
                onShotChange={(next) =>
                  setShots((current) =>
                    current.map((shot) => (shot.id === next.id ? next : shot))
                  )
                }
                onShotsChange={setShots}
              />
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
              <p>Start with the first shot of your story.</p>
              <Button disabled={adding} onClick={addShot}>
                <Plus /> Add the first shot
              </Button>
            </div>
          )}
        </section>

        <aside
          aria-label="Cast and sets"
          className="shrink-0 lg:w-72 lg:overflow-y-auto"
        >
          <CastPanel
            characters={characters}
            sets={sets}
            voices={voices}
            castIds={story.characterIds}
            setIds={story.setIds}
            library={library}
            onCharactersChange={setCharacters}
            onSetsChange={setSets}
            onVoicesChange={setVoices}
            onVoiceAssigned={async () => {
              const result = await getStoryAction(story.id)
              if (result.ok) setShots(result.data.shots)
            }}
            onCastChange={saveStory}
          />
        </aside>
      </div>
    </div>
  )
}
