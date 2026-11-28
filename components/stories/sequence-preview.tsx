"use client"

import { useEffect, useRef, useState } from "react"
import { Loader2, Pause, Play, SkipBack, SkipForward } from "lucide-react"

import { storySequenceAction } from "@/app/actions/stories"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { shotCues } from "@/lib/stories/captions"
import type { SequenceView } from "@/lib/stories/sequence"

const ASPECT: Record<string, string> = {
  "9:16": "aspect-[9/16] max-h-[70vh]",
  "16:9": "aspect-video w-full",
  "1:1": "aspect-square max-h-[70vh]",
}

/**
 * Plays the story's approved takes one after another, with captions, in
 * the browser; nothing is rendered to a file (spec 10). A shot without a
 * take shows its action for its planned length.
 */
export function SequencePreview({ storyId }: { storyId: string }) {
  const [open, setOpen] = useState(false)
  const [sequence, setSequence] = useState<SequenceView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(true)
  const video = useRef<HTMLVideoElement | null>(null)

  const load = async (next: boolean) => {
    setOpen(next)
    if (!next) return
    setSequence(null)
    setError(null)
    setIndex(0)
    setTime(0)
    setPlaying(true)
    const result = await storySequenceAction(storyId)
    if (result.ok) setSequence(result.data)
    else setError(result.error)
  }

  const shot = sequence?.shots[index]
  const go = (next: number) => {
    setTime(0)
    setIndex(next)
  }

  // A slate (no take) counts its own time.
  useEffect(() => {
    if (!open || !shot || shot.videoUrl || !playing) return
    const started = performance.now() - time * 1000
    const timer = setInterval(() => {
      const elapsed = (performance.now() - started) / 1000
      if (elapsed < shot.durationSec) return setTime(elapsed)
      clearInterval(timer)
      if (sequence && index + 1 < sequence.shots.length) go(index + 1)
      else setPlaying(false)
    }, 100)
    return () => clearInterval(timer)
    // `time` only seeds the start when the slate resumes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shot, playing, index, sequence])

  useEffect(() => {
    const element = video.current
    if (!element) return
    if (playing) void element.play().catch(() => setPlaying(false))
    else element.pause()
  }, [playing, index])

  const caption = shot
    ? shotCues(shot.lines).find((cue) => time >= cue.start && time < cue.end)
    : undefined
  const total = sequence?.shots.reduce((sum, s) => sum + s.durationSec, 0) ?? 0

  return (
    <Dialog open={open} onOpenChange={load}>
      <DialogTrigger
        render={
          <Button size="sm" variant="ghost">
            <Play /> Preview
          </Button>
        }
      />
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{sequence?.title ?? "Preview"}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {!sequence && !error ? (
            <Loader2 className="mx-auto size-5 animate-spin" />
          ) : null}
          {error ? <p className="text-xs text-[#ff8fb3]">{error}</p> : null}
          {sequence && !shot ? (
            <p className="text-sm text-muted-foreground">
              Add a shot to preview the story.
            </p>
          ) : null}
          {sequence && shot ? (
            <div className="flex flex-col items-center gap-3">
              <div
                className={`relative mx-auto overflow-hidden rounded-xl bg-black ${ASPECT[sequence.aspectRatio] ?? "aspect-video w-full"}`}
              >
                {shot.videoUrl ? (
                  <video
                    key={shot.shotId}
                    ref={video}
                    src={shot.videoUrl}
                    autoPlay={playing}
                    playsInline
                    onTimeUpdate={(event) =>
                      setTime(event.currentTarget.currentTime)
                    }
                    onEnded={() =>
                      index + 1 < sequence.shots.length
                        ? go(index + 1)
                        : setPlaying(false)
                    }
                    className="size-full object-contain"
                  />
                ) : (
                  <div className="flex size-full flex-col items-center justify-center gap-2 p-6 text-center">
                    <span className="font-mono text-[11px] text-muted-foreground">
                      Shot {shot.order + 1} · no take yet
                    </span>
                    <span className="text-sm">{shot.action}</span>
                  </div>
                )}
                {caption ? (
                  <p className="absolute inset-x-4 bottom-4 rounded bg-black/70 px-2 py-1 text-center text-sm text-white">
                    {caption.text}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Previous shot"
                  disabled={index === 0}
                  onClick={() => go(index - 1)}
                >
                  <SkipBack />
                </Button>
                <Button
                  size="icon-sm"
                  variant="secondary"
                  aria-label={playing ? "Pause" : "Play"}
                  onClick={() => {
                    // Play again from the top once the story has ended.
                    if (
                      !playing &&
                      index === sequence.shots.length - 1 &&
                      time >= shot.durationSec - 0.1
                    )
                      go(0)
                    setPlaying(!playing)
                  }}
                >
                  {playing ? <Pause /> : <Play />}
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Next shot"
                  disabled={index + 1 >= sequence.shots.length}
                  onClick={() => go(index + 1)}
                >
                  <SkipForward />
                </Button>
                <span className="font-mono text-xs text-muted-foreground">
                  {index + 1}/{sequence.shots.length} · {Math.round(total)} s
                  {shot.takeKind ? ` · ${shot.takeKind}` : ""}
                </span>
              </div>
            </div>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
