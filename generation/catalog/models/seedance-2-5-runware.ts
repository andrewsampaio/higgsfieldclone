// Seedance 2.5 through Runware: frames, references and voices in one tray,
// drafts and draft finalization.
// Sources (read 2026-11-28):
//   https://runware.ai/docs/models/bytedance-seedance-2-5
//   https://runware.ai/docs/models/bytedance-seedance-2-5/schema.json
// Facts used: model `bytedance:seedance@2.5`; `positivePrompt`; `duration`
// 4–30; `resolution` 480p/720p/1080p/4k, or `width` + `height` (never both,
// and never with frameImages); `settings.audio`, `settings.draft` (480p
// preview; `outputs.draftId`); `inputs.frameImages` (1–2, first/last),
// `inputs.referenceImages` ≤ 30, `referenceVideos` ≤ 10, `referenceAudios`
// ≤ 10, cited in the prompt as @Image1, @Video1, @Audio1; frameImages can't
// be combined with references; `inputs.draftId` finalizes at 1080p or 4K.
// To confirm with a real key (spec P0): the width × height table (read from
// a summary of the docs page), whether drafts accept sizes other than
// 854 × 480, and that a finalize is billed at the full target rate.
// Fields starting with "_" are ours for pricing; the adapter never sends them.
import { compact, requirePrompt } from "../mappers"
import type {
  GenerationPlane,
  MediaItem,
  ModelEntry,
  PlatformCall,
} from "../types"

const DOCS = "https://runware.ai/docs/models/bytedance-seedance-2-5"
const MODEL = "bytedance:seedance@2.5"

const ASPECTS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"] as const
type Aspect = (typeof ASPECTS)[number]
const RESOLUTIONS = ["480p", "720p", "1080p", "4k"] as const
type Resolution = (typeof RESOLUTIONS)[number]

const SIZES: Record<Resolution, Record<Aspect, [number, number]>> = {
  "480p": {
    "16:9": [854, 480],
    "4:3": [752, 560],
    "1:1": [640, 640],
    "3:4": [560, 752],
    "9:16": [480, 854],
    "21:9": [992, 432],
  },
  "720p": {
    "16:9": [1280, 720],
    "4:3": [1112, 834],
    "1:1": [960, 960],
    "3:4": [834, 1112],
    "9:16": [720, 1280],
    "21:9": [1470, 630],
  },
  "1080p": {
    "16:9": [1920, 1080],
    "4:3": [1664, 1248],
    "1:1": [1440, 1440],
    "3:4": [1248, 1664],
    "9:16": [1080, 1920],
    "21:9": [2206, 946],
  },
  "4k": {
    "16:9": [3840, 2160],
    "4:3": [3326, 2494],
    "1:1": [2880, 2880],
    "3:4": [2494, 3326],
    "9:16": [2160, 3840],
    "21:9": [4398, 1886],
  },
}

/** A media name worth putting in the prompt (not an uploaded file name). */
function label(item: MediaItem): string | undefined {
  const name = item.name?.trim()
  return name && !/\.[a-z0-9]{2,4}$/i.test(name) ? name : undefined
}

/**
 * Names each attached item for the model, in send order: first frame, last
 * frame, then references; videos and voices separately. The wording is
 * provisional until tests S1–S4 settle it.
 */
export function rolesBlock(
  images: { item: MediaItem; role: "first" | "last" | "reference" }[],
  videos: MediaItem[],
  audios: MediaItem[]
): string {
  const lines = images.map(({ item, role }, index) => {
    const tag = `@Image${index + 1}`
    if (role === "first") return `${tag} is the exact first frame.`
    if (role === "last") return `${tag} is the exact last frame.`
    const name = label(item)
    return name ? `${tag} is ${name}.` : `${tag} is a visual reference.`
  })
  videos.forEach((item, index) => {
    const name = label(item)
    lines.push(
      `@Video${index + 1} is ${name ?? "a motion and style reference"}.`
    )
  })
  audios.forEach((item, index) => {
    const name = label(item)
    lines.push(`@Audio${index + 1} is ${name ?? "a voice reference"}.`)
  })
  return lines.join("\n")
}

export function mapSeedanceRunware(plane: GenerationPlane): PlatformCall {
  const settings = plane.settings
  if (plane.draft) {
    const resolution = settings.resolution
    if (resolution !== "1080p" && resolution !== "4k")
      throw new Error("A draft is finalized at 1080p or 4K.")
    return {
      path: "seedance-2.5/finalize",
      body: {
        model: MODEL,
        inputs: { draftId: plane.draft.id },
        resolution,
        _billedSeconds: plane.draft.seconds,
      },
    }
  }

  const draft = settings.draft === true
  const resolution = (draft ? "480p" : settings.resolution) as Resolution
  const start = plane.media.start?.[0]
  const end = plane.media.end?.[0]
  const references = plane.media.reference ?? []
  const videos = plane.media.video ?? []
  const audios = plane.media.audio ?? []
  if (end && !start) throw new Error("Add a start frame before an end frame.")

  const prompt = requirePrompt(plane, "Seedance 2.5")
  const base = {
    model: MODEL,
    duration: settings.duration,
    settings: compact({
      audio: settings.generateAudio,
      ...(draft ? { draft: true } : {}),
    }),
    _resolution: resolution,
    ...(videos.length ? { _videoInput: true } : {}),
  }
  const path = draft ? "seedance-2.5/draft" : "seedance-2.5/generate"

  // Frames only: Runware matches the aspect to the start frame.
  if (start && !references.length && !videos.length && !audios.length)
    return {
      path,
      body: {
        ...base,
        positivePrompt: prompt,
        resolution,
        inputs: {
          frameImages: end
            ? [
                { image: start.url, frame: "first" },
                { image: end.url, frame: "last" },
              ]
            : [start.url],
        },
      },
    }

  // Everything else is a composition: frames travel as references and the
  // prompt says what each one is.
  const images = [
    ...(start ? [{ item: start, role: "first" as const }] : []),
    ...(end ? [{ item: end, role: "last" as const }] : []),
    ...references.map((item) => ({ item, role: "reference" as const })),
  ]
  const roles = rolesBlock(images, videos, audios)
  const [width, height] = SIZES[resolution][settings.aspectRatio as Aspect]
  return {
    path,
    body: {
      ...base,
      positivePrompt: roles ? `${prompt}\n\n${roles}` : prompt,
      width,
      height,
      ...(images.length || videos.length || audios.length
        ? {
            inputs: compact({
              referenceImages: images.length
                ? images.map(({ item }) => item.url)
                : undefined,
              referenceVideos: videos.length
                ? videos.map((item) => item.url)
                : undefined,
              referenceAudios: audios.length
                ? audios.map((item) => item.url)
                : undefined,
            }),
          }
        : {}),
    },
  }
}

export const seedance25Runware: ModelEntry = {
  id: "seedance-2.5-runware",
  surface: "video",
  platform: "runware",
  unifiedTray: true,
  family: "Seedance",
  provider: "ByteDance",
  icon: "seedance",
  label: "Seedance 2.5 · Runware",
  description:
    "Seedance 2.5 with frames, character references and voices in one request, plus cheap drafts you finalize later.",
  bestFor: "Story shots with recurring characters",
  badges: ["NEW", "AUDIO"],
  category: "GENERAL",
  requirePrompt: true,
  maxPromptLength: 50_000,
  roles: { start: 1, end: 1, reference: 28, video: 10, audio: 10 },
  roleLabels: { audio: "Voice" },
  maxTotalMedia: 50,
  settings: {
    aspectRatio: {
      type: "enum",
      values: ASPECTS,
      default: "16:9",
      label: "Aspect ratio",
      hint: "With only frames attached, the start frame sets the framing.",
    },
    duration: {
      type: "range",
      min: 4,
      max: 30,
      default: 5,
      unit: "s",
      label: "Duration",
    },
    resolution: {
      type: "enum",
      values: RESOLUTIONS,
      default: "720p",
      label: "Resolution",
      labels: { "4k": "4K" },
      hint: "Drafts are always 480p; finalize them at 1080p or 4K.",
    },
    generateAudio: {
      type: "boolean",
      default: true,
      label: "Generate audio",
      hint: "Speech and sound in sync with the picture.",
    },
    draft: {
      type: "boolean",
      default: false,
      label: "Draft",
      hint: "A cheap 480p preview you can finalize later.",
    },
  },
  order: 103,
  docs: [DOCS, `${DOCS}/schema.json`],
  toPlatform: mapSeedanceRunware,
}

const models = [seedance25Runware]
export default models
