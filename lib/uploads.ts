import "server-only"

import { createHmac, timingSafeEqual } from "node:crypto"

import { ObjectId } from "mongodb"
import { z } from "zod"

import {
  mediaKindFromMime,
  requireUploadContentType,
} from "@/generation/upload-contract"
import type { MediaKind } from "@/generation/catalog/types"
import { UserFacingError } from "@/lib/errors"
import type { SessionUser } from "@/lib/auth/session"
import { objectIdOrNotFound } from "@/lib/ids"
import { NotFoundError } from "@/lib/errors"
import { collections, type UploadDoc } from "@/lib/db/collections"
import { env } from "@/lib/env"
import { toUploadView } from "@/lib/generations/serialize"
import type { UploadView } from "@/lib/generations/view"
import { provider } from "@/lib/providers"
import { enforceRateLimit, LIMITS } from "@/lib/rate-limit"
import {
  copyFromUrl,
  deleteObjects,
  extensionFor,
  MediaTooLargeError,
  ownKeyFor,
  presignedPut,
  putObject,
  publicUrlFor,
  readCapped,
  readObject,
  storageDriver,
} from "@/lib/storage"
import { probeMedia } from "@/lib/storage/probe"

/**
 * Reference uploads. The server issues a signed URL, the browser PUTs the
 * file straight there, then confirms. Where the file goes:
 *   - R2 configured: our bucket, through a presigned PUT;
 *   - otherwise, Higgsfield configured: its signed upload URL (POST
 *     /files/generate-upload-url, docs: concepts/file-uploads), as before;
 *   - otherwise (local development): /api/upload/local, signed by us.
 * The ticket's public URL is HMAC-signed so confirm only ever reads URLs we
 * issued to this user (no server-side request forgery). Signed upload URLs
 * are never logged.
 */

export const MAX_UPLOAD_BYTES: Record<MediaKind, number> = {
  image: 20 * 1024 * 1024,
  video: 200 * 1024 * 1024,
  audio: 50 * 1024 * 1024,
}

const TICKET_TTL_MS = 60 * 60_000

function ticketSecret(): string {
  const secret = env().AUTH_SECRET
  if (secret) return secret
  if (env().NODE_ENV === "production")
    throw new Error("AUTH_SECRET is required")
  return "dev-only-upload-secret"
}

function sign(parts: string[]): string {
  return createHmac("sha256", ticketSecret())
    .update(parts.join("|"))
    .digest("hex")
}

export const ticketRequestSchema = z.object({
  contentType: z.string(),
  size: z.number().int().positive(),
  name: z.string().max(200).default("upload"),
})

export async function createUploadTicket(user: SessionUser, raw: unknown) {
  const input = ticketRequestSchema.parse(raw)
  let contentType: string
  try {
    contentType = requireUploadContentType(input.contentType)
  } catch (caught) {
    throw new UserFacingError((caught as Error).message, "UNSUPPORTED_TYPE")
  }
  const kind = mediaKindFromMime(contentType)
  if (input.size > MAX_UPLOAD_BYTES[kind])
    throw new UserFacingError(
      `${kind[0]!.toUpperCase()}${kind.slice(1)} files can be up to ${Math.round(
        MAX_UPLOAD_BYTES[kind] / 1024 / 1024
      )} MB.`,
      "TOO_LARGE"
    )
  await enforceRateLimit(
    `upload:${user.id}`,
    LIMITS.uploadPerUser.limit,
    LIMITS.uploadPerUser.window,
    "Too many uploads. Wait a few minutes and try again."
  )
  const ticket = await issueTicket(user, contentType)
  const expires = Date.now() + TICKET_TTL_MS
  return {
    ticket,
    token: `${expires}.${sign([user.id, ticket.public_url, contentType, String(expires)])}`,
  }
}

function uploadMode(): "r2" | "platform" | "local" {
  if (storageDriver() === "r2") return "r2"
  return env().HF_CREDENTIALS ? "platform" : "local"
}

async function issueTicket(user: SessionUser, contentType: string) {
  const mode = uploadMode()
  if (mode === "platform") {
    // Higgsfield's signed URLs, while it's the provider and there's no R2.
    const uploader = provider("higgsfield")
    if (!uploader.createUpload)
      throw new UserFacingError("Uploads aren't available.", "UPLOADS_OFF")
    return uploader.createUpload(contentType)
  }
  const key = `u/${user.id}/uploads/${new ObjectId().toHexString()}.${extensionFor(contentType)}`
  const headers = { "Content-Type": contentType }
  if (mode === "r2")
    return {
      upload_url: await presignedPut(key, contentType, TICKET_TTL_MS / 1000),
      public_url: publicUrlFor(key),
      content_type: contentType,
      upload_headers: headers,
    }
  const expires = String(Date.now() + TICKET_TTL_MS)
  const query = new URLSearchParams({
    key,
    type: contentType,
    exp: expires,
    sig: sign(["local-put", key, contentType, expires]),
  })
  return {
    upload_url: `${env().APP_URL.replace(/\/$/, "")}/api/upload/local?${query}`,
    public_url: publicUrlFor(key),
    content_type: contentType,
    upload_headers: headers,
  }
}

/**
 * Development-only target for local upload tickets: checks our signature and
 * stores the bytes under .data/media. The browser sends no cookie here, so
 * the signature is the only authority.
 */
export async function receiveLocalUpload(request: Request): Promise<void> {
  if (env().NODE_ENV === "production" || storageDriver() !== "local")
    throw new NotFoundError()
  const params = new URL(request.url).searchParams
  const key = params.get("key") ?? ""
  const type = params.get("type") ?? ""
  const exp = params.get("exp") ?? ""
  const expected = Buffer.from(sign(["local-put", key, type, exp]), "hex")
  const given = Buffer.from(params.get("sig") ?? "", "hex")
  if (
    expected.length !== given.length ||
    !timingSafeEqual(expected, given) ||
    Number(exp) < Date.now()
  )
    throw new UserFacingError(
      "This upload link is invalid or expired.",
      "BAD_TICKET"
    )
  if (request.headers.get("content-type") !== type || !request.body)
    throw new UserFacingError(
      "The file type doesn't match the ticket.",
      "BAD_TICKET"
    )
  const kind = mediaKindFromMime(requireUploadContentType(type))
  const bytes = await readCapped(request.body, MAX_UPLOAD_BYTES[kind])
  await putObject(key, bytes, type)
}

export const recordSchema = z.object({
  publicUrl: z.url(),
  contentType: z.string(),
  name: z.string().max(200).default("upload"),
  size: z.number().int().positive(),
  token: z.string().regex(/^\d+\.[a-f0-9]{64}$/),
})

function verifyTicket(
  user: SessionUser,
  input: z.infer<typeof recordSchema>
): void {
  const [expires, signature] = input.token.split(".")
  if (Number(expires) < Date.now())
    throw new UserFacingError(
      "This upload expired. Upload the file again.",
      "EXPIRED"
    )
  const expected = Buffer.from(
    sign([user.id, input.publicUrl, input.contentType, expires!]),
    "hex"
  )
  const given = Buffer.from(signature!, "hex")
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    throw new UserFacingError(
      "Upload could not be verified. Try again.",
      "BAD_TICKET"
    )
}

export async function recordUpload(
  user: SessionUser,
  raw: unknown
): Promise<UploadView> {
  const input = recordSchema.parse(raw)
  verifyTicket(user, input)
  const contentType = requireUploadContentType(input.contentType)
  const kind = mediaKindFromMime(contentType)
  const { uploads } = await collections()
  const existing = await uploads.findOne({
    userId: user.objectId,
    platformUrl: input.publicUrl,
  })
  if (existing) return toUploadView(existing)

  const id = new ObjectId()
  const doc: UploadDoc = {
    _id: id,
    userId: user.objectId,
    kind,
    url: input.publicUrl,
    platformUrl: input.publicUrl,
    contentType,
    bytes: input.size,
    name: input.name.slice(0, 120),
    createdAt: new Date(),
  }
  const ownKey = ownKeyFor(input.publicUrl)
  try {
    if (ownKey) {
      // Already in our storage: measure it where it is.
      const bytes = await readObject(ownKey, MAX_UPLOAD_BYTES[kind])
      Object.assign(
        doc,
        { key: ownKey, bytes: bytes.length },
        probeMedia(bytes, contentType)
      )
    } else if (storageDriver() === "r2") {
      // Platform uploads are tagged temporary; keep our own copy for the library.
      const stored = await copyFromUrl(
        input.publicUrl,
        `u/${user.id}/uploads/${id.toHexString()}`,
        { contentType, maxBytes: MAX_UPLOAD_BYTES[kind] }
      )
      Object.assign(doc, {
        url: stored.url,
        key: stored.key,
        bytes: stored.bytes,
        ...(stored.width ? { width: stored.width } : {}),
        ...(stored.height ? { height: stored.height } : {}),
        ...(stored.durationSec ? { durationSec: stored.durationSec } : {}),
      })
    } else {
      // Local dev: the platform can't fetch localhost, so keep its URL and probe only.
      const response = await fetch(input.publicUrl, {
        signal: AbortSignal.timeout(60_000),
      })
      if (response.ok && response.body) {
        const buffer = await readCapped(response.body, MAX_UPLOAD_BYTES[kind])
        Object.assign(
          doc,
          { bytes: buffer.length },
          probeMedia(buffer, contentType)
        )
      }
    }
  } catch (caught) {
    if (caught instanceof MediaTooLargeError)
      throw new UserFacingError(
        "That file is larger than the upload limit.",
        "TOO_LARGE"
      )
    console.error(
      "[uploads] copy/probe failed; keeping platform URL",
      (caught as Error).message
    )
  }
  await uploads.insertOne(doc)
  return toUploadView(doc)
}

export async function listUploads(
  userId: ObjectId,
  limit = 200
): Promise<UploadView[]> {
  const { uploads } = await collections()
  const docs = await uploads
    .find({ userId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray()
  return docs.map(toUploadView)
}

export async function deleteUpload(
  userId: ObjectId,
  id: string
): Promise<void> {
  const { uploads } = await collections()
  const doc = await uploads.findOne({ _id: objectIdOrNotFound(id), userId })
  if (!doc) throw new NotFoundError("Upload not found.")
  if (doc.key) await deleteObjects([doc.key]).catch(() => undefined)
  await uploads.deleteOne({ _id: doc._id, userId })
}
