"use client"

import { useState } from "react"
import type { FormEvent, ReactElement } from "react"
import { ImagePlus, Pencil, Plus, Trash2 } from "lucide-react"

import { assignVoiceAction } from "@/app/actions/voices"
import { VoicesPanel } from "@/components/voice/voices-panel"
import {
  createCharacterAction,
  createSetAction,
  deleteCharacterAction,
  deleteSetAction,
  updateCharacterAction,
  updateSetAction,
} from "@/app/actions/stories"
import { AssetLibraryModal } from "@/components/studio/asset-library"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { CharacterView, SetView } from "@/lib/stories/view"
import { uploadAsset, type AssetLibraryItem } from "@/lib/studio/uploads"
import type { VoiceView } from "@/lib/voice/voices"

type Kind = "character" | "set"
type Entry = CharacterView | SetView

/** Create or edit a character or set: name, description, reference images. */
function CastDialog({
  kind,
  trigger,
  initial,
  library,
  onSaved,
}: {
  kind: Kind
  trigger: ReactElement
  initial?: Entry
  library: AssetLibraryItem[]
  onSaved: (entry: Entry) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(initial?.name ?? "")
  const [profile, setProfile] = useState(initial?.profile ?? "")
  const [images, setImages] = useState<string[]>(
    initial?.images.map((image) => image.url) ?? []
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    // The first image of a character is its character sheet.
    const payload =
      kind === "character"
        ? {
            name,
            profile,
            images: images.map((url, index) => ({ url, isSheet: index === 0 })),
          }
        : { name, profile, images: images.map((url) => ({ url })) }
    const result = initial
      ? kind === "character"
        ? await updateCharacterAction(initial.id, payload)
        : await updateSetAction(initial.id, payload)
      : kind === "character"
        ? await createCharacterAction(payload)
        : await createSetAction(payload)
    setBusy(false)
    if (!result.ok) return setError(result.error)
    onSaved(result.data)
    setOpen(false)
    if (!initial) {
      setName("")
      setProfile("")
      setImages([])
    }
  }

  const label = kind === "character" ? "character" : "set"
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent size="sm">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>
              {initial ? `Edit ${initial.name}` : `New ${label}`}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Name
                <Input
                  aria-label="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  required
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {kind === "character"
                  ? "Look and wardrobe (goes into every prompt)"
                  : "What the place looks like"}
                <textarea
                  aria-label="Description"
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  maxLength={2000}
                  rows={4}
                  className="rounded-lg border border-hairline bg-surface p-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                />
              </label>
              <div className="flex flex-col gap-2">
                <span className="text-xs text-muted-foreground">
                  {kind === "character"
                    ? "Reference images (the first is the character sheet)"
                    : "Reference images"}
                </span>
                <div className="flex flex-wrap gap-2">
                  {images.map((url, index) => (
                    <div key={url} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element -- user media */}
                      <img
                        src={url}
                        alt={`Reference ${index + 1}`}
                        className="size-16 rounded-lg object-cover"
                      />
                      <button
                        type="button"
                        aria-label="Remove image"
                        className="absolute -top-1 -right-1 rounded-full bg-raised p-0.5"
                        onClick={() =>
                          setImages(images.filter((item) => item !== url))
                        }
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </div>
                  ))}
                  {images.length < 8 ? (
                    <AssetLibraryModal
                      trigger={
                        <button
                          type="button"
                          className="flex size-16 items-center justify-center rounded-lg bg-surface hover:bg-raised"
                          aria-label="Add reference images"
                        >
                          <ImagePlus className="size-4" />
                        </button>
                      }
                      items={library}
                      onUpload={uploadAsset}
                      accept={["image"]}
                      maxSelections={8 - images.length}
                      excludeIds={images}
                      onSelectMany={(selection) =>
                        setImages([
                          ...images,
                          ...selection.map((item) => item.src),
                        ])
                      }
                    />
                  ) : null}
                </div>
              </div>
              {error ? <p className="text-xs text-[#ff8fb3]">{error}</p> : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="submit" disabled={busy || !name.trim()}>
              {initial ? "Save" : `Add ${label}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The people and places a story can use. Ticking one puts it in this
 * story's cast; shots can only use what is ticked.
 */
export function CastPanel({
  characters,
  sets,
  voices,
  castIds,
  setIds,
  library,
  onCharactersChange,
  onSetsChange,
  onVoicesChange,
  onVoiceAssigned,
  onCastChange,
}: {
  characters: CharacterView[]
  sets: SetView[]
  voices: VoiceView[]
  castIds: string[]
  setIds: string[]
  library: AssetLibraryItem[]
  onCharactersChange: (next: CharacterView[]) => void
  onSetsChange: (next: SetView[]) => void
  onVoicesChange: (next: VoiceView[]) => void
  /** A character's voice changed: their speech in shots may be out of date. */
  onVoiceAssigned: () => void
  onCastChange: (next: { characterIds?: string[]; setIds?: string[] }) => void
}) {
  const [error, setError] = useState<string | null>(null)

  const section = (
    kind: Kind,
    entries: Entry[],
    chosen: string[],
    onEntries: (next: Entry[]) => void,
    onChosen: (ids: string[]) => void
  ) => (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">
          {kind === "character" ? "Cast" : "Sets"}
        </h3>
        <CastDialog
          kind={kind}
          library={library}
          onSaved={(entry) => {
            onEntries([entry, ...entries])
            onChosen([...chosen, entry.id])
          }}
          trigger={
            <Button size="xs" variant="ghost">
              <Plus /> New
            </Button>
          }
        />
      </div>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {kind === "character"
            ? "Add the people who appear in your shots."
            : "Add the places where your shots happen."}
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {entries.map((entry) => {
          const inStory = chosen.includes(entry.id)
          return (
            <li
              key={entry.id}
              className="flex items-center gap-2 rounded-xl bg-surface p-2"
            >
              <input
                type="checkbox"
                checked={inStory}
                aria-label={`${entry.name} is in this story`}
                onChange={() =>
                  onChosen(
                    inStory
                      ? chosen.filter((id) => id !== entry.id)
                      : [...chosen, entry.id]
                  )
                }
              />
              {entry.images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element -- user media
                <img
                  src={entry.images[0].url}
                  alt=""
                  className="size-9 rounded-lg object-cover"
                />
              ) : (
                <div className="size-9 rounded-lg bg-raised" />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">{entry.name}</div>
                <div className="truncate text-xs text-muted-foreground">
                  {entry.profile || "No description yet"}
                </div>
                {kind === "character" ? (
                  <select
                    aria-label={`${entry.name}'s voice`}
                    value={(entry as CharacterView).voiceId ?? ""}
                    onChange={async (event) => {
                      const voiceId = event.target.value || null
                      setError(null)
                      const result = await assignVoiceAction(entry.id, voiceId)
                      if (!result.ok) return setError(result.error)
                      onEntries(
                        entries.map((item) =>
                          item.id === entry.id
                            ? { ...item, voiceId: voiceId ?? undefined }
                            : item
                        )
                      )
                      onVoiceAssigned()
                    }}
                    className="mt-1 h-7 w-full rounded-md border border-hairline bg-panel px-1 text-xs text-foreground"
                  >
                    <option value="">No voice</option>
                    {voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
              <CastDialog
                kind={kind}
                initial={entry}
                library={library}
                onSaved={(saved) =>
                  onEntries(
                    entries.map((item) => (item.id === saved.id ? saved : item))
                  )
                }
                trigger={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Edit ${entry.name}`}
                  >
                    <Pencil />
                  </Button>
                }
              />
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Delete ${entry.name}`}
                onClick={async () => {
                  setError(null)
                  const result =
                    kind === "character"
                      ? await deleteCharacterAction(entry.id)
                      : await deleteSetAction(entry.id)
                  if (!result.ok) return setError(result.error)
                  onEntries(entries.filter((item) => item.id !== entry.id))
                  onChosen(chosen.filter((id) => id !== entry.id))
                }}
              >
                <Trash2 />
              </Button>
            </li>
          )
        })}
      </ul>
    </section>
  )

  return (
    <div className="flex flex-col gap-5">
      {section(
        "character",
        characters,
        castIds,
        (next) => onCharactersChange(next as CharacterView[]),
        (ids) => onCastChange({ characterIds: ids })
      )}
      <VoicesPanel
        voices={voices}
        library={library}
        onChange={onVoicesChange}
      />
      {section(
        "set",
        sets,
        setIds,
        (next) => onSetsChange(next as SetView[]),
        (ids) => onCastChange({ setIds: ids })
      )}
      {error ? <p className="text-xs text-[#ff8fb3]">{error}</p> : null}
    </div>
  )
}
