"use server"

import { headers } from "next/headers"

import { runAction } from "@/lib/action-result"
import type { ActionResult } from "@/lib/action-types"
import { requireUser } from "@/lib/auth/session"
import type { GenerationView } from "@/lib/generations/view"
import type { LibraryVoice } from "@/lib/providers/elevenlabs/client"
import { attachLineConversion, setLineRecording } from "@/lib/stories/stories"
import type { ShotView } from "@/lib/stories/view"
import { applyVoiceToLine } from "@/lib/voice/lines"
import {
  addLibraryVoice,
  assignVoice,
  cloneVoice,
  deleteVoice,
  libraryVoices,
  listVoices,
  type VoiceView,
} from "@/lib/voice/voices"

const userId = async () => (await requireUser()).objectId

export async function listVoicesAction(): Promise<ActionResult<VoiceView[]>> {
  return runAction(async () => listVoices(await userId()))
}

export async function libraryVoicesAction(): Promise<
  ActionResult<LibraryVoice[]>
> {
  return runAction(async () => {
    await requireUser()
    return libraryVoices()
  })
}

export async function addLibraryVoiceAction(
  input: unknown
): Promise<ActionResult<VoiceView>> {
  return runAction(async () => addLibraryVoice(await userId(), input))
}

export async function cloneVoiceAction(
  input: unknown
): Promise<ActionResult<VoiceView>> {
  return runAction(async () => {
    const forwarded = (await headers()).get("x-forwarded-for")
    const ip = forwarded?.split(",")[0]?.trim()
    return cloneVoice(await userId(), input, ip || undefined)
  })
}

export async function deleteVoiceAction(
  id: string
): Promise<ActionResult<null>> {
  return runAction(async () => {
    await deleteVoice(await userId(), id)
    return null
  })
}

export async function assignVoiceAction(
  characterId: string,
  voiceId: string | null
): Promise<ActionResult<null>> {
  return runAction(async () => {
    await assignVoice(await userId(), characterId, voiceId)
    return null
  })
}

export async function setLineRecordingAction(
  shotId: string,
  index: number,
  recordingUrl: string | null
): Promise<ActionResult<ShotView>> {
  return runAction(async () =>
    setLineRecording(await userId(), shotId, index, recordingUrl)
  )
}

export async function applyVoiceToLineAction(input: {
  shotId: string
  index: number
  mode: "convert" | "speak"
}): Promise<ActionResult<GenerationView>> {
  return runAction(async () => applyVoiceToLine(await requireUser(), input))
}

export async function attachLineConversionAction(
  shotId: string,
  index: number,
  generationId: string
): Promise<ActionResult<ShotView>> {
  return runAction(async () =>
    attachLineConversion(await userId(), shotId, index, generationId)
  )
}
