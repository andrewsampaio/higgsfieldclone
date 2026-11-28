import "server-only"

import { env } from "@/lib/env"

import { asRecord, PlatformError, PlatformNotConfiguredError } from "../errors"

/**
 * Thin client for the ElevenLabs API (https://elevenlabs.io/docs, read
 * 2026-11-28). Auth header `xi-api-key`. Audio comes back as bytes; we ask
 * for `mp3_44100_128`, which every plan allows.
 */

export const OUTPUT_FORMAT = "mp3_44100_128"
/** The voice changer model that supports Portuguese. */
export const STS_MODEL = "eleven_multilingual_sts_v2"

export type ElevenLabsOptions = {
  apiKey: string
  baseUrl: string
  fetch?: typeof fetch
  timeoutMs?: number
}

export type LibraryVoice = {
  voiceId: string
  name: string
  previewUrl?: string
  labels: Record<string, string>
}

export function createElevenLabsClient(options: ElevenLabsOptions) {
  const baseUrl = options.baseUrl.replace(/\/$/, "")
  const fetchImpl = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 240_000

  async function call(
    path: string,
    init: { method: "GET" | "POST"; body?: BodyInit; json?: unknown }
  ): Promise<Response> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method,
      headers: {
        "xi-api-key": options.apiKey,
        ...(init.json !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
      },
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    })
    if (!response.ok) {
      const text = await response.text()
      let body: unknown = text
      try {
        body = JSON.parse(text)
      } catch {
        /* plain text */
      }
      const detail = asRecord(asRecord(body).detail)
      throw new PlatformError(response.status, {
        detail:
          typeof detail.message === "string"
            ? detail.message
            : typeof asRecord(body).detail === "string"
              ? asRecord(body).detail
              : `ElevenLabs request failed (${response.status})`,
      })
    }
    return response
  }

  const audio = async (response: Response) => ({
    bytes: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") ?? "audio/mpeg",
  })

  return {
    /** POST /v1/voice-changer/{voice_id}: the recording, in another voice. */
    async voiceChanger(input: {
      voiceId: string
      audio: Blob
      removeBackgroundNoise?: boolean
    }) {
      const form = new FormData()
      form.set("audio", input.audio, "recording")
      form.set("model_id", STS_MODEL)
      if (input.removeBackgroundNoise)
        form.set("remove_background_noise", "true")
      return audio(
        await call(
          `/v1/voice-changer/${encodeURIComponent(input.voiceId)}?output_format=${OUTPUT_FORMAT}`,
          { method: "POST", body: form }
        )
      )
    },

    /** POST /v1/text-to-speech/{voice_id}. */
    async textToSpeech(input: {
      voiceId: string
      text: string
      modelId: string
    }) {
      return audio(
        await call(
          `/v1/text-to-speech/${encodeURIComponent(input.voiceId)}?output_format=${OUTPUT_FORMAT}`,
          {
            method: "POST",
            json: { text: input.text, model_id: input.modelId },
          }
        )
      )
    },

    /** POST /v1/audio-isolation: the voice without background noise. */
    async isolate(input: { audio: Blob }) {
      const form = new FormData()
      form.set("audio", input.audio, "recording")
      return audio(
        await call("/v1/audio-isolation", { method: "POST", body: form })
      )
    },

    /** POST /v1/speech-to-text with word timestamps. */
    async transcribe(input: { audio: Blob; languageCode?: string }) {
      const form = new FormData()
      form.set("model_id", "scribe_v3")
      form.set("file", input.audio, "recording")
      form.set("timestamps_granularity", "word")
      if (input.languageCode) form.set("language_code", input.languageCode)
      const data = asRecord(
        await (
          await call("/v1/speech-to-text", { method: "POST", body: form })
        ).json()
      )
      const words = Array.isArray(data.words) ? data.words.map(asRecord) : []
      return {
        text: typeof data.text === "string" ? data.text : "",
        words: words
          .filter((word) => word.type === undefined || word.type === "word")
          .map((word) => ({
            text: String(word.text ?? ""),
            start: Number(word.start ?? 0),
            end: Number(word.end ?? 0),
          })),
      }
    },

    /** GET /v1/voices: the account's voices, including library voices it added. */
    async voices(): Promise<LibraryVoice[]> {
      const data = asRecord(
        await (await call("/v1/voices", { method: "GET" })).json()
      )
      const list = Array.isArray(data.voices) ? data.voices.map(asRecord) : []
      return list.map((voice) => ({
        voiceId: String(voice.voice_id),
        name: String(voice.name ?? "Voice"),
        ...(typeof voice.preview_url === "string"
          ? { previewUrl: voice.preview_url }
          : {}),
        labels: Object.fromEntries(
          Object.entries(asRecord(voice.labels)).map(([key, value]) => [
            key,
            String(value),
          ])
        ),
      }))
    },

    /** POST /v1/voices/add: instant voice clone from samples. */
    async cloneVoice(input: {
      name: string
      samples: Blob[]
      description?: string
    }) {
      const form = new FormData()
      form.set("name", input.name)
      form.set("remove_background_noise", "true")
      if (input.description) form.set("description", input.description)
      input.samples.forEach((sample, index) =>
        form.append("files", sample, `sample-${index + 1}`)
      )
      const data = asRecord(
        await (
          await call("/v1/voices/add", { method: "POST", body: form })
        ).json()
      )
      if (typeof data.voice_id !== "string")
        throw new PlatformError(502, { detail: "Clone returned no voice_id" })
      return {
        voiceId: data.voice_id,
        requiresVerification: data.requires_verification === true,
      }
    },
  }
}

export type ElevenLabsClient = ReturnType<typeof createElevenLabsClient>

let shared: ElevenLabsClient | undefined

export function elevenlabs(): ElevenLabsClient {
  if (shared) return shared
  const value = env()
  if (!value.ELEVENLABS_API_KEY)
    throw new PlatformNotConfiguredError("ELEVENLABS_API_KEY")
  shared = createElevenLabsClient({
    apiKey: value.ELEVENLABS_API_KEY,
    baseUrl: value.ELEVENLABS_API_BASE_URL,
  })
  return shared
}

/** Tests inject a client backed by a fake fetch. */
export function setElevenLabsClientForTests(client?: ElevenLabsClient): void {
  shared = client
}
