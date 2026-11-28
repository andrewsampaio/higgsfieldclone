"use client"

import { useEffect, useState } from "react"
import { FileAudio, Loader2, Wand2, X } from "lucide-react"

import {
  applyVoiceToLineAction,
  attachLineConversionAction,
  setLineRecordingAction,
} from "@/app/actions/voices"
import { announceBalanceChange } from "@/components/providers/app-providers"
import { AssetLibraryModal } from "@/components/studio/asset-library"
import { Button } from "@/components/ui/button"
import { isInFlight, type GenerationView } from "@/lib/generations/view"
import { MATCH_WARNING } from "@/lib/stories/captions"
import type { CharacterView, ShotView } from "@/lib/stories/view"
import { uploadAsset, type AssetLibraryItem } from "@/lib/studio/uploads"
import { cn } from "@/lib/utils"

import { Recorder } from "./recorder"

const POLL_MS = 3000

type Line = ShotView["lines"][number]

/**
 * One line's audio: the person's recording (keeps their timing, accent and
 * delivery), then the same performance in the character's voice.
 */
export function LineAudio({
  shotId,
  index,
  line,
  speaker,
  saved,
  library,
  onShotChange,
}: {
  shotId: string
  index: number
  line: Line
  speaker?: CharacterView
  /** False while the line has unsaved edits: audio belongs to saved words. */
  saved: boolean
  library: AssetLibraryItem[]
  onShotChange: (shot: ShotView) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(
    line.audio?.conversionId && !line.audio.convertedUrl
      ? line.audio.conversionId
      : null
  )

  // Follow a voice take until it finishes, then attach it to the line.
  useEffect(() => {
    if (!pending) return
    let active = true
    const timer = setInterval(async () => {
      const response = await fetch(`/api/generations/status?ids=${pending}`, {
        cache: "no-store",
      })
      if (!response.ok || !active) return
      const [take] = ((await response.json()) as { items: GenerationView[] })
        .items
      if (!take || isInFlight(take.status) || !active) return
      setPending(null)
      announceBalanceChange()
      if (take.status !== "completed") {
        setError(take.error ?? "The voice take failed.")
        return
      }
      const result = await attachLineConversionAction(shotId, index, take.id)
      if (!active) return
      if (result.ok) onShotChange(result.data)
      else setError(result.error)
    }, POLL_MS)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [pending, shotId, index, onShotChange])

  if (!saved)
    return (
      <p className="text-[11px] text-muted-foreground">
        Save the shot to record this line.
      </p>
    )

  const setRecording = async (url: string | null) => {
    setError(null)
    const result = await setLineRecordingAction(shotId, index, url)
    if (result.ok) onShotChange(result.data)
    else setError(result.error)
  }

  const apply = async (mode: "convert" | "speak") => {
    setBusy(true)
    setError(null)
    const result = await applyVoiceToLineAction({ shotId, index, mode })
    setBusy(false)
    announceBalanceChange()
    if (!result.ok) return setError(result.error)
    setPending(result.data.id)
  }

  const audio = line.audio
  const voiceName = speaker?.name ?? "the character"
  const hasVoice = Boolean(speaker?.voiceId)

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-panel p-2">
      <div className="flex flex-wrap items-center gap-2">
        <Recorder
          name={`line-${index + 1}`}
          disabled={busy || Boolean(pending)}
          onRecorded={setRecording}
        />
        <AssetLibraryModal
          trigger={
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || Boolean(pending)}
            >
              <FileAudio /> Use a file
            </Button>
          }
          items={library}
          onUpload={uploadAsset}
          accept={["audio"]}
          onSelect={(selection) => setRecording(selection.src)}
        />
        {audio?.recordingUrl ? (
          <Button
            size="sm"
            disabled={busy || Boolean(pending) || !hasVoice}
            onClick={() => apply("convert")}
          >
            <Wand2 /> Apply {voiceName}&apos;s voice
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || Boolean(pending) || !hasVoice}
            onClick={() => apply("speak")}
          >
            <Wand2 /> Read it in {voiceName}&apos;s voice
          </Button>
        )}
        {pending || busy ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Making the voice
          </span>
        ) : null}
      </div>
      {!hasVoice ? (
        <p className="text-[11px] text-muted-foreground">
          Give {voiceName} a voice in the cast panel to use it here.
        </p>
      ) : null}
      {audio?.recordingUrl || audio?.convertedUrl ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {audio.recordingUrl ? (
            <figure className="flex flex-col gap-1">
              <figcaption className="flex items-center justify-between text-[11px] text-muted-foreground">
                Your reading
                {audio.recordingSec
                  ? ` · ${audio.recordingSec.toFixed(1)} s`
                  : ""}
                <button
                  type="button"
                  aria-label="Remove the recording"
                  onClick={() => setRecording(null)}
                >
                  <X className="size-3" />
                </button>
              </figcaption>
              <audio src={audio.recordingUrl} controls className="h-8 w-full" />
            </figure>
          ) : null}
          {audio.convertedUrl ? (
            <figure className="flex flex-col gap-1">
              <figcaption
                className={cn(
                  "text-[11px]",
                  audio.stale ? "text-[#f3c977]" : "text-lime"
                )}
              >
                {audio.stale
                  ? `In ${voiceName}'s old voice · not used, apply the voice again`
                  : `In ${voiceName}'s voice${
                      audio.convertedSec
                        ? ` · ${audio.convertedSec.toFixed(1)} s`
                        : ""
                    } · used in the shot`}
              </figcaption>
              <audio src={audio.convertedUrl} controls className="h-8 w-full" />
            </figure>
          ) : null}
        </div>
      ) : null}
      {audio?.convertedUrl &&
      !audio.stale &&
      audio.transcriptMatch !== undefined &&
      audio.transcriptMatch < MATCH_WARNING ? (
        <p className="text-[11px] text-[#f3c977]">
          The voice take may not say the line as written (
          {Math.round(audio.transcriptMatch * 100)}% of the words match). Listen
          before using it.
        </p>
      ) : null}
      {error ? <p className="text-[11px] text-[#ff8fb3]">{error}</p> : null}
    </div>
  )
}
