import type { MediaRole } from "@/generation/catalog/types"
import type {
  CharacterDoc,
  SetDoc,
  ShotDoc,
  StoryDoc,
  VoiceDoc,
} from "@/lib/db/collections"

/**
 * buildShotPlane — what a shot asks the model for, assembled on the server
 * from the story, its cast and sets, and the shot before it. The browser
 * never sends a shot's prompt or media; it only names the shot.
 */

/** Spoken lines are written in this language in the prompt. */
export const DIALOGUE_LANGUAGE = "natural Brazilian Portuguese"

export type ShotMedia = { role: MediaRole; url: string; name: string }

export type ShotPlane = {
  prompt: string
  media: ShotMedia[]
  settings: { aspectRatio: string; duration: number }
}

export function buildShotPlane(input: {
  story: StoryDoc
  shot: ShotDoc
  characters: CharacterDoc[]
  sets: SetDoc[]
  previous?: ShotDoc
  /** The voices of the characters on screen, for timbre samples. */
  voices?: VoiceDoc[]
}): ShotPlane {
  const { story, shot, previous } = input
  const byId = <T extends { _id: { equals(other: unknown): boolean } }>(
    docs: T[],
    id: unknown
  ) => docs.find((doc) => doc._id.equals(id))
  const onScreen = shot.characterIds
    .map((id) => byId(input.characters, id))
    .filter((doc): doc is CharacterDoc => Boolean(doc))
  const set = shot.setId ? byId(input.sets, shot.setId) : undefined

  // Users write "@Ana"; the model reads the name, and the roles block ties
  // each name to its images.
  const plain = (text: string) =>
    text.replace(/@(\p{L}[\p{L}\p{N}_-]*)/gu, "$1")

  const parts: string[] = []
  if (shot.action) parts.push(plain(shot.action))
  if (shot.camera) parts.push(`Camera: ${plain(shot.camera)}.`)
  for (const character of onScreen)
    if (character.profile) parts.push(`${character.name}: ${character.profile}`)
  if (set?.profile) parts.push(`Setting, ${set.name}: ${set.profile}`)
  for (const line of shot.lines) {
    const speaker = byId(input.characters, line.characterId)
    if (speaker)
      parts.push(`${speaker.name} says in ${DIALOGUE_LANGUAGE}: "${line.text}"`)
  }

  const media: ShotMedia[] = []
  // Frames: a continuous shot opens on the previous shot's last frame.
  const start =
    shot.transition === "continuous" && previous?.lastFrame
      ? previous.lastFrame
      : shot.startFrame
  if (start)
    media.push({
      role: "start",
      url: start.url,
      name: "the opening frame, continuing the previous shot",
    })
  if (shot.endFrame)
    media.push({
      role: "end",
      url: shot.endFrame.url,
      name: "the closing frame",
    })
  for (const character of onScreen) {
    const images = [...character.images].sort(
      (a, b) => Number(b.isSheet) - Number(a.isSheet)
    )
    for (const image of images)
      media.push({
        role: "reference",
        url: image.url,
        name: image.isSheet
          ? `the character sheet for ${character.name}`
          : `a reference photo of ${character.name}`,
      })
  }
  for (const image of set?.images ?? [])
    media.push({
      role: "reference",
      url: image.url,
      name: `the ${set!.name} location`,
    })
  // Speech (spec 9.4, path A): a line's audio in the speaker's voice drives
  // the words and lip sync. A speaker with no line audio but a voice gets
  // that voice's sample as a timbre reference.
  // Audio in a voice the speaker no longer has is left out.
  const current = (line: (typeof shot.lines)[number]) =>
    Boolean(line.audio?.convertedUrl && !line.audio.stale)
  const spoken = shot.lines.filter(current)
  shot.lines.forEach((line, index) => {
    const speaker = byId(input.characters, line.characterId)
    if (!speaker || !current(line) || !line.audio?.convertedUrl) return
    media.push({
      role: "audio",
      url: line.audio.convertedUrl,
      name: `${speaker.name}'s exact speech for line ${index + 1}`,
    })
  })
  for (const character of onScreen) {
    if (spoken.some((line) => line.characterId.equals(character._id))) continue
    if (!shot.lines.some((line) => line.characterId.equals(character._id)))
      continue
    const voice = character.voiceId
      ? input.voices?.find((doc) => doc._id.equals(character.voiceId))
      : undefined
    if (voice?.sampleUrl)
      media.push({
        role: "audio",
        url: voice.sampleUrl,
        name: `a sample of ${character.name}'s voice`,
      })
  }
  if (spoken.length)
    parts.push(
      "Lip-sync each speaker to their speech audio exactly. Do not change the words or the timing."
    )
  for (const extra of shot.extraMedia)
    media.push({
      role: extra.role,
      url: extra.url,
      name: extra.name ?? "a reference",
    })

  return {
    prompt: parts.join("\n"),
    media,
    settings: { aspectRatio: story.aspectRatio, duration: shot.durationSec },
  }
}
