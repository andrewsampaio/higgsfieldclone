// ElevenLabs voice tools: voice changer, text to speech, voice isolation.
// Sources (read 2026-11-28):
//   https://elevenlabs.io/docs/api-reference/speech-to-speech/convert
//   https://elevenlabs.io/docs/api-reference/text-to-speech/convert
//   https://elevenlabs.io/docs/api-reference/audio-isolation/convert
//   https://elevenlabs.io/docs/overview/models
// Hidden from the pickers: the voice comes from a story character, which the
// generic generator can't supply. The voice id is set by the server
// (`plane.voice`), never by the client. `_characters` is pricing-only.
import { compact } from "../mappers"
import type { GenerationPlane, ModelEntry, PlatformCall } from "../types"

const DOCS = "https://elevenlabs.io/docs/api-reference"

function voiceOf(plane: GenerationPlane): string {
  const id = plane.voice?.providerVoiceId
  if (!id) throw new Error("Choose a voice first.")
  return id
}

function inputAudio(plane: GenerationPlane): string {
  const url = plane.media.audio?.[0]?.url
  if (!url) throw new Error("Add the recording first.")
  return url
}

const meta = {
  surface: "audio",
  platform: "elevenlabs",
  hidden: true,
  family: "ElevenLabs",
  provider: "ElevenLabs",
  icon: "voice",
} as const

export const voiceChanger: ModelEntry = {
  ...meta,
  id: "voice-changer",
  label: "Voice changer",
  description:
    "Your recording in a character's voice, keeping your timing, accent and delivery.",
  roles: { audio: 1 },
  requiredRoles: ["audio"],
  roleLabels: { audio: "Recording" },
  settings: {
    removeBackgroundNoise: {
      type: "boolean",
      default: true,
      label: "Remove background noise",
    },
  },
  order: 200,
  docs: [`${DOCS}/speech-to-speech/convert`],
  toPlatform: (plane): PlatformCall => ({
    path: "voice-changer",
    body: {
      voice_id: voiceOf(plane),
      audio_url: inputAudio(plane),
      remove_background_noise: plane.settings.removeBackgroundNoise === true,
    },
  }),
}

export const textToSpeech: ModelEntry = {
  ...meta,
  id: "text-to-speech",
  label: "Text to speech",
  description: "A line read in a character's voice.",
  roles: {},
  requirePrompt: true,
  maxPromptLength: 5000,
  settings: {
    model: {
      type: "enum",
      values: ["eleven_v3", "eleven_multilingual_v2", "eleven_flash_v2_5"],
      default: "eleven_multilingual_v2",
      label: "Model",
      labels: {
        eleven_v3: "Eleven v3",
        eleven_multilingual_v2: "Multilingual v2",
        eleven_flash_v2_5: "Flash v2.5",
      },
    },
  },
  order: 201,
  docs: [
    `${DOCS}/text-to-speech/convert`,
    "https://elevenlabs.io/docs/overview/models",
  ],
  toPlatform: (plane): PlatformCall => {
    const text = plane.prompt.text.trim()
    return {
      path: "text-to-speech",
      body: compact({
        voice_id: voiceOf(plane),
        text,
        model_id: plane.settings.model,
        _characters: text.length,
      }),
    }
  },
}

export const voiceIsolation: ModelEntry = {
  ...meta,
  id: "voice-isolation",
  label: "Voice isolation",
  description: "The voice alone, without background noise.",
  roles: { audio: 1 },
  requiredRoles: ["audio"],
  settings: {},
  order: 202,
  docs: [`${DOCS}/audio-isolation/convert`],
  toPlatform: (plane): PlatformCall => ({
    path: "audio-isolation",
    body: { audio_url: inputAudio(plane) },
  }),
}

const models = [voiceChanger, textToSpeech, voiceIsolation]
export default models
