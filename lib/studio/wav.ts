"use client"

/**
 * Decode any recorded audio the browser can play and re-encode it as WAV,
 * 16-bit mono PCM, the format our uploads accept and probe for duration.
 */
export async function toWav(blob: Blob, sampleRate = 44100): Promise<Blob> {
  const context = new AudioContext({ sampleRate })
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer())
    const length = decoded.length
    const mono = new Float32Array(length)
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const data = decoded.getChannelData(channel)
      for (let i = 0; i < length; i++)
        mono[i]! += data[i]! / decoded.numberOfChannels
    }
    const buffer = new ArrayBuffer(44 + length * 2)
    const view = new DataView(buffer)
    const text = (offset: number, value: string) =>
      [...value].forEach((char, i) =>
        view.setUint8(offset + i, char.charCodeAt(0))
      )
    text(0, "RIFF")
    view.setUint32(4, 36 + length * 2, true)
    text(8, "WAVE")
    text(12, "fmt ")
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true) // PCM
    view.setUint16(22, 1, true) // mono
    view.setUint32(24, decoded.sampleRate, true)
    view.setUint32(28, decoded.sampleRate * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    text(36, "data")
    view.setUint32(40, length * 2, true)
    for (let i = 0; i < length; i++) {
      const sample = Math.max(-1, Math.min(1, mono[i]!))
      view.setInt16(
        44 + i * 2,
        sample < 0 ? sample * 0x8000 : sample * 0x7fff,
        true
      )
    }
    return new Blob([buffer], { type: "audio/wav" })
  } finally {
    void context.close()
  }
}
