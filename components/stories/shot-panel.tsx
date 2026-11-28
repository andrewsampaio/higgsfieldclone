"use client"

import { useEffect, useState } from "react"
import { Check, ImagePlus, Loader2, Plus, Trash2, X } from "lucide-react"

import { submitGenerationAction } from "@/app/actions/generations"
import {
  approveTakeAction,
  quoteShotAction,
  setShotMediaAction,
  shotTakesAction,
  updateShotAction,
} from "@/app/actions/stories"
import { announceBalanceChange } from "@/components/providers/app-providers"
import { AssetLibraryModal } from "@/components/studio/asset-library"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { isInFlight, type GenerationView } from "@/lib/generations/view"
import type {
  CharacterView,
  SetView,
  ShotView,
  StoryView,
} from "@/lib/stories/view"
import { extractLastFrame } from "@/lib/studio/last-frame"
import { uploadAsset, type AssetLibraryItem } from "@/lib/studio/uploads"
import { cn } from "@/lib/utils"
import { LineAudio } from "@/components/voice/line-audio"

const POLL_MS = 3500

type Draft = {
  action: string
  camera: string
  durationSec: number
  transition: ShotView["transition"]
  characterIds: string[]
  setId: string | null
  lines: { characterId: string; text: string }[]
}

const draftOf = (shot: ShotView): Draft => ({
  action: shot.action,
  camera: shot.camera ?? "",
  durationSec: shot.durationSec,
  transition: shot.transition,
  characterIds: shot.characterIds,
  setId: shot.setId ?? null,
  lines: shot.lines,
})

/** The takes of one shot, polled while any is in flight. */
function useTakes(shotId: string) {
  const [takes, setTakes] = useState<GenerationView[]>([])
  useEffect(() => {
    let active = true
    void shotTakesAction(shotId).then((result) => {
      if (active && result.ok) setTakes(result.data)
    })
    return () => {
      active = false
    }
  }, [shotId])
  const runningIds = takes
    .filter((take) => isInFlight(take.status))
    .map((take) => take.id)
    .join(",")
  useEffect(() => {
    if (!runningIds) return
    const ids = runningIds
    const timer = setInterval(async () => {
      const response = await fetch(`/api/generations/status?ids=${ids}`, {
        cache: "no-store",
      })
      if (!response.ok) return
      const { items } = (await response.json()) as { items: GenerationView[] }
      setTakes((current) =>
        current.map((take) => items.find((item) => item.id === take.id) ?? take)
      )
      if (items.some((item) => !isInFlight(item.status)))
        announceBalanceChange()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [runningIds])
  return { takes, setTakes }
}

export function ShotPanel({
  story,
  shot,
  previous,
  characters,
  sets,
  library,
  onShotChange,
  onShotsChange,
}: {
  story: StoryView
  shot: ShotView
  previous?: ShotView
  characters: CharacterView[]
  sets: SetView[]
  library: AssetLibraryItem[]
  onShotChange: (shot: ShotView) => void
  onShotsChange: (shots: ShotView[]) => void
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(shot))
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [quote, setQuote] = useState<{
    draft?: number
    hd?: number
    uhd?: number
    prompt?: string
  }>({})
  const { takes, setTakes } = useTakes(shot.id)

  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(shot))
  const cast = characters.filter((c) => story.characterIds.includes(c.id))
  const places = sets.filter((s) => story.setIds.includes(s.id))
  const onScreen = cast.filter((c) => draft.characterIds.includes(c.id))
  // Spoken length plus half a second at each end decides the shot length.
  const spokenSeconds = shot.lines.reduce(
    (sum, line) =>
      sum +
      ((line.audio?.stale ? undefined : line.audio?.convertedSec) ??
        line.audio?.recordingSec ??
        0),
    0
  )
  const voiceChanged = shot.lines.some((line) => line.audio?.stale)

  // Prices and the assembled prompt, refreshed whenever the saved shot changes.
  useEffect(() => {
    let active = true
    void Promise.all([
      quoteShotAction(shot.id, { draft: true }),
      quoteShotAction(shot.id, { draft: false, resolution: "1080p" }),
      quoteShotAction(shot.id, { draft: false, resolution: "4k" }),
    ]).then(([low, hd, uhd]) => {
      if (!active) return
      setQuote({
        ...(low.ok ? { draft: low.data.credits, prompt: low.data.prompt } : {}),
        ...(hd.ok ? { hd: hd.data.credits } : {}),
        ...(uhd.ok ? { uhd: uhd.data.credits } : {}),
      })
    })
    return () => {
      active = false
    }
  }, [shot])

  const save = async () => {
    setSaving(true)
    setError(null)
    const result = await updateShotAction(shot.id, {
      action: draft.action,
      camera: draft.camera,
      durationSec: draft.durationSec,
      transition: draft.transition,
      characterIds: draft.characterIds,
      setId: draft.setId,
      lines: draft.lines.filter((line) => line.text.trim()),
    })
    setSaving(false)
    if (!result.ok) return setError(result.error)
    onShotChange(result.data)
    setDraft(draftOf(result.data))
  }

  const setMedia = async (input: Record<string, unknown>) => {
    setError(null)
    const result = await setShotMediaAction(shot.id, input)
    if (!result.ok) return setError(result.error)
    onShotChange(result.data)
  }

  const generate = async (
    key: string,
    settings: Record<string, unknown>,
    fromDraft?: string
  ) => {
    if (dirty) await save()
    setBusy(key)
    setError(null)
    const result = await submitGenerationAction({
      submitKey: crypto.randomUUID(),
      modelId: story.modelId,
      prompt: "",
      media: [],
      settings,
      shotId: shot.id,
      ...(fromDraft ? { fromDraft } : {}),
    })
    setBusy(null)
    announceBalanceChange()
    if (!result.ok) return setError(result.error)
    setTakes([result.data, ...takes])
  }

  const approve = async (take: GenerationView) => {
    const video = take.outputs.find((output) => output.kind === "video")
    if (!video) return
    setBusy(`approve-${take.id}`)
    setError(null)
    try {
      const frame = await extractLastFrame(
        video.url,
        `shot-${shot.order + 1}-last.png`
      )
      const uploaded = await uploadAsset(frame)
      const result = await approveTakeAction(shot.id, take.id, uploaded.src)
      if (!result.ok) throw new Error(result.error)
      onShotsChange(result.data)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(null)
    }
  }

  const continuesFrom =
    draft.transition === "continuous" && previous ? previous : undefined

  return (
    <div className="flex flex-col gap-4">
      {shot.stale ? (
        <p className="rounded-xl bg-[#f3c977]/10 p-3 text-xs text-[#f3c977]">
          {voiceChanged
            ? "A speaker's voice changed. Apply the new voice to the marked lines, then generate this shot again."
            : "The shot before this one changed. Generate this shot again so it continues from the new last frame."}
        </p>
      ) : null}

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        What happens (write @Name for a cast member)
        <textarea
          aria-label="What happens"
          value={draft.action}
          onChange={(e) => setDraft({ ...draft, action: e.target.value })}
          rows={4}
          maxLength={2500}
          className="rounded-xl border border-hairline bg-surface p-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
      </label>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-3">
          Camera
          <Input
            aria-label="Camera"
            value={draft.camera}
            onChange={(e) => setDraft({ ...draft, camera: e.target.value })}
            placeholder="Slow push-in on her face"
            maxLength={300}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Seconds
          <Input
            aria-label="Seconds"
            type="number"
            min={4}
            max={30}
            value={draft.durationSec}
            onChange={(e) =>
              setDraft({ ...draft, durationSec: Number(e.target.value) })
            }
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Starts
          <select
            aria-label="How the shot starts"
            value={draft.transition}
            onChange={(e) =>
              setDraft({
                ...draft,
                transition: e.target.value as ShotView["transition"],
              })
            }
            className="h-9 rounded-lg border border-hairline bg-surface px-2 text-sm text-foreground"
          >
            <option value="continuous">From the previous shot</option>
            <option value="cut">With a cut</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Set
          <select
            aria-label="Set"
            value={draft.setId ?? ""}
            onChange={(e) =>
              setDraft({ ...draft, setId: e.target.value || null })
            }
            className="h-9 rounded-lg border border-hairline bg-surface px-2 text-sm text-foreground"
          >
            <option value="">None</option>
            {places.map((place) => (
              <option key={place.id} value={place.id}>
                {place.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs text-muted-foreground">
          On screen
        </legend>
        {cast.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Add characters to the story&apos;s cast first.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {cast.map((character) => {
            const on = draft.characterIds.includes(character.id)
            return (
              <button
                key={character.id}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setDraft({
                    ...draft,
                    characterIds: on
                      ? draft.characterIds.filter((id) => id !== character.id)
                      : [...draft.characterIds, character.id],
                    lines: on
                      ? draft.lines.filter(
                          (line) => line.characterId !== character.id
                        )
                      : draft.lines,
                  })
                }
                className={cn(
                  "rounded-full px-3 py-1 text-sm transition-colors",
                  on ? "bg-lime text-[#131517]" : "bg-surface hover:bg-raised"
                )}
              >
                {character.name}
              </button>
            )
          })}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-xs text-muted-foreground">Lines</legend>
        {draft.lines.map((line, index) => (
          <div key={index} className="flex flex-col gap-1.5">
            <div className="flex items-start gap-2">
              <select
                aria-label="Who says it"
                value={line.characterId}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    lines: draft.lines.map((item, i) =>
                      i === index
                        ? { ...item, characterId: e.target.value }
                        : item
                    ),
                  })
                }
                className="h-9 rounded-lg border border-hairline bg-surface px-2 text-sm text-foreground"
              >
                {onScreen.map((character) => (
                  <option key={character.id} value={character.id}>
                    {character.name}
                  </option>
                ))}
              </select>
              <Input
                aria-label="Line"
                value={line.text}
                maxLength={600}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    lines: draft.lines.map((item, i) =>
                      i === index ? { ...item, text: e.target.value } : item
                    ),
                  })
                }
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Remove line"
                onClick={() =>
                  setDraft({
                    ...draft,
                    lines: draft.lines.filter((_, i) => i !== index),
                  })
                }
              >
                <Trash2 />
              </Button>
            </div>
            <LineAudio
              shotId={shot.id}
              index={index}
              line={shot.lines[index] ?? line}
              speaker={cast.find((c) => c.id === line.characterId)}
              saved={
                shot.lines[index]?.characterId === line.characterId &&
                shot.lines[index]?.text === line.text
              }
              library={library}
              onShotChange={onShotChange}
            />
          </div>
        ))}
        {spokenSeconds > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={() =>
              setDraft({
                ...draft,
                durationSec: Math.min(
                  30,
                  Math.max(4, Math.ceil(spokenSeconds + 1))
                ),
              })
            }
          >
            Fit to the lines ({Math.ceil(spokenSeconds + 1)} s)
          </Button>
        ) : null}
        {shot.lines.length ? (
          <a
            href={`/api/stories/${story.id}/captions?shot=${shot.id}`}
            download
            className={cn(
              buttonVariants({ size: "sm", variant: "ghost" }),
              "self-start"
            )}
          >
            This shot&apos;s captions (.srt)
          </a>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={onScreen.length === 0}
          onClick={() =>
            setDraft({
              ...draft,
              lines: [
                ...draft.lines,
                { characterId: onScreen[0]!.id, text: "" },
              ],
            })
          }
        >
          <Plus /> Add a line
        </Button>
      </fieldset>

      {dirty ? (
        <Button onClick={save} disabled={saving} className="self-start">
          {saving ? <Loader2 className="animate-spin" /> : null} Save shot
        </Button>
      ) : null}

      <section className="flex flex-col gap-2">
        <h3 className="text-xs text-muted-foreground">
          Frames and extra media
        </h3>
        <div className="flex flex-wrap items-start gap-3">
          <FrameSlot
            label="Start"
            url={continuesFrom?.lastFrameUrl ?? shot.startFrame?.url}
            note={
              continuesFrom
                ? continuesFrom.lastFrameUrl
                  ? "From the previous shot"
                  : "Approve a take of the previous shot"
                : undefined
            }
            locked={Boolean(continuesFrom)}
            library={library}
            onPick={(url) => setMedia({ startFrame: url })}
            onClear={() => setMedia({ startFrame: null })}
          />
          <FrameSlot
            label="End"
            url={shot.endFrame?.url}
            library={library}
            onPick={(url) => setMedia({ endFrame: url })}
            onClear={() => setMedia({ endFrame: null })}
          />
          <AssetLibraryModal
            trigger={
              <button
                type="button"
                className="flex h-24 w-20 flex-col items-center justify-center gap-1 rounded-xl bg-surface text-xs text-muted-foreground hover:bg-raised"
              >
                <ImagePlus className="size-4" /> Extra
              </button>
            }
            items={library}
            onUpload={uploadAsset}
            maxSelections={10}
            onSelectMany={(selection) =>
              setMedia({
                extraMedia: selection.map((item) => ({
                  role: item.kind === "image" ? "reference" : item.kind,
                  url: item.src,
                  ...(item.name ? { name: item.name } : {}),
                })),
              })
            }
          />
        </div>
      </section>

      {quote.prompt ? (
        <details className="rounded-xl bg-surface p-3 text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            What the model receives
          </summary>
          <pre className="mt-2 font-mono text-xs whitespace-pre-wrap">
            {quote.prompt}
          </pre>
        </details>
      ) : null}

      <button
        type="button"
        disabled={busy !== null}
        onClick={() => generate("draft", { draft: true })}
        className="btn-keycap btn-keycap-generate flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold"
      >
        {busy === "draft" ? <Loader2 className="size-4 animate-spin" /> : null}
        Generate draft{quote.draft ? ` · ${quote.draft}` : ""}
      </button>

      {error ? (
        <p
          role="alert"
          className="rounded-xl bg-[#ff005b]/10 p-3 text-xs text-[#ff8fb3]"
        >
          {error}
        </p>
      ) : null}

      <section className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold">Takes</h3>
        {takes.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Generate a draft to see it here.
          </p>
        ) : null}
        {takes.map((take) => {
          const video = take.outputs.find((output) => output.kind === "video")
          const approved =
            take.id === shot.draftGenerationId ||
            take.id === shot.finalGenerationId
          return (
            <article
              key={take.id}
              className="flex flex-col gap-2 rounded-xl bg-surface p-3"
            >
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  {take.parentGenerationId
                    ? `Final ${String(take.settings.resolution ?? "")}`
                    : take.isDraft
                      ? "Draft"
                      : "Take"}{" "}
                  · {take.cost} credits
                </span>
                <span>
                  {approved ? (
                    <span className="inline-flex items-center gap-1 text-lime">
                      <Check className="size-3" /> Approved
                    </span>
                  ) : (
                    take.status.replace("_", " ")
                  )}
                </span>
              </div>
              {video ? (
                <video
                  src={video.url}
                  controls
                  playsInline
                  className="max-h-80 w-full rounded-lg bg-black object-contain"
                />
              ) : isInFlight(take.status) ? (
                <div className="flex h-24 items-center justify-center rounded-lg bg-raised text-xs text-muted-foreground">
                  <Loader2 className="mr-2 size-4 animate-spin" /> Generating
                </div>
              ) : take.error ? (
                <p className="text-xs text-[#ff8fb3]">{take.error}</p>
              ) : null}
              {take.status === "completed" && video ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => approve(take)}
                  >
                    {busy === `approve-${take.id}` ? (
                      <Loader2 className="animate-spin" />
                    ) : (
                      <Check />
                    )}
                    {approved ? "Approve again" : "Approve"}
                  </Button>
                  {take.isDraft ? (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy !== null}
                        onClick={() =>
                          generate(
                            `hd-${take.id}`,
                            { resolution: "1080p" },
                            take.id
                          )
                        }
                      >
                        1080p{quote.hd ? ` · ${quote.hd}` : ""}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy !== null}
                        onClick={() =>
                          generate(
                            `uhd-${take.id}`,
                            { resolution: "4k" },
                            take.id
                          )
                        }
                      >
                        4K{quote.uhd ? ` · ${quote.uhd}` : ""}
                      </Button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </article>
          )
        })}
      </section>
    </div>
  )
}

function FrameSlot({
  label,
  url,
  note,
  locked,
  library,
  onPick,
  onClear,
}: {
  label: string
  url?: string
  note?: string
  locked?: boolean
  library: AssetLibraryItem[]
  onPick: (url: string) => void
  onClear: () => void
}) {
  const body = (
    <div className="relative flex h-24 w-20 flex-col items-center justify-center overflow-hidden rounded-xl bg-surface text-xs text-muted-foreground">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- user media
        <img
          src={url}
          alt={`${label} frame`}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <ImagePlus className="size-4" />
      )}
      <span className="relative mt-auto w-full bg-black/60 py-0.5 text-center text-[10px] text-white">
        {label}
      </span>
    </div>
  )
  return (
    <div className="flex w-20 flex-col gap-1">
      {locked ? (
        body
      ) : (
        <div className="relative">
          <AssetLibraryModal
            trigger={
              <button
                type="button"
                aria-label={`Choose the ${label.toLowerCase()} frame`}
              >
                {body}
              </button>
            }
            items={library}
            onUpload={uploadAsset}
            accept={["image"]}
            onSelect={(selection) => onPick(selection.src)}
          />
          {url ? (
            <button
              type="button"
              aria-label={`Clear the ${label.toLowerCase()} frame`}
              onClick={onClear}
              className="absolute -top-1 -right-1 rounded-full bg-raised p-0.5"
            >
              <X className="size-3" />
            </button>
          ) : null}
        </div>
      )}
      {note ? (
        <span className="text-[10px] leading-3 text-muted-foreground">
          {note}
        </span>
      ) : null}
    </div>
  )
}
