import "server-only"

import { ObjectId } from "mongodb"

import { collections, type GenerationOutput } from "@/lib/db/collections"
import { zipStream, type ZipEntry } from "@/lib/export/zip"
import { extensionFor, openObject, ownKeyFor } from "@/lib/storage"

import {
  captionLines,
  fileSlug,
  playedShots,
  sequenceCues,
  shotCues,
  toSrt,
  type CaptionLine,
} from "./captions"
import { getStory } from "./stories"

/**
 * The story as it plays (spec 10): the shots with an approved take, or all
 * of them while none has one, each with the video of its approved take.
 */

export interface SequenceShotView {
  shotId: string
  order: number
  action: string
  /** The take's real length when known, else the planned one. */
  durationSec: number
  /** The approved take (final over draft); absent shows the action as a slate. */
  videoUrl?: string
  takeKind?: "final" | "draft"
  lines: CaptionLine[]
}

export interface SequenceView {
  storyId: string
  title: string
  aspectRatio: string
  shots: SequenceShotView[]
}

type Internal = {
  view: SequenceView
  outputs: Map<string, GenerationOutput>
  detail: Awaited<ReturnType<typeof getStory>>
}

async function build(userId: ObjectId, storyId: string): Promise<Internal> {
  const detail = await getStory(userId, storyId)
  const played = playedShots(detail.shots)
  const takeIds = played
    .map((shot) => shot.finalGenerationId ?? shot.draftGenerationId)
    .filter((id): id is string => Boolean(id))
  const { generations } = await collections()
  const takes = await generations
    .find({
      userId,
      _id: { $in: takeIds.map((id) => new ObjectId(id)) },
      status: "completed",
    })
    .toArray()
  const outputs = new Map<string, GenerationOutput>()
  for (const take of takes) {
    const video = take.outputs.find((output) => output.kind === "video")
    if (video) outputs.set(take._id.toHexString(), video)
  }
  return {
    detail,
    outputs,
    view: {
      storyId: detail.story.id,
      title: detail.story.title,
      aspectRatio: detail.story.aspectRatio,
      shots: played.map((shot) => {
        const takeId = shot.finalGenerationId ?? shot.draftGenerationId
        const video = takeId ? outputs.get(takeId) : undefined
        return {
          shotId: shot.id,
          order: shot.order,
          action: shot.action,
          durationSec: video?.durationSec ?? shot.durationSec,
          ...(video
            ? {
                videoUrl: video.url,
                takeKind: shot.finalGenerationId ? "final" : "draft",
              }
            : {}),
          lines: captionLines(shot.lines),
        }
      }),
    },
  }
}

export async function storySequence(
  userId: ObjectId,
  storyId: string
): Promise<SequenceView> {
  return (await build(userId, storyId)).view
}

/** Our own stored file behind a URL, streamed; anything else is left out. */
async function openOwn(url: string) {
  const key = ownKeyFor(url)
  return key ? openObject(key).catch(() => null) : null
}

async function openOutput(output: GenerationOutput) {
  if (output.storage !== "platform")
    return openObject(output.key).catch(() => null)
  const response = await fetch(output.url, {
    signal: AbortSignal.timeout(120_000),
  }).catch(() => null)
  return response?.ok && response.body ? response.body : null
}

const two = (value: number) => String(value).padStart(2, "0")

/**
 * The export: numbered takes, each line's audio, captions and a manifest,
 * as one streamed .zip.
 */
export async function storyExport(
  userId: ObjectId,
  storyId: string
): Promise<{ name: string; stream: ReadableStream<Uint8Array> }> {
  const { view, detail, outputs } = await build(userId, storyId)
  const slug = fileSlug(view.title)
  const names = new Map(detail.characters.map((c) => [c.id, c.name]))
  const entries: ZipEntry[] = []
  const manifest = {
    title: view.title,
    aspectRatio: view.aspectRatio,
    shots: [] as unknown[],
  }

  view.shots.forEach((played, position) => {
    const shot = detail.shots.find((item) => item.id === played.shotId)!
    const number = two(position + 1)
    const takeId = shot.finalGenerationId ?? shot.draftGenerationId
    const video = takeId ? outputs.get(takeId) : undefined
    const videoName = video
      ? `${number}-shot.${extensionFor(video.contentType, video.url)}`
      : undefined
    if (video && videoName)
      entries.push({ name: videoName, open: () => openOutput(video) })
    const lines = shot.lines.map((line, index) => {
      const speaker = names.get(line.characterId) ?? "speaker"
      const base = `audio/${number}-${index + 1}-${fileSlug(speaker)}`
      const files: Record<string, string> = {}
      const audio = line.audio
      if (audio?.convertedUrl && !audio.stale) {
        files.voice = `${base}-voice.${extensionFor("audio/mpeg", audio.convertedUrl)}`
        const url = audio.convertedUrl
        entries.push({ name: files.voice, open: () => openOwn(url) })
      }
      if (audio?.recordingUrl) {
        files.reading = `${base}-reading.${extensionFor("", audio.recordingUrl)}`
        const url = audio.recordingUrl
        entries.push({ name: files.reading, open: () => openOwn(url) })
      }
      return { speaker, text: line.text, ...files }
    })
    const captions = toSrt(shotCues(played.lines))
    const captionsName = `captions/${number}.srt`
    if (shot.lines.length)
      entries.push({
        name: captionsName,
        open: async () => new TextEncoder().encode(captions),
      })
    manifest.shots.push({
      number: position + 1,
      action: shot.action,
      ...(shot.camera ? { camera: shot.camera } : {}),
      durationSec: played.durationSec,
      transition: shot.transition,
      ...(videoName ? { video: videoName, take: played.takeKind } : {}),
      ...(shot.lines.length ? { captions: captionsName } : {}),
      lines,
    })
  })

  const storyCaptions = toSrt(sequenceCues(view.shots))
  entries.push(
    {
      name: `captions/${slug}.srt`,
      open: async () => new TextEncoder().encode(storyCaptions),
    },
    {
      name: "story.json",
      open: async () =>
        new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    }
  )
  return { name: `${slug}.zip`, stream: zipStream(entries) }
}
