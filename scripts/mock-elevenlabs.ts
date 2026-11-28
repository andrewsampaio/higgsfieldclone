/**
 * Local mock of the ElevenLabs endpoints the Voice Studio uses:
 * voices, instant clone, voice changer, text to speech, audio isolation and
 * speech to text.
 *
 *   pnpm mock:elevenlabs            # http://localhost:4030
 *   ELEVENLABS_API_BASE_URL=http://localhost:4030  ELEVENLABS_API_KEY=mock
 *
 * Audio it returns is silent MP3 with the input's length (so durations and
 * prices behave like the real service). A voice id containing "fail" makes
 * the voice changer answer 422.
 */
import { createServer, type IncomingMessage } from "node:http"

const PORT = Number(process.env.MOCK_ELEVENLABS_PORT ?? 4030)
const BASE = `http://localhost:${PORT}`

const LIBRARY = [
  {
    voice_id: "mock-clara",
    name: "Clara",
    labels: { accent: "brazilian", gender: "female" },
  },
  {
    voice_id: "mock-rui",
    name: "Rui",
    labels: { accent: "brazilian", gender: "male" },
  },
  {
    voice_id: "mock-lia",
    name: "Lia",
    labels: { accent: "brazilian", gender: "female" },
  },
]
const clones: { voice_id: string; name: string }[] = []

/** `seconds` of silent MPEG-1 layer III at 128 kbps, 44.1 kHz. */
function silentMp3(seconds: number): Buffer {
  const frames = Math.max(1, Math.round((seconds * 44100) / 1152))
  const frame = Buffer.alloc(417)
  frame.writeUInt32BE(0xfffb9000, 0)
  return Buffer.concat(Array.from({ length: frames }, () => frame))
}

/** Length of uploaded audio: WAV from its header, MP3 from its frames, else 3 s. */
function secondsOf(bytes: Buffer): number {
  if (bytes.toString("ascii", 0, 4) === "RIFF") {
    const byteRate = bytes.readUInt32LE(28)
    const data = bytes.indexOf("data")
    if (byteRate > 0 && data > 0) return bytes.readUInt32LE(data + 4) / byteRate
  }
  let frames = 0
  for (let offset = 0; offset + 4 <= bytes.length;) {
    if (bytes.readUInt32BE(offset) >>> 21 === 0x7ff) {
      frames++
      offset += 417
    } else offset++
  }
  return frames ? (frames * 1152) / 44100 : 3
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

async function formOf(req: IncomingMessage, body: Buffer): Promise<FormData> {
  return new Response(new Uint8Array(body), {
    headers: { "content-type": req.headers["content-type"] ?? "" },
  }).formData()
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", BASE)
  const path = url.pathname
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(data))
  }
  const audio = (bytes: Buffer) => {
    res.writeHead(200, { "content-type": "audio/mpeg" })
    res.end(bytes)
  }
  if (req.method === "GET" && path.startsWith("/previews/"))
    return audio(silentMp3(2))
  if (!req.headers["xi-api-key"])
    return json(401, { detail: { message: "Missing xi-api-key (mock)" } })

  if (req.method === "GET" && path === "/v1/voices")
    return json(200, {
      voices: [...LIBRARY, ...clones].map((voice) => ({
        ...voice,
        preview_url: `${BASE}/previews/${voice.voice_id}.mp3`,
      })),
    })

  const body = await readBody(req)
  if (path === "/v1/voices/add") {
    const form = await formOf(req, body)
    const voice = {
      voice_id: `mock-clone-${clones.length + 1}`,
      name: String(form.get("name") ?? "Clone"),
    }
    clones.push(voice)
    return json(200, { voice_id: voice.voice_id, requires_verification: false })
  }
  if (path.startsWith("/v1/voice-changer/") || path === "/v1/audio-isolation") {
    if (path.includes("fail"))
      return json(422, {
        detail: { message: "This voice can't be used (mock)" },
      })
    const form = await formOf(req, body)
    const input = form.get("audio")
    const bytes =
      input instanceof Blob
        ? Buffer.from(await input.arrayBuffer())
        : Buffer.alloc(0)
    return audio(silentMp3(secondsOf(bytes)))
  }
  if (path.startsWith("/v1/text-to-speech/")) {
    const { text } = JSON.parse(body.toString() || "{}") as { text?: string }
    // About 15 characters per second of speech.
    return audio(silentMp3(Math.max(1, (text ?? "").length / 15)))
  }
  if (path === "/v1/speech-to-text") {
    const form = await formOf(req, body)
    const input = form.get("file")
    const seconds =
      input instanceof Blob
        ? secondsOf(Buffer.from(await input.arrayBuffer()))
        : 3
    const words = ["Nossa", "isso", "mudaria", "bastante", "minha", "rotina"]
    const step = seconds / words.length
    return json(200, {
      text: words.join(" "),
      words: words.map((text, index) => ({
        text,
        type: "word",
        start: Math.round(index * step * 100) / 100,
        end: Math.round((index + 1) * step * 100) / 100,
      })),
    })
  }
  return json(404, { detail: { message: `Mock has no ${req.method} ${path}` } })
})

server.listen(PORT, () => console.log(`[mock-elevenlabs] listening on ${BASE}`))
