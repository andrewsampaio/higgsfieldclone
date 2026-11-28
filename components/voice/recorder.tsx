"use client"

import { useEffect, useRef, useState } from "react"
import { Loader2, Mic, Square } from "lucide-react"

import { Button } from "@/components/ui/button"
import { uploadAsset } from "@/lib/studio/uploads"
import { toWav } from "@/lib/studio/wav"

/** The voice changer handles up to 5 minutes per segment. */
const MAX_SECONDS = 300

/**
 * Record from the microphone, save as WAV and upload. Hands back the
 * uploaded file's URL. Shows the line to read while recording.
 */
export function Recorder({
  name,
  onRecorded,
  disabled,
}: {
  name: string
  onRecorded: (url: string) => void | Promise<void>
  disabled?: boolean
}) {
  const [state, setState] = useState<"idle" | "recording" | "saving">("idle")
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)

  useEffect(() => {
    if (state !== "recording") return
    const timer = setInterval(() => {
      setSeconds((value) => {
        if (value + 1 >= MAX_SECONDS) recorder.current?.stop()
        return value + 1
      })
    }, 1000)
    return () => clearInterval(timer)
  }, [state])

  const start = async () => {
    setError(null)
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setError("Allow the microphone to record.")
      return
    }
    const chunks: Blob[] = []
    const media = new MediaRecorder(stream)
    media.ondataavailable = (event) => chunks.push(event.data)
    media.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop())
      setState("saving")
      try {
        const wav = await toWav(new Blob(chunks, { type: media.mimeType }))
        const uploaded = await uploadAsset(
          new File([wav], `${name}.wav`, { type: "audio/wav" })
        )
        await onRecorded(uploaded.src)
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : "Couldn't save the recording."
        )
      } finally {
        setState("idle")
      }
    }
    recorder.current = media
    setSeconds(0)
    media.start()
    setState("recording")
  }

  return (
    <span className="inline-flex flex-col gap-1">
      {state === "recording" ? (
        <Button
          size="sm"
          variant="destructive"
          onClick={() => recorder.current?.stop()}
        >
          <Square /> Stop · {seconds}s
        </Button>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled || state === "saving"}
          onClick={start}
        >
          {state === "saving" ? <Loader2 className="animate-spin" /> : <Mic />}
          {state === "saving" ? "Saving" : "Record"}
        </Button>
      )}
      {error ? (
        <span className="text-[11px] text-[#ff8fb3]">{error}</span>
      ) : null}
    </span>
  )
}
