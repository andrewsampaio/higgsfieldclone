import "server-only"

import { randomUUID } from "node:crypto"

import {
  objectExists,
  publicUrlFor,
  putObject,
  readObject,
} from "@/lib/storage"

import { asRecord, PlatformError } from "../errors"
import type { GenerationProvider, PlatformRequest, Transcript } from "../types"

import { elevenlabs } from "./client"

/**
 * ElevenLabs behind the provider interface. Its API answers synchronously
 * (tens of seconds), so `submit` only names the request and hands back the
 * work; submit.ts runs it after the response and then finalizes. The result
 * (or the error) is parked in our storage, where `status` finds it. Nothing
 * is ever re-run: a run that dies is refunded by the reconciler's timeout.
 */

const RESULTS = "provider-results/elevenlabs"
const resultKey = (id: string) => `${RESULTS}/${id}.mp3`
const errorKey = (id: string) => `${RESULTS}/${id}.error.json`
const wordsKey = (id: string) => `${RESULTS}/${id}.words.json`

/** Speech outputs are transcribed for captions and to check the words. */
const SPEECH_PATHS = new Set(["voice-changer", "text-to-speech"])

async function inputAudio(url: unknown): Promise<Blob> {
  if (typeof url !== "string") throw new Error("No input audio.")
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok)
    throw new Error(`Couldn't read the recording (${response.status}).`)
  return response.blob()
}

async function execute(requestId: string, request: PlatformRequest) {
  const body = request.body
  try {
    const client = elevenlabs()
    const result =
      request.path === "voice-changer"
        ? await client.voiceChanger({
            voiceId: String(body.voice_id),
            audio: await inputAudio(body.audio_url),
            removeBackgroundNoise: body.remove_background_noise === true,
          })
        : request.path === "text-to-speech"
          ? await client.textToSpeech({
              voiceId: String(body.voice_id),
              text: String(body.text),
              modelId: String(body.model_id),
            })
          : request.path === "audio-isolation"
            ? await client.isolate({ audio: await inputAudio(body.audio_url) })
            : null
    if (!result) throw new Error(`Unknown ElevenLabs path ${request.path}`)
    // Before the audio: once the take is complete, its words are there too.
    // A failed transcription only means no captions; the take still counts.
    if (SPEECH_PATHS.has(request.path)) {
      const words = await client
        .transcribe({
          audio: new Blob([new Uint8Array(result.bytes)], {
            type: "audio/mpeg",
          }),
        })
        .catch(() => null)
      if (words)
        await putObject(
          wordsKey(requestId),
          Buffer.from(JSON.stringify(words)),
          "application/json"
        )
    }
    await putObject(resultKey(requestId), result.bytes, "audio/mpeg")
  } catch (error) {
    const message =
      error instanceof PlatformError || error instanceof Error
        ? error.message
        : "The voice service failed."
    await putObject(
      errorKey(requestId),
      Buffer.from(JSON.stringify({ message })),
      "application/json"
    )
  }
}

export const elevenlabsProvider: GenerationProvider = {
  id: "elevenlabs",
  async submit(request) {
    const requestId = randomUUID()
    return {
      status: "in_progress",
      requestId,
      run: () => execute(requestId, request),
    }
  },
  async status(requestId) {
    if (await objectExists(resultKey(requestId)))
      return {
        status: "completed",
        requestId,
        artifacts: [
          {
            kind: "audio",
            url: publicUrlFor(resultKey(requestId)),
            contentType: "audio/mpeg",
          },
        ],
      }
    if (await objectExists(errorKey(requestId))) {
      const saved = asRecord(
        JSON.parse((await readObject(errorKey(requestId), 64_000)).toString())
      )
      return {
        status: "failed",
        requestId,
        artifacts: [],
        error: typeof saved.message === "string" ? saved.message : "Failed",
      }
    }
    return { status: "in_progress", requestId, artifacts: [] }
  },
  // Synchronous API: no webhooks.
  parseWebhook: () => null,
  async transcript(requestId): Promise<Transcript | null> {
    if (!(await objectExists(wordsKey(requestId)))) return null
    const saved = asRecord(
      JSON.parse((await readObject(wordsKey(requestId), 1_000_000)).toString())
    )
    const words = Array.isArray(saved.words) ? saved.words.map(asRecord) : []
    return {
      text: typeof saved.text === "string" ? saved.text : "",
      words: words.map((word) => ({
        text: String(word.text ?? ""),
        start: Number(word.start ?? 0),
        end: Number(word.end ?? 0),
      })),
    }
  },
}
