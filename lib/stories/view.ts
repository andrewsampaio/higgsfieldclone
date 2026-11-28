/** Story data as the browser sees it: string ids, epoch-ms dates. */

export type StoryAspectView = "9:16" | "16:9" | "1:1"

export interface CharacterView {
  id: string
  name: string
  profile: string
  images: { url: string; isSheet: boolean }[]
  voiceId?: string
  updatedAt: number
}

export interface SetView {
  id: string
  name: string
  profile: string
  images: { url: string }[]
  updatedAt: number
}

export interface StoryView {
  id: string
  title: string
  script: string
  aspectRatio: StoryAspectView
  modelId: string
  characterIds: string[]
  setIds: string[]
  shotCount: number
  updatedAt: number
}

export interface ShotView {
  id: string
  order: number
  action: string
  camera?: string
  lines: {
    characterId: string
    text: string
    audio?: {
      recordingUrl?: string
      recordingSec?: number
      convertedUrl?: string
      convertedSec?: number
      conversionId?: string
      words?: { text: string; start: number; end: number }[]
      transcriptMatch?: number
      stale?: boolean
    }
  }[]
  characterIds: string[]
  setId?: string
  durationSec: number
  transition: "continuous" | "cut"
  startFrame?: { url: string; source: "previous" | "upload" | "generated" }
  endFrame?: { url: string }
  draftGenerationId?: string
  finalGenerationId?: string
  lastFrameUrl?: string
  stale: boolean
}

/** One story with everything its editor needs. */
export interface StoryDetailView {
  story: StoryView
  shots: ShotView[]
  characters: CharacterView[]
  sets: SetView[]
}
