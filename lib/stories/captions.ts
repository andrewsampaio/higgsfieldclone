/**
 * Captions (spec 9.5). The script's words are what the captions show; the
 * transcript of the line's audio only says when each word is spoken. Lines
 * play in order, starting half a second into the shot, each for the length
 * of its audio. Pure functions: the route and the export both use them.
 */

export interface Word {
  text: string
  start: number
  end: number
}

export interface Cue {
  start: number
  end: number
  text: string
}

/** What captions need from a line. */
export interface CaptionLine {
  text: string
  /** Seconds of the audio that plays for this line, when known. */
  durationSec?: number
  /** The audio's transcript, with times from the start of that audio. */
  words?: Word[]
}

/** Half a second of margin before the first line (spec 8.5). */
export const LEAD_SEC = 0.5
/** One subtitle row, a common broadcast limit. */
const MAX_CHARS = 42
const MAX_CUE_SEC = 6
/** Reading pace used when a line has no audio yet. */
const CHARS_PER_SEC = 15

const round = (value: number) => Math.round(value * 1000) / 1000

/** Lowercase, no accents or punctuation: for comparing what was said. */
export function normalizedWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
}

/**
 * How closely the transcript follows the script, from 0 to 1: twice the
 * longest common run of words over both lengths. 1 means the same words in
 * the same order.
 */
export function matchScore(expected: string, heard: string): number {
  const a = normalizedWords(expected)
  const b = normalizedWords(heard)
  if (!a.length && !b.length) return 1
  if (!a.length || !b.length) return 0
  let previous = new Array<number>(b.length + 1).fill(0)
  for (const word of a) {
    const row = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++)
      row[j] =
        word === b[j - 1]
          ? previous[j - 1]! + 1
          : Math.max(previous[j]!, row[j - 1]!)
    previous = row
  }
  return round((2 * previous[b.length]!) / (a.length + b.length))
}

/** Below this, the converted audio probably doesn't say the line. */
export const MATCH_WARNING = 0.7

function estimatedSec(text: string): number {
  return Math.max(1, text.length / CHARS_PER_SEC)
}

/** Spread words over a span in proportion to their length. */
function spread(words: string[], start: number, end: number): Word[] {
  const total = words.reduce((sum, word) => sum + word.length + 1, 0)
  let cursor = start
  return words.map((text) => {
    const length = ((text.length + 1) / total) * (end - start)
    const word = { text, start: round(cursor), end: round(cursor + length) }
    cursor += length
    return word
  })
}

/** The script's words, each with when it is spoken in the line's audio. */
export function timedWords(line: CaptionLine): Word[] {
  const script = line.text.split(/\s+/).filter(Boolean)
  if (!script.length) return []
  const heard = line.words?.filter((word) => word.end > word.start) ?? []
  if (heard.length === script.length)
    return script.map((text, index) => ({
      text,
      start: heard[index]!.start,
      end: heard[index]!.end,
    }))
  if (heard.length) return spread(script, heard[0]!.start, heard.at(-1)!.end)
  return spread(script, 0, line.durationSec ?? estimatedSec(line.text))
}

function lineLength(line: CaptionLine, words: Word[]): number {
  return line.durationSec ?? words.at(-1)?.end ?? estimatedSec(line.text)
}

/** Cues for one shot's lines, `offset` seconds into the video. */
export function shotCues(lines: CaptionLine[], offset = 0): Cue[] {
  const cues: Cue[] = []
  let cursor = offset + LEAD_SEC
  for (const line of lines) {
    const words = timedWords(line)
    let group: Word[] = []
    const flush = () => {
      if (!group.length) return
      cues.push({
        start: round(cursor + group[0]!.start),
        end: round(cursor + group.at(-1)!.end),
        text: group.map((word) => word.text).join(" "),
      })
      group = []
    }
    for (const word of words) {
      const text = [...group, word].map((item) => item.text).join(" ")
      if (
        group.length &&
        (text.length > MAX_CHARS || word.end - group[0]!.start > MAX_CUE_SEC)
      )
        flush()
      group.push(word)
    }
    flush()
    cursor += lineLength(line, words)
  }
  return cues
}

/** Cues for shots played one after another; each stops at its shot's end. */
export function sequenceCues(
  shots: { durationSec: number; lines: CaptionLine[] }[]
): Cue[] {
  const cues: Cue[] = []
  let offset = 0
  for (const shot of shots) {
    const end = offset + shot.durationSec
    for (const cue of shotCues(shot.lines, offset))
      if (cue.start < end) cues.push({ ...cue, end: Math.min(cue.end, end) })
    offset = end
  }
  return cues
}

function timestamp(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const pad = (value: number, size = 2) => String(value).padStart(size, "0")
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`
}

/** SubRip text, CRLF line endings as most players expect. */
export function toSrt(cues: Cue[]): string {
  return cues
    .map(
      (cue, index) =>
        `${index + 1}\r\n${timestamp(cue.start)} --> ${timestamp(cue.end)}\r\n${cue.text}\r\n`
    )
    .join("\r\n")
}

/** A shot view's lines as captions see them: the audio that plays, if any. */
export function captionLines(
  lines: {
    text: string
    audio?: {
      recordingSec?: number
      convertedSec?: number
      convertedUrl?: string
      words?: Word[]
      stale?: boolean
    }
  }[]
): CaptionLine[] {
  return lines.map((line) => {
    const converted =
      line.audio?.convertedUrl && !line.audio.stale ? line.audio : undefined
    const durationSec = converted
      ? converted.convertedSec
      : line.audio?.recordingSec
    return {
      text: line.text,
      ...(durationSec ? { durationSec } : {}),
      ...(converted?.words?.length ? { words: converted.words } : {}),
    }
  })
}

/** The shots a story plays: those with an approved take, or all while none has one. */
export function playedShots<
  T extends { draftGenerationId?: string; finalGenerationId?: string },
>(shots: T[]): T[] {
  const approved = shots.filter(
    (shot) => shot.finalGenerationId || shot.draftGenerationId
  )
  return approved.length ? approved : shots
}

/** A file name from a title: plain letters, digits and dashes. */
export function fileSlug(title: string): string {
  return (
    normalizedWords(title)
      .join("-")
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 60) || "story"
  )
}
