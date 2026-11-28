import { describe, expect, it } from "vitest"

import {
  captionLines,
  fileSlug,
  matchScore,
  playedShots,
  sequenceCues,
  shotCues,
  timedWords,
  toSrt,
} from "@/lib/stories/captions"

describe("matchScore", () => {
  it("ignores case, accents and punctuation", () => {
    expect(matchScore("Nossa! Isso mudaria", "nossa isso mudária")).toBe(1)
  })
  it("drops with missing or different words", () => {
    expect(matchScore("um dois tres quatro", "um dois")).toBeCloseTo(0.667, 3)
    expect(matchScore("bom dia", "boa noite")).toBe(0)
    expect(matchScore("", "")).toBe(1)
  })
})

describe("timedWords", () => {
  it("uses the transcript's times when the word counts agree", () => {
    expect(
      timedWords({
        text: "Oi, Ana.",
        words: [
          { text: "Oi", start: 0.1, end: 0.4 },
          { text: "Ana", start: 0.5, end: 0.9 },
        ],
      })
    ).toEqual([
      { text: "Oi,", start: 0.1, end: 0.4 },
      { text: "Ana.", start: 0.5, end: 0.9 },
    ])
  })
  it("spreads the script over the heard span when counts differ", () => {
    const words = timedWords({
      text: "aa bb",
      words: [{ text: "aabb", start: 1, end: 2 }],
    })
    expect(words[0]).toMatchObject({ start: 1, end: 1.5 })
    expect(words[1]).toMatchObject({ start: 1.5, end: 2 })
  })
  it("spreads over the audio length without a transcript", () => {
    expect(timedWords({ text: "aa bb", durationSec: 4 }).at(-1)!.end).toBe(4)
  })
})

describe("cues", () => {
  it("starts after the lead and plays lines one after another", () => {
    const cues = shotCues([
      { text: "Primeira fala.", durationSec: 2 },
      { text: "Segunda.", durationSec: 1 },
    ])
    expect(cues).toEqual([
      { start: 0.5, end: 2.5, text: "Primeira fala." },
      { start: 2.5, end: 3.5, text: "Segunda." },
    ])
  })
  it("splits long lines into cues of at most 42 characters", () => {
    const text =
      "Eu sei que parece pouco, mas organizar a agenda mudou a minha semana inteira."
    const cues = shotCues([{ text, durationSec: 5 }])
    expect(cues.length).toBeGreaterThan(1)
    expect(cues.every((cue) => cue.text.length <= 42)).toBe(true)
    expect(cues.map((cue) => cue.text).join(" ")).toBe(text)
  })
  it("offsets each shot and cuts cues at its end", () => {
    const cues = sequenceCues([
      { durationSec: 4, lines: [{ text: "Um.", durationSec: 1 }] },
      { durationSec: 2, lines: [{ text: "Dois longo.", durationSec: 5 }] },
    ])
    expect(cues).toEqual([
      { start: 0.5, end: 1.5, text: "Um." },
      { start: 4.5, end: 6, text: "Dois longo." },
    ])
  })
  it("writes SubRip", () => {
    expect(toSrt([{ start: 0.5, end: 61.25, text: "Oi." }])).toBe(
      "1\r\n00:00:00,500 --> 00:01:01,250\r\nOi.\r\n"
    )
  })
})

describe("captionLines", () => {
  it("prefers current converted audio, then the recording", () => {
    expect(
      captionLines([
        {
          text: "a",
          audio: {
            recordingSec: 3,
            convertedSec: 2,
            convertedUrl: "u",
            words: [{ text: "a", start: 0, end: 1 }],
          },
        },
        {
          text: "b",
          audio: {
            recordingSec: 3,
            convertedSec: 2,
            convertedUrl: "u",
            stale: true,
          },
        },
        { text: "c" },
      ])
    ).toEqual([
      { text: "a", durationSec: 2, words: [{ text: "a", start: 0, end: 1 }] },
      { text: "b", durationSec: 3 },
      { text: "c" },
    ])
  })
})

describe("helpers", () => {
  it("plays approved shots, or all while none is approved", () => {
    const shots = [{ id: 1 }, { id: 2, draftGenerationId: "g" }]
    expect(playedShots(shots)).toEqual([{ id: 2, draftGenerationId: "g" }])
    const none: { id: number; draftGenerationId?: string }[] = [{ id: 1 }]
    expect(playedShots(none)).toEqual([{ id: 1 }])
  })
  it("makes a plain file name", () => {
    expect(fileSlug("Sessão 1: A agenda!")).toBe("sessao-1-a-agenda")
    expect(fileSlug("!!!")).toBe("story")
  })
})
