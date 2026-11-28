"use client"

import { useState } from "react"
import type { FormEvent } from "react"
import { Loader2, Plus, Trash2 } from "lucide-react"

import {
  addLibraryVoiceAction,
  cloneVoiceAction,
  deleteVoiceAction,
  libraryVoicesAction,
} from "@/app/actions/voices"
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
import type { LibraryVoice } from "@/lib/providers/elevenlabs/client"
import { uploadAsset, type AssetLibraryItem } from "@/lib/studio/uploads"
import type { VoiceView } from "@/lib/voice/voices"

/** Ready-made voices from the provider, to listen to and add. */
function LibraryDialog({ onAdded }: { onAdded: (voice: VoiceView) => void }) {
  const [open, setOpen] = useState(false)
  const [voices, setVoices] = useState<LibraryVoice[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = async (next: boolean) => {
    setOpen(next)
    if (!next || voices) return
    const result = await libraryVoicesAction()
    if (result.ok) setVoices(result.data)
    else setError(result.error)
  }

  return (
    <Dialog open={open} onOpenChange={load}>
      <DialogTrigger
        render={
          <Button size="xs" variant="ghost">
            <Plus /> Library
          </Button>
        }
      />
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Add a ready-made voice</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {!voices && !error ? (
            <Loader2 className="mx-auto size-5 animate-spin" />
          ) : null}
          <ul className="flex flex-col gap-2">
            {voices?.map((voice) => (
              <li
                key={voice.voiceId}
                className="flex items-center gap-2 rounded-xl bg-surface p-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm">{voice.name}</div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {Object.values(voice.labels).join(" · ")}
                  </div>
                  {voice.previewUrl ? (
                    <audio
                      src={voice.previewUrl}
                      controls
                      className="mt-1 h-8 w-full"
                    />
                  ) : null}
                </div>
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy(voice.voiceId)
                    const result = await addLibraryVoiceAction({
                      providerVoiceId: voice.voiceId,
                    })
                    setBusy(null)
                    if (!result.ok) return setError(result.error)
                    onAdded(result.data)
                    setOpen(false)
                  }}
                >
                  {busy === voice.voiceId ? (
                    <Loader2 className="animate-spin" />
                  ) : null}
                  Add
                </Button>
              </li>
            ))}
          </ul>
          {error ? (
            <p className="mt-2 text-xs text-[#ff8fb3]">{error}</p>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}

/** Clone a voice from samples, only with the user's consent statement. */
function CloneDialog({
  library,
  onAdded,
}: {
  library: AssetLibraryItem[]
  onAdded: (voice: VoiceView) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [samples, setSamples] = useState<string[]>([])
  const [statement, setStatement] = useState<"own_voice" | "has_permission">(
    "own_voice"
  )
  const [subjectName, setSubjectName] = useState("")
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    const result = await cloneVoiceAction({
      name,
      sampleUrls: samples,
      consent: { statement, subjectName, accepted },
    })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    onAdded(result.data)
    setOpen(false)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button size="xs" variant="ghost">
            <Plus /> Clone
          </Button>
        }
      />
      <DialogContent size="sm">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>Clone a voice</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-3 text-xs text-muted-foreground">
              <label className="flex flex-col gap-1">
                Voice name
                <Input
                  aria-label="Voice name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={60}
                  required
                />
              </label>
              <div className="flex flex-col gap-1">
                Samples: 1 to 5 minutes of clean speech
                <div className="flex flex-wrap items-center gap-2">
                  {samples.map((url) => (
                    <span
                      key={url}
                      className="rounded bg-surface px-2 py-1 text-foreground"
                    >
                      {decodeURIComponent(url.split("/").pop() ?? "sample")}
                    </span>
                  ))}
                  <AssetLibraryModal
                    trigger={
                      <Button type="button" size="xs" variant="secondary">
                        <Plus /> Add samples
                      </Button>
                    }
                    items={library}
                    onUpload={uploadAsset}
                    accept={["audio"]}
                    maxSelections={5}
                    onSelectMany={(selection) =>
                      setSamples(selection.map((item) => item.src))
                    }
                  />
                </div>
              </div>
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1">Whose voice is this?</legend>
                <label className="flex items-center gap-2 text-foreground">
                  <input
                    type="radio"
                    name="statement"
                    checked={statement === "own_voice"}
                    onChange={() => setStatement("own_voice")}
                  />
                  My own voice
                </label>
                <label className="flex items-center gap-2 text-foreground">
                  <input
                    type="radio"
                    name="statement"
                    checked={statement === "has_permission"}
                    onChange={() => setStatement("has_permission")}
                  />
                  Someone who gave me explicit permission
                </label>
              </fieldset>
              <label className="flex flex-col gap-1">
                Their full name
                <Input
                  aria-label="Their full name"
                  value={subjectName}
                  onChange={(e) => setSubjectName(e.target.value)}
                  maxLength={120}
                  required
                />
              </label>
              <label className="flex items-start gap-2 text-foreground">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                I confirm I have the right to clone this voice and to use it
                commercially. This statement is stored with the date and my IP.
              </label>
              {error ? <p className="text-[#ff8fb3]">{error}</p> : null}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="submit"
              disabled={busy || !accepted || !samples.length}
            >
              {busy ? <Loader2 className="animate-spin" /> : null} Clone voice
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** The user's voices: listen, add from the library, clone, remove. */
export function VoicesPanel({
  voices,
  library,
  onChange,
}: {
  voices: VoiceView[]
  library: AssetLibraryItem[]
  onChange: (next: VoiceView[]) => void
}) {
  const [error, setError] = useState<string | null>(null)
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Voices</h3>
        <div className="flex gap-1">
          <LibraryDialog onAdded={(voice) => onChange([voice, ...voices])} />
          <CloneDialog
            library={library}
            onAdded={(voice) => onChange([voice, ...voices])}
          />
        </div>
      </div>
      {voices.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Add a voice, then give it to a character.
        </p>
      ) : null}
      <ul className="flex flex-col gap-1.5">
        {voices.map((voice) => (
          <li
            key={voice.id}
            className="flex flex-col gap-1 rounded-xl bg-surface p-2"
          >
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm">
                {voice.name}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {voice.source === "cloned" ? "Cloned" : "Library"}
              </span>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Delete the voice ${voice.name}`}
                onClick={async () => {
                  const result = await deleteVoiceAction(voice.id)
                  if (!result.ok) return setError(result.error)
                  onChange(voices.filter((item) => item.id !== voice.id))
                }}
              >
                <Trash2 />
              </Button>
            </div>
            {voice.sampleUrl ? (
              <audio src={voice.sampleUrl} controls className="h-8 w-full" />
            ) : null}
          </li>
        ))}
      </ul>
      {error ? <p className="text-xs text-[#ff8fb3]">{error}</p> : null}
    </section>
  )
}
