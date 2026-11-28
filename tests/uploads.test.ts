import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import {
  clearDatabase,
  createUser,
  setupEnv,
  startDatabase,
  stopDatabase,
  tinyPng,
} from "./support/harness"

setupEnv()
// No Higgsfield and no R2: uploads go to our own local storage.
delete process.env.HF_CREDENTIALS

const { createUploadTicket, recordUpload } = await import("@/lib/uploads")
const { PUT: localPut } = await import("@/app/api/upload/local/route")
const { collections } = await import("@/lib/db/collections")

beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)
beforeEach(clearDatabase)

const png = tinyPng(32, 18)

async function ticketFor(user: Awaited<ReturnType<typeof createUser>>) {
  return createUploadTicket(user, {
    contentType: "image/png",
    size: png.length,
    name: "ana.png",
  })
}

function put(url: string, type = "image/png", body: BodyInit = png) {
  return localPut(
    new Request(url, {
      method: "PUT",
      headers: { "content-type": type },
      body,
    })
  )
}

describe("uploads without Higgsfield", () => {
  it("issues a signed local ticket, stores the file and records it with its size", async () => {
    const user = await createUser()
    const { ticket, token } = await ticketFor(user)
    expect(ticket.upload_url).toMatch(
      /^http:\/\/localhost:3000\/api\/upload\/local\?key=u%2F/
    )
    expect(ticket.public_url).toMatch(
      /^http:\/\/localhost:3000\/api\/media\/u\/.+\.png$/
    )
    expect((await put(ticket.upload_url)).status).toBe(200)

    const view = await recordUpload(user, {
      publicUrl: ticket.public_url,
      contentType: "image/png",
      name: "ana.png",
      size: png.length,
      token,
    })
    expect(view).toMatchObject({ url: ticket.public_url, kind: "image" })
    const { uploads } = await collections()
    expect(await uploads.findOne({ userId: user.objectId })).toMatchObject({
      key: expect.stringMatching(/^u\/.+\.png$/),
      bytes: png.length,
      width: 32,
      height: 18,
    })
  })

  it("rejects a tampered signature, another content type and an expired link", async () => {
    const user = await createUser()
    const { ticket } = await ticketFor(user)
    const tampered = new URL(ticket.upload_url)
    tampered.searchParams.set("key", `u/${user.id}/uploads/other.png`)
    expect((await put(tampered.href)).status).toBe(400)
    expect((await put(ticket.upload_url, "image/jpeg")).status).toBe(400)
    const expired = new URL(ticket.upload_url)
    expired.searchParams.set("exp", "1")
    expect((await put(expired.href)).status).toBe(400)
  })
})
