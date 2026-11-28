import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { setupEnv, startDatabase, stopDatabase } from "./support/harness"

setupEnv()

const { migrate } = await import("@/lib/db/migrations")
const { ensureIndexes } = await import("@/lib/db/indexes")
const { db } = await import("@/lib/db/mongo")
const { ObjectId } = await import("mongodb")

beforeAll(startDatabase, 120_000)
afterAll(stopDatabase)

describe("provider migration", () => {
  it("moves Higgsfield-era fields and the webhook log to provider-neutral names", async () => {
    const database = await db()
    const generations = database.collection("generations")
    await generations.dropIndexes()
    await generations.createIndex(
      { hfRequestId: 1 },
      { unique: true, sparse: true }
    )
    const submitted = new ObjectId()
    const pending = new ObjectId()
    const userId = new ObjectId()
    await generations.insertMany([
      {
        _id: submitted,
        userId,
        submitKey: "key-1",
        status: "completed",
        hfRequestId: "req-1",
      },
      { _id: pending, userId, submitKey: "key-2", status: "pending_submit" },
    ])
    await database.collection("provider_webhook_events").drop()
    await database
      .collection("hf_webhook_events")
      .insertOne({ requestId: "req-1", status: "completed" })

    const log = await migrate(database)

    expect(log.length).toBeGreaterThan(0)
    expect(await generations.findOne({ _id: submitted })).toMatchObject({
      provider: "higgsfield",
      providerRequestId: "req-1",
    })
    expect(await generations.findOne({ _id: submitted })).not.toHaveProperty(
      "hfRequestId"
    )
    expect(await generations.findOne({ _id: pending })).toMatchObject({
      provider: "higgsfield",
    })
    const indexNames = (await generations.indexes()).map((index) => index.name)
    expect(indexNames).not.toContain("hfRequestId_1")

    const names = (
      await database.listCollections({}, { nameOnly: true }).toArray()
    ).map((entry) => entry.name)
    expect(names).not.toContain("hf_webhook_events")
    expect(
      await database.collection("provider_webhook_events").findOne({})
    ).toMatchObject({ provider: "higgsfield", requestId: "req-1" })

    // Indexes build on the migrated data, and a second run changes nothing.
    await ensureIndexes(database)
    expect(await migrate(database)).toEqual([])
  })
})
