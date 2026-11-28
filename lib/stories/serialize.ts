import "server-only"

import type {
  CharacterDoc,
  SetDoc,
  ShotDoc,
  StoryDoc,
} from "@/lib/db/collections"

import type { CharacterView, SetView, ShotView, StoryView } from "./view"

export function toCharacterView(doc: CharacterDoc): CharacterView {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    profile: doc.profile,
    images: doc.images.map(({ url, isSheet }) => ({ url, isSheet })),
    ...(doc.voiceId ? { voiceId: doc.voiceId.toHexString() } : {}),
    updatedAt: doc.updatedAt.getTime(),
  }
}

export function toSetView(doc: SetDoc): SetView {
  return {
    id: doc._id.toHexString(),
    name: doc.name,
    profile: doc.profile,
    images: doc.images.map(({ url }) => ({ url })),
    updatedAt: doc.updatedAt.getTime(),
  }
}

export function toStoryView(doc: StoryDoc, shotCount: number): StoryView {
  return {
    id: doc._id.toHexString(),
    title: doc.title,
    script: doc.script,
    aspectRatio: doc.aspectRatio,
    modelId: doc.modelId,
    characterIds: doc.characterIds.map((id) => id.toHexString()),
    setIds: doc.setIds.map((id) => id.toHexString()),
    shotCount,
    updatedAt: doc.updatedAt.getTime(),
  }
}

export function toShotView(doc: ShotDoc): ShotView {
  return {
    id: doc._id.toHexString(),
    order: doc.order,
    action: doc.action,
    ...(doc.camera ? { camera: doc.camera } : {}),
    lines: doc.lines.map((line) => ({
      characterId: line.characterId.toHexString(),
      text: line.text,
      ...(line.audio
        ? {
            audio: {
              ...(line.audio.recordingUrl
                ? { recordingUrl: line.audio.recordingUrl }
                : {}),
              ...(line.audio.recordingSec
                ? { recordingSec: line.audio.recordingSec }
                : {}),
              ...(line.audio.convertedUrl
                ? { convertedUrl: line.audio.convertedUrl }
                : {}),
              ...(line.audio.convertedSec
                ? { convertedSec: line.audio.convertedSec }
                : {}),
              ...(line.audio.conversionId
                ? { conversionId: line.audio.conversionId.toHexString() }
                : {}),
              ...(line.audio.words?.length ? { words: line.audio.words } : {}),
              ...(line.audio.transcriptMatch !== undefined
                ? { transcriptMatch: line.audio.transcriptMatch }
                : {}),
              ...(line.audio.stale ? { stale: true } : {}),
            },
          }
        : {}),
    })),
    characterIds: doc.characterIds.map((id) => id.toHexString()),
    ...(doc.setId ? { setId: doc.setId.toHexString() } : {}),
    durationSec: doc.durationSec,
    transition: doc.transition,
    ...(doc.startFrame
      ? {
          startFrame: {
            url: doc.startFrame.url,
            source: doc.startFrame.source,
          },
        }
      : {}),
    ...(doc.endFrame ? { endFrame: { url: doc.endFrame.url } } : {}),
    ...(doc.draftGenerationId
      ? { draftGenerationId: doc.draftGenerationId.toHexString() }
      : {}),
    ...(doc.finalGenerationId
      ? { finalGenerationId: doc.finalGenerationId.toHexString() }
      : {}),
    ...(doc.lastFrame ? { lastFrameUrl: doc.lastFrame.url } : {}),
    stale: doc.stale,
  }
}
